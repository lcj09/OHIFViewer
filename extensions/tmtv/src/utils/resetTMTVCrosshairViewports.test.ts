import crosshairs from '../services/TMTVCrosshairService';
import resetTMTVCrosshairViewports from './resetTMTVCrosshairViewports';

jest.mock('@cornerstonejs/core', () => ({}));
jest.mock('@cornerstonejs/tools', () => ({}));
jest.mock('../services/TMTVCrosshairService', () => ({
  getViewport: jest.fn(),
  stopInteractions: jest.fn(),
  resetRotationAngles: jest.fn(),
}));

const makeViewport = (id, orientation, fittedScale) => {
  const viewport = {
    id,
    orientation: 'oblique',
    parallelScale: 100,
    initialScale: 100,
    get initialCamera() {
      return { parallelScale: this.initialScale };
    },
    render: jest.fn(),
    resetCamera: jest.fn(),
    getCamera: () => ({ parallelScale: viewport.parallelScale }),
    setCamera: jest.fn(({ parallelScale }) => {
      viewport.parallelScale = parallelScale;
    }),
  };
  viewport.resetCamera.mockImplementation(() => {
    viewport.orientation = orientation;
    viewport.parallelScale = fittedScale;
    viewport.initialScale = fittedScale;
  });
  return viewport;
};

test.each([
  [true, false, 250],
  [true, true, 260],
  [false, false, 260],
])('restores planes with camera sync=%s and zoom sync=%s', (enabled, zoomSync, expectedScale) => {
  jest.clearAllMocks();
  const ct = makeViewport('ctAXIAL', 'axial', 250);
  const pet = makeViewport('ptAXIAL', 'sagittal', 260);
  const fusion = makeViewport('fusionAXIAL', 'coronal', 250);
  const mip = makeViewport('mipSAGITTAL', 'sagittal', 400);
  const viewports = new Map([ct, pet, fusion, mip].map(viewport => [viewport.id, viewport]));
  jest.mocked(crosshairs.getViewport).mockImplementation(id => viewports.get(id));
  const sync = {
    isDisabled: () => !enabled,
    setEnabled: jest.fn(),
    getOptions: () => ({ syncScaleWhenZoomSyncOff: true }),
  };
  const servicesManager = {
    services: {
      customizationService: { getCustomization: () => ({ zoomSync }) },
      viewportGridService: { getState: () => ({ viewports }) },
      cornerstoneViewportService: {
        getCornerstoneViewport: id => viewports.get(id),
        getViewportInfo: id => ({ getToolGroupId: () => (id === ct.id ? 'ctToolGroup' : '') }),
      },
      syncGroupService: {
        getSynchronizersForViewport: () => [sync],
        getSynchronizerType: () => 'tmtvsamestudycamera',
      },
    },
  };
  jest.mocked(crosshairs.resetRotationAngles).mockImplementation(() => {
    expect([ct.orientation, pet.orientation, fusion.orientation]).toEqual([
      'axial',
      'sagittal',
      'coronal',
    ]);
    expect(pet.parallelScale).toBe(expectedScale);
    expect(sync.setEnabled.mock.calls).toEqual(enabled ? [[false]] : []);
  });

  resetTMTVCrosshairViewports(servicesManager, fusion, () => fusion.resetCamera());

  expect(crosshairs.stopInteractions).toHaveBeenCalledTimes(1);
  expect(crosshairs.resetRotationAngles).toHaveBeenCalledTimes(1);
  expect(mip.resetCamera).not.toHaveBeenCalled();
  expect(pet.initialScale / pet.parallelScale).toBe(260 / expectedScale);
  expect(sync.setEnabled.mock.calls).toEqual(enabled ? [[false], [true]] : []);
});

test.each([true, false])('restores MIP zoom only when zoom sync is enabled=%s', enabled => {
  jest.resetAllMocks();
  const fusion = makeViewport('fusionAXIAL', 'axial', 250);
  const mip = makeViewport('mipSagittal', 'sagittal', 400);
  mip.initialScale = 400;
  const detachedMIP = makeViewport('detachedMIP', 'sagittal', 400);
  const viewports = new Map([fusion, mip].map(viewport => [viewport.id, viewport]));
  const zoom = {
    isDisabled: jest.fn(() => !enabled),
    setEnabled: jest.fn(value => zoom.isDisabled.mockReturnValue(!value)),
    getTargetViewports: () => [fusion, mip, detachedMIP].map(({ id }) => ({ viewportId: id })),
  };
  const servicesManager = {
    services: {
      viewportGridService: { getState: () => ({ viewports }) },
      cornerstoneViewportService: {
        getCornerstoneViewport: id => viewports.get(id) || detachedMIP,
      },
      syncGroupService: {
        getSynchronizersForViewport: () => [zoom],
        getSynchronizerType: () => 'tmtvzoom',
      },
    },
  };
  // MIP 放大 4 倍且保留当前旋转，重置过程应暂停相机事件同步。
  mip.setCamera.mockImplementation(({ parallelScale }) => {
    expect(zoom.isDisabled()).toBe(true);
    mip.parallelScale = parallelScale;
  });
  resetTMTVCrosshairViewports(servicesManager, fusion, () => fusion.resetCamera());

  expect(fusion.parallelScale).toBe(250);
  expect(mip.parallelScale).toBe(enabled ? 400 : 100);
  expect(mip.orientation).toBe('oblique');
  expect(mip.resetCamera).not.toHaveBeenCalled();
  expect(mip.render).toHaveBeenCalledTimes(enabled ? 1 : 0);
  expect(detachedMIP.setCamera).not.toHaveBeenCalled();
  expect(zoom.setEnabled.mock.calls).toEqual(enabled ? [[false], [true]] : []);
});
