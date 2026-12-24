import { Enums } from '@cornerstonejs/core';
import { SynchronizerManager } from '@cornerstonejs/tools';
import isComparisonViewportInitializing from './isComparisonViewportInitializing';

export const TMTV_SAME_STUDY_CAMERA_TYPE = 'tmtvsamestudycamera';

const validPoint = point => point?.length === 3 && Array.from(point).every(Number.isFinite);

/**
 * 2026-12-24 功能说明：对比布局重建视口首帧前不传播临时相机，独立缩放仍单独同步。
 * 普通布局在关闭独立缩放同步时仍沿用原来的完整相机同步。
 */
export function syncTMTVSameStudyCamera(
  _sync,
  source,
  target,
  event,
  { servicesManager, syncScaleWhenZoomSyncOff = false }: {
    servicesManager?: any;
    syncScaleWhenZoomSyncOff?: boolean;
  } = {}
) {
  const camera = event?.detail?.camera;
  const { cornerstoneViewportService, customizationService } = servicesManager?.services || {};
  const targetViewport = cornerstoneViewportService?.getCornerstoneViewport?.(target?.viewportId);
  if (!camera || !targetViewport) return;
  if (/^(baseline|followup)/.test(source?.viewportId)) {
    const sourceViewport = cornerstoneViewportService.getCornerstoneViewport(source.viewportId);
    if (isComparisonViewportInitializing(sourceViewport)) return;
  }

  if (
    syncScaleWhenZoomSyncOff &&
    customizationService?.getCustomization('syncSettings')?.zoomSync !== true
  ) {
    targetViewport.setCamera(camera);
    targetViewport.render?.();
    return;
  }

  const previous = event?.detail?.previousCamera;
  if (!previous) {
    return;
  }

  const keys = [
    'focalPoint',
    'position',
    'viewUp',
    'viewPlaneNormal',
    'flipHorizontal',
    'flipVertical',
  ];
  if (keys.every(key => JSON.stringify(camera[key]) === JSON.stringify(previous[key]))) {
    return;
  }

  if (
    !validPoint(camera.focalPoint) ||
    !validPoint(camera.position) ||
    !validPoint(camera.viewUp) ||
    !validPoint(camera.viewPlaneNormal)
  ) {
    return;
  }

  const current = targetViewport.getCamera?.();
  if (!validPoint(current?.focalPoint) || !validPoint(current?.position)) {
    return;
  }

  const patch: any = {
    focalPoint: [...camera.focalPoint],
    position: [...camera.position],
    viewUp: [...camera.viewUp],
    viewPlaneNormal: [...camera.viewPlaneNormal],
  };
  for (const flag of ['flipHorizontal', 'flipVertical']) {
    if (typeof camera[flag] === 'boolean') {
      patch[flag] = camera[flag];
    }
  }

  if (Object.keys(patch).every(key => JSON.stringify(patch[key]) === JSON.stringify(current[key]))) {
    return;
  }

  targetViewport.setCamera(patch);
  targetViewport.render?.();
}

/** 2026-09-01 功能说明：使用官方同步器生命周期管理相机事件和视口销毁。 */
export default function createTMTVSameStudyCameraSynchronizer(id, options) {
  return SynchronizerManager.createSynchronizer(
    id,
    Enums.Events.CAMERA_MODIFIED,
    syncTMTVSameStudyCamera,
    options
  );
}
