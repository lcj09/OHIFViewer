import {
  cache,
  Enums,
  eventTarget,
  getEnabledElement,
  imageLoadPoolManager,
  utilities,
  VolumeViewport,
} from '@cornerstonejs/core';
import type { Types } from '@cornerstonejs/core';
import { SynchronizerManager } from '@cornerstonejs/tools';
import type { StackScrollTool } from '@cornerstonejs/tools';
import type CornerstoneViewportService from '../../../cornerstone/src/services/ViewportService/CornerstoneViewportService';
import { TMTV_SAME_STUDY_CAMERA_TYPE } from './createTMTVSameStudyCameraSynchronizer';

type ScrollViewportService = Pick<
  CornerstoneViewportService,
  'getCornerstoneViewport' | 'getViewportInfo'
>;
type StreamingVolume = Types.IImageVolume & {
  cachedFrames?: Enums.ImageQualityStatus[];
  framesLoaded?: number;
};
type Frame = { volumeId: string; imageId: string };
type ScrollIntent = {
  viewport: VolumeViewport;
  volumeId: string;
  scrollVolumeId?: string;
  camera: Types.ICamera;
  delta: number;
  scrollSlabs: boolean;
  frames: Frame[];
};

/** 2026-12-21 功能说明：预取普通布局方位同步组中滚动后可见的 CT/PET 源切片。 */
function getPendingFrames(
  service: ScrollViewportService,
  viewport: VolumeViewport,
  point: Types.Point3,
  normal: Types.Point3
): Frame[] {
  const viewports = new Set([viewport]);
  for (const group of service.getViewportInfo(viewport.id)?.getSyncGroups() ?? []) {
    const type = typeof group === 'string' ? group : group.type;
    const syncsSourceSlices =
      type?.toLowerCase() === 'cameraposition' ||
      (type === TMTV_SAME_STUDY_CAMERA_TYPE &&
        typeof group !== 'string' &&
        group.options?.syncScaleWhenZoomSyncOff === true);
    if (!syncsSourceSlices) continue;
    const syncId = typeof group === 'string' ? group : (group.id ?? group.type);
    const sync = SynchronizerManager.getSynchronizer(syncId);
    if (sync?.isDisabled() || !sync?.hasSourceViewport(viewport.renderingEngineId, viewport.id)) {
      continue;
    }
    for (const target of sync.getTargetViewports()) {
      const targetViewport = service.getCornerstoneViewport(target.viewportId);
      if (
        targetViewport instanceof VolumeViewport &&
        targetViewport.renderingEngineId === target.renderingEngineId &&
        !/mip/i.test(targetViewport.id)
      ) {
        viewports.add(targetViewport);
      }
    }
  }

  const volumeIds = new Set(Array.from(viewports).flatMap(item => item.getAllVolumeIds()));
  const frames: Frame[] = [];
  for (const volumeId of volumeIds) {
    const volume = cache.getVolume(volumeId) as StreamingVolume | undefined;
    const modality = volume?.metadata?.Modality;
    if (
      !volume?.cachedFrames ||
      (modality !== 'CT' && modality !== 'PT') ||
      volume.framesLoaded === volume.imageIds.length
    ) {
      continue;
    }
    // 2026-11-30 功能说明：用体素坐标判断采样位置，避免两层正中被最近切片查找遗漏。
    // 只检查源平面和单一切片序列，重建平面仍按原来的方式渐进显示。
    const alignment = normal.reduce(
      (dot, value, index) => dot + value * volume.direction[index + 6],
      0
    );
    const last = volume.imageIds.length - 1;
    if (
      !Number.isFinite(alignment) ||
      Math.abs(alignment) < 0.999 ||
      last < 0 ||
      volume.dimensions[2] !== last + 1 ||
      !volume.imageData
    ) {
      continue;
    }
    const [, , slice] = utilities.transformWorldToIndexContinuous(volume.imageData, point);
    if (!Number.isFinite(slice) || slice < -0.5 || slice > last + 0.5) continue;
    const clamped = Math.max(0, Math.min(last, slice));
    const nearest = Math.round(clamped);
    const indices =
      Math.abs(nearest - clamped) < 1e-3 ? [nearest] : [Math.floor(clamped), Math.ceil(clamped)];
    for (const index of indices) {
      if (volume.cachedFrames[index] !== Enums.ImageQualityStatus.FULL_RESOLUTION) {
        frames.push({ volumeId, imageId: volume.imageIds[index] });
      }
    }
  }
  return frames;
}

/** 2026-11-30 功能说明：提升已排队目标帧的顺序，复用原请求及预取并发槽。 */
function prioritizeFrames(frames: Frame[]) {
  const prefetch = imageLoadPoolManager.getRequestPool()[Enums.RequestType.Prefetch];
  for (const queue of Object.values(prefetch)) {
    for (const frame of frames) {
      const index = queue.findIndex(
        ({ additionalDetails }) =>
          additionalDetails.volumeId === frame.volumeId &&
          additionalDetails.imageId === frame.imageId
      );
      if (index > 0) queue.unshift(...queue.splice(index, 1));
    }
  }
}

/** 2026-11-30 功能说明：TMTV 滚轮和切片滑块共用切层保护，沿用 Cornerstone 的切层和同步。 */
export default function installStreamingSliceScroll(
  service: ScrollViewportService,
  tools: StackScrollTool[]
) {
  let pending: ScrollIntent | undefined;
  let frameHandle: number | undefined;

  const cancel = () => {
    pending = undefined;
    if (frameHandle !== undefined) cancelAnimationFrame(frameHandle);
    frameHandle = undefined;
  };

  const cameraMatches = (before: Types.ICamera, after: Types.ICamera) =>
    (['position', 'focalPoint', 'viewPlaneNormal', 'viewUp'] as const).every(key => {
      const left = before[key];
      const right = after[key];
      return left && right
        ? left.every((value, index) => Math.abs(value - right[index]) < 1e-4)
        : left === right;
    }) && before.parallelScale === after.parallelScale;

  const getTarget = (
    viewport: VolumeViewport,
    volumeId: string | undefined,
    delta: number,
    scrollSlabs: boolean
  ) => {
    const { currentStepIndex, numScrollSteps, sliceRangeInfo } =
      utilities.getVolumeViewportScrollInfo(viewport, volumeId, scrollSlabs);
    if (!sliceRangeInfo || !numScrollSteps || !Number.isFinite(currentStepIndex)) return;
    const { camera, sliceRange, spacingInNormalDirection } = sliceRangeInfo;
    if (!camera.focalPoint || !camera.position || !camera.viewPlaneNormal) return;
    const targetStep = Math.max(0, Math.min(numScrollSteps, currentStepIndex + delta));
    const targetDelta = targetStep - currentStepIndex;
    const { newFocalPoint } = utilities.snapFocalPointToSlice(
      camera.focalPoint,
      camera.position,
      sliceRange,
      camera.viewPlaneNormal,
      spacingInNormalDirection,
      targetDelta
    );
    return { camera, targetDelta, point: newFocalPoint, normal: camera.viewPlaneNormal };
  };

  /** 2026-11-30 功能说明：未就绪的目标只保留一次，优先加载原有请求中的所需帧。 */
  const deferScroll = (
    viewport: VolumeViewport,
    volumeId: string,
    target: NonNullable<ReturnType<typeof getTarget>>,
    scrollSlabs: boolean,
    scrollVolumeId?: string
  ) => {
    const frames = getPendingFrames(service, viewport, target.point, target.normal);
    if (!frames.length) return false;
    pending = {
      viewport,
      volumeId,
      scrollVolumeId,
      camera: target.camera,
      delta: target.targetDelta,
      scrollSlabs,
      frames,
    };
    prioritizeFrames(frames);
    return true;
  };

  /** 2026-11-30 功能说明：滑块用绝对层号替换旧目标，并按原生跳层的体积选择计算位置。 */
  const onScrollbarJump = (event: Event) => {
    const detail = (event as CustomEvent<{ viewportId: string; imageIndex: number }>).detail;
    if (!detail || !Number.isInteger(detail.imageIndex)) return;
    const { viewportId, imageIndex } = detail;
    const viewport = service.getCornerstoneViewport(viewportId);
    const toolGroupId = service.getViewportInfo(viewportId)?.getToolGroupId();
    if (
      !(viewport instanceof VolumeViewport) ||
      viewport.element !== event.target ||
      !['ctToolGroup', 'ptToolGroup', 'fusionToolGroup'].includes(toolGroupId)
    ) {
      return;
    }

    cancel();
    const volumeId = viewport.getVolumeId();
    const sliceIndex = viewport.getSliceIndex();
    const numberOfSlices = viewport.getNumberOfSlices();
    if (!volumeId || !Number.isInteger(sliceIndex) || !numberOfSlices) return;
    const delta = Math.max(0, Math.min(numberOfSlices - 1, imageIndex)) - sliceIndex;
    if (!delta) {
      event.preventDefault();
      return;
    }
    const target = getTarget(viewport, undefined, delta, false);
    if (target?.targetDelta && deferScroll(viewport, volumeId, target, false)) {
      event.preventDefault();
    }
  };

  const scheduleRetry = (event: Event) => {
    const volumeId = (event as CustomEvent<{ volumeId?: string }>).detail?.volumeId;
    if (frameHandle !== undefined || !pending?.frames.some(frame => frame.volumeId === volumeId))
      return;
    // 体数据事件触发后，Cornerstone 还需要同步标记更新纹理。
    frameHandle = requestAnimationFrame(() => {
      frameHandle = undefined;
      const intent = pending;
      if (!intent) return;
      const { viewport, volumeId, scrollVolumeId, delta, scrollSlabs, camera } = intent;
      if (
        service.getCornerstoneViewport(viewport.id) !== viewport ||
        viewport.getVolumeId() !== volumeId ||
        !cameraMatches(camera, viewport.getCamera())
      ) {
        cancel();
        return;
      }
      const target = getTarget(viewport, scrollVolumeId, delta, scrollSlabs);
      if (!target?.targetDelta) {
        cancel();
        return;
      }
      intent.frames = getPendingFrames(service, viewport, target.point, target.normal);
      if (intent.frames.length) return;
      cancel();
      utilities.scroll(viewport, {
        volumeId: scrollVolumeId,
        delta: target.targetDelta,
        scrollSlabs,
      });
    });
  };

  const onImageError = (event: Event) => {
    const imageId = (event as CustomEvent<{ imageId?: string }>).detail?.imageId;
    if (pending?.frames.some(frame => frame.imageId === imageId)) cancel();
  };

  const restoreTools = tools.map(tool => {
    const original = tool.mouseWheelCallback;
    const scroll: typeof original = function (event) {
      const { element, wheel } = event.detail;
      const viewport = getEnabledElement(element)?.viewport;
      const volumeId = viewport instanceof VolumeViewport && viewport.getVolumeId();
      if (!(viewport instanceof VolumeViewport) || !volumeId || /mip/i.test(viewport.id)) {
        cancel();
        return original.call(tool, event);
      }
      const { invert, scrollSlabs = false } = tool.configuration;
      const previous =
        pending?.viewport === viewport &&
        pending.volumeId === volumeId &&
        pending.scrollVolumeId === volumeId &&
        pending.scrollSlabs === scrollSlabs &&
        cameraMatches(pending.camera, viewport.getCamera())
          ? pending
          : undefined;
      const delta = wheel.direction * (invert ? -1 : 1);
      cancel();
      const target = getTarget(viewport, volumeId, (previous?.delta ?? 0) + delta, scrollSlabs);
      if (!target?.targetDelta) {
        if (!previous) original.call(tool, event);
        return;
      }
      if (deferScroll(viewport, volumeId, target, scrollSlabs, volumeId)) return;
      if (previous) {
        utilities.scroll(viewport, { volumeId, delta: target.targetDelta, scrollSlabs });
        return;
      }
      return original.call(tool, event);
    };
    tool.mouseWheelCallback = scroll;
    return () => {
      if (tool.mouseWheelCallback === scroll) tool.mouseWheelCallback = original;
    };
  });
  eventTarget.addEventListener(Enums.Events.IMAGE_VOLUME_MODIFIED, scheduleRetry);
  eventTarget.addEventListener(Enums.Events.IMAGE_LOAD_ERROR, onImageError);
  document.addEventListener('ohif-before-volume-scrollbar-jump', onScrollbarJump);

  return {
    cancel,
    dispose() {
      cancel();
      eventTarget.removeEventListener(Enums.Events.IMAGE_VOLUME_MODIFIED, scheduleRetry);
      eventTarget.removeEventListener(Enums.Events.IMAGE_LOAD_ERROR, onImageError);
      document.removeEventListener('ohif-before-volume-scrollbar-jump', onScrollbarJump);
      restoreTools.forEach(restore => restore());
    },
  };
}
