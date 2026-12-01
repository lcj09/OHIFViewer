import { cache, imageLoadPoolManager, Enums } from '@cornerstonejs/core';
import type { Types } from '@cornerstonejs/core';
import zip from 'lodash.zip';
import compact from 'lodash.compact';
import flatten from 'lodash.flatten';

// Map of volumeId and SeriesInstanceId
const volumeIdMapsToLoad = new Map<string, string>();
const viewportIdVolumeInputArrayMap = new Map<string, unknown[]>();

type TmtvVolumeMemoryStats = {
  generatedAt: string;
  uniqueVolumeCount: number;
  totalRawMB: number;
  volumes: Array<{
    volumeId: string;
    modality: string;
    dimensions: number[];
    dataType: string;
    imageCount: number;
    rawMB: number;
    viewportIds: string[];
  }>;
};

export type TmtvFrameDispatchTiming = {
  imageId: string;
  modality: 'CT' | 'PT';
  requestType: Enums.RequestType;
  enqueuedAt: number;
  dispatchedAt: number;
};

const memoryStatsTarget = globalThis as typeof globalThis & {
  __tmtvVolumeMemoryStats?: TmtvVolumeMemoryStats;
};

const bytesPerVoxelByDataType: Record<string, number> = {
  Uint8Array: 1,
  Int8Array: 1,
  Uint16Array: 2,
  Int16Array: 2,
  Uint32Array: 4,
  Int32Array: 4,
  Float32Array: 4,
  Float64Array: 8,
};

/**
 * 2026-09-09 功能说明：安全读取体积字节数；流式体积尚未创建体素管理器时，
 * sizeInBytes getter 可能抛错，此时使用尺寸和数据类型估算。
 */
function getVolumeRawBytes(volume, estimatedBytes: number): number {
  try {
    const sizeInBytes = volume?.sizeInBytes;
    return Number.isFinite(sizeInBytes) ? sizeInBytes : estimatedBytes;
  } catch {
    return estimatedBytes;
  }
}

/**
 * 2026-09-09 功能说明：发布不含 Cornerstone 对象引用的体积内存快照，
 * 用于 production 环境定位重复体积和超大纹理。
 */
function publishVolumeMemoryStats(volumes) {
  const viewportIdsByVolumeId = new Map<string, Set<string>>();

  viewportIdVolumeInputArrayMap.forEach((volumeInputs, viewportId) => {
    volumeInputs.forEach((volumeInput: { volumeId?: string }) => {
      if (!volumeInput?.volumeId) return;

      const viewportIds = viewportIdsByVolumeId.get(volumeInput.volumeId) ?? new Set<string>();
      viewportIds.add(viewportId);
      viewportIdsByVolumeId.set(volumeInput.volumeId, viewportIds);
    });
  });

  const volumeStats = volumes.filter(Boolean).map(volume => {
    const dimensions = Array.from(volume.dimensions ?? [], Number);
    const dataType = volume.dataType ?? 'unknown';
    const voxelCount = dimensions.reduce((total, value) => total * value, 1);
    const metadataBytesPerVoxel = Number(volume.metadata?.BitsAllocated) / 8;
    const bytesPerVoxel =
      bytesPerVoxelByDataType[dataType] ??
      (Number.isFinite(metadataBytesPerVoxel) ? metadataBytesPerVoxel : 0);
    const estimatedBytes = voxelCount * bytesPerVoxel;
    const rawBytes = getVolumeRawBytes(volume, estimatedBytes);

    return {
      volumeId: String(volume.volumeId),
      modality: String(volume.metadata?.Modality ?? ''),
      dimensions,
      dataType: String(dataType),
      imageCount: volume.imageIds?.length ?? 0,
      rawMB: Number((rawBytes / 1024 / 1024).toFixed(1)),
      viewportIds: Array.from(viewportIdsByVolumeId.get(volume.volumeId) ?? []),
    };
  });

  memoryStatsTarget.__tmtvVolumeMemoryStats = {
    generatedAt: new Date().toISOString(),
    uniqueVolumeCount: volumeStats.length,
    totalRawMB: Number(
      volumeStats.reduce((total, volume) => total + volume.rawMB, 0).toFixed(1)
    ),
    volumes: volumeStats,
  };
}

/**
 * Clears module-level Maps that hold volume/viewport references.
 * Called on mode exit to prevent references to volumes and volume input
 * arrays from being retained after the viewer is closed.
 */
export function clearLoaderCache() {
  volumeIdMapsToLoad.clear();
  viewportIdVolumeInputArrayMap.clear();
  delete memoryStatsTarget.__tmtvVolumeMemoryStats;
}

/** 2026-11-27 功能说明：按 PET、PET、CT 顺序合并两个预取队列，保留每个序列内部顺序。 */
function interleavePetFirst(pet: Types.ImageLoadRequests[], ct: Types.ImageLoadRequests[]) {
  const requests: Types.ImageLoadRequests[] = [];
  let petIndex = 0;
  let ctIndex = 0;
  while (petIndex < pet.length && ctIndex < ct.length) {
    requests.push(pet[petIndex++]);
    if (petIndex < pet.length) requests.push(pet[petIndex++]);
    requests.push(ct[ctIndex++]);
  }
  return requests.concat(pet.slice(petIndex), ct.slice(ctIndex));
}

/** 2026-11-27 功能说明：在诊断开启时记录入队和实际出队，原样返回加载任务以保留并发槽行为。 */
function enqueueFrame(
  request: Types.ImageLoadRequests,
  requestType: Enums.RequestType,
  modality?: TmtvFrameDispatchTiming['modality'],
  identifyFrame = false
) {
  const { callLoadImage, additionalDetails, imageId, imageIdIndex, options } = request;
  const loadFrame = callLoadImage.bind(null, imageId, imageIdIndex, options);
  let run = loadFrame;
  if (modality && imageId.startsWith('wadors:')) {
    const enqueuedAt = performance.now();
    run = () => {
      document.dispatchEvent(
        new CustomEvent<TmtvFrameDispatchTiming>('tmtv-frame-dispatched', {
          detail: { imageId, modality, requestType, enqueuedAt, dispatchedAt: performance.now() },
        })
      );
      return loadFrame();
    };
  }
  // 2026-11-30 功能说明：让 TMTV 滚轮按体积和帧标识找回已排队的预取任务。
  const details = identifyFrame ? { ...additionalDetails, imageId } : additionalDetails;
  imageLoadPoolManager.addRequest(run, requestType, details, 0);
}

/**
 * This function caches the volumeIds until all the volumes inside the
 * hanging protocol are initialized. Then it goes through the imageIds
 * of the volumes, and interleave them, in order for the volumes to be loaded
 * together from middle to the start and the end.
 * @param {Object} {viewportData, displaySetMatchDetails}
 * @returns
 */
export default function interleaveTopToBottom({
  data: { viewportId, volumeInputArray },
  displaySetsMatchDetails,
  viewportMatchDetails: matchDetails,
}) {
  viewportIdVolumeInputArrayMap.set(viewportId, volumeInputArray);

  // Based on the volumeInputs store the volumeIds and SeriesInstanceIds
  // to keep track of the volumes being loaded
  for (const volumeInput of volumeInputArray) {
    const { volumeId } = volumeInput;
    const volume = cache.getVolume(volumeId);

    if (!volume) {
      return;
    }

    // if the volumeUID is not in the volumeUIDs array, add it
    if (!volumeIdMapsToLoad.has(volumeId)) {
      const { metadata } = volume;
      volumeIdMapsToLoad.set(volumeId, metadata.SeriesInstanceUID);
    }
  }

  /**
   * The following is checking if all the viewports that were matched in the HP has been
   * successfully created their cornerstone viewport or not. Todo: This can be
   * improved by not checking it, and as soon as the matched DisplaySets have their
   * volume loaded, we start the loading, but that comes at the cost of viewports
   * not being created yet (e.g., in a 10 viewport ptCT fusion, when one ct viewport and one
   * pt viewport are created we have a guarantee that the volumes are created in the cache
   * but the rest of the viewports (fusion, mip etc.) are not created yet. So
   * we can't initiate setting the volumes for those viewports. One solution can be
   * to add an event when a viewport is created (not enabled element event) and then
   * listen to it and as the other viewports are created we can set the volumes for them
   * since volumes are already started loading.
   */
  const uniqueViewportVolumeDisplaySetUIDs = new Set();
  viewportIdVolumeInputArrayMap.forEach((volumeInputArray, viewportId) => {
    volumeInputArray.forEach(volumeInput => {
      const { volumeId } = volumeInput;
      uniqueViewportVolumeDisplaySetUIDs.add(volumeId);
    });
  });

  const uniqueMatchedDisplaySetUIDs = new Set();
  let allowPetPrefetchTrial = false;
  let isTmtvLayout = false;

  matchDetails.forEach(matchDetail => {
    const { displaySetsInfo, viewportOptions } = matchDetail;
    const props = viewportOptions?.customViewportProps;
    if (props?.allowPetPrefetchTrial === true) {
      allowPetPrefetchTrial = true;
    }
    if (props?.volumeLoadingProgressMode || props?.tmtvComparisonSide || allowPetPrefetchTrial) {
      isTmtvLayout = true;
    }
    displaySetsInfo.forEach(({ displaySetInstanceUID }) => {
      uniqueMatchedDisplaySetUIDs.add(displaySetInstanceUID);
    });
  });

  if (uniqueViewportVolumeDisplaySetUIDs.size !== uniqueMatchedDisplaySetUIDs.size) {
    return;
  }

  const volumeIds = Array.from(volumeIdMapsToLoad.keys()).slice();
  // get volumes from cache
  const volumes = volumeIds.map(volumeId => {
    return cache.getVolume(volumeId);
  });

  try {
    publishVolumeMemoryStats(volumes);
  } catch (error) {
    delete memoryStatsTarget.__tmtvVolumeMemoryStats;
    console.warn('[TMTV] Failed to collect volume memory stats', error);
  }

  // iterate over all volumes, and get their imageIds, and interleave
  // the imageIds and save them in AllRequests for later use
  const AllRequests: Types.ImageLoadRequests[][] = [];
  const initialRequests: Types.ImageLoadRequests[] = [];
  let ctPrefetchRequests: Types.ImageLoadRequests[] | undefined;
  let petPrefetchRequests: Types.ImageLoadRequests[] | undefined;
  const trialParams =
    allowPetPrefetchTrial && volumes.length === 2 && typeof window !== 'undefined'
      ? new URLSearchParams(window.location.search)
      : undefined;
  const usePetFirst = trialParams?.get('tmtvPetPrefetch') === '1';
  const modalityByRequest =
    isTmtvLayout &&
    typeof window !== 'undefined' &&
    new URLSearchParams(window.location.search).has('tmtvLoadTiming')
      ? new Map<Types.ImageLoadRequests, TmtvFrameDispatchTiming['modality']>()
      : undefined;
  volumes.forEach(volume => {
    if (!volume) return;
    const requests = (volume as Types.IBaseStreamingImageVolume).getImageLoadRequests?.() ?? [];

    if (!requests?.[0]?.imageId) {
      return;
    }
    const modality = volume.metadata?.Modality;
    if (modalityByRequest && (modality === 'CT' || modality === 'PT')) {
      requests.forEach(request => modalityByRequest.set(request, modality));
    }

    // 2026-11-25 功能说明：Cornerstone 流式 volume 默认约每完成 2% 切片才重绘；
    // 因此优先加载中心切片附近略多于 2% 的请求，尽早越过首屏重绘阈值。
    // 首屏批次之后仍按距中心由近到远加载，保证滚轮相邻层先于远端层到达。
    const centerImageIndex = Math.floor(requests.length / 2);
    const initialRequestCount = Math.min(requests.length, Math.ceil(requests.length * 0.02) + 1);
    const prioritizedRequests = requests
      .slice()
      .sort(
        (left, right) =>
          Math.abs((left.imageIdIndex ?? requests.indexOf(left)) - centerImageIndex) -
          Math.abs((right.imageIdIndex ?? requests.indexOf(right)) - centerImageIndex)
      )
      .slice(0, initialRequestCount);
    const prioritizedRequestSet = new Set(prioritizedRequests);
    initialRequests.push(...prioritizedRequests);

    const pendingRequests = requests.filter(request => !prioritizedRequestSet.has(request));
    pendingRequests.sort((left, right) => {
      const leftIndex = left.imageIdIndex ?? requests.indexOf(left);
      const rightIndex = right.imageIdIndex ?? requests.indexOf(right);
      const distanceDifference =
        Math.abs(leftIndex - centerImageIndex) - Math.abs(rightIndex - centerImageIndex);
      return distanceDifference || leftIndex - rightIndex;
    });
    AllRequests.push(pendingRequests);
    if (usePetFirst) {
      if (volume.metadata?.Modality === 'CT') ctPrefetchRequests = pendingRequests;
      if (volume.metadata?.Modality === 'PT') petPrefetchRequests = pendingRequests;
    }
  });

  // 2026-11-27 功能说明：只调整普通预取的排序，首屏交互批次和请求并发沿用现有配置。
  const petFirstRequests =
    usePetFirst && petPrefetchRequests?.length && ctPrefetchRequests?.length
      ? interleavePetFirst(petPrefetchRequests, ctPrefetchRequests)
      : undefined;
  const interleavedRequests = petFirstRequests ?? compact(flatten(zip(...AllRequests)));
  if (trialParams?.has('tmtvLoadTiming')) {
    console.info('[TMTV Load Timing]', {
      event: 'frame-prefetch-order',
      order: petFirstRequests ? '2 PET : 1 CT' : 'standard',
      initialRequests: initialRequests.length,
      pendingRequests: interleavedRequests.length,
    });
  }

  initialRequests.forEach(request =>
    enqueueFrame(request, Enums.RequestType.Interaction, modalityByRequest?.get(request))
  );

  // 2026-09-28 功能说明：直接按交错顺序入队，避免逐张扫描全部体积并交叉匹配同名 ID。
  interleavedRequests.forEach(request =>
    enqueueFrame(request, Enums.RequestType.Prefetch, modalityByRequest?.get(request), isTmtvLayout)
  );

  // clear the volumeIdMapsToLoad
  volumeIdMapsToLoad.clear();

  // copy the viewportIdVolumeInputArrayMap
  const viewportIdVolumeInputArrayMapCopy = new Map(viewportIdVolumeInputArrayMap);

  // reset the viewportIdVolumeInputArrayMap
  viewportIdVolumeInputArrayMap.clear();

  return viewportIdVolumeInputArrayMapCopy;
}
