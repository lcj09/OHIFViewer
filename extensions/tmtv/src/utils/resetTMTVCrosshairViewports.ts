import crosshairs from '../services/TMTVCrosshairService';
import { TMTV_SAME_STUDY_CAMERA_TYPE } from './createTMTVSameStudyCameraSynchronizer';
import { TMTV_ZOOM_TYPE } from './createTMTVZoomSynchronizer';
import resetTMTVCamera from './resetTMTVCamera';

const cameraSyncTypes = ['cameraposition', TMTV_SAME_STUDY_CAMERA_TYPE, TMTV_ZOOM_TYPE];

/** 2026-12-21 功能说明：恢复十字线视口方向，并让仅参与同步缩放的视口恢复各自的初始缩放。 */
export default function resetTMTVCrosshairViewports(servicesManager, activeViewport, resetActive) {
  const { cornerstoneViewportService, viewportGridService, syncGroupService, customizationService } =
    servicesManager.services;
  const zoomSyncEnabled = customizationService?.getCustomization('syncSettings')?.zoomSync === true;
  crosshairs.stopInteractions();

  const { viewports } = viewportGridService.getState();
  const peers = [];
  if (crosshairs.getViewport(activeViewport.id) === activeViewport) {
    for (const id of viewports.keys()) {
      if (id === activeViewport.id || id.toLowerCase().includes('mip')) continue;
      const viewport = cornerstoneViewportService.getCornerstoneViewport(id);
      if (viewport && crosshairs.getViewport(id) === viewport) peers.push(viewport);
    }
  }

  const cameraViewports = [activeViewport, ...peers];
  const zoomPeers = new Set<any>();
  const getSynchronizers = id => syncGroupService?.getSynchronizersForViewport(id) || [];
  for (const sync of getSynchronizers(activeViewport.id)) {
    if (
      sync.isDisabled() ||
      syncGroupService.getSynchronizerType(sync)?.toLowerCase() !== TMTV_ZOOM_TYPE
    ) {
      continue;
    }
    for (const { viewportId } of sync.getTargetViewports()) {
      if (!viewports.has(viewportId)) continue;
      const viewport = cornerstoneViewportService.getCornerstoneViewport(viewportId);
      if (viewport && !cameraViewports.includes(viewport)) zoomPeers.add(viewport);
    }
  }

  const affectedViewports = [...cameraViewports, ...zoomPeers];
  const paused = new Set<any>();
  const cameraGroups = new Map<any, any[]>();
  try {
    if (affectedViewports.length > 1) {
      for (const viewport of affectedViewports) {
        for (const sync of getSynchronizers(viewport.id)) {
          const type = syncGroupService.getSynchronizerType(sync)?.toLowerCase();
          if (!cameraSyncTypes.includes(type)) continue;
          if (!paused.has(sync)) {
            if (sync.isDisabled()) continue;
            paused.add(sync);
            sync.setEnabled(false);
          }
          const alignsScale =
            type === 'cameraposition' ||
            (type === TMTV_SAME_STUDY_CAMERA_TYPE &&
              !zoomSyncEnabled &&
              sync.getOptions(viewport.id)?.syncScaleWhenZoomSyncOff === true);
          if (alignsScale && cameraViewports.includes(viewport)) {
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
    for (const viewport of zoomPeers) {
      const parallelScale = viewport.initialCamera?.parallelScale;
      const currentScale = viewport.getCamera?.()?.parallelScale;
      if (Number.isFinite(parallelScale) && parallelScale > 0 && currentScale !== parallelScale) {
        viewport.setCamera({ parallelScale });
      }
    }
    for (const viewport of affectedViewports) viewport.render();
    crosshairs.resetRotationAngles();
  } finally {
    for (const sync of paused) sync.setEnabled(true);
  }
}
