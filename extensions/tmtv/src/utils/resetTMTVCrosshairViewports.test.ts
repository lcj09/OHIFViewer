import crosshairs from '../services/TMTVCrosshairService';
import resetTMTVCrosshairViewports from './resetTMTVCrosshairViewports';

jest.mock('../services/TMTVCrosshairService', () => ({
  getViewport: jest.fn(),
  stopInteractions: jest.fn(),
  resetRotationAngles: jest.fn(),
}));

const makeViewport = (id, orientation) => {
  const viewport = { id, orientation: 'oblique', render: jest.fn(), resetCamera: jest.fn() };
  viewport.resetCamera.mockImplementation(() => {
    viewport.orientation = orientation;
  });
  return viewport;
};

test('restores the selected planes before resetting the crosshair overlay', () => {
  const ct = makeViewport('ctAXIAL', 'axial');
  const pet = makeViewport('ptAXIAL', 'sagittal');
  const fusion = makeViewport('fusionAXIAL', 'coronal');
  const mip = makeViewport('mipSAGITTAL', 'sagittal');
  const viewports = new Map([ct, pet, fusion, mip].map(viewport => [viewport.id, viewport]));
  jest.mocked(crosshairs.getViewport).mockImplementation(id => viewports.get(id));
  const sync = { isDisabled: () => false, setEnabled: jest.fn() };
  const servicesManager = {
    services: {
      viewportGridService: { getState: () => ({ viewports }) },
      cornerstoneViewportService: { getCornerstoneViewport: id => viewports.get(id) },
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
    expect(sync.setEnabled.mock.calls).toEqual([[false]]);
  });

  resetTMTVCrosshairViewports(servicesManager, fusion, () => fusion.resetCamera());

  expect(crosshairs.stopInteractions).toHaveBeenCalledTimes(1);
  expect(crosshairs.resetRotationAngles).toHaveBeenCalledTimes(1);
  expect(mip.resetCamera).not.toHaveBeenCalled();
  expect(sync.setEnabled.mock.calls).toEqual([[false], [true]]);
});
