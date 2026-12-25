import { DicomMetadataStore, log, utils, Enums } from '@ohif/core';
import getStudies from './studiesList';
import isSeriesFilterUsed from '../../utils/isSeriesFilterUsed';

const { getSplitParam } = utils;

/**
 * Initialize the route.
 *
 * @param props.servicesManager to read services from
 * @param props.studyInstanceUIDs for a list of studies to read
 * @param props.dataSource to read the data from
 * @param props.filters filters from query params to read the data from
 * @returns array of subscriptions to cancel
 */
export async function defaultRouteInit(
  {
    servicesManager,
    studyInstanceUIDs,
    dataSource,
    filters,
    signal,
  }: withAppTypes & { studyInstanceUIDs?: string[]; signal?: AbortSignal },
  hangingProtocolId,
  stageIndex
) {
  const { displaySetService, hangingProtocolService, uiNotificationService, customizationService } =
    servicesManager.services;
  /**
   * Function to apply the hanging protocol when the minimum number of display sets were
   * received or all display sets retrieval were completed
   * @returns
   */
  function applyHangingProtocol() {
    if (signal?.aborted) {
      return;
    }
    const displaySets = displaySetService.getActiveDisplaySets();
    // The display sets are not necessarily in load order, even though the
    // series got started in load order, so re-sort them before hanging
    const sortCriteria = customizationService.getCustomization('sortingCriteria') as (
      a,
      b
    ) => number;

    if (!displaySets || !displaySets.length) {
      return;
    }
    const sortedDisplaySets = [...displaySets].sort(sortCriteria);

    // Gets the studies list to use
    const studies = getStudies(studyInstanceUIDs, sortedDisplaySets);

    // study being displayed, and is thus the "active" study.
    const activeStudy = studies[0];

    // run the hanging protocol matching on the displaySets with the predefined
    // hanging protocol in the mode configuration
    hangingProtocolService.run({ studies, activeStudy, displaySets: sortedDisplaySets }, hangingProtocolId, {
      stageIndex,
    });
  }

  const unsubscriptions = [];
  const issuedWarningSeries = [];
  let instanceSubscriptionActive = true;
  const { unsubscribe: instanceAddedUnsubscribe } = DicomMetadataStore.subscribe(
    DicomMetadataStore.EVENTS.INSTANCES_ADDED,
    function ({ StudyInstanceUID, SeriesInstanceUID, madeInClient = false }) {
      // 2026-12-24 功能说明：即使事件已经开始广播，失效路由也不能继续创建显示集。
      if (signal?.aborted || !instanceSubscriptionActive) {
        return;
      }
      const seriesMetadata = DicomMetadataStore.getSeries(StudyInstanceUID, SeriesInstanceUID);
      if (!seriesMetadata?.instances?.length) {
        return;
      }

      // checks if the series filter was used, if it exists
      const seriesInstanceUIDs = filters?.seriesInstanceUID;
      if (
        seriesInstanceUIDs?.length &&
        !isSeriesFilterUsed(seriesMetadata.instances, filters) &&
        !issuedWarningSeries.includes(seriesInstanceUIDs[0])
      ) {
        // stores the series instance filter so it shows only once the warning
        issuedWarningSeries.push(seriesInstanceUIDs[0]);
        uiNotificationService.show({
          title: 'Series filter',
          message: `Each of the series in filter: ${seriesInstanceUIDs} are not part of the current study. The entire study is being displayed`,
          type: 'error',
          duration: 7000,
        });
      }

      if (!signal?.aborted && instanceSubscriptionActive) {
        displaySetService.makeDisplaySets(seriesMetadata.instances, { madeInClient });
      }
    }
  );

  const unsubscribeInstanceAdded = () => {
    if (!instanceSubscriptionActive) {
      return;
    }
    instanceSubscriptionActive = false;
    signal?.removeEventListener('abort', unsubscribeInstanceAdded);
    instanceAddedUnsubscribe();
  };
  unsubscriptions.push(unsubscribeInstanceAdded);

  // 2026-12-24 功能说明：取消监听与显示集订阅共用完整路由生命周期，退出时一并释放。
  signal?.addEventListener('abort', unsubscribeInstanceAdded, { once: true });
  if (signal?.aborted) {
    unsubscribeInstanceAdded();
    return unsubscriptions;
  }

  log.time(Enums.TimingEnum.STUDY_TO_DISPLAY_SETS);
  log.time(Enums.TimingEnum.STUDY_TO_FIRST_IMAGE);

  const allRetrieves = studyInstanceUIDs.map(StudyInstanceUID =>
    dataSource.retrieve.series.metadata({
      StudyInstanceUID,
      filters,
      returnPromises: true,
      signal,
      sortCriteria: customizationService.getCustomization('sortingCriteria'),
    })
  );

  const reportRetrieveError = error => {
    if (!signal?.aborted && instanceSubscriptionActive) {
      console.error(error);
    }
  };

  // log the error if this fails, otherwise it's so difficult to tell what went wrong...
  allRetrieves.forEach(retrieve => {
    retrieve.catch(reportRetrieveError);
  });

  // is displaysets from URL and has initialSOPInstanceUID or initialSeriesInstanceUID
  // then we need to wait for all display sets to be retrieved before applying the hanging protocol
  const params = utils.expandTmtvCompareQuery(new URLSearchParams(window.location.search));

  const initialSeriesInstanceUID = params && getSplitParam('initialseriesinstanceuid', params);
  const initialSOPInstanceUID = params && getSplitParam('initialsopinstanceuid', params);

  let displaySetFromUrl = false;
  if (initialSeriesInstanceUID || initialSOPInstanceUID) {
    displaySetFromUrl = true;
  }

  await Promise.allSettled(allRetrieves).then(async promises => {
    if (signal?.aborted) {
      return;
    }
    log.timeEnd(Enums.TimingEnum.STUDY_TO_DISPLAY_SETS);
    log.time(Enums.TimingEnum.DISPLAY_SETS_TO_FIRST_IMAGE);
    log.time(Enums.TimingEnum.DISPLAY_SETS_TO_ALL_IMAGES);

    const allPromises = [];
    const remainingPromises = [];

    // 2026-12-24 功能说明：必需及后台序列的错误均由有效路由记录，保留任务自身的完成结果。
    function startSeries(promise) {
      const started = Promise.resolve(promise.start());
      started.catch(reportRetrieveError);
      return started;
    }

    function startRemainingPromises(remainingPromises) {
      if (signal?.aborted || !instanceSubscriptionActive) {
        return;
      }
      remainingPromises.forEach(p => p.forEach(startSeries));
    }

    promises.forEach(promise => {
      const retrieveSeriesMetadataPromise = promise.value;
      if (!Array.isArray(retrieveSeriesMetadataPromise)) {
        return;
      }

      if (displaySetFromUrl) {
        const requiredSeriesPromises = retrieveSeriesMetadataPromise.map(startSeries);
        allPromises.push(Promise.allSettled(requiredSeriesPromises));
      } else {
        const { requiredSeries, remaining } = hangingProtocolService.filterSeriesRequiredForRun(
          hangingProtocolId,
          retrieveSeriesMetadataPromise
        );
        const requiredSeriesPromises = requiredSeries.map(startSeries);
        allPromises.push(Promise.allSettled(requiredSeriesPromises));
        remainingPromises.push(remaining);
      }
    });

    await Promise.allSettled(allPromises).then(applyHangingProtocol);
    if (signal?.aborted) {
      return;
    }
    startRemainingPromises(remainingPromises);
    applyHangingProtocol();
  }).catch(error => {
    unsubscribeInstanceAdded();
    throw error;
  });

  return unsubscriptions;
}
