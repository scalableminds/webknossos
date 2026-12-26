import { sleep } from "libs/utils";
import isEqual from "lodash-es/isEqual";
import {
  createBucketResponseFunction,
  setupWebknossosForTesting,
  setupWebknossosForTestingWithRestrictions,
  type WebknossosTestContext,
} from "test/helpers/apiHelpers";
import { installFakeTracingstore } from "test/helpers/fake_tracingstore";
import type { AnnotationCollaborationMode } from "types/api_types";
import { WkDevFlags } from "viewer/api/wk_dev";
import {
  ContourModeEnum,
  FillModeEnum,
  OrthoViews,
  OverwriteModeEnum,
  type Vector3,
} from "viewer/constants";
import { getDisabledInfoForTools } from "viewer/model/accessors/disabled_tool_accessor";
import { AnnotationTool, VolumeTools } from "viewer/model/accessors/tool_accessor";
import { setCollaborationModeAction } from "viewer/model/actions/annotation_actions";
import { setLayerTransformsAction } from "viewer/model/actions/dataset_actions";
import { setPositionAction, setZoomStepAction } from "viewer/model/actions/flycam_actions";
import { dispatchUndoAsync } from "viewer/model/actions/save_actions";
import { updateUserSettingAction } from "viewer/model/actions/settings_actions";
import { setToolAction } from "viewer/model/actions/ui_actions";
import {
  addToContourListAction,
  dispatchFloodfillAsync,
  finishEditingAction,
  resetContourAction,
  setActiveCellAction,
  setContourTracingModeAction,
  startEditingAction,
} from "viewer/model/actions/volumetracing_actions";
import { hasRootSagaCrashed } from "viewer/model/sagas/root_saga";
import { decodeBucketDiff, voxelOffsetOf } from "viewer/model/volumetracing/core";
import { Model, Store } from "viewer/singletons";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// The volume journal tells edits apart by their save queue transaction, so these need distinct
// ids (the global mock returns a constant one).
vi.mock("libs/uid_generator", () => {
  let nextUid = 0;
  return { getUid: () => `uid-${nextUid++}` };
});

// Volume edits are saved as partial bucket updates in live collaboration, and as whole
// buckets otherwise (see getVolumeSaveMode). In live collaboration, undo invalidates the
// edit's version (see volume_undo_live_collaboration.spec.ts).

const VOLUME_TRACING_ID = "volumeTracingId";
const position: Vector3 = [40, 40, 43];

async function setup(
  context: WebknossosTestContext,
  mode: AnnotationCollaborationMode,
  { withoutMag1 = false } = {},
) {
  if (withoutMag1) {
    // As setupWebknossosForTestingWithRestrictions, but the volume layer starts at mag 2.
    await setupWebknossosForTesting(context, "hybrid", (data) => ({
      ...data,
      annotation: {
        ...data.annotation,
        restrictions: { ...data.annotation.restrictions, allowUpdate: true, allowSave: true },
        collaborationMode: mode,
      },
      tracings: data.tracings.map((tracing) =>
        tracing.typ === "Volume"
          ? { ...tracing, mags: tracing.mags?.filter((mag) => mag.x !== 1) }
          : tracing,
      ),
    }));
  } else {
    await setupWebknossosForTestingWithRestrictions(context, mode, true, false, "hybrid");
  }
  if (mode === "Concurrent") {
    // Folds the saved partial updates, so that buckets fetched after a save contain them.
    installFakeTracingstore(context);
  } else {
    vi.mocked(context.mocks.Request).sendJSONReceiveArraybufferWithHeaders.mockImplementation(
      createBucketResponseFunction({ [VOLUME_TRACING_ID]: "uint16", color: "uint8" }, 0, 0),
    );
  }
  await context.api.data.reloadAllBuckets();
  Store.dispatch(updateUserSettingAction("brushSize", 10));
  Store.dispatch(setPositionAction(position));
  Store.dispatch(setToolAction(AnnotationTool.BRUSH));
  Store.dispatch(setActiveCellAction(5n));
}

function brushAt(brushPosition: Vector3) {
  Store.dispatch(startEditingAction(brushPosition, OrthoViews.PLANE_XY));
  Store.dispatch(addToContourListAction(brushPosition));
  // As handleEndForDrawOrErase does.
  Store.dispatch(finishEditingAction());
  Store.dispatch(resetContourAction());
}

// Traces a stroke through the given points, as the trace tool's mouse handlers do: the
// start point is added to the contour, too (see handleDrawStart).
function traceAlong(points: Vector3[]) {
  Store.dispatch(startEditingAction(points[0], OrthoViews.PLANE_XY));
  for (const point of points) Store.dispatch(addToContourListAction(point));
  Store.dispatch(finishEditingAction());
  Store.dispatch(resetContourAction());
}

// Traces the outline of a square around `center`, back to its start.
function traceSquareAround(center: Vector3, halfWidth: number) {
  const [x, y, z] = center;
  traceAlong([
    [x - halfWidth, y - halfWidth, z],
    [x + halfWidth, y - halfWidth, z],
    [x + halfWidth, y + halfWidth, z],
    [x - halfWidth, y + halfWidth, z],
    [x - halfWidth, y - halfWidth, z],
  ]);
}

// The names of the bucket actions in the save requests from `fromRequest` on.
function sentBucketActionNames(context: WebknossosTestContext, fromRequest = 0): string[] {
  return context.receivedDataPerSaveRequest
    .slice(fromRequest)
    .flatMap((entries) => entries.flatMap((entry) => entry.actions))
    .map((action) => action.name)
    .filter((name) => name === "updateBucket" || name === "updateBucketPartial");
}

// The updateBucketPartial actions in all save requests.
function sentPartialBucketUpdates(
  context: WebknossosTestContext,
): Array<{ position: Vector3; mag: Vector3; voxelRunsBase64: string }> {
  return context.receivedDataPerSaveRequest
    .flatMap((entries) => entries.flatMap((entry) => entry.actions))
    .filter((action) => action.name === "updateBucketPartial")
    .map((action) => action.value as { position: Vector3; mag: Vector3; voxelRunsBase64: string });
}

// Decodes the partial updates sent for the mag-1 bucket that contains `voxel`: the
// written voxels (bucket-local, as "x,y,z") and the values they were written with.
function sentVoxelsInBucketOf(
  context: WebknossosTestContext,
  voxel: Vector3,
): { voxels: Set<string>; values: Set<bigint> } {
  const bucketOrigin = voxel.map((coordinate) => Math.floor(coordinate / 32) * 32);
  const voxels = new Set<string>();
  const values = new Set<bigint>();
  for (const update of sentPartialBucketUpdates(context)) {
    if (!isEqual(update.mag, [1, 1, 1]) || !isEqual(update.position, bucketOrigin)) continue;
    const bytes = Uint8Array.from(atob(update.voxelRunsBase64), (char) => char.charCodeAt(0));
    for (const run of decodeBucketDiff(bytes)) {
      values.add(run.value);
      for (let index = run.start; index < run.start + run.length; index++) {
        voxels.add(voxelOffsetOf(index).join(","));
      }
    }
  }
  return { voxels, values };
}

/**
 * Returns the voxels of the loaded mag-1 bucket that contains `voxel` which hold `value`,
 * in the format of sentVoxelsInBucketOf.
 */
function localVoxelsWithValueInBucketOf(voxel: Vector3, value: number): Set<string> {
  const { cube } = Model.getSegmentationTracingLayer(VOLUME_TRACING_ID);
  const [x, y, z] = voxel.map((coordinate) => Math.floor(coordinate / 32));
  const bucket = cube.getBucket([x, y, z, 0]);
  if (bucket.type !== "data") throw new Error(`The bucket of ${voxel} doesn't exist.`);
  const data = bucket.getData();
  const voxels = new Set<string>();
  for (let index = 0; index < data.length; index++) {
    if (Number(data[index]) === value) voxels.add(voxelOffsetOf(index).join(","));
  }
  return voxels;
}

const bucketLocalKey = (voxel: Vector3) => voxel.map((coordinate) => coordinate % 32).join(",");

async function waitUntilNoOperationIsRunning() {
  await sleep(0);
  while (Store.getState().operationContext.activeOperations.length > 0) {
    await sleep(5);
  }
}

const getValueAt = (context: WebknossosTestContext, voxel: Vector3) =>
  context.api.data.getDataValue(VOLUME_TRACING_ID, voxel);
const getValue = (context: WebknossosTestContext) => getValueAt(context, position);
// Off-center within the square that the trace tests trace around `position`, and beyond it.
const insideTraceSquare: Vector3 = [46, 34, 43];
const outsideTraceSquare: Vector3 = [52, 40, 43];

describe("Volume save mode", () => {
  const previousAllowFlag = WkDevFlags.liveCollaboration.allowCollaborativeVolumeAnnotation;
  beforeEach(() => {
    WkDevFlags.liveCollaboration.allowCollaborativeVolumeAnnotation = true;
  });

  afterEach<WebknossosTestContext>(async (context) => {
    WkDevFlags.liveCollaboration.allowCollaborativeVolumeAnnotation = previousAllowFlag;
    expect(hasRootSagaCrashed()).toBe(false);
    context.tearDownPullQueues();
  });

  it<WebknossosTestContext>("saves brush strokes as whole buckets and allows undo outside of live collaboration", async (context) => {
    await setup(context, "OwnerOnly");
    brushAt(position);
    await context.api.tracing.save();

    const names = sentBucketActionNames(context);
    expect(names).toContain("updateBucket");
    expect(names).not.toContain("updateBucketPartial");

    expect(await getValue(context)).toBe(5);
    await dispatchUndoAsync(Store.dispatch);
    expect(await getValue(context)).toBe(0);
  });

  it<WebknossosTestContext>("saves brush strokes as partial updates in live collaboration, and undoes them by invalidating their version", async (context) => {
    await setup(context, "Concurrent");
    brushAt(position);
    await context.api.tracing.save();

    const names = sentBucketActionNames(context);
    expect(names).toContain("updateBucketPartial");
    expect(names).not.toContain("updateBucket");

    // No bucket is left dirty, so that none is kept from being evicted forever.
    const { cube } = Model.getSegmentationTracingLayer(VOLUME_TRACING_ID);
    expect(cube.buckets.filter((bucket) => bucket.fullBucketSaveState.dirty)).toEqual([]);

    const strokeVersions = context.receivedDataPerSaveRequest
      .flat()
      .filter((entry) => entry.actions.some((action) => action.name === "updateBucketPartial"))
      .map((entry) => entry.version);
    expect(new Set(strokeVersions).size).toBe(1);
    const requestsBeforeUndo = context.receivedDataPerSaveRequest.length;
    await dispatchUndoAsync(Store.dispatch);
    // The marker is saved with the next save.
    await context.api.tracing.save();
    const sentAfterUndo = context.receivedDataPerSaveRequest
      .slice(requestsBeforeUndo)
      .flatMap((entries) => entries.flatMap((entry) => entry.actions));
    expect(sentAfterUndo).toEqual([
      {
        name: "invalidateUpdateActionsFromVersion",
        value: { actionTracingId: VOLUME_TRACING_ID, invalidatedVersion: strokeVersions[0] },
      },
    ]);
  });

  it<WebknossosTestContext>("doesn't send partial updates for mags the layer doesn't have", async (context) => {
    // Mag propagation runs over the dense mags, which include mag 1 here.
    await setup(context, "Concurrent", { withoutMag1: true });
    brushAt(position);
    await context.api.tracing.save();

    const sent = sentPartialBucketUpdates(context);
    expect(sent.length).toBeGreaterThan(0);
    for (const { mag } of sent) expect(mag).not.toEqual([1, 1, 1]);
  });

  it<WebknossosTestContext>("doesn't send partial updates for buckets outside of the layer", async (context) => {
    await setup(context, "Concurrent");
    // The layer starts at the origin, so the brush reaches beyond it.
    // can we do 0, 0, 0 and explain that this would cover negative coords when
    // the code wouldn’t exclude out-of-layer-bounds buckets?
    brushAt([2, 2, 43]);
    await context.api.tracing.save();

    const sent = sentPartialBucketUpdates(context);
    expect(sent.length).toBeGreaterThan(0);
    for (const { position: bucketPosition } of sent) {
      expect(Math.min(...bucketPosition)).toBeGreaterThanOrEqual(0);
    }
  });

  it<WebknossosTestContext>("sends a stroke on a rotated layer as partial updates in the run order of the layer's plane", async (context) => {
    await setup(context, "Concurrent");
    // Rotates the layer by 90° around the y axis through `position`: the rendered z is
    // position[0] + position[2] - x. So, the rendered XY plane is a YZ plane of the layer.
    const [centerX, , centerZ] = position;
    Store.dispatch(
      setLayerTransformsAction(VOLUME_TRACING_ID, [
        {
          type: "affine",
          matrix: [
            [0, 0, 1, centerX - centerZ],
            [0, 1, 0, 0],
            [-1, 0, 0, centerX + centerZ],
            [0, 0, 0, 1],
          ],
        },
      ]),
    );
    // Sets a zoom step at which the brush paints at mag 1. The voxels of a coarser mag are
    // more than one mag-1 voxel thick along x.
    Store.dispatch(setZoomStepAction(1));
    brushAt(position);
    await context.api.tracing.save();

    const sent = sentPartialBucketUpdates(context);
    expect(sent.length).toBeGreaterThan(0);
    for (const { voxelRunsBase64 } of sent) {
      // Expects the run order y, z, x, whose two fastest axes span the layer's YZ plane.
      expect(atob(voxelRunsBase64).charCodeAt(1)).toBe(1);
    }
    // The other users receive exactly what the stroke painted: a slice of the layer at x = 40.
    const { voxels, values } = sentVoxelsInBucketOf(context, position);
    expect(values).toEqual(new Set([5n]));
    expect(voxels).toEqual(localVoxelsWithValueInBucketOf(position, 5));
    const offsets = [...voxels].map((key) => key.split(",").map(Number));
    expect(new Set(offsets.map(([x]) => x))).toEqual(new Set([position[0] % 32]));
    expect(new Set(offsets.map(([, y]) => y)).size).toBeGreaterThan(1);
    expect(new Set(offsets.map(([, , z]) => z)).size).toBeGreaterThan(1);
  });

  it<WebknossosTestContext>("saves flood fills as partial updates in live collaboration", async (context) => {
    await setup(context, "Concurrent");
    brushAt(position);
    await context.api.tracing.save();
    const requestsBeforeFill = context.receivedDataPerSaveRequest.length;

    Store.dispatch(setActiveCellAction(3n));
    Store.dispatch(updateUserSettingAction("fillMode", FillModeEnum._3D));
    await dispatchFloodfillAsync(Store.dispatch, position, OrthoViews.PLANE_XY);
    await context.api.tracing.save();

    expect(await getValue(context)).toBe(3);
    const names = sentBucketActionNames(context, requestsBeforeFill);
    expect(names).toContain("updateBucketPartial");
    expect(names).not.toContain("updateBucket");
  });

  it<WebknossosTestContext>("allows the volume tools in live collaboration", async (context) => {
    await setup(context, "Concurrent");
    const disabledInfo = getDisabledInfoForTools(Store.getState());
    const isDisabledForLiveCollaboration = (tool: AnnotationTool) =>
      disabledInfo[tool.id].explanation.includes("simultaneous editing");

    for (const tool of VolumeTools) {
      expect(isDisabledForLiveCollaboration(tool), tool.id).toBe(false);
    }
    expect(isDisabledForLiveCollaboration(AnnotationTool.SKELETON)).toBe(true);

    WkDevFlags.liveCollaboration.allowCollaborativeVolumeAnnotation = false;
    // getDisabledInfoForTools is memoized on the state.
    Store.dispatch(updateUserSettingAction("brushSize", 11));
    const disabledInfoWithoutFlag = getDisabledInfoForTools(Store.getState());
    expect(disabledInfoWithoutFlag[AnnotationTool.BRUSH.id].isDisabled).toBe(true);
  });

  it<WebknossosTestContext>("saves traced areas as partial updates in live collaboration", async (context) => {
    await setup(context, "Concurrent");
    Store.dispatch(setToolAction(AnnotationTool.TRACE));
    traceSquareAround(position, 8);
    await context.api.tracing.save();

    expect(await getValue(context)).toBe(5);
    expect(await getValueAt(context, insideTraceSquare)).toBe(5);
    expect(await getValueAt(context, outsideTraceSquare)).toBe(0);
    const names = sentBucketActionNames(context);
    expect(names).toContain("updateBucketPartial");
    expect(names).not.toContain("updateBucket");
    // The three voxels share a mag-1 bucket.
    const { voxels, values } = sentVoxelsInBucketOf(context, position);
    expect(voxels.has(bucketLocalKey(position))).toBe(true);
    expect(voxels.has(bucketLocalKey(insideTraceSquare))).toBe(true);
    expect(voxels.has(bucketLocalKey(outsideTraceSquare))).toBe(false);
    expect([...values]).toEqual([5n]);
  });

  it<WebknossosTestContext>("fills the area of a trace that doesn't return to its start", async (context) => {
    await setup(context, "OwnerOnly");
    Store.dispatch(setToolAction(AnnotationTool.TRACE));
    // The first move jumps far from the start, and the stroke ends elsewhere, so that
    // only the closing line passes the start point.
    const [x, y, z] = position;
    traceAlong([
      [x - 20, y, z],
      [x, y - 15, z],
      [x + 15, y, z],
      [x, y + 15, z],
    ]);

    expect(await getValue(context)).toBe(5);
    expect(await getValueAt(context, [x - 10, y, z])).toBe(5);
    expect(await getValueAt(context, [x + 20, y, z])).toBe(0);
  });

  it<WebknossosTestContext>("saves areas erased with the trace tool as partial updates in live collaboration", async (context) => {
    await setup(context, "Concurrent");
    brushAt(position);
    context.api.data.labelVoxels([insideTraceSquare, outsideTraceSquare], 5n);
    await context.api.tracing.save();
    expect(await getValue(context)).toBe(5);
    const requestsBeforeErasing = context.receivedDataPerSaveRequest.length;

    Store.dispatch(setContourTracingModeAction(ContourModeEnum.DELETE));
    Store.dispatch(updateUserSettingAction("overwriteMode", OverwriteModeEnum.OVERWRITE_ALL));
    Store.dispatch(setToolAction(AnnotationTool.ERASE_TRACE));
    traceSquareAround(position, 8);
    await context.api.tracing.save();

    expect(await getValue(context)).toBe(0);
    expect(await getValueAt(context, insideTraceSquare)).toBe(0);
    expect(await getValueAt(context, outsideTraceSquare)).toBe(5);
    const names = sentBucketActionNames(context, requestsBeforeErasing);
    expect(names).toContain("updateBucketPartial");
    expect(names).not.toContain("updateBucket");
  });

  it<WebknossosTestContext>("saves labelVoxels as partial updates in live collaboration", async (context) => {
    await setup(context, "Concurrent");
    // The last voxel lies in the next bucket along x.
    const voxels: Vector3[] = [position, [41, 40, 43], [72, 40, 43]];
    context.api.data.labelVoxels(voxels, 7n);
    await context.api.tracing.save();

    for (const voxel of voxels) expect(await getValueAt(context, voxel)).toBe(7);
    const names = sentBucketActionNames(context);
    expect(names).toContain("updateBucketPartial");
    expect(names).not.toContain("updateBucket");
    // Exactly the labeled voxels were sent.
    expect(sentVoxelsInBucketOf(context, position)).toEqual({
      voxels: new Set([bucketLocalKey(position), bucketLocalKey([41, 40, 43])]),
      values: new Set([7n]),
    });
    expect(sentVoxelsInBucketOf(context, [72, 40, 43])).toEqual({
      voxels: new Set([bucketLocalKey([72, 40, 43])]),
      values: new Set([7n]),
    });
  });

  it<WebknossosTestContext>("saves labelVoxels as whole buckets outside of live collaboration", async (context) => {
    await setup(context, "OwnerOnly");
    context.api.data.labelVoxels([position], 7n);
    await context.api.tracing.save();

    expect(await getValue(context)).toBe(7);
    const names = sentBucketActionNames(context);
    expect(names).toContain("updateBucket");
    expect(names).not.toContain("updateBucketPartial");
  });

  it<WebknossosTestContext>("saves pending whole buckets before live collaboration starts and discards the undo history", async (context) => {
    await setup(context, "OwnerOnly");
    // The stroke's buckets are still in the push queue, which saves them debounced.
    brushAt(position);
    Store.dispatch(setCollaborationModeAction("Concurrent"));
    await waitUntilNoOperationIsRunning();

    const { pushQueue } = Model.getSegmentationTracingLayer(VOLUME_TRACING_ID);
    expect(pushQueue.stateSaved()).toBe(true);
    expect(sentBucketActionNames(context)).toContain("updateBucket");

    // From now on, strokes are saved as partial updates.
    const requestsBeforeStroke = context.receivedDataPerSaveRequest.length;
    Store.dispatch(setActiveCellAction(7n));
    brushAt(position);
    await context.api.tracing.save();
    const names = sentBucketActionNames(context, requestsBeforeStroke);
    expect(names).toContain("updateBucketPartial");
    expect(names).not.toContain("updateBucket");

    // Back outside of live collaboration, the earlier strokes cannot be undone. Several
    // undos, because the strokes' segment changes have undo entries of their own.
    Store.dispatch(setCollaborationModeAction("OwnerOnly"));
    for (let i = 0; i < 3; i++) {
      await dispatchUndoAsync(Store.dispatch);
    }
    expect(await getValue(context)).toBe(7);
  });
});
