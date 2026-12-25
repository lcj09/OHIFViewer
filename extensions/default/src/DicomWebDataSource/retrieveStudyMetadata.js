import retrieveMetadataFiltered from './utils/retrieveMetadataFiltered.js';
import RetrieveMetadata from './wado/retrieveMetadata.js';

const moduleName = 'RetrieveStudyMetadata';
// Cache for promises. Prevents unnecessary subsequent calls to the server
const StudyMetaDataPromises = new Map();

const firstValue = value => (Array.isArray(value) ? value[0] : value);

/**
 * [2026-08-28 功能] TMTV 对比模式按 study 注入各自选中的 CT/PET series，避免跨 study 过滤造成失败重试。
 */
function getEffectiveFilters(StudyInstanceUID, filters = {}) {
  const baselineStudyInstanceUID = firstValue(filters.tmtvbaselinestudyinstanceuid);
  const followupStudyInstanceUID = firstValue(filters.tmtvfollowupstudyinstanceuid);

  if (
    StudyInstanceUID === baselineStudyInstanceUID &&
    Array.isArray(filters.tmtvbaselineseriesinstanceuids)
  ) {
    return {
      ...filters,
      seriesInstanceUID: filters.tmtvbaselineseriesinstanceuids,
    };
  }

  if (
    StudyInstanceUID === followupStudyInstanceUID &&
    Array.isArray(filters.tmtvfollowupseriesinstanceuids)
  ) {
    return {
      ...filters,
      seriesInstanceUID: filters.tmtvfollowupseriesinstanceuids,
    };
  }

  return filters;
}

/**
 * Retrieves study metadata.
 *
 * @param {Object} dicomWebClient The DICOMWebClient instance to be used for series load
 * @param {string} StudyInstanceUID The UID of the Study to be retrieved
 * @param {boolean} enableStudyLazyLoad Whether the study metadata should be loaded asynchronously.
 * @param {Object} [filters] Object containing filters to be applied on retrieve metadata process
 * @param {string|string[]} [filters.seriesInstanceUID] Series instance uid(s) to filter results against
 * @param {function} [sortCriteria] Sort criteria function
 * @param {function} [sortFunction] Sort function
 *
 * @returns {Promise} that will be resolved with the metadata or rejected with the error
 */
export function retrieveStudyMetadata(
  dicomWebClient,
  StudyInstanceUID,
  enableStudyLazyLoad,
  filters,
  sortCriteria,
  sortFunction,
  dicomWebConfig = {}
) {
  // @TODO: Whenever a study metadata request has failed, its related promise will be rejected once and for all
  // and further requests for that metadata will always fail. On failure, we probably need to remove the
  // corresponding promise from the "StudyMetaDataPromises" map...

  if (!dicomWebClient) {
    throw new Error(`${moduleName}: Required 'dicomWebClient' parameter not provided.`);
  }
  if (!StudyInstanceUID) {
    throw new Error(`${moduleName}: Required 'StudyInstanceUID' parameter not provided.`);
  }

  const effectiveFilters = getEffectiveFilters(StudyInstanceUID, filters);
  const seriesFilter = effectiveFilters?.seriesInstanceUID;
  // 2026-12-24 功能说明：非空字符串过滤使用独立缓存键，保留数组排序和无过滤的行为。
  const seriesFilterKey =
    Array.isArray(seriesFilter)
      ? seriesFilter.slice().sort().join('\\')
      : typeof seriesFilter === 'string' && seriesFilter.length > 0
        ? `scalar:${seriesFilter}`
        : 'all';
  const promiseId = `${dicomWebConfig.name}:${StudyInstanceUID}:${seriesFilterKey}`;

  // Already waiting on result? Return cached promise
  if (StudyMetaDataPromises.has(promiseId)) {
    return StudyMetaDataPromises.get(promiseId);
  }

  let promise;

  if (
    effectiveFilters &&
    effectiveFilters.seriesInstanceUID &&
    Array.isArray(effectiveFilters.seriesInstanceUID)
  ) {
    promise = retrieveMetadataFiltered(
      dicomWebClient,
      StudyInstanceUID,
      enableStudyLazyLoad,
      effectiveFilters,
      sortCriteria,
      sortFunction
    );
  } else {
    // Create a promise to handle the data retrieval
    promise = new Promise((resolve, reject) => {
      RetrieveMetadata(
        dicomWebClient,
        StudyInstanceUID,
        enableStudyLazyLoad,
        effectiveFilters,
        sortCriteria,
        sortFunction
      ).then(function (data) {
        resolve(data);
      }, reject);
    });
  }

  // Store the promise in cache
  StudyMetaDataPromises.set(promiseId, promise);

  return promise;
}

/**
 * Delete the cached study metadata retrieval promise to ensure that the browser will
 * re-retrieve the study metadata when it is next requested.
 *
 * @param {String} StudyInstanceUID The UID of the Study to be removed from cache
 */
export function deleteStudyMetadataPromise(StudyInstanceUID) {
  // Keys include the data source, StudyInstanceUID and optional series filter,
  // so a direct has(StudyInstanceUID) lookup never matches. Search by study segment.
  for (const key of StudyMetaDataPromises.keys()) {
    if (key.endsWith(`:${StudyInstanceUID}`) || key.includes(`:${StudyInstanceUID}:`)) {
      StudyMetaDataPromises.delete(key);
    }
  }
}

/**
 * Clears ALL cached study metadata retrieval promises. Called on mode exit to
 * release resolved Promise results (DICOM tag data: {Value, vr} objects) that
 * are retained via Promise.reactions_or_result and never GC'd otherwise.
 * Without this, switching studies or exiting the viewer leaves 89,000+ DICOM
 * tag objects stuck in memory (the "StudyMetaDataPromises" retainer leak).
 */
export function clearStudyMetadataPromises() {
  StudyMetaDataPromises.clear();
}
