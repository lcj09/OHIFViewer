import { cache, Enums, eventTarget, EVENTS, utilities } from '@cornerstonejs/core';
import type { Types } from '@cornerstonejs/core';
import type { TmtvFrameDispatchTiming } from '../../../cornerstone/src/utils/interleaveTopToBottom';

const LOG_PREFIX = '[TMTV Load Timing]';
const SAGITTAL_MIP_ID = 'mipSagittal';

type TimedVolume = Types.IImageVolume & {
  framesLoaded?: number;
  cachedFrames?: Enums.ImageQualityStatus[];
};

type FramePhaseSamples = {
  poolWait: number[];
  dispatchToHttp: number[];
  timeToFirstByte: number[];
  responseDownload: number[];
  matchedResources: number;
  firstHttpStart: number;
  lastHttpStart: number;
  lastResponseEnd: number;
};

/** 2026-11-27 功能说明：用实际样本计算百分位，缺少可用浏览器计时的阶段用 null 表示。 */
function summarizeMs(samples: number[]) {
  if (!samples.length) return null;
  const sorted = samples.slice().sort((left, right) => left - right);
  return {
    count: sorted.length,
    p50: Math.round(sorted[Math.ceil(sorted.length * 0.5) - 1]),
    p95: Math.round(sorted[Math.ceil(sorted.length * 0.95) - 1]),
  };
}

/** 2026-11-27 功能说明：仅在诊断 URL 下记录帧请求、体数据就绪和矢状 MIP 绘制的时间线。 */
export default function installTMTVLoadTiming(cornerstoneViewportService: {
  getCornerstoneViewport(viewportId: string): Types.IViewport | null;
}): (() => void) | undefined {
  if (
    typeof window === 'undefined' ||
    !new URLSearchParams(window.location.search).has('tmtvLoadTiming')
  ) {
    return;
  }

  const startedAt = performance.now();
  const observedVolumeIds = new Set<string>();
  let firstMipRender = false;
  let completeMipRender = false;
  let disposed = false;
  let summaryTimer: ReturnType<typeof setTimeout> | undefined;
  let frameRequestCount = 0;
  let reportedFrameRequestCount = 0;
  let requestsWithStartTime = 0;
  let firstRequestStart = Infinity;
  let lastRequestStart = 0;
  let lastResponseEnd = 0;
  let transferredBytes = 0;
  const phasesByGroup = new Map<string, FramePhaseSamples>();
  const pendingByUrl = new Map<
    string,
    Array<{ dispatchedAt: number; samples: FramePhaseSamples }>
  >();

  const log = (event: string, details: Record<string, unknown> = {}) => {
    console.info(LOG_PREFIX, { event, navigationMs: Math.round(performance.now()), ...details });
  };

  /** 2026-11-27 功能说明：复用原有静默间隔，一次输出网络总量和各阶段统计。 */
  const scheduleSummary = () => {
    clearTimeout(summaryTimer);
    summaryTimer = setTimeout(() => {
      if (frameRequestCount !== reportedFrameRequestCount) {
        reportedFrameRequestCount = frameRequestCount;
        log('frame-network-summary', {
          frameRequestCount,
          requestsWithStartTime,
          firstRequestStartMs: requestsWithStartTime ? Math.round(firstRequestStart) : null,
          lastRequestStartMs: requestsWithStartTime ? Math.round(lastRequestStart) : null,
          lastResponseEndMs: Math.round(lastResponseEnd),
          transferredBytes,
        });
      }
      if (phasesByGroup.size) {
        const groups = Array.from(phasesByGroup, ([group, samples]) => ({
          group,
          dispatchedFrames: samples.poolWait.length,
          matchedResources: samples.matchedResources,
          firstHttpStartMs: samples.dispatchToHttp.length
            ? Math.round(samples.firstHttpStart)
            : null,
          lastHttpStartMs: samples.dispatchToHttp.length ? Math.round(samples.lastHttpStart) : null,
          lastResponseEndMs: samples.matchedResources ? Math.round(samples.lastResponseEnd) : null,
          poolWaitMs: summarizeMs(samples.poolWait),
          dispatchToHttpMs: summarizeMs(samples.dispatchToHttp),
          timeToFirstByteMs: summarizeMs(samples.timeToFirstByte),
          responseDownloadMs: summarizeMs(samples.responseDownload),
        }));
        log('frame-phase-summary', { groups });
      }
    }, 350);
  };

  /** 2026-11-27 功能说明：按模态及请求类别归集出队样本，用规范化 URL 关联资源计时。 */
  const onFrameDispatched = (event: Event) => {
    const detail = (event as CustomEvent<TmtvFrameDispatchTiming>).detail;
    if (!detail || disposed || detail.enqueuedAt < startedAt) return;
    const { imageId, modality, requestType, dispatchedAt, enqueuedAt } = detail;
    let url: URL;
    try {
      url = new URL(imageId.slice('wadors:'.length), document.baseURI);
    } catch {
      return;
    }
    if (!/\/frames\/[^/?#]+/.test(url.pathname)) return;
    url.hash = '';

    const group = `${modality} ${requestType}`;
    let samples = phasesByGroup.get(group);
    if (!samples) {
      samples = {
        poolWait: [],
        dispatchToHttp: [],
        timeToFirstByte: [],
        responseDownload: [],
        matchedResources: 0,
        firstHttpStart: Infinity,
        lastHttpStart: 0,
        lastResponseEnd: 0,
      };
      phasesByGroup.set(group, samples);
    }
    samples.poolWait.push(dispatchedAt - enqueuedAt);
    const pending = pendingByUrl.get(url.href);
    const frame = { dispatchedAt, samples };
    if (pending) pending.push(frame);
    else pendingByUrl.set(url.href, [frame]);
    scheduleSummary();
  };

  const observer =
    typeof PerformanceObserver !== 'undefined' &&
    PerformanceObserver.supportedEntryTypes.includes('resource')
      ? new PerformanceObserver(list => {
          if (disposed) return;
          let changed = false;
          for (const resource of list.getEntries() as PerformanceResourceTiming[]) {
            if (resource.startTime < startedAt || !/\/frames\/[^/?#]+/.test(resource.name))
              continue;
            changed = true;
            frameRequestCount++;
            if (resource.requestStart > 0) {
              requestsWithStartTime++;
              firstRequestStart = Math.min(firstRequestStart, resource.requestStart);
              lastRequestStart = Math.max(lastRequestStart, resource.requestStart);
            }
            lastResponseEnd = Math.max(lastResponseEnd, resource.responseEnd);
            transferredBytes += resource.transferSize;
            const pending = pendingByUrl.get(resource.name);
            if (!pending) continue;
            const index = pending.findIndex(frame => frame.dispatchedAt <= resource.startTime);
            if (index === -1) continue;
            const [{ dispatchedAt, samples }] = pending.splice(index, 1);
            if (!pending.length) pendingByUrl.delete(resource.name);
            samples.matchedResources++;
            samples.lastResponseEnd = Math.max(samples.lastResponseEnd, resource.responseEnd);

            if (resource.requestStart > 0 && resource.requestStart >= dispatchedAt) {
              samples.firstHttpStart = Math.min(samples.firstHttpStart, resource.requestStart);
              samples.lastHttpStart = Math.max(samples.lastHttpStart, resource.requestStart);
              samples.dispatchToHttp.push(resource.requestStart - dispatchedAt);
              if (resource.responseStart > 0 && resource.responseStart >= resource.requestStart) {
                samples.timeToFirstByte.push(resource.responseStart - resource.requestStart);
                if (resource.responseEnd >= resource.responseStart) {
                  samples.responseDownload.push(resource.responseEnd - resource.responseStart);
                }
              }
            }
          }
          if (changed) scheduleSummary();
        })
      : undefined;
  observer?.observe({ type: 'resource' });

  const onVolumeCompleted = (event: Event) => {
    const volumeId: string | undefined = (event as CustomEvent).detail?.volumeId;
    if (!volumeId || observedVolumeIds.has(volumeId)) return;
    const volume = cache.getVolume(volumeId) as
      | (Types.IImageVolume & { framesLoaded?: number })
      | undefined;
    const modality = volume?.metadata?.Modality;
    if (modality !== 'CT' && modality !== 'PT') return;

    observedVolumeIds.add(volumeId);
    log('volume-load-completed', {
      modality,
      loadedFrames: volume.framesLoaded ?? null,
      totalFrames: volume.imageIds.length,
    });
  };

  /** 2026-11-30 功能说明：滚轮落到新位置后，记录 CT 和 PET 各自的源切片是否就绪。 */
  const onVolumeScrolled = (event: Event) => {
    const detail = (event as CustomEvent<{ viewport?: Types.IVolumeViewport }>).detail;
    const viewport = detail?.viewport;
    if (
      disposed ||
      !viewport ||
      /mip/i.test(viewport.id) ||
      cornerstoneViewportService.getCornerstoneViewport(viewport.id) !== viewport
    ) {
      return;
    }

    const volumes = (viewport.getAllVolumeIds?.() ?? [])
      .map(id => cache.getVolume(id) as TimedVolume | undefined)
      .filter(
        (volume): volume is TimedVolume =>
          volume?.metadata?.Modality === 'CT' || volume?.metadata?.Modality === 'PT'
      );
    if (!volumes.some(volume => (volume.framesLoaded ?? Infinity) < volume.imageIds.length)) return;

    const { focalPoint, viewPlaneNormal } = viewport.getCamera();
    const slices = volumes.map(volume => {
      const imageId = utilities.getClosestImageId(volume, focalPoint, viewPlaneNormal);
      const imageIndex = imageId ? volume.imageIds.indexOf(imageId) : -1;
      let sliceState = 'no-single-source-slice';
      if (imageIndex >= 0) {
        sliceState = 'unknown';
        if (volume.cachedFrames) {
          const quality = volume.cachedFrames[imageIndex];
          sliceState = quality ? 'partial' : 'pending';
          if (quality === Enums.ImageQualityStatus.FULL_RESOLUTION) sliceState = 'ready';
        }
      }
      return {
        modality: volume.metadata.Modality,
        sliceIndex: imageIndex >= 0 ? imageIndex : null,
        sliceState,
        loadedFrames: volume.framesLoaded ?? null,
        totalFrames: volume.imageIds.length,
      };
    });
    log('scroll-slice-readiness', { viewportId: viewport.id, slices });
  };

  const onImageRendered = (event: Event) => {
    if (completeMipRender) return;
    const detail = (event as CustomEvent).detail;
    if (detail?.viewportId !== SAGITTAL_MIP_ID || detail.viewportStatus === 'preRender') return;

    const mip = cornerstoneViewportService.getCornerstoneViewport(
      SAGITTAL_MIP_ID
    ) as Types.IVolumeViewport | null;
    if (
      !mip ||
      mip.element !== event.target ||
      mip.getBlendMode?.() !== Enums.BlendModes.MAXIMUM_INTENSITY_BLEND
    ) {
      return;
    }
    const volumeId = mip.getAllVolumeIds?.()[0];
    const volume = volumeId
      ? (cache.getVolume(volumeId) as (Types.IImageVolume & { framesLoaded?: number }) | undefined)
      : undefined;
    if (volume?.metadata?.Modality !== 'PT' || !volume.framesLoaded) return;

    const totalFrames = volume.imageIds.length;
    const details = { viewportId: SAGITTAL_MIP_ID, loadedFrames: volume.framesLoaded, totalFrames };
    if (!firstMipRender) {
      firstMipRender = true;
      log('mip-first-render-with-data', details);
    }
    if (totalFrames > 0 && volume.framesLoaded >= totalFrames) {
      completeMipRender = true;
      log('mip-render-after-volume-complete', details);
    }
  };

  log('mode-enter');
  eventTarget.addEventListener(EVENTS.IMAGE_VOLUME_LOADING_COMPLETED, onVolumeCompleted);
  eventTarget.addEventListener(Enums.Events.VOLUME_VIEWPORT_SCROLL, onVolumeScrolled);
  document.addEventListener('tmtv-frame-dispatched', onFrameDispatched);
  document.addEventListener(EVENTS.IMAGE_RENDERED, onImageRendered, true);

  return () => {
    if (disposed) return;
    disposed = true;
    observer?.disconnect();
    clearTimeout(summaryTimer);
    eventTarget.removeEventListener(EVENTS.IMAGE_VOLUME_LOADING_COMPLETED, onVolumeCompleted);
    eventTarget.removeEventListener(Enums.Events.VOLUME_VIEWPORT_SCROLL, onVolumeScrolled);
    document.removeEventListener('tmtv-frame-dispatched', onFrameDispatched);
    document.removeEventListener(EVENTS.IMAGE_RENDERED, onImageRendered, true);
    observedVolumeIds.clear();
    pendingByUrl.clear();
    phasesByGroup.clear();
  };
}
