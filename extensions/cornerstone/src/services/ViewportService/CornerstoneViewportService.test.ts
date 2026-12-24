import { BaseVolumeViewport, Enums } from '@cornerstonejs/core';
import CornerstoneViewportService from './CornerstoneViewportService';

describe('CornerstoneViewportService resize', () => {
  it('performs one immediate resize without waiting for the large-grid queue', async () => {
    const service = new CornerstoneViewportService({} as any);
    const performResize = jest
      .spyOn(service as any, 'performResize')
      .mockImplementation(() => undefined);
    const queuedTimer = setTimeout(() => undefined, 1000);

    service.viewportsById.set('petViewport', {
      getElement: () => ({ clientWidth: 320, clientHeight: 240 }),
    } as any);
    service.viewportResizeTimer = queuedTimer;
    service.resizeQueue = [false];

    service.resize(true);
    service.resize(true);

    expect(performResize).toHaveBeenCalledWith(true);
    expect(performResize).toHaveBeenCalledTimes(1);
    expect(service.resizeQueue).toEqual([]);

    await Promise.resolve();
    expect(service.immediateResizeScheduled).toBe(false);
  });
});

describe('CornerstoneViewportService volume presentation', () => {
  it.each([true, false])('isolates early MIP VOI events for comparison=%s', async isComparison => {
    jest.useFakeTimers();
    try {
      const service = new CornerstoneViewportService({
        services: {
          displaySetService: { getDisplaySetByUID: () => ({ Modality: 'PT' }) },
          viewportGridService: { getDisplaySetsUIDsForViewport: () => ['pet-series'] },
        },
      } as any);
      const volumeInput = [{ volumeId: 'pet-volume', displaySetInstanceUID: 'pet-series' }];
      const element = document.createElement('div');
      const visiblePetVoi = jest.fn();
      element.addEventListener(Enums.Events.VOI_MODIFIED, visiblePetVoi);
      const viewport = {
        id: 'baselineMIPSagittal',
        element,
        setVolumes: jest.fn(async (_volumes, _immediate, suppressEvents) => {
          // 与 Cornerstone 创建 actor 时一致：默认窗位事件早于体积绑定完成。
          if (!suppressEvents) element.dispatchEvent(new Event(Enums.Events.VOI_MODIFIED));
        }),
        getActors: () => [],
        hasVolumeId: () => true,
        setProperties: jest.fn(),
        getProperties: () => ({}),
        render: jest.fn(),
      };
      jest.spyOn(service, 'getViewportInfo').mockReturnValue({
        getViewportOptions: () => ({
          customViewportProps: isComparison ? { tmtvComparisonSide: 'Baseline' } : undefined,
        }),
        getViewportData: () => undefined,
        getDisplaySetOptions: () => [{}],
      } as any);
      jest.spyOn(service, 'getCornerstoneViewport').mockReturnValue(viewport as any);
      jest.spyOn(service as any, '_processExtraDisplaySetsForViewport').mockReturnValue([]);
      jest.spyOn(service, 'setPresentations').mockImplementation(() => {});

      await service.setVolumesForViewport(viewport, volumeInput, { positionPresentation: {} });
      jest.runOnlyPendingTimers();
      expect(viewport.setVolumes).toHaveBeenCalledWith(volumeInput, false, isComparison);
      expect(visiblePetVoi).toHaveBeenCalledTimes(isComparison ? 0 : 1);
      expect(viewport.render).toHaveBeenCalled();
    } finally {
      jest.useRealTimers();
    }
  });

  it.each([true, false])('applies saved LUT locally for comparison=%s', isComparison => {
    const service = new CornerstoneViewportService({} as any);
    const viewport = Object.assign(Object.create(BaseVolumeViewport.prototype), {
      id: 'baselineFusionAxial',
      setProperties: jest.fn(),
    });
    jest.spyOn(service, 'getViewportInfo').mockReturnValue({
      getViewportOptions: () => ({
        customViewportProps: isComparison ? { tmtvComparisonSide: 'Baseline' } : undefined,
      }),
    } as any);
    const ct = { voiRange: { lower: -150, upper: 300 } };
    const pt = { voiRange: { lower: 1, upper: 8 } };
    (service as any)._setLutPresentation(viewport, { properties: new Map([['ct', ct], ['pt', pt]]) });
    expect(viewport.setProperties).toHaveBeenNthCalledWith(1, ct, 'ct', isComparison);
    expect(viewport.setProperties).toHaveBeenNthCalledWith(2, pt, 'pt', isComparison);
  });
});
