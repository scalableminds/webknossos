import type { AdditionalCoordinate } from "types/api_types";
import type { Vector3 } from "viewer/constants";
import type { Tree } from "viewer/model/types/tree_types";

export type ProofreadAtPositionAction = ReturnType<typeof proofreadAtPosition>;
export type ClearProofreadingByProductsAction = ReturnType<typeof clearProofreadingByProducts>;
export type ProofreadMergeAction = ReturnType<typeof proofreadMergeAction>;
export type MinCutAgglomerateAction = ReturnType<typeof minCutAgglomerateAction>;
export type MinCutAgglomerateWithPositionAction = ReturnType<
  typeof minCutAgglomerateWithPositionAction
>;
export type ToggleSegmentInPartitionAction = ReturnType<typeof toggleSegmentInPartitionAction>;
export type CutAgglomerateFromNeighborsAction = ReturnType<
  typeof cutAgglomerateFromNeighborsAction
>;
type ResetMultiCutToolPartitionsAction = ReturnType<typeof resetMultiCutToolPartitionsAction>;
export type MinCutPartitionsAction = ReturnType<typeof minCutPartitionsAction>;
export type SetMultiCutAgglomerateIdAction = ReturnType<typeof setMultiCutAgglomerateIdAction>;
export type RefreshExpiredCaveAgglomeratesAction = ReturnType<
  typeof refreshExpiredCaveAgglomeratesAction
>;
export type UndoOrRedoCaveEditAction = ReturnType<typeof undoOrRedoCaveEditAction>;

export type ProofreadAction =
  | ProofreadAtPositionAction
  | ClearProofreadingByProductsAction
  | ProofreadMergeAction
  | MinCutAgglomerateAction
  | MinCutAgglomerateWithPositionAction
  | CutAgglomerateFromNeighborsAction
  | ToggleSegmentInPartitionAction
  | ResetMultiCutToolPartitionsAction
  | MinCutPartitionsAction
  | SetMultiCutAgglomerateIdAction
  | RefreshExpiredCaveAgglomeratesAction
  | UndoOrRedoCaveEditAction;

export const proofreadAtPosition = (
  position: Vector3,
  additionalCoordinates?: AdditionalCoordinate[],
) =>
  ({
    type: "PROOFREAD_AT_POSITION",
    position,
    additionalCoordinates,
  }) as const;

export const clearProofreadingByProducts = () =>
  ({
    type: "CLEAR_PROOFREADING_BY_PRODUCTS",
  }) as const;

export const proofreadMergeAction = (
  position: Vector3 | null, // the clicked target position (if data viewports were used)
  segmentId?: bigint | null, // the target segment id (if 3D viewport was used)
  agglomerateId?: bigint | null, // the target agglomerate id (if 3D viewport was used)
  meshClickPosition?: Vector3, // where the target's mesh was clicked (3D viewport), for CAVE graphs
) =>
  // Note that the source ID is derived by the active segment ID and is NOT encoded in this action.
  ({
    type: "PROOFREAD_MERGE",
    position,
    segmentId,
    agglomerateId,
    meshClickPosition,
  }) as const;

export const minCutAgglomerateAction = (sourceNodeId: number, targetNodeId: number) =>
  ({
    type: "MIN_CUT_AGGLOMERATE_WITH_NODE_IDS",
    sourceNodeId,
    targetNodeId,
  }) as const;

export const minCutAgglomerateWithPositionAction = (
  // This action encodes which target supervoxel should be cut off from the
  // "active supervoxel" (that is marked by the proofreading marker).
  // Either, provide the target via the clicked position...
  position: Vector3 | null,
  // ...or specify the unmapped and mapped id of the clicked supervoxel
  segmentId?: bigint | null,
  agglomerateId?: bigint | null,
  // Where the target's mesh was clicked (3D viewport). Splitting a CAVE graph needs it.
  meshClickPosition?: Vector3,
) =>
  ({
    type: "MIN_CUT_AGGLOMERATE",
    position,
    segmentId,
    agglomerateId,
    meshClickPosition,
  }) as const;

export const cutAgglomerateFromNeighborsAction = (
  position: Vector3 | null,
  tree?: Tree | null,
  segmentId?: bigint | null,
  agglomerateId?: bigint | null,
) =>
  ({
    type: "CUT_AGGLOMERATE_FROM_NEIGHBORS",
    position,
    tree,
    segmentId,
    agglomerateId,
  }) as const;

// position: where the segment was clicked, if in a data viewport. Splitting a CAVE graph needs it.
export const toggleSegmentInPartitionAction = (
  unmappedSegmentId: bigint,
  partition: "partitionA" | "partitionB",
  agglomerateId: bigint,
  position?: Vector3,
) =>
  ({
    type: "TOGGLE_SEGMENT_IN_PARTITION",
    unmappedSegmentId,
    partition,
    agglomerateId,
    position,
  }) as const;

// Undo or redo of the user's own last edit of a CAVE graph (see performCaveUndoOrRedo).
export const undoOrRedoCaveEditAction = (direction: "undo" | "redo") =>
  ({
    type: "UNDO_OR_REDO_CAVE_EDIT",
    direction,
  }) as const;

export const resetMultiCutToolPartitionsAction = () =>
  ({
    type: "RESET_MULTI_CUT_TOOL_PARTITIONS",
  }) as const;

export const minCutPartitionsAction = () =>
  ({
    type: "MIN_CUT_PARTITIONS",
  }) as const;

// Needed in case a e.g. foreign action changed the agglomerate id of the agglomerate
// the current user is in the progress of splitting with the multi split tool.
// Make sure to only execute in case all multi split segments still belong to the newly given agglomerateId.
export const setMultiCutAgglomerateIdAction = (agglomerateId: bigint) =>
  ({
    type: "SET_MULTI_CUT_AGGLOMERATE_ID",
    agglomerateId,
  }) as const;

// Agglomerate ids of a CAVE graph that edits by anyone retired since the last check. The ones shown
// in the annotation are replaced by their new ids (see cave_root_changes_saga).
export const refreshExpiredCaveAgglomeratesAction = (
  volumeTracingId: string,
  expiredAgglomerateIds: bigint[],
) =>
  ({
    type: "REFRESH_EXPIRED_CAVE_AGGLOMERATES",
    volumeTracingId,
    expiredAgglomerateIds,
  }) as const;
