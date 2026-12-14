import ErrorHandling from "libs/error_handling";
import Toast from "libs/toast";
import { sleep } from "libs/utils";
import isEqual from "lodash-es/isEqual";
import messages from "messages";
import {
  setupWebknossosForTestingWithRestrictions,
  type WebknossosTestContext,
} from "test/helpers/apiHelpers";
import {
  bucketOrigin,
  type FakeTracingstore,
  flatIndexInBucket,
  installFakeTracingstore,
  VOLUME_TRACING_ID,
} from "test/helpers/fake_tracingstore";
import { WkDevFlags } from "viewer/api/wk_dev";
import { OrthoViews, type Vector3 } from "viewer/constants";
import { AnnotationTool } from "viewer/model/accessors/tool_accessor";
import { getRenderableMagForSegmentationTracing } from "viewer/model/accessors/volumetracing_accessor";
import { setCollaborationModeAction } from "viewer/model/actions/annotation_actions";
import { setPositionAction } from "viewer/model/actions/flycam_actions";
import { dispatchRedoAsync, dispatchUndoAsync } from "viewer/model/actions/save_actions";
import { updateUserSettingAction } from "viewer/model/actions/settings_actions";
import { setToolAction } from "viewer/model/actions/ui_actions";
import {
  addToContourListAction,
  finishEditingAction,
  resetContourAction,
  setActiveCellAction,
  startEditingAction,
} from "viewer/model/actions/volumetracing_actions";
import { hasRootSagaCrashed } from "viewer/model/sagas/root_saga";
import { encodeBucketDiffBase64 } from "viewer/model/volumetracing/core/bucket_diff";
import { Model, Store } from "viewer/singletons";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// The undo saga tells volume edits apart by their save queue transaction, so these need
// distinct ids (the global mock returns a constant one).
vi.mock("libs/uid_generator", () => {
  let nextUid = 0;
  return { getUid: () => `uid-${nextUid++}` };
});

// Undo and redo of volume edits in live collaboration: the frontend refolds the edit's buckets
// from the journal, saves an invalidation (or revalidation) of the edit's version, and fetches
// buckets the journal can't refold. A fake tracingstore folds the partial bucket updates it
// received, honoring these markers like the real one, and serves bucket data at the requested
// version.

const position: Vector3 = [40, 40, 43];
// Covered by a brush stroke at `position`, in the same mag-1 bucket.
const alsoInStroke: Vector3 = [42, 40, 43];
// Not covered by the stroke, in the same bucket.
const notInStroke: Vector3 = [60, 40, 43];

async function setup(context: WebknossosTestContext, { loadBucket = true } = {}) {
  await setupWebknossosForTestingWithRestrictions(context, "Concurrent", true, false, "hybrid");
  const server = installFakeTracingstore(context);
  await context.api.data.reloadAllBuckets();
  Store.dispatch(updateUserSettingAction("brushSize", 10));
  Store.dispatch(setPositionAction(position));
  Store.dispatch(setToolAction(AnnotationTool.BRUSH));
  Store.dispatch(setActiveCellAction(5n));
  if (loadBucket) {
    // Loads the bucket the tests paint in, as a visible bucket would be. The journal can then
    // refold it locally.
    await context.api.data.getDataValue(VOLUME_TRACING_ID, position);
  }
  return server;
}

function brushAt(brushPosition: Vector3) {
  Store.dispatch(startEditingAction(brushPosition, OrthoViews.PLANE_XY));
  Store.dispatch(addToContourListAction(brushPosition));
  Store.dispatch(finishEditingAction());
  Store.dispatch(resetContourAction());
}

// Another user's partial update of the mag-1 bucket that contains the voxels.
function partialUpdateOf(voxels: Vector3[], segmentId: number) {
  const runs = voxels
    .map((voxel) => ({ start: flatIndexInBucket(voxel), length: 1, value: BigInt(segmentId) }))
    .sort((a, b) => a.start - b.start);
  return {
    name: "updateBucketPartial",
    value: {
      actionTracingId: VOLUME_TRACING_ID,
      position: bucketOrigin(voxels[0]),
      additionalCoordinates: null,
      mag: [1, 1, 1],
      voxelRunsBase64: encodeBucketDiffBase64({ address: [0, 0, 0, 0, null], runs }),
    },
  };
}

function sentActions(context: WebknossosTestContext, fromRequest = 0) {
  return context.receivedDataPerSaveRequest
    .slice(fromRequest)
    .flatMap((entries) =>
      entries.flatMap((entry) => entry.actions.map((action) => ({ action, entry }))),
    );
}

// The version the user's (single) stroke since `fromRequest` was saved at.
function versionOfStroke(context: WebknossosTestContext, fromRequest = 0): number {
  const versions = new Set(
    sentActions(context, fromRequest)
      .filter(({ action }) => action.name === "updateBucketPartial")
      .map(({ entry }) => entry.version),
  );
  expect(versions.size).toBe(1);
  return [...versions][0];
}

function sentMarkers(context: WebknossosTestContext, fromRequest = 0) {
  return sentActions(context, fromRequest)
    .map(({ action }) => action)
    .filter(
      (action) =>
        action.name === "invalidateUpdateActionsFromVersion" ||
        action.name === "revalidateUpdateActionsFromVersion",
    );
}

const getValueAt = (context: WebknossosTestContext, voxel: Vector3) =>
  context.api.data.getDataValue(VOLUME_TRACING_ID, voxel);

// The value the cube shows right now, without waiting for the bucket to load.
const peekValueAt = (voxel: Vector3, zoomStep: number = 0) =>
  Number(Model.getCubeByLayerName(VOLUME_TRACING_ID).getDataValue(voxel, null, null, zoomStep));

describe("Volume undo/redo in live collaboration", () => {
  const previousAllowFlag = WkDevFlags.liveCollaboration.allowCollaborativeVolumeAnnotation;
  let server: FakeTracingstore;
  beforeEach<WebknossosTestContext>(async (context) => {
    WkDevFlags.liveCollaboration.allowCollaborativeVolumeAnnotation = true;
    server = await setup(context);
  });

  afterEach<WebknossosTestContext>(async (context) => {
    WkDevFlags.liveCollaboration.allowCollaborativeVolumeAnnotation = previousAllowFlag;
    expect(server.errors).toEqual([]);
    expect(hasRootSagaCrashed()).toBe(false);
    context.tearDownPullQueues();
  });

  it<WebknossosTestContext>("undoes and redoes a stroke locally, keeping another user's later edit", async (context) => {
    brushAt(position);
    await context.api.tracing.save();
    const strokeVersion = versionOfStroke(context);
    expect(await getValueAt(context, position)).toBe(5);

    // Bob paints over part of the stroke, and next to it, afterwards.
    server.inject([partialUpdateOf([alsoInStroke, notInStroke], 7)]);

    // The undo is visible right away, without a request: the journal refolds the bucket.
    const requestCount = server.requestedVersions.length;
    await dispatchUndoAsync(Store.dispatch);
    expect(await getValueAt(context, position)).toBe(0);
    expect(await getValueAt(context, alsoInStroke)).toBe(0);
    expect(server.requestedVersions.length).toBe(requestCount);
    expect(sentMarkers(context)).toEqual([]);

    // Saving incorporates Bob's edit first, then sends the marker.
    const requestsBeforeSave = context.receivedDataPerSaveRequest.length;
    await context.api.tracing.save();
    expect(sentMarkers(context, requestsBeforeSave)).toEqual([
      {
        name: "invalidateUpdateActionsFromVersion",
        value: { actionTracingId: VOLUME_TRACING_ID, invalidatedVersion: strokeVersion },
      },
    ]);
    expect(Store.getState().annotation.version).toBe(server.version);
    expect(await getValueAt(context, position)).toBe(0);
    expect(await getValueAt(context, alsoInStroke)).toBe(7);
    expect(await getValueAt(context, notInStroke)).toBe(7);

    await dispatchRedoAsync(Store.dispatch);
    expect(await getValueAt(context, position)).toBe(5);
    // Bob's edit came later, so it still wins where both wrote.
    expect(await getValueAt(context, alsoInStroke)).toBe(7);
    const requestsBeforeRedoSave = context.receivedDataPerSaveRequest.length;
    await context.api.tracing.save();
    expect(sentMarkers(context, requestsBeforeRedoSave)).toEqual([
      {
        name: "revalidateUpdateActionsFromVersion",
        value: { actionTracingId: VOLUME_TRACING_ID, revalidatedVersion: strokeVersion },
      },
    ]);

    // And once more.
    await dispatchUndoAsync(Store.dispatch);
    expect(await getValueAt(context, position)).toBe(0);
    await context.api.tracing.save();
    expect(sentMarkers(context).map((marker) => marker.name)).toEqual([
      "invalidateUpdateActionsFromVersion",
      "revalidateUpdateActionsFromVersion",
      "invalidateUpdateActionsFromVersion",
    ]);
    // No bucket had to be fetched again.
    expect(server.requestedVersions.length).toBe(requestCount);
    expect(await getValueAt(context, position)).toBe(0);
    expect(await getValueAt(context, alsoInStroke)).toBe(7);
  });

  it<WebknossosTestContext>("undoes an unsaved stroke, and undoes strokes in reverse order", async (context) => {
    brushAt(position);
    await context.api.tracing.save();
    const firstStrokeVersion = versionOfStroke(context);
    const requestsBeforeSecondStroke = context.receivedDataPerSaveRequest.length;
    Store.dispatch(setActiveCellAction(6n));
    brushAt(notInStroke);
    expect(await getValueAt(context, notInStroke)).toBe(6);

    // The second stroke isn't saved yet. The marker refers to its transaction until it is.
    await dispatchUndoAsync(Store.dispatch);
    expect(await getValueAt(context, notInStroke)).toBe(0);
    expect(await getValueAt(context, position)).toBe(5);
    await dispatchUndoAsync(Store.dispatch);
    expect(await getValueAt(context, position)).toBe(0);

    await context.api.tracing.save();
    const secondStrokeVersion = versionOfStroke(context, requestsBeforeSecondStroke);
    expect(secondStrokeVersion).toBeGreaterThan(firstStrokeVersion);
    expect(sentMarkers(context)).toEqual([
      {
        name: "invalidateUpdateActionsFromVersion",
        value: { actionTracingId: VOLUME_TRACING_ID, invalidatedVersion: secondStrokeVersion },
      },
      {
        name: "invalidateUpdateActionsFromVersion",
        value: { actionTracingId: VOLUME_TRACING_ID, invalidatedVersion: firstStrokeVersion },
      },
    ]);
    expect(await getValueAt(context, position)).toBe(0);
    expect(await getValueAt(context, notInStroke)).toBe(0);

    // Redo restores them in the original order.
    await dispatchRedoAsync(Store.dispatch);
    expect(await getValueAt(context, position)).toBe(5);
    expect(await getValueAt(context, notInStroke)).toBe(0);
    await dispatchRedoAsync(Store.dispatch);
    expect(await getValueAt(context, notInStroke)).toBe(6);
    await context.api.tracing.save();
    expect(await getValueAt(context, position)).toBe(5);
    expect(await getValueAt(context, notInStroke)).toBe(6);
  });

  it<WebknossosTestContext>("saves an undo right away that the journal can't refold, and fetches the buckets again", async (context) => {
    // Not loaded so far.
    const elsewhere: Vector3 = [140, 40, 43];
    brushAt(elsewhere);
    await context.api.tracing.save();
    // Fetched after the stroke was saved, so its data contains the stroke, and the journal
    // has no entry of it.
    expect(await getValueAt(context, elsewhere)).toBe(5);

    const requestsBeforeUndo = context.receivedDataPerSaveRequest.length;
    await dispatchUndoAsync(Store.dispatch);
    expect(peekValueAt(elsewhere)).toBe(5);
    // Without waiting for the next regular save (or calling save()), the marker is saved and
    // the bucket is fetched again.
    await vi.waitFor(() =>
      expect(sentMarkers(context, requestsBeforeUndo).map((marker) => marker.name)).toEqual([
        "invalidateUpdateActionsFromVersion",
      ]),
    );
    await vi.waitFor(async () => expect(await getValueAt(context, elsewhere)).toBe(0));
  });

  it<WebknossosTestContext>("saves an undo right away whose bucket was evicted meanwhile, and fetches it again", async (context) => {
    brushAt(position);
    await context.api.tracing.save();
    // The bucket is evicted (e.g. because it went out of view), which drops its journal log.
    const cube = Model.getCubeByLayerName(VOLUME_TRACING_ID);
    const bucket = cube.getBucket(cube.positionToZoomedAddress(position, null, 0));
    if (bucket.type !== "data") throw new Error("The bucket should be in the cube.");
    expect(bucket.mayBeGarbageCollected(false)).toBe(true);
    cube.removeBucket(bucket);
    // Fetched again, after the stroke was saved: the journal can't take the stroke out.
    expect(await getValueAt(context, position)).toBe(5);

    const requestsBeforeUndo = context.receivedDataPerSaveRequest.length;
    await dispatchUndoAsync(Store.dispatch);
    expect(peekValueAt(position)).toBe(5);
    await vi.waitFor(() =>
      expect(sentMarkers(context, requestsBeforeUndo).map((marker) => marker.name)).toEqual([
        "invalidateUpdateActionsFromVersion",
      ]),
    );
    await vi.waitFor(async () => expect(await getValueAt(context, position)).toBe(0));
    expect(await getValueAt(context, alsoInStroke)).toBe(0);
    expect(await getValueAt(context, notInStroke)).toBe(0);
  });

  it<WebknossosTestContext>("doesn't save an undo right away that the journal can refold", async (context) => {
    brushAt(position);
    await context.api.tracing.save();
    const requestsBeforeUndo = context.receivedDataPerSaveRequest.length;
    await dispatchUndoAsync(Store.dispatch);
    expect(peekValueAt(position)).toBe(0);
    await sleep(100);
    // The marker waits for the next regular save.
    expect(context.receivedDataPerSaveRequest.length).toBe(requestsBeforeUndo);
    expect(Store.getState().save.queue.length).toBe(1);
  });

  it<WebknossosTestContext>("undoes and redoes a stroke before it is saved", async (context) => {
    brushAt(position);
    await dispatchUndoAsync(Store.dispatch);
    expect(peekValueAt(position)).toBe(0);
    await dispatchRedoAsync(Store.dispatch);
    expect(peekValueAt(position)).toBe(5);

    // Both markers refer to the stroke's transaction until it is saved.
    await context.api.tracing.save();
    const strokeVersion = versionOfStroke(context);
    expect(sentMarkers(context)).toEqual([
      {
        name: "invalidateUpdateActionsFromVersion",
        value: { actionTracingId: VOLUME_TRACING_ID, invalidatedVersion: strokeVersion },
      },
      {
        name: "revalidateUpdateActionsFromVersion",
        value: { actionTracingId: VOLUME_TRACING_ID, revalidatedVersion: strokeVersion },
      },
    ]);
    expect(await getValueAt(context, position)).toBe(5);
    expect(await getValueAt(context, alsoInStroke)).toBe(5);
  });

  it<WebknossosTestContext>("refuses to undo a stroke that is too many versions old", async (context) => {
    brushAt(position);
    await context.api.tracing.save();
    // Others save 900 versions meanwhile (the backend accepts markers reaching back 1000).
    for (let i = 0; i < 900; i++) server.inject([]);
    Store.dispatch(setActiveCellAction(6n));
    brushAt(notInStroke);
    await context.api.tracing.save();
    expect(Store.getState().annotation.version).toBe(server.version);

    // The newer stroke can be undone.
    await dispatchUndoAsync(Store.dispatch);
    expect(peekValueAt(notInStroke)).toBe(0);
    vi.mocked(Toast.warning).mockClear();
    await dispatchUndoAsync(Store.dispatch);
    expect(Toast.warning).toHaveBeenCalledWith(messages["undo.volume_edit_too_old_in_live_collab"]);
    expect(peekValueAt(position)).toBe(5);
    await context.api.tracing.save();
    expect(sentMarkers(context).map((marker) => marker.name)).toEqual([
      "invalidateUpdateActionsFromVersion",
    ]);
    expect(await getValueAt(context, position)).toBe(5);
    // The entry is dropped, as it can't be undone anymore.
    vi.mocked(Toast.info).mockClear();
    await dispatchUndoAsync(Store.dispatch);
    expect(Toast.info).toHaveBeenCalledWith(
      expect.stringContaining("no action that could be undone"),
    );
  });

  it<WebknossosTestContext>("syncs the annotation before an undo if it wasn't synced recently", async (context) => {
    brushAt(position);
    await context.api.tracing.save();
    // The tab was in the background for 5 minutes, without polling, while others saved 900
    // versions. The next poll learns about them.
    const realNow = Date.now.bind(Date);
    const nowSpy = vi.spyOn(Date, "now").mockImplementation(() => realNow() + 5 * 60 * 1000);
    let logReadCount = 0;
    server.beforeReadingLog = () => {
      if (logReadCount++ === 0) for (let i = 0; i < 900; i++) server.inject([]);
    };
    vi.mocked(Toast.warning).mockClear();

    try {
      await dispatchUndoAsync(Store.dispatch);
    } finally {
      nowSpy.mockRestore();
    }

    // Without syncing first, the undo would have been tried, and rejected by the server.
    expect(logReadCount).toBeGreaterThan(0);
    expect(Toast.warning).toHaveBeenCalledWith(messages["undo.volume_edit_too_old_in_live_collab"]);
    expect(peekValueAt(position)).toBe(5);
    await context.api.tracing.save();
    expect(sentMarkers(context)).toEqual([]);
  });

  it<WebknossosTestContext>("keeps the undo entry and releases the lock if syncing before the undo fails", async (context) => {
    brushAt(position);
    await context.api.tracing.save();
    const realNow = Date.now.bind(Date);
    const nowSpy = vi.spyOn(Date, "now").mockImplementation(() => realNow() + 5 * 60 * 1000);
    // The update log can't be read, with an error that isn't retried.
    context.mocks.getUpdateActionLog.mockImplementationOnce(async () => ({
      ok: false as const,
      error: { kind: "http" as const, status: 403, message: "Forbidden", cause: null },
    }));
    vi.mocked(Toast.warning).mockClear();

    try {
      await dispatchUndoAsync(Store.dispatch);

      expect(Toast.warning).toHaveBeenCalledWith(
        messages["undo.volume_edit_sync_failed_in_live_collab"],
      );
      expect(Store.getState().operationContext.activeOperations).toEqual([]);
      expect(Store.getState().save.queue).toEqual([]);
      expect(peekValueAt(position)).toBe(5);

      // Trying again while the version is still stale: no new sync is made for a while after a
      // failed one, so the retry fails right away, too, instead of keeping editing locked.
      vi.mocked(Toast.warning).mockClear();
      await dispatchUndoAsync(Store.dispatch);
      expect(Toast.warning).toHaveBeenCalledWith(
        messages["undo.volume_edit_sync_failed_in_live_collab"],
      );
      expect(Store.getState().operationContext.activeOperations).toEqual([]);
      expect(peekValueAt(position)).toBe(5);
    } finally {
      nowSpy.mockRestore();
    }

    // The entry is still there. (Saving would wait for the next poll, which follows only later.)
    await dispatchUndoAsync(Store.dispatch);
    expect(peekValueAt(position)).toBe(0);
  });

  it<WebknossosTestContext>("keeps another user's write beyond the horizon that a bucket's data being fetched predates", async (context) => {
    brushAt(position);
    await context.api.tracing.save();
    // The bucket is fetched again, and the response is slow.
    server.holdBucketResponses();
    const cube = Model.getCubeByLayerName(VOLUME_TRACING_ID);
    const requestCount = server.requestedBuckets.length;
    cube.refetchBuckets([cube.positionToZoomedAddress(position, null, 0)]);
    await vi.waitFor(() =>
      expect(
        server.requestedBuckets
          .slice(requestCount)
          .some(({ position: bucketPosition }) => isEqual(bucketPosition, bucketOrigin(position))),
      ).toBe(true),
    );

    // Meanwhile, Bob writes to the bucket, and others save 1000 more versions. This session
    // incorporates them with its next save.
    server.inject([partialUpdateOf([notInStroke], 9)]);
    for (let i = 0; i < 1000; i++) server.inject([]);
    Store.dispatch(setActiveCellAction(6n));
    brushAt([140, 40, 43]);
    await context.api.tracing.save();

    server.releaseBucketResponses();
    await vi.waitFor(async () => expect(await getValueAt(context, notInStroke)).toBe(9));
    expect(await getValueAt(context, position)).toBe(5);
  });

  it<WebknossosTestContext>("undoes an earlier stroke while another stroke is still in progress", async (context) => {
    brushAt(position);
    await context.api.tracing.save();
    const firstStrokeVersion = versionOfStroke(context);
    const requestsBeforeSecondStroke = context.receivedDataPerSaveRequest.length;

    // The mouse button is still down: the second stroke's write is open in the journal. Until
    // the stroke ends, it is only written to the mag it is drawn in (the source mag).
    const state = Store.getState();
    const sourceMag =
      getRenderableMagForSegmentationTracing(state, state.annotation.volumes[0])?.zoomStep ?? 0;
    expect(sourceMag).toBeGreaterThan(0);
    Store.dispatch(setActiveCellAction(6n));
    Store.dispatch(startEditingAction(notInStroke, OrthoViews.PLANE_XY));
    Store.dispatch(addToContourListAction(notInStroke));
    expect(peekValueAt(notInStroke, sourceMag)).toBe(6);
    await dispatchUndoAsync(Store.dispatch);
    // Refolding the first stroke's buckets keeps the open write.
    expect(peekValueAt(position, sourceMag)).toBe(0);
    expect(peekValueAt(notInStroke, sourceMag)).toBe(6);
    expect(peekValueAt(position)).toBe(0);

    Store.dispatch(finishEditingAction());
    Store.dispatch(resetContourAction());
    await context.api.tracing.save();
    versionOfStroke(context, requestsBeforeSecondStroke);
    expect(sentMarkers(context)).toEqual([
      {
        name: "invalidateUpdateActionsFromVersion",
        value: { actionTracingId: VOLUME_TRACING_ID, invalidatedVersion: firstStrokeVersion },
      },
    ]);
    expect(await getValueAt(context, position)).toBe(0);
    expect(await getValueAt(context, notInStroke)).toBe(6);

    // The second stroke is undone next.
    await dispatchUndoAsync(Store.dispatch);
    expect(peekValueAt(notInStroke)).toBe(0);
    await context.api.tracing.save();
    expect(await getValueAt(context, notInStroke)).toBe(0);
    expect(await getValueAt(context, position)).toBe(0);
  });

  it<WebknossosTestContext>("saves nothing for a stroke outside of the layer, and undoes the stroke before it", async (context) => {
    brushAt(position);
    await context.api.tracing.save();
    const strokeVersion = versionOfStroke(context);
    const requestsBeforeOutsideStroke = context.receivedDataPerSaveRequest.length;

    // Beyond the dataset's bounding box (10240 voxels wide).
    const outside: Vector3 = [10300, 40, 43];
    Store.dispatch(setActiveCellAction(6n));
    brushAt(outside);
    await context.api.tracing.save();
    expect(
      sentActions(context, requestsBeforeOutsideStroke).filter(
        ({ action }) => action.name === "updateBucketPartial",
      ),
    ).toEqual([]);

    await dispatchUndoAsync(Store.dispatch);
    expect(peekValueAt(position)).toBe(0);
    await context.api.tracing.save();
    expect(sentMarkers(context)).toEqual([
      {
        name: "invalidateUpdateActionsFromVersion",
        value: { actionTracingId: VOLUME_TRACING_ID, invalidatedVersion: strokeVersion },
      },
    ]);
    expect(await getValueAt(context, position)).toBe(0);
  });

  it<WebknossosTestContext>("clears the redo stack with a new stroke", async (context) => {
    brushAt(position);
    await dispatchUndoAsync(Store.dispatch);
    expect(await getValueAt(context, position)).toBe(0);
    Store.dispatch(setActiveCellAction(6n));
    brushAt(notInStroke);
    await context.api.tracing.save();

    vi.mocked(Toast.info).mockClear();
    await dispatchRedoAsync(Store.dispatch);
    expect(Toast.info).toHaveBeenCalledWith(
      expect.stringContaining("no action that could be redone"),
    );
    expect(sentMarkers(context).map((marker) => marker.name)).toEqual([
      "invalidateUpdateActionsFromVersion",
    ]);
    expect(await getValueAt(context, position)).toBe(0);
  });

  it<WebknossosTestContext>("undoes a stroke when another user saves while the undo is being saved", async (context) => {
    brushAt(position);
    await context.api.tracing.save();
    const strokeVersion = versionOfStroke(context);

    // Bob saves right when the undo is about to be saved, so that it is rebased onto his
    // version: the pending invalidation is re-applied locally.
    let bobsVersion: number | null = null;
    server.beforeReadingLog = () => {
      const isUndoPending = Store.getState().save.queue.some((entry) =>
        entry.actions.some((action) => action.name === "invalidateUpdateActionsFromVersion"),
      );
      if (isUndoPending && bobsVersion == null) {
        bobsVersion = server.inject([partialUpdateOf([alsoInStroke, notInStroke], 7)]);
      }
    };
    await dispatchUndoAsync(Store.dispatch);
    await context.api.tracing.save();

    expect(bobsVersion).not.toBeNull();
    const undoEntry = server.log.find((batch) =>
      batch.value.some((action) => action.name === "invalidateUpdateActionsFromVersion"),
    );
    expect(undoEntry?.version).toBe(bobsVersion! + 1);
    expect(undoEntry?.value).toEqual([
      expect.objectContaining({
        name: "invalidateUpdateActionsFromVersion",
        value: expect.objectContaining({ invalidatedVersion: strokeVersion }),
      }),
    ]);
    expect(await getValueAt(context, position)).toBe(0);
    expect(await getValueAt(context, alsoInStroke)).toBe(7);
    expect(await getValueAt(context, notInStroke)).toBe(7);
  });

  it<WebknossosTestContext>("reverts an undo the server rejects, and keeps saving", async (context) => {
    brushAt(position);
    await context.api.tracing.save();
    server.rejectMarkers = true;
    vi.mocked(Toast.warning).mockClear();
    vi.mocked(ErrorHandling.notifyWithPrefix).mockClear();

    await dispatchUndoAsync(Store.dispatch);
    expect(await getValueAt(context, position)).toBe(0);
    await context.api.tracing.save();

    expect(Toast.warning).toHaveBeenCalledWith(expect.stringContaining("refused to undo or redo"));
    expect(ErrorHandling.notifyWithPrefix).toHaveBeenCalledWith(
      expect.objectContaining({ status: 422 }),
      "The server rejected an undo or redo: ",
      expect.objectContaining({
        markers: [expect.objectContaining({ name: "invalidateUpdateActionsFromVersion" })],
      }),
      "warning",
    );
    expect(Store.getState().save.queue).toEqual([]);
    expect(
      server.log.some((batch) => batch.value.some((action) => action.name.endsWith("FromVersion"))),
    ).toBe(false);
    // Reverted locally.
    expect(await getValueAt(context, position)).toBe(5);
    // The entry is gone: there is nothing left to undo or redo.
    vi.mocked(Toast.info).mockClear();
    await dispatchRedoAsync(Store.dispatch);
    expect(Toast.info).toHaveBeenCalledWith(
      expect.stringContaining("no action that could be redone"),
    );

    // Saving still works, and so does undoing later edits.
    server.rejectMarkers = false;
    Store.dispatch(setActiveCellAction(6n));
    brushAt(notInStroke);
    await context.api.tracing.save();
    expect(server.log.at(-1)?.value.some((action) => action.name === "updateBucketPartial")).toBe(
      true,
    );
    await dispatchUndoAsync(Store.dispatch);
    await context.api.tracing.save();
    expect(await getValueAt(context, notInStroke)).toBe(0);
    expect(await getValueAt(context, position)).toBe(5);
  });

  it<WebknossosTestContext>("clears the save error when an undo is rejected after its request failed", async (context) => {
    brushAt(position);
    await context.api.tracing.save();
    server.markerRequestFailures = [500];
    server.rejectMarkers = true;
    vi.mocked(Toast.warning).mockClear();
    vi.mocked(ErrorHandling.notifyWithPrefix).mockClear();

    await dispatchUndoAsync(Store.dispatch);
    await context.api.tracing.save();

    expect(Toast.warning).toHaveBeenCalledWith(expect.stringContaining("refused to undo or redo"));
    expect(ErrorHandling.notifyWithPrefix).toHaveBeenCalledWith(
      expect.objectContaining({ status: 422 }),
      "The server rejected an undo or redo: ",
      expect.objectContaining({
        markers: [expect.objectContaining({ name: "invalidateUpdateActionsFromVersion" })],
      }),
      "warning",
    );
    expect(server.markerRequestFailures).toEqual([]);
    expect(Store.getState().save.queue).toEqual([]);
    // Otherwise, "Failed to save annotation. Retrying." would stay, with nothing left to save.
    expect(Store.getState().save.hasSaveError).toBe(false);
    expect(await getValueAt(context, position)).toBe(5);
  });

  it<WebknossosTestContext>("retries an undo whose request fails without the server rejecting it", async (context) => {
    // E.g., the tracingstore's storage is unavailable. It answers with 400, which is no
    // verdict on the marker, and may even happen after the marker was stored.
    brushAt(position);
    await context.api.tracing.save();
    server.markerRequestFailures = [400];
    vi.mocked(Toast.warning).mockClear();

    await dispatchUndoAsync(Store.dispatch);
    await context.api.tracing.save();

    expect(Toast.warning).not.toHaveBeenCalledWith(
      expect.stringContaining("refused to undo or redo"),
    );
    expect(server.markerRequestFailures).toEqual([]);
    expect(
      server.log.some((batch) =>
        batch.value.some((action) => action.name === "invalidateUpdateActionsFromVersion"),
      ),
    ).toBe(true);
    expect(Store.getState().save.queue).toEqual([]);
    expect(Store.getState().save.hasSaveError).toBe(false);
    expect(await getValueAt(context, position)).toBe(0);
  });

  it<WebknossosTestContext>("keeps a stroke saved outside of live collaboration when undoing a later one", async (context) => {
    brushAt(position);
    await context.api.tracing.save();

    // Outside of live collaboration, the stroke changes the whole bucket, without the journal.
    Store.dispatch(setCollaborationModeAction("OwnerOnly"));
    Store.dispatch(setActiveCellAction(6n));
    brushAt(notInStroke);
    await context.api.tracing.save();
    expect(sentActions(context).some(({ action }) => action.name === "updateBucket")).toBe(true);

    Store.dispatch(setCollaborationModeAction("Concurrent"));
    Store.dispatch(setActiveCellAction(7n));
    const laterStroke: Vector3 = [50, 52, 43];
    brushAt(laterStroke);
    await context.api.tracing.save();
    await dispatchUndoAsync(Store.dispatch);
    await context.api.tracing.save();

    expect(peekValueAt(laterStroke)).toBe(0);
    expect(peekValueAt(position)).toBe(5);
    expect(peekValueAt(notInStroke)).toBe(6);
  });

  it<WebknossosTestContext>("refolds the buckets of another user's undone stroke, keeping own unsaved edits", async (context) => {
    // Bob paints a stroke, which this session receives with its next save.
    const bobsStroke: Vector3 = [50, 40, 43];
    const bobsStrokeVersion = server.inject([partialUpdateOf([bobsStroke, notInStroke], 9)]);
    brushAt(position);
    await context.api.tracing.save();
    expect(await getValueAt(context, bobsStroke)).toBe(9);
    expect(await getValueAt(context, position)).toBe(5);

    // Bob undoes it. Meanwhile, this session paints over one of its voxels, unsaved.
    server.inject([
      {
        name: "invalidateUpdateActionsFromVersion",
        value: { actionTracingId: VOLUME_TRACING_ID, invalidatedVersion: bobsStrokeVersion },
      },
    ]);
    Store.dispatch(setActiveCellAction(6n));
    brushAt(notInStroke);
    expect(await getValueAt(context, notInStroke)).toBe(6);
    const requestCount = server.requestedVersions.length;
    context.mocks.getUpdateActionLog.mockClear();
    await context.api.tracing.save();

    expect(Store.getState().annotation.isUpdatingCurrentlyAllowed).toBe(true);
    expect(await getValueAt(context, bobsStroke)).toBe(0);
    // The own edits stay: the saved one from before, and the one that was unsaved.
    expect(await getValueAt(context, position)).toBe(5);
    expect(await getValueAt(context, notInStroke)).toBe(6);
    // The journal had Bob's stroke: neither its group nor the bucket had to be fetched.
    const readGroups = context.mocks.getUpdateActionLog.mock.calls.filter(
      ([, , oldest, newest]) => oldest === bobsStrokeVersion && newest === bobsStrokeVersion,
    );
    expect(readGroups).toEqual([]);
    expect(server.requestedVersions.length).toBe(requestCount);
  });

  it<WebknossosTestContext>("fetches buckets again whose responses predate another user's undo that arrived meanwhile", async (context) => {
    // Bob paints a stroke into three buckets this session hasn't loaded yet.
    const loadedLater: Vector3 = [140, 40, 43];
    const requestedLater: Vector3 = [180, 40, 43];
    const alsoRequestedLater: Vector3 = [220, 40, 43];
    const bobsStrokeVersion = server.inject([
      partialUpdateOf([loadedLater], 9),
      partialUpdateOf([requestedLater], 9),
      partialUpdateOf([alsoRequestedLater], 9),
    ]);
    brushAt(position);
    await context.api.tracing.save();
    // Loaded after Bob's stroke, without a journal entry of it.
    expect(await getValueAt(context, loadedLater)).toBe(9);
    // Requested after Bob's stroke, too, but the responses are slow.
    server.holdBucketResponses();
    const lateRequest = Promise.all([
      getValueAt(context, requestedLater),
      getValueAt(context, alsoRequestedLater),
    ]);
    const isRequested = (voxel: Vector3) =>
      server.requestedBuckets.some(({ position: bucketPosition }) =>
        isEqual(bucketPosition, bucketOrigin(voxel)),
      );
    await vi.waitFor(() =>
      expect(isRequested(requestedLater) && isRequested(alsoRequestedLater)).toBe(true),
    );

    // Bob undoes his stroke. While this session reads which buckets it touched (because of
    // `loadedLater`), the slow responses arrive. They reflect a version from before the undo,
    // so both buckets are fetched again (in one go).
    server.inject([
      {
        name: "invalidateUpdateActionsFromVersion",
        value: { actionTracingId: VOLUME_TRACING_ID, invalidatedVersion: bobsStrokeVersion },
      },
    ]);
    let hasReleased = false;
    server.beforeReadingLog = async (oldestVersion, newestVersion) => {
      if (oldestVersion === bobsStrokeVersion && newestVersion === bobsStrokeVersion) {
        server.releaseBucketResponses();
        await lateRequest;
        hasReleased = true;
      }
    };
    Store.dispatch(setActiveCellAction(6n));
    brushAt(notInStroke);
    await context.api.tracing.save();

    expect(hasReleased).toBe(true);
    await vi.waitFor(async () => expect(await getValueAt(context, loadedLater)).toBe(0));
    await vi.waitFor(async () => expect(await getValueAt(context, requestedLater)).toBe(0));
    await vi.waitFor(async () => expect(await getValueAt(context, alsoRequestedLater)).toBe(0));
  });

  it<WebknossosTestContext>("fetches a missing bucket again whose response predates another user's undo that arrived meanwhile", async (context) => {
    server.reportsUnwrittenBucketsAsMissing = true;
    // Bob paints a stroke into a bucket this session hasn't loaded yet.
    const loadedLater: Vector3 = [140, 40, 43];
    const bobsStrokeVersion = server.inject([partialUpdateOf([loadedLater], 9)]);
    brushAt(position);
    await context.api.tracing.save();
    expect(await getValueAt(context, loadedLater)).toBe(9);
    // A bucket nobody wrote to is requested, too. Its response (missing) is slow.
    const neverWritten: Vector3 = [220, 40, 43];
    server.holdBucketResponses();
    const lateRequest = getValueAt(context, neverWritten);
    await vi.waitFor(() => expect(server.heldResponseCount).toBeGreaterThan(0));

    // Bob undoes his stroke. The slow response arrives while this session reads which buckets
    // the stroke touched. It reflects a version from before the undo, and as it is unknown
    // whether the stroke touched the bucket, it is fetched again once it is needed (it has no
    // data to show meanwhile).
    const undoVersion = server.inject([
      {
        name: "invalidateUpdateActionsFromVersion",
        value: { actionTracingId: VOLUME_TRACING_ID, invalidatedVersion: bobsStrokeVersion },
      },
    ]);
    server.beforeReadingLog = async (oldestVersion, newestVersion) => {
      if (oldestVersion === bobsStrokeVersion && newestVersion === bobsStrokeVersion) {
        server.releaseBucketResponses();
        await lateRequest;
      }
    };
    Store.dispatch(setActiveCellAction(6n));
    brushAt(notInStroke);
    await context.api.tracing.save();

    const isRequestOfNeverWritten = ({
      position: bucketPosition,
      mag,
    }: {
      position: Vector3;
      mag: Vector3;
    }) => isEqual(bucketPosition, bucketOrigin(neverWritten)) && isEqual(mag, [1, 1, 1]);
    expect(await getValueAt(context, neverWritten)).toBe(0);
    expect(
      server.requestedBuckets.some(
        (request) => isRequestOfNeverWritten(request) && (request.version ?? 0) >= undoVersion,
      ),
    ).toBe(true);
    await vi.waitFor(async () => expect(await getValueAt(context, loadedLater)).toBe(0));
  });

  it<WebknossosTestContext>("fetches the buckets of another user's undone stroke again that the journal doesn't know", async (context) => {
    // Bob paints a stroke where this session hasn't loaded anything yet.
    const bobsStroke: Vector3 = [140, 40, 43];
    const bobsStrokeVersion = server.inject([partialUpdateOf([bobsStroke], 9)]);
    brushAt(position);
    await context.api.tracing.save();
    // Fetched after Bob's stroke, so the data contains it, and the journal has no entry of it.
    expect(await getValueAt(context, bobsStroke)).toBe(9);

    server.inject([
      {
        name: "invalidateUpdateActionsFromVersion",
        value: { actionTracingId: VOLUME_TRACING_ID, invalidatedVersion: bobsStrokeVersion },
      },
    ]);
    context.mocks.getUpdateActionLog.mockClear();
    Store.dispatch(setActiveCellAction(6n));
    brushAt(notInStroke);
    await context.api.tracing.save();

    // Bob's version was read to learn which buckets it touched.
    const readGroups = context.mocks.getUpdateActionLog.mock.calls.filter(
      ([, , oldest, newest]) => oldest === bobsStrokeVersion && newest === bobsStrokeVersion,
    );
    expect(readGroups.length).toBe(1);
    await vi.waitFor(async () => expect(await getValueAt(context, bobsStroke)).toBe(0));
    expect(await getValueAt(context, position)).toBe(5);
    expect(await getValueAt(context, notInStroke)).toBe(6);
  });
});

// The core scenarios once more, for each state the bucket the tests paint in can be in when the
// stroke is made: loaded; requested, with the response arriving late (it reflects the version the
// request read, from before the stroke); and missing on the backend (never written).
describe.each(["loaded", "fetched late", "missing"] as const)(
  "Volume undo/redo in live collaboration (bucket %s)",
  (bucketState) => {
    const previousAllowFlag = WkDevFlags.liveCollaboration.allowCollaborativeVolumeAnnotation;
    let server: FakeTracingstore;
    // Resolves once the bucket is loaded (see releaseLateResponse).
    let initialRequest: Promise<unknown>;

    beforeEach<WebknossosTestContext>(async (context) => {
      WkDevFlags.liveCollaboration.allowCollaborativeVolumeAnnotation = true;
      server = await setup(context, { loadBucket: false });
      if (bucketState === "missing") server.reportsUnwrittenBucketsAsMissing = true;
      if (bucketState === "fetched late") server.holdBucketResponses();
      initialRequest = getValueAt(context, position);
      if (bucketState === "fetched late") {
        await vi.waitFor(() => expect(server.heldResponseCount).toBeGreaterThan(0));
      } else {
        await initialRequest;
      }
      const cube = Model.getCubeByLayerName(VOLUME_TRACING_ID);
      const bucket = cube.getBucket(cube.positionToZoomedAddress(position, null, 0));
      if (bucket.type !== "data") throw new Error("The bucket should be in the cube.");
      const isInState = {
        loaded: bucket.isLoaded(),
        "fetched late": bucket.isRequested(),
        missing: bucket.isMissing(),
      }[bucketState];
      expect(isInState).toBe(true);
    });

    afterEach<WebknossosTestContext>(async (context) => {
      WkDevFlags.liveCollaboration.allowCollaborativeVolumeAnnotation = previousAllowFlag;
      expect(server.errors).toEqual([]);
      expect(hasRootSagaCrashed()).toBe(false);
      context.tearDownPullQueues();
    });

    // For "fetched late": the response to the request from before the stroke arrives now.
    async function releaseLateResponse() {
      server.releaseBucketResponses();
      await initialRequest;
    }

    it<WebknossosTestContext>("undoes and redoes a saved stroke, keeping another user's later edit", async (context) => {
      brushAt(position);
      expect(peekValueAt(position)).toBe(5);
      await context.api.tracing.save();
      server.inject([partialUpdateOf([alsoInStroke, notInStroke], 7)]);

      await dispatchUndoAsync(Store.dispatch);
      expect(peekValueAt(position)).toBe(0);
      await context.api.tracing.save();
      await releaseLateResponse();
      expect(await getValueAt(context, position)).toBe(0);
      expect(await getValueAt(context, alsoInStroke)).toBe(7);
      expect(await getValueAt(context, notInStroke)).toBe(7);

      await dispatchRedoAsync(Store.dispatch);
      expect(peekValueAt(position)).toBe(5);
      expect(peekValueAt(alsoInStroke)).toBe(7);
      await context.api.tracing.save();
      expect(await getValueAt(context, position)).toBe(5);
      expect(await getValueAt(context, alsoInStroke)).toBe(7);
      expect(await getValueAt(context, notInStroke)).toBe(7);
    });

    it<WebknossosTestContext>("undoes and redoes an unsaved stroke", async (context) => {
      brushAt(position);
      await dispatchUndoAsync(Store.dispatch);
      expect(peekValueAt(position)).toBe(0);
      await context.api.tracing.save();
      await releaseLateResponse();
      expect(await getValueAt(context, position)).toBe(0);

      await dispatchRedoAsync(Store.dispatch);
      expect(peekValueAt(position)).toBe(5);
      await context.api.tracing.save();
      expect(await getValueAt(context, position)).toBe(5);
      expect(await getValueAt(context, notInStroke)).toBe(0);
    });

    it<WebknossosTestContext>("refolds another user's undone stroke, keeping the own one", async (context) => {
      const bobsStroke: Vector3 = [50, 40, 43];
      const bobsStrokeVersion = server.inject([partialUpdateOf([bobsStroke, alsoInStroke], 9)]);
      brushAt(position);
      await context.api.tracing.save();
      // The own stroke came later, so it wins where both wrote.
      expect(peekValueAt(alsoInStroke)).toBe(5);
      expect(peekValueAt(bobsStroke)).toBe(9);

      server.inject([
        {
          name: "invalidateUpdateActionsFromVersion",
          value: { actionTracingId: VOLUME_TRACING_ID, invalidatedVersion: bobsStrokeVersion },
        },
      ]);
      Store.dispatch(setActiveCellAction(6n));
      brushAt(notInStroke);
      await context.api.tracing.save();
      expect(peekValueAt(bobsStroke)).toBe(0);
      await releaseLateResponse();
      expect(Store.getState().annotation.isUpdatingCurrentlyAllowed).toBe(true);
      expect(await getValueAt(context, bobsStroke)).toBe(0);
      expect(await getValueAt(context, position)).toBe(5);
      expect(await getValueAt(context, alsoInStroke)).toBe(5);
      expect(await getValueAt(context, notInStroke)).toBe(6);
    });
  },
);
