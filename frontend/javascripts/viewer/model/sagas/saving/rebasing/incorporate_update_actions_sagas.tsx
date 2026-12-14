import { getUpdateActionLog } from "admin/rest_api";
import { Button } from "antd";
import Toast from "libs/toast";
import { getUid } from "libs/uid_generator";
import { addToNestedMap } from "libs/utils";
import { actionChannel, call, put } from "typed-redux-saga";
import type { APIUpdateActionBatch, APIViewport } from "types/api_types";
import type { BucketAddress } from "viewer/constants";
import { getSegmentationLayerByName } from "viewer/model/accessors/dataset_accessor";
import {
  getAllLoadedMeshes,
  getVolumeTracingById,
} from "viewer/model/accessors/volumetracing_accessor";
import {
  addBookmarkAction,
  type BookmarkThumbnail,
  deleteBookmarkAction,
  editAnnotationLayerAction,
  setAnnotationDescriptionAction,
  setBookmarkDescriptionAction,
  setBookmarkNameAction,
  setBookmarkStateAction,
  setBookmarkThumbnailAction,
  setIsUpdatingAnnotationCurrentlyAllowedAction,
  updateBookmarkMetadataAction,
} from "viewer/model/actions/annotation_actions";
import {
  ensureLayerMappingsAreLoadedAction,
  type SetLayerMappingsAction,
} from "viewer/model/actions/dataset_actions";
import { setVersionNumberAction } from "viewer/model/actions/save_actions";
import { setMappingAction, setMappingDataAction } from "viewer/model/actions/settings_actions";
import { applySkeletonUpdateActionsFromServerAction } from "viewer/model/actions/skeletontracing_actions";
import {
  applyVolumeUpdateActionsFromServerAction,
  setHasEditableMappingAction,
  setHasSegmentIndexAction,
  setMappingIsLockedAction,
} from "viewer/model/actions/volumetracing_actions";
import type { DataBucket } from "viewer/model/bucket_data_handling/bucket";
import { globalPositionToBucketPositionWithMag } from "viewer/model/helpers/position_converter";
import type { Saga } from "viewer/model/sagas/effect_generators";
import { select, take } from "viewer/model/sagas/effect_generators";
import { markedVersionOf } from "viewer/model/sagas/volume/update_actions";
import { decodeBucketDiffBase64 } from "viewer/model/volumetracing/core/bucket_diff";
import { bucketKey as journalBucketKey } from "viewer/model/volumetracing/core/volume_journal";
import { Model } from "viewer/singletons";
import {
  splitAgglomeratesInMapping,
  updateMappingWithMerge,
} from "../../volume/proofreading/local_mapping_update_sagas";
import {
  reconcileMultiCutSelectionAfterForeignMerge,
  reconcileMultiCutSelectionAfterForeignSplit,
} from "../../volume/proofreading/multi_split_selection_sagas";
import type { PreservedMeshDisplayProps } from "../../volume/proofreading/proofreading_types";
import { getMeshDisplayPropsByOldAgglomerateId } from "../../volume/proofreading/segment_and_mesh_refresh_sagas";
import type { MeshRefreshCollector, SplitInfo } from "./mesh_refresh_collector";
import type { ApplyingUpdatesResult, RebasingFailure } from "./rebasing_types";

const ANNOTATION_REVERTED_TOAST_KEY = "annotation_reverted_warning";
const ANNOTATION_STRUCTURE_CHANGED_TOAST_KEY = "annotation_structure_changed_warning";
const SEGMENTATION_UNDONE_TOAST_KEY = "segmentation_undone_warning";

function* lockAnnotationAndShowReloadToast(toastKey: string, message: string) {
  yield* put(setIsUpdatingAnnotationCurrentlyAllowedAction(false));
  Toast.error(message, {
    sticky: true,
    key: toastKey,
    customFooter: (
      <Button type="primary" size="small" onClick={() => window.location.reload()}>
        Reload Page
      </Button>
    ),
  });
}

// Stored update actions don't carry thumbnail data, only their thumbnailSavedAtVersion (unset if the
// bookmark has no thumbnails). Unsaved actions of the user still carry the local thumbnails
// (or reference saved ones).
function getIncorporatedBookmarkThumbnail(value: {
  smallThumbnailDataBase64?: string | null;
  largeThumbnailDataBase64?: string | null;
  thumbnailSavedAtVersion?: number | null;
  thumbnailViewport?: APIViewport | null;
}): BookmarkThumbnail {
  const largeThumbnailDataBase64 = value.largeThumbnailDataBase64 ?? null;
  const thumbnailSavedAtVersion = value.thumbnailSavedAtVersion ?? null;
  return {
    smallThumbnailDataBase64: value.smallThumbnailDataBase64 ?? null,
    largeThumbnailDataBase64,
    thumbnailSavedAtVersion,
    thumbnailViewport: value.thumbnailViewport ?? null,
    // The diffing baseline is reset after incorporating, so a new id does not cause a change.
    thumbnailId:
      largeThumbnailDataBase64 != null || thumbnailSavedAtVersion != null ? getUid() : null,
  };
}

function failed(failure: RebasingFailure): ApplyingUpdatesResult {
  return { success: false, failure };
}

// meshRefreshes collects the proofreading meshes that are outdated by merges and splits of other
// users. The caller removes and reloads them after the actions were applied. Pass null if the
// meshes do not need to be refreshed, e.g. for the user's own actions, because the proofreading
// saga reloads those meshes itself.
// The buckets (of all mags) that the updateBucketPartial actions of the given version touched in
// the given layer. Taken from the given batches if they contain that version (the marked version
// was saved after this session's version), otherwise read from the backend. Null if they can't be
// read. Keeping recent versions' bucket addresses in memory would avoid the request in most cases
// (see https://github.com/scalableminds/webknossos/issues/10457).
function* getBucketAddressesOfVersion(
  tracingId: string,
  version: number,
  knownBatches: APIUpdateActionBatch[],
): Saga<BucketAddress[] | null> {
  let batch = knownBatches.find((knownBatch) => knownBatch.version === version);
  if (batch == null) {
    const tracingStoreUrl = yield* select((state) => state.annotation.tracingStore.url);
    const annotationId = yield* select((state) => state.annotation.annotationId);
    // Not truncated: the truncated log keeps only one bucket action per version.
    const result = yield* call(getUpdateActionLog, tracingStoreUrl, annotationId, version, version);
    if (!result.ok || result.value.length === 0 || result.value[0].version !== version) return null;
    batch = result.value[0];
  }
  return batch.value.flatMap((action) =>
    action.name === "updateBucketPartial" && action.value.actionTracingId === tracingId
      ? [
          globalPositionToBucketPositionWithMag(
            action.value.position,
            action.value.mag,
            action.value.additionalCoordinates,
          ),
        ]
      : [],
  );
}

export function* tryToIncorporateActions(
  newerActions: APIUpdateActionBatch[],
  areUnsavedChangesOfUser: boolean,
  meshRefreshes: MeshRefreshCollector | null,
): Saga<ApplyingUpdatesResult> {
  // After all actions were incorporated, volume buckets and hdf5 mappings
  // are reloaded (if they exist and necessary). This is done as a
  // "finalization step", because it requires that the newest version is set
  // in the store annotation. Also, it only needs to happen once (instead of
  // per action).
  const refreshLayerFunctionByTracing: Record<string, () => unknown> = {};
  // Buckets that got others' partial updates, or whose edits were undone or redone. They are
  // refolded from their journal logs once all missing versions are incorporated, so that the
  // user's unsaved changes stay on top (see VolumeJournal).
  const bucketsToRefold: Set<DataBucket> = new Set();
  // Layers whose journals got entries or markers.
  const tracingsWithJournalChanges: Set<string> = new Set();
  // Buckets whose data may contain a version another user undid or redid, which their journal
  // logs can't tell (see invalidateUpdateActionsFromVersion). They are fetched again once the
  // annotation version includes the change.
  const bucketsToRefetchByTracing: Map<string, BucketAddress[]> = new Map();
  function* finalize() {
    for (const bucket of bucketsToRefold) bucket.refoldFromJournal();
    const version = yield* select((state) => state.annotation.version);
    for (const tracingId of tracingsWithJournalChanges) {
      const cube = Model.getCubeByLayerName(tracingId);
      cube.refetchBuckets(bucketsToRefetchByTracing.get(tracingId) ?? []);
      cube.trimJournal(version);
      const dataLayer = Model.getLayerByName(tracingId);
      refreshLayerFunctionByTracing[tracingId] = () => {
        dataLayer.layerRenderingManager.refresh();
      };
    }
    for (const fn of Object.values(refreshLayerFunctionByTracing)) {
      yield* call(fn);
    }
  }

  for (const actionBatch of newerActions) {
    // Per layer: maps each split segment id (segmentId1/segmentId2 of splitAgglomerate actions)
    // to the agglomerate id it belonged to before the split.
    const splitSegmentIdToOldAgglomeratePerLayer: Map<string, Map<bigint, bigint>> = new Map();
    for (const action of actionBatch.value) {
      switch (action.name) {
        /////////////
        // Updates to user-specific state can be ignored if not from the active user (areUnsavedChangesOfUser = true):
        //   Camera
        case "updateCamera":
        case "updateTdCamera": {
          // Can always be ignored as not part of the rebased state, thus no replaying of the update action needed due to rebasing.
          break;
        }
        //   Active items

        //   User specific skeleton actions -- only applied if coming from current user.
        case "updateActiveNode":
        case "updateTreeVisibility":
        case "updateTreeGroupVisibility":
        case "updateUserBoundingBoxVisibilityInSkeletonTracing":
        case "updateTreeGroupsExpandedState": {
          if (areUnsavedChangesOfUser) {
            yield* put(applySkeletonUpdateActionsFromServerAction([action]));
          }
          break;
        }
        //   User specific volume actions -- only applied if coming from current user.
        case "updateActiveSegmentId":
        case "updateSegmentVisibility":
        case "updateSegmentGroupVisibility":
        case "updateUserBoundingBoxVisibilityInVolumeTracing":
        case "updateSegmentGroupsExpandedState": {
          if (areUnsavedChangesOfUser) {
            yield* put(applyVolumeUpdateActionsFromServerAction([action]));
          }
          break;
        }
        /////////////
        // Skeleton
        /////////////
        case "createTree":
        case "updateTree":
        case "createNode":
        case "createEdge":
        case "updateNode":
        case "moveTreeComponent":
        case "deleteTree":
        case "deleteEdge":
        case "deleteNode":
        case "updateTreeEdgesVisibility":
        case "updateTreeGroups":
        // Skeleton User Bounding Boxes
        case "addUserBoundingBoxInSkeletonTracing":
        case "updateUserBoundingBoxInSkeletonTracing":
        case "deleteUserBoundingBoxInSkeletonTracing": {
          yield* put(applySkeletonUpdateActionsFromServerAction([action]));
          break;
        }

        /////////////
        // Volume
        /////////////
        case "updateBucket":
        case "updateBucketPartial": {
          const { value } = action;
          const cube = Model.getCubeByLayerName(value.actionTracingId);

          const dataLayer = Model.getLayerByName(value.actionTracingId);
          const bucketAddress = globalPositionToBucketPositionWithMag(
            value.position,
            value.mag,
            value.additionalCoordinates,
          );

          const bucket = cube.getBucket(bucketAddress);
          if (action.name === "updateBucketPartial") {
            // The user's own unsaved partial updates, re-applied during rebasing, are in the
            // journal since the edit ended (see VolumeJournal.commitOpenWrites), i.e. before
            // they were saved. Refolding the buckets that got others' updates puts them on top
            // (see finalize).
            if (areUnsavedChangesOfUser) break;
            // A bucket that isn't in the cube gets others' changes with its data. The user's
            // own unsaved ones keep their bucket in the cube until they are saved.
            if (bucket.type !== "data") break;
            // Recorded in the journal: applied to the data in finalize, or folded onto it
            // when it arrives. Partial updates never evict a bucket: that wouldn't stop a
            // request in flight, whose response would land in the bucket created anew.
            bucket.incorporatePartialUpdate(
              actionBatch.version,
              decodeBucketDiffBase64(action.value.voxelRunsBase64),
            );
            bucketsToRefold.add(bucket);
            tracingsWithJournalChanges.add(value.actionTracingId);
            break;
          }
          // Otherwise, drop the local cache and force a re-fetch. A bucket that is
          // not loaded yet may still receive backend data from before the change.
          if (bucket != null && bucket.type !== "null") {
            cube.removeBucket(bucket);
            refreshLayerFunctionByTracing[value.actionTracingId] = () => {
              dataLayer.layerRenderingManager.refresh();
            };
          }
          break;
        }
        case "deleteSegmentData": {
          const { value } = action;
          const { actionTracingId, id } = value;
          const cube = Model.getCubeByLayerName(actionTracingId);
          const dataLayer = Model.getLayerByName(actionTracingId);

          cube.removeBucketsIf((bucket) => bucket.containsValue(id));
          refreshLayerFunctionByTracing[value.actionTracingId] = () => {
            dataLayer.layerRenderingManager.refresh();
          };
          break;
        }
        case "updateLargestSegmentId":
        case "updateVolumeBucketDataHasChanged":
        case "createSegment":
        case "mergeSegmentItems":
        case "deleteSegment":
        case "updateSegmentPartial":
        case "updateMetadataOfSegment":
        case "upsertSegmentGroup":
        case "deleteSegmentGroup":
        // Volume User Bounding Boxes
        case "addUserBoundingBoxInVolumeTracing":
        case "deleteUserBoundingBoxInVolumeTracing":
        case "updateUserBoundingBoxInVolumeTracing": {
          yield* put(applyVolumeUpdateActionsFromServerAction([action]));
          break;
        }

        // Proofreading
        case "mergeAgglomerate": {
          const { actionTracingId } = action.value;
          if (action.value.agglomerateId1 == null || action.value.agglomerateId2 == null) {
            console.log(
              "Cannot apply mergeAgglomerate action due to agglomerateId1 or agglomerateId2 not being provided in the action",
              action.value,
            );
            yield* call(finalize);
            return failed({
              reason: "Cannot apply mergeAgglomerate action without agglomerate ids",
              details: { actionValue: action.value },
            });
          }
          // Legacy persisted actions may still have a plain number here instead of bigint.
          const agglomerateId1 = BigInt(action.value.agglomerateId1);
          const agglomerateId2 = BigInt(action.value.agglomerateId2);
          const activeMapping = yield* select(
            (store) => store.temporaryConfiguration.activeMappingByLayer[actionTracingId],
          );
          yield* call(
            updateMappingWithMerge,
            actionTracingId,
            activeMapping,
            agglomerateId1,
            agglomerateId2,
            !areUnsavedChangesOfUser,
          );
          if (areUnsavedChangesOfUser) {
            // As this is a self-triggered proofreading action,  the proofreading saga
            // itself takes care of reloading the meshes, no need to track this here.
            break;
          }
          // Keep an active multi-cut ("partitioned min-cut") selection consistent with this
          // foreign merge, independently of whether any mesh is loaded.
          yield* call(
            reconcileMultiCutSelectionAfterForeignMerge,
            actionTracingId,
            agglomerateId1,
            agglomerateId2,
          );
          if (meshRefreshes != null) {
            yield* call(
              recordMeshRefreshesForMerge,
              meshRefreshes,
              actionTracingId,
              agglomerateId1,
              agglomerateId2,
            );
          }
          break;
        }
        case "splitAgglomerate": {
          // If the changes are done by the local user, no need to do the partial refreshing of the mapping,
          // as this is done by the proofreading saga itself after saving the split actions.
          // Moreover, as the split actions are still needed to be saved after tryToIncorporateActions is finished,
          // the backend and thus a refresh within tryToIncorporateActions wouldn't yet know about the split actions and
          // thus reloading the mapping here would yield false results.
          if (areUnsavedChangesOfUser) {
            break;
          }
          // Note that a "normal" split typically contains multiple splitAgglomerate
          // actions (each action merely removes an edge in the graph).
          const { segmentId1, segmentId2, agglomerateId, actionTracingId } = action.value;
          // segmentId1 keeps agglomerateId, segmentId2 gets a new agglomerate id. We re-request
          // both from the tracingstore (the new id cannot be known locally), each tagged with the
          // old agglomerate id they belonged to. As the split could have happened between segments
          // not loaded in this client, we need to reload in case any segment of the agglomerate is
          // loaded and cannot guess the expected result without asking the backend.
          if (segmentId1 == null || segmentId2 == null || agglomerateId == null) {
            // Current proofreading actions always set these props, so this should never happen.
            throw new Error(
              `Cannot apply splitAgglomerate action: segmentId1, segmentId2 and agglomerateId must be set. Got ${JSON.stringify(
                action.value,
              )}`,
            );
          }
          addToNestedMap(
            splitSegmentIdToOldAgglomeratePerLayer,
            actionTracingId,
            segmentId1,
            agglomerateId,
          );
          addToNestedMap(
            splitSegmentIdToOldAgglomeratePerLayer,
            actionTracingId,
            segmentId2,
            agglomerateId,
          );
          break;
        }

        case "updateMappingName": {
          const { actionTracingId, mappingName, isEditable, isLocked } = action.value;
          let mappingType;
          if (mappingName) {
            let volumeDataLayer = yield* select((state) =>
              getSegmentationLayerByName(state.dataset, actionTracingId),
            );
            // Load mappings if needed and enforce reloading if mapping is editable
            // to ensure the new mapping is available in the store data.
            if (
              volumeDataLayer.mappings == null ||
              volumeDataLayer.agglomerates == null ||
              isEditable
            ) {
              const setMappingsChannel =
                yield* actionChannel<SetLayerMappingsAction>("SET_LAYER_MAPPINGS");
              yield* put(ensureLayerMappingsAreLoadedAction(actionTracingId));
              while (true) {
                const action = (yield* take(setMappingsChannel)) as SetLayerMappingsAction;
                if (action.layerName === actionTracingId) {
                  break;
                }
              }
              // Re-read volumeDataLayer as new mapping info might have arrived.
              volumeDataLayer = yield* select((state) =>
                getSegmentationLayerByName(state.dataset, actionTracingId),
              );
            }
            // The mapping's type isn't part of the updateMappingName action. On an ambiguous naming
            // (mapping of type JSON and AGGLOMERATE exist for the given name) AGGLOMERATE wins.
            mappingType =
              (volumeDataLayer.agglomerates ?? []).indexOf(mappingName) >= 0
                ? ("AGGLOMERATE" as const)
                : ("JSON" as const);
          }
          yield* put(setMappingAction(actionTracingId, mappingName, mappingType, true));
          const volume = yield* select((state) =>
            getVolumeTracingById(state.annotation, actionTracingId),
          );
          if (!volume.hasEditableMapping && isEditable) {
            yield* put(setHasEditableMappingAction(actionTracingId));
          }
          if (!volume.mappingIsLocked && isLocked) {
            yield* put(setMappingIsLockedAction(actionTracingId));
          }
          break;
        }

        /////////////
        // Annotation-level metadata
        /////////////
        case "updateLayerMetadata": {
          const { tracingId, layerName } = action.value;
          yield* put(editAnnotationLayerAction(tracingId, { name: layerName }));
          break;
        }
        case "updateMetadataOfAnnotation": {
          yield* put(setAnnotationDescriptionAction(action.value.description));
          break;
        }
        case "addBookmark": {
          // Server-side update actions also carry metadata such as actionTimestamp.
          const { id, created, name, description, state, metadata } = action.value;
          yield* put(
            addBookmarkAction({
              id,
              created,
              name: name ?? null,
              description: description ?? null,
              state,
              // Unsaved bookmarks of the user get their version once they are saved.
              createdAtVersion: areUnsavedChangesOfUser ? null : actionBatch.version,
              // Optional in the backend, e.g. for actions sent by other clients.
              metadata: metadata ?? [],
              ...getIncorporatedBookmarkThumbnail(action.value),
            }),
          );
          break;
        }
        case "updateBookmark": {
          // Properties that are not part of the action were not changed.
          const { id, name, description } = action.value;
          if (name !== undefined) {
            yield* put(setBookmarkNameAction(id, name));
          }
          if (description !== undefined) {
            yield* put(setBookmarkDescriptionAction(id, description));
          }
          break;
        }
        case "updateMetadataOfBookmark": {
          const { id, upsertEntriesByKey, removeEntriesByKey } = action.value;
          yield* put(updateBookmarkMetadataAction(id, upsertEntriesByKey, removeEntriesByKey));
          break;
        }
        case "updateBookmarkState": {
          yield* put(setBookmarkStateAction(action.value.id, action.value.state, null));
          break;
        }
        case "updateBookmarkThumbnail": {
          yield* put(
            setBookmarkThumbnailAction(
              action.value.id,
              getIncorporatedBookmarkThumbnail(action.value),
            ),
          );
          break;
        }
        case "deleteBookmark": {
          yield* put(deleteBookmarkAction(action.value.id));
          break;
        }
        case "addSegmentIndex": {
          yield* put(setHasSegmentIndexAction(action.value.actionTracingId));
          break;
        }
        case "revertToVersion": {
          if (areUnsavedChangesOfUser) {
            // This is the current user's own pending revert (queued via the "Restore"
            // button), being reapplied on top of a concurrent rebase. Local Redux state
            // cannot cheaply reflect "what the tracing looks like after reverting"
            // without reloading, so we don't try -- just let this pass through
            // unchanged so it still gets persisted to the backend. The initiating
            // session force-reloads itself once that save succeeds (see
            // version_list.tsx's handleRestoreVersion).
            break;
          }
          // A revert authored by someone else arrived via fast-forward. There's no
          // cheap way to represent the reverted state locally, so lock out further
          // local edits and ask this session to reload.
          yield* call(
            lockAnnotationAndShowReloadToast,
            ANNOTATION_REVERTED_TOAST_KEY,
            "This annotation was just reverted to an earlier version by another user. " +
              "Your local session is now out of sync and further changes can no longer be saved. Please reload the page.",
          );
          yield* call(finalize);
          return failed({
            reason: "Annotation was reverted by another user",
            isExpected: true,
          });
        }

        case "invalidateUpdateActionsFromVersion":
        case "revalidateUpdateActionsFromVersion": {
          if (areUnsavedChangesOfUser) {
            // The user's own pending undo or redo, re-applied during rebasing. The journal has
            // it already (see VolumeJournal.addUnsavedMarker). Once it is saved, the undo saga
            // fetches the buckets again that the journal can't refold (see
            // refetchWhatTheJournalCantRefold).
            break;
          }
          // Another user undid or redid one of their earlier versions (or the user did, in
          // another tab). Buckets whose journal logs have entries of that version are
          // refolded locally (see finalize).
          const { actionTracingId } = action.value;
          const markedVersion = markedVersionOf(action);
          const cube = Model.getCubeByLayerName(actionTracingId);
          const journal = cube.getJournal();
          const edit = journal.editForVersion(markedVersion);
          const refoldableAddresses = journal.addIncorporatedMarker(
            markedVersion,
            actionBatch.version,
            action.name === "invalidateUpdateActionsFromVersion",
          );
          for (const address of refoldableAddresses) {
            const bucket = cube.getBucket(address);
            if (bucket.type === "data") bucketsToRefold.add(bucket);
          }
          tracingsWithJournalChanges.add(actionTracingId);
          // Other loaded buckets may contain the version, too, if their data was fetched (or
          // their log started) at or after it. Only the version's group tells whether it
          // touched them. Their data has to be fetched again. The responses of requests in
          // flight are checked once they arrive (see VolumeJournal.predatesSavedMarker).
          const unknown = cube.buckets.filter((bucket) => {
            if (!bucket.hasData() || !bucket.hasBackendData()) return false;
            if (journal.hasEntryOf(bucket.zoomedAddress, edit)) return false;
            const dataVersion =
              journal.baseVersion(bucket.zoomedAddress) ??
              bucket.fetchedVersion ??
              Number.POSITIVE_INFINITY;
            return dataVersion >= markedVersion;
          });
          if (unknown.length === 0) break;
          const addresses = yield* call(
            getBucketAddressesOfVersion,
            actionTracingId,
            markedVersion,
            newerActions,
          );
          if (addresses == null) {
            // Without the buckets, lock out further local edits, so that none are made on
            // stale data, and ask this session to reload.
            yield* call(
              lockAnnotationAndShowReloadToast,
              SEGMENTATION_UNDONE_TOAST_KEY,
              "Another user just undid or redid a change to the segmentation of this annotation. Your local " +
                "session is now out of sync and further changes can no longer be saved. Please reload the page.",
            );
            yield* call(finalize);
            return failed({
              reason: "Segmentation change was undone or redone by another user",
              isExpected: true,
              details: { markedVersion },
            });
          }
          const touched = new Set(addresses.map((address) => journalBucketKey(address)));
          bucketsToRefetchByTracing.set(actionTracingId, [
            ...(bucketsToRefetchByTracing.get(actionTracingId) ?? []),
            ...unknown
              .map((bucket) => bucket.zoomedAddress)
              .filter((address) => touched.has(journalBucketKey(address))),
          ]);
          break;
        }

        /*
         * Not allowed to be forwarded / replayed:
         */
        // These actions are only supported while live collab is turned off. The owner will therefore never forward such actions here and
        // other users just viewing the annotation while the owner does high level annotation specific changes via update actions must reload.
        // See #9917.

        // High-level annotation specific
        case "addLayerToAnnotation":
        case "createTracing":
        case "deleteLayerFromAnnotation":
        case "importVolumeTracing":

        // Volume
        case "removeFallbackLayer": {
          // When a fallback layer is removed, a reload is required and further local edits must be prevented, just like
          // for a foreign revertToVersion above.
          console.warn("Cannot forward layer set changing action", action.name);
          yield* call(
            lockAnnotationAndShowReloadToast,
            ANNOTATION_STRUCTURE_CHANGED_TOAST_KEY,
            "The layers of this annotation were just changed by another user. Your local session is " +
              "now out of sync and further changes can no longer be saved. Please reload the page.",
          );
          yield* call(finalize);
          return failed({
            reason: "Layers were changed by another user",
            isExpected: true,
            details: { actionName: action.name },
          });
        }

        // Legacy! The following actions are legacy actions and don't
        // need to be supported.
        case "mergeTree":
        case "updateSegment":
        case "updateSkeletonTracing":
        case "updateVolumeTracing":
        case "updateUserBoundingBoxesInSkeletonTracing":
        case "updateSegmentGroups":
        case "updateUserBoundingBoxesInVolumeTracing": {
          console.error("Cannot apply legacy action", action.name);
          yield* call(finalize);
          return failed({
            reason: "Cannot apply legacy action",
            details: { actionName: action.name },
          });
        }
        default: {
          action satisfies never;
        }
      }
    }
    yield* put(setVersionNumberAction(actionBatch.version));
    for (const [
      tracingId,
      splitSegmentIdToOldAgglomerate,
    ] of splitSegmentIdToOldAgglomeratePerLayer.entries()) {
      if (splitSegmentIdToOldAgglomerate && splitSegmentIdToOldAgglomerate.size > 0) {
        const activeMapping = yield* select(
          (store) => store.temporaryConfiguration.activeMappingByLayer[tracingId],
        );
        const splitMappingInfo = yield* splitAgglomeratesInMapping(
          activeMapping,
          splitSegmentIdToOldAgglomerate,
          tracingId,
          actionBatch.version,
          false,
        );

        if (splitMappingInfo == null) {
          const message =
            "Failed to apply an agglomerate split action from another user. Please refresh the page to resync.";
          console.error(message);
          Toast.error(message);
          return failed({
            reason: "Failed to apply an agglomerate split action of another user",
          });
        }
        const { mappingWithSplitApplied, oldAgglomerateIds } = splitMappingInfo;

        yield* put(
          setMappingDataAction(
            tracingId,
            mappingWithSplitApplied,
            false, // Upon finishing the forwarding of missing backend actions the
            // finishedApplyingMissingUpdatesAction action takes care of storing the
            // newest info in RebaseRelevantAnnotationState after the backend updates are applied.
          ),
        );
        // Keep an active multi-cut ("partitioned min-cut") selection consistent with this
        // foreign split, independently of whether any mesh is loaded.
        yield* call(
          reconcileMultiCutSelectionAfterForeignSplit,
          tracingId,
          oldAgglomerateIds,
          activeMapping,
          mappingWithSplitApplied,
          actionBatch.version,
        );
        if (meshRefreshes != null) {
          yield* call(recordMeshRefreshesForSplit, meshRefreshes, tracingId, splitMappingInfo);
        }
      }
    }
  }

  yield* call(finalize);
  return { success: true };
}

// Returns the display properties of the meshes that will be shown after the refreshes recorded so
// far, by agglomerate id (see MeshRefreshCollector.getDisplayPropsOfShownMeshesAfterRefresh).
function* getDisplayPropsOfShownMeshesAfterRefresh(
  meshRefreshes: MeshRefreshCollector,
  tracingId: string,
): Saga<Map<bigint, PreservedMeshDisplayProps>> {
  const loadedMeshIds = yield* select((state) => getAllLoadedMeshes(state, tracingId));
  const additionalCoordinates = yield* select((state) => state.flycam.additionalCoordinates);
  const displayPropsOfMeshesInScene = yield* call(
    getMeshDisplayPropsByOldAgglomerateId,
    tracingId,
    loadedMeshIds,
    additionalCoordinates,
  );
  return meshRefreshes.getDisplayPropsOfShownMeshesAfterRefresh(
    tracingId,
    displayPropsOfMeshesInScene,
  );
}

function* recordMeshRefreshesForMerge(
  meshRefreshes: MeshRefreshCollector,
  tracingId: string,
  sourceAgglomerateId: bigint,
  targetAgglomerateId: bigint,
): Saga<void> {
  const displayPropsAfterRefresh = yield* call(
    getDisplayPropsOfShownMeshesAfterRefresh,
    meshRefreshes,
    tracingId,
  );
  // The merged mesh keeps the source id, so it should inherit the source's opacity and
  // visibility. Fall back to the target's mesh in case only the target mesh is shown.
  const mergedMeshDisplayProps =
    displayPropsAfterRefresh.get(sourceAgglomerateId) ??
    displayPropsAfterRefresh.get(targetAgglomerateId);
  if (mergedMeshDisplayProps == null) {
    // Neither mesh is shown.
    return;
  }
  meshRefreshes.recordMerge(
    tracingId,
    sourceAgglomerateId,
    targetAgglomerateId,
    mergedMeshDisplayProps,
  );
}

function* recordMeshRefreshesForSplit(
  meshRefreshes: MeshRefreshCollector,
  tracingId: string,
  splitMappingInfo: SplitInfo,
): Saga<void> {
  const displayPropsAfterRefresh = yield* call(
    getDisplayPropsOfShownMeshesAfterRefresh,
    meshRefreshes,
    tracingId,
  );
  if (![...splitMappingInfo.oldAgglomerateIds].some((id) => displayPropsAfterRefresh.has(id))) {
    return;
  }
  // Each split-off agglomerate inherits the opacity and visibility of the agglomerate it came
  // from.
  meshRefreshes.recordSplit(tracingId, splitMappingInfo, displayPropsAfterRefresh);
}
