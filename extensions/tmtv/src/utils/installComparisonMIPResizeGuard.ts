import { COMPARISON_VIEWPORT_IDS_BY_SIDE } from './comparisonViewportIds';

const MIP_VIEWPORT_IDS = ['baselineMIPSagittal', 'followupMIPSagittal'];
const PET_VIEWPORT_IDS = new Set(['baselinePTAxial', 'followupPTAxial']);
type Side = keyof typeof COMPARISON_VIEWPORT_IDS_BY_SIDE;
const mipIdsForSides = (sides: Iterable<Side>) =>
  new Set([...sides].map(side => `${side}MIPSagittal`));
const comparisonViewportIds = new Set<string>(Object.values(COMPARISON_VIEWPORT_IDS_BY_SIDE).flat());
const CAMERA_VECTOR_KEYS = ['focalPoint', 'position', 'viewUp', 'viewPlaneNormal'];

const copyCameraTransform = camera => {
  if (!camera) return null;
  return CAMERA_VECTOR_KEYS.reduce((result, key) => {
    if (Array.isArray(camera[key]) && camera[key].every(Number.isFinite))
      result[key] = [...camera[key]];
    return result;
  }, {});
};

const vectorsDiffer = (first, second) =>
  first?.length !== second?.length || first?.some((value, index) => value !== second[index]);
const cameraTransformChanged = (camera, transform) =>
  Object.entries(transform).some(([key, value]) => vectorsDiffer(camera?.[key], value));
const getActorSignature = viewport => {
  const ids = (viewport?.getActors?.() || [])
    .map(actor => actor?.referencedId || actor?.uid)
    .filter(Boolean);
  return ids.length ? ids.join('|') : null;
};

const pauseSynchronizers = (syncGroupService, viewportIds) => {
  const synchronizers = new Set<any>();
  viewportIds.forEach(viewportId => {
    (syncGroupService?.getSynchronizersForViewport?.(viewportId) || []).forEach(synchronizer => {
      if (synchronizers.has(synchronizer) || synchronizer.isDisabled?.()) return;
      synchronizers.add(synchronizer);
      synchronizer.setEnabled?.(false);
    });
  });
  return synchronizers;
};

const restoreSynchronizers = synchronizers => {
  synchronizers.forEach(synchronizer => {
    try {
      synchronizer.setEnabled?.(true);
    } catch {
      // 布局退出时同步器可能已经销毁。
    }
  });
};

export type ComparisonMIPResizeGuard = {
  capture: (sides?: Iterable<Side>) => void;
  restore: (sides?: Iterable<Side>) => void;
  dispose: () => void;
};

/** 2026-12-24 功能说明：对比布局仅调整尺寸变化的视口，保护 MIP 旋转中心和朝向。 */
export default function installComparisonMIPResizeGuard(
  servicesManager: any,
  isComparisonActive: () => boolean
): ComparisonMIPResizeGuard {
  const { cornerstoneViewportService, syncGroupService } = servicesManager?.services || {};
  const originalPerformResize = cornerstoneViewportService?.performResize;
  const savedTransforms = new Map<string, { transform: any; actorSignature: string | null }>();
  let deferredResize: number | undefined;

  const capture = (sides?: Iterable<Side>) => {
    if (!isComparisonActive()) return;
    const ids = sides ? mipIdsForSides(sides) : MIP_VIEWPORT_IDS;
    ids.forEach(viewportId => {
      try {
        const viewport = cornerstoneViewportService?.getCornerstoneViewport?.(viewportId);
        const transform = copyCameraTransform(viewport?.getCamera?.());
        if (viewport && transform && Object.keys(transform).length) {
          savedTransforms.set(viewportId, {
            transform,
            actorSignature: getActorSignature(viewport),
          });
        }
      } catch {
        // 布局销毁中的视口按缺失处理。
      }
    });
  };

  const restore = (sides?: Iterable<Side>) => {
    if (!isComparisonActive() || !savedTransforms.size) return;
    const ids = sides && mipIdsForSides(sides);
    const pending: { viewportId: string; viewport: any; transform: any }[] = [];
    savedTransforms.forEach(({ transform, actorSignature }, viewportId) => {
      if (ids && !ids.has(viewportId)) return;
      try {
        const viewport = cornerstoneViewportService?.getCornerstoneViewport?.(viewportId);
        const currentSignature = getActorSignature(viewport);
        if (
          !viewport ||
          (actorSignature && currentSignature && actorSignature !== currentSignature) ||
          !cameraTransformChanged(viewport.getCamera?.(), transform)
        )
          return;
        pending.push({ viewportId, viewport, transform });
      } catch {
        // 尚未完成重建的视口等待下一次 Volume 或尺寸事件。
      }
    });
    const synchronizers = pauseSynchronizers(
      syncGroupService,
      pending.map(({ viewportId }) => viewportId)
    );
    try {
      pending.forEach(({ viewport, transform }) => {
        viewport.setCamera?.(transform);
        viewport.render?.();
      });
    } finally {
      restoreSynchronizers(synchronizers);
    }
  };

  /** 2026-12-24 功能说明：复用 ContextPool 的尺寸更新，只对受影响的画布恢复呈现并提交绘制。 */
  const resizeChangedViewports = (service, args) => {
    const engine = service.renderingEngine;
    const implementation = engine?._implementation;
    if (
      !implementation?.contextPool ||
      typeof implementation._resizeVTKViewports !== 'function' ||
      typeof service._getPositionPresentation !== 'function'
    ) {
      return false;
    }

    const viewports = engine.getViewports();
    if (viewports.some(viewport => !comparisonViewportIds.has(viewport.id))) return false;
    const pixelRatio = window.devicePixelRatio || 1;
    const changed = viewports.filter(({ canvas, sWidth, sHeight }) => {
      if (!canvas) return false;
      const width = Math.round(canvas.clientWidth * pixelRatio);
      const height = Math.round(canvas.clientHeight * pixelRatio);
      return (
        width >= 2 &&
        height >= 2 &&
        (canvas.width !== width ||
          canvas.height !== height ||
          (sWidth != null && sWidth !== width) ||
          (sHeight != null && sHeight !== height))
      );
    });
    if (!changed.length) return true;

    // 引擎在已有绘制帧挂起时会跳过 resize，等该帧结束再按实际尺寸重算。
    if (implementation._animationFrameSet) {
      if (deferredResize === undefined) {
        deferredResize = window.requestAnimationFrame(() => {
          deferredResize = undefined;
          if (isComparisonActive()) guardedPerformResize.apply(service, args);
        });
      }
      return true;
    }

    const viewportIds = changed.map(viewport => viewport.id);
    const synchronizers = pauseSynchronizers(syncGroupService, viewportIds);
    try {
      const presentations = changed.map(viewport => {
        try {
          // 2026-12-24 功能说明：复用 PET 视口调整大小时保留世界坐标相机，避免按切片引用再次跳层。
          if (PET_VIEWPORT_IDS.has(viewport.id)) return undefined;
          const presentation = service._getPositionPresentation(viewport.id);
          if (presentation?.viewReference) delete presentation.viewReference.sliceIndex;
          return presentation;
        } catch {
          // 新挂载的视口可能尚未绑定体数据，仍然需要更新画布尺寸。
          return undefined;
        }
      });
      // 原生 resize 按 backing canvas 查找尺寸变化；若只有引擎尺寸过期，先更新其离屏尺寸。
      const staleEngineSizes = changed.filter(
        ({ canvas, sWidth, sHeight }) =>
          (canvas.width !== sWidth || canvas.height !== sHeight) &&
          canvas.width === Math.round(canvas.clientWidth * pixelRatio) &&
          canvas.height === Math.round(canvas.clientHeight * pixelRatio)
      );
      implementation._resizeVTKViewports(changed, true, false);
      if (staleEngineSizes.length) {
        for (const viewport of staleEngineSizes) {
          viewport.sWidth = viewport.canvas.width;
          viewport.sHeight = viewport.canvas.height;
        }
        implementation._resize(staleEngineSizes);
      }
      changed.forEach((viewport, index) => {
        const positionPresentation = presentations[index];
        if (positionPresentation) {
          service.setPresentations(viewport.id, { positionPresentation });
        }
      });
      engine.renderViewports(viewportIds);
    } finally {
      restoreSynchronizers(synchronizers);
    }
    return true;
  };

  const guardedPerformResize = function (...args) {
    if (!isComparisonActive()) return originalPerformResize.apply(this, args);
    const currentTransforms = new Map<string, { viewport: any; transform: any }>();
    MIP_VIEWPORT_IDS.forEach(viewportId => {
      try {
        const viewport = cornerstoneViewportService.getCornerstoneViewport?.(viewportId);
        const transform = copyCameraTransform(viewport?.getCamera?.());
        if (viewport && transform && Object.keys(transform).length)
          currentTransforms.set(viewportId, { viewport, transform });
      } catch {
        // 布局销毁中的视口按缺失处理。
      }
    });
    const synchronizers = pauseSynchronizers(syncGroupService, [...currentTransforms.keys()]);
    try {
      try {
        if (resizeChangedViewports(this, args)) return;
      } catch (error) {
        console.warn('[TMTV] 按视口调整尺寸失败，恢复整网格尺寸。', error);
      }
      return originalPerformResize.apply(this, args);
    } finally {
      currentTransforms.forEach(({ viewport, transform }) => {
        try {
          if (cameraTransformChanged(viewport.getCamera?.(), transform)) {
            viewport.setCamera?.(transform);
            viewport.render?.();
          }
        } catch {
          // resize 过程中被替换的视口不再恢复。
        }
      });
      restoreSynchronizers(synchronizers);
    }
  };

  if (typeof originalPerformResize === 'function')
    cornerstoneViewportService.performResize = guardedPerformResize;
  const dispose = () => {
    if (deferredResize !== undefined) {
      window.cancelAnimationFrame(deferredResize);
      deferredResize = undefined;
    }
    if (cornerstoneViewportService?.performResize === guardedPerformResize)
      cornerstoneViewportService.performResize = originalPerformResize;
    savedTransforms.clear();
  };
  return { capture, restore, dispose };
}
