import { api } from 'dicomweb-client';
import { DicomMetadataStore, classes, utils } from '@ohif/core';
import DisplaySetService from '../../../../core/src/services/DisplaySetService/DisplaySetService';
import { defaultRouteInit } from './defaultRouteInit';
import { createDicomWebApi, DicomWebConfig } from '../../../../../extensions/default/src/DicomWebDataSource';
import { clearStudyMetadataPromises } from '../../../../../extensions/default/src/DicomWebDataSource/retrieveStudyMetadata';

// Keep the metadata store, request cache, loaders and DisplaySetService real.
// Only the network, image-provider boundary and unrelated application services are mocked.
jest.mock('dicomweb-client', () => ({
  api: {
    DICOMwebClient: class {
      headers = {};
      retrieveStudyMetadata() {
        throw new Error('Unexpected study metadata request');
      }
      searchForSeries() {
        throw new Error('Unexpected series list request');
      }
      retrieveSeriesMetadata() {
        throw new Error('Unexpected series metadata request');
      }
    },
  },
}));

jest.mock('@ohif/core', () => ({
  DicomMetadataStore: jest.requireActual(
    '../../../../core/src/services/DicomMetadataStore'
  ).default,
  IWebApiDataSource: jest.requireActual(
    '../../../../core/src/DataSources/IWebApiDataSource'
  ).default,
  DICOMWeb: {},
  classes: { MetadataProvider: { addImageIdToUIDs: jest.fn() } },
  errorHandler: { getHTTPErrorHandler: () => undefined },
  utils: {
    ...jest.requireActual('../../../../core/src/utils/splitComma'),
    ...jest.requireActual('../../../../core/src/utils/tmtvCompareQuery'),
  },
  log: { time: jest.fn(), timeEnd: jest.fn() },
  Enums: { TimingEnum: {} },
}), { virtual: true });

const STUDY_A = '1.2.826.0.1.3680043.10.1000.1';
const STUDY_B = '1.2.826.0.1.3680043.10.1000.2';
const SERIES_A = `${STUDY_A}.1`;
const SECOND_SERIES_A = `${STUDY_A}.2`;
const THIRD_SERIES_A = `${STUDY_A}.3`;
const SERIES_B = `${STUDY_B}.1`;
const SECOND_SERIES_B = `${STUDY_B}.2`;
const THIRD_SERIES_B = `${STUDY_B}.3`;
const CT_SOP_CLASS = '1.2.840.10008.5.1.4.1.1.2';
const PET_SOP_CLASS = '1.2.840.10008.5.1.4.1.1.128';
const HANDLER_ID = 'b01-test-ct-handler';

type DicomJson = Record<string, { vr: string; Value: (string | number)[] }>;
type InstanceEvent = {
  StudyInstanceUID: string;
  SeriesInstanceUID: string;
  madeInClient: boolean;
};
type SeriesTask = {
  metadata: { SeriesInstanceUID: string };
  start: () => Promise<DicomJson[]>;
};
type DataSource = ReturnType<typeof createDicomWebApi>;

/** 2026-12-24 功能说明：手动控制请求开始与响应完成，精确构造跨路由竞态。 */
function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(res => {
    resolve = res;
  });
  return { promise, resolve };
}

function seriesMetadata(studyUID: string, seriesUID: string, number = 1, modality = 'CT'): DicomJson {
  return {
    '0020000D': { vr: 'UI', Value: [studyUID] },
    '0020000E': { vr: 'UI', Value: [seriesUID] },
    '00200011': { vr: 'IS', Value: [number] },
    '00080060': { vr: 'CS', Value: [modality] },
  };
}

function instanceMetadata(studyUID: string, seriesUID: string, modality = 'CT'): DicomJson[] {
  return [{
    ...seriesMetadata(studyUID, seriesUID, 1, modality),
    '00080016': { vr: 'UI', Value: [modality === 'PT' ? PET_SOP_CLASS : CT_SOP_CLASS] },
    '00080018': { vr: 'UI', Value: [`${seriesUID}.1`] },
    '00200013': { vr: 'IS', Value: [1] },
    '00280008': { vr: 'IS', Value: [1] },
    '00280010': { vr: 'US', Value: [16] },
    '00280011': { vr: 'US', Value: [16] },
  }];
}

describe('B01 DICOM metadata ownership across route lifecycles', () => {
  let displaySetService: DisplaySetService;
  let studyRequest: jest.SpyInstance;
  let seriesListRequest: jest.SpyInstance;
  let seriesRequest: jest.SpyInstance;
  let instanceEvents: InstanceEvent[];
  let seriesEvents: InstanceEvent[];
  let respondToPendingRequests: (() => void)[];
  let pendingOperations: Promise<unknown>[];
  let controllers: AbortController[];
  let unsubscribeCallbacks: (() => void)[];

  const imageMappings = classes.MetadataProvider.addImageIdToUIDs as jest.Mock;

  function track<T>(promise: Promise<T>): Promise<T> {
    pendingOperations.push(promise);
    return promise;
  }

  function controller() {
    const abortController = new AbortController();
    controllers.push(abortController);
    return abortController;
  }

  /** 2026-12-24 功能说明：隔离底层 HTTP 响应，不替换实际 metadata 加载和写入实现。 */
  function controlledResponse<T>(value: T) {
    const started = deferred<void>();
    const response = deferred<T>();
    const release = () => response.resolve(value);
    respondToPendingRequests.push(release);

    return {
      started: started.promise,
      request: () => {
        started.resolve(undefined);
        return response.promise;
      },
      release,
    };
  }

  function createSource(enableStudyLazyLoad: boolean): DataSource {
    const dataSource = createDicomWebApi({
      name: 'b01-test-pacs',
      wadoRoot: 'https://pacs.example/dicomweb',
      qidoRoot: 'https://pacs.example/dicomweb',
      imageRendering: 'wadors',
      enableStudyLazyLoad,
    } as DicomWebConfig, {
      services: { userAuthenticationService: { getAuthorizationHeader: () => ({}) } },
    });
    dataSource.initialize({ params: {}, query: new URLSearchParams() });
    return dataSource;
  }

  /** 2026-12-24 功能说明：使用真实 DisplaySetService，仅提供测试所需的最小 CT/PT handler。 */
  function initializeDisplaySets() {
    displaySetService.init({
      getModuleEntry: () => ({
        sopClassUids: [CT_SOP_CLASS, PET_SOP_CLASS],
        getDisplaySetsFromSeries: instances => [{
          displaySetInstanceUID: instances[0].SeriesInstanceUID,
          SOPClassHandlerId: HANDLER_ID,
          StudyInstanceUID: instances[0].StudyInstanceUID,
          SeriesInstanceUID: instances[0].SeriesInstanceUID,
          Modality: instances[0].Modality,
          instances,
        }],
      }),
    }, [HANDLER_ID]);
  }

  /** 2026-12-24 功能说明：复用真实 defaultRouteInit，模拟 Mode 生命周期而无需浏览器导航或渲染。 */
  function enterRoute(
    dataSource: DataSource,
    studyUID: string | string[],
    requiredSeriesCount = Infinity,
    filters = {}
  ) {
    initializeDisplaySets();
    const abortController = controller();
    const seriesSelected = deferred<SeriesTask[]>();
    const hangingProtocolRun = jest.fn();
    let unsubscriptions: (() => void)[] = [];

    const ready = track(defaultRouteInit({
      servicesManager: {
        services: {
          displaySetService,
          hangingProtocolService: {
            run: hangingProtocolRun,
            filterSeriesRequiredForRun: (_protocol, seriesPromises) => {
              seriesSelected.resolve(seriesPromises);
              return {
                requiredSeries: seriesPromises.slice(0, requiredSeriesCount),
                remaining: seriesPromises.slice(requiredSeriesCount),
              };
            },
          },
          customizationService: { getCustomization: () => () => 0 },
          uiNotificationService: { show: jest.fn() },
        },
      },
      dataSource,
      studyInstanceUIDs: Array.isArray(studyUID) ? studyUID : [studyUID],
      filters,
      signal: abortController.signal,
    } as any, 'default', 0).then(unsubs => {
      unsubscriptions = unsubs;
      if (abortController.signal.aborted) {
        unsubscriptions.forEach(unsubscribe => unsubscribe());
      }
    }));

    function exit() {
      abortController.abort();
      unsubscriptions.forEach(unsubscribe => unsubscribe());
      displaySetService.onModeExit();
    }

    unsubscribeCallbacks.push(() => unsubscriptions.forEach(unsubscribe => unsubscribe()));
    return { abortController, ready, seriesSelected: seriesSelected.promise, hangingProtocolRun, exit };
  }

  function requestMetadata(dataSource: DataSource, studyUID: string, options = {}) {
    return track(dataSource.retrieve.series.metadata({
      StudyInstanceUID: studyUID,
      returnPromises: true,
      ...options,
    })) as Promise<SeriesTask[]>;
  }

  function snapshotStudy(studyUID: string) {
    const study = DicomMetadataStore.getStudy(studyUID);
    return {
      series: study?.series.map(series => ({
        uid: series.SeriesInstanceUID,
        instances: series.instances.map(instance => instance.SOPInstanceUID),
      })),
      isLoaded: study?.isLoaded,
      instanceEvents: instanceEvents.filter(event => event.StudyInstanceUID === studyUID),
      seriesEvents: seriesEvents.filter(event => event.StudyInstanceUID === studyUID).length,
      mappings: imageMappings.mock.calls.filter(([, uids]) => uids.StudyInstanceUID === studyUID).length,
    };
  }

  function activeStudyUIDs() {
    return displaySetService.getActiveDisplaySets().map(displaySet => displaySet.StudyInstanceUID);
  }

  beforeEach(() => {
    clearStudyFixture();
    imageMappings.mockClear();
    displaySetService = new DisplaySetService();
    instanceEvents = [];
    seriesEvents = [];
    respondToPendingRequests = [];
    pendingOperations = [];
    controllers = [];
    unsubscribeCallbacks = [
      DicomMetadataStore.subscribe(DicomMetadataStore.EVENTS.INSTANCES_ADDED,
        event => instanceEvents.push(event)).unsubscribe,
      DicomMetadataStore.subscribe(DicomMetadataStore.EVENTS.SERIES_ADDED,
        event => seriesEvents.push(event)).unsubscribe,
    ];
    studyRequest = jest.spyOn(api.DICOMwebClient.prototype, 'retrieveStudyMetadata')
      .mockImplementation(({ studyInstanceUID }) => Promise.resolve(instanceMetadata(studyInstanceUID, `${studyInstanceUID}.1`)));
    seriesListRequest = jest.spyOn(api.DICOMwebClient.prototype, 'searchForSeries')
      .mockImplementation(({ studyInstanceUID }) => Promise.resolve([seriesMetadata(studyInstanceUID, `${studyInstanceUID}.1`)]));
    seriesRequest = jest.spyOn(api.DICOMwebClient.prototype, 'retrieveSeriesMetadata')
      .mockImplementation(({ studyInstanceUID, seriesInstanceUID }) => Promise.resolve(instanceMetadata(studyInstanceUID, seriesInstanceUID)));
  });

  afterEach(async () => {
    // 2026-12-24 功能说明：断言失败时也释放模拟响应并退订，避免旧测试异步写入影响下一测试。
    controllers.forEach(abortController => abortController.abort());
    respondToPendingRequests.forEach(release => release());
    await Promise.allSettled(pendingOperations);
    unsubscribeCallbacks.forEach(unsubscribe => unsubscribe());
    displaySetService.onModeExit();
    clearStudyFixture();
    jest.restoreAllMocks();
  });

  test('Sync: disposing A before its response leaves B metadata and active DisplaySets intact', async () => {
    const source = createSource(false);
    const response = controlledResponse(instanceMetadata(STUDY_A, SERIES_A));
    studyRequest.mockImplementationOnce(response.request);

    const a = enterRoute(source, STUDY_A);
    await response.started;
    a.exit();
    const b = enterRoute(source, STUDY_B);
    await b.ready;
    expect(activeStudyUIDs()).toEqual([STUDY_B]);
    const beforeA = snapshotStudy(STUDY_A);
    const beforeB = snapshotStudy(STUDY_B);

    response.release();
    await a.ready;

    expect({ a: snapshotStudy(STUDY_A), b: snapshotStudy(STUDY_B), active: activeStudyUIDs() })
      .toEqual({ a: beforeA, b: beforeB, active: [STUDY_B] });
    expect(b.hangingProtocolRun).toHaveBeenCalled();
  });

  test('Lazy: a cancelled series list response cannot add summaries or start A series', async () => {
    const source = createSource(true);
    const response = controlledResponse([seriesMetadata(STUDY_A, SERIES_A)]);
    seriesListRequest.mockImplementationOnce(response.request);

    const a = enterRoute(source, STUDY_A);
    await response.started;
    a.exit();
    const b = enterRoute(source, STUDY_B);
    await b.ready;
    expect(activeStudyUIDs()).toEqual([STUDY_B]);
    const beforeA = snapshotStudy(STUDY_A);
    const beforeB = snapshotStudy(STUDY_B);

    response.release();
    await a.ready;

    expect(seriesRequest).not.toHaveBeenCalledWith(expect.objectContaining({ studyInstanceUID: STUDY_A }));
    expect({ a: snapshotStudy(STUDY_A), b: snapshotStudy(STUDY_B), active: activeStudyUIDs() })
      .toEqual({ a: beforeA, b: beforeB, active: [STUDY_B] });
  });

  test('Lazy: an already-started A sequence cannot add instances or mappings after switching to B', async () => {
    const source = createSource(true);
    const response = controlledResponse(instanceMetadata(STUDY_A, SERIES_A));
    seriesRequest.mockImplementationOnce(response.request);

    const a = enterRoute(source, STUDY_A);
    await response.started;
    a.exit();
    const b = enterRoute(source, STUDY_B);
    await b.ready;
    expect(activeStudyUIDs()).toEqual([STUDY_B]);
    const beforeA = snapshotStudy(STUDY_A); // The pre-abort summary is legitimate.
    const beforeB = snapshotStudy(STUDY_B);

    response.release();
    await a.ready;

    expect({ a: snapshotStudy(STUDY_A), b: snapshotStudy(STUDY_B), active: activeStudyUIDs() })
      .toEqual({ a: beforeA, b: beforeB, active: [STUDY_B] });
  });

  test('Lazy: both valid consumers broadcast their own event while sharing one HTTP request', async () => {
    const source = createSource(true);
    const response = controlledResponse(instanceMetadata(STUDY_A, SERIES_A));
    seriesRequest.mockImplementationOnce(response.request);
    const [taskA] = await requestMetadata(source, STUDY_A, {
      signal: controller().signal, madeInClient: false,
    });
    const [taskB] = await requestMetadata(source, STUDY_A, {
      signal: controller().signal, madeInClient: true,
    });

    const aCompletion = track(taskA.start());
    const bCompletion = track(taskB.start());
    await response.started;
    response.release();
    await Promise.all([aCompletion, bCompletion]);

    expect({
      requests: seriesRequest.mock.calls.length,
      eventCount: instanceEvents.length,
      eventOrigins: instanceEvents.map(event => event.madeInClient),
      mappings: imageMappings.mock.calls.length,
      instanceCount: DicomMetadataStore.getSeries(STUDY_A, SERIES_A)?.instances.length,
    }).toEqual({
      requests: 1,
      eventCount: 2,
      eventOrigins: expect.arrayContaining([false, true]),
      mappings: 2,
      instanceCount: 1,
    });
  });

  test.each(['A', 'B'])('Lazy: shared unstarted sequence, consumer %s cancels and the other remains valid', async cancelled => {
    const source = createSource(true);
    const response = controlledResponse(instanceMetadata(STUDY_A, SERIES_A));
    seriesRequest.mockImplementationOnce(response.request);
    const a = controller();
    const b = controller();
    const [taskA] = await requestMetadata(source, STUDY_A, { signal: a.signal, madeInClient: false });
    const [taskB] = await requestMetadata(source, STUDY_A, { signal: b.signal, madeInClient: true });

    const cancelledController = cancelled === 'A' ? a : b;
    const cancelledTask = cancelled === 'A' ? taskA : taskB;
    const activeTask = cancelled === 'A' ? taskB : taskA;
    cancelledController.abort();
    const cancelledCompletion = track(cancelledTask.start());
    const callsAfterCancelledStart = seriesRequest.mock.calls.length;
    const activeCompletion = track(activeTask.start());
    await response.started;
    response.release();
    await Promise.all([cancelledCompletion, activeCompletion]);

    expect({
      independent: taskA !== taskB,
      callsAfterCancelledStart,
      sharedCalls: seriesRequest.mock.calls.length,
      events: instanceEvents.map(event => event.madeInClient),
      mappings: imageMappings.mock.calls.length,
      instanceCount: DicomMetadataStore.getSeries(STUDY_A, SERIES_A)?.instances.length,
    }).toEqual({
      independent: true,
      callsAfterCancelledStart: 0,
      sharedCalls: 1,
      events: [cancelled === 'A'],
      mappings: 1,
      instanceCount: 1,
    });
  });

  test('Lazy: A to B to A shares the pending HTTP response but only the new A writes', async () => {
    const source = createSource(true);
    const response = controlledResponse(instanceMetadata(STUDY_A, SERIES_A));
    seriesRequest.mockImplementationOnce(response.request);

    const a1 = enterRoute(source, STUDY_A);
    await response.started;
    a1.exit();
    const b = enterRoute(source, STUDY_B);
    await b.ready;
    b.exit();
    const a2 = enterRoute(source, STUDY_A);
    await a2.seriesSelected;

    response.release();
    await Promise.all([a1.ready, a2.ready]);

    expect({
      callsForA: seriesRequest.mock.calls.filter(([options]) => options.studyInstanceUID === STUDY_A).length,
      eventsForA: instanceEvents.filter(event => event.StudyInstanceUID === STUDY_A).length,
      mappingsForA: snapshotStudy(STUDY_A).mappings,
      active: activeStudyUIDs(),
    }).toEqual({ callsForA: 1, eventsForA: 1, mappingsForA: 1, active: [STUDY_A] });
    expect(a2.hangingProtocolRun).toHaveBeenCalled();
  });

  test('Lazy: isLoaded waits for all successful series and a repeated start does not count twice', async () => {
    const source = createSource(true);
    seriesListRequest.mockResolvedValueOnce([
      seriesMetadata(STUDY_A, SERIES_A, 1),
      seriesMetadata(STUDY_A, SECOND_SERIES_A, 2),
    ]);
    const first = controlledResponse(instanceMetadata(STUDY_A, SERIES_A));
    const second = controlledResponse(instanceMetadata(STUDY_A, SECOND_SERIES_A));
    seriesRequest.mockImplementation(({ seriesInstanceUID }) =>
      seriesInstanceUID === SERIES_A ? first.request() : second.request());
    const [firstTask, secondTask] = await requestMetadata(source, STUDY_A, { signal: controller().signal });
    const beforeStarting = DicomMetadataStore.getStudy(STUDY_A)?.isLoaded;

    const firstCompletion = track(firstTask.start());
    const duplicateCompletion = track(firstTask.start());
    await first.started;
    first.release();
    await Promise.all([firstCompletion, duplicateCompletion]);
    const afterFirst = DicomMetadataStore.getStudy(STUDY_A)?.isLoaded;

    const secondCompletion = track(secondTask.start());
    await second.started;
    second.release();
    await secondCompletion;

    expect({
      states: [beforeStarting, afterFirst, DicomMetadataStore.getStudy(STUDY_A)?.isLoaded],
      requests: seriesRequest.mock.calls.length,
      events: instanceEvents.length,
    }).toEqual({ states: [false, false, true], requests: 2, events: 2 });
  });

  test('an expired route callback cannot create a DisplaySet during exit', async () => {
    const source = createSource(false);
    const route = enterRoute(source, STUDY_A);
    await route.ready;
    const makeDisplaySets = jest.spyOn(displaySetService, 'makeDisplaySets');

    // Mode aborts before the rest of its synchronous exit sequence and unsubscription.
    route.abortController.abort();
    DicomMetadataStore.addInstances(DicomMetadataStore.getSeries(STUDY_A, SERIES_A).instances);

    expect(makeDisplaySets).not.toHaveBeenCalled();
  });

  test('a normally completed route keeps its listener until exit and releases it afterwards', async () => {
    const route = enterRoute(createSource(false), STUDY_A);
    await route.ready;
    const makeDisplaySets = jest.spyOn(displaySetService, 'makeDisplaySets');
    const instances = DicomMetadataStore.getSeries(STUDY_A, SERIES_A).instances;

    DicomMetadataStore.addInstances(instances);
    expect(makeDisplaySets).toHaveBeenCalledTimes(1);

    route.exit();
    makeDisplaySets.mockClear();
    DicomMetadataStore.addInstances(instances);
    expect(makeDisplaySets).not.toHaveBeenCalled();
  });

  test('Lazy: a cancelled in-flight sequence does not mark its study as loaded', async () => {
    const source = createSource(true);
    const response = controlledResponse(instanceMetadata(STUDY_A, SERIES_A));
    seriesRequest.mockImplementationOnce(response.request);
    const abortController = controller();
    const [task] = await requestMetadata(source, STUDY_A, { signal: abortController.signal });
    const completion = track(task.start());
    await response.started;
    abortController.abort();
    response.release();
    await completion;

    expect({
      loaded: DicomMetadataStore.getStudy(STUDY_A)?.isLoaded,
      events: instanceEvents.length,
      mappings: imageMappings.mock.calls.length,
    }).toEqual({ loaded: false, events: 0, mappings: 0 });
  });

  test('Lazy: a real request failure remains visible to the caller and does not mark the study as loaded', async () => {
    const source = createSource(true);
    const error = new Error('B01 simulated HTTP failure');
    seriesRequest.mockRejectedValueOnce(error);

    await expect(track(source.retrieve.series.metadata({
      StudyInstanceUID: STUDY_A,
      signal: controller().signal,
    }))).rejects.toBe(error);

    expect(DicomMetadataStore.getStudy(STUDY_A)?.isLoaded).toBe(false);
    expect(instanceEvents).toHaveLength(0);
  });

  test.each([false, true])('metadata without a signal still loads normally (Lazy=%s)', async enableStudyLazyLoad => {
    const source = createSource(enableStudyLazyLoad);
    await track(source.retrieve.series.metadata({ StudyInstanceUID: STUDY_A }));

    expect(DicomMetadataStore.getSeries(STUDY_A, SERIES_A)?.instances).toHaveLength(1);
    expect(instanceEvents).toHaveLength(1);
    expect(imageMappings).toHaveBeenCalledTimes(1);
    if (enableStudyLazyLoad) {
      expect(DicomMetadataStore.getStudy(STUDY_A)?.isLoaded).toBe(true);
    }
  });

  test.each([false, true])('Lazy: neither consumer writes when both cancel (already started=%s)', async alreadyStarted => {
    const source = createSource(true);
    const response = controlledResponse(instanceMetadata(STUDY_A, SERIES_A));
    seriesRequest.mockImplementationOnce(response.request);
    const a = controller();
    const b = controller();
    const [taskA] = await requestMetadata(source, STUDY_A, { signal: a.signal });
    const [taskB] = await requestMetadata(source, STUDY_A, { signal: b.signal });

    let completions: Promise<DicomJson[]>[] = [];
    if (alreadyStarted) {
      completions = [track(taskA.start()), track(taskB.start())];
      await response.started;
    }
    a.abort();
    b.abort();
    if (!alreadyStarted) {
      completions = [track(taskA.start()), track(taskB.start())];
    }
    response.release();
    await Promise.all(completions);

    expect({
      requests: seriesRequest.mock.calls.length,
      loaded: DicomMetadataStore.getStudy(STUDY_A)?.isLoaded,
      instances: DicomMetadataStore.getSeries(STUDY_A, SERIES_A)?.instances.length,
      events: instanceEvents.length,
      mappings: imageMappings.mock.calls.length,
    }).toEqual({
      requests: alreadyStarted ? 1 : 0,
      loaded: false,
      instances: 0,
      events: 0,
      mappings: 0,
    });
  });

  test('Lazy: a shared HTTP rejection is ignored only by the cancelled consumer', async () => {
    const source = createSource(true);
    const response = controlledResponse(undefined);
    const error = new Error('B01 shared HTTP failure');
    seriesRequest.mockImplementationOnce(() => response.request().then(() => {
      throw error;
    }));
    const cancelled = controller();
    const active = controller();
    const [taskA] = await requestMetadata(source, STUDY_A, { signal: cancelled.signal });
    const [taskB] = await requestMetadata(source, STUDY_A, { signal: active.signal });
    const completions = Promise.allSettled([track(taskA.start()), track(taskB.start())]);

    await response.started;
    cancelled.abort();
    response.release();

    await expect(completions).resolves.toEqual([
      { status: 'fulfilled', value: [] },
      { status: 'rejected', reason: error },
    ]);
    expect(seriesRequest).toHaveBeenCalledTimes(1);
    expect(DicomMetadataStore.getStudy(STUDY_A)?.isLoaded).toBe(false);
    expect(instanceEvents).toHaveLength(0);
  });

  test('Lazy: a caller without a signal can still start a shared sequence after another consumer cancels', async () => {
    const source = createSource(true);
    const cancelled = controller();
    const [cancelledTask] = await requestMetadata(source, STUDY_A, { signal: cancelled.signal });
    const [activeTask] = await requestMetadata(source, STUDY_A);
    cancelled.abort();

    await expect(track(cancelledTask.start())).resolves.toEqual([]);
    expect(seriesRequest).not.toHaveBeenCalled();
    await track(activeTask.start());

    expect(seriesRequest).toHaveBeenCalledTimes(1);
    expect(DicomMetadataStore.getSeries(STUDY_A, SERIES_A)?.instances).toHaveLength(1);
    expect(DicomMetadataStore.getStudy(STUDY_A)?.isLoaded).toBe(true);
    expect(instanceEvents).toHaveLength(1);
  });

  test.each([false, true])('abort during synchronous series summary broadcast stops later instance writes (Lazy=%s)', async enableStudyLazyLoad => {
    const source = createSource(enableStudyLazyLoad);
    const abortController = controller();
    unsubscribeCallbacks.push(DicomMetadataStore.subscribe(
      DicomMetadataStore.EVENTS.SERIES_ADDED,
      () => abortController.abort()
    ).unsubscribe);

    await track(source.retrieve.series.metadata({ StudyInstanceUID: STUDY_A, signal: abortController.signal }));

    expect(abortController.signal.aborted).toBe(true);
    expect(DicomMetadataStore.getSeries(STUDY_A, SERIES_A)?.instances).toHaveLength(0);
    expect(DicomMetadataStore.getStudy(STUDY_A)?.isLoaded).toBe(false);
    expect(instanceEvents).toHaveLength(0);
    expect(seriesRequest).not.toHaveBeenCalled();
    // Sync registers the mapping before the still-valid summary write; Lazy never starts its sequence.
    expect(imageMappings).toHaveBeenCalledTimes(enableStudyLazyLoad ? 0 : 1);
  });

  test('Sync: a request rejection after route exit is not reported as a current route error', async () => {
    const source = createSource(false);
    const response = controlledResponse(undefined);
    const error = new Error('B01 delayed HTTP failure');
    studyRequest.mockImplementationOnce(() => response.request().then(() => {
      throw error;
    }));
    const consoleError = jest.spyOn(console, 'error').mockImplementation(() => undefined);
    const a = enterRoute(source, STUDY_A);
    await response.started;
    a.exit();
    const b = enterRoute(source, STUDY_B);
    await b.ready;

    response.release();
    await a.ready;

    expect(consoleError).not.toHaveBeenCalledWith(error);
    expect(activeStudyUIDs()).toEqual([STUDY_B]);
    expect(DicomMetadataStore.getStudy(STUDY_A)).toBeUndefined();
  });

  test.each([false, true])('Lazy: remaining series starts after required series, reporting failures only for a valid route (cancel=%s)', async cancel => {
    const source = createSource(true);
    seriesListRequest.mockResolvedValueOnce([
      seriesMetadata(STUDY_A, SERIES_A, 1),
      seriesMetadata(STUDY_A, SECOND_SERIES_A, 2),
    ]);
    const first = controlledResponse(instanceMetadata(STUDY_A, SERIES_A));
    const second = controlledResponse(undefined);
    const error = new Error('B01 remaining series HTTP failure');
    seriesRequest.mockImplementation(({ seriesInstanceUID }) =>
      seriesInstanceUID === SERIES_A ? first.request() : second.request().then(() => {
        throw error;
      }));
    const consoleError = jest.spyOn(console, 'error').mockImplementation(() => undefined);
    const route = enterRoute(source, STUDY_A, 1);
    const tasks = await route.seriesSelected;
    await first.started;
    expect(seriesRequest).toHaveBeenCalledTimes(1);
    first.release();
    await route.ready;
    await second.started;
    expect(DicomMetadataStore.getStudy(STUDY_A)?.isLoaded).toBe(false);

    if (cancel) {
      route.exit();
    }
    const remaining = Promise.allSettled([track(tasks[1].start())]);
    second.release();

    await expect(remaining).resolves.toEqual(cancel
      ? [{ status: 'fulfilled', value: [] }]
      : [{ status: 'rejected', reason: error }]);
    if (cancel) {
      expect(consoleError).not.toHaveBeenCalledWith(error);
    } else {
      expect(consoleError).toHaveBeenCalledWith(error);
    }
    expect(seriesRequest).toHaveBeenCalledTimes(2);
    expect(DicomMetadataStore.getStudy(STUDY_A)?.isLoaded).toBe(false);
    expect(instanceEvents).toHaveLength(1);
  });

  describe('TMTV selected CT/PET metadata', () => {
    const selectedA = [
      { studyUID: STUDY_A, seriesUID: SERIES_A, modality: 'CT' },
      { studyUID: STUDY_A, seriesUID: SECOND_SERIES_A, modality: 'PT' },
    ];
    const selectedB = [
      { studyUID: STUDY_B, seriesUID: SERIES_B, modality: 'CT' },
      { studyUID: STUDY_B, seriesUID: SECOND_SERIES_B, modality: 'PT' },
    ];
    const catalog = [
      ...selectedA,
      ...selectedB,
      { studyUID: STUDY_A, seriesUID: THIRD_SERIES_A, modality: 'CT' },
      { studyUID: STUDY_B, seriesUID: THIRD_SERIES_B, modality: 'CT' },
    ];

    /** 2026-12-24 功能说明：模拟两个检查各有 CT、PET 和未选中的序列，验证仅加载选定配对。 */
    function mockTmtvCatalog() {
      seriesListRequest.mockImplementation(({ studyInstanceUID, queryParams }) => {
        const requestedUID = queryParams?.SeriesInstanceUID;
        const matching = catalog.filter(series => series.studyUID === studyInstanceUID &&
          (!requestedUID || series.seriesUID === requestedUID));
        return Promise.resolve(matching.map((series, index) =>
          seriesMetadata(series.studyUID, series.seriesUID, index + 1, series.modality)
        ));
      });
      seriesRequest.mockImplementation(({ studyInstanceUID, seriesInstanceUID }) => {
        const series = catalog.find(item => item.studyUID === studyInstanceUID &&
          item.seriesUID === seriesInstanceUID);
        if (!series) {
          throw new Error(`Wrong TMTV study/series pair: ${studyInstanceUID}/${seriesInstanceUID}`);
        }
        return Promise.resolve(instanceMetadata(series.studyUID, series.seriesUID, series.modality));
      });
      studyRequest.mockImplementation(({ studyInstanceUID }) => Promise.resolve(
        catalog.filter(series => series.studyUID === studyInstanceUID).flatMap(series =>
          instanceMetadata(series.studyUID, series.seriesUID, series.modality)
        )
      ));
    }

    /** 2026-12-24 功能说明：检查 HTTP、元数据、映射、事件及活动显示集的 Study/Series 归属。 */
    function expectTmtvSelection(selected: typeof selectedA, lazy: boolean) {
      const pairs = selected.map(series => `${series.studyUID}/${series.seriesUID}`).sort();
      const studies = [...new Set(selected.map(series => series.studyUID))].sort();
      expect(studyRequest).not.toHaveBeenCalled();
      expect(seriesRequest.mock.calls.map(([options]) =>
        `${options.studyInstanceUID}/${options.seriesInstanceUID}`).sort()).toEqual(pairs);
      expect(seriesListRequest.mock.calls.map(([options]) =>
        `${options.studyInstanceUID}/${options.queryParams.SeriesInstanceUID}`).sort())
        .toEqual(lazy ? pairs : []);
      expect(instanceEvents.map(event => `${event.StudyInstanceUID}/${event.SeriesInstanceUID}`).sort())
        .toEqual(pairs);
      expect(imageMappings.mock.calls.map(([, uids]) => `${uids.StudyInstanceUID}/${uids.SeriesInstanceUID}`).sort())
        .toEqual(pairs);
      expect(DicomMetadataStore.getStudyInstanceUIDs().sort()).toEqual(studies);

      for (const studyUID of studies) {
        const expectedSeries = selected.filter(series => series.studyUID === studyUID);
        const study = DicomMetadataStore.getStudy(studyUID);
        expect(study.series.map(series => series.SeriesInstanceUID).sort())
          .toEqual(expectedSeries.map(series => series.seriesUID).sort());
        for (const series of expectedSeries) {
          const instances = DicomMetadataStore.getSeries(series.studyUID, series.seriesUID).instances;
          expect(instances).toHaveLength(1);
          expect(instances[0]).toMatchObject({
            StudyInstanceUID: series.studyUID,
            SeriesInstanceUID: series.seriesUID,
            Modality: series.modality,
            SOPClassUID: series.modality === 'PT' ? PET_SOP_CLASS : CT_SOP_CLASS,
          });
        }
      }

      const expectedDisplaySets = selected.map(series =>
        `${series.studyUID}/${series.seriesUID}/${series.modality}`).sort();
      expect(displaySetService.getActiveDisplaySets().map(displaySet =>
        `${displaySet.StudyInstanceUID}/${displaySet.SeriesInstanceUID}/${displaySet.Modality}`).sort())
        .toEqual(expectedDisplaySets);
    }

    test.each([false, true])('TMTV single Study loads only selected CT and PET (Lazy=%s)', async lazy => {
      const source = createSource(lazy);
      mockTmtvCatalog();
      const route = enterRoute(source, STUDY_A, Infinity, {
        seriesInstanceUID: selectedA.map(series => series.seriesUID),
      });

      await route.ready;

      expectTmtvSelection(selectedA, lazy);
      expect(route.hangingProtocolRun).toHaveBeenCalled();
    });

    test.each([false, true])('TMTV comparison short link loads each Study’s own CT and PET (Lazy=%s)', async lazy => {
      const source = createSource(lazy);
      mockTmtvCatalog();
      const query = utils.createTmtvCompareQuery({
        studyInstanceUid: STUDY_A,
        ctSeriesUid: SERIES_A,
        ptSeriesUid: SECOND_SERIES_A,
      }, {
        studyInstanceUid: STUDY_B,
        ctSeriesUid: SERIES_B,
        ptSeriesUid: SECOND_SERIES_B,
      });
      if (!query) {
        throw new Error('Unable to create TMTV comparison fixture');
      }
      const expanded = utils.expandTmtvCompareQuery(query);
      if (!expanded) {
        throw new Error('Unable to expand TMTV comparison fixture');
      }
      const studyUIDs = utils.getSplitParam('studyinstanceuids', expanded);
      const filters = Object.fromEntries([...expanded.keys()].map(key => [
        key, utils.getSplitParam(key.toLowerCase(), expanded),
      ]));
      expect(studyUIDs).toEqual([STUDY_A, STUDY_B]);
      expect(filters.tmtvbaselineseriesinstanceuids).toEqual([SERIES_A, SECOND_SERIES_A]);
      expect(filters.tmtvfollowupseriesinstanceuids).toEqual([SERIES_B, SECOND_SERIES_B]);

      const originalUrl = window.location.href;
      const originalState = window.history.state;
      try {
        window.history.replaceState(null, '', `?${query.toString()}`);
        const route = enterRoute(source, studyUIDs, Infinity, filters);
        await route.ready;

        expectTmtvSelection([...selectedA, ...selectedB], lazy);
        expect(route.hangingProtocolRun).toHaveBeenCalled();
      } finally {
        window.history.replaceState(originalState, '', originalUrl);
      }
    });

    test.each([false, true])('TMTV comparison switching one selected CT rejects its delayed response and reuses the other Study (Lazy=%s)', async lazy => {
      const source = createSource(lazy);
      mockTmtvCatalog();
      const delayed = controlledResponse(instanceMetadata(STUDY_A, SERIES_A, 'CT'));
      const retrieveSeries = seriesRequest.getMockImplementation();
      seriesRequest.mockImplementation(options =>
        options.studyInstanceUID === STUDY_A && options.seriesInstanceUID === SERIES_A
          ? delayed.request()
          : retrieveSeries(options));
      const comparisonFilters = {
        tmtvbaselinestudyinstanceuid: [STUDY_A],
        tmtvbaselineseriesinstanceuids: [SERIES_A, SECOND_SERIES_A],
        tmtvfollowupstudyinstanceuid: [STUDY_B],
        tmtvfollowupseriesinstanceuids: [SERIES_B, SECOND_SERIES_B],
      };

      const previous = enterRoute(source, [STUDY_A, STUDY_B], Infinity, comparisonFilters);
      await delayed.started;
      previous.exit();
      const next = enterRoute(source, [STUDY_A, STUDY_B], Infinity, {
        ...comparisonFilters,
        tmtvbaselineseriesinstanceuids: [THIRD_SERIES_A, SECOND_SERIES_A],
      });
      await next.ready;

      const selected = [THIRD_SERIES_A, SECOND_SERIES_A, SERIES_B, SECOND_SERIES_B].sort();
      const activeSeries = () => displaySetService.getActiveDisplaySets()
        .map(displaySet => displaySet.SeriesInstanceUID).sort();
      expect(activeSeries()).toEqual(selected);
      expect(seriesRequest.mock.calls.filter(([options]) => options.studyInstanceUID === STUDY_B)
        .map(([options]) => options.seriesInstanceUID).sort()).toEqual([SERIES_B, SECOND_SERIES_B]);
      const beforeA = snapshotStudy(STUDY_A);
      const beforeB = snapshotStudy(STUDY_B);

      delayed.release();
      await previous.ready;

      expect(snapshotStudy(STUDY_A)).toEqual(beforeA);
      expect(snapshotStudy(STUDY_B)).toEqual(beforeB);
      expect(activeSeries()).toEqual(selected);
      expect(instanceEvents.some(event => event.SeriesInstanceUID === SERIES_A)).toBe(false);
      expect(DicomMetadataStore.getSeries(STUDY_A, SERIES_A)?.instances.length ?? 0).toBe(0);
    });

    test.each([false, true])('TMTV same Study and same CT/PET array shares requests while consumers complete independently (Lazy=%s)', async lazy => {
      const source = createSource(lazy);
      mockTmtvCatalog();
      const filters = { seriesInstanceUID: [SERIES_A, SECOND_SERIES_A] };
      if (lazy) {
        const tasksA = await requestMetadata(source, STUDY_A, {
          filters, signal: controller().signal, madeInClient: false,
        });
        const tasksB = await requestMetadata(source, STUDY_A, {
          filters, signal: controller().signal, madeInClient: true,
        });
        expect(tasksA.map(task => task.metadata.SeriesInstanceUID)).toEqual(filters.seriesInstanceUID);
        expect(tasksB.map(task => task.metadata.SeriesInstanceUID)).toEqual(filters.seriesInstanceUID);
        expect(tasksA[0]).not.toBe(tasksB[0]);
        await Promise.all([...tasksA, ...tasksB].map(task => track(task.start())));
      } else {
        await Promise.all([false, true].map(madeInClient => track(source.retrieve.series.metadata({
          StudyInstanceUID: STUDY_A, filters, signal: controller().signal, madeInClient,
        }))));
      }

      expect(seriesListRequest).toHaveBeenCalledTimes(lazy ? 2 : 0);
      expect(seriesRequest).toHaveBeenCalledTimes(2);
      expect(instanceEvents).toHaveLength(4);
      expect(instanceEvents.filter(event => !event.madeInClient).map(event => event.SeriesInstanceUID))
        .toEqual(filters.seriesInstanceUID);
      expect(instanceEvents.filter(event => event.madeInClient).map(event => event.SeriesInstanceUID))
        .toEqual(filters.seriesInstanceUID);
      expect(DicomMetadataStore.getSeries(STUDY_A, SERIES_A).instances).toHaveLength(1);
      expect(DicomMetadataStore.getSeries(STUDY_A, SECOND_SERIES_A).instances).toHaveLength(1);
      expect(DicomMetadataStore.getSeries(STUDY_A, THIRD_SERIES_A)).toBeUndefined();
      expect(DicomMetadataStore.getStudy(STUDY_A).isLoaded).toBe(lazy);
    });
  });

  describe('B01 review: same Study with different series filters', () => {
    const allSeries = [SERIES_A, SECOND_SERIES_A, THIRD_SERIES_A];

    // 2026-12-24 功能说明：模拟正常支持 SeriesInstanceUID 的 QIDO 服务，保留真实过滤及缓存调用链。
    function mockFilteredSeriesCatalog() {
      seriesListRequest.mockImplementation(({ studyInstanceUID, queryParams }) => {
        const filter = queryParams?.SeriesInstanceUID;
        const requestedSeries = filter
          ? allSeries.filter(uid => uid === filter)
          : allSeries;
        return Promise.resolve(requestedSeries.map(uid =>
          seriesMetadata(studyInstanceUID, uid, allSeries.indexOf(uid) + 1)
        ));
      });
    }

    /** 2026-12-24 功能说明：同一 Study 的两个不同数组过滤消费者，各自控制每个序列响应。 */
    async function startFilteredConsumers() {
      const source = createSource(true);
      mockFilteredSeriesCatalog();
      const responseA = controlledResponse(instanceMetadata(STUDY_A, SERIES_A));
      const responsesB = allSeries.map(uid => controlledResponse(instanceMetadata(STUDY_A, uid)));
      seriesRequest.mockImplementationOnce(responseA.request);
      seriesRequest.mockImplementation(({ seriesInstanceUID }) => {
        const response = responsesB[allSeries.indexOf(seriesInstanceUID)];
        if (!response) {
          throw new Error(`Unexpected filtered series: ${seriesInstanceUID}`);
        }
        return response.request();
      });

      const a = controller();
      const b = controller();
      const tasksA = await requestMetadata(source, STUDY_A, {
        signal: a.signal,
        filters: { seriesInstanceUID: [SERIES_A] },
        madeInClient: false,
      });
      const sharedStudy = DicomMetadataStore.getStudy(STUDY_A);
      const tasksB = await requestMetadata(source, STUDY_A, {
        signal: b.signal,
        filters: { seriesInstanceUID: allSeries },
        madeInClient: true,
      });

      expect(DicomMetadataStore.getStudy(STUDY_A)).toBe(sharedStudy);
      expect(tasksA.map(task => task.metadata.SeriesInstanceUID)).toEqual([SERIES_A]);
      expect(tasksB.map(task => task.metadata.SeriesInstanceUID)).toEqual(allSeries);
      expect(seriesListRequest.mock.calls.map(([options]) => options.queryParams.SeriesInstanceUID))
        .toEqual([SERIES_A, ...allSeries]);

      const completionA = track(tasksA[0].start());
      await responseA.started;
      const completionsB = tasksB.map(task => track(task.start()));
      await Promise.all(responsesB.map(response => response.started));
      expect(seriesRequest.mock.calls.map(([options]) => options.seriesInstanceUID))
        .toEqual([SERIES_A, ...allSeries]);

      return { a, b, tasksA, tasksB, responseA, responsesB, completionA, completionsB };
    }

    test('isLoaded records a completed request while another valid consumer still awaits its own series', async () => {
      const { tasksB, responseA, responsesB, completionA, completionsB } =
        await startFilteredConsumers();
      let bCompleted = false;
      const allB = track(Promise.all(completionsB).then(() => {
        bCompleted = true;
      }));
      expect(tasksB[0].start()).toBe(completionsB[0]);
      const states = [DicomMetadataStore.getStudy(STUDY_A).isLoaded];

      responseA.release();
      await completionA;
      states.push(DicomMetadataStore.getStudy(STUDY_A).isLoaded);
      expect(bCompleted).toBe(false);
      expect(instanceEvents).toEqual([
        { StudyInstanceUID: STUDY_A, SeriesInstanceUID: SERIES_A, madeInClient: false },
      ]);
      expect(DicomMetadataStore.getSeries(STUDY_A, SECOND_SERIES_A).instances).toHaveLength(0);
      expect(DicomMetadataStore.getSeries(STUDY_A, THIRD_SERIES_A).instances).toHaveLength(0);

      for (let index = 0; index < responsesB.length; index++) {
        responsesB[index].release();
        await completionsB[index];
        states.push(DicomMetadataStore.getStudy(STUDY_A).isLoaded);
        if (index < responsesB.length - 1) {
          expect(bCompleted).toBe(false);
        }
      }
      await allB;

      expect(bCompleted).toBe(true);
      expect(seriesRequest).toHaveBeenCalledTimes(4);
      expect(instanceEvents).toHaveLength(4);
      expect(instanceEvents.filter(event => event.madeInClient).map(event => event.SeriesInstanceUID))
        .toEqual(allSeries);
      expect(allSeries.map(uid => DicomMetadataStore.getSeries(STUDY_A, uid).instances.length))
        .toEqual([1, 1, 1]);
      // 2026-12-24 功能说明：isLoaded 是请求级完成标记；B 是否完成仍由 B 的实际 Promise 决定。
      expect(states).toEqual([false, true, true, true, true]);
    });

    test.each(['A', 'B'])('cancelling filtered consumer %s leaves the other consumer able to complete', async cancelled => {
      const { a, b, tasksA, tasksB, responseA, responsesB, completionA, completionsB } =
        await startFilteredConsumers();
      const cancelA = cancelled === 'A';
      (cancelA ? a : b).abort();
      const cancelledResponses = cancelA ? [responseA] : responsesB;
      const cancelledCompletions = cancelA ? [completionA] : completionsB;
      const activeResponses = cancelA ? responsesB : [responseA];
      const activeCompletions = cancelA ? completionsB : [completionA];
      const activeTasks = cancelA ? tasksB : tasksA;
      const expectedSeries = cancelA ? allSeries : [SERIES_A];
      const beforeRelease = snapshotStudy(STUDY_A);

      cancelledResponses.forEach(response => response.release());
      await expect(Promise.all(cancelledCompletions)).resolves.toEqual(
        cancelledResponses.map(() => [])
      );
      expect(snapshotStudy(STUDY_A)).toEqual(beforeRelease);
      expect(DicomMetadataStore.getStudy(STUDY_A).isLoaded).toBe(false);
      expect(activeTasks[0].start()).toBe(activeCompletions[0]);

      const states = [DicomMetadataStore.getStudy(STUDY_A).isLoaded];
      for (let index = 0; index < activeResponses.length; index++) {
        activeResponses[index].release();
        await activeCompletions[index];
        states.push(DicomMetadataStore.getStudy(STUDY_A).isLoaded);
      }
      await Promise.all(activeTasks.map(task => task.start()));

      expect(states).toEqual(cancelA ? [false, false, false, true] : [false, true]);
      expect(seriesRequest).toHaveBeenCalledTimes(4);
      expect(instanceEvents).toEqual(expectedSeries.map(uid => ({
        StudyInstanceUID: STUDY_A,
        SeriesInstanceUID: uid,
        madeInClient: cancelA,
      })));
      expect(imageMappings.mock.calls.map(([, uids]) => uids.SeriesInstanceUID))
        .toEqual(expectedSeries);
      expect(allSeries.map(uid => DicomMetadataStore.getSeries(STUDY_A, uid).instances.length))
        .toEqual(cancelA ? [1, 1, 1] : [1, 0, 0]);
    });

    test('equivalent array filters in different orders can share their original series requests', async () => {
      const source = createSource(true);
      mockFilteredSeriesCatalog();
      const first = controlledResponse(instanceMetadata(STUDY_A, SERIES_A));
      const second = controlledResponse(instanceMetadata(STUDY_A, SECOND_SERIES_A));
      seriesRequest.mockImplementation(({ seriesInstanceUID }) =>
        seriesInstanceUID === SERIES_A ? first.request() : second.request());
      const tasksA = await requestMetadata(source, STUDY_A, {
        signal: controller().signal,
        filters: { seriesInstanceUID: [SERIES_A, SECOND_SERIES_A] },
        madeInClient: false,
      });
      const tasksB = await requestMetadata(source, STUDY_A, {
        signal: controller().signal,
        filters: { seriesInstanceUID: [SECOND_SERIES_A, SERIES_A] },
        madeInClient: true,
      });

      expect(tasksA.map(task => task.metadata.SeriesInstanceUID)).toEqual([SERIES_A, SECOND_SERIES_A]);
      expect(tasksB.map(task => task.metadata.SeriesInstanceUID).sort()).toEqual([SERIES_A, SECOND_SERIES_A]);
      const completions = [...tasksA, ...tasksB].map(task => track(task.start()));
      await Promise.all([first.started, second.started]);
      first.release();
      second.release();
      await Promise.all(completions);

      expect(seriesListRequest).toHaveBeenCalledTimes(2);
      expect(seriesRequest).toHaveBeenCalledTimes(2);
      expect(instanceEvents).toHaveLength(4);
      expect(DicomMetadataStore.getStudy(STUDY_A).isLoaded).toBe(true);
    });

    test.each([
      { name: 'another scalar UID', filters: { seriesInstanceUID: SECOND_SERIES_A }, expected: [SECOND_SERIES_A] },
      { name: 'unfiltered request', filters: {}, expected: allSeries },
    ])('a scalar series filter must not reuse incompatible metadata for $name', async ({ filters, expected }) => {
      const source = createSource(true);
      mockFilteredSeriesCatalog();
      const tasksA = await requestMetadata(source, STUDY_A, {
        signal: controller().signal,
        filters: { seriesInstanceUID: SERIES_A },
        madeInClient: false,
      });
      const tasksB = await requestMetadata(source, STUDY_A, {
        signal: controller().signal,
        filters,
        madeInClient: true,
      });

      await Promise.all([...tasksA, ...tasksB].map(task => track(task.start())));

      expect({
        tasksA: tasksA.map(task => task.metadata.SeriesInstanceUID),
        tasksB: tasksB.map(task => task.metadata.SeriesInstanceUID),
        eventsB: instanceEvents.filter(event => event.madeInClient).map(event => event.SeriesInstanceUID),
        listQueries: seriesListRequest.mock.calls.map(([options]) => options.queryParams?.SeriesInstanceUID),
      }).toEqual({
        tasksA: [SERIES_A],
        tasksB: expected,
        eventsB: expected,
        listQueries: [SERIES_A, 'seriesInstanceUID' in filters ? filters.seriesInstanceUID : undefined],
      });
    });

    test('the same scalar filter shares an in-flight request with a consumer without a signal', async () => {
      const source = createSource(true);
      mockFilteredSeriesCatalog();
      const response = controlledResponse(instanceMetadata(STUDY_A, SERIES_A));
      seriesRequest.mockImplementationOnce(response.request);
      const filters = { seriesInstanceUID: SERIES_A };
      const a = track(source.retrieve.series.metadata({
        StudyInstanceUID: STUDY_A, filters, madeInClient: false,
      }));
      await response.started;
      const [taskB] = await requestMetadata(source, STUDY_A, {
        filters, signal: controller().signal, madeInClient: true,
      });
      const b = track(taskB.start());
      response.release();
      await Promise.all([a, b]);

      expect(taskB.metadata.SeriesInstanceUID).toBe(SERIES_A);
      expect(seriesListRequest).toHaveBeenCalledTimes(1);
      expect(seriesRequest).toHaveBeenCalledTimes(1);
      expect(instanceEvents.map(event => event.madeInClient).sort()).toEqual([false, true]);
      expect(DicomMetadataStore.getSeries(STUDY_A, SERIES_A).instances).toHaveLength(1);
    });

    test.each([false, true])('an unfiltered historical load does not satisfy a later scalar filter (Lazy=%s)', async lazy => {
      const source = createSource(lazy);
      mockFilteredSeriesCatalog();
      studyRequest.mockResolvedValueOnce(allSeries.flatMap(uid => instanceMetadata(STUDY_A, uid)));

      await track(source.retrieve.series.metadata({ StudyInstanceUID: STUDY_A, madeInClient: false }));
      await track(source.retrieve.series.metadata({
        StudyInstanceUID: STUDY_A,
        filters: { seriesInstanceUID: SECOND_SERIES_A },
        madeInClient: true,
      }));

      expect(instanceEvents.filter(event => !event.madeInClient).map(event => event.SeriesInstanceUID))
        .toEqual(allSeries);
      expect(instanceEvents.filter(event => event.madeInClient).map(event => event.SeriesInstanceUID))
        .toEqual([SECOND_SERIES_A]);
      expect(studyRequest).toHaveBeenCalledTimes(lazy ? 0 : 1);
      expect(seriesRequest).toHaveBeenCalledTimes(lazy ? 4 : 1);
      expect(seriesListRequest.mock.calls.map(([options]) => options.queryParams?.SeriesInstanceUID))
        .toEqual(lazy ? [undefined, SECOND_SERIES_A] : []);
    });

    test('Sync: different scalar series UIDs use independent metadata requests', async () => {
      const source = createSource(false);
      await track(source.retrieve.series.metadata({
        StudyInstanceUID: STUDY_A,
        filters: { seriesInstanceUID: SERIES_A },
        madeInClient: false,
      }));
      await track(source.retrieve.series.metadata({
        StudyInstanceUID: STUDY_A,
        filters: { seriesInstanceUID: SECOND_SERIES_A },
        madeInClient: true,
      }));

      expect(studyRequest).not.toHaveBeenCalled();
      expect(seriesRequest.mock.calls.map(([options]) => options.seriesInstanceUID))
        .toEqual([SERIES_A, SECOND_SERIES_A]);
      expect(instanceEvents.map(event => [event.SeriesInstanceUID, event.madeInClient]))
        .toEqual([[SERIES_A, false], [SECOND_SERIES_A, true]]);
    });

    test.each([false, true])('empty arrays select no series while undefined and empty strings retain the unfiltered behavior (Lazy=%s)', async lazy => {
      const source = createSource(lazy);
      mockFilteredSeriesCatalog();
      studyRequest.mockResolvedValueOnce(allSeries.flatMap(uid => instanceMetadata(STUDY_A, uid)));

      const empty = await track(source.retrieve.series.metadata({
        StudyInstanceUID: STUDY_A, filters: { seriesInstanceUID: [] },
      }));
      expect(empty).toEqual(lazy ? [] : {});
      expect(seriesListRequest).not.toHaveBeenCalled();
      expect(seriesRequest).not.toHaveBeenCalled();
      expect(studyRequest).not.toHaveBeenCalled();
      expect(DicomMetadataStore.getStudy(STUDY_A)).toBeUndefined();

      await track(source.retrieve.series.metadata({ StudyInstanceUID: STUDY_A }));
      await track(source.retrieve.series.metadata({
        StudyInstanceUID: STUDY_A, filters: { seriesInstanceUID: undefined },
      }));
      await track(source.retrieve.series.metadata({
        StudyInstanceUID: STUDY_A, filters: { seriesInstanceUID: '' },
      }));

      expect(studyRequest).toHaveBeenCalledTimes(lazy ? 0 : 1);
      expect(seriesListRequest.mock.calls.map(([options]) => options.queryParams?.SeriesInstanceUID))
        .toEqual(lazy ? [undefined] : []);
      expect(seriesRequest).toHaveBeenCalledTimes(lazy ? allSeries.length : 0);
      expect(instanceEvents).toHaveLength(allSeries.length * 3);
      expect(allSeries.map(uid => DicomMetadataStore.getSeries(STUDY_A, uid).instances.length))
        .toEqual([1, 1, 1]);
    });
  });
});

// 2026-12-24 功能说明：仅清理测试进程内的真实 Store 和请求缓存，隔离各测试用例。
function clearStudyFixture() {
  DicomMetadataStore.clear();
  clearStudyMetadataPromises();
}
