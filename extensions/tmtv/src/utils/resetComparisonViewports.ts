import { cache, utilities } from '@cornerstonejs/core';
import comparison, { VIEWPORT_IDS_BY_SIDE } from '../services/TMTVComparisonService';
import crosshairs from '../services/TMTVCrosshairService';
import initialState from '../services/TMTVComparisonInitialState';
import resetTMTVCamera from './resetTMTVCamera';
import { getDefaultPetSuvVoiRange } from './defaultPetVoiRange';
import getDefaultFusionColormap from './getDefaultFusionColormap';

const isValidRange = range =>
  range &&
  Number.isFinite(range.lower) &&
  Number.isFinite(range.upper) &&
  range.upper > range.lower;

/** 2026-12-10 功能说明：SUV 图层按各自部位恢复首屏预设，其余图层优先恢复首次记录的窗位。 */
function getInitialRange(volume, metadataProvider, capturedRange, instance) {
  const imageIds = volume.imageIds || [];
  const firstImageId = imageIds[0];
  const imageId = imageIds[Math.floor(imageIds.length / 2)];
  if (volume.metadata?.Modality === 'PT' && firstImageId) {
    const suvbw = metadataProvider.get('scalingModule', firstImageId)?.suvbw;
    const range = getDefaultPetSuvVoiRange(instance, suvbw);
    if (range) return range;
  }
  if (capturedRange) return capturedRange;

  const voi =
    (imageId && metadataProvider.get('voiLutModule', imageId)) || volume.metadata?.voiLut?.[0];
  const width = Number(Array.isArray(voi?.windowWidth) ? voi.windowWidth[0] : voi?.windowWidth);
  const center = Number(Array.isArray(voi?.windowCenter) ? voi.windowCenter[0] : voi?.windowCenter);
  if (Number.isFinite(width) && width > 0 && Number.isFinite(center)) {
    const range = utilities.windowLevel.toLowHighRange(width, center, voi?.voiLUTFunction);
    if (isValidRange(range)) return range;
  }

  // 只读已缓存的显示域像素范围，避免 resetProperties 内部异步加载后覆盖刚恢复的窗位。
  const image = imageId && cache.getImage(imageId);
  const minMax = image?.voxelManager?.getMinMax?.();
  const range = minMax && { lower: minMax.min, upper: minMax.max };
  return isValidRange(range) ? range : undefined;
}

/** 2026-12-24 功能说明：按当前挂片阶段恢复相机和图层，同一视口重建后继续用原始尺度。 */
function resetViewport(viewport, modality, metadataProvider, stageId?: string) {
  const actors = viewport.getActors?.() || [];
  if (!actors.length) return;

  const initial = initialState.get(viewport, stageId);
  resetTMTVCamera(viewport, initial?.camera);

  let defaultRange;
  const defaultVolumeId = viewport.getVolumeId?.() || actors[0]?.referencedId || actors[0]?.uid;

  for (const actor of actors) {
    const volumeId = actor.referencedId || actor.uid;
    const volume = volumeId && cache.getVolume(volumeId);
    const volumeModality = volume?.metadata?.Modality;
    if (volumeModality !== 'CT' && volumeModality !== 'PT') continue;
    const firstImageId = volumeModality === 'PT' && volume.imageIds?.[0];
    const instance = firstImageId ? metadataProvider.get('instance', firstImageId) : undefined;
    const voiRange = getInitialRange(volume, metadataProvider, initial?.ranges[volumeId], instance);
    const isFusionPT = modality === 'Fusion' && volumeModality === 'PT';
    const properties: any = {
      // setProperties 先 invert 再 colormap；先清零标志，再重建标准色表。
      invert: false,
      colormap: { name: 'Grayscale' },
    };
    if (isFusionPT) {
      properties.colormap = getDefaultFusionColormap(instance);
    }
    if (voiRange) properties.voiRange = voiRange;
    if (modality === 'MIP') properties.slabThickness = 500;
    viewport.setProperties(properties, volumeId);
    if (volumeModality === 'PT' && !isFusionPT) {
      // 新色表已是非反色，显式反转一次，不依赖此前 viewportProperties.invert 的值。
      viewport.setInvert(true, volumeId);
    }
    if (volumeId === defaultVolumeId) defaultRange = voiRange;
  }
  // 融合最后更新 PET 会把角标留在 PET 窗位；最后通知主图层，恢复 CT 的窗位显示。
  if (defaultRange) viewport.setProperties({ voiRange: { ...defaultRange } }, defaultVolumeId);
  viewport.render();
}

/** 2026-12-24 功能说明：重置受影响检查的相机和图层，并替换双击还原的尺度基准。 */
export default function resetComparisonViewports(servicesManager, metadataProvider): boolean {
  if (!comparison.isComparisonProtocolActive(servicesManager)) return false;
  const {
    viewportGridService,
    cornerstoneViewportService,
    syncGroupService,
    uiNotificationService,
    hangingProtocolService,
  } = servicesManager.services;
  const activeId = viewportGridService?.getState?.()?.activeViewportId;
  const side = comparison.getSideForViewportId(activeId);
  if (!side) return true;
  const bothSides = comparison.isComparisonStudySyncEnabled(servicesManager);
  const stageId = hangingProtocolService?.getActiveProtocol?.()?.stage?.id;
  const viewportIds = bothSides
    ? [...VIEWPORT_IDS_BY_SIDE.baseline, ...VIEWPORT_IDS_BY_SIDE.followup]
    : VIEWPORT_IDS_BY_SIDE[side];

  crosshairs.stopInteractions();
  const enabledSynchronizers = new Set<any>();
  let failures = 0;
  try {
    for (const id of viewportIds) {
      if (!cornerstoneViewportService.getCornerstoneViewport(id)) continue;
      const synchronizers = syncGroupService?.getSynchronizersForViewport?.(id) || [];
      for (const synchronizer of synchronizers) {
        if (synchronizer.isDisabled()) continue;
        enabledSynchronizers.add(synchronizer);
        synchronizer.setEnabled(false);
      }
    }
    comparison.withVOISyncPaused(() => {
      for (const id of viewportIds) {
        try {
          const viewport = cornerstoneViewportService.getCornerstoneViewport(id);
          if (!viewport) continue;
          resetViewport(viewport, comparison.getModalityForViewportId(id), metadataProvider, stageId);
        } catch (error) {
          failures++;
          console.warn(`[TMTV] 重置对比视口失败 (${id})`, error);
        }
      }
      crosshairs.resetRotationAngles(bothSides ? undefined : side);
    });
  } catch (error) {
    failures++;
    console.warn('[TMTV] 暂停同步并重置失败', error);
  } finally {
    enabledSynchronizers.forEach(synchronizer => {
      try {
        synchronizer.setEnabled(true);
      } catch {
        // 退出模式时同步器可能已经销毁。
      }
    });
  }
  comparison.recordComparisonViewReset(bothSides ? ['baseline', 'followup'] : [side]);
  // 2026-09-09 功能说明：重置结果成为新的 MIP 布局恢复基准，防止双击还原带回旧旋转中心。
  comparison.captureMIPCameraState();
  if (failures) {
    uiNotificationService?.show?.({
      title: '重置视图',
      message: '部分视口未能重置，请等待图像加载完成后重试。',
      type: 'warning',
    });
  }
  return true;
}
