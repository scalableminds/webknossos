import Deferred from "libs/async/deferred";
import noop from "lodash-es/noop";
import type { Dispatch } from "redux";
import { batchActions } from "redux-batched-actions";
import type {
  AdditionalCoordinate,
  AnnotationCollaborationMode,
  APIAnnotationBookmark,
  APIAnnotationBookmarkState,
  APIAnnotationVisibility,
  APIDataLayer,
  APIDataset,
  APIMeshFileInfo,
  EditableLayerProperties,
  MetadataEntryProto,
} from "types/api_types";
import type { MappingType, Vector3 } from "viewer/constants";
import Constants from "viewer/constants";
import type {
  Annotation,
  MipLayerConfig,
  UserBoundingBox,
  UserBoundingBoxWithoutId,
  UserBoundingBoxWithoutIdMaybe,
} from "viewer/store";
import type { Action } from "./actions";
import type { InitializeSkeletonTracingAction } from "./skeletontracing_actions";
import type {
  InitializeEditableMappingAction,
  InitializeVolumeTracingAction,
} from "./volumetracing_actions";

type InitializeAnnotationAction = ReturnType<typeof initializeAnnotationAction>;
type InitializationAction =
  | InitializeAnnotationAction
  | InitializeSkeletonTracingAction
  | InitializeVolumeTracingAction
  | InitializeEditableMappingAction;

// This BatchedAnnotationInitializationAction should be used
// when initializing the annotation. This is important especially when
// switching between annotation versions with the version-restore view.
// Otherwise, there can be listeners that act too eagerly after the first
// initialization action was dispatched and try to access data that is not
// there yet (because the other initialization actions were not dispatched yet).
export type BatchedAnnotationInitializationAction = {
  type: "INITIALIZE_ANNOTATION_WITH_TRACINGS";
  payload: InitializationAction[];
  meta: {
    batch: true;
  };
};
export type SetAnnotationNameAction = ReturnType<typeof setAnnotationNameAction>;
type SetAnnotationVisibilityAction = ReturnType<typeof setAnnotationVisibilityAction>;
export type EditAnnotationLayerAction = ReturnType<typeof editAnnotationLayerAction>;
export type SetAnnotationDescriptionAction = ReturnType<typeof setAnnotationDescriptionAction>;
export type AddBookmarkAction = ReturnType<typeof addBookmarkAction>;
export type SetBookmarkCreatedAtVersionAction = ReturnType<
  typeof setBookmarkCreatedAtVersionAction
>;
type UpdateBookmarkMetadataAction = ReturnType<typeof updateBookmarkMetadataAction>;
type SetBookmarkMetadataAction = ReturnType<typeof setBookmarkMetadataAction>;
type SetBookmarkNameAction = ReturnType<typeof setBookmarkNameAction>;
type SetBookmarkDescriptionAction = ReturnType<typeof setBookmarkDescriptionAction>;
type DeleteBookmarkAction = ReturnType<typeof deleteBookmarkAction>;
type SetBookmarkStateAction = ReturnType<typeof setBookmarkStateAction>;
type SetBookmarkThumbnailAction = ReturnType<typeof setBookmarkThumbnailAction>;
type SetBookmarksAction = ReturnType<typeof setBookmarksAction>;
export type SetBookmarkThumbnailSavedAtVersionAction = ReturnType<
  typeof setBookmarkThumbnailSavedAtVersionAction
>;
type SetAnnotationAllowUpdateAction = ReturnType<
  typeof setIsUpdatingAnnotationCurrentlyAllowedAction
>;
type SetUserBoundingBoxesAction = ReturnType<typeof setUserBoundingBoxesAction>;
type FinishedResizingUserBoundingBoxAction = ReturnType<
  typeof finishedResizingUserBoundingBoxAction
>;
type AddUserBoundingBoxesAction = ReturnType<typeof addUserBoundingBoxesAction>;
export type AddNewUserBoundingBox = ReturnType<typeof addUserBoundingBoxAction>;
export type ChangeUserBoundingBoxAction = ReturnType<typeof changeUserBoundingBoxAction>;
type DeleteUserBoundingBox = ReturnType<typeof deleteUserBoundingBoxAction>;
export type SetMipForBBoxAction = ReturnType<typeof setMipForBBoxAction>;
export type RemoveMipForBBoxAction = ReturnType<typeof removeMipForBBoxAction>;
export type RemoveMipLayerForBBoxAction = ReturnType<typeof removeMipLayerForBBoxAction>;
export type LoadMipAction = ReturnType<typeof loadMipAction>;
export type UpdateMeshVisibilityAction = ReturnType<typeof updateMeshVisibilityAction>;
export type UpdateMeshOpacityAction = ReturnType<typeof updateMeshOpacityAction>;
export type MaybeFetchMeshFilesAction = ReturnType<typeof maybeFetchMeshFilesAction>;
export type TriggerMeshDownloadAction = ReturnType<typeof triggerMeshDownloadAction>;
export type TriggerMeshesDownloadAction = ReturnType<typeof triggerMeshesDownloadAction>;
export type RefreshMeshesAction = ReturnType<typeof refreshMeshesAction>;
export type RefreshMeshAction = ReturnType<typeof refreshMeshAction>;
export type StartedLoadingMeshAction = ReturnType<typeof startedLoadingMeshAction>;
export type FinishedLoadingMeshAction = ReturnType<typeof finishedLoadingMeshAction>;
export type UpdateMeshFileListAction = ReturnType<typeof updateMeshFileListAction>;
export type UpdateCurrentMeshFileAction = ReturnType<typeof updateCurrentMeshFileAction>;
export type RemoveMeshAction = ReturnType<typeof removeMeshAction>;
export type AddAdHocMeshAction = ReturnType<typeof addAdHocMeshAction>;
export type AddPrecomputedMeshAction = ReturnType<typeof addPrecomputedMeshAction>;
export type SetCollaborationModeAction = ReturnType<typeof setCollaborationModeAction>;

export type AnnotationActionTypes =
  | InitializeAnnotationAction
  | BatchedAnnotationInitializationAction
  | SetAnnotationNameAction
  | SetAnnotationVisibilityAction
  | EditAnnotationLayerAction
  | SetAnnotationDescriptionAction
  | AddBookmarkAction
  | SetBookmarkCreatedAtVersionAction
  | UpdateBookmarkMetadataAction
  | SetBookmarkMetadataAction
  | SetBookmarkNameAction
  | SetBookmarkDescriptionAction
  | DeleteBookmarkAction
  | SetBookmarkStateAction
  | SetBookmarkThumbnailAction
  | SetBookmarksAction
  | SetBookmarkThumbnailSavedAtVersionAction
  | SetAnnotationAllowUpdateAction
  | SetUserBoundingBoxesAction
  | ChangeUserBoundingBoxAction
  | FinishedResizingUserBoundingBoxAction
  | AddNewUserBoundingBox
  | DeleteUserBoundingBox
  | AddUserBoundingBoxesAction
  | MaybeFetchMeshFilesAction
  | UpdateMeshVisibilityAction
  | UpdateMeshOpacityAction
  | TriggerMeshDownloadAction
  | TriggerMeshesDownloadAction
  | RefreshMeshesAction
  | RefreshMeshAction
  | StartedLoadingMeshAction
  | FinishedLoadingMeshAction
  | UpdateMeshFileListAction
  | UpdateCurrentMeshFileAction
  | RemoveMeshAction
  | AddAdHocMeshAction
  | AddPrecomputedMeshAction
  | SetCollaborationModeAction
  | SetMipForBBoxAction
  | RemoveMipForBBoxAction
  | RemoveMipLayerForBBoxAction
  | LoadMipAction;

export type UserBoundingBoxAction =
  | SetUserBoundingBoxesAction
  | AddNewUserBoundingBox
  | DeleteUserBoundingBox
  | AddUserBoundingBoxesAction
  | FinishedResizingUserBoundingBoxAction;

export const AllUserBoundingBoxActions: Action["type"][] = [
  "SET_USER_BOUNDING_BOXES",
  "ADD_NEW_USER_BOUNDING_BOX",
  "CHANGE_USER_BOUNDING_BOX",
  "FINISHED_RESIZING_USER_BOUNDING_BOX",
  "DELETE_USER_BOUNDING_BOX",
  "ADD_USER_BOUNDING_BOXES",
];

// User changes to bookmarks, which can be undone (see undo_saga.ts).
export const BookmarkUndoRelevantActions: Action["type"][] = [
  "ADD_BOOKMARK",
  "DELETE_BOOKMARK",
  "SET_BOOKMARK_NAME",
  "SET_BOOKMARK_DESCRIPTION",
  "SET_BOOKMARK_METADATA",
  "SET_BOOKMARK_STATE",
  "SET_BOOKMARK_THUMBNAIL",
];

// Actions whose effect on annotation-level data (layer names, description, bookmarks) should be
// diffed into the save queue, mirroring SkeletonTracingSaveRelevantActions /
// VolumeTracingSaveRelevantActions.
export const AnnotationMetadataSaveRelevantActions: Action["type"][] = [
  "EDIT_ANNOTATION_LAYER",
  "SET_ANNOTATION_DESCRIPTION",
  ...BookmarkUndoRelevantActions,
  // Not undo-relevant itself, as it is dispatched by undo/redo.
  "SET_BOOKMARKS",
];

export const initializeAnnotationAction = (annotation: Annotation) =>
  ({
    type: "INITIALIZE_ANNOTATION",
    annotation,
  }) as const;

export const batchedAnnotationInitializationAction = (actions: Array<InitializationAction>) =>
  batchActions(
    actions,
    "INITIALIZE_ANNOTATION_WITH_TRACINGS",
  ) as unknown as BatchedAnnotationInitializationAction;

export const setAnnotationNameAction = (name: string) =>
  ({
    type: "SET_ANNOTATION_NAME",
    name,
  }) as const;

export const setAnnotationVisibilityAction = (visibility: APIAnnotationVisibility) =>
  ({
    type: "SET_ANNOTATION_VISIBILITY",
    visibility,
  }) as const;

export const editAnnotationLayerAction = (
  tracingId: string,
  layerProperties: EditableLayerProperties,
) =>
  ({
    type: "EDIT_ANNOTATION_LAYER",
    tracingId,
    layerProperties,
  }) as const;

export const setAnnotationDescriptionAction = (description: string) =>
  ({
    type: "SET_ANNOTATION_DESCRIPTION",
    description,
  }) as const;

export const addBookmarkAction = (bookmark: APIAnnotationBookmark) =>
  ({
    type: "ADD_BOOKMARK",
    bookmark,
  }) as const;

export const updateBookmarkMetadataAction = (
  bookmarkId: number,
  upsertEntriesByKey: MetadataEntryProto[],
  removeEntriesByKey: string[],
) =>
  ({
    type: "UPDATE_BOOKMARK_METADATA",
    bookmarkId,
    upsertEntriesByKey,
    removeEntriesByKey,
  }) as const;

export const setBookmarkNameAction = (bookmarkId: number, name: string | null) =>
  ({
    type: "SET_BOOKMARK_NAME",
    bookmarkId,
    name,
  }) as const;

// A null description clears it.
export const setBookmarkDescriptionAction = (bookmarkId: number, description: string | null) =>
  ({
    type: "SET_BOOKMARK_DESCRIPTION",
    bookmarkId,
    description,
  }) as const;

// Replaces the whole list, so that the order of the entries is kept while editing.
export const setBookmarkMetadataAction = (bookmarkId: number, metadata: MetadataEntryProto[]) =>
  ({
    type: "SET_BOOKMARK_METADATA",
    bookmarkId,
    metadata,
  }) as const;

export const deleteBookmarkAction = (bookmarkId: number) =>
  ({
    type: "DELETE_BOOKMARK",
    bookmarkId,
  }) as const;

export type BookmarkThumbnail = Pick<
  APIAnnotationBookmark,
  | "smallThumbnailDataBase64"
  | "largeThumbnailDataBase64"
  | "thumbnailSavedAtVersion"
  | "thumbnailViewport"
  | "thumbnailId"
>;

// A newly captured thumbnail has no thumbnailSavedAtVersion until it was saved.
export const setBookmarkStateAction = (
  bookmarkId: number,
  state: APIAnnotationBookmarkState,
  thumbnail: BookmarkThumbnail | null,
) =>
  ({
    type: "SET_BOOKMARK_STATE",
    bookmarkId,
    state,
    thumbnail,
  }) as const;

// See setBookmarkStateAction.
export const setBookmarkThumbnailAction = (bookmarkId: number, thumbnail: BookmarkThumbnail) =>
  ({
    type: "SET_BOOKMARK_THUMBNAIL",
    bookmarkId,
    thumbnail,
  }) as const;

// Replaces all bookmarks, used by undo/redo.
export const setBookmarksAction = (bookmarks: APIAnnotationBookmark[]) =>
  ({
    type: "SET_BOOKMARKS",
    bookmarks,
  }) as const;

// Marks the saved thumbnail, unless the bookmark got another thumbnail in the meantime.
export const setBookmarkThumbnailSavedAtVersionAction = (
  bookmarkId: number,
  thumbnailSavedAtVersion: number,
  savedLargeThumbnailDataBase64: string,
) =>
  ({
    type: "SET_BOOKMARK_THUMBNAIL_SAVED_AT_VERSION",
    bookmarkId,
    thumbnailSavedAtVersion,
    savedLargeThumbnailDataBase64,
  }) as const;

export const setBookmarkCreatedAtVersionAction = (bookmarkId: number, createdAtVersion: number) =>
  ({
    type: "SET_BOOKMARK_CREATED_AT_VERSION",
    bookmarkId,
    createdAtVersion,
  }) as const;

export const setIsUpdatingAnnotationCurrentlyAllowedAction = (currentlyAllowUpdate: boolean) =>
  ({
    type: "SET_ANNOTATION_ALLOW_UPDATE",
    currentlyAllowUpdate,
  }) as const;

// Strictly speaking this is no annotation action but a tracing action, as the boundingBox is saved with
// the tracing, hence no ANNOTATION in the action type.
export const setUserBoundingBoxesAction = (userBoundingBoxes: Array<UserBoundingBox>) =>
  ({
    type: "SET_USER_BOUNDING_BOXES",
    userBoundingBoxes,
  }) as const;

export const changeUserBoundingBoxAction = (id: number, newProps: UserBoundingBoxWithoutIdMaybe) =>
  ({
    type: "CHANGE_USER_BOUNDING_BOX",
    id,
    newProps,
  }) as const;

export const finishedResizingUserBoundingBoxAction = (id: number) =>
  ({
    type: "FINISHED_RESIZING_USER_BOUNDING_BOX",
    id,
  }) as const;

export const addUserBoundingBoxAction = (
  newBoundingBox: Partial<UserBoundingBoxWithoutId> | null | undefined,
  center: Vector3 | undefined,
  // Callers must reserve an id up front (e.g., via dispatchGetNewIdAsync with the
  // "BoundingBox" domain) to avoid id collisions in collaborative annotations.
  id: number,
) =>
  ({
    type: "ADD_NEW_USER_BOUNDING_BOX",
    newBoundingBox,
    center,
    id,
  }) as const;

export const deleteUserBoundingBoxAction = (id: number) =>
  ({
    type: "DELETE_USER_BOUNDING_BOX",
    id,
  }) as const;

export const setMipForBBoxAction = (id: number, config: MipLayerConfig) =>
  ({
    type: "SET_MIP_FOR_BBOX",
    id,
    config,
  }) as const;

export const removeMipForBBoxAction = (id: number) =>
  ({
    type: "REMOVE_MIP_FOR_BBOX",
    id,
  }) as const;

export const removeMipLayerForBBoxAction = (id: number, layerName: string) =>
  ({
    type: "REMOVE_MIP_LAYER_FOR_BBOX",
    id,
    layerName,
  }) as const;

// Dispatched by scene_controller when a new MIP layer slot is ready for data download.
// The MIP saga picks this up, downloads the data, and calls volume.receiveLayerData.
export const loadMipAction = (bboxId: number, bbox: UserBoundingBox, config: MipLayerConfig) =>
  ({
    type: "LOAD_MIP",
    bboxId,
    bbox,
    config,
  }) as const;

export const addUserBoundingBoxesAction = (
  userBoundingBoxes: Array<UserBoundingBox>,
  boundingBoxIds: number[],
) =>
  ({
    type: "ADD_USER_BOUNDING_BOXES",
    userBoundingBoxes,
    boundingBoxIds,
  }) as const;

export const updateMeshVisibilityAction = (
  layerName: string,
  id: bigint,
  visibility: boolean,
  additionalCoordinates?: AdditionalCoordinate[] | undefined | null,
) =>
  ({
    type: "UPDATE_MESH_VISIBILITY",
    layerName,
    id,
    visibility,
    additionalCoordinates,
  }) as const;

export const updateMeshOpacityAction = (layerName: string, id: bigint, opacity: number) =>
  ({
    type: "UPDATE_MESH_OPACITY",
    id,
    layerName,
    opacity,
  }) as const;

export const maybeFetchMeshFilesAction = (
  segmentationLayer: APIDataLayer | null | undefined,
  dataset: APIDataset,
  mustRequest: boolean,
  autoActivate: boolean = true,
  callback: (meshes: Array<APIMeshFileInfo>) => void = noop,
) =>
  ({
    type: "MAYBE_FETCH_MESH_FILES",
    segmentationLayer,
    dataset,
    mustRequest,
    autoActivate,
    callback,
  }) as const;

export const triggerMeshDownloadAction = (
  segmentName: string,
  segmentId: bigint,
  layerName: string,
) =>
  ({
    type: "TRIGGER_MESH_DOWNLOAD",
    segmentName,
    segmentId,
    layerName,
  }) as const;

export const triggerMeshesDownloadAction = (
  segmentsArray: Array<{ segmentName: string; segmentId: bigint; layerName: string }>,
) =>
  ({
    type: "TRIGGER_MESHES_DOWNLOAD",
    segmentsArray,
  }) as const;

export const refreshMeshesAction = () =>
  ({
    type: "REFRESH_MESHES",
  }) as const;

export const refreshMeshAction = (layerName: string, segmentId: bigint) =>
  ({
    type: "REFRESH_MESH",
    layerName,
    segmentId,
  }) as const;

export const startedLoadingMeshAction = (layerName: string, segmentId: bigint) =>
  ({
    type: "STARTED_LOADING_MESH",
    layerName,
    segmentId,
  }) as const;

export const finishedLoadingMeshAction = (layerName: string, segmentId: bigint) =>
  ({
    type: "FINISHED_LOADING_MESH",
    layerName,
    segmentId,
  }) as const;

export const updateMeshFileListAction = (layerName: string, meshFiles: Array<APIMeshFileInfo>) =>
  ({
    type: "UPDATE_MESH_FILE_LIST",
    layerName,
    meshFiles,
  }) as const;

export const updateCurrentMeshFileAction = (
  layerName: string,
  meshFileName: string | null | undefined,
) =>
  ({
    type: "UPDATE_CURRENT_MESH_FILE",
    layerName,
    meshFileName,
  }) as const;

export const removeMeshAction = (layerName: string, segmentId: bigint) =>
  ({
    type: "REMOVE_MESH",
    layerName,
    segmentId,
  }) as const;

export const addAdHocMeshAction = (
  layerName: string,
  segmentId: bigint,
  seedPosition: Vector3,
  seedAdditionalCoordinates: AdditionalCoordinate[] | undefined | null,
  mappingName: string | null | undefined,
  mappingType: MappingType | null | undefined,
  magIndex: number,
  isSplitByUnmappedSegment: boolean,
  opacity: number | undefined,
  isVisible: boolean | undefined,
) =>
  ({
    type: "ADD_AD_HOC_MESH",
    layerName,
    segmentId,
    seedPosition,
    seedAdditionalCoordinates,
    mappingName,
    mappingType,
    magIndex,
    isSplitByUnmappedSegment,
    opacity: opacity ?? Constants.DEFAULT_MESH_OPACITY,
    isVisible: isVisible ?? true,
  }) as const;

export const addPrecomputedMeshAction = (
  layerName: string,
  segmentId: bigint,
  seedPosition: Vector3,
  seedAdditionalCoordinates: AdditionalCoordinate[] | undefined | null,
  meshFileName: string,
  mappingName: string | null | undefined,
  opacity: number | undefined,
  isVisible: boolean | undefined,
) =>
  ({
    type: "ADD_PRECOMPUTED_MESH",
    layerName,
    segmentId,
    seedPosition,
    seedAdditionalCoordinates,
    meshFileName,
    mappingName,
    opacity: opacity ?? Constants.DEFAULT_MESH_OPACITY,
    isVisible: isVisible ?? true,
  }) as const;

export const setCollaborationModeAction = (collaborationMode: AnnotationCollaborationMode) =>
  ({
    type: "SET_COLLABORATION_MODE",
    collaborationMode,
  }) as const;

export const showManyBucketUpdatesWarningAction = () =>
  ({
    type: "SHOW_MANY_BUCKET_UPDATES_WARNING",
  }) as const;

export const dispatchMaybeFetchMeshFilesAsync = async (
  dispatch: Dispatch<any>,
  segmentationLayer: APIDataLayer | null | undefined,
  dataset: APIDataset,
  mustRequest: boolean,
  autoActivate: boolean = true,
): Promise<Array<APIMeshFileInfo>> => {
  const readyDeferred = new Deferred<APIMeshFileInfo[], unknown>();
  const action = maybeFetchMeshFilesAction(
    segmentationLayer,
    dataset,
    mustRequest,
    autoActivate,
    (meshes) => readyDeferred.resolve(meshes),
  );
  dispatch(action);
  return readyDeferred.promise();
};
