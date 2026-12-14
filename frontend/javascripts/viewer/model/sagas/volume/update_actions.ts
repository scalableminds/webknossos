import { computeBoundingBoxObjectFromBoundingBox } from "libs/utils";
import type {
  AdditionalCoordinate,
  APIAnnotationBookmark,
  APIAnnotationBookmarkState,
  APIMagRestrictions,
  MetadataEntryProto,
  TreeAgglomerateInfo,
} from "types/api_types";
import type { BoundingBoxObject } from "types/bounding_box";
import type { TreeType, Vector3 } from "viewer/constants";
import type { SendBucketInfo } from "viewer/model/bucket_data_handling/wkstore_adapter";
import { convertUserBoundingBoxFromFrontendToServer } from "viewer/model/reducers/reducer_helpers";
import type {
  MutableBranchPoint,
  MutableCommentType,
  Node,
  Tree,
  TreeGroup,
} from "viewer/model/types/tree_types";
import type {
  SegmentGroup,
  UserBoundingBox,
  UserBoundingBoxWithOptIsVisible,
  VolumeTracing,
} from "viewer/store";

export type NodeWithTreeId = {
  treeId: number;
} & Node;

// This type is meant to contain only the properties that have changed
type PartialBoundingBoxWithoutVisibility = Partial<Omit<UserBoundingBox, "isVisible">>;

// Marks a single id field as "bigint now, but older persisted update actions (created before
// this field was migrated to bigint) may still have a plain number here". Widens the field's
// type for whoever reads it back (e.g. from the update-action log) while the action creator's
// own parameter stays bigint-only, so newly-constructed actions may only contain big int.
// It's purelya type-level marker (the value is passed through unchanged at runtime).
function asBigIntOrNumber<T extends bigint>(value: T): T | number {
  return value;
}

export type UpdateTreeUpdateAction = ReturnType<typeof updateTree> | ReturnType<typeof createTree>;
export type DeleteTreeUpdateAction = ReturnType<typeof deleteTree>;
export type MoveTreeComponentUpdateAction = ReturnType<typeof moveTreeComponent>;
export type LEGACY_MergeTreeUpdateAction = ReturnType<typeof LEGACY_mergeTree>;
export type CreateNodeUpdateAction = ReturnType<typeof createNode>;
export type UpdateNodeUpdateAction = ReturnType<typeof updateNode>;
export type UpdateTreeVisibilityUpdateAction = ReturnType<typeof updateTreeVisibility>;
export type UpdateTreeEdgesVisibilityUpdateAction = ReturnType<typeof updateTreeEdgesVisibility>;
export type UpdateTreeGroupVisibilityUpdateAction = ReturnType<typeof updateTreeGroupVisibility>;
export type DeleteNodeUpdateAction = ReturnType<typeof deleteNode>;
export type CreateEdgeUpdateAction = ReturnType<typeof createEdge>;
export type DeleteEdgeUpdateAction = ReturnType<typeof deleteEdge>;
export type UpdateActiveNodeUpdateAction = ReturnType<typeof updateActiveNode>;
type LEGACY_UpdateSkeletonTracingUpdateAction = ReturnType<typeof LEGACY_updateSkeletonTracing>;
type LEGACY_UpdateVolumeTracingUpdateAction = ReturnType<typeof LEGACY_updateVolumeTracingAction>;
export type UpdateActiveSegmentIdUpdateAction = ReturnType<typeof updateActiveSegmentId>;
export type UpdateVolumeBucketDataHasChangedUpdateAction = ReturnType<
  typeof updateVolumeBucketDataHasChanged
>;
export type UpdateLargestSegmentIdVolumeAction = ReturnType<typeof updateLargestSegmentId>;
export type CreateSegmentUpdateAction = ReturnType<typeof createSegmentVolumeAction>;
export type LEGACY_UpdateSegmentUpdateAction = ReturnType<typeof LEGACY_updateSegmentVolumeAction>;
export type UpdateSegmentPartialUpdateAction = ReturnType<typeof updateSegmentPartialVolumeAction>;
export type UpdateMetadataOfSegmentUpdateAction = ReturnType<
  typeof updateMetadataOfSegmentUpdateAction
>;
export type UpsertSegmentGroupUpdateAction = ReturnType<typeof upsertSegmentGroupUpdateAction>;
export type DeleteSegmentGroupUpdateAction = ReturnType<typeof deleteSegmentGroupUpdateAction>;
export type UpdateSegmentVisibilityVolumeAction = ReturnType<
  typeof updateSegmentVisibilityVolumeAction
>;
export type UpdateSegmentGroupVisibilityVolumeAction = ReturnType<
  typeof updateSegmentGroupVisibilityVolumeAction
>;
export type MergeSegmentItemsUpdateAction = ReturnType<typeof mergeSegmentItemsVolumeAction>;
export type DeleteSegmentUpdateAction = ReturnType<typeof deleteSegmentVolumeAction>;
export type DeleteSegmentDataUpdateAction = ReturnType<typeof deleteSegmentDataVolumeAction>;
export type LEGACY_UpdateUserBoundingBoxesInSkeletonTracingUpdateAction = ReturnType<
  typeof LEGACY_updateUserBoundingBoxesInSkeletonTracing
>;
export type LEGACY_UpdateUserBoundingBoxesInVolumeTracingUpdateAction = ReturnType<
  typeof LEGACY_updateUserBoundingBoxesInVolumeTracing
>;
export type AddUserBoundingBoxInSkeletonTracingAction = ReturnType<
  typeof addUserBoundingBoxInSkeletonTracing
>;
export type AddUserBoundingBoxInVolumeTracingAction = ReturnType<
  typeof addUserBoundingBoxInVolumeTracing
>;
export type DeleteUserBoundingBoxInSkeletonTracingAction = ReturnType<
  typeof deleteUserBoundingBoxInSkeletonTracing
>;
export type DeleteUserBoundingBoxInVolumeTracingAction = ReturnType<
  typeof deleteUserBoundingBoxInVolumeTracing
>;
export type UpdateUserBoundingBoxInSkeletonTracingAction = ReturnType<
  typeof updateUserBoundingBoxInSkeletonTracing
>;
export type UpdateUserBoundingBoxInVolumeTracingAction = ReturnType<
  typeof updateUserBoundingBoxInVolumeTracing
>;
export type UpdateUserBoundingBoxVisibilityInSkeletonTracingAction = ReturnType<
  typeof updateUserBoundingBoxVisibilityInSkeletonTracing
>;
export type UpdateUserBoundingBoxVisibilityInVolumeTracingAction = ReturnType<
  typeof updateUserBoundingBoxVisibilityInVolumeTracing
>;
export type UpdateBucketUpdateAction = ReturnType<typeof updateBucket>;
export type UpdateBucketPartialUpdateAction = ReturnType<typeof updateBucketPartial>;
export type InvalidateUpdateActionsFromVersionUpdateAction = ReturnType<
  typeof invalidateUpdateActionsFromVersion
>;
export type RevalidateUpdateActionsFromVersionUpdateAction = ReturnType<
  typeof revalidateUpdateActionsFromVersion
>;
// The update actions of undo and redo. They mark the update actions of an earlier version as
// invalid or valid again, so they are called (invalidation and revalidation) markers for short. A
// transaction with markers contains nothing else (see pushValidityMarkerTransaction), so that a
// rejection by the server can be attributed to it.
export type UpdateActionsValidityAction =
  | InvalidateUpdateActionsFromVersionUpdateAction
  | RevalidateUpdateActionsFromVersionUpdateAction;
export type LEGACY_UpdateSegmentGroupsUpdateAction = ReturnType<typeof LEGACY_updateSegmentGroups>;
export type UpdateSegmentGroupsExpandedStateUpdateAction = ReturnType<
  typeof updateSegmentGroupsExpandedState
>;

type UpdateTreeGroupsUpdateAction = ReturnType<typeof updateTreeGroups>;
export type UpdateTreeGroupsExpandedStateAction = ReturnType<typeof updateTreeGroupsExpandedState>;

export type RevertToVersionUpdateAction = ReturnType<typeof revertToVersion>;
// This action is not dispatched by our code, anymore,
// but we still need to keep it for backwards compatibility.
export type RemoveFallbackLayerUpdateAction = ReturnType<typeof removeFallbackLayer>;
export type UpdateCameraAnnotationAction = ReturnType<typeof updateCameraAnnotation>;
export type UpdateTdCameraUpdateAction = ReturnType<typeof updateTdCamera>;
export type UpdateMappingNameUpdateAction = ReturnType<typeof updateMappingName>;
export type AddLayerToAnnotationUpdateAction = ReturnType<typeof addLayerToAnnotation>;
export type DeleteAnnotationLayerUpdateAction = ReturnType<typeof deleteAnnotationLayer>;
export type UpdateAnnotationLayerNameUpdateAction = ReturnType<typeof updateAnnotationLayerName>;
export type UpdateMetadataOfAnnotationUpdateAction = ReturnType<typeof updateMetadataOfAnnotation>;
export type AddBookmarkUpdateAction = ReturnType<typeof addBookmark>;
export type UpdateBookmarkUpdateAction = ReturnType<typeof updateBookmark>;
export type UpdateMetadataOfBookmarkUpdateAction = ReturnType<typeof updateMetadataOfBookmark>;
export type DeleteBookmarkUpdateAction = ReturnType<typeof deleteBookmark>;
export type UpdateBookmarkStateUpdateAction = ReturnType<typeof updateBookmarkState>;
export type UpdateBookmarkThumbnailUpdateAction = ReturnType<typeof updateBookmarkThumbnail>;
export type SplitAgglomerateUpdateAction = ReturnType<typeof splitAgglomerate>;
export type MergeAgglomerateUpdateAction = ReturnType<typeof mergeAgglomerate>;

// There are three types of UpdateActions. The ones that *need* to be in a separate transaction
// group, the undo/redo markers, which need a transaction with only markers, and the ones that
// don't have such a requirement.
export type UpdateAction =
  | UpdateActionWithoutIsolationRequirement
  | UpdateActionWithIsolationRequirement
  | UpdateActionsValidityAction;

type _ApplicableSkeletonUpdateAction =
  | UpdateTreeUpdateAction
  | UpdateNodeUpdateAction
  | CreateNodeUpdateAction
  | CreateEdgeUpdateAction
  | DeleteTreeUpdateAction
  | DeleteEdgeUpdateAction
  | DeleteNodeUpdateAction
  | MoveTreeComponentUpdateAction
  | UpdateTreeEdgesVisibilityUpdateAction
  | UpdateTreeGroupsUpdateAction
  | UpdateTreeGroupsExpandedStateAction
  | AddUserBoundingBoxInSkeletonTracingAction
  | UpdateUserBoundingBoxInSkeletonTracingAction
  | UpdateUserBoundingBoxVisibilityInSkeletonTracingAction
  | DeleteUserBoundingBoxInSkeletonTracingAction
  // User specific actions
  | UpdateActiveNodeUpdateAction
  | UpdateTreeVisibilityUpdateAction
  | UpdateTreeGroupVisibilityUpdateAction
  | UpdateUserBoundingBoxVisibilityInSkeletonTracingAction
  | UpdateTreeGroupsExpandedStateAction;

export type ApplicableSkeletonServerUpdateAction = AsServerAction<_ApplicableSkeletonUpdateAction>;
export type ApplicableVolumeServerUpdateAction = AsServerAction<ApplicableVolumeUpdateAction>;

export type WithoutServerSpecificFields<T extends { value: Record<string, any> }> = T extends any
  ? Omit<T, "value"> & {
      value: Omit<T["value"], "actionTimestamp" | "actionTracingId" | "actionAuthorId" | "info">;
    }
  : never;

export type ApplicableSkeletonUpdateAction =
  WithoutServerSpecificFields<ApplicableSkeletonServerUpdateAction>;

// This helper dict exists so that we can ensure via typescript that
// the list contains all members of ApplicableSkeletonUpdateAction. As soon as
// ApplicableSkeletonUpdateAction is extended with another action, TS will complain
// if the following dictionary doesn't contain that action.
const ApplicableSkeletonUpdateActionNamesHelper: Record<
  ApplicableSkeletonUpdateAction["name"],
  true
> = {
  updateTree: true,
  createTree: true,
  updateNode: true,
  createNode: true,
  createEdge: true,
  deleteTree: true,
  deleteEdge: true,
  deleteNode: true,
  moveTreeComponent: true,
  updateTreeGroups: true,
  updateTreeGroupsExpandedState: true,
  updateTreeEdgesVisibility: true,
  addUserBoundingBoxInSkeletonTracing: true,
  updateUserBoundingBoxInSkeletonTracing: true,
  updateUserBoundingBoxVisibilityInSkeletonTracing: true,
  deleteUserBoundingBoxInSkeletonTracing: true,
  updateActiveNode: true,
  updateTreeVisibility: true,
  updateTreeGroupVisibility: true,
};
export const ApplicableSkeletonUpdateActionNamesHelperNamesList = Object.keys(
  ApplicableSkeletonUpdateActionNamesHelper,
);

export type ApplicableVolumeUpdateAction =
  | UpdateLargestSegmentIdVolumeAction
  | UpdateVolumeBucketDataHasChangedUpdateAction
  | UpdateSegmentPartialUpdateAction
  | UpdateMetadataOfSegmentUpdateAction
  | UpsertSegmentGroupUpdateAction
  | DeleteSegmentGroupUpdateAction
  | CreateSegmentUpdateAction
  | MergeSegmentItemsUpdateAction
  | DeleteSegmentUpdateAction
  | AddUserBoundingBoxInVolumeTracingAction
  | UpdateUserBoundingBoxInVolumeTracingAction
  | DeleteUserBoundingBoxInVolumeTracingAction
  | UpdateSegmentGroupsExpandedStateUpdateAction
  | UpdateUserBoundingBoxVisibilityInVolumeTracingAction
  // User specific actions
  | UpdateActiveSegmentIdUpdateAction
  | UpdateSegmentVisibilityVolumeAction
  | UpdateSegmentGroupVisibilityVolumeAction
  | UpdateUserBoundingBoxInVolumeTracingAction
  | UpdateSegmentGroupsExpandedStateUpdateAction;

// See ApplicableSkeletonUpdateActionNamesHelper for why this helper dict exists.
const ApplicableVolumeUpdateActionNamesHelper: Record<ApplicableVolumeUpdateAction["name"], true> =
  {
    updateLargestSegmentId: true,
    updateVolumeBucketDataHasChanged: true,
    updateSegmentPartial: true,
    updateMetadataOfSegment: true,
    upsertSegmentGroup: true,
    deleteSegmentGroup: true,
    createSegment: true,
    mergeSegmentItems: true,
    deleteSegment: true,
    addUserBoundingBoxInVolumeTracing: true,
    updateUserBoundingBoxInVolumeTracing: true,
    deleteUserBoundingBoxInVolumeTracing: true,
    updateSegmentGroupsExpandedState: true,
    updateUserBoundingBoxVisibilityInVolumeTracing: true,
    updateActiveSegmentId: true,
    updateSegmentVisibility: true,
    updateSegmentGroupVisibility: true,
  };
export const ApplicableVolumeUpdateActionNamesHelperNamesList = Object.keys(
  ApplicableVolumeUpdateActionNamesHelper,
);

export type UpdateActionWithIsolationRequirement =
  | RevertToVersionUpdateAction
  | AddLayerToAnnotationUpdateAction;
export type UpdateActionWithoutIsolationRequirement =
  | UpdateTreeUpdateAction
  | DeleteTreeUpdateAction
  | LEGACY_MergeTreeUpdateAction
  | MoveTreeComponentUpdateAction
  | CreateNodeUpdateAction
  | UpdateNodeUpdateAction
  | DeleteNodeUpdateAction
  | CreateEdgeUpdateAction
  | DeleteEdgeUpdateAction
  | LEGACY_UpdateSkeletonTracingUpdateAction
  | LEGACY_UpdateVolumeTracingUpdateAction
  | LEGACY_UpdateUserBoundingBoxesInSkeletonTracingUpdateAction
  | LEGACY_UpdateUserBoundingBoxesInVolumeTracingUpdateAction
  | UpdateActiveNodeUpdateAction
  | UpdateActiveSegmentIdUpdateAction
  | UpdateLargestSegmentIdVolumeAction
  | UpdateVolumeBucketDataHasChangedUpdateAction
  | AddUserBoundingBoxInSkeletonTracingAction
  | AddUserBoundingBoxInVolumeTracingAction
  | DeleteUserBoundingBoxInSkeletonTracingAction
  | DeleteUserBoundingBoxInVolumeTracingAction
  | UpdateUserBoundingBoxInSkeletonTracingAction
  | UpdateUserBoundingBoxInVolumeTracingAction
  | UpdateUserBoundingBoxVisibilityInSkeletonTracingAction
  | UpdateUserBoundingBoxVisibilityInVolumeTracingAction
  | CreateSegmentUpdateAction
  | LEGACY_UpdateSegmentUpdateAction
  | UpdateSegmentPartialUpdateAction
  | UpdateMetadataOfSegmentUpdateAction
  | UpsertSegmentGroupUpdateAction
  | DeleteSegmentGroupUpdateAction
  | UpdateSegmentVisibilityVolumeAction
  | MergeSegmentItemsUpdateAction
  | DeleteSegmentUpdateAction
  | DeleteSegmentDataUpdateAction
  | UpdateBucketUpdateAction
  | UpdateBucketPartialUpdateAction
  | UpdateTreeVisibilityUpdateAction
  | UpdateTreeEdgesVisibilityUpdateAction
  | UpdateTreeGroupVisibilityUpdateAction
  | LEGACY_UpdateSegmentGroupsUpdateAction
  | UpdateSegmentGroupsExpandedStateUpdateAction
  | UpdateSegmentGroupVisibilityVolumeAction
  | UpdateTreeGroupsUpdateAction
  | UpdateTreeGroupsExpandedStateAction
  | RemoveFallbackLayerUpdateAction
  | UpdateCameraAnnotationAction
  | UpdateTdCameraUpdateAction
  | UpdateMappingNameUpdateAction
  | DeleteAnnotationLayerUpdateAction
  | UpdateAnnotationLayerNameUpdateAction
  | UpdateMetadataOfAnnotationUpdateAction
  | AddBookmarkUpdateAction
  | UpdateBookmarkUpdateAction
  | UpdateMetadataOfBookmarkUpdateAction
  | DeleteBookmarkUpdateAction
  | UpdateBookmarkStateUpdateAction
  | UpdateBookmarkThumbnailUpdateAction
  | SplitAgglomerateUpdateAction
  | MergeAgglomerateUpdateAction;

// This update action is only created in the frontend for display purposes
type CreateTracingUpdateAction = {
  name: "createTracing";
  value: {
    actionTimestamp: number;
  };
};
// This update action is only created by the backend
type ImportVolumeTracingUpdateAction = {
  name: "importVolumeTracing";
  value: {
    // bigint | number: this type is only ever read, never constructed by frontend code, so it
    // must reflect that older persisted actions may still have a plain number here.
    largestSegmentId: bigint | number;
  };
};
// This update action is only created by the backend
export type AddSegmentIndexUpdateAction = {
  name: "addSegmentIndex";
  value: {
    actionTimestamp: number;
    actionTracingId: string;
  };
};
type AddServerValuesFn<T extends { value: any }> = (arg0: T) => T & {
  value: T["value"] & {
    actionTimestamp: number;
    actionAuthorId?: string;
    info?: string;
  };
};

export type AsServerAction<A extends { value: any }> = ReturnType<AddServerValuesFn<A>>;

// When the server delivers update actions (e.g., when requesting the version history
// of an annotation), ServerUpdateActions are sent which include some additional information.
export type ServerUpdateAction = AsServerAction<
  | UpdateAction
  // These two actions are never sent by the frontend and, therefore, don't exist in the UpdateAction type
  | ImportVolumeTracingUpdateAction
  | AddSegmentIndexUpdateAction
  | CreateTracingUpdateAction
>;

export function createTree(
  tree: Tree,
  actionTracingId: string,
): {
  name: "createTree";
  value: {
    actionTracingId: string;
    id: number;
    updatedId: undefined | number;
    color: Vector3;
    name: string;
    timestamp: number;
    comments: Readonly<MutableCommentType>[];
    branchPoints: Readonly<MutableBranchPoint>[];
    groupId: number | undefined | null;
    isVisible: boolean;
    type: TreeType;
    edgesAreVisible: boolean;
    metadata: MetadataEntryProto[];
    agglomerateInfo?: TreeAgglomerateInfo;
  };
} {
  return {
    name: "createTree",
    value: {
      actionTracingId,
      id: tree.treeId,
      updatedId: undefined, // was never really used, but is kept to keep the type information precise
      color: tree.color,
      name: tree.name,
      timestamp: tree.timestamp,
      comments: tree.comments,
      branchPoints: tree.branchPoints,
      groupId: tree.groupId,
      isVisible: tree.isVisible,
      type: tree.type,
      edgesAreVisible: tree.edgesAreVisible,
      metadata: enforceValidMetadata(tree.metadata),
      agglomerateInfo: tree.agglomerateInfo,
    },
  } as const;
}
export function deleteTree(treeId: number, actionTracingId: string) {
  return {
    name: "deleteTree",
    value: {
      actionTracingId,
      id: treeId,
    },
  } as const;
}
export function updateTree(tree: Tree, actionTracingId: string) {
  return {
    name: "updateTree",
    value: {
      actionTracingId,
      id: tree.treeId,
      updatedId: undefined,
      color: tree.color,
      name: tree.name,
      timestamp: tree.timestamp,
      comments: tree.comments,
      branchPoints: tree.branchPoints,
      groupId: tree.groupId,
      isVisible: tree.isVisible,
      type: tree.type,
      edgesAreVisible: tree.edgesAreVisible,
      metadata: enforceValidMetadata(tree.metadata),
      agglomerateInfo: tree.agglomerateInfo,
    },
  } as const;
}
export function updateTreeVisibility(tree: Tree, actionTracingId: string) {
  const { treeId, isVisible } = tree;
  return {
    name: "updateTreeVisibility",
    value: {
      actionTracingId,
      treeId,
      isVisible,
    },
  } as const;
}
export function updateTreeEdgesVisibility(tree: Tree, actionTracingId: string) {
  const { treeId, edgesAreVisible } = tree;
  return {
    name: "updateTreeEdgesVisibility",
    value: {
      actionTracingId,
      treeId,
      edgesAreVisible,
    },
  } as const;
}
export function updateTreeGroupVisibility(
  groupId: number | null | undefined,
  isVisible: boolean,
  actionTracingId: string,
) {
  return {
    name: "updateTreeGroupVisibility",
    value: {
      actionTracingId,
      treeGroupId: groupId,
      isVisible,
    },
  } as const;
}
export function LEGACY_mergeTree(
  sourceTreeId: number,
  targetTreeId: number,
  actionTracingId: string,
) {
  return {
    name: "mergeTree",
    value: {
      actionTracingId,
      sourceId: sourceTreeId,
      targetId: targetTreeId,
    },
  } as const;
}
export function createEdge(
  treeId: number,
  sourceNodeId: number,
  targetNodeId: number,
  actionTracingId: string,
) {
  return {
    name: "createEdge",
    value: {
      actionTracingId,
      treeId,
      source: sourceNodeId,
      target: targetNodeId,
    },
  } as const;
}
export function deleteEdge(
  treeId: number,
  sourceNodeId: number,
  targetNodeId: number,
  actionTracingId: string,
) {
  return {
    name: "deleteEdge",
    value: {
      actionTracingId,
      treeId,
      source: sourceNodeId,
      target: targetNodeId,
    },
  } as const;
}

export type CreateActionNode = Omit<Node, "untransformedPosition" | "mag"> & {
  position: Node["untransformedPosition"];
  treeId: number;
  resolution: number;
  actionTracingId: string;
};

export type UpdateActionNode = Omit<Node, "untransformedPosition"> & {
  position: Node["untransformedPosition"];
  treeId: number;
  actionTracingId: string;
};

export function createNode(treeId: number, node: Node, actionTracingId: string) {
  const { untransformedPosition, mag, ...restNode } = node;
  const value: CreateActionNode = {
    actionTracingId,
    ...restNode,
    position: untransformedPosition,
    treeId,
    resolution: mag,
  };
  return {
    name: "createNode",
    value,
  } as const;
}
export function updateNode(treeId: number, node: Node, actionTracingId: string) {
  const { untransformedPosition, ...restNode } = node;
  const value: UpdateActionNode = {
    actionTracingId,
    ...restNode,
    position: untransformedPosition,
    treeId,
  };
  return {
    name: "updateNode",
    value,
  } as const;
}
export function deleteNode(treeId: number, nodeId: number, actionTracingId: string) {
  return {
    name: "deleteNode",
    value: {
      actionTracingId,
      treeId,
      nodeId,
    },
  } as const;
}

// This action only exists for legacy reasons. Old annotations may have this
// action in the action log. Don't use it.
function LEGACY_updateSkeletonTracing(
  tracing: {
    tracingId: string;
    activeNodeId: number | null | undefined;
  },
  editPosition: Vector3,
  editPositionAdditionalCoordinates: AdditionalCoordinate[] | null,
  rotation: Vector3,
  zoomLevel: number,
) {
  return {
    name: "updateSkeletonTracing",
    value: {
      actionTracingId: tracing.tracingId,
      activeNode: tracing.activeNodeId,
      editPosition,
      editPositionAdditionalCoordinates,
      editRotation: rotation,
      zoomLevel,
    },
  } as const;
}

export function updateActiveNode(tracing: {
  tracingId: string;
  activeNodeId: number | null | undefined;
}) {
  return {
    name: "updateActiveNode",
    value: {
      actionTracingId: tracing.tracingId,
      activeNode: tracing.activeNodeId,
    },
  } as const;
}

export function moveTreeComponent(
  sourceTreeId: number,
  targetTreeId: number,
  nodeIds: Array<number>,
  actionTracingId: string,
) {
  return {
    name: "moveTreeComponent",
    value: {
      actionTracingId,
      sourceId: sourceTreeId,
      targetId: targetTreeId,
      nodeIds,
    },
  } as const;
}

// This action only exists for legacy reasons. Old annotations may have this
// action in the action log. Don't use it.
function LEGACY_updateVolumeTracingAction(
  tracing: VolumeTracing,
  position: Vector3,
  editPositionAdditionalCoordinates: AdditionalCoordinate[] | null,
  rotation: Vector3,
  zoomLevel: number,
  hideUnregisteredSegments: boolean,
) {
  return {
    name: "updateVolumeTracing",
    value: {
      actionTracingId: tracing.tracingId,
      activeSegmentId: asBigIntOrNumber(tracing.activeCellId),
      editPosition: position,
      editPositionAdditionalCoordinates,
      editRotation: rotation,
      largestSegmentId:
        tracing.largestSegmentId != null ? asBigIntOrNumber(tracing.largestSegmentId) : null,
      hideUnregisteredSegments,
      zoomLevel,
    },
  } as const;
}

export function updateLargestSegmentId(largestSegmentId: bigint | null, actionTracingId: string) {
  return {
    name: "updateLargestSegmentId",
    value: {
      largestSegmentId: largestSegmentId != null ? asBigIntOrNumber(largestSegmentId) : null,
      actionTracingId,
    },
  } as const;
}

export function updateActiveSegmentId(activeSegmentId: bigint, actionTracingId: string) {
  return {
    name: "updateActiveSegmentId",
    value: {
      actionTracingId,
      activeSegmentId: asBigIntOrNumber(activeSegmentId),
    },
  } as const;
}

export function updateVolumeBucketDataHasChanged(
  volumeBucketDataHasChanged: boolean,
  actionTracingId: string,
) {
  return {
    name: "updateVolumeBucketDataHasChanged",
    value: { volumeBucketDataHasChanged, actionTracingId },
  } as const;
}

// This action only exists for legacy reasons. Old annotations may have this
// action in the action log. Don't use it.
export function LEGACY_updateUserBoundingBoxesInSkeletonTracing(
  userBoundingBoxes: Array<UserBoundingBox>,
  actionTracingId: string,
) {
  return {
    name: "updateUserBoundingBoxesInSkeletonTracing",
    value: {
      actionTracingId,
      boundingBoxes: userBoundingBoxes.map((bbox) =>
        convertUserBoundingBoxFromFrontendToServer(bbox),
      ),
    },
  } as const;
}

// This action only exists for legacy reasons. Old annotations may have this
// action in the action log. Don't use it.
export function LEGACY_updateUserBoundingBoxesInVolumeTracing(
  userBoundingBoxes: Array<UserBoundingBox>,
  actionTracingId: string,
) {
  return {
    name: "updateUserBoundingBoxesInVolumeTracing",
    value: {
      actionTracingId,
      boundingBoxes: userBoundingBoxes.map((bbox) =>
        convertUserBoundingBoxFromFrontendToServer(bbox),
      ),
    },
  } as const;
}
export function addUserBoundingBoxInSkeletonTracing(
  boundingBox: UserBoundingBoxWithOptIsVisible,
  actionTracingId: string,
) {
  return {
    name: "addUserBoundingBoxInSkeletonTracing",
    value: {
      boundingBox: convertUserBoundingBoxFromFrontendToServer(boundingBox),
      actionTracingId,
    },
  } as const;
}

export function addUserBoundingBoxInVolumeTracing(
  boundingBox: UserBoundingBoxWithOptIsVisible,
  actionTracingId: string,
) {
  return {
    name: "addUserBoundingBoxInVolumeTracing",
    value: {
      boundingBox: convertUserBoundingBoxFromFrontendToServer(boundingBox),
      actionTracingId,
    },
  } as const;
}

export function updateUserBoundingBoxVisibilityInVolumeTracing(
  boundingBoxId: number,
  isVisible: boolean,
  actionTracingId: string,
) {
  return {
    name: "updateUserBoundingBoxVisibilityInVolumeTracing",
    value: { boundingBoxId, isVisible, actionTracingId },
  } as const;
}

export function deleteUserBoundingBoxInSkeletonTracing(
  boundingBoxId: number,
  actionTracingId: string,
) {
  return {
    name: "deleteUserBoundingBoxInSkeletonTracing",
    value: {
      boundingBoxId,
      actionTracingId,
    },
  } as const;
}

export function deleteUserBoundingBoxInVolumeTracing(
  boundingBoxId: number,
  actionTracingId: string,
) {
  return {
    name: "deleteUserBoundingBoxInVolumeTracing",
    value: {
      boundingBoxId,
      actionTracingId,
    },
  } as const;
}

function _updateUserBoundingBoxHelper(
  boundingBoxId: number,
  updatedProps: PartialBoundingBoxWithoutVisibility,
  actionTracingId: string,
): {
  boundingBoxId: number;
  actionTracingId: string;
  boundingBox?: BoundingBoxObject;
  name?: string;
  color?: Vector3;
} {
  const { boundingBox, ...rest } = updatedProps;
  const updatedPropsForServer =
    boundingBox != null
      ? { ...rest, boundingBox: computeBoundingBoxObjectFromBoundingBox(boundingBox) }
      : (updatedProps as Omit<PartialBoundingBoxWithoutVisibility, "boundingBox">);
  return {
    boundingBoxId,
    actionTracingId,
    ...updatedPropsForServer,
  };
}

export function updateUserBoundingBoxInVolumeTracing(
  boundingBoxId: number,
  updatedProps: PartialBoundingBoxWithoutVisibility,
  actionTracingId: string,
) {
  return {
    name: "updateUserBoundingBoxInVolumeTracing",
    value: _updateUserBoundingBoxHelper(boundingBoxId, updatedProps, actionTracingId),
  } as const;
}

export function updateUserBoundingBoxInSkeletonTracing(
  boundingBoxId: number,
  updatedProps: PartialBoundingBoxWithoutVisibility,
  actionTracingId: string,
) {
  return {
    name: "updateUserBoundingBoxInSkeletonTracing",
    value: _updateUserBoundingBoxHelper(boundingBoxId, updatedProps, actionTracingId),
  } as const;
}

export function updateUserBoundingBoxVisibilityInSkeletonTracing(
  boundingBoxId: number,
  isVisible: boolean,
  actionTracingId: string,
) {
  return {
    name: "updateUserBoundingBoxVisibilityInSkeletonTracing",
    value: {
      boundingBoxId,
      actionTracingId,
      isVisible,
    },
  } as const;
}

export function createSegmentVolumeAction(
  id: bigint,
  anchorPosition: Vector3 | null | undefined,
  additionalCoordinates: AdditionalCoordinate[] | undefined | null,
  name: string | null | undefined,
  color: Vector3 | null,
  groupId: number | null | undefined,
  metadata: MetadataEntryProto[],
  actionTracingId: string,
  creationTime: number | null | undefined = Date.now(),
) {
  return {
    name: "createSegment",
    value: {
      actionTracingId,
      id: asBigIntOrNumber(id),
      anchorPosition,
      additionalCoordinates,
      name,
      color,
      groupId,
      metadata: enforceValidMetadata(metadata),
      creationTime,
    },
  } as const;
}

export function LEGACY_updateSegmentVolumeAction(
  id: bigint,
  anchorPosition: Vector3 | null | undefined,
  additionalCoordinates: AdditionalCoordinate[] | undefined | null,
  name: string | null | undefined,
  color: Vector3 | null,
  groupId: number | null | undefined,
  metadata: Array<MetadataEntryProto>,
  actionTracingId: string,
  creationTime: number | null | undefined,
) {
  return {
    name: "updateSegment",
    value: {
      actionTracingId,
      id: asBigIntOrNumber(id),
      anchorPosition,
      additionalCoordinates,
      name,
      color,
      groupId,
      metadata: enforceValidMetadata(metadata),
      creationTime,
    },
  } as const;
}

export function updateSegmentPartialVolumeAction(
  shape: {
    id: bigint;
    anchorPosition?: Vector3 | null | undefined;
    additionalCoordinates?: AdditionalCoordinate[] | undefined | null;
    name?: string | null | undefined;
    color?: Vector3 | null;
    groupId?: number | null | undefined;
    creationTime?: number | null | undefined;
  },
  actionTracingId: string,
) {
  return {
    name: "updateSegmentPartial",
    value: {
      actionTracingId,
      ...shape,
      id: asBigIntOrNumber(shape.id),
    },
  } as const;
}

export function updateMetadataOfSegmentUpdateAction(
  id: bigint,
  upsertEntriesByKey: Array<MetadataEntryProto>,
  removeEntriesByKey: Array<string>,
  actionTracingId: string,
) {
  return {
    name: "updateMetadataOfSegment",
    value: {
      id: asBigIntOrNumber(id),
      upsertEntriesByKey: enforceValidMetadata(upsertEntriesByKey),
      removeEntriesByKey,
      actionTracingId,
    },
  } as const;
}

export function upsertSegmentGroupUpdateAction(
  groupId: number,
  properties: {
    // If not set, the name is not updated. A group must always have a name.
    name?: string;
    // Includes moving the groups current subgroups.
    newParentId?: number | null | undefined;
  },
  actionTracingId: string,
) {
  return {
    name: "upsertSegmentGroup",
    value: {
      groupId,
      actionTracingId,
      ...properties,
    },
  } as const;
}

export function deleteSegmentGroupUpdateAction(groupId: number, actionTracingId: string) {
  /*
   * Will delete the specified group including all its subgroups.
   */
  return {
    name: "deleteSegmentGroup",
    value: {
      groupId,
      actionTracingId,
    },
  } as const;
}

export function updateSegmentVisibilityVolumeAction(
  id: bigint,
  isVisible: boolean,
  actionTracingId: string,
) {
  return {
    name: "updateSegmentVisibility",
    value: {
      id: asBigIntOrNumber(id),
      actionTracingId,
      isVisible,
    },
  } as const;
}

export function mergeSegmentItemsVolumeAction(
  agglomerateId1: bigint,
  agglomerateId2: bigint,
  segmentId1: bigint,
  segmentId2: bigint,
  actionTracingId: string,
) {
  return {
    name: "mergeSegmentItems",
    value: {
      actionTracingId,
      agglomerateId1: asBigIntOrNumber(agglomerateId1), // aka "source"
      agglomerateId2: asBigIntOrNumber(agglomerateId2), // aka "target"; will be "swallowed" by source
      segmentId1: asBigIntOrNumber(segmentId1), // the unmapped ID (supervoxel) that belongs to agglomerateId1
      segmentId2: asBigIntOrNumber(segmentId2), // the unmapped ID (supervoxel) that belongs to agglomerateId2
    },
  } as const;
}

export function deleteSegmentVolumeAction(id: bigint, actionTracingId: string) {
  return {
    name: "deleteSegment",
    value: {
      actionTracingId,
      id: asBigIntOrNumber(id),
    },
  } as const;
}
export function deleteSegmentDataVolumeAction(id: bigint, actionTracingId: string) {
  return {
    name: "deleteSegmentData",
    value: {
      actionTracingId,
      id: asBigIntOrNumber(id),
    },
  } as const;
}
export function updateBucket(
  bucketInfo: SendBucketInfo,
  base64Data: string,
  actionTracingId: string,
) {
  if (base64Data == null) {
    throw new Error("Invalid updateBucket action.");
  }
  return {
    name: "updateBucket",
    value: {
      actionTracingId,
      ...bucketInfo,
      // The frontend should always send base64Data. However,
      // the return type of this function is also used for the
      // update actions that can be retrieved from the server.
      // In that case, the value will always be undefined.
      base64Data: base64Data as string | undefined,
    },
  } as const;
}
// Lightweight counterpart to updateBucket: carries a run-length diff
// instead of a whole bucket.
export function updateBucketPartial(
  bucketInfo: SendBucketInfo,
  runsBase64: string,
  actionTracingId: string,
) {
  const { position, additionalCoordinates, mag, cubeSize: _cubeSize } = bucketInfo;
  return {
    name: "updateBucketPartial",
    value: {
      actionTracingId,
      position,
      additionalCoordinates,
      mag,
      // Base64 of the binary run encoding (encodeBucketDiff in
      // viewer/model/volumetracing/core/bucket_diff.ts). Deliberately not LZ4'd:
      // RLE is already a compression, and LZ4 saved almost nothing on recorded
      // brush strokes.
      voxelRunsBase64: runsBase64,
    },
  } as const;
}

// Undoes the segmentation changes (the updateBucketPartial actions) of exactly one earlier version
// of this layer, keeping all later changes. Read the name as "the update actions from version v",
// not "from v onwards". See design/volume_annotation_architecture.md §7.7.
// While the version isn't known yet, the marker can refer to the edit's save queue transaction
// instead (markedTransactionId, frontend only). The save queue resolves it when sending (see
// resolveMarkedTransactions).
export function invalidateUpdateActionsFromVersion(
  invalidatedVersion: number | null,
  actionTracingId: string,
  markedTransactionId?: string,
) {
  return {
    name: "invalidateUpdateActionsFromVersion",
    value: {
      actionTracingId,
      invalidatedVersion: invalidatedVersion ?? UNRESOLVED_VERSION,
      ...(markedTransactionId != null ? { markedTransactionId } : {}),
    },
  } as { name: "invalidateUpdateActionsFromVersion"; value: MarkerValue<"invalidatedVersion"> };
}

// Whether the action is an invalidateUpdateActionsFromVersion or revalidateUpdateActionsFromVersion
// marker (see UpdateActionsValidityAction). They are sent in a request of their own (see sliceAppropriateBatchCount).
export function isValidityMarker(action: { name: string }): action is UpdateActionsValidityAction {
  return (
    action.name === "invalidateUpdateActionsFromVersion" ||
    action.name === "revalidateUpdateActionsFromVersion"
  );
}

// Redoes the segmentation changes of exactly one earlier version of this layer, which were undone
// by invalidateUpdateActionsFromVersion. For a version, the last of the two actions wins.
export function revalidateUpdateActionsFromVersion(
  revalidatedVersion: number | null,
  actionTracingId: string,
  markedTransactionId?: string,
) {
  return {
    name: "revalidateUpdateActionsFromVersion",
    value: {
      actionTracingId,
      revalidatedVersion: revalidatedVersion ?? UNRESOLVED_VERSION,
      ...(markedTransactionId != null ? { markedTransactionId } : {}),
    },
  } as { name: "revalidateUpdateActionsFromVersion"; value: MarkerValue<"revalidatedVersion"> };
}

// The version of a marker that refers to a transaction (see markedTransactionId).
export const UNRESOLVED_VERSION = -1;
type MarkerValue<VersionKey extends string> = { actionTracingId: string } & {
  [K in VersionKey]: number;
} & {
  // Frontend only: the save queue transaction of the marked edit, while its version is
  // UNRESOLVED_VERSION. Never sent.
  markedTransactionId?: string;
};

// The version a marker marks, or UNRESOLVED_VERSION.
export function markedVersionOf(
  action:
    | InvalidateUpdateActionsFromVersionUpdateAction
    | RevalidateUpdateActionsFromVersionUpdateAction,
): number {
  return action.name === "invalidateUpdateActionsFromVersion"
    ? action.value.invalidatedVersion
    : action.value.revalidatedVersion;
}

export function LEGACY_updateSegmentGroups(
  segmentGroups: Array<SegmentGroup>,
  actionTracingId: string,
) {
  return {
    name: "updateSegmentGroups",
    value: {
      actionTracingId,
      segmentGroups,
    },
  } as const;
}

export function updateSegmentGroupsExpandedState(
  groupIds: number[],
  areExpanded: boolean,
  actionTracingId: string,
) {
  return {
    name: "updateSegmentGroupsExpandedState",
    value: {
      actionTracingId,
      groupIds,
      areExpanded,
    },
  } as const;
}

export function updateTreeGroupsExpandedState(
  groupIds: number[],
  areExpanded: boolean,
  actionTracingId: string,
) {
  return {
    name: "updateTreeGroupsExpandedState",
    value: {
      actionTracingId,
      groupIds,
      areExpanded,
    },
  } as const;
}

export function updateSegmentGroupVisibilityVolumeAction(
  groupId: number | null,
  isVisible: boolean,
  actionTracingId: string,
) {
  return {
    name: "updateSegmentGroupVisibility",
    value: {
      actionTracingId,
      groupId,
      isVisible,
    },
  } as const;
}

export function updateTreeGroups(treeGroups: Array<TreeGroup>, actionTracingId: string) {
  return {
    name: "updateTreeGroups",
    value: {
      actionTracingId,
      treeGroups,
    },
  } as const;
}
export function revertToVersion(version: number) {
  return {
    name: "revertToVersion",
    value: {
      sourceVersion: version,
    },
  } as const;
}
export function removeFallbackLayer(actionTracingId: string) {
  return {
    name: "removeFallbackLayer",
    value: {
      actionTracingId,
    },
  } as const;
}
export function updateCameraAnnotation(
  editPosition: Vector3,
  editPositionAdditionalCoordinates: AdditionalCoordinate[] | null,
  editRotation: Vector3,
  zoomLevel: number,
) {
  return {
    name: "updateCamera",
    value: {
      editPosition,
      editRotation,
      zoomLevel,
      editPositionAdditionalCoordinates,
    },
  } as const;
}

export function updateTdCamera() {
  return {
    name: "updateTdCamera",
    value: {},
  } as const;
}
export function serverCreateTracing(timestamp: number) {
  return {
    name: "createTracing",
    value: {
      actionTimestamp: timestamp,
    },
  } as const;
}
export function updateMappingName(
  mappingName: string | null | undefined,
  isEditable: boolean | null | undefined,
  isLocked: boolean | undefined,
  actionTracingId: string,
) {
  return {
    name: "updateMappingName",
    value: {
      actionTracingId,
      mappingName,
      isEditable,
      isLocked,
    },
  } as const;
}
export function splitAgglomerate(
  segmentId1: bigint, // will keep its agglomerate id
  segmentId2: bigint, // will get a new agglomerate id
  agglomerateId: bigint,
  actionTracingId: string,
): {
  /*
   * Removes the edges between segmentId1 and segmentId2 that exist in the agglomerate graph.
   * If the edge removal leads to an actual split of the two agglomerates,
   * the agglomerate that belongs to segmentId1 will keep its agglomerate id.
   * The other agglomerate will be assigned a new id (largestAgglomerateId + 1).
   */
  name: "splitAgglomerate";
  value: {
    actionTracingId: string;
    // bigint | number (not just bigint): older persisted update actions may still have a plain
    // number here, since they predate these fields' migration to bigint.
    segmentId1: bigint | number | undefined;
    segmentId2: bigint | number | undefined;
    // agglomerateId is needed in live collab setting to notice changes of loaded agglomerates done by other users.
    // Kept up-to-date in save queue by updateSaveQueueEntriesToStateAfterRebase saga. It may be undefined in old update actions.
    agglomerateId?: bigint | number | undefined;
    // For backwards compatibility reasons,
    // older segments are defined using their positions (and mag)
    // instead of their unmapped ids.
    segmentPosition1?: Vector3 | undefined;
    segmentPosition2?: Vector3 | undefined;
    mag?: Vector3; // Unused in back-end but may exist in older update actions
  };
} {
  return {
    name: "splitAgglomerate",
    value: {
      actionTracingId,
      segmentId1,
      segmentId2,
      agglomerateId,
    },
  } as const;
}
export function mergeAgglomerate(
  segmentId1: bigint, // source
  segmentId2: bigint, // target (will be "swallowed" by source)
  agglomerateId1: bigint,
  agglomerateId2: bigint,
  actionTracingId: string,
): {
  /*
   * Merges the agglomerates that belong to segmentId1 and segmentId2.
   * The agglomerate that belongs to segmentId1 will keep its agglomerate id.
   */
  name: "mergeAgglomerate";
  value: {
    actionTracingId: string;
    // bigint | number (not just bigint): older persisted update actions may still have a plain
    // number here, since they predate these fields' migration to bigint.
    segmentId1: bigint | number | undefined;
    segmentId2: bigint | number | undefined;
    // agglomerateId1 and agglomerateId2 are needed in live collab setting to notice changes of loaded agglomerates done by other users.
    // Kept up-to-date in save queue by updateSaveQueueEntriesToStateAfterRebase saga. Might be undefined in case of old update actions.
    agglomerateId1?: bigint | number;
    agglomerateId2?: bigint | number;
    // For backwards compatibility reasons,
    // older segments are defined using their positions (and mag)
    // instead of their unmapped ids.
    segmentPosition1?: Vector3 | undefined;
    segmentPosition2?: Vector3 | undefined;
    mag?: Vector3;
  };
} {
  return {
    name: "mergeAgglomerate",
    value: {
      actionTracingId,
      segmentId1,
      segmentId2,
      agglomerateId1,
      agglomerateId2,
    },
  } as const;
}

type AnnotationLayerCreationParameters = {
  typ: "Skeleton" | "Volume";
  name: string | null | undefined;
  autoFallbackLayer?: boolean;
  fallbackLayerName?: string | null | undefined;
  mappingName?: string | null | undefined;
  magRestrictions?: APIMagRestrictions | null | undefined;
};

export function addLayerToAnnotation(parameters: AnnotationLayerCreationParameters) {
  return {
    name: "addLayerToAnnotation",
    value: { layerParameters: parameters },
  } as const;
}

export function deleteAnnotationLayer(
  tracingId: string,
  layerName: string,
  typ: "Skeleton" | "Volume",
) {
  return {
    name: "deleteLayerFromAnnotation",
    value: { tracingId, layerName, typ },
  } as const;
}

export function updateAnnotationLayerName(tracingId: string, newLayerName: string) {
  return {
    name: "updateLayerMetadata",
    value: { tracingId, layerName: newLayerName },
  } as const;
}

export function updateMetadataOfAnnotation(description: string) {
  return {
    name: "updateMetadataOfAnnotation",
    value: { description },
  } as const;
}

// A saved thumbnail is referenced by its version, so that no image data has to be sent again
// (e.g. when a deleted bookmark is restored by undo). Otherwise, the local thumbnails are sent
// and their thumbnailSavedAtVersion is set to the version of the save request, see addVersionNumbers.
// The server validates the versions and strips the image data from the stored update actions.
function getThumbnailUpdate(bookmark: APIAnnotationBookmark) {
  return bookmark.thumbnailSavedAtVersion != null
    ? {
        largeThumbnailDataBase64: null,
        smallThumbnailDataBase64: null,
        thumbnailSavedAtVersion: bookmark.thumbnailSavedAtVersion,
        thumbnailViewport: bookmark.thumbnailViewport,
      }
    : {
        largeThumbnailDataBase64: bookmark.largeThumbnailDataBase64,
        smallThumbnailDataBase64: bookmark.smallThumbnailDataBase64,
        thumbnailSavedAtVersion: null as number | null,
        thumbnailViewport: bookmark.thumbnailViewport,
      };
}

export function addBookmark(bookmark: APIAnnotationBookmark) {
  return {
    name: "addBookmark",
    value: {
      id: bookmark.id,
      created: bookmark.created,
      name: bookmark.name,
      description: bookmark.description,
      state: bookmark.state,
      // Set to the version of the save request when it is sent, see addVersionNumbers.
      createdAtVersion: null as number | null,
      metadata: enforceValidMetadata(bookmark.metadata),
      ...getThumbnailUpdate(bookmark),
    },
  } as const;
}

// Only the passed properties are changed. null clears them.
export function updateBookmark(
  id: number,
  changes: { name?: string | null; description?: string | null },
) {
  return {
    name: "updateBookmark",
    value: { id, ...changes },
  } as const;
}

export function updateMetadataOfBookmark(
  id: number,
  upsertEntriesByKey: Array<MetadataEntryProto>,
  removeEntriesByKey: Array<string>,
) {
  return {
    name: "updateMetadataOfBookmark",
    value: {
      id,
      upsertEntriesByKey: enforceValidMetadata(upsertEntriesByKey),
      removeEntriesByKey,
    },
  } as const;
}

export function updateBookmarkState(id: number, state: APIAnnotationBookmarkState) {
  return {
    name: "updateBookmarkState",
    value: { id, state },
  } as const;
}

export function updateBookmarkThumbnail(bookmark: APIAnnotationBookmark) {
  return {
    name: "updateBookmarkThumbnail",
    value: { id: bookmark.id, ...getThumbnailUpdate(bookmark) },
  } as const;
}

export function deleteBookmark(id: number) {
  return {
    name: "deleteBookmark",
    value: { id },
  } as const;
}

function enforceValidMetadata(metadata: MetadataEntryProto[]): MetadataEntryProto[] {
  // We do not want to save metadata with duplicate keys. Validation errors
  // will warn the user in case this exists. However, we allow duplicate keys in the
  // redux store to avoid losing information while the user is editing something.
  // Instead, entries with duplicate keys are filtered here so that the back-end will
  // not see this.
  // If the user chooses to ignore the warnings, only the first appearance of a key
  // is saved to the back-end.
  const keySet = new Set();
  const filteredProps = [];
  for (const prop of metadata) {
    if (!keySet.has(prop.key)) {
      keySet.add(prop.key);
      filteredProps.push(prop);
    }
  }
  return filteredProps;
}
