import ErrorHandling from "libs/error_handling";
import Toast from "libs/toast";
import { sleep } from "libs/utils";
import isEqual from "lodash-es/isEqual";
import {
  setupWebknossosForTestingWithRestrictions,
  type WebknossosTestContext,
} from "test/helpers/apiHelpers";
import type { APIUpdateActionBatch } from "types/api_types";
import { WkDevFlags } from "viewer/api/wk_dev";
import constants, { OrthoViews, type Vector3 } from "viewer/constants";
import { AnnotationTool } from "viewer/model/accessors/tool_accessor";
import { setPositionAction } from "viewer/model/actions/flycam_actions";
import {
  dispatchRedoAsync,
  dispatchUndoAsync,
  saveNowAction,
} from "viewer/model/actions/save_actions";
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
import type { ServerUpdateAction } from "viewer/model/sagas/volume/update_actions";
import {
  applyRun,
  decodeBucketDiffBase64,
  encodeBucketDiffBase64,
} from "viewer/model/volumetracing/core/bucket_diff";
import { Store } from "viewer/singletons";
import type { SaveQueueEntry } from "viewer/store";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// The undo saga tells volume edits apart by their save queue transaction, so these need
// distinct ids (the global mock returns a constant one).
vi.mock("libs/uid_generator", () => {
  let nextUid = 0;
  return { getUid: () => `uid-${nextUid++}` };
});

// Undo and redo of volume edits in live collaboration: the frontend saves an invalidation
// (or revalidation) of the edit's version, and fetches the affected buckets again. A fake
// tracingstore folds the partial bucket updates it received, honoring these markers like the
// real one (see InvalidationRefoldPlanner), and serves bucket data at the requested version.

const VOLUME_TRACING_ID = "volumeTracingId";
const BOB = "bob-user-id";
const position: Vector3 = [40, 40, 43];
// Covered by a brush stroke at `position`, in the same mag-1 bucket.
const alsoInStroke: Vector3 = [42, 40, 43];
// Not covered by the stroke, in the same bucket.
const notInStroke: Vector3 = [60, 40, 43];

const bucketWidth = constants.BUCKET_WIDTH;
const flatIndexInBucket = ([x, y, z]: Vector3) =>
  (x % bucketWidth) + (y % bucketWidth) * bucketWidth + (z % bucketWidth) * bucketWidth ** 2;
const bucketOrigin = (voxel: Vector3): Vector3 =>
  voxel.map((coordinate) => Math.floor(coordinate / bucketWidth) * bucketWidth) as Vector3;

class FakeTracingstore {
  log: APIUpdateActionBatch[] = [];
  errors: string[] = [];

  constructor(
    public version: number,
    private receivedDataPerSaveRequest: SaveQueueEntry[][],
  ) {}

  // Rejects requests with undo/redo markers, like the real one does for invalid ones.
  rejectMarkers = false;
  // HTTP statuses that the next requests with undo/redo markers fail with, e.g. due to an outage.
  markerRequestFailures: number[] = [];

  sendSaveRequestWithToken = async (_url: string, payload: { data: SaveQueueEntry[] }) => {
    this.receivedDataPerSaveRequest.push(payload.data);
    const isMarker = (action: { name: string }) =>
      action.name === "invalidateUpdateActionsFromVersion" ||
      action.name === "revalidateUpdateActionsFromVersion";
    const markerCount = payload.data.flatMap((entry) => entry.actions).filter(isMarker).length;
    const actionCount = payload.data.flatMap((entry) => entry.actions).length;
    if (markerCount > 0 && markerCount < actionCount) {
      this.errors.push("Markers were sent together with other actions.");
    }
    const failureStatus = markerCount > 0 ? this.markerRequestFailures.shift() : undefined;
    if (failureStatus != null) {
      // Retry right away instead of after the save queue's retry delay.
      setTimeout(() => Store.dispatch(saveNowAction()), 0);
      throw Object.assign(new Error("Save request failed"), { status: failureStatus });
    }
    if (markerCount > 0 && this.rejectMarkers) {
      throw Object.assign(new Error("Unprocessable Entity"), { status: 422 });
    }
    for (const entry of payload.data) {
      const actions = entry.actions.map(
        (action) =>
          ({
            ...action,
            value: { ...action.value, actionTimestamp: 0, actionAuthorId: entry.authorId },
          }) as ServerUpdateAction,
      );
      this.append(entry.version, actions);
    }
  };

  // Another user saves a version.
  inject(actions: Array<{ name: string; value: object }>, authorId: string = BOB) {
    this.append(
      this.version + 1,
      actions.map(
        (action) =>
          ({
            ...action,
            value: { ...action.value, actionTimestamp: 0, actionAuthorId: authorId },
          }) as unknown as ServerUpdateAction,
      ),
    );
    return this.version;
  }

  private append(version: number, actions: ServerUpdateAction[]) {
    if (version === this.version + 1) {
      this.log.push({ version, value: actions });
      this.version = version;
    } else if (version === this.version && this.log.length > 0) {
      // A transaction split into several save queue entries.
      this.log.at(-1)!.value.push(...actions);
    } else {
      this.errors.push(`Received version ${version}, but the newest version is ${this.version}.`);
    }
  }

  // Called before the update action log is read, e.g. to let another user save in between.
  beforeReadingLog: (() => void) | null = null;

  getUpdateActionLog = async (
    _tracingStoreUrl: string,
    _annotationId: string,
    oldestVersion?: number,
    newestVersion?: number,
    _truncate: boolean = false,
    sortAscending: boolean = false,
  ) => {
    this.beforeReadingLog?.();
    const batches = this.log.filter(
      ({ version }) =>
        (oldestVersion == null || version >= oldestVersion) &&
        (newestVersion == null || version <= newestVersion),
    );
    return { ok: true as const, value: sortAscending ? batches : batches.toReversed() };
  };

  // The versions whose updateBucketPartial actions are skipped at `version`: those whose last
  // marker up to it is an invalidation.
  private invalidVersionsAt(version: number): Set<number> {
    const lastMarkerInvalidates = new Map<number, boolean>();
    for (const batch of this.log) {
      if (batch.version > version) break;
      for (const action of batch.value) {
        if (action.name === "invalidateUpdateActionsFromVersion") {
          lastMarkerInvalidates.set(action.value.invalidatedVersion, true);
        } else if (action.name === "revalidateUpdateActionsFromVersion") {
          lastMarkerInvalidates.set(action.value.revalidatedVersion, false);
        }
      }
    }
    return new Set(
      [...lastMarkerInvalidates].filter(([, invalidates]) => invalidates).map(([v]) => v),
    );
  }

  private bucketContent(bucketPosition: Vector3, mag: Vector3, version: number): Uint16Array {
    const data = new Uint16Array(bucketWidth ** 3);
    const invalidVersions = this.invalidVersionsAt(version);
    for (const batch of this.log) {
      if (batch.version > version) break;
      if (invalidVersions.has(batch.version)) continue;
      for (const action of batch.value) {
        if (
          action.name === "updateBucketPartial" &&
          isEqual(action.value.position, bucketPosition) &&
          isEqual(action.value.mag, mag)
        ) {
          for (const run of decodeBucketDiffBase64(action.value.voxelRunsBase64)) {
            applyRun(data, run);
          }
        }
      }
    }
    return data;
  }

  requestedVersions: Array<number | undefined> = [];

  getBuckets = async (
    url: string,
    payload: {
      data: Array<{ position: Vector3; mag: Vector3; version?: number }>;
    },
  ) => {
    await sleep(2);
    const isVolumeTracing = url.includes(VOLUME_TRACING_ID);
    const bytesPerVoxel = isVolumeTracing ? 2 : 1;
    const buffer = new Uint8Array(payload.data.length * bucketWidth ** 3 * bytesPerVoxel);
    if (isVolumeTracing) {
      payload.data.forEach(({ position: bucketPosition, mag, version }, index) => {
        this.requestedVersions.push(version);
        const content = this.bucketContent(bucketPosition, mag, version ?? this.version);
        buffer.set(new Uint8Array(content.buffer), index * content.byteLength);
      });
    }
    return {
      buffer: buffer.buffer,
      headers: {
        "empty-bucket-indices": "[]",
        "failure-bucket-indices": "[]",
        "missing-buckets": "[]",
      },
    };
  };
}

async function setup(context: WebknossosTestContext) {
  await setupWebknossosForTestingWithRestrictions(context, "Concurrent", true, false, "hybrid");
  const server = new FakeTracingstore(
    Store.getState().annotation.version,
    context.receivedDataPerSaveRequest,
  );
  vi.mocked(context.mocks.Request).sendJSONReceiveArraybufferWithHeaders.mockImplementation(
    server.getBuckets as any,
  );
  context.mocks.sendSaveRequestWithToken.mockImplementation(server.sendSaveRequestWithToken as any);
  context.mocks.getUpdateActionLog.mockImplementation(server.getUpdateActionLog);
  await context.api.data.reloadAllBuckets();
  Store.dispatch(updateUserSettingAction("brushSize", 10));
  Store.dispatch(setPositionAction(position));
  Store.dispatch(setToolAction(AnnotationTool.BRUSH));
  Store.dispatch(setActiveCellAction(5n));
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

  it<WebknossosTestContext>("undoes and redoes a stroke, keeping another user's later edit", async (context) => {
    brushAt(position);
    await context.api.tracing.save();
    const strokeVersion = versionOfStroke(context);
    expect(await getValueAt(context, position)).toBe(5);

    // Bob paints over part of the stroke, and next to it, afterwards.
    server.inject([partialUpdateOf([alsoInStroke, notInStroke], 7)]);

    const requestsBeforeUndo = context.receivedDataPerSaveRequest.length;
    await dispatchUndoAsync(Store.dispatch);
    expect(sentMarkers(context, requestsBeforeUndo)).toEqual([
      {
        name: "invalidateUpdateActionsFromVersion",
        value: { actionTracingId: VOLUME_TRACING_ID, invalidatedVersion: strokeVersion },
      },
    ]);
    expect(Store.getState().annotation.version).toBe(server.version);
    expect(await getValueAt(context, position)).toBe(0);
    expect(await getValueAt(context, alsoInStroke)).toBe(7);
    expect(await getValueAt(context, notInStroke)).toBe(7);

    const requestsBeforeRedo = context.receivedDataPerSaveRequest.length;
    await dispatchRedoAsync(Store.dispatch);
    expect(sentMarkers(context, requestsBeforeRedo)).toEqual([
      {
        name: "revalidateUpdateActionsFromVersion",
        value: { actionTracingId: VOLUME_TRACING_ID, revalidatedVersion: strokeVersion },
      },
    ]);
    expect(await getValueAt(context, position)).toBe(5);
    // Bob's edit came later, so it still wins where both wrote.
    expect(await getValueAt(context, alsoInStroke)).toBe(7);
    expect(await getValueAt(context, notInStroke)).toBe(7);

    // And once more.
    await dispatchUndoAsync(Store.dispatch);
    expect(await getValueAt(context, position)).toBe(0);
    expect(sentMarkers(context).map((marker) => marker.name)).toEqual([
      "invalidateUpdateActionsFromVersion",
      "revalidateUpdateActionsFromVersion",
      "invalidateUpdateActionsFromVersion",
    ]);
    // Every bucket request read a version, so none got data from before the undo.
    expect(server.requestedVersions.every((version) => version != null)).toBe(true);
  });

  it<WebknossosTestContext>("saves a stroke before undoing it, and undoes strokes in reverse order", async (context) => {
    brushAt(position);
    await context.api.tracing.save();
    const firstStrokeVersion = versionOfStroke(context);
    const requestsBeforeSecondStroke = context.receivedDataPerSaveRequest.length;
    Store.dispatch(setActiveCellAction(6n));
    brushAt(notInStroke);
    // The second stroke isn't saved yet.
    expect(await getValueAt(context, notInStroke)).toBe(6);

    await dispatchUndoAsync(Store.dispatch);
    const secondStrokeVersion = versionOfStroke(context, requestsBeforeSecondStroke);
    expect(secondStrokeVersion).toBeGreaterThan(firstStrokeVersion);
    expect(await getValueAt(context, notInStroke)).toBe(0);
    expect(await getValueAt(context, position)).toBe(5);

    await dispatchUndoAsync(Store.dispatch);
    expect(await getValueAt(context, position)).toBe(0);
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

    // Redo restores them in the original order.
    await dispatchRedoAsync(Store.dispatch);
    expect(await getValueAt(context, position)).toBe(5);
    expect(await getValueAt(context, notInStroke)).toBe(0);
    await dispatchRedoAsync(Store.dispatch);
    expect(await getValueAt(context, notInStroke)).toBe(6);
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

  it<WebknossosTestContext>("drops an undo the server rejects, and keeps saving", async (context) => {
    brushAt(position);
    await context.api.tracing.save();
    server.rejectMarkers = true;
    vi.mocked(Toast.warning).mockClear();
    vi.mocked(ErrorHandling.notifyWithPrefix).mockClear();

    await dispatchUndoAsync(Store.dispatch);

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

  it<WebknossosTestContext>("refetches the buckets of another user's undone stroke, keeping own unsaved edits", async (context) => {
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
    await context.api.tracing.save();

    expect(Store.getState().annotation.isUpdatingCurrentlyAllowed).toBe(true);
    expect(await getValueAt(context, bobsStroke)).toBe(0);
    // The own edits stay: the saved one from before, and the one that was unsaved.
    expect(await getValueAt(context, position)).toBe(5);
    expect(await getValueAt(context, notInStroke)).toBe(6);
  });
});
