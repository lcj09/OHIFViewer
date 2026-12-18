import crosshairs from '../services/TMTVCrosshairService';
import resetTMTVCamera from './resetTMTVCamera';

const cameraSyncTypes = ['cameraposition', 'tmtvsamestudycamera', 'tmtvzoom'];

/** 2026-12-18 功能说明：结束旋转并隔离同步，按各视口当前选定的方向恢复相机。 */
export default function resetTMTVCrosshairViewports(servicesManager, activeViewport, resetActive) {
  const { cornerstoneViewportService, viewportGridService, syncGroupService } =
    servicesManager.services;
  crosshairs.stopInteractions();

  const peers = [];
  if (crosshairs.getViewport(activeViewport.id) === activeViewport) {
    for (const id of viewportGridService.getState().viewports.keys()) {
      if (id === activeViewport.id || id.toLowerCase().includes('mip')) continue;
      const viewport = cornerstoneViewportService.getCornerstoneViewport(id);
      if (viewport && crosshairs.getViewport(id) === viewport) peers.push(viewport);
    }
  }

  const paused = new Set<any>();
  try {
    if (peers.length) {
      for (const viewport of [activeViewport, ...peers]) {
        const synchronizers = syncGroupService?.getSynchronizersForViewport(viewport.id) || [];
        for (const sync of synchronizers) {
          const type = syncGroupService.getSynchronizerType(sync)?.toLowerCase();
          if (!cameraSyncTypes.includes(type) || paused.has(sync) || sync.isDisabled()) continue;
          paused.add(sync);
          sync.setEnabled(false);
        }
      }
    }
    resetActive();
    for (const viewport of peers) {
      if (resetTMTVCamera(viewport)) viewport.render();
    }
    crosshairs.resetRotationAngles();
  } finally {
    for (const sync of paused) sync.setEnabled(true);
  }
}
