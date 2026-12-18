import crosshairs from '../services/TMTVCrosshairService';
import resetTMTVCrosshairViewports from './resetTMTVCrosshairViewports';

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

test.each([true, false])('restores planes with camera synchronization enabled=%s', enabled => {
  jest.clearAllMocks();
  const ct = makeViewport('ctAXIAL', 'axial', 250);
  const pet = makeViewport('ptAXIAL', 'sagittal', 260);
  const fusion = makeViewport('fusionAXIAL', 'coronal', 250);
  const mip = makeViewport('mipSAGITTAL', 'sagittal', 400);
  const viewports = new Map([ct, pet, fusion, mip].map(viewport => [viewport.id, viewport]));
  jest.mocked(crosshairs.getViewport).mockImplementation(id => viewports.get(id));
  const sync = { isDisabled: () => !enabled, setEnabled: jest.fn() };
  const servicesManager = {
    services: {
      viewportGridService: { getState: () => ({ viewports }) },
      cornerstoneViewportService: {
        getCornerstoneViewport: id => viewports.get(id),
        getViewportInfo: id => ({ getToolGroupId: () => (id === ct.id ? 'ctToolGroup' : '') }),
      },
      syncGroupService: {
        getSynchronizersForViewport: () => [sync],
        getSynchronizerType: () => 'cameraPosition',
      },
    },
  };
  jest.mocked(crosshairs.resetRotationAngles).mockImplementation(() => {
    expect([ct.orientation, pet.orientation, fusion.orientation]).toEqual([
      'axial',
      'sagittal',
      'coronal',
    ]);
    expect(pet.parallelScale).toBe(enabled ? 250 : 260);
    expect(sync.setEnabled.mock.calls).toEqual(enabled ? [[false]] : []);
  });

  resetTMTVCrosshairViewports(servicesManager, fusion, () => fusion.resetCamera());

  expect(crosshairs.stopInteractions).toHaveBeenCalledTimes(1);
  expect(crosshairs.resetRotationAngles).toHaveBeenCalledTimes(1);
  expect(mip.resetCamera).not.toHaveBeenCalled();
  expect(pet.initialScale / pet.parallelScale).toBe(enabled ? 1.04 : 1);
  expect(sync.setEnabled.mock.calls).toEqual(enabled ? [[false], [true]] : []);
});
