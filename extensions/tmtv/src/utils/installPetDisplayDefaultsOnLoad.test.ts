import { cache } from '@cornerstonejs/core';
import comparison from '../services/TMTVComparisonService';
import installPetDisplayDefaultsOnLoad from './installPetDisplayDefaultsOnLoad';

jest.mock('@cornerstonejs/core', () => ({ cache: { getVolume: jest.fn() } }));
jest.mock('../services/TMTVComparisonService', () => ({
  __esModule: true,
  default: { setInitialPetVoiPending: jest.fn() },
}));

describe('TMTV PET display defaults on volume binding', () => {
  let bind;
  let dispose: () => void;
  let viewport;
  let info;
  let currentInfo;
  let services;
  let metadataProvider;

  beforeEach(() => {
    jest.useFakeTimers();
    jest.clearAllMocks();
    (cache.getVolume as jest.Mock).mockImplementation(id => ({
      metadata: { Modality: id === 'pt' ? 'PT' : 'CT' },
      imageIds: [`${id}-image`],
    }));
    viewport = {
      getAllVolumeIds: () => ['ct', 'pt'],
      getProperties: jest.fn(() => ({ colormap: { name: 'red_hot' } })),
      setProperties: jest.fn(),
      render: jest.fn(),
    };
    info = {
      getToolGroupId: () => 'fusionToolGroup',
      getViewportId: () => 'fusionAXIAL',
      getViewportData: () => ({ data: [{ volume: { volumeId: 'pt' }, displaySetInstanceUID: 'pet' }] }),
    };
    currentInfo = info;
    services = {
      cornerstoneViewportService: {
        EVENTS: { VIEWPORT_VOLUMES_CHANGED: 'volumes changed' },
        subscribe: jest.fn((event, callback) => {
          bind = (lutPresentation?) => callback({ viewportInfo: info, lutPresentation });
          return { unsubscribe: jest.fn() };
        }),
        getViewportInfo: () => currentInfo,
        getCornerstoneViewport: () => viewport,
      },
      displaySetService: { getDisplaySetByUID: jest.fn(() => ({ SeriesDescription: 'PET Brain' })) },
    };
    metadataProvider = { get: jest.fn() };
    dispose = installPetDisplayDefaultsOnLoad(services, metadataProvider);
  });

  afterEach(() => {
    dispose();
    jest.useRealTimers();
  });

  it('corrects the initialized brain PET palette without changing its opacity or window', () => {
    bind();
    bind();
    expect(viewport.setProperties).not.toHaveBeenCalled();
    jest.runOnlyPendingTimers();
    expect(viewport.setProperties).toHaveBeenCalledTimes(1);
    expect(viewport.setProperties).toHaveBeenCalledWith(
      { colormap: { name: 'tmtv_hot_metal' } }, 'pt', true
    );
  });

  it.each(['ptToolGroup', 'fusionToolGroup', 'mipToolGroup'])(
    'applies the head VOI to a scaled PET volume in %s while initialization is isolated',
    toolGroupId => {
      info.getToolGroupId = () => toolGroupId;
      viewport.getProperties.mockReturnValue({ colormap: { name: 'hot_iron' }, voiRange: { lower: 0, upper: 6 } });
      metadataProvider.get.mockReturnValue({ suvbw: 0.001 });
      bind();
      expect(comparison.setInitialPetVoiPending).toHaveBeenLastCalledWith('fusionAXIAL', true);
      jest.runOnlyPendingTimers();
      expect(viewport.setProperties).toHaveBeenCalledTimes(1);
      expect(viewport.setProperties).toHaveBeenCalledWith({ voiRange: { lower: 0, upper: 10 } }, 'pt');
      expect(comparison.setInitialPetVoiPending).toHaveBeenLastCalledWith('fusionAXIAL', false);
    }
  );

  it('returns to Red Hot on a whole-body sequence and falls back to instance metadata', () => {
    services.displaySetService.getDisplaySetByUID.mockReturnValue(undefined);
    metadataProvider.get.mockImplementation(type =>
      type === 'instance' ? { SeriesDescription: 'PET WB' } : { suvbw: 0.001 }
    );
    viewport.getProperties.mockReturnValue({ colormap: { name: 'tmtv_hot_metal' } });
    bind();
    jest.runOnlyPendingTimers();
    expect(viewport.setProperties).toHaveBeenCalledWith({ colormap: { name: 'red_hot' } }, 'pt', true);
    expect(viewport.setProperties).toHaveBeenCalledWith({ voiRange: { lower: 0, upper: 6 } }, 'pt');
  });

  it('restores the saved comparison PET window locally instead of applying the default', () => {
    const savedRange = { lower: 1, upper: 8 };
    info.getViewportOptions = () => ({ customViewportProps: { tmtvComparisonSide: 'Baseline' } });
    viewport.getVolumeId = () => 'pt';
    viewport.getProperties.mockReturnValue({
      colormap: { name: 'hot_iron' },
      voiRange: { lower: 0, upper: 6 },
    });
    viewport.element = document.createElement('div');
    const update = jest.fn();
    viewport.element.addEventListener('TMTV_ONE_UP_VOI_RESTORED', update);
    metadataProvider.get.mockReturnValue({ suvbw: 0.001 });
    bind({ properties: new Map([['pt', { voiRange: savedRange }]]) });
    jest.runOnlyPendingTimers();
    expect(viewport.setProperties).toHaveBeenCalledTimes(1);
    expect(viewport.setProperties).toHaveBeenCalledWith({ voiRange: savedRange }, 'pt', true);
    expect(update).toHaveBeenCalledWith(
      expect.objectContaining({ detail: { range: savedRange } })
    );
  });

  it('skips a manually chosen palette, stale viewport and pending work after exit', () => {
    viewport.getProperties.mockReturnValue({ colormap: { name: 'hot_iron' } });
    bind();
    jest.runOnlyPendingTimers();
    viewport.getProperties.mockReturnValue({ colormap: { name: 'red_hot' } });
    bind();
    currentInfo = undefined;
    jest.runOnlyPendingTimers();
    currentInfo = info;
    bind();
    dispose();
    jest.runOnlyPendingTimers();
    expect(viewport.setProperties).not.toHaveBeenCalled();
  });
});
