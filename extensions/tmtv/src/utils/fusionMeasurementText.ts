import {
  BaseVolumeViewport,
  cache,
  getEnabledElement,
  utilities as coreUtils,
  type Types,
} from '@cornerstonejs/core';
import {
  annotation as csAnnotation,
  Enums,
  ToolGroupManager,
  utilities as toolsUtils,
} from '@cornerstonejs/tools';

type RoiStats = {
  Modality?: string;
  area?: number;
  modalityUnit?: string;
  mean?: number;
  max?: number;
  min?: number;
  stdDev?: number;
  suvMean?: number;
  suvMax?: number;
  suvMin?: number;
};
type RoiData = {
  cachedStats?: Record<string, RoiStats>;
};

// TMTV 工具组共享同一标注。弱引用只信任本次会话用正确体积生成的缓存。
const verifiedPetStats = new WeakSet<RoiStats>();

function getVolumeId(targetId: string) {
  return targetId?.startsWith('volumeId:') ? coreUtils.getVolumeId(targetId) : undefined;
}

function isPetVolume(volumeId?: string) {
  return volumeId && cache.getVolume(volumeId)?.metadata?.Modality === 'PT';
}

/** 2026-12-24 功能说明：在体积覆盖范围内用最近的原始层承载 ROI 引用，包含 CT/PET 层中心的中点。 */
function getRoiReferenceImageId(
  volume: Types.IImageVolume | undefined,
  point: Types.Point3,
  normal: Types.Point3
) {
  if (!volume?.imageData || !volume.imageIds?.length || !point || !normal) return;
  const index = coreUtils.transformWorldToIndexContinuous(volume.imageData, point);
  const sliceCount = volume.dimensions?.[2];
  if (!Number.isFinite(sliceCount) || sliceCount < 1 || !Number.isFinite(index?.[2])) return;
  if (index[2] < -0.5 || index[2] > sliceCount - 0.5) return;
  return coreUtils.getClosestImageId(volume, point, normal, { ignoreSpacing: true });
}

/** 2026-12-16 功能说明：按目标体积 ID 读取图像和体素，即使首个匹配视口是 CT 为主的融合视口。 */
function getVolumeImageData(volumeId: string) {
  const volume = cache.getVolume(volumeId);
  if (!volume?.voxelManager) return;

  for (const viewport of coreUtils.getViewportsWithVolumeId(volumeId)) {
    const image = viewport.getImageData(volumeId);
    if (image?.imageData && image.voxelManager === volume.voxelManager) {
      return image;
    }
  }
}

function getVerifiedPetStats(
  cachedStats: Record<string, RoiStats>,
  targetId: string,
  volumeId: string
) {
  const current = cachedStats[targetId];
  if (current && verifiedPetStats.has(current)) return current;
  return Object.entries(cachedStats).find(
    ([id, stats]) => getVolumeId(id) === volumeId && stats && verifiedPetStats.has(stats)
  )?.[1];
}

/** 2026-12-16 功能说明：为 TMTV ROI 绑定目标体积，使用当前形状的原生统计补齐可见 PET 缓存。 */
export function configureTmtvRoiMeasurement(tool, showFusionStats: boolean) {
  const originalGetImageData = tool.getTargetImageData;
  const originalCalculate = tool._calculateCachedStats;
  const originalRender = tool.renderAnnotation;
  const originalGetTextLines = tool.configuration.getTextLines;
  const originalGetReferencedImageId = tool.getReferencedImageId;
  const toolName: string = tool.getToolName();
  const pending = new WeakMap<RoiData, Set<string>>();
  let rendering: Types.IEnabledElement | undefined;

  tool.getTargetImageData = function (targetId: string) {
    const volumeId = getVolumeId(targetId);
    return volumeId ? getVolumeImageData(volumeId) : originalGetImageData.call(this, targetId);
  };

  if (toolName === 'EllipticalROI') {
    tool.getReferencedImageId = function (viewport, point, normal, viewUp) {
      if (!(viewport instanceof BaseVolumeViewport)) {
        return originalGetReferencedImageId.call(this, viewport, point, normal, viewUp);
      }
      const volumeId = getVolumeId(this.getTargetId(viewport));
      return volumeId ? getRoiReferenceImageId(cache.getVolume(volumeId), point, normal) : undefined;
    };
  }

  tool._calculateCachedStats = function (annotation, ...args) {
    const previous = { ...annotation.data.cachedStats };
    const result = originalCalculate.call(this, annotation, ...args);
    for (const [targetId, stats] of Object.entries<RoiStats>(annotation.data.cachedStats)) {
      if (
        stats?.Modality === 'PT' &&
        previous[targetId] !== stats &&
        isPetVolume(getVolumeId(targetId))
      ) {
        verifiedPetStats.add(stats);
      }
    }
    return result;
  };
  // Cornerstone 4.21.2 在构造时捕获统计回调，编辑和拖拽也需要走同一入口。
  tool._throttledCalculateCachedStats = toolsUtils.throttle(tool._calculateCachedStats, 100, {
    trailing: true,
  });

  tool.renderAnnotation = function (enabledElement: Types.IEnabledElement, ...args) {
    const previous = rendering;
    rendering = enabledElement;
    try {
      return originalRender.call(this, enabledElement, ...args);
    } finally {
      rendering = previous;
    }
  };

  /** 2026-12-16 当前帧结束后补算单个 PET 目标，保留 CT 缓存并拒绝过期的视口。 */
  function requestPetStats(
    data: RoiData,
    petTargetId: string,
    petVolumeId: string,
    enabledElement: Types.IEnabledElement
  ) {
    const { viewport, renderingEngine } = enabledElement;
    const targets = pending.get(data) || new Set<string>();
    if (targets.has(petTargetId)) return;
    targets.add(petTargetId);
    pending.set(data, targets);

    queueMicrotask(() => {
      try {
        const current = getEnabledElement(viewport.element);
        if (
          current?.viewport !== viewport ||
          current.renderingEngine !== renderingEngine ||
          !(viewport instanceof BaseVolumeViewport) ||
          !viewport.hasVolumeId(petVolumeId) ||
          viewport.getViewReferenceId({ volumeId: petVolumeId }) !== petTargetId ||
          ToolGroupManager.getToolGroupForViewport(
            viewport.id,
            renderingEngine.id
          )?.getToolInstance(toolName) !== tool
        )
          return;

        const cachedStats = data.cachedStats;
        if (!cachedStats || verifiedPetStats.has(cachedStats[petTargetId])) return;

        const annotation = csAnnotation.state
          .getAnnotations(toolName, viewport.element)
          ?.find(item => item.data === data);
        // 布局切换或撤销可能已移除标注。
        if (!annotation) return;

        const petVolume = cache.getVolume(petVolumeId);
        if (!petVolume?.voxelManager || !getVolumeImageData(petVolumeId)) return;

        const camera = viewport.getCamera();
        const point =
          annotation.data.handles?.points?.[0] || annotation.data.contour?.polyline?.[0];
        if (!point) return;
        const referencedImageId =
          toolName === 'EllipticalROI'
            ? getRoiReferenceImageId(petVolume, point, camera.viewPlaneNormal)
            : coreUtils.getClosestImageId(petVolume, point, camera.viewPlaneNormal) ||
              petVolume.imageIds?.[0];
        const snapshot = {
          ...annotation,
          invalidated: false,
          metadata: { ...annotation.metadata, referencedImageId },
          data: { ...annotation.data, cachedStats: { [petTargetId]: {} } },
        };

        if (toolName === 'RectangleROI') {
          tool._calculateCachedStats(
            snapshot,
            camera.viewPlaneNormal,
            camera.viewUp,
            renderingEngine,
            enabledElement
          );
        } else {
          tool._calculateCachedStats(snapshot, viewport, renderingEngine, enabledElement);
        }

        const stats = snapshot.data.cachedStats[petTargetId];
        if (!verifiedPetStats.has(stats)) return;
        cachedStats[petTargetId] = stats;
        csAnnotation.state.triggerAnnotationModified(
          annotation,
          viewport.element,
          Enums.ChangeTypes.StatsUpdated
        );
        toolsUtils.triggerAnnotationRenderForViewportIds([viewport.id]);
      } catch (error) {
        console.warn('[TMTV SUV] PET ROI 统计重算失败。', error);
      } finally {
        targets.delete(petTargetId);
        if (targets.size === 0) pending.delete(data);
      }
    });
  }

  tool.configuration.getTextLines = function (data: RoiData, targetId: string) {
    const cachedStats = data?.cachedStats;
    if (!cachedStats?.[targetId]) return [];

    const viewport = rendering?.viewport;
    const currentVolumeId = getVolumeId(targetId);
    const isPetTarget = isPetVolume(currentVolumeId);
    const petVolumeId = isPetTarget
      ? currentVolumeId
      : showFusionStats && viewport instanceof BaseVolumeViewport
        ? viewport.getAllVolumeIds().find(isPetVolume)
        : undefined;
    const petTargetId = isPetTarget
      ? targetId
      : petVolumeId && viewport?.getViewReferenceId({ volumeId: petVolumeId });
    const petStats = isPetTarget
      ? verifiedPetStats.has(cachedStats[targetId]) && cachedStats[targetId]
      : petTargetId && getVerifiedPetStats(cachedStats, petTargetId, petVolumeId);

    if (rendering && petTargetId && !petStats) {
      requestPetStats(data, petTargetId, petVolumeId, rendering);
    }
    // 当前 PET 目标的缓存未经源体积验证时，等待原生工具重算后再显示。
    if (isPetTarget && !verifiedPetStats.has(cachedStats[targetId])) return [];
    const lines = originalGetTextLines.call(this, data, targetId);
    const targetStats = cachedStats[targetId];
    // 原生椭圆统计在边界外只返回 Modality，保留轮廓并说明当前体积没有统计值。
    const outsideVolume =
      toolName === 'EllipticalROI' && targetStats.Modality && !('area' in targetStats);
    const baseLines = outsideVolume ? ['椭圆超出图像范围'] : [...(Array.isArray(lines) ? lines : [])];
    if (isPetTarget || !petStats) return baseLines;

    const { mean, max, min, stdDev, modalityUnit, suvMean, suvMax, suvMin } = petStats;
    const petLines = [
      { label: 'Mean', value: mean ?? suvMean, unit: mean == null ? 'SUV' : modalityUnit },
      { label: 'Max', value: max ?? suvMax, unit: max == null ? 'SUV' : modalityUnit },
      { label: 'Min', value: min ?? suvMin, unit: min == null ? 'SUV' : modalityUnit },
      { label: 'Std Dev', value: stdDev, unit: modalityUnit },
    ]
      .filter(({ value }) => Number.isFinite(value))
      .map(({ label, value, unit }) =>
        `${label}: ${toolsUtils.roundNumber(value)} ${unit || ''}`.trimEnd()
      );
    return [...baseLines, ...petLines];
  };
}
