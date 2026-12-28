import { cache, Enums } from '@cornerstonejs/core';
import initialState from './TMTVComparisonInitialState';
import createComparisonCameraSynchronizer, {
  COMPARISON_CAMERA_TYPE,
} from '../utils/createComparisonCameraSynchronizer';
import applyTMTVZoomSync from '../utils/applyTMTVZoomSync';
import {
  setTMTVSynchronizedZoomListener,
  setTMTVZoomLayoutSuspended,
  type TMTVSynchronizedZoom,
} from '../utils/createTMTVZoomSynchronizer';
import createTMTVSameStudyCameraSynchronizer, {
  TMTV_SAME_STUDY_CAMERA_TYPE,
} from '../utils/createTMTVSameStudyCameraSynchronizer';
import fitComparisonViewports, {
  reconcileComparisonViewportScales,
} from '../utils/fitComparisonViewports';
import { COMPARISON_VIEWPORT_IDS_BY_SIDE } from '../utils/comparisonViewportIds';
import { TMTV_COMPARE_PROTOCOL_ID } from '../utils/comparisonLayouts';
import installComparisonMIPResizeGuard, {
  ComparisonMIPResizeGuard,
} from '../utils/installComparisonMIPResizeGuard';

export type TMTVComparisonSide = 'baseline' | 'followup';
type TMTVComparisonModality = 'CT' | 'PT' | 'Fusion' | 'MIP';

type TMTVComparisonState = {
  isComparisonMode: boolean;
  activeSide: TMTVComparisonSide;
  activeViewportId: string | null;
};

type TMTVComparisonListener = (state: TMTVComparisonState) => void;

const VIEWPORT_IDS_BY_SIDE: Record<TMTVComparisonSide, readonly string[]> =
  COMPARISON_VIEWPORT_IDS_BY_SIDE;

const VIEWPORT_IDS_BY_SIDE_AND_MODALITY: Record<
  TMTVComparisonSide,
  Record<TMTVComparisonModality, string>
> = {
  baseline: {
    CT: 'baselineCTAxial',
    PT: 'baselinePTAxial',
    Fusion: 'baselineFusionAxial',
    MIP: 'baselineMIPSagittal',
  },
  followup: {
    CT: 'followupCTAxial',
    PT: 'followupPTAxial',
    Fusion: 'followupFusionAxial',
    MIP: 'followupMIPSagittal',
  },
};

const COMPARISON_SYNC_IDS = [
  'tmtvCompareCameraCT',
  'tmtvCompareCameraPT',
  'tmtvCompareCameraFusion',
  'tmtvCompareCameraMIP',
  'tmtvCompareVOICT',
  'tmtvCompareVOIPT',
  'tmtvCompareVOIFusion',
  'tmtvCompareVOIMIP',
];

const COMPARISON_VIEWPORT_PAIRS = [
  {
    modality: 'CT',
    viewportIds: [VIEWPORT_IDS_BY_SIDE.baseline[0], VIEWPORT_IDS_BY_SIDE.followup[0]],
  },
  {
    modality: 'PT',
    viewportIds: [VIEWPORT_IDS_BY_SIDE.baseline[1], VIEWPORT_IDS_BY_SIDE.followup[1]],
  },
  {
    modality: 'Fusion',
    viewportIds: [VIEWPORT_IDS_BY_SIDE.baseline[2], VIEWPORT_IDS_BY_SIDE.followup[2]],
  },
  {
    modality: 'MIP',
    viewportIds: [VIEWPORT_IDS_BY_SIDE.baseline[3], VIEWPORT_IDS_BY_SIDE.followup[3]],
  },
];

const normalizeSide = (side?: string | null): TMTVComparisonSide | null => {
  if (!side) {
    return null;
  }

  const normalized = side.toLowerCase().replace(/[-_\s]/g, '');
  if (normalized === 'baseline') {
    return 'baseline';
  }
  if (normalized === 'followup') {
    return 'followup';
  }

  return null;
};

const normalizeModality = (modality?: string | null): TMTVComparisonModality | null => {
  if (!modality) {
    return null;
  }

  const normalized = modality.toLowerCase();
  if (normalized === 'ct') {
    return 'CT';
  }
  if (normalized === 'pt' || normalized === 'pet') {
    return 'PT';
  }
  if (normalized === 'fusion') {
    return 'Fusion';
  }
  if (normalized === 'mip') {
    return 'MIP';
  }

  return null;
};

class TMTVComparisonService {
  /** 2026-08-31 功能说明：捕获首次鼠标、滚轮或键盘操作前的状态，避开初始化异步调窗尚未完成的时机。 */
  private captureInitialState = (event?: Event) => {
    if (!this.isComparisonProtocolActive()) return;
    const viewportService = this.servicesManager?.services?.cornerstoneViewportService;
    const stageId =
      this.servicesManager?.services?.hangingProtocolService?.getActiveProtocol?.()?.stage?.id;
    const viewportIds = [...VIEWPORT_IDS_BY_SIDE.baseline, ...VIEWPORT_IDS_BY_SIDE.followup];
    if (event?.type !== 'keydown' && event?.target) {
      const target = event.target as Node;
      const insideComparisonViewport = viewportIds.some(id => {
        const element = viewportService?.getCornerstoneViewport(id)?.element;
        return element === target || element?.contains?.(target);
      });
      if (!insideComparisonViewport) return;
    } else if (event?.type === 'keydown') {
      const activeViewportId =
        this.servicesManager?.services?.viewportGridService?.getState?.()?.activeViewportId;
      if (!viewportIds.includes(activeViewportId)) return;
    }
    this.captureComparisonScaleReferences();
    this.mipResizeGuard?.capture();
    this.comparisonInteractionStarted = true;
    if (this.initialFitTimer) {
      clearTimeout(this.initialFitTimer);
      this.initialFitTimer = null;
    }
    for (const id of viewportIds) {
      try {
        initialState.capture(viewportService?.getCornerstoneViewport(id), stageId);
      } catch {
        // 正在加载或已销毁的视口等待下次就绪的交互。
      }
    }
  };
  private servicesManager: any = null;
  private viewportSubscription: { unsubscribe: () => void } | null = null;
  private gridSubscription: { unsubscribe: () => void } | null = null;
  private initialFitTimer: ReturnType<typeof setTimeout> | null = null;
  private initialFitAttempt = 0;
  private scaleReconcileTimer: ReturnType<typeof setTimeout> | null = null;
  private scaleReconcileAttempt = 0;
  private scaleReconcileSides = new Set<TMTVComparisonSide>();
  private viewportGridGeometry = new Map<string, string>();
  private comparisonScaleReferences = new Map<string, { current: number; initial: number }>();
  // 2026-12-28 功能说明：单视口只记录同步 Zoom，完整布局 CT 初始尺度单独保留供还原换算。
  private oneUpInitialScales = new Map<
    TMTVComparisonSide,
    { viewportId: string; initial: number }
  >();
  private oneUpSynchronizedZooms = new Map<
    TMTVComparisonSide,
    { viewportId: string; initial: number; zoom: number }
  >();
  private synchronizedZoomSubscriptions: { unsubscribe: () => void }[] = [];
  private fittedViewports = new WeakMap<object, string>();
  private comparisonInteractionStarted = false;
  private mipResizeGuard: ComparisonMIPResizeGuard | null = null;
  private viewportResizeBindings = new Map<
    string,
    {
      element: HTMLElement;
      observer: ResizeObserver;
      width: number;
      height: number;
    }
  >();
  private voiBindings = new Map<string, { element: HTMLElement; handler: EventListener }>();
  private applyingVoi = false;
  private pendingInitialPetVoi = new Set<string>();

  /** 2026-12-10 功能说明：图层绑定期间保留各检查的 PET 初始窗位，完成后恢复手动调窗同步。 */
  public setInitialPetVoiPending(viewportId: string, pending: boolean): void {
    if (pending) this.pendingInitialPetVoi.add(viewportId);
    else this.pendingInitialPetVoi.delete(viewportId);
  }

  /** 2026-08-31 功能说明：批量重置期间暂停跨检查调窗回传，异常时也恢复原状态。 */
  public withVOISyncPaused<T>(callback: () => T): T {
    const previous = this.applyingVoi;
    this.applyingVoi = true;
    try {
      return callback();
    } finally {
      this.applyingVoi = previous;
    }
  }

  /** 2026-09-09 功能说明：将当前 MIP 相机登记为布局重建基准，供重置等显式操作完成后刷新。 */
  public captureMIPCameraState(): void {
    this.mipResizeGuard?.capture();
  }

  private listeners = new Set<TMTVComparisonListener>();
  private state: TMTVComparisonState = {
    isComparisonMode: false,
    activeSide: 'baseline',
    activeViewportId: null,
  };

  /**
   * 2026-08-31 功能说明：初始化两次检查对比状态服务，只保存 servicesManager 引用并在退出模式时释放。
   */
  public init(servicesManager: any) {
    initialState.clear();
    this.mipResizeGuard?.dispose();
    this.mipResizeGuard = null;
    if (this.initialFitTimer) clearTimeout(this.initialFitTimer);
    if (this.scaleReconcileTimer) clearTimeout(this.scaleReconcileTimer);
    this.initialFitTimer = null;
    this.scaleReconcileTimer = null;
    this.initialFitAttempt = 0;
    this.scaleReconcileAttempt = 0;
    this.scaleReconcileSides.clear();
    this.viewportGridGeometry.clear();
    this.comparisonScaleReferences.clear();
    this.fittedViewports = new WeakMap();
    this.comparisonInteractionStarted = false;
    setTMTVZoomLayoutSuspended(false);
    this.viewportSubscription?.unsubscribe();
    this.viewportSubscription = null;
    this.gridSubscription?.unsubscribe();
    this.gridSubscription = null;
    this.clearViewportResizeBindings();
    this.clearVoiBindings();
    this.servicesManager = servicesManager || null;
    this.clearSynchronizedZoomTracking();
    if (this.servicesManager) {
      setTMTVSynchronizedZoomListener(this.recordSynchronizedOneUpZoom);
      const { customizationService, hangingProtocolService } = this.servicesManager.services;
      const customizationEvent = customizationService?.EVENTS?.MODE_CUSTOMIZATION_MODIFIED;
      if (customizationEvent) {
        this.synchronizedZoomSubscriptions.push(
          customizationService.subscribe(customizationEvent, () => {
            if (!this.isCrossStudyZoomSyncEnabled()) {
              this.oneUpSynchronizedZooms.clear();
            }
          })
        );
      }
      const protocolEvent = hangingProtocolService?.EVENTS?.PROTOCOL_CHANGED;
      if (protocolEvent) {
        this.synchronizedZoomSubscriptions.push(
          hangingProtocolService.subscribe(protocolEvent, () => {
            this.oneUpSynchronizedZooms.clear();
            this.oneUpInitialScales.clear();
          })
        );
      }
    }
    // 2026-09-08 功能说明：在全局延迟 resize 的同步边界内保护对比 MIP 相机，并在模式退出时还原原方法。
    this.mipResizeGuard = installComparisonMIPResizeGuard(this.servicesManager, () =>
      this.isComparisonProtocolActive()
    );
    // 2026-09-01 功能说明：挂片协议创建视口前注册同检查相机同步器，避免回退到完整相机复制。
    servicesManager?.services?.syncGroupService?.addSynchronizerType?.(
      TMTV_SAME_STUDY_CAMERA_TYPE,
      createTMTVSameStudyCameraSynchronizer
    );
    if (typeof document !== 'undefined') {
      for (const event of ['pointerdown', 'wheel', 'keydown']) {
        document.addEventListener(event, this.captureInitialState, true);
      }
    }
    const viewportService = servicesManager?.services?.cornerstoneViewportService;
    if (viewportService?.EVENTS?.VIEWPORT_VOLUMES_CHANGED) {
      this.viewportSubscription = viewportService.subscribe(
        viewportService.EVENTS.VIEWPORT_VOLUMES_CHANGED,
        ({ viewportInfo } = {}) => {
          const side = this.getSideForViewportId(viewportInfo?.getViewportId?.());
          if (side) this.mipResizeGuard?.restore([side]);
          this.refreshViewportResizeBindings();
          this.applyComparisonStudySyncFromSettings();
          this.scheduleInitialViewportFit();
          if (side) this.scheduleViewportScaleReconciliation([side]);
          if (side) this.mipResizeGuard?.capture([side]);
        }
      );
    }
    const viewportGridService = servicesManager?.services?.viewportGridService;
    this.getChangedGridSides();
    if (viewportGridService?.EVENTS?.GRID_STATE_CHANGED) {
      this.gridSubscription = viewportGridService.subscribe(
        viewportGridService.EVENTS.GRID_STATE_CHANGED,
        () => {
          const sides = this.getChangedGridSides();
          this.mipResizeGuard?.capture(sides);
          this.refreshViewportResizeBindings();
          // 2026-10-12 功能说明：布局变化后重新建立跨检查同步组，确保折叠/恢复后滚轮同步生效
          // 当两侧都折叠为1x1时，强制启用跨检查同步（忽略用户设置），
          // 因为此时用户必然需要左右对比滚动翻页
          this._applyComparisonSyncForCollapsedLayout();
          if (sides.size) this.scheduleViewportScaleReconciliation(sides);
        }
      );
    }
    this.refreshViewportResizeBindings();
    this.scheduleInitialViewportFit();
    this.syncFromActiveViewport();
  }

  /** 2026-09-01 功能说明：合并加载/resize 事件，用户交互前仅保留一个可取消的初始 fit 任务。 */
  private scheduleInitialViewportFit(resetAttempts = true) {
    if (!this.isComparisonProtocolActive() || this.comparisonInteractionStarted) return;
    if (resetAttempts) this.initialFitAttempt = 0;
    if (this.initialFitTimer) clearTimeout(this.initialFitTimer);
    this.initialFitTimer = setTimeout(() => {
      this.initialFitTimer = null;
      if (!this.isComparisonProtocolActive() || this.comparisonInteractionStarted) return;
      try {
        fitComparisonViewports(this.servicesManager, this.fittedViewports);
      } catch (error) {
        console.warn('[TMTVComparisonService] 初始化对比视口尺寸失败', error);
      }
      this.initialFitAttempt++;
      if (this.initialFitAttempt < 8 && !this.comparisonInteractionStarted) {
        this.scheduleInitialViewportFit(false);
      }
    }, 250);
  }

  /** 2026-12-24 功能说明：仅在该侧完整显示时保存 CT 尺度，避免放大后的相机覆盖还原基准。 */
  private captureComparisonScaleReferences() {
    const { viewportGridService } = this.servicesManager?.services || {};
    const viewports = viewportGridService?.getState?.()?.viewports;
    for (const side of ['baseline', 'followup'] as const) {
      if (!VIEWPORT_IDS_BY_SIDE[side].every(viewportId => viewports?.has(viewportId))) continue;
      if (this.oneUpSynchronizedZooms.has(side)) {
        continue;
      }
      this.captureComparisonScaleReference(side);
    }
  }

  /** 2026-12-24 功能说明：记录仍有效的 CT 尺度，视口卸载中的相机无需再保存。 */
  private captureComparisonScaleReference(side: TMTVComparisonSide) {
    try {
      const service = this.servicesManager?.services?.cornerstoneViewportService;
      const viewport = service?.getCornerstoneViewport?.(`${side}CTAxial`);
      const current = viewport?.getCamera?.()?.parallelScale;
      const initial = viewport?.initialCamera?.parallelScale;
      if (Number.isFinite(current) && current > 0 && Number.isFinite(initial) && initial > 0) {
        this.comparisonScaleReferences.set(side, { current, initial });
        return true;
      }
    } catch {
      // 正在卸载的视口不再作为尺度基准。
    }
    return false;
  }

  private isCrossStudyZoomSyncEnabled(): boolean {
    const settings =
      this.servicesManager?.services?.customizationService?.getCustomization?.('syncSettings');
    return (
      this.isComparisonProtocolActive() &&
      settings?.zoomSync === true &&
      settings?.comparisonStudySync === true
    );
  }

  /** 2026-12-28 功能说明：退出模式或重新初始化时释放同步通知及临时尺度记录。 */
  private clearSynchronizedZoomTracking() {
    setTMTVSynchronizedZoomListener(undefined);
    this.synchronizedZoomSubscriptions.forEach(subscription => subscription.unsubscribe());
    this.synchronizedZoomSubscriptions = [];
    this.oneUpSynchronizedZooms.clear();
    this.oneUpInitialScales.clear();
  }

  private isComparisonGridStable(): boolean {
    const viewports = this.servicesManager?.services?.viewportGridService?.getState?.()?.viewports;
    if (!viewports) {
      return false;
    }
    return Object.values(VIEWPORT_IDS_BY_SIDE)
      .flat()
      .every(viewportId => {
        const viewport = viewports.get(viewportId);
        const geometry =
          viewport && [viewport.x, viewport.y, viewport.width, viewport.height].join(',');
        return geometry === this.viewportGridGeometry.get(viewportId);
      });
  }

  /** 2026-12-28 功能说明：仅使用首帧已绘制、画布尺寸及 DOM 绑定均有效的当前视口。 */
  private getStableZoomViewport(viewportId: string) {
    const viewport =
      this.servicesManager?.services?.cornerstoneViewportService?.getCornerstoneViewport?.(
        viewportId
      );
    const canvas = viewport?.canvas;
    const binding = this.viewportResizeBindings.get(viewportId);
    if (
      !viewport ||
      viewport.id !== viewportId ||
      viewport.isDisabled ||
      viewport.viewportStatus !== Enums.ViewportStatus.RENDERED ||
      !viewport.element?.isConnected ||
      binding?.element !== viewport.element ||
      Math.abs(binding.width - viewport.element.clientWidth) >= 1 ||
      Math.abs(binding.height - viewport.element.clientHeight) >= 1 ||
      !canvas
    ) {
      return;
    }
    const pixelRatio = window.devicePixelRatio || 1;
    const width = Math.round(canvas.clientWidth * pixelRatio);
    const height = Math.round(canvas.clientHeight * pixelRatio);
    if (
      width < 2 ||
      height < 2 ||
      canvas.width !== width ||
      canvas.height !== height ||
      (viewport.sWidth != null && viewport.sWidth !== width) ||
      (viewport.sHeight != null && viewport.sHeight !== height)
    ) {
      return;
    }
    return viewport;
  }

  /**
   * 2026-12-28 功能说明：记录稳定单视口的实际同步 Zoom，完整布局的新同步操作可接管旧待恢复记录。
   */
  private recordSynchronizedOneUpZoom = (result: TMTVSynchronizedZoom) => {
    if (
      result.servicesManager !== this.servicesManager ||
      !this.isCrossStudyZoomSyncEnabled() ||
      !this.comparisonInteractionStarted ||
      this.initialFitTimer !== null ||
      this.scaleReconcileTimer !== null ||
      this.scaleReconcileSides.size ||
      !Number.isFinite(result.zoom) ||
      result.zoom <= 0
    ) {
      return;
    }
    const sourceSide = this.getSideForViewportId(result.sourceViewportId);
    const targetSide = this.getSideForViewportId(result.targetViewportId);
    if (
      !sourceSide ||
      !targetSide ||
      sourceSide === targetSide ||
      !VIEWPORT_IDS_BY_SIDE[sourceSide].includes(result.sourceViewportId) ||
      !VIEWPORT_IDS_BY_SIDE[targetSide].includes(result.targetViewportId)
    ) {
      return;
    }

    const viewports = this.servicesManager.services.viewportGridService.getState().viewports;
    if (
      !viewports ||
      (viewports.size >= 8 && !this.oneUpSynchronizedZooms.size) ||
      !this.isComparisonGridStable()
    ) {
      return;
    }
    const source = this.getStableZoomViewport(result.sourceViewportId);
    const target = this.getStableZoomViewport(result.targetViewportId);
    if (!source || !target) {
      return;
    }
    if (!viewports.has(source.id) || !viewports.has(target.id)) {
      return;
    }

    const sides = [sourceSide, targetSide];
    const fullLayout = sides.every(side =>
      VIEWPORT_IDS_BY_SIDE[side].every(id => viewports.has(id))
    );
    if (fullLayout) {
      if (
        !this.oneUpSynchronizedZooms.size ||
        !sides.every(side => VIEWPORT_IDS_BY_SIDE[side].every(id => this.getStableZoomViewport(id)))
      ) {
        return;
      }
      // 2026-12-28 功能说明：完整布局的新跨检查缩放接管旧记录，先确认两侧原始 CT 基准均可换算。
      const references = sides.map(side => {
        const initial =
          this.oneUpSynchronizedZooms.get(side)?.initial ??
          this.comparisonScaleReferences.get(side)?.initial;
        return { side, initial, current: initial / result.zoom };
      });
      if (
        references.some(
          ({ initial, current }) =>
            !Number.isFinite(initial) || initial <= 0 || !Number.isFinite(current) || current <= 0
        )
      ) {
        return;
      }
      for (const { side, initial, current } of references) {
        this.comparisonScaleReferences.set(side, { initial, current });
        if (this.oneUpSynchronizedZooms.delete(side)) {
          this.oneUpInitialScales.delete(side);
        }
      }
      return;
    }

    for (const [side, viewport] of [
      [sourceSide, source],
      [targetSide, target],
    ] as const) {
      const sideIds = VIEWPORT_IDS_BY_SIDE[side].filter(id => viewports.has(id));
      // 2026-12-28 功能说明：另一检查仍为单视口时，仅替换本侧已有待恢复 Zoom，不提前消费记录。
      const pending = this.oneUpSynchronizedZooms.get(side);
      if (
        pending &&
        sideIds.length === VIEWPORT_IDS_BY_SIDE[side].length &&
        sideIds.includes(pending.viewportId) &&
        sideIds.every(id => this.getStableZoomViewport(id))
      ) {
        const current = pending.initial / result.zoom;
        if (Number.isFinite(current) && current > 0) {
          this.oneUpSynchronizedZooms.set(side, { ...pending, zoom: result.zoom });
        }
        continue;
      }
      // 2026-12-28 功能说明：另一检查仍为单视口时，用最新同步 Zoom 更新已恢复侧的 CT 尺度参考。
      const otherSide = side === sourceSide ? targetSide : sourceSide;
      if (
        !pending &&
        sideIds.length === VIEWPORT_IDS_BY_SIDE[side].length &&
        VIEWPORT_IDS_BY_SIDE[otherSide].filter(id => viewports.has(id)).length === 1 &&
        sideIds.every(id => {
          const stableViewport = this.getStableZoomViewport(id);
          const scale = stableViewport?.getCamera?.()?.parallelScale;
          const initialScale = stableViewport?.initialCamera?.parallelScale;
          return (
            Number.isFinite(scale) && scale > 0 && Number.isFinite(initialScale) && initialScale > 0
          );
        })
      ) {
        const initial = this.comparisonScaleReferences.get(side)?.initial;
        const current = initial / result.zoom;
        if (Number.isFinite(initial) && initial > 0 && Number.isFinite(current) && current > 0) {
          this.comparisonScaleReferences.set(side, { initial, current });
        }
        continue;
      }
      if (sideIds.length !== 1 || sideIds[0] !== viewport.id) {
        continue;
      }
      const basis = this.oneUpInitialScales.get(side);
      const initial =
        basis?.viewportId === viewport.id
          ? basis.initial
          : this.comparisonScaleReferences.get(side)?.initial;
      if (!Number.isFinite(initial) || initial <= 0) {
        continue;
      }
      const current = initial / result.zoom;
      if (!Number.isFinite(current) || current <= 0) {
        continue;
      }
      this.oneUpSynchronizedZooms.set(side, {
        viewportId: viewport.id,
        initial,
        zoom: result.zoom,
      });
    }
  };

  /** 2026-12-28 功能说明：通过临时参考 Map 换算恢复尺度，保留完整布局原始尺度快照。 */
  private getScaleReconciliationReferences() {
    if (!this.isCrossStudyZoomSyncEnabled() || !this.oneUpSynchronizedZooms.size) {
      return this.comparisonScaleReferences;
    }
    const references = new Map(this.comparisonScaleReferences);
    const viewports = this.servicesManager.services.viewportGridService.getState().viewports;
    for (const side of this.scaleReconcileSides) {
      const saved = this.oneUpSynchronizedZooms.get(side);
      if (!saved || !viewports.has(saved.viewportId)) {
        continue;
      }
      const current = saved.initial / saved.zoom;
      if (!Number.isFinite(current) || current <= 0) {
        continue;
      }
      references.set(side, { initial: saved.initial, current });
    }
    return references;
  }

  /** 2026-12-28 功能说明：完整恢复且所有相机尺度校正成功后，仅消费已恢复一侧的同步记录。 */
  private consumeRestoredOneUpZooms() {
    if (!this.isCrossStudyZoomSyncEnabled() || !this.isComparisonGridStable()) {
      return;
    }
    const viewports = this.servicesManager.services.viewportGridService.getState().viewports;
    for (const side of this.scaleReconcileSides) {
      const saved = this.oneUpSynchronizedZooms.get(side);
      if (!saved || !VIEWPORT_IDS_BY_SIDE[side].every(id => viewports.has(id))) {
        continue;
      }
      const current = saved.initial / saved.zoom;
      if (!Number.isFinite(current) || current <= 0) {
        continue;
      }
      const matches = VIEWPORT_IDS_BY_SIDE[side].every(id => {
        const viewport = this.getStableZoomViewport(id);
        const initialScale = viewport?.initialCamera?.parallelScale;
        const currentScale = viewport?.getCamera?.()?.parallelScale;
        return (
          Number.isFinite(initialScale) &&
          initialScale > 0 &&
          Number.isFinite(currentScale) &&
          currentScale > 0 &&
          Math.abs(initialScale - saved.initial) <=
            Math.max(1, saved.initial) * Number.EPSILON * 32 &&
          Math.abs(currentScale - current) <= Math.max(1, current) * Number.EPSILON * 32
        );
      });
      if (!matches || !this.captureComparisonScaleReference(side)) {
        continue;
      }
      this.oneUpSynchronizedZooms.delete(side);
      this.oneUpInitialScales.delete(side);
    }
  }

  /** 2026-12-24 功能说明：重置后替换布局尺度参照，撤销会回写旧缩放的待执行校正。 */
  public recordComparisonViewReset(sides: TMTVComparisonSide[]) {
    const viewports = this.servicesManager?.services?.viewportGridService?.getState?.()?.viewports;
    for (const side of sides) {
      this.oneUpSynchronizedZooms.delete(side);
      if (VIEWPORT_IDS_BY_SIDE[side].every(id => viewports?.has(id))) {
        this.oneUpInitialScales.delete(side);
      }
      this.scaleReconcileSides.delete(side);
      this.comparisonScaleReferences.delete(side);
      this.captureComparisonScaleReference(side);
    }
    if (!this.scaleReconcileSides.size && this.scaleReconcileTimer) {
      clearTimeout(this.scaleReconcileTimer);
      this.scaleReconcileTimer = null;
      setTMTVZoomLayoutSuspended(false);
    }
  }

  /** 2026-12-24 功能说明：通过布局坐标和视口增减识别实际变化的检查侧。 */
  private getChangedGridSides() {
    const state = this.servicesManager?.services?.viewportGridService?.getState?.();
    const next = new Map<string, string>();
    const changed = new Set<TMTVComparisonSide>();
    for (const side of ['baseline', 'followup'] as const) {
      for (const viewportId of VIEWPORT_IDS_BY_SIDE[side]) {
        const viewport = state?.viewports?.get(viewportId);
        const geometry =
          viewport && [viewport.x, viewport.y, viewport.width, viewport.height].join(',');
        if (geometry !== undefined) next.set(viewportId, geometry);
        if (geometry !== this.viewportGridGeometry.get(viewportId)) changed.add(side);
      }
      const visibleIds = VIEWPORT_IDS_BY_SIDE[side].filter(id => next.has(id));
      if (
        visibleIds.length === 1 &&
        VIEWPORT_IDS_BY_SIDE[side].every(id => this.viewportGridGeometry.has(id))
      ) {
        const saved = this.oneUpSynchronizedZooms.get(side);
        if (saved && saved.viewportId !== visibleIds[0]) {
          this.oneUpSynchronizedZooms.delete(side);
        }
        const initial = this.comparisonScaleReferences.get(side)?.initial;
        if (Number.isFinite(initial) && initial > 0) {
          this.oneUpInitialScales.set(side, { viewportId: visibleIds[0], initial });
        } else {
          this.oneUpInitialScales.delete(side);
        }
      } else if (
        visibleIds.length === VIEWPORT_IDS_BY_SIDE[side].length &&
        !this.oneUpSynchronizedZooms.has(side)
      ) {
        this.oneUpInitialScales.delete(side);
      }
    }
    this.viewportGridGeometry = next;
    return changed;
  }

  /** 2026-12-24 功能说明：合并布局和尺寸事件，仅复核发生变化的一侧，快速切换时累计两侧。 */
  private scheduleViewportScaleReconciliation(sides?: Iterable<TMTVComparisonSide>) {
    if (!this.isComparisonProtocolActive()) {
      this.scaleReconcileSides.clear();
      setTMTVZoomLayoutSuspended(false);
      return;
    }
    if (sides) {
      for (const side of sides) this.scaleReconcileSides.add(side);
      this.scaleReconcileAttempt = 0;
      setTMTVZoomLayoutSuspended(true);
    }
    if (this.scaleReconcileTimer) clearTimeout(this.scaleReconcileTimer);
    this.scaleReconcileTimer = setTimeout(() => {
      this.scaleReconcileTimer = null;
      if (!this.isComparisonProtocolActive()) {
        this.scaleReconcileSides.clear();
        setTMTVZoomLayoutSuspended(false);
        return;
      }
      try {
        this.mipResizeGuard?.restore(this.scaleReconcileSides);
        reconcileComparisonViewportScales(
          this.servicesManager,
          this.getScaleReconciliationReferences(),
          this.scaleReconcileSides
        );
        this.mipResizeGuard?.capture(this.scaleReconcileSides);
        if (this.scaleReconcileAttempt >= 3) {
          this.consumeRestoredOneUpZooms();
        }
      } catch (error) {
        console.warn('[TMTVComparisonService] 布局恢复后对齐视口尺度失败', error);
      }
      this.scaleReconcileAttempt++;
      if (this.scaleReconcileAttempt < 4) {
        this.scheduleViewportScaleReconciliation();
      } else {
        this.scaleReconcileSides.clear();
        setTMTVZoomLayoutSuspended(false);
      }
    }, 150);
  }

  /** 2026-09-04 功能说明：监听对比视口容器尺寸，侧栏开合后按同侧 CT 恢复 PET/Fusion/MIP 尺度。 */
  private refreshViewportResizeBindings() {
    if (typeof ResizeObserver === 'undefined') return;
    const viewportService = this.servicesManager?.services?.cornerstoneViewportService;
    const viewportIds = [...VIEWPORT_IDS_BY_SIDE.baseline, ...VIEWPORT_IDS_BY_SIDE.followup];
    const activeIds = new Set(viewportIds);

    this.viewportResizeBindings.forEach((binding, viewportId) => {
      let currentElement: HTMLElement | undefined;
      try {
        currentElement = viewportService?.getCornerstoneViewport?.(viewportId)?.element;
      } catch {
        // 已销毁视口按缺失处理。
      }
      if (activeIds.has(viewportId) && currentElement === binding.element) return;
      binding.observer.disconnect();
      this.viewportResizeBindings.delete(viewportId);
    });

    viewportIds.forEach(viewportId => {
      if (this.viewportResizeBindings.has(viewportId)) return;
      let element: HTMLElement | undefined;
      try {
        element = viewportService?.getCornerstoneViewport?.(viewportId)?.element;
      } catch {
        return;
      }
      if (!element) return;

      const binding = {
        element,
        observer: null as ResizeObserver,
        width: element.clientWidth,
        height: element.clientHeight,
      };
      const observer = new ResizeObserver(entries => {
        const entry = entries.find(item => item.target === element) || entries[0];
        const width = entry?.contentRect?.width ?? element.clientWidth;
        const height = entry?.contentRect?.height ?? element.clientHeight;
        if (
          !Number.isFinite(width) ||
          width <= 0 ||
          !Number.isFinite(height) ||
          height <= 0 ||
          (width === binding.width && height === binding.height)
        ) {
          return;
        }
        binding.width = width;
        binding.height = height;
        const side = this.getSideForViewportId(viewportId);
        if (side) this.scheduleViewportScaleReconciliation([side]);
      });
      binding.observer = observer;
      observer.observe(element);
      this.viewportResizeBindings.set(viewportId, binding);
    });
  }

  /** 2026-09-04 功能说明：退出或替换布局时断开尺寸监听，释放旧 viewport element 引用。 */
  private clearViewportResizeBindings() {
    this.viewportResizeBindings.forEach(binding => binding.observer.disconnect());
    this.viewportResizeBindings.clear();
  }

  /**
   * 2026-08-31 功能说明：释放订阅和服务引用，避免跨病例保留对比模式状态。
   */
  public reset() {
    this.clearSynchronizedZoomTracking();
    this.pendingInitialPetVoi.clear();
    this.mipResizeGuard?.dispose();
    this.mipResizeGuard = null;
    if (this.initialFitTimer) clearTimeout(this.initialFitTimer);
    if (this.scaleReconcileTimer) clearTimeout(this.scaleReconcileTimer);
    this.initialFitTimer = null;
    this.scaleReconcileTimer = null;
    this.initialFitAttempt = 0;
    this.scaleReconcileAttempt = 0;
    this.scaleReconcileSides.clear();
    this.viewportGridGeometry.clear();
    this.comparisonScaleReferences.clear();
    this.fittedViewports = new WeakMap();
    this.comparisonInteractionStarted = false;
    setTMTVZoomLayoutSuspended(false);
    if (typeof document !== 'undefined') {
      for (const event of ['pointerdown', 'wheel', 'keydown']) {
        document.removeEventListener(event, this.captureInitialState, true);
      }
    }
    initialState.clear();
    this.viewportSubscription?.unsubscribe();
    this.viewportSubscription = null;
    this.gridSubscription?.unsubscribe();
    this.gridSubscription = null;
    this.clearViewportResizeBindings();
    this.removeComparisonStudySync();
    this.servicesManager = null;
    this.listeners.clear();
    this.state = {
      isComparisonMode: false,
      activeSide: 'baseline',
      activeViewportId: null,
    };
  }

  public subscribe(listener: TMTVComparisonListener) {
    if (typeof listener !== 'function') {
      return { unsubscribe: () => {} };
    }

    this.listeners.add(listener);
    listener(this.getState());

    return {
      unsubscribe: () => {
        this.listeners.delete(listener);
      },
    };
  }

  public getState(): TMTVComparisonState {
    return { ...this.state };
  }

  public getActiveSide(): TMTVComparisonSide {
    return this.state.activeSide;
  }

  // 2026-08-31 功能说明：使用挂片服务的公开接口读取当前协议，避免同步开关误判为非对比模式。
  public isComparisonProtocolActive(servicesManager = this.servicesManager): boolean {
    const hangingProtocolService = servicesManager?.services?.hangingProtocolService;
    const protocol = hangingProtocolService?.getActiveProtocol?.()?.protocol;
    return protocol?.id === TMTV_COMPARE_PROTOCOL_ID;
  }

  public getSideForViewportId(viewportId?: string | null): TMTVComparisonSide | null {
    if (!viewportId) {
      return null;
    }

    if (viewportId.startsWith('baseline')) {
      return 'baseline';
    }
    if (viewportId.startsWith('followup')) {
      return 'followup';
    }

    const viewportState = this.getViewportState(viewportId);
    const side = viewportState?.viewportOptions?.customViewportProps?.tmtvComparisonSide;
    return normalizeSide(typeof side === 'string' ? side : null);
  }

  public getModalityForViewportId(viewportId?: string | null): TMTVComparisonModality | null {
    if (!viewportId) {
      return null;
    }

    const lowerViewportId = viewportId.toLowerCase();
    if (lowerViewportId.includes('fusion')) {
      return 'Fusion';
    }
    if (lowerViewportId.includes('mip')) {
      return 'MIP';
    }
    if (lowerViewportId.includes('pt')) {
      return 'PT';
    }
    if (lowerViewportId.includes('ct')) {
      return 'CT';
    }

    const viewportState = this.getViewportState(viewportId);
    const modality = viewportState?.viewportOptions?.customViewportProps?.tmtvComparisonModality;
    return normalizeModality(typeof modality === 'string' ? modality : null);
  }

  public isComparisonStudySyncEnabled(servicesManager = this.servicesManager): boolean {
    const customizationService = servicesManager?.services?.customizationService;
    const syncSettings = customizationService?.getCustomization?.('syncSettings');
    return syncSettings?.comparisonStudySync === true;
  }

  /**
   * 2026-08-31 功能说明：保存并应用两次检查之间的同模态同步开关。
   */
  public setComparisonStudySyncEnabled(
    enabled: boolean,
    servicesManager = this.servicesManager,
    includeVoi?: boolean
  ) {
    if (servicesManager) {
      this.servicesManager = servicesManager;
    }
    this.captureInitialState();

    const customizationService = servicesManager?.services?.customizationService;
    const syncSettings = customizationService?.getCustomization?.('syncSettings') || {};
    const nextSettings = {
      orientationSync: syncSettings.orientationSync !== false,
      voiSync: syncSettings.voiSync !== false,
      zoomSync: syncSettings.zoomSync === true,
      ...syncSettings,
      comparisonStudySync: enabled,
    };

    try {
      customizationService?.setCustomizations?.({
        syncSettings: nextSettings,
      });
    } catch (e) {
      console.warn('[TMTVComparisonService] 保存两次检查同步状态失败', e);
    }

    if (enabled) {
      this.ensureComparisonStudySync(
        servicesManager,
        typeof includeVoi === 'boolean' ? includeVoi : nextSettings.voiSync !== false
      );
    } else {
      this.removeComparisonStudySync(servicesManager);
    }

    applyTMTVZoomSync(servicesManager, this.isComparisonProtocolActive(servicesManager));
    this.notify();
  }

  /**
   * 2026-10-12 功能说明：检测当前布局是否为对比折叠状态，自动启用/恢复跨检查同步。
   *
   * 当两侧都折叠为1x1（视口数<=2）时，强制启用跨检查相机同步，
   * 使左右视口滚轮翻页联动。布局恢复后回退到用户同步设置。
   */
  private _applyComparisonSyncForCollapsedLayout() {
    const servicesManager = this.servicesManager;
    if (!servicesManager) return;

    const viewportGridService = servicesManager.services?.viewportGridService;
    if (!viewportGridService) return;

    const gridState = viewportGridService.getState();
    const viewportCount = gridState.viewports.size;

    if (!this.isComparisonProtocolActive(servicesManager)) {
      return;
    }

    if (viewportCount <= 2) {
      // 2026-10-13 修复：折叠布局下也必须依赖用户 comparisonStudySync 设置
      // 只有用户选中"同步两次检查"时才建立同步组，否则不强制同步
      const customizationService = servicesManager.services?.customizationService;
      const settings = customizationService?.getCustomization?.('syncSettings') || {};
      if (settings.comparisonStudySync === true) {
        // 先清理旧同步组，再重建，确保无残留订阅
        this.removeComparisonStudySync(servicesManager);
        // 2026-10-15 功能说明：两侧均双击放大后仍保留跨检查 VOI 同步，避免调窗监听被清除。
        this.ensureComparisonStudySync(servicesManager, settings.voiSync !== false);
        // 延迟重试：视口可能尚未完全创建，逐步增加延迟重试
        const retry = (attempt: number) => {
          if (attempt > 5) return;
          setTimeout(() => {
            if (!this.servicesManager || !this.isComparisonProtocolActive()) return;
            const state = this.servicesManager.services?.viewportGridService?.getState();
            if (state && state.viewports.size <= 2) {
              const retrySettings =
                this.servicesManager.services?.customizationService?.getCustomization?.(
                  'syncSettings'
                ) || {};
              this.ensureComparisonStudySync(
                this.servicesManager,
                retrySettings.voiSync !== false
              );
              retry(attempt + 1);
            }
          }, 200 * attempt);
        };
        retry(1);
      } else {
        // 未选中同步：确保不建立同步组
        this.removeComparisonStudySync(servicesManager);
      }
    } else {
      // 非折叠状态：按用户设置恢复
      this.applyComparisonStudySyncFromSettings(servicesManager);
    }
  }

  /**
   * 2026-08-31 功能说明：按当前同步配置恢复或清理对比模式跨检查同步组。
   */
  public applyComparisonStudySyncFromSettings(servicesManager = this.servicesManager) {
    if (servicesManager) {
      this.servicesManager = servicesManager;
    }

    const customizationService = servicesManager?.services?.customizationService;
    const syncSettings = customizationService?.getCustomization?.('syncSettings') || {};
    const compareOn =
      this.isComparisonProtocolActive(servicesManager) && syncSettings.comparisonStudySync === true;

    applyTMTVZoomSync(servicesManager, this.isComparisonProtocolActive(servicesManager));

    if (compareOn) {
      this.ensureComparisonStudySync(servicesManager, syncSettings.voiSync !== false);
    } else {
      this.removeComparisonStudySync(servicesManager);
    }

    this.notify();
  }

  /**
   * 2026-08-31 功能说明：移除对比模式跨首次/随访检查同步组，避免切布局后残留同步器。
   */
  public removeComparisonStudySync(servicesManager = this.servicesManager) {
    this.clearVoiBindings();
    const { syncGroupService, cornerstoneViewportService } = servicesManager?.services || {};
    if (!syncGroupService || !cornerstoneViewportService) {
      return;
    }

    COMPARISON_VIEWPORT_PAIRS.forEach(({ viewportIds }) => {
      viewportIds.forEach(viewportId => {
        try {
          const viewport = cornerstoneViewportService.getCornerstoneViewport(viewportId);
          if (!viewport) {
            return;
          }

          const renderingEngineId =
            viewport.getRenderingEngine?.()?.id || viewport.renderingEngineId;
          if (!renderingEngineId) {
            return;
          }

          COMPARISON_SYNC_IDS.forEach(syncId => {
            try {
              syncGroupService.removeViewportFromSyncGroup(viewportId, renderingEngineId, syncId);
            } catch {
              // ignore missing synchronizer
            }
          });
        } catch {
          // ignore invalid viewport
        }
      });
    });
  }

  /**
   * 2026-08-31 功能说明：按同模态成对建立首次/随访检查的相机和窗位同步。
   */
  public ensureComparisonStudySync(servicesManager = this.servicesManager, includeVoi = true) {
    const { syncGroupService, cornerstoneViewportService } = servicesManager?.services || {};
    if (!syncGroupService || !cornerstoneViewportService) {
      return;
    }

    if (!this.isComparisonProtocolActive(servicesManager)) {
      this.removeComparisonStudySync(servicesManager);
      return;
    }
    syncGroupService.addSynchronizerType?.(
      COMPARISON_CAMERA_TYPE,
      createComparisonCameraSynchronizer
    );

    if (!includeVoi) {
      this.clearVoiBindings();
    }

    // 2026-08-31 功能说明：视口被移除或替换后立即解绑旧 DOM，避免等待退出模式才回收。
    this.voiBindings.forEach((binding, viewportId) => {
      let element: HTMLElement | undefined;
      try {
        element = cornerstoneViewportService.getCornerstoneViewport(viewportId)?.element;
      } catch {
        // 已销毁视口按缺失处理。
      }
      if (element !== binding.element) {
        binding.element.removeEventListener(Enums.Events.VOI_MODIFIED, binding.handler);
        this.voiBindings.delete(viewportId);
      }
    });

    COMPARISON_VIEWPORT_PAIRS.forEach(({ modality, viewportIds }) => {
      viewportIds.forEach(viewportId => {
        try {
          const viewport = cornerstoneViewportService.getCornerstoneViewport(viewportId);
          if (!viewport) {
            return;
          }

          const renderingEngineId =
            viewport.getRenderingEngine?.()?.id || viewport.renderingEngineId;
          if (!renderingEngineId) {
            return;
          }

          const syncGroups: any[] = [
            {
              type: COMPARISON_CAMERA_TYPE,
              id: `tmtvCompareCamera${modality}`,
              source: true,
              target: true,
            },
          ];

          syncGroupService.addViewportToSyncGroup(viewportId, renderingEngineId, syncGroups);
          if (includeVoi && viewport.element) {
            this.bindComparisonVoi(viewportId, viewport.element);
          }
        } catch {
          // ignore invalid viewport while layouts are still hydrating
        }
      });
    });
  }

  /** 2026-08-31 功能说明：幂等绑定调窗事件，并用原始 element 和 handler 释放旧视口监听。 */
  private bindComparisonVoi(viewportId: string, element: HTMLElement) {
    const previous = this.voiBindings.get(viewportId);
    if (previous?.element === element) {
      return;
    }
    previous?.element.removeEventListener(Enums.Events.VOI_MODIFIED, previous.handler);
    const handler: EventListener = event => this.syncComparisonVoi(viewportId, event);
    element.addEventListener(Enums.Events.VOI_MODIFIED, handler);
    this.voiBindings.set(viewportId, { element, handler });
  }

  /** 2026-08-31 功能说明：关闭同步或退出模式时清理调窗监听，不保留 DOM 和视口引用。 */
  private clearVoiBindings() {
    this.voiBindings.forEach(({ element, handler }) => {
      element.removeEventListener(Enums.Events.VOI_MODIFIED, handler);
    });
    this.voiBindings.clear();
  }

  /** 2026-08-31 功能说明：按模态映射目标检查的 Volume，同步窗宽窗位并保留 PET/融合的配色与反色。 */
  private syncComparisonVoi(sourceViewportId: string, event: Event) {
    if (
      this.applyingVoi ||
      !this.isComparisonProtocolActive() ||
      !this.isComparisonStudySyncEnabled()
    ) {
      return;
    }
    const settings =
      this.servicesManager?.services?.customizationService?.getCustomization?.('syncSettings');
    if (settings?.voiSync === false) return;
    const { range, volumeId } = (event as CustomEvent).detail || {};
    if (
      !range ||
      !Number.isFinite(range.lower) ||
      !Number.isFinite(range.upper) ||
      range.upper <= range.lower
    ) {
      return;
    }
    const sourceSide = this.getSideForViewportId(sourceViewportId);
    if (!sourceSide || !volumeId) return;
    const modality = cache.getVolume(volumeId)?.metadata?.Modality;
    if (modality !== 'CT' && modality !== 'PT') return;
    if (modality === 'PT' && this.pendingInitialPetVoi.has(sourceViewportId)) return;
    const viewportService = this.servicesManager?.services?.cornerstoneViewportService;
    const targetSide = sourceSide === 'baseline' ? 'followup' : 'baseline';
    // 2026-10-14 功能说明：同步不仅跨检查，还要覆盖同侧 CT/PT 与 Fusion 的对应 volume。
    // 目标按 modality 过滤，因此 CT 不会把窗宽窗位误写到 PET，反之亦然。
    const targetViewportIds = Array.from(
      new Set([...VIEWPORT_IDS_BY_SIDE[sourceSide], ...VIEWPORT_IDS_BY_SIDE[targetSide]])
    );

    this.applyingVoi = true;
    try {
      for (const viewportId of targetViewportIds) {
        if (viewportId === sourceViewportId) continue;
        try {
          const viewport = viewportService?.getCornerstoneViewport(viewportId);
          const actors = viewport?.getActors?.() || [];
          const targetActor = actors.find(actor => {
            const id = actor.referencedId || actor.uid;
            return id && cache.getVolume(id)?.metadata?.Modality === modality;
          });
          if (!targetActor) continue;
          const targetVolumeId = targetActor.referencedId || targetActor.uid;
          const currentRange = viewport.getProperties?.(targetVolumeId)?.voiRange;
          if (currentRange?.lower === range.lower && currentRange?.upper === range.upper) continue;
          // 保留 VOI 事件以刷新窗位数值与同侧同步，由 applyingVoi 阻止跨检查回传。
          viewport.setProperties({ voiRange: { ...range } }, targetVolumeId, false);
          viewport.render();
        } catch {
          // 布局切换时某个目标可能已销毁，不阻断其余视口。
        }
      }
    } finally {
      this.applyingVoi = false;
    }
  }

  /**
   * 2026-08-31 功能说明：根据当前 active viewport 推导正在操作的 Baseline/Follow-up 侧。
   */
  public syncFromActiveViewport(servicesManager = this.servicesManager) {
    if (servicesManager) {
      this.servicesManager = servicesManager;
    }

    const viewportGridService = servicesManager?.services?.viewportGridService;
    const activeViewportId =
      viewportGridService?.getActiveViewportId?.() ||
      viewportGridService?.getState?.()?.activeViewportId ||
      null;

    this.syncFromViewport(activeViewportId, servicesManager);
  }

  /**
   * 2026-08-31 功能说明：响应 active viewport 或布局变化，刷新对比模式和活动检查侧。
   */
  public syncFromViewport(viewportId?: string | null, servicesManager = this.servicesManager) {
    if (servicesManager) {
      this.servicesManager = servicesManager;
    }

    const side = this.getSideForViewportId(viewportId);
    const isComparisonMode = this.isComparisonProtocolActive(servicesManager) || !!side;
    const nextState: TMTVComparisonState = {
      isComparisonMode,
      activeSide: side || this.state.activeSide,
      activeViewportId: viewportId || null,
    };

    this.setState(nextState);
  }

  /**
   * 2026-08-31 功能说明：工具栏切换 Baseline/Follow-up 时，将 active viewport 切到同侧真实视口。
   */
  public setActiveSide(side: TMTVComparisonSide, options: { activateViewport?: boolean } = {}) {
    const nextSide = normalizeSide(side);
    if (!nextSide) {
      return;
    }

    const currentModality = this.getModalityForViewportId(this.state.activeViewportId);
    const targetViewportId = options.activateViewport
      ? this.getPreferredViewportIdForSide(nextSide, currentModality)
      : null;

    if (targetViewportId) {
      try {
        this.servicesManager?.services?.viewportGridService?.setActiveViewportId?.(
          targetViewportId
        );
      } catch (e) {
        console.warn('[TMTVComparisonService] 切换活动对比视口失败', e);
      }
    }

    this.setState({
      isComparisonMode: this.isComparisonProtocolActive() || this.state.isComparisonMode,
      activeSide: nextSide,
      activeViewportId: targetViewportId || this.state.activeViewportId,
    });

    const activeViewportId = targetViewportId || this.state.activeViewportId;
    if (activeViewportId) {
      try {
        this.servicesManager?.services?.toolbarService?.refreshToolbarState?.({
          viewportId: activeViewportId,
        });
      } catch (e) {
        console.warn('[TMTVComparisonService] 刷新工具栏状态失败', e);
      }
    }
  }

  private getViewportState(viewportId: string) {
    try {
      return this.servicesManager?.services?.viewportGridService?.getViewportState?.(viewportId);
    } catch {
      return null;
    }
  }

  private getPreferredViewportIdForSide(
    side: TMTVComparisonSide,
    preferredModality?: TMTVComparisonModality | null
  ): string | null {
    const viewportGridService = this.servicesManager?.services?.viewportGridService;
    const state = viewportGridService?.getState?.();
    const viewports = state?.viewports;
    const candidates = VIEWPORT_IDS_BY_SIDE[side] || [];

    if (!viewports || typeof viewports.has !== 'function') {
      return null;
    }

    const preferredViewportId = preferredModality
      ? VIEWPORT_IDS_BY_SIDE_AND_MODALITY[side]?.[preferredModality]
      : null;

    if (preferredViewportId && viewports.has(preferredViewportId)) {
      return preferredViewportId;
    }

    return candidates.find(viewportId => viewports.has(viewportId)) || null;
  }

  private setState(nextState: TMTVComparisonState) {
    const previous = this.state;
    const changed =
      previous.isComparisonMode !== nextState.isComparisonMode ||
      previous.activeSide !== nextState.activeSide ||
      previous.activeViewportId !== nextState.activeViewportId;

    if (!changed) {
      return;
    }

    this.state = nextState;
    this.notify();
  }

  private notify() {
    const snapshot = this.getState();
    this.listeners.forEach(listener => {
      try {
        listener(snapshot);
      } catch (e) {
        console.warn('[TMTVComparisonService] 通知对比状态监听器失败', e);
      }
    });
  }
}

export { TMTV_COMPARE_PROTOCOL_ID, VIEWPORT_IDS_BY_SIDE, COMPARISON_SYNC_IDS };
export default new TMTVComparisonService();
