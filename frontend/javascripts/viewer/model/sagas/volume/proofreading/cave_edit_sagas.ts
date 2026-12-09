import {
  type CaveEditPoint,
  type CaveEditResult,
  editCaveAgglomerates,
  getAgglomeratesForSegmentsFromDatastore,
  undoOrRedoCaveEdit,
} from "admin/rest_api";
import { V3 } from "libs/mjs";
import Toast from "libs/toast";
import { uniq } from "lodash-es";
import { call, put, spawn } from "typed-redux-saga";
import type { APIMetadataEntry } from "types/api_types";
import type { Vector3 } from "viewer/constants";
import { getActiveUnmappedSegmentId } from "viewer/model/accessors/volumetracing_accessor";
import type {
  MinCutAgglomerateWithPositionAction,
  ProofreadMergeAction,
  ToggleSegmentInPartitionAction,
  UndoOrRedoCaveEditAction,
} from "viewer/model/actions/proofread_actions";
import { setMappingDataAction } from "viewer/model/actions/settings_actions";
import {
  type SetActiveCellAction,
  setActiveCellAction,
} from "viewer/model/actions/volumetracing_actions";
import type { Saga } from "viewer/model/sagas/effect_generators";
import { select } from "viewer/model/sagas/effect_generators";
import type { Mapping, VolumeTracing } from "viewer/store";
import type { OperationContext } from "../../operation_context_saga";
import { subscribeToAnnotationMutexInLiveCollab } from "./backend_sync_helper_sagas";
import { reloadMeshWhileCaveBuildsIt } from "./cave_mesh_reload_saga";
import { markCaveAgglomeratesAsRetired } from "./cave_retired_agglomerates";
import {
  relabelAgglomeratesInMapping,
  remapAgglomeratesInMapping,
} from "./local_mapping_update_sagas";
import { getMappedIdAsBigInt, prepareSplitOrMerge } from "./preparation_sagas";
import type { AgglomerateChangeItem, IdInfoOpt, Preparation } from "./proofreading_types";
import { refreshProofreadingSegmentsAndMeshes } from "./segment_and_mesh_refresh_sagas";

/*
 * Proofreading a CAVE graph (an agglomerate mapping with the data format "pcg"). A merge or split is
 * sent to the graph through the datastore, with the user's own CAVE token, and changes the graph for
 * everyone who reads it, also outside of WEBKNOSSOS. No update action is stored for it: an annotation
 * version could not take a CAVE edit back.
 *
 * Every edit retires the agglomerate ids involved and creates new ones (a merge of A and B yields a
 * new C, a split of A yields two new ids). Afterwards, the local mapping, the segment items and the
 * meshes are moved to the new ids.
 *
 * The user's own edits of this session can be undone and redone through CAVE (Ctrl+Z / Ctrl+Y in
 * the proofreading tool). CAVE reverts exactly the edges of the edit, which the opposite edit can't
 * be relied on to do: a split after a wrong merge can be refused or cut in another place.
 */

// A point of a done edit: the supervoxel the edit was made at and the agglomerate it belonged to
// right before the edit.
type CaveEditPointWithAgglomerate = CaveEditPoint & { agglomerateId: bigint };

// One of the user's own edits of this session, by CAVE's operation id. The points' segments are the
// supervoxels the edit was made at (see pointsOfDoneEdit).
export type CaveHistoryEntry = {
  operationId: number;
  operation: "merge" | "split";
  points: CaveEditPoint[];
};

/*
 * The user's own edits of a CAVE graph in this session, for undo and redo. CAVE undoes and redoes
 * by the id of the original edit, also for a redo after an undo, and resolves such chains itself.
 * An entry is taken before the request and put back if CAVE refuses.
 */
export class CaveEditHistory {
  private undoStack: CaveHistoryEntry[] = [];
  private redoStack: CaveHistoryEntry[] = [];

  recordEdit(entry: CaveHistoryEntry): void {
    this.undoStack.push(entry);
    this.redoStack.length = 0;
  }

  take(direction: "undo" | "redo"): CaveHistoryEntry | undefined {
    return (direction === "undo" ? this.undoStack : this.redoStack).pop();
  }

  // After CAVE undid or redid the entry: it can be redone or undone next.
  finish(direction: "undo" | "redo", entry: CaveHistoryEntry): void {
    (direction === "undo" ? this.redoStack : this.undoStack).push(entry);
  }

  // After CAVE refused: the entry is the next one to undo or redo again.
  restore(direction: "undo" | "redo", entry: CaveHistoryEntry): void {
    (direction === "undo" ? this.undoStack : this.redoStack).push(entry);
  }
}

const historyByTracingId = new Map<string, CaveEditHistory>();

function getHistory(tracingId: string): CaveEditHistory {
  let history = historyByTracingId.get(tracingId);
  if (history == null) {
    history = new CaveEditHistory();
    historyByTracingId.set(tracingId, history);
  }
  return history;
}

const missingPositionMessage = (operation: string) =>
  `To ${operation} in a CAVE graph, select the segments in a data viewport (not in the 3D viewport).`;

export function* performCaveEdit(
  operation: "merge" | "split",
  preparation: Preparation,
  sourceInfo: IdInfoOpt,
  targetInfo: IdInfoOpt,
  ctx: OperationContext,
): Saga<boolean> {
  if (sourceInfo.position == null || targetInfo.position == null) {
    // The 3D viewport doesn't provide the positions, and looking them up fails on the large
    // chunks of CAVE graphs.
    Toast.warning(missingPositionMessage(operation));
    return false;
  }
  return yield* call(
    sendCaveEdit,
    operation,
    preparation,
    [{ segmentId: sourceInfo.unmappedId, position: sourceInfo.position }],
    [{ segmentId: targetInfo.unmappedId, position: targetInfo.position }],
    ctx,
  );
}

/*
 * Where segments were clicked, by segment id: when they were added to a partition of the partitioned
 * min-cut, or selected as the active segment in the 3D viewport. Neither keeps a position otherwise.
 * In the 3D viewport, the segment is a mesh chunk of a CAVE mesh, i.e. a graph node that need not be
 * a supervoxel, and the position is the clicked point on the mesh. CAVE then takes the node's
 * supervoxel closest to that point.
 */
const clickPositionsBySegmentId = new Map<bigint, Vector3>();

export function rememberClickPosition(
  action: ToggleSegmentInPartitionAction | SetActiveCellAction,
) {
  if (action.type === "TOGGLE_SEGMENT_IN_PARTITION" && action.position != null) {
    clickPositionsBySegmentId.set(action.unmappedSegmentId, action.position);
  }
  if (
    action.type === "SET_ACTIVE_CELL" &&
    action.activeUnmappedSegmentId != null &&
    action.activeUnmappedSegmentPosition != null
  ) {
    clickPositionsBySegmentId.set(
      action.activeUnmappedSegmentId,
      action.activeUnmappedSegmentPosition,
    );
  }
}

/*
 * A merge or split in the 3D viewport: between the active unmapped segment (selected by ctrl-clicking
 * a mesh) and the mesh piece the context menu was opened on.
 */
export function* performCaveEditFrom3DViewport(
  operation: "merge" | "split",
  preparation: Preparation,
  action: ProofreadMergeAction | MinCutAgglomerateWithPositionAction,
  ctx: OperationContext,
): Saga<void> {
  const { volumeTracing } = preparation;
  const sourceSegmentId = yield* select((state) =>
    getActiveUnmappedSegmentId(state, volumeTracing),
  );
  const sourcePosition =
    sourceSegmentId != null ? clickPositionsBySegmentId.get(sourceSegmentId) : undefined;
  const {
    segmentId: targetSegmentId,
    agglomerateId: targetAgglomerateId,
    meshClickPosition,
  } = action;
  if (
    sourceSegmentId == null ||
    sourcePosition == null ||
    targetSegmentId == null ||
    targetAgglomerateId == null ||
    meshClickPosition == null
  ) {
    Toast.warning(
      `To ${operation} in the 3D viewport, first select a piece of a mesh by ctrl-clicking it, then use the context menu on the other piece.`,
    );
    return;
  }
  const sourceAgglomerateId = volumeTracing.activeCellId;
  const isSameAgglomerate = sourceAgglomerateId === targetAgglomerateId;
  if (operation === "merge" && isSameAgglomerate) {
    Toast.error(`Both pieces already belong to agglomerate ${sourceAgglomerateId}.`);
    return;
  }
  if (operation === "split" && !isSameAgglomerate) {
    Toast.error("To split, select two points of the same agglomerate.");
    return;
  }
  // Both points may lie on the same mesh piece: a piece is a coarser graph node, which can span
  // both sides of the cut. CAVE takes the piece's supervoxel closest to each point.
  if (operation === "split" && V3.equals(sourcePosition, meshClickPosition)) {
    Toast.error("To split, select two different points of the agglomerate.");
    return;
  }
  yield* call(
    sendCaveEdit,
    operation,
    preparation,
    [{ segmentId: sourceSegmentId, position: sourcePosition }],
    [{ segmentId: targetSegmentId, position: meshClickPosition }],
    ctx,
  );
}

// A split between several segments per side (the partitioned min-cut). CAVE cuts between all of
// them, in a box around all their positions.
export function* performCaveMultiSplit(
  preparation: Preparation,
  partitionA: bigint[],
  partitionB: bigint[],
  ctx: OperationContext,
): Saga<void> {
  const toPoints = (segmentIds: bigint[]): CaveEditPoint[] | null => {
    const points = segmentIds.map((segmentId) => ({
      segmentId,
      position: clickPositionsBySegmentId.get(segmentId),
    }));
    return points.every((point) => point.position != null) ? (points as CaveEditPoint[]) : null;
  };
  const sources = toPoints(partitionA);
  const sinks = toPoints(partitionB);
  if (sources == null || sinks == null) {
    Toast.warning(missingPositionMessage("split"));
    return;
  }
  yield* call(sendCaveEdit, "split", preparation, sources, sinks, ctx);
}

// Where edits of the volume tracing's CAVE graph go. Null (after a message) if the dataset doesn't
// allow editing its CAVE graph.
function* getCaveEditTarget(volumeTracing: VolumeTracing) {
  const dataset = yield* select((state) => state.dataset);
  if (!isCaveEditingAllowed(dataset.metadata)) {
    Toast.warning(CAVE_EDITING_SWITCHED_OFF);
    return null;
  }
  const annotationId = yield* select((state) => state.annotation.annotationId);
  return {
    dataStoreUrl: dataset.dataStore.url,
    datasetId: dataset.id,
    layerName: volumeTracing.fallbackLayer ?? volumeTracing.tracingId,
    mappingName: volumeTracing.mappingName as string,
    annotationId,
  };
}

const withoutAgglomerate = ({ segmentId, position }: CaveEditPoint): CaveEditPoint => ({
  segmentId,
  position,
});

/*
 * The points of a done edit (sources, then sinks), with the supervoxel the edit was made at and the
 * agglomerate it belonged to right before the edit, as the datastore reports them. In the 3D
 * viewport, a point's segment is a mesh piece, i.e. a coarser graph node, and the edit retires the
 * nodes it touches. Asking CAVE for the agglomerate of such a node afterwards yields the agglomerate
 * the node had back then, so undo, redo and the local remapping all go by the supervoxel instead,
 * whose id never changes.
 */
export function pointsOfDoneEdit(
  points: CaveEditPoint[],
  result: CaveEditResult,
): CaveEditPointWithAgglomerate[] {
  return points.map((point, index) => ({
    segmentId: result.supervoxelIds[index] ?? point.segmentId,
    position: point.position,
    agglomerateId: result.oldRootIds[index] ?? 0n,
  }));
}

function* sendCaveEdit(
  operation: "merge" | "split",
  preparation: Preparation,
  sources: CaveEditPoint[],
  sinks: CaveEditPoint[],
  ctx: OperationContext,
): Saga<boolean> {
  const { volumeTracing } = preparation;
  const target = yield* call(getCaveEditTarget, volumeTracing);
  if (target == null) {
    return false;
  }
  let result: CaveEditResult;
  try {
    result = yield* call(
      editCaveAgglomerates,
      target.dataStoreUrl,
      target.datasetId,
      target.layerName,
      target.mappingName,
      operation,
      { sources, sinks },
      target.annotationId,
    );
  } catch (error) {
    Toast.error(describeCaveRefusal(operation, getCaveErrorMessage(error)));
    console.error(error);
    return false;
  }
  console.log(`[Proofreading] CAVE ${operation}`, result);
  const points = pointsOfDoneEdit([...sources, ...sinks], result);
  getHistory(volumeTracing.tracingId).recordEdit({
    operationId: result.operationId,
    operation,
    points: points.map(withoutAgglomerate),
  });
  yield* call(applyCaveEditResult, preparation, points, result, operation === "merge", target, ctx);
  return true;
}

export function* performCaveUndoOrRedo(
  action: UndoOrRedoCaveEditAction,
  ctx: OperationContext,
): Saga<void> {
  const { direction } = action;
  const preparation = yield* call(prepareSplitOrMerge, false, ctx, true);
  if (preparation == null || !preparation.isCaveMapping) {
    return;
  }
  const history = getHistory(preparation.volumeTracing.tracingId);
  const entry = history.take(direction);
  if (entry == null) {
    Toast.info(`There is no edit of the CAVE graph to ${direction} in this session.`);
    return;
  }
  const target = yield* call(getCaveEditTarget, preparation.volumeTracing);
  if (target == null) {
    history.restore(direction, entry);
    return;
  }
  let result: CaveEditResult;
  try {
    result = yield* call(
      undoOrRedoCaveEdit,
      target.dataStoreUrl,
      target.datasetId,
      target.layerName,
      target.mappingName,
      direction,
      entry.operationId,
      entry.points.map((point) => point.segmentId),
      target.annotationId,
    );
  } catch (error) {
    history.restore(direction, entry);
    Toast.error(`CAVE did not ${direction} the ${entry.operation}: ${getCaveErrorMessage(error)}`);
    console.error(error);
    return;
  }
  console.log(`[Proofreading] CAVE ${direction} of the ${entry.operation}`, result);
  history.finish(direction, entry);
  const points = pointsOfDoneEdit(entry.points, result);
  // Undoing a split joins agglomerates, too, but the local relabeling of a merge would need to know
  // which ones. Asking the datastore for the affected segments is simpler.
  yield* call(applyCaveEditResult, preparation, points, result, false, target, ctx);
  Toast.info(`${direction === "undo" ? "Undid" : "Redid"} the ${entry.operation} in CAVE.`);
}

/*
 * Moves the local mapping, the segment items, the meshes and the active segment to the agglomerate
 * ids an edit created. For a merge, the new id is assigned locally, because exactly the old
 * agglomerates join. Otherwise, only the graph knows which segments ended up where, so the segments
 * of the retired agglomerates are asked again.
 */
function* applyCaveEditResult(
  preparation: Preparation,
  points: CaveEditPointWithAgglomerate[],
  result: CaveEditResult,
  isMerge: boolean,
  target: { dataStoreUrl: string; layerName: string; mappingName: string },
  ctx: OperationContext,
): Saga<void> {
  const { volumeTracing, activeMapping } = preparation;
  const tracingId = volumeTracing.tracingId;
  const retiredIds = uniq(result.oldRootIds);
  markCaveAgglomeratesAsRetired(tracingId, retiredIds);
  if (activeMapping.mapping == null) {
    return;
  }
  const dataset = yield* select((state) => state.dataset);

  const unsubscribeFromAnnotationMutex = yield* call(
    subscribeToAnnotationMutexInLiveCollab,
    "CAVE edit",
  );
  try {
    let updatedMapping: Mapping;
    let getNewAgglomerateId: (point: CaveEditPoint) => bigint | undefined;
    if (isMerge) {
      const newId = result.newRootIds[0];
      updatedMapping = relabelAgglomeratesInMapping(activeMapping.mapping, retiredIds, newId);
      getNewAgglomerateId = () => newId;
    } else {
      const { mapping, fetched } = yield* call(
        remapAgglomeratesInMapping,
        activeMapping,
        retiredIds,
        points.map((point) => point.segmentId),
        (segmentIds) =>
          getAgglomeratesForSegmentsFromDatastore(
            target.dataStoreUrl,
            dataset,
            target.layerName,
            target.mappingName,
            segmentIds,
          ),
      );
      updatedMapping = mapping;
      getNewAgglomerateId = (point) => getMappedIdAsBigInt(fetched, point.segmentId);
    }
    // The graph already has the edit, so the mapping must survive a rewind of unsaved actions.
    yield* put(setMappingDataAction(tracingId, updatedMapping, true));
    // The active segment was the first point's agglomerate, whose id the edit retired.
    const newActiveId = getNewAgglomerateId(points[0]);
    if (newActiveId != null) {
      yield* put(setActiveCellAction(newActiveId, points[0].position));
    }

    const refreshInfos: AgglomerateChangeItem[] = points.flatMap((point) => {
      const newAgglomerateId = getNewAgglomerateId(point);
      return newAgglomerateId == null || point.agglomerateId === 0n
        ? []
        : [
            {
              oldAgglomerateId: point.agglomerateId,
              newAgglomerateId,
              nodePosition: point.position,
            },
          ];
    });
    yield* call(refreshProofreadingSegmentsAndMeshes, tracingId, refreshInfos, ctx);
    // Detached, so that the edit doesn't wait for it.
    for (const agglomerateId of new Set(refreshInfos.map((item) => item.newAgglomerateId))) {
      yield* spawn(reloadMeshWhileCaveBuildsIt, tracingId, agglomerateId);
    }
  } finally {
    if (unsubscribeFromAnnotationMutex) {
      yield* call(unsubscribeFromAnnotationMutex);
    }
  }
}

/*
 * Editing a CAVE graph from WEBKNOSSOS changes a graph that many people use, so it is off unless
 * someone who may edit the dataset switches it on. Spike: the switch is a dataset metadata entry.
 * WEBKNOSSOS checks the same entry before it hands the user's CAVE token to the datastore
 * (CaveTokenController).
 */
const ALLOW_CAVE_EDITING_KEY = "allowCaveEditing";
const CAVE_EDITING_SWITCHED_OFF = `Editing the CAVE graph from WEBKNOSSOS is switched off for this dataset. Someone who may edit the dataset can switch it on: add the metadata entry “${ALLOW_CAVE_EDITING_KEY}” with the value “true” in the dataset settings.`;

export function isCaveEditingAllowed(metadata: APIMetadataEntry[] | null | undefined): boolean {
  return (metadata ?? []).some(
    (entry) =>
      entry.key === ALLOW_CAVE_EDITING_KEY &&
      typeof entry.value === "string" &&
      entry.value.trim().toLowerCase() === "true",
  );
}

// The datastore passes CAVE's refusal on as the last message of its error chain, e.g.
// "... Response: 400 '{ "message": "[400]: All supervoxel must belong to the same object." }'".
// The status prefix ("[400]: ") is dropped. A refusal by WEBKNOSSOS itself (e.g. editing is
// switched off) comes as '{"messages":[{"error":"..."}]}' in the chain instead.
export function getCaveErrorMessage(error: unknown): string {
  const messages: Array<Record<string, string>> =
    error != null && typeof error === "object" && "messages" in error
      ? (error.messages as Array<Record<string, string>>)
      : [];
  const texts = messages.flatMap((message) => Object.values(message));
  const findInChain = (pattern: RegExp) =>
    texts.map((text) => text.match(pattern)?.[1]).find((match) => match != null);
  const caveMessage = findInChain(/"message":\s*"([^"]+)"/);
  const webknossosMessage = findInChain(/'\{"messages":\[\{"error":"([^"]+)"/);
  return (caveMessage ?? webknossosMessage ?? texts[0] ?? String(error)).replace(
    /^\[\d+\]:\s*/,
    "",
  );
}

/*
 * The toast for an edit that CAVE refused. Two refusals come from rules of CAVE that WEBKNOSSOS's own
 * proofreading doesn't have, so they are explained:
 * - A split is a min-cut in the part of the graph close to the selected points only. Segments that
 *   are connected only further away can't be split there.
 * - A merge of segments that lie more than a few CAVE chunks apart is refused, to protect the shared
 *   graph from wrong long-range merges.
 */
export function describeCaveRefusal(operation: "merge" | "split", caveMessage: string): string {
  if (caveMessage.includes("not connected through the local graph")) {
    return (
      "CAVE did not split the segments. CAVE only cuts close to the two selected points, and there " +
      "the two segments are not connected: they are connected only further away. Select two points " +
      "close to where the two parts touch, one on each side."
    );
  }
  if (caveMessage.includes("Chebyshev distance")) {
    return (
      "CAVE did not merge the segments, because they are too far apart. CAVE refuses merges of " +
      "segments that lie more than 3 of its chunks apart, to protect the shared graph from wrong " +
      "long-range merges. Select two segments closer to each other."
    );
  }
  return `CAVE did not ${operation} the segments: ${caveMessage}`;
}
