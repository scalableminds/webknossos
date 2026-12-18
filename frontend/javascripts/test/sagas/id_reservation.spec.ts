import { sleep } from "libs/utils";
import { call } from "redux-saga/effects";
import {
  setupWebknossosForTesting,
  setupWebknossosForTestingWithRestrictions,
  type WebknossosTestContext,
} from "test/helpers/apiHelpers";
import type { APIAnnotationBookmark } from "types/api_types";
import Constants from "viewer/constants";
import { getIdBlocks } from "viewer/model/accessors/tracing_accessor";
import {
  addBookmarkAction,
  setCollaborationModeAction,
  setUserBoundingBoxesAction,
} from "viewer/model/actions/annotation_actions";
import {
  ANNOTATION_SCOPED_TRACING_ID,
  dispatchGetNewIdAsync,
  dispatchGetNewIdsAsync,
  setIdBlocksForDomainOfTracingAction,
} from "viewer/model/actions/id_reservation_actions";
import { exitingAnnotationAction } from "viewer/model/actions/save_actions";
import { setSegmentGroupsAction } from "viewer/model/actions/volumetracing_actions";
import {
  appendBlock,
  getUnusedIdRanges,
  takeIdsFromBlocks,
} from "viewer/model/sagas/id_reservation_saga";
import { hasRootSagaCrashed } from "viewer/model/sagas/root_saga";
import { Store } from "viewer/singletons";
import { type IdBlock, startSaga } from "viewer/store";
import { afterEach, beforeEach, describe, expect, it, type TestContext, vi } from "vitest";

function createBookmark(id: number): APIAnnotationBookmark {
  return {
    id,
    created: 0,
    name: null,
    description: null,
    createdAtVersion: null,
    thumbnailSavedAtVersion: null,
    thumbnailViewport: null,
    metadata: [],
    state: {
      position: [0, 0, 0],
      mode: "orthogonal",
      zoomStep: 1,
      rotation: [0, 0, 0],
      clippingDistance: 50,
      clipSkeletonToCurrentSection: false,
      layers: [],
    },
    smallThumbnailDataBase64: null,
    largeThumbnailDataBase64: null,
    thumbnailId: null,
  };
}

function getReserveIdBlockCalls(mocks: WebknossosTestContext["mocks"]) {
  return vi
    .mocked(mocks.Request.sendJSONReceiveJSON)
    .mock.calls.filter(([url]) => url.includes("/reserveIdBlock"));
}

function getRequestedCount(call: unknown[]): number {
  const options = call[1] as { data: { count: number } };
  return options.data.count;
}

describe("ID block helpers", () => {
  it("takeIdsFromBlocks should take ids in order, skip existing ids and drop exhausted blocks except the last", () => {
    const blocks: IdBlock[] = [
      { domain: "SegmentGroup", tracingId: "t", nextId: 3, lastId: 5 },
      { domain: "SegmentGroup", tracingId: "t", nextId: 10, lastId: 12 },
    ];
    expect(takeIdsFromBlocks(blocks, 3, new Set([4]))).toEqual({
      ids: [3, 5, 10],
      remainingBlocks: [{ domain: "SegmentGroup", tracingId: "t", nextId: 11, lastId: 12 }],
    });
    expect(takeIdsFromBlocks(blocks, 10, new Set())).toEqual({
      ids: [3, 4, 5, 10, 11, 12],
      // The exhausted last block remembers the highest handed out id.
      remainingBlocks: [{ domain: "SegmentGroup", tracingId: "t", nextId: 13, lastId: 12 }],
    });
  });

  it("appendBlock should merge a block that directly follows the last one", () => {
    const blocks: IdBlock[] = [{ domain: "SegmentGroup", tracingId: "t", nextId: 3, lastId: 5 }];
    expect(
      appendBlock(blocks, { domain: "SegmentGroup", tracingId: "t", nextId: 6, lastId: 9 }),
    ).toEqual([{ domain: "SegmentGroup", tracingId: "t", nextId: 3, lastId: 9 }]);
    expect(
      appendBlock(blocks, { domain: "SegmentGroup", tracingId: "t", nextId: 7, lastId: 9 }),
    ).toEqual([
      { domain: "SegmentGroup", tracingId: "t", nextId: 3, lastId: 5 },
      { domain: "SegmentGroup", tracingId: "t", nextId: 7, lastId: 9 },
    ]);
    expect(
      appendBlock(blocks, { domain: "SegmentGroup", tracingId: "other", nextId: 6, lastId: 9 }),
    ).toHaveLength(2);
  });

  it("appendBlock should keep the reservation id of the newer block when merging", () => {
    const blocks: IdBlock[] = [
      { domain: "SegmentGroup", tracingId: "t", nextId: 3, lastId: 5, reservationId: "old" },
    ];
    expect(
      appendBlock(blocks, {
        domain: "SegmentGroup",
        tracingId: "t",
        nextId: 6,
        lastId: 9,
        reservationId: "new",
      }),
    ).toEqual([
      { domain: "SegmentGroup", tracingId: "t", nextId: 3, lastId: 9, reservationId: "new" },
    ]);
  });
});

describe("ID reservation saga (concurrent collaboration mode)", () => {
  beforeEach<WebknossosTestContext>(async (context) => {
    await setupWebknossosForTestingWithRestrictions(context, "Concurrent", true, false, "hybrid");
    vi.mocked(context.mocks.Request.sendJSONReceiveJSON).mockClear();
  });

  afterEach<WebknossosTestContext>(async (context) => {
    context.tearDownPullQueues();
    expect(hasRootSagaCrashed()).toBe(false);
  });

  // Emulates the backend counter: every block starts after the previous one.
  function mockReserveIdBlockEndpoint(
    mocks: WebknossosTestContext["mocks"],
    firstId: number,
    delay: number = 0,
  ) {
    let nextId = firstId;
    vi.mocked(mocks.Request.sendJSONReceiveJSON).mockImplementation(
      async (url: string, options?: { data?: unknown }) => {
        if (url.includes("/reserveIdBlock")) {
          if (delay > 0) {
            await sleep(delay);
          }
          const { count } = (options?.data ?? {}) as { count: number };
          const block = {
            firstId: nextId,
            lastId: nextId + count - 1,
            reservationId: `reservation-${nextId}`,
          };
          nextId += count;
          return block;
        }
        return {};
      },
    );
  }

  it("should reserve a block and return its first id when no block exists", async (context: WebknossosTestContext) => {
    const { mocks } = context;
    const { tracingId } = Store.getState().annotation.volumes[0];

    mockReserveIdBlockEndpoint(mocks, 100);

    const task = startSaga(function* task() {
      const id = yield call(() => dispatchGetNewIdAsync(Store.dispatch, tracingId, "SegmentGroup"));

      expect(id).toBe(100);
      const calls = getReserveIdBlockCalls(mocks);
      expect(calls).toHaveLength(1);
      expect(getRequestedCount(calls[0])).toBe(5);
      expect(getIdBlocks(Store.getState(), tracingId, "SegmentGroup")).toEqual([
        {
          domain: "SegmentGroup",
          tracingId,
          nextId: 101,
          lastId: 104,
          reservationId: "reservation-100",
        },
      ]);
    });

    await task.toPromise();
  });

  it("should use an existing block without calling the API when the buffer is sufficient", async (context: WebknossosTestContext) => {
    const { mocks } = context;
    const { tracingId } = Store.getState().annotation.volumes[0];

    // 4 available ids. After getting a new id, 3 remain which is still greater than
    // IDEAL_ID_BUFFER_SIZE / 2 (2.5), so no replenishment is triggered.
    Store.dispatch(
      setIdBlocksForDomainOfTracingAction(tracingId, "SegmentGroup", [
        { domain: "SegmentGroup", tracingId, nextId: 100, lastId: 103 },
      ]),
    );

    const task = startSaga(function* task() {
      const id = yield call(() => dispatchGetNewIdAsync(Store.dispatch, tracingId, "SegmentGroup"));

      expect(id).toBe(100);
      expect(getReserveIdBlockCalls(mocks)).toHaveLength(0);
    });

    await task.toPromise();
  });

  it.for([[0], [20]])(
    "should replenish the buffer after an ID is returned when the remaining count falls below the threshold (delay=%i)",
    async ([
      // We use an artificial delay to also test whether dispatchGetNewIdAsync correctly
      // awaits ongoing replenishment requests
      delay,
    ], context: TestContext) => {
      const { mocks } = context as WebknossosTestContext;
      const { tracingId } = Store.getState().annotation.volumes[0];

      // 2 available ids: after the first use, 1 < IDEAL_ID_BUFFER_SIZE / 2 (2.5), so
      // replenishment fires. But replenishment is async — it runs concurrently with the next request.
      Store.dispatch(
        setIdBlocksForDomainOfTracingAction(tracingId, "SegmentGroup", [
          { domain: "SegmentGroup", tracingId, nextId: 200, lastId: 201 },
        ]),
      );

      mockReserveIdBlockEndpoint(mocks, 300, delay);

      const task = startSaga(function* task() {
        const id1 = yield call(() =>
          dispatchGetNewIdAsync(Store.dispatch, tracingId, "SegmentGroup"),
        );
        expect(id1).toBe(200);

        const id2 = yield call(() =>
          dispatchGetNewIdAsync(Store.dispatch, tracingId, "SegmentGroup"),
        );
        expect(id2).toBe(201);

        // Buffer is now empty; this request must wait for the replenishment saga to complete.
        const id3 = yield call(() =>
          dispatchGetNewIdAsync(Store.dispatch, tracingId, "SegmentGroup"),
        );
        expect(id3).toBe(300);

        const calls = getReserveIdBlockCalls(mocks);
        expect(calls).toHaveLength(1);
        // 1 id was left when the replenishment was triggered.
        expect(getRequestedCount(calls[0])).toBe(4);
        expect(getIdBlocks(Store.getState(), tracingId, "SegmentGroup")).toEqual([
          {
            domain: "SegmentGroup",
            tracingId,
            nextId: 301,
            lastId: 303,
            reservationId: "reservation-300",
          },
        ]);
      });

      await task.toPromise();
    },
  );

  it("should reserve a large enough block plus a small buffer for a batch request", async (context: WebknossosTestContext) => {
    const { mocks } = context;
    const { tracingId } = Store.getState().annotation.skeleton!;

    mockReserveIdBlockEndpoint(mocks, 100);

    const task = startSaga(function* task() {
      const ids = yield call(() =>
        dispatchGetNewIdsAsync(Store.dispatch, tracingId, "BoundingBox", 7),
      );

      expect(ids).toEqual([100, 101, 102, 103, 104, 105, 106]);
      const calls = getReserveIdBlockCalls(mocks);
      // 7 ids plus half of IDEAL_ID_BUFFER_SIZE (5 in tests), rounded up.
      expect(getRequestedCount(calls[0])).toBe(10);
    });

    await task.toPromise();
  });

  it("should merge a replenished block into the previous one if it directly follows", async (context: WebknossosTestContext) => {
    const { mocks } = context;
    const { tracingId } = Store.getState().annotation.volumes[0];

    Store.dispatch(
      setIdBlocksForDomainOfTracingAction(tracingId, "SegmentGroup", [
        { domain: "SegmentGroup", tracingId, nextId: 99, lastId: 99 },
      ]),
    );
    mockReserveIdBlockEndpoint(mocks, 100);

    const task = startSaga(function* task() {
      const ids = yield call(() =>
        dispatchGetNewIdsAsync(Store.dispatch, tracingId, "SegmentGroup", 2),
      );
      expect(ids).toEqual([99, 100]);
      const blocks = getIdBlocks(Store.getState(), tracingId, "SegmentGroup");
      expect(blocks).toHaveLength(1);
      expect(blocks[0].nextId).toBe(101);
    });

    await task.toPromise();
  });

  it("should retry the reserveIdBlock endpoint on transient failures and eventually resolve", async (context: WebknossosTestContext) => {
    const { mocks } = context;
    const { tracingId } = Store.getState().annotation.volumes[0];

    let callCount = 0;
    vi.mocked(mocks.Request.sendJSONReceiveJSON).mockImplementation(async (url: string) => {
      if (url.includes("/reserveIdBlock")) {
        callCount++;
        if (callCount < 3) {
          throw new Error("Simulated network failure");
        }
        return { firstId: 100, lastId: 104, reservationId: "reservation-100" };
      }
      return {};
    });

    const task = startSaga(function* task() {
      const id = yield call(() => dispatchGetNewIdAsync(Store.dispatch, tracingId, "SegmentGroup"));

      expect(id).toBe(100);
      expect(callCount).toBe(3);
    });

    await task.toPromise();
  });

  it("should reject the promise and keep the saga alive when all retries are exhausted", async (context: WebknossosTestContext) => {
    const { mocks } = context;
    const { tracingId } = Store.getState().annotation.volumes[0];

    vi.mocked(mocks.Request.sendJSONReceiveJSON).mockImplementation(async (url: string) => {
      if (url.includes("/reserveIdBlock")) {
        throw new Error("Persistent network failure");
      }
      return {};
    });

    const task = startSaga(function* task() {
      yield call(() =>
        expect(dispatchGetNewIdAsync(Store.dispatch, tracingId, "SegmentGroup")).rejects.toThrow(
          "Persistent network failure",
        ),
      );

      // The saga is still alive — a subsequent request succeeds once the endpoint recovers.
      mockReserveIdBlockEndpoint(mocks, 200);

      const id = yield call(() => dispatchGetNewIdAsync(Store.dispatch, tracingId, "SegmentGroup"));
      expect(id).toBe(200);
    });

    await task.toPromise();
  });

  it("should reserve BoundingBox blocks, using the skeleton tracing id", async (context: WebknossosTestContext) => {
    const { mocks } = context;
    // Bounding boxes are mirrored across all tracings of an annotation, so the skeleton
    // tracing id should work just as well as a volume tracing id for this domain.
    const { tracingId } = Store.getState().annotation.skeleton!;

    mockReserveIdBlockEndpoint(mocks, 500);

    const task = startSaga(function* task() {
      const id = yield call(() => dispatchGetNewIdAsync(Store.dispatch, tracingId, "BoundingBox"));

      expect(id).toBe(500);
      expect(getIdBlocks(Store.getState(), tracingId, "BoundingBox")).toEqual([
        {
          domain: "BoundingBox",
          tracingId,
          nextId: 501,
          lastId: 504,
          reservationId: "reservation-500",
        },
      ]);
    });

    await task.toPromise();
  });

  it("should reserve Bookmark blocks, using the annotation-scoped tracing id", async (context: WebknossosTestContext) => {
    const { mocks } = context;
    const { annotationId } = Store.getState().annotation;

    mockReserveIdBlockEndpoint(mocks, 600);

    const task = startSaga(function* task() {
      const id = yield call(() =>
        dispatchGetNewIdAsync(Store.dispatch, ANNOTATION_SCOPED_TRACING_ID, "Bookmark"),
      );

      expect(id).toBe(600);
      expect(vi.mocked(mocks.Request.sendJSONReceiveJSON)).toHaveBeenCalledWith(
        expect.stringContaining(`/api/annotations/${annotationId}/reserveIdBlock`),
        expect.objectContaining({
          data: expect.objectContaining({ tracingId: "", domain: "Bookmark" }),
        }),
      );
      expect(getIdBlocks(Store.getState(), ANNOTATION_SCOPED_TRACING_ID, "Bookmark")).toEqual([
        {
          domain: "Bookmark",
          tracingId: ANNOTATION_SCOPED_TRACING_ID,
          nextId: 601,
          lastId: 604,
          reservationId: "reservation-600",
        },
      ]);
    });

    await task.toPromise();
  });

  it("should discard a reserved block that arrives after the collaboration mode changed", async (context: WebknossosTestContext) => {
    const { mocks } = context;
    const { tracingId } = Store.getState().annotation.volumes[0];
    mockReserveIdBlockEndpoint(mocks, 100, 50);

    const task = startSaga(function* task() {
      const pendingId = dispatchGetNewIdAsync(Store.dispatch, tracingId, "SegmentGroup");
      // The reservation request is in flight now.
      yield call(sleep, 10);
      Store.dispatch(setCollaborationModeAction("Exclusive"));
      const id = yield call(() => pendingId);

      // The reserved block 100..104 belongs to the Concurrent mode and must not be used.
      expect(id).not.toBe(100);
      expect(
        getIdBlocks(Store.getState(), tracingId, "SegmentGroup").every(
          (block) => block.reservationId == null,
        ),
      ).toBe(true);
    });

    await task.toPromise();
  });

  it("should skip ids that exist in the tracing, e.g. because a version containing them was restored", async (context: WebknossosTestContext) => {
    const { mocks } = context;
    const { tracingId } = Store.getState().annotation.volumes[0];
    // The backend counter doesn't know about the restored groups (they were deleted when the
    // counter was seeded), so the reserved block 101..110 contains them.
    mockReserveIdBlockEndpoint(mocks, 101);
    Store.dispatch(
      setSegmentGroupsAction(
        [102, 103].map((groupId) => ({ name: "Restored Group", groupId, children: [] })),
        tracingId,
      ),
    );

    const task = startSaga(function* task() {
      const ids = yield call(() =>
        dispatchGetNewIdsAsync(Store.dispatch, tracingId, "SegmentGroup", 3),
      );
      expect(ids).toEqual([101, 104, 105]);
    });

    await task.toPromise();
  });

  it("should mark all blocks as exhausted when the collaboration mode changes", async () => {
    const { tracingId } = Store.getState().annotation.volumes[0];
    Store.dispatch(
      setIdBlocksForDomainOfTracingAction(tracingId, "SegmentGroup", [
        { domain: "SegmentGroup", tracingId, nextId: 100, lastId: 103 },
      ]),
    );
    Store.dispatch(
      setIdBlocksForDomainOfTracingAction(tracingId, "BoundingBox", [
        {
          domain: "BoundingBox",
          tracingId,
          nextId: 100,
          lastId: 103,
          reservationId: "reservation",
        },
      ]),
    );

    Store.dispatch(setCollaborationModeAction("Exclusive"));

    // The blocks are kept, so that new local blocks start after them, but none of their ids are
    // handed out or given back anymore.
    expect(getIdBlocks(Store.getState(), tracingId, "SegmentGroup")).toEqual([
      { domain: "SegmentGroup", tracingId, nextId: 104, lastId: 103, reservationId: undefined },
    ]);
    expect(getIdBlocks(Store.getState(), tracingId, "BoundingBox")).toEqual([
      { domain: "BoundingBox", tracingId, nextId: 104, lastId: 103, reservationId: undefined },
    ]);
    expect(getUnusedIdRanges(Store.getState())).toEqual([]);
  });

  it("should not reissue ids that were handed out before the collaboration mode changed", async (context: WebknossosTestContext) => {
    const { mocks } = context;
    const { tracingId } = Store.getState().annotation.skeleton!;
    mockReserveIdBlockEndpoint(mocks, 100);

    const task = startSaga(function* task() {
      // E.g. generating bounding boxes takes these ids, but adds the boxes only after a rebase.
      const heldIds: number[] = yield call(() =>
        dispatchGetNewIdsAsync(Store.dispatch, tracingId, "BoundingBox", 3),
      );
      expect(heldIds).toEqual([100, 101, 102]);

      Store.dispatch(setCollaborationModeAction("Exclusive"));

      // The new block is created locally and starts after the held ids (and after the unused
      // rest of the old block).
      const id: number = yield call(() =>
        dispatchGetNewIdAsync(Store.dispatch, tracingId, "BoundingBox"),
      );
      expect(id).toBeGreaterThan(102);
      expect(heldIds).not.toContain(id);
    });

    await task.toPromise();
  });

  it("should give back the unused ids of the most recent blocks when the annotation is left", async () => {
    const { tracingId: volumeTracingId } = Store.getState().annotation.volumes[0];
    const { tracingId: skeletonTracingId } = Store.getState().annotation.skeleton!;
    const { annotationId } = Store.getState().annotation;

    Store.dispatch(
      setIdBlocksForDomainOfTracingAction(volumeTracingId, "SegmentGroup", [
        {
          domain: "SegmentGroup",
          tracingId: volumeTracingId,
          nextId: 100,
          lastId: 101,
          reservationId: "old-reservationId",
        },
        {
          domain: "SegmentGroup",
          tracingId: volumeTracingId,
          nextId: 120,
          lastId: 124,
          reservationId: "volume-reservation",
        },
      ]),
    );
    Store.dispatch(
      setIdBlocksForDomainOfTracingAction(skeletonTracingId, "BoundingBox", [
        {
          domain: "BoundingBox",
          tracingId: skeletonTracingId,
          nextId: 7,
          lastId: 9,
          reservationId: "skeleton-reservation",
        },
      ]),
    );
    // A block without a reservationId was created locally and can't be given back.
    Store.dispatch(
      setIdBlocksForDomainOfTracingAction(ANNOTATION_SCOPED_TRACING_ID, "Bookmark", [
        { domain: "Bookmark", tracingId: ANNOTATION_SCOPED_TRACING_ID, nextId: 3, lastId: 8 },
      ]),
    );

    const unusedIdRanges = getUnusedIdRanges(Store.getState());
    expect(unusedIdRanges).toEqual([
      {
        domain: "SegmentGroup",
        tracingId: volumeTracingId,
        firstUnusedId: 120,
        lastUnusedId: 124,
        reservationId: "volume-reservation",
      },
      {
        domain: "BoundingBox",
        tracingId: skeletonTracingId,
        firstUnusedId: 7,
        lastUnusedId: 9,
        reservationId: "skeleton-reservation",
      },
    ]);

    const sendBeacon = vi.fn((_url: string, _data?: BodyInit | null) => true);
    Object.defineProperty(globalThis.navigator, "sendBeacon", {
      value: sendBeacon,
      configurable: true,
      writable: true,
    });
    try {
      Store.dispatch(exitingAnnotationAction());

      const releaseCalls = sendBeacon.mock.calls.filter(([url]) =>
        url.includes("/releaseUnusedIds"),
      );
      expect(releaseCalls).toHaveLength(1);
      const [url, body] = releaseCalls[0];
      expect(url).toBe(`/api/annotations/${annotationId}/releaseUnusedIds`);
      expect(JSON.parse(await (body as Blob).text())).toEqual({ ranges: unusedIdRanges });

      // The page may stay open (e.g. if beforeunload was triggered by a link with a custom
      // scheme). Then, the given back ids must not be used anymore, because others may reserve
      // them now. The older block wasn't given back, so it is still usable.
      expect(getIdBlocks(Store.getState(), volumeTracingId, "SegmentGroup")).toEqual([
        {
          domain: "SegmentGroup",
          tracingId: volumeTracingId,
          nextId: 100,
          lastId: 101,
          reservationId: "old-reservationId",
        },
        {
          domain: "SegmentGroup",
          tracingId: volumeTracingId,
          nextId: 125,
          lastId: 124,
          reservationId: undefined,
        },
      ]);
      expect(getIdBlocks(Store.getState(), skeletonTracingId, "BoundingBox")).toEqual([
        {
          domain: "BoundingBox",
          tracingId: skeletonTracingId,
          nextId: 10,
          lastId: 9,
          reservationId: undefined,
        },
      ]);
      expect(getUnusedIdRanges(Store.getState())).toEqual([]);
    } finally {
      // @ts-expect-error the property was added above
      delete globalThis.navigator.sendBeacon;
    }
  });
});

describe("ID reservation saga (exclusive collaboration mode)", () => {
  beforeEach<WebknossosTestContext>(async (context) => {
    await setupWebknossosForTestingWithRestrictions(context, "Exclusive", true, false, "hybrid");
    vi.mocked(context.mocks.Request.sendJSONReceiveJSON).mockClear();
  });

  afterEach<WebknossosTestContext>(async (context) => {
    context.tearDownPullQueues();
    expect(hasRootSagaCrashed()).toBe(false);
  });

  it("should assign new IDs from local blocks", async (context: WebknossosTestContext) => {
    const { mocks } = context;
    const { tracingId } = Store.getState().annotation.volumes[0];

    const task = startSaga(function* task() {
      // Set up a segment group with groupId 5 and 10
      Store.dispatch(
        setSegmentGroupsAction(
          [
            { name: "Existing Group", groupId: 5, children: [] },
            { name: "Existing Group", groupId: 10, children: [] },
          ],
          tracingId,
        ),
      );

      const id11 = yield call(() =>
        dispatchGetNewIdAsync(Store.dispatch, tracingId, "SegmentGroup"),
      );
      expect(id11).toBe(11);

      const id12 = yield call(() =>
        dispatchGetNewIdAsync(Store.dispatch, tracingId, "SegmentGroup"),
      );
      expect(id12).toBe(12);

      // A local block of 5 ids (11 to 15) was created.
      expect(getIdBlocks(Store.getState(), tracingId, "SegmentGroup")).toEqual([
        { domain: "SegmentGroup", tracingId, nextId: 13, lastId: 15 },
      ]);

      const id13 = yield call(() =>
        dispatchGetNewIdAsync(Store.dispatch, tracingId, "SegmentGroup"),
      );
      expect(id13).toBe(13);

      // Only 2 ids were left, so the block was extended to have 5 available ids again.
      expect(getIdBlocks(Store.getState(), tracingId, "SegmentGroup")).toEqual([
        { domain: "SegmentGroup", tracingId, nextId: 14, lastId: 18 },
      ]);

      expect(getReserveIdBlockCalls(mocks)).toHaveLength(0);
    });

    await task.toPromise();
  });

  it("should skip ids of a local block that already exist in the tracing", async () => {
    const { tracingId } = Store.getState().annotation.volumes[0];
    Store.dispatch(
      setIdBlocksForDomainOfTracingAction(tracingId, "SegmentGroup", [
        { domain: "SegmentGroup", tracingId, nextId: 11, lastId: 15 },
      ]),
    );
    // Groups that exist in the tracing, but not because this block handed out their ids.
    Store.dispatch(
      setSegmentGroupsAction(
        [11, 12, 13].map((groupId) => ({ name: "Existing Group", groupId, children: [] })),
        tracingId,
      ),
    );

    const task = startSaga(function* task() {
      const id = yield call(() => dispatchGetNewIdAsync(Store.dispatch, tracingId, "SegmentGroup"));
      expect(id).toBe(14);
    });

    await task.toPromise();
  });

  it("should not reissue ids that were handed out but not added to the annotation yet", async () => {
    const { tracingId } = Store.getState().annotation.skeleton!;

    const task = startSaga(function* task() {
      // Larger than one block, so that several local blocks are exhausted in a row.
      const batch = Constants.MAX_ID_BLOCK_SIZE + 1;
      const firstIds: number[] = yield call(() =>
        dispatchGetNewIdsAsync(Store.dispatch, tracingId, "BoundingBox", batch),
      );
      expect(new Set(firstIds).size).toBe(batch);

      // No edit happened in between, so the first ids are still unknown to the annotation.
      const secondIds: number[] = yield call(() =>
        dispatchGetNewIdsAsync(Store.dispatch, tracingId, "BoundingBox", batch),
      );
      expect(new Set([...firstIds, ...secondIds]).size).toBe(2 * batch);
    });

    await task.toPromise();
  });

  it("should only replace the blocks of the given domain and tracing when setting blocks", async () => {
    const { tracingId } = Store.getState().annotation.volumes[0];
    const { tracingId: skeletonTracingId } = Store.getState().annotation.skeleton!;
    const groupBlock: IdBlock = { domain: "SegmentGroup", tracingId, nextId: 11, lastId: 15 };
    const boxBlock: IdBlock = {
      domain: "BoundingBox",
      tracingId: skeletonTracingId,
      nextId: 5,
      lastId: 9,
    };
    Store.dispatch(setIdBlocksForDomainOfTracingAction(tracingId, "SegmentGroup", [groupBlock]));
    Store.dispatch(
      setIdBlocksForDomainOfTracingAction(skeletonTracingId, "BoundingBox", [boxBlock]),
    );

    Store.dispatch(setIdBlocksForDomainOfTracingAction(tracingId, "SegmentGroup", []));

    expect(getIdBlocks(Store.getState(), tracingId, "SegmentGroup")).toEqual([]);
    expect(getIdBlocks(Store.getState(), skeletonTracingId, "BoundingBox")).toEqual([boxBlock]);
  });

  it("should assign new BoundingBox IDs, using the skeleton tracing id", async () => {
    const { tracingId } = Store.getState().annotation.skeleton!;

    const task = startSaga(function* task() {
      Store.dispatch(
        setUserBoundingBoxesAction([
          {
            id: 5,
            name: "Existing bbox",
            color: [1, 1, 1],
            isVisible: true,
            boundingBox: { min: [0, 0, 0], max: [1, 1, 1] },
          },
        ]),
      );

      const id6 = yield call(() => dispatchGetNewIdAsync(Store.dispatch, tracingId, "BoundingBox"));
      expect(id6).toBe(6);

      const id7 = yield call(() => dispatchGetNewIdAsync(Store.dispatch, tracingId, "BoundingBox"));
      expect(id7).toBe(7);
    });

    await task.toPromise();
  });

  it("should assign new Bookmark IDs, using the annotation-scoped tracing id", async () => {
    const task = startSaga(function* task() {
      Store.dispatch(addBookmarkAction(createBookmark(3)));

      const id4 = yield call(() =>
        dispatchGetNewIdAsync(Store.dispatch, ANNOTATION_SCOPED_TRACING_ID, "Bookmark"),
      );
      expect(id4).toBe(4);

      const id5 = yield call(() =>
        dispatchGetNewIdAsync(Store.dispatch, ANNOTATION_SCOPED_TRACING_ID, "Bookmark"),
      );
      expect(id5).toBe(5);
    });

    await task.toPromise();
  });

  it("should not give back any ids when the annotation is left", async () => {
    const { tracingId } = Store.getState().annotation.volumes[0];
    Store.dispatch(
      setIdBlocksForDomainOfTracingAction(tracingId, "SegmentGroup", [
        { domain: "SegmentGroup", tracingId, nextId: 11, lastId: 15 },
      ]),
    );

    const sendBeacon = vi.fn((_url: string, _data?: BodyInit | null) => true);
    Object.defineProperty(globalThis.navigator, "sendBeacon", {
      value: sendBeacon,
      configurable: true,
      writable: true,
    });
    try {
      Store.dispatch(exitingAnnotationAction());
      expect(
        sendBeacon.mock.calls.filter(([url]) => url.includes("/releaseUnusedIds")),
      ).toHaveLength(0);
    } finally {
      // @ts-expect-error the property was added above
      delete globalThis.navigator.sendBeacon;
    }
  });
});

describe("ID reservation saga (bookmarks deleted before loading)", () => {
  beforeEach<WebknossosTestContext>(async (context) => {
    await setupWebknossosForTesting(context, "skeleton", (fixtures) => ({
      ...fixtures,
      // Bookmarks up to id 9 existed, but only bookmark 3 is left.
      annotationProto: { ...fixtures.annotationProto, bookmarkIds: [3], largestBookmarkId: 9 },
    }));
  });

  afterEach<WebknossosTestContext>(async (context) => {
    context.tearDownPullQueues();
    expect(hasRootSagaCrashed()).toBe(false);
  });

  it("should not reuse the ids of deleted bookmarks", async () => {
    expect(Store.getState().annotation.largestBookmarkIdOnLoad).toBe(9);
    const task = startSaga(function* task() {
      Store.dispatch(addBookmarkAction(createBookmark(3)));
      const id = yield call(() =>
        dispatchGetNewIdAsync(Store.dispatch, ANNOTATION_SCOPED_TRACING_ID, "Bookmark"),
      );
      expect(id).toBe(10);
    });

    await task.toPromise();
  });
});
