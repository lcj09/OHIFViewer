import crosshairs from '../services/TMTVCrosshairService';
import resetTMTVCamera from './resetTMTVCamera';

const cameraSyncTypes = ['cameraposition', 'tmtvsamestudycamera', 'tmtvzoom'];

/** 2026-12-18 功能说明：恢复各视口选定的方向，再按启用的相机同步组对齐显示尺度。 */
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
  const cameraGroups = new Map<any, any[]>();
  try {
    if (peers.length) {
      for (const viewport of [activeViewport, ...peers]) {
        const synchronizers = syncGroupService?.getSynchronizersForViewport(viewport.id) || [];
        for (const sync of synchronizers) {
          const type = syncGroupService.getSynchronizerType(sync)?.toLowerCase();
          if (!cameraSyncTypes.includes(type)) continue;
          if (!paused.has(sync)) {
            if (sync.isDisabled()) continue;
            paused.add(sync);
            sync.setEnabled(false);
          }
          if (type === 'cameraposition') {
            const members = cameraGroups.get(sync) || [];
            members.push(viewport);
            cameraGroups.set(sync, members);
          }
        }
      }
    }
    resetActive();
    for (const viewport of peers) {
      resetTMTVCamera(viewport);
    }
    for (const members of cameraGroups.values()) {
      if (members.length < 2) continue;
      const reference =
        members.find(viewport =>
          cornerstoneViewportService.getViewportInfo(viewport.id)?.getToolGroupId() === 'ctToolGroup'
        ) || members[0];
      const parallelScale = reference.getCamera?.()?.parallelScale;
      if (!Number.isFinite(parallelScale) || parallelScale <= 0) continue;
      for (const viewport of members) {
        const camera = viewport.getCamera?.();
        if (camera && camera.parallelScale !== parallelScale) {
          viewport.setCamera({ parallelScale });
        }
      }
    }
    for (const viewport of [activeViewport, ...peers]) viewport.render();
    crosshairs.resetRotationAngles();
  } finally {
    for (const sync of paused) sync.setEnabled(true);
  }
}
