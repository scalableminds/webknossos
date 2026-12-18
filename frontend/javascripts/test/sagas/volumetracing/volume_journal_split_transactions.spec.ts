import {
  setupWebknossosForTestingWithRestrictions,
  type WebknossosTestContext,
} from "test/helpers/apiHelpers";
import {
  type FakeTracingstore,
  installFakeTracingstore,
  VOLUME_TRACING_ID,
} from "test/helpers/fake_tracingstore";
import { WkDevFlags } from "viewer/api/wk_dev";
import { OrthoViews, type Vector3 } from "viewer/constants";
import { AnnotationTool } from "viewer/model/accessors/tool_accessor";
import { setPositionAction } from "viewer/model/actions/flycam_actions";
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
import { Model, Store } from "viewer/singletons";
import type { SaveQueueEntry } from "viewer/store";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// Every update action gets a save queue entry, and every entry a request of its own. So a
// transaction with several actions is split into several entries, which are sent one by one.
// The tracingstore stores them only once the last one arrives.
vi.mock("viewer/model/sagas/saving/save_saga_constants", async (importOriginal) => ({
  ...(await importOriginal<typeof import("viewer/model/sagas/saving/save_saga_constants")>()),
  MAXIMUM_ACTION_COUNT_PER_BATCH: 1,
  MAXIMUM_ACTION_COUNT_PER_SAVE: 1,
}));

const position: Vector3 = [40, 40, 43];

function brushAt(brushPosition: Vector3) {
  Store.dispatch(startEditingAction(brushPosition, OrthoViews.PLANE_XY));
  Store.dispatch(addToContourListAction(brushPosition));
  Store.dispatch(finishEditingAction());
  Store.dispatch(resetContourAction());
}

const getValueAt = (context: WebknossosTestContext, voxel: Vector3) =>
  context.api.data.getDataValue(VOLUME_TRACING_ID, voxel);

const peekValueAt = (voxel: Vector3) =>
  Number(Model.getCubeByLayerName(VOLUME_TRACING_ID).getDataValue(voxel, null, null, 0));

const isLastGroupOfSplitStroke = (entry: SaveQueueEntry) =>
  entry.transactionGroupCount > 1 &&
  entry.transactionGroupIndex === entry.transactionGroupCount - 1 &&
  entry.actions.some((action) => action.name === "updateBucketPartial");

describe("Volume journal with transactions split into several save requests", () => {
  const previousAllowFlag = WkDevFlags.liveCollaboration.allowCollaborativeVolumeAnnotation;
  let server: FakeTracingstore;

  beforeEach<WebknossosTestContext>(async (context) => {
    WkDevFlags.liveCollaboration.allowCollaborativeVolumeAnnotation = true;
    await setupWebknossosForTestingWithRestrictions(context, "Concurrent", true, false, "hybrid");
    server = installFakeTracingstore(context);
    await context.api.data.reloadAllBuckets();
    Store.dispatch(updateUserSettingAction("brushSize", 10));
    Store.dispatch(setPositionAction(position));
    Store.dispatch(setToolAction(AnnotationTool.BRUSH));
    Store.dispatch(setActiveCellAction(5n));
    await getValueAt(context, position);
  });

  afterEach<WebknossosTestContext>(async (context) => {
    WkDevFlags.liveCollaboration.allowCollaborativeVolumeAnnotation = previousAllowFlag;
    expect(server.errors).toEqual([]);
    expect(hasRootSagaCrashed()).toBe(false);
    context.tearDownPullQueues();
  });

  it<WebknossosTestContext>("keeps a stroke whose bucket is fetched before its transaction is stored", async (context) => {
    const cube = Model.getCubeByLayerName(VOLUME_TRACING_ID);
    const address = cube.positionToZoomedAddress(position, null, 0);
    let valueWhileStaged: number | null = null;
    server.beforeSaving = async (entries) => {
      if (!entries.some(isLastGroupOfSplitStroke)) return;
      // The stroke's other groups are saved, but the tracingstore didn't store any of them yet.
      // A fetch of the stroke's bucket (e.g., one that was evicted) gets data without it.
      cube.refetchBuckets([address]);
      const bucket = cube.getBucket(address);
      if (bucket.type === "data") await bucket.ensureLoaded();
      valueWhileStaged = peekValueAt(position);
    };

    brushAt(position);
    await context.api.tracing.save();

    expect(valueWhileStaged).toBe(5);
    expect(await getValueAt(context, position)).toBe(5);
    // The stroke was really split.
    expect(
      context.receivedDataPerSaveRequest.filter((entries) =>
        entries.some((entry) => entry.actions.some((a) => a.name === "updateBucketPartial")),
      ).length,
    ).toBeGreaterThan(1);
  });

  it<WebknossosTestContext>("keeps a stroke whose bucket is fetched before its transaction is stored, but received after", async (context) => {
    const cube = Model.getCubeByLayerName(VOLUME_TRACING_ID);
    const address = cube.positionToZoomedAddress(position, null, 0);
    let requestedVersion: number | undefined;
    server.beforeSaving = async (entries) => {
      if (!entries.some(isLastGroupOfSplitStroke)) return;
      // As above, but the response only arrives once the whole transaction is saved.
      server.holdBucketResponses();
      const requestCount = server.requestedBuckets.length;
      cube.refetchBuckets([address]);
      await vi.waitFor(() => expect(server.requestedBuckets.length).toBeGreaterThan(requestCount));
      requestedVersion = server.requestedBuckets.at(-1)?.version;
    };

    brushAt(position);
    await context.api.tracing.save();
    server.releaseBucketResponses();
    const bucket = cube.getBucket(address);
    if (bucket.type === "data") await bucket.ensureLoaded();

    expect(peekValueAt(position)).toBe(5);
    expect(await getValueAt(context, position)).toBe(5);
    // The data was read at the version before the stroke's, which the tracingstore had stored.
    expect(requestedVersion).toBe(server.version - 1);
  });
});
