import { sendSaveRequestWithToken } from "admin/rest_api";
import DiffableMap from "libs/diffable_map";
import { alert } from "libs/window";
import { applyMiddleware, createStore } from "redux";
import createSagaMiddleware from "redux-saga";
import { call, put } from "redux-saga/effects";
import { TIMESTAMP } from "test/global_mocks";
import type { APIAnnotationBookmark } from "types/api_types";
import { UnitLong } from "viewer/constants";
import {
  pushSaveQueueTransaction,
  setLastSaveTimestampAction,
  setVersionNumberAction,
  shiftSaveQueueAction,
} from "viewer/model/actions/save_actions";
import compactSaveQueue from "viewer/model/helpers/compaction/compact_save_queue";
// biome-ignore lint/performance/noNamespaceImport: necessary for mocking
import * as saveMutexModule from "viewer/model/sagas/saving/save_mutex_saga";
import { MutexFetchingStrategy } from "viewer/model/sagas/saving/save_mutex_saga";
import {
  addVersionNumbers,
  sendSaveRequestToServer,
  setSaveErrorDisplay,
  synchronizeAnnotationWithBackend,
} from "viewer/model/sagas/saving/save_queue_draining_saga";
import {
  addBookmark,
  createEdge,
  invalidateUpdateActionsFromVersion,
  updateActiveNode,
  updateActiveSegmentId,
  updateBookmarkThumbnail,
  updateBucketPartial,
  updateCameraAnnotation,
  updateSegmentPartialVolumeAction,
} from "viewer/model/sagas/volume/update_actions";
import type { SaveQueueEntry } from "viewer/store";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { expectValueDeepEqual } from "../helpers/saga_test_helpers";
import { createSaveQueueFromUpdateActions } from "../helpers/saveHelpers";
import "test/helpers/apiHelpers"; // ensures Store is available
import { VOLUME_TRACING_ID } from "test/fixtures/volumetracing_server_objects";

vi.mock("viewer/model/sagas/root_saga", () => {
  return {
    default: function* () {
      yield;
    },
  };
});

vi.mock("admin/rest_api", () => ({
  sendSaveRequestWithToken: vi.fn(),
}));

const annotationId = "annotation-abcdefgh";
const tracingId = "tracing-1234567890";
const initialState = {
  dataset: {
    dataSource: {
      scale: { factor: [5, 5, 5], unit: UnitLong.nm },
    },
  },
  task: {
    id: 1n,
  },
  annotation: {
    type: "skeleton",
    trees: {
      "1": {
        treeId: 1,
        name: "TestTree",
        nodes: new DiffableMap(),
        timestamp: 12345678,
        branchPoints: [],
        edges: [],
        comments: [],
        color: [23, 23, 23],
      },
    },
    annotationType: "Explorational",
    name: "",
    tracingId,
    activeNodeId: null,
    restrictions: {
      branchPointsAllowed: true,
      allowUpdate: true,
      allowFinish: true,
      allowAccess: true,
      allowDownload: true,
    },
    isUpdatingCurrentlyAllowed: true,
  },
};
const LAST_VERSION = 2;
const TRACINGSTORE_URL = "test.webknossos.xyz";

function createMinimalStore(queue: SaveQueueEntry[]) {
  const initial = {
    annotation: {
      version: 1,
      annotationId,
      tracingStore: { url: TRACINGSTORE_URL },
    },
    save: { queue },
  };
  function reducer(state: typeof initial = initial, action: any) {
    if (action.type === "SHIFT_SAVE_QUEUE")
      return { ...state, save: { queue: state.save.queue.slice(action.count) } };
    if (action.type === "SET_VERSION_NUMBER")
      return { ...state, annotation: { ...state.annotation, version: action.version } };
    return state;
  }
  const sagaMiddleware = createSagaMiddleware();
  const store = createStore(reducer, applyMiddleware(sagaMiddleware));
  return { store, sagaMiddleware };
}

// Answers the select of the tracing store url and the one of the saved transactions' versions
// (see resolveMarkedTransactions), and returns the effect after those.
function nextAfterTracingStoreUrl(saga: ReturnType<typeof sendSaveRequestToServer>) {
  saga.next(TRACINGSTORE_URL);
  return saga.next({});
}

describe("Save Saga", () => {
  it("should compact multiple updateTracing update actions", () => {
    const saveQueue = createSaveQueueFromUpdateActions(
      [
        [updateActiveNode(initialState.annotation)],
        [updateActiveSegmentId(3n, initialState.annotation.tracingId)],
        [updateCameraAnnotation([1, 2, 3], null, [1, 2, 3], 1)],

        [updateActiveNode(initialState.annotation)],
        [updateActiveSegmentId(4n, initialState.annotation.tracingId)],
        [updateCameraAnnotation([2, 2, 3], null, [1, 2, 3], 1)],
      ],
      TIMESTAMP,
    );
    expect(compactSaveQueue(saveQueue)).toEqual([saveQueue[3], saveQueue[4], saveQueue[5]]);
  });

  it("should compact multiple updateSegmentPartial update actions", () => {
    const saveQueue = createSaveQueueFromUpdateActions(
      [
        [
          updateSegmentPartialVolumeAction(
            {
              id: 3n,
              color: [1, 2, 3],
            },
            VOLUME_TRACING_ID,
          ),
        ],
        [
          updateSegmentPartialVolumeAction(
            {
              id: 3n,
              name: "3 some name",
            },
            VOLUME_TRACING_ID,
          ),
        ],
        [
          updateSegmentPartialVolumeAction(
            {
              id: 4n,
              color: [1, 2, 4],
            },
            VOLUME_TRACING_ID,
          ),
        ],
        [
          updateSegmentPartialVolumeAction(
            {
              id: 4n,
              name: "4 some name",
              anchorPosition: [1, 2, 3],
            },
            VOLUME_TRACING_ID,
          ),
        ],
        [
          updateSegmentPartialVolumeAction(
            {
              id: 3n,
              name: "3 some name (changed)",
            },
            VOLUME_TRACING_ID,
          ),
        ],
      ],
      TIMESTAMP,
    );
    const compactedQueue = compactSaveQueue(saveQueue);
    expect(compactedQueue.length).toEqual(3);
    expect(compactedQueue[0].actions).toEqual([
      updateSegmentPartialVolumeAction(
        {
          id: 3n,
          color: [1, 2, 3],
          name: "3 some name",
        },
        VOLUME_TRACING_ID,
      ),
    ]);
    expect(compactedQueue[1].actions).toEqual([
      updateSegmentPartialVolumeAction(
        {
          id: 4n,
          name: "4 some name",
          color: [1, 2, 4],
          anchorPosition: [1, 2, 3],
        },
        VOLUME_TRACING_ID,
      ),
    ]);
    expect(compactedQueue[2].actions).toEqual([
      updateSegmentPartialVolumeAction(
        {
          id: 3n,
          name: "3 some name (changed)",
        },
        VOLUME_TRACING_ID,
      ),
    ]);
  });

  it("should neither remove nor merge entries of split transactions", () => {
    const [before, ...splitTransaction] = createSaveQueueFromUpdateActions(
      [
        [updateSegmentPartialVolumeAction({ id: 3n, color: [1, 2, 3] }, VOLUME_TRACING_ID)],
        [updateCameraAnnotation([1, 2, 3], null, [1, 2, 3], 1)],
        [updateSegmentPartialVolumeAction({ id: 3n, name: "3 some name" }, VOLUME_TRACING_ID)],
        // Rebasing may empty an entry of a split transaction (see removeEmptySaveQueueEntries).
        [],
      ],
      TIMESTAMP,
    );
    // The tracingstore commits a split transaction only once all of its entries arrived.
    const saveQueue = [
      before,
      ...splitTransaction.map((entry, transactionGroupIndex) => ({
        ...entry,
        transactionId: "splitTransaction",
        transactionGroupCount: splitTransaction.length,
        transactionGroupIndex,
      })),
    ];
    expect(compactSaveQueue([...saveQueue, before])).toEqual([...saveQueue, before]);
  });

  it("should send request to server", () => {
    const saveQueue = createSaveQueueFromUpdateActions(
      [[createEdge(1, 0, 1, tracingId)], [createEdge(1, 1, 2, tracingId)]],
      TIMESTAMP,
    );
    const saga = sendSaveRequestToServer(true);

    saga.next();
    saga.next(saveQueue);
    saga.next(LAST_VERSION);
    saga.next(annotationId);

    const [saveQueueWithVersions, versionIncrement] = addVersionNumbers(saveQueue, LAST_VERSION);

    expect(versionIncrement).toBe(2);
    expectValueDeepEqual(
      expect,
      nextAfterTracingStoreUrl(saga),
      call(
        sendSaveRequestWithToken,
        `${TRACINGSTORE_URL}/tracings/annotation/${annotationId}/update?token=`,
        {
          method: "POST",
          data: saveQueueWithVersions,
          compress: false,
          showErrorToast: false,
        },
      ),
    );
  });

  it("should send undo/redo markers in a request of their own", () => {
    const saveQueue = createSaveQueueFromUpdateActions(
      [
        [createEdge(1, 0, 1, tracingId)],
        [invalidateUpdateActionsFromVersion(3, tracingId)],
        [createEdge(1, 1, 2, tracingId)],
      ],
      TIMESTAMP,
    );
    const saga = sendSaveRequestToServer(true);
    saga.next();
    saga.next(saveQueue);
    saga.next(LAST_VERSION);
    saga.next(annotationId);
    const request = nextAfterTracingStoreUrl(saga).value as ReturnType<typeof call>;
    const { data } = request.payload.args[1] as { data: SaveQueueEntry[] };
    expect(data.map((entry) => entry.actions[0].name)).toEqual(["createEdge"]);
  });

  it("should refuse save queue entries that mix undo/redo markers with other update actions", () => {
    const saveQueue = createSaveQueueFromUpdateActions(
      [[createEdge(1, 0, 1, tracingId), invalidateUpdateActionsFromVersion(3, tracingId)]],
      TIMESTAMP,
    );
    const saga = sendSaveRequestToServer(true);
    saga.next();
    expect(() => saga.next(saveQueue)).toThrow(/must not mix undo\/redo markers/);
  });

  it("should drop undo/redo markers that refer to an edit of unknown version, like rejected ones", () => {
    const saveQueue = createSaveQueueFromUpdateActions(
      [[invalidateUpdateActionsFromVersion(null, tracingId, "unknownTransactionId")]],
      TIMESTAMP,
    );
    const saga = sendSaveRequestToServer(true);
    saga.next();
    saga.next(saveQueue);
    saga.next(LAST_VERSION);
    saga.next(annotationId);
    // No version is known for the marked transaction.
    const drop = nextAfterTracingStoreUrl(saga).value as ReturnType<typeof call>;
    expect(drop.type).toBe("CALL");
    expect(drop.payload.fn.name).toBe("dropRejectedMarkers");
    expect(drop.payload.args[0]).toBe(saveQueue);
    // Nothing is sent: the next step finishes the saga.
    expect(saga.next()).toEqual({
      done: true,
      value: { numberOfSentItems: 1, hadConflict: false },
    });
  });

  it("should retry update actions", () => {
    const saveQueue = createSaveQueueFromUpdateActions(
      [[createEdge(1, 0, 1, tracingId)], [createEdge(1, 1, 2, tracingId)]],
      TIMESTAMP,
    );
    const [saveQueueWithVersions, versionIncrement] = addVersionNumbers(saveQueue, LAST_VERSION);
    expect(versionIncrement).toBe(2);
    const requestWithTokenCall = call(
      sendSaveRequestWithToken,
      `${TRACINGSTORE_URL}/tracings/annotation/${annotationId}/update?token=`,
      {
        method: "POST",
        data: saveQueueWithVersions,
        compress: false,
        showErrorToast: false,
      },
    );
    const saga = sendSaveRequestToServer(true);

    saga.next();
    saga.next(saveQueue);
    saga.next(LAST_VERSION);
    saga.next(annotationId);
    expectValueDeepEqual(expect, nextAfterTracingStoreUrl(saga), requestWithTokenCall);
    saga.throw("Timeout");
    expectValueDeepEqual(expect, saga.next("Explorational"), call(setSaveErrorDisplay, true));
    // wait for airbrake
    saga.next();
    // wait for retry
    saga.next();
    // should retry
    expectValueDeepEqual(expect, saga.next(), requestWithTokenCall);
  });

  it("should escalate on permanent client error update actions", () => {
    const saveQueue = createSaveQueueFromUpdateActions(
      [[createEdge(1, 0, 1, tracingId)], [createEdge(1, 1, 2, tracingId)]],
      TIMESTAMP,
    );
    const saga = sendSaveRequestToServer(true);

    saga.next();
    saga.next(saveQueue);
    saga.next(LAST_VERSION);
    saga.next(annotationId);

    const [saveQueueWithVersions, versionIncrement] = addVersionNumbers(saveQueue, LAST_VERSION);

    expect(versionIncrement).toBe(2);
    expectValueDeepEqual(
      expect,
      nextAfterTracingStoreUrl(saga),
      call(
        sendSaveRequestWithToken,
        `${TRACINGSTORE_URL}/tracings/annotation/${annotationId}/update?token=`,
        {
          method: "POST",
          data: saveQueueWithVersions,
          compress: false,
          showErrorToast: false,
        },
      ),
    );
    saga.throw({
      status: 409,
    });
    saga.next("Explorational");
    saga.next(); // error reporting

    saga.next(); // airbrake

    const alertEffect = saga.next().value;
    expect(alertEffect.payload.fn).toBe(alert);

    expect(() => saga.next()).toThrow();
  });

  it("should not send a request again if updating the volume journals fails after it was saved", () => {
    const saveQueue = createSaveQueueFromUpdateActions(
      [
        [
          updateBucketPartial(
            { position: [0, 0, 0], additionalCoordinates: null, mag: [1, 1, 1], cubeSize: 32 },
            "",
            tracingId,
          ),
        ],
      ],
      TIMESTAMP,
    );
    const saga = sendSaveRequestToServer(true);

    saga.next();
    saga.next(saveQueue);
    saga.next(LAST_VERSION);
    saga.next(annotationId);
    nextAfterTracingStoreUrl(saga);
    // The request succeeded. The journals are updated after the volume tracing ids are
    // selected, which fails, as the layer doesn't exist here.
    saga.next();
    expect(() => saga.next([tracingId])).toThrow();
  });

  it("should remove the correct update actions", () => {
    const saveQueue = createSaveQueueFromUpdateActions(
      [[updateActiveNode(initialState.annotation)], [updateActiveNode(initialState.annotation)]],
      TIMESTAMP,
    );
    const saga = sendSaveRequestToServer(true);

    saga.next();
    saga.next(saveQueue);
    saga.next(LAST_VERSION);
    saga.next(annotationId);
    nextAfterTracingStoreUrl(saga);

    expectValueDeepEqual(expect, saga.next(), put(setVersionNumberAction(3)));
    expectValueDeepEqual(expect, saga.next(), put(setLastSaveTimestampAction()));
    expectValueDeepEqual(expect, saga.next(), put(shiftSaveQueueAction(2)));
  });

  it("should set the correct version numbers", () => {
    const saveQueue = createSaveQueueFromUpdateActions(
      [
        [createEdge(1, 0, 1, tracingId)],
        [createEdge(1, 1, 2, tracingId)],
        [createEdge(2, 3, 4, tracingId)],
      ],
      TIMESTAMP,
    );
    const saga = sendSaveRequestToServer(true);

    saga.next();
    saga.next(saveQueue);
    saga.next(LAST_VERSION);
    saga.next(annotationId);
    nextAfterTracingStoreUrl(saga);

    expectValueDeepEqual(expect, saga.next(), put(setVersionNumberAction(LAST_VERSION + 3)));
    expectValueDeepEqual(expect, saga.next(), put(setLastSaveTimestampAction()));
    expectValueDeepEqual(expect, saga.next(), put(shiftSaveQueueAction(3)));
  });

  it("should set the correct version numbers if the save queue was compacted", () => {
    const saveQueue = createSaveQueueFromUpdateActions(
      [
        [updateActiveNode(initialState.annotation)],
        [updateActiveNode(initialState.annotation)],
        [updateActiveNode(initialState.annotation)],
      ],
      TIMESTAMP,
    );
    const saga = sendSaveRequestToServer(true);

    saga.next();
    saga.next(saveQueue);
    saga.next(LAST_VERSION);
    saga.next(annotationId);
    nextAfterTracingStoreUrl(saga);

    // two of the updateTracing update actions are removed by compactSaveQueue
    expectValueDeepEqual(expect, saga.next(), put(setVersionNumberAction(LAST_VERSION + 1)));
    expectValueDeepEqual(expect, saga.next(), put(setLastSaveTimestampAction()));
    expectValueDeepEqual(expect, saga.next(), put(shiftSaveQueueAction(3)));
  });

  it("addVersionNumbers should set the correct version numbers", () => {
    const saveQueue = createSaveQueueFromUpdateActions(
      [
        [createEdge(1, 0, 1, tracingId)],
        [createEdge(1, 1, 2, tracingId)],
        [createEdge(2, 3, 4, tracingId)],
      ],

      TIMESTAMP,
    );
    const [saveQueueWithVersions, versionIncrement] = addVersionNumbers(saveQueue, LAST_VERSION);
    expect(versionIncrement).toBe(3);
    expect(saveQueueWithVersions[0].version).toBe(LAST_VERSION + 1);
    expect(saveQueueWithVersions[1].version).toBe(LAST_VERSION + 2);
    expect(saveQueueWithVersions[2].version).toBe(LAST_VERSION + 3);
  });

  it("addVersionNumbers should set the createdAtVersion of added bookmarks", () => {
    const bookmark: APIAnnotationBookmark = {
      id: 1,
      created: TIMESTAMP,
      name: null,
      description: null,
      state: {
        position: [0, 0, 0],
        mode: "orthogonal",
        zoomStep: 1,
        rotation: [0, 0, 0],
        clippingDistance: 50,
        clipSkeletonToCurrentSection: false,
        layers: [],
      },
      createdAtVersion: null,
      thumbnailSavedAtVersion: null,
      thumbnailViewport: null,
      metadata: [],
      smallThumbnailDataBase64: null,
      largeThumbnailDataBase64: null,
      thumbnailId: null,
    };
    const saveQueue = createSaveQueueFromUpdateActions(
      [[createEdge(1, 0, 1, tracingId)], [createEdge(1, 1, 2, tracingId), addBookmark(bookmark)]],
      TIMESTAMP,
    );
    const [saveQueueWithVersions] = addVersionNumbers(saveQueue, LAST_VERSION);
    const addBookmarkAction = saveQueueWithVersions[1].actions[1];
    expect(addBookmarkAction.name).toBe("addBookmark");
    expect(addBookmarkAction.value).toMatchObject({ createdAtVersion: LAST_VERSION + 2 });
  });

  it("addVersionNumbers should set the thumbnailSavedAtVersion of sent thumbnails only", () => {
    const bookmark: APIAnnotationBookmark = {
      id: 1,
      created: TIMESTAMP,
      name: null,
      description: null,
      state: {
        position: [0, 0, 0],
        mode: "orthogonal",
        zoomStep: 1,
        rotation: [0, 0, 0],
        clippingDistance: 50,
        clipSkeletonToCurrentSection: false,
        layers: [],
      },
      createdAtVersion: null,
      thumbnailSavedAtVersion: null,
      thumbnailViewport: null,
      metadata: [],
      smallThumbnailDataBase64: "c21hbGw=",
      largeThumbnailDataBase64: "bGFyZ2U=",
      thumbnailId: "captured-thumbnail",
    };
    const saveQueue = createSaveQueueFromUpdateActions(
      [
        [addBookmark(bookmark)],
        // References a saved thumbnail, e.g. after undo.
        [updateBookmarkThumbnail({ ...bookmark, thumbnailSavedAtVersion: 3 })],
        // Has no thumbnail.
        [
          addBookmark({
            ...bookmark,
            id: 2,
            smallThumbnailDataBase64: null,
            largeThumbnailDataBase64: null,
          }),
        ],
      ],
      TIMESTAMP,
    );
    const [saveQueueWithVersions] = addVersionNumbers(saveQueue, LAST_VERSION);
    expect(saveQueueWithVersions.map((batch) => batch.actions[0].value)).toMatchObject([
      { thumbnailSavedAtVersion: LAST_VERSION + 1, createdAtVersion: LAST_VERSION + 1 },
      { thumbnailSavedAtVersion: 3 },
      { thumbnailSavedAtVersion: null, createdAtVersion: LAST_VERSION + 3 },
    ]);
  });
});

describe("synchronizeAnnotationWithBackend (integration)", () => {
  beforeEach(() => {
    vi.mocked(sendSaveRequestWithToken).mockResolvedValue({} as any);
    vi.spyOn(saveMutexModule, "getCurrentMutexFetchingStrategy").mockImplementation(function* () {
      yield null; // dummy yield to avoid linting complaint
      return MutexFetchingStrategy.Continuously;
    } as any);
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.resetAllMocks();
  });

  it("sends the full queue when enforceEmptySaveQueue=true", async () => {
    const saveQueue = createSaveQueueFromUpdateActions(
      [[createEdge(1, 0, 1, tracingId)], [createEdge(1, 1, 2, tracingId)]],
      TIMESTAMP,
    );
    const { sagaMiddleware } = createMinimalStore(saveQueue);
    const task = sagaMiddleware.run(synchronizeAnnotationWithBackend, true);
    const result = await task.toPromise();

    expect(sendSaveRequestWithToken).toHaveBeenCalledTimes(1);
    expect(result).toEqual({ hadConflict: false });
  });

  it("returns { hadConflict: true } on 409 with AdHoc strategy", async () => {
    vi.spyOn(saveMutexModule, "getCurrentMutexFetchingStrategy").mockImplementation(function* () {
      yield null; // dummy yield to avoid linting complaint
      return MutexFetchingStrategy.AdHoc;
    } as any);
    vi.mocked(sendSaveRequestWithToken).mockRejectedValue({ status: 409 });

    const saveQueue = createSaveQueueFromUpdateActions(
      [[createEdge(1, 0, 1, tracingId)], [createEdge(1, 1, 2, tracingId)]],
      TIMESTAMP,
    );
    const { sagaMiddleware } = createMinimalStore(saveQueue);
    const task = sagaMiddleware.run(synchronizeAnnotationWithBackend, true);
    const result = await task.toPromise();

    expect(result).toEqual({ hadConflict: true });
  });

  it("sends only the initial queue size when enforceEmptySaveQueue=false", async () => {
    const saveQueue = createSaveQueueFromUpdateActions(
      [[createEdge(1, 0, 1, tracingId)], [createEdge(1, 1, 2, tracingId)]],
      TIMESTAMP,
    );
    const { store, sagaMiddleware } = createMinimalStore(saveQueue);

    vi.mocked(sendSaveRequestWithToken).mockImplementation((() => {
      // Add an extra item to the queue mid-save; it must not be sent in this iteration
      store.dispatch(pushSaveQueueTransaction([createEdge(1, 2, 3, tracingId)]));
      return Promise.resolve({} as any);
    }) as any);

    const task = sagaMiddleware.run(synchronizeAnnotationWithBackend, false);
    await task.toPromise();

    expect(sendSaveRequestWithToken).toHaveBeenCalledTimes(1);
  });

  it("dispatches snapshotAnnotationStateForNextRebaseAction after draining the queue", async () => {
    const saveQueue = createSaveQueueFromUpdateActions(
      [[createEdge(1, 0, 1, tracingId)], [createEdge(1, 1, 2, tracingId)]],
      TIMESTAMP,
    );

    const dispatchedTypes: string[] = [];
    const initial = {
      annotation: { version: 1, annotationId, tracingStore: { url: TRACINGSTORE_URL } },
      save: { queue: saveQueue },
    };
    function reducer(state: typeof initial = initial, action: any) {
      if (action.type === "SHIFT_SAVE_QUEUE")
        return { ...state, save: { queue: state.save.queue.slice(action.count) } };
      if (action.type === "SET_VERSION_NUMBER")
        return { ...state, annotation: { ...state.annotation, version: action.version } };
      return state;
    }
    const collectingMiddleware = () => (next: any) => (action: any) => {
      dispatchedTypes.push(action.type);
      return next(action);
    };
    const sagaMiddleware = createSagaMiddleware();
    createStore(reducer, applyMiddleware(collectingMiddleware, sagaMiddleware));

    const task = sagaMiddleware.run(synchronizeAnnotationWithBackend, true);
    await task.toPromise();

    expect(dispatchedTypes).toContain("SNAPSHOT_ANNOTATION_STATE_FOR_NEXT_REBASE");
  });
});
