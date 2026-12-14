import createProgressCallback from "libs/progress_callback";
import Toast from "libs/toast";
import messages from "messages";
import type { Channel } from "redux-saga";
import type { ActionPattern } from "redux-saga/effects";
import { actionChannel, call, delay, fork, put, take, takeEvery } from "typed-redux-saga";
import type { APIAnnotationBookmark } from "types/api_types";
import type { BucketAddress } from "viewer/constants";
import { enforceSkeletonTracing } from "viewer/model/accessors/skeletontracing_accessor";
import { AnnotationTool } from "viewer/model/accessors/tool_accessor";
import { getUserBoundingBoxesFromState } from "viewer/model/accessors/tracing_accessor";
import {
  getActiveSegmentationTracing,
  getVolumeTracingById,
  getVolumeTracingByLayerName,
  getVolumeTracings,
  isCaveMappingOfVolumeTracing,
} from "viewer/model/accessors/volumetracing_accessor";
import type { Action } from "viewer/model/actions/actions";
import type {
  SetBookmarkCreatedAtVersionAction,
  SetBookmarkThumbnailSavedAtVersionAction,
  SetCollaborationModeAction,
  UserBoundingBoxAction,
} from "viewer/model/actions/annotation_actions";
import {
  AllUserBoundingBoxActions,
  BookmarkUndoRelevantActions,
  setBookmarksAction,
  setUserBoundingBoxesAction,
} from "viewer/model/actions/annotation_actions";
import { undoOrRedoCaveEditAction } from "viewer/model/actions/proofread_actions";
import {
  type NotifyAboutRejectedTransactionsAction,
  type NotifyAboutSavedTransactionsAction,
  type PushSaveQueueTransaction,
  pushValidityMarkerTransaction,
  type RedoAction,
  saveNowAction,
  tryToEnsureHasNewestVersionAsync,
  type UndoAction,
} from "viewer/model/actions/save_actions";
import type { SkeletonTracingAction } from "viewer/model/actions/skeletontracing_actions";
import {
  centerActiveNodeAction,
  SkeletonTracingSaveRelevantActions,
  setSkeletonTracingAction,
} from "viewer/model/actions/skeletontracing_actions";
import {
  type AddBucketToUndoAction,
  type BatchUpdateGroupsAndSegmentsAction,
  cancelQuickSelectAction,
  type FinishAnnotationStrokeAction,
  type RemoveSegmentAction,
  type SetSegmentGroupsAction,
  setSegmentGroupsAction,
  setSegmentsAction,
  type UpdateSegmentAction,
  type VolumeDataImportedAction,
} from "viewer/model/actions/volumetracing_actions";
import { globalPositionToBucketPositionWithMag } from "viewer/model/helpers/position_converter";
import type { Saga } from "viewer/model/sagas/effect_generators";
import { select } from "viewer/model/sagas/effect_generators";
import {
  createOperationContext,
  type OperationContext,
} from "viewer/model/sagas/operation_context_saga";
import { UNDO_HISTORY_SIZE } from "viewer/model/sagas/saving/save_saga_constants";
import { getTimeOfLastVersionCheck } from "viewer/model/sagas/saving/version_poll_saga";
import {
  invalidateUpdateActionsFromVersion,
  revalidateUpdateActionsFromVersion,
} from "viewer/model/sagas/volume/update_actions";
import { Model, Store } from "viewer/singletons";
import type {
  SegmentGroup,
  SegmentMap,
  SkeletonTracing,
  UndoableLocalSkeletonState,
  UserBoundingBox,
  WebknossosState,
} from "viewer/store";
import { isConcurrentCollaborationMode } from "../accessors/annotation_accessor";
import type BucketSnapshot from "../bucket_data_handling/bucket_snapshot";
import { applyBookmarkVersionAction } from "../reducers/reducer_helpers";
import { ensureWkInitialized } from "./ready_sagas";

const UndoRedoRelevantBoundingBoxActions = AllUserBoundingBoxActions.filter(
  (action) => action !== "SET_USER_BOUNDING_BOXES",
);
type SkeletonUndoData = {
  tracing: SkeletonTracing;
  localSkeletonState: UndoableLocalSkeletonState;
};
type SkeletonUndoState = {
  type: "skeleton";
  data: SkeletonUndoData;
};
type VolumeUndoState = {
  type: "volume";
  data: {
    buckets: BucketSnapshot[];
    segments: SegmentMap;
    segmentGroups: SegmentGroup[];
    tracingId: string;
  };
};
// A volume edit in live collaboration, where edits are saved as partial bucket updates (see
// getVolumeSaveMode). It is undone and redone locally, by refolding its buckets from the journal
// (see VolumeJournal), and on the backend, by invalidating or revalidating the versions that hold
// its partial updates (see invalidateUpdateActionsFromVersion). Edits that others (or the user)
// made afterwards are kept. The same entry serves undo and redo.
type VolumePartialUndoState = {
  type: "volume_partial";
  data: {
    tracingId: string;
    // The save queue transactions with the edit's partial bucket updates. Each is saved as one
    // version.
    transactions: PartialUpdatesTransaction[];
  };
};
type BoundingBoxUndoState = {
  type: "bounding_box";
  data: Array<UserBoundingBox>;
};
type BookmarkUndoState = {
  type: "bookmarks";
  data: Array<APIAnnotationBookmark>;
};
type WarnUndoState = {
  type: "warning";
  reason: string;
};
type UndoState =
  | SkeletonUndoState
  | VolumeUndoState
  | VolumePartialUndoState
  | BoundingBoxUndoState
  | BookmarkUndoState
  | WarnUndoState;
// A volume edit's save queue transaction with partial bucket updates, and the buckets (of all
// mags) they address.
type PartialUpdatesTransaction = {
  transactionId: string;
  bucketAddresses: BucketAddress[];
};
// An undo or redo whose marker isn't saved yet (see applyVolumePartialUndoState).
type PendingMarker = {
  undoState: VolumePartialUndoState;
  // The stack the entry was moved to. It is removed from there if the marker is rejected.
  stack: Array<UndoState>;
};

// How far back (in versions) an edit may be undone or redone in live collaboration. The backend
// rejects more than 1000 (InvalidationRefoldPlanner.maxMarkerDistance). Less, because the
// known annotation version may be behind (see MAX_AGE_OF_VERSION_CHECK_FOR_UNDO_IN_MS), and
// others' versions may be added until the marker is saved.
const MAX_UNDO_DISTANCE_IN_VERSIONS = 900;
// How long ago newer annotation versions may have been checked for, so that the distance check
// above can rely on the known version. Otherwise, the annotation is synced first. Polling usually
// happens every 10 seconds in live collaboration (see VERSION_POLL_INTERVAL_COLLAB), but not in
// a throttled background tab or while the computer sleeps.
const MAX_AGE_OF_VERSION_CHECK_FOR_UNDO_IN_MS = 2 * 60 * 1000;

function isPartialBucketUpdatesTransaction(action: Action): action is PushSaveQueueTransaction {
  return (
    action.type === "PUSH_SAVE_QUEUE_TRANSACTION" &&
    action.items.length > 0 &&
    action.items.every((item) => item.name === "updateBucketPartial")
  );
}
type RelevantActionsForUndoRedo = {
  setCollaborationModeAction?: SetCollaborationModeAction;
  partialBucketUpdatesAction?: PushSaveQueueTransaction;
  skeletonUserAction?: SkeletonTracingAction;
  addBucketToUndoAction?: AddBucketToUndoAction;
  finishAnnotationStrokeAction?: FinishAnnotationStrokeAction;
  userBoundingBoxAction?: UserBoundingBoxAction;
  bookmarkAction?: Action;
  bookmarkVersionAction?:
    | SetBookmarkCreatedAtVersionAction
    | SetBookmarkThumbnailSavedAtVersionAction;
  volumeDataImportedAction?: VolumeDataImportedAction;
  undo?: UndoAction;
  redo?: RedoAction;
  updateSegment?: UpdateSegmentAction;
  removeSegment?: RemoveSegmentAction;
  setSegmentGroups?: SetSegmentGroupsAction;
  batchUpdateGroupsAndSegments?: BatchUpdateGroupsAndSegmentsAction;
};

function unpackRelevantActionForUndo(action: Action): RelevantActionsForUndoRedo {
  if (action.type === "SET_COLLABORATION_MODE") {
    return {
      setCollaborationModeAction: action,
    };
  } else if (isPartialBucketUpdatesTransaction(action)) {
    return {
      partialBucketUpdatesAction: action,
    };
  } else if (action.type === "ADD_BUCKET_TO_UNDO") {
    return {
      addBucketToUndoAction: action,
    };
  } else if (action.type === "FINISH_ANNOTATION_STROKE") {
    return {
      finishAnnotationStrokeAction: action,
    };
  } else if (
    action.type === "SET_BOOKMARK_CREATED_AT_VERSION" ||
    action.type === "SET_BOOKMARK_THUMBNAIL_SAVED_AT_VERSION"
  ) {
    return {
      bookmarkVersionAction: action,
    };
  } else if (action.type === "VOLUME_DATA_IMPORTED") {
    return {
      volumeDataImportedAction: action,
    };
  } else if (action.type === "UNDO") {
    return {
      undo: action,
    };
  } else if (action.type === "REDO") {
    return {
      redo: action,
    };
  } else if (action.type === "UPDATE_SEGMENT") {
    return {
      updateSegment: action,
    };
  } else if (action.type === "REMOVE_SEGMENT") {
    return {
      removeSegment: action,
    };
  } else if (action.type === "SET_SEGMENT_GROUPS") {
    return {
      setSegmentGroups: action,
    };
  } else if (action.type === "BATCH_UPDATE_GROUPS_AND_SEGMENTS") {
    return {
      batchUpdateGroupsAndSegments: action,
    };
  } else if ((UndoRedoRelevantBoundingBoxActions as string[]).includes(action.type)) {
    return {
      userBoundingBoxAction: action as any as UserBoundingBoxAction,
    };
  } else if (BookmarkUndoRelevantActions.includes(action.type)) {
    return {
      bookmarkAction: action,
    };
  }
  if (SkeletonTracingSaveRelevantActions.includes(action.type)) {
    return {
      skeletonUserAction: action as any as SkeletonTracingAction,
    };
  }

  throw new Error("Could not unpack redux action from channel");
}

// Reads the tracing and the local selection state in one step, so that they always match.
function getSkeletonUndoData(state: WebknossosState): SkeletonUndoData | null {
  const tracing = state.annotation.skeleton;
  if (tracing == null) {
    return null;
  }
  const { activeTreeId, activeGroupId } = state.localSkeletonState;
  return { tracing, localSkeletonState: { activeTreeId, activeGroupId } };
}

function* manageUndoStates(): Saga<never> {
  // At its core, this saga maintains an undo and redo stack to implement
  // undo/redo functionality.
  const undoStack: Array<UndoState> = [];
  const redoStack: Array<UndoState> = [];

  // Declaration of local state necessary to manage the undo/redo mechanism.
  let previousAction: Action | null | undefined = null;
  let prevSkeletonUndoData: SkeletonUndoData | null = null;
  let prevUserBoundingBoxes: Array<UserBoundingBox> = [];
  let prevBookmarks: Array<APIAnnotationBookmark> = [];
  const volumeInfoById: Record<
    string, // volume tracing id
    {
      // The set of volume buckets which were mutated during the current volume
      // operation (e.g., brushing). After a volume operation, the set is added
      // to the stack and cleared afterwards. This means the set is always
      // empty unless a volume operation is ongoing.
      currentBucketSnapshots: BucketSnapshot[];
      // In live collaboration, the save queue transactions with partial bucket updates of the
      // current volume operation. Like currentBucketSnapshots, empty unless a volume operation
      // is ongoing.
      currentPartialUpdatesTransactions: PartialUpdatesTransaction[];
      // The "old" segment list that needs to be added to the next volume undo stack
      // entry so that that segment list can be restored upon undo.
      prevSegments: SegmentMap;
      prevSegmentGroups: SegmentGroup[];
    }
  > = {};

  yield* call(ensureWkInitialized);

  // Initialization of the local state variables from above.
  prevSkeletonUndoData = yield* select(getSkeletonUndoData);
  prevUserBoundingBoxes = yield* select(getUserBoundingBoxesFromState);
  prevBookmarks = yield* select((state) => state.annotation.bookmarks);
  const volumeTracings = yield* select((state) => getVolumeTracings(state.annotation));
  for (const volumeTracing of volumeTracings) {
    volumeInfoById[volumeTracing.tracingId] = {
      currentBucketSnapshots: [],
      currentPartialUpdatesTransactions: [],
      // Segments and SegmentGroups are always handled as immutable. So, no need to copy. If there's no volume
      // tracing, prevSegments can remain empty as it's not needed.
      prevSegments: volumeTracing.segments,
      prevSegmentGroups: volumeTracing.segmentGroups,
    };
  }

  // Helper functions for functionality related to volumeInfoById.
  function* setPrevSegmentsAndGroupsToCurrent() {
    // Read the current segments map and store it in volumeInfoById for all volume layers.
    const volumeTracings = yield* select((state) => getVolumeTracings(state.annotation));
    for (const volumeTracing of volumeTracings) {
      volumeInfoById[volumeTracing.tracingId].prevSegments = volumeTracing.segments;
      volumeInfoById[volumeTracing.tracingId].prevSegmentGroups = volumeTracing.segmentGroups;
    }
  }
  function* areCurrentBucketSnapshotsEmpty() {
    // Check that currentBucketSnapshots is empty for all layers (see above for an
    // explanation of this invariant).
    // In case the invariant is violated for some reason, we forbid undo/redo.
    // The case can be provoked by brushing and hitting ctrl+z without lifting the
    // mouse button.
    const volumeTracings = yield* select((state) => getVolumeTracings(state.annotation));
    for (const volumeTracing of volumeTracings) {
      const volumeInfo = volumeInfoById[volumeTracing.tracingId];
      if (
        volumeInfo.currentBucketSnapshots.length > 0 ||
        volumeInfo.currentPartialUpdatesTransactions.length > 0
      ) {
        return false;
      }
    }
    return true;
  }

  // Undos and redos whose markers aren't saved yet, by the markers' save queue transaction.
  // Settled outside of the channel below, which may be busy with other actions meanwhile.
  const pendingMarkers: Map<string, PendingMarker> = new Map();
  yield* fork(function* () {
    yield* takeEvery(
      "NOTIFY_ABOUT_SAVED_TRANSACTIONS",
      ({ versionByTransactionId: savedVersions }: NotifyAboutSavedTransactionsAction) => {
        for (const transactionId of savedVersions.keys()) {
          const pendingMarker = pendingMarkers.get(transactionId);
          if (pendingMarker == null) continue;
          pendingMarkers.delete(transactionId);
          refetchWhatTheJournalCantRefold(pendingMarker.undoState);
        }
      },
    );
  });
  yield* fork(function* () {
    yield* takeEvery(
      "NOTIFY_ABOUT_REJECTED_TRANSACTIONS",
      ({ transactionIds }: NotifyAboutRejectedTransactionsAction) => {
        for (const transactionId of transactionIds) {
          const pendingMarker = pendingMarkers.get(transactionId);
          if (pendingMarker == null) continue;
          pendingMarkers.delete(transactionId);
          // The save queue reverted the marker in the journal (see dropRejectedMarkers). A
          // rejection won't go away by retrying, so the entry is dropped.
          const index = pendingMarker.stack.lastIndexOf(pendingMarker.undoState);
          if (index !== -1) pendingMarker.stack.splice(index, 1);
          Toast.warning(messages["undo.volume_edit_rejected_in_live_collab"]);
        }
      },
    );
  });

  const channel: Channel<Action> = yield* actionChannel([
    isPartialBucketUpdatesTransaction,
    ...SkeletonTracingSaveRelevantActions,
    ...UndoRedoRelevantBoundingBoxActions,
    ...BookmarkUndoRelevantActions,
    // Versions assigned by the server when saving. Not undoable, but the snapshots need them.
    "SET_BOOKMARK_CREATED_AT_VERSION",
    "SET_BOOKMARK_THUMBNAIL_SAVED_AT_VERSION",
    "ADD_BUCKET_TO_UNDO",
    "SET_SEGMENT_GROUPS",
    "FINISH_ANNOTATION_STROKE",
    "VOLUME_DATA_IMPORTED",
    "UPDATE_SEGMENT",
    "REMOVE_SEGMENT",
    "UNDO",
    "REDO",
    "BATCH_UPDATE_GROUPS_AND_SEGMENTS",
    "SET_COLLABORATION_MODE",
  ] as ActionPattern<Action>);
  // In live collaboration, volume edits are saved differently (see getVolumeSaveMode),
  // and only they can be undone, differently (see VolumePartialUndoState). Switching
  // between the two discards the undo history.
  let wasLiveCollaboration = yield* select(isConcurrentCollaborationMode);
  let loopCounter = 0;

  while (true) {
    loopCounter++;

    if (loopCounter % 100 === 0) {
      // See https://github.com/scalableminds/webknossos/pull/6076 for an explanation
      // of this delay call.
      yield* delay(0);
    }

    const currentAction = yield* take(channel);
    const {
      partialBucketUpdatesAction,
      skeletonUserAction,
      addBucketToUndoAction,
      finishAnnotationStrokeAction,
      userBoundingBoxAction,
      bookmarkAction,
      bookmarkVersionAction,
      volumeDataImportedAction,
      undo,
      redo,
      updateSegment,
      removeSegment,
      setSegmentGroups,
      batchUpdateGroupsAndSegments,
      setCollaborationModeAction,
    } = unpackRelevantActionForUndo(currentAction);

    if (setCollaborationModeAction) {
      const isLiveCollaboration = yield* select(isConcurrentCollaborationMode);
      if (isLiveCollaboration !== wasLiveCollaboration) {
        wasLiveCollaboration = isLiveCollaboration;
        redoStack.splice(0);
        undoStack.splice(0);
        undoStack.push({
          type: "warning",
          reason: messages["undo.collaboration_mode_changed"],
        } as WarnUndoState);
      }
    } else if (bookmarkVersionAction) {
      // The bookmark snapshots were taken before the bookmarks were saved. Without the versions,
      // undo/redo would unset them again (prevBookmarks is updated below).
      for (const undoState of [...undoStack, ...redoStack]) {
        if (undoState.type === "bookmarks") {
          undoState.data = applyBookmarkVersionAction(undoState.data, bookmarkVersionAction);
        }
      }
    } else if (volumeDataImportedAction) {
      redoStack.splice(0);
      undoStack.splice(0);
      undoStack.push({
        type: "warning",
        reason: messages["undo.import_volume_tracing"],
      } as WarnUndoState);
      // The import may have changed the segment lists (they are merged on the server).
      yield* call(setPrevSegmentsAndGroupsToCurrent);
    } else if (undo) {
      if (yield* select(isProofreadingCaveGraph)) {
        // Edits of a CAVE graph are not part of the annotation's history. CAVE undoes them.
        yield* put(undoOrRedoCaveEditAction("undo"));
        undo.callback?.();
        continue;
      }
      if (!(yield* call(areCurrentBucketSnapshotsEmpty))) {
        yield* call([Toast, Toast.warning], "Cannot undo at the moment. Please try again.");
        continue;
      }
      const wasInterpreted = yield* call(maybeInterpretUndoAsDiscardUiAction);
      if (!wasInterpreted) {
        const ctx = yield* createOperationContext({
          id: "UNDO",
          description: "Undo is being performed.",
          behaviorWhenDisallowed: "ignore",
        });
        if (ctx != null) {
          yield* ctx.execute(function* () {
            previousAction = null;
            yield* call(
              applyStateOfStack,
              undoStack,
              redoStack,
              prevSkeletonUndoData,
              prevUserBoundingBoxes,
              prevBookmarks,
              "undo",
              pendingMarkers,
              ctx,
            );

            // Since the current segments map changed, we need to update our reference to it.
            // Note that we don't need to do this for currentBucketSnapshots, as this
            // was and is empty, anyway (due to the constraint we checked above).
            yield* call(setPrevSegmentsAndGroupsToCurrent);
          });
        }
      }

      if (undo.callback != null) {
        undo.callback();
      }
    } else if (redo) {
      if (yield* select(isProofreadingCaveGraph)) {
        yield* put(undoOrRedoCaveEditAction("redo"));
        redo.callback?.();
        continue;
      }
      if (!(yield* call(areCurrentBucketSnapshotsEmpty))) {
        yield* call([Toast, Toast.warning], "Cannot redo at the moment. Please try again.");
        continue;
      }

      const ctx = yield* createOperationContext({
        id: "REDO",
        description: "Redo is being performed.",
        behaviorWhenDisallowed: "ignore",
      });
      if (ctx != null) {
        yield* ctx.execute(function* () {
          previousAction = null;
          yield* call(
            applyStateOfStack,
            redoStack,
            undoStack,
            prevSkeletonUndoData,
            prevUserBoundingBoxes,
            prevBookmarks,
            "redo",
            pendingMarkers,
            ctx,
          );

          // See undo branch for an explanation.
          yield* call(setPrevSegmentsAndGroupsToCurrent);
        });
      }

      if (redo.callback != null) {
        redo.callback();
      }
    } else {
      // The received action in this branch potentially causes a new
      // entry on the undo stack because the annotation was edited.

      let shouldClearRedoState = false;
      // In live collaboration, only volume edits can be undone (see VolumePartialUndoState).
      const isLiveCollaboration = yield* select(isConcurrentCollaborationMode);

      if (partialBucketUpdatesAction) {
        const firstPartialUpdate = partialBucketUpdatesAction.items.find(
          (item) => item.name === "updateBucketPartial",
        );
        const volumeInfo =
          firstPartialUpdate != null
            ? volumeInfoById[firstPartialUpdate.value.actionTracingId]
            : null;
        if (volumeInfo != null) {
          shouldClearRedoState = true;
          volumeInfo.currentPartialUpdatesTransactions.push({
            transactionId: partialBucketUpdatesAction.transactionId,
            bucketAddresses: partialBucketUpdatesAction.items.flatMap((item) =>
              item.name === "updateBucketPartial"
                ? [
                    globalPositionToBucketPositionWithMag(
                      item.value.position,
                      item.value.mag,
                      item.value.additionalCoordinates,
                    ),
                  ]
                : [],
            ),
          });
        }
      } else if (isLiveCollaboration && !finishAnnotationStrokeAction) {
        // Not undoable in live collaboration. The previous states are updated below.
        if (skeletonUserAction) previousAction = skeletonUserAction;
        if (userBoundingBoxAction) previousAction = userBoundingBoxAction;
        if (updateSegment || removeSegment || setSegmentGroups || batchUpdateGroupsAndSegments) {
          yield* call(setPrevSegmentsAndGroupsToCurrent);
        }
      } else if (skeletonUserAction && prevSkeletonUndoData != null) {
        const skeletonUndoState = yield* call(
          getSkeletonTracingToUndoState,
          skeletonUserAction,
          prevSkeletonUndoData,
          previousAction,
        );

        if (skeletonUndoState) {
          shouldClearRedoState = true;
          undoStack.push(skeletonUndoState);
        }

        previousAction = skeletonUserAction;
      } else if (addBucketToUndoAction) {
        shouldClearRedoState = true;
        const { bucketSnapshot } = addBucketToUndoAction;
        // The bucket's (old) state should be added to the undo
        // stack so that we can revert to its previous version.
        const volumeInfo = volumeInfoById[bucketSnapshot.tracingId];
        volumeInfo.currentBucketSnapshots.push(bucketSnapshot);
      } else if (finishAnnotationStrokeAction) {
        // FINISH_ANNOTATION_STROKE was dispatched which marks the end
        // of a volume transaction.
        shouldClearRedoState = true;
        const activeVolumeTracing = yield* select((state) =>
          getVolumeTracingById(state.annotation, finishAnnotationStrokeAction.tracingId),
        );
        const volumeInfo = volumeInfoById[activeVolumeTracing.tracingId];
        if (isLiveCollaboration) {
          // The segment list isn't restored: that would undo others' changes to it, too.
          const transactions = volumeInfo.currentPartialUpdatesTransactions;
          if (transactions.length > 0) {
            undoStack.push({
              type: "volume_partial",
              data: { tracingId: activeVolumeTracing.tracingId, transactions },
            });
          }
        } else {
          undoStack.push({
            type: "volume",
            data: {
              buckets: volumeInfo.currentBucketSnapshots,
              segments: volumeInfo.prevSegments,
              segmentGroups: volumeInfo.prevSegmentGroups,
              tracingId: activeVolumeTracing.tracingId,
            },
          });
        }
        volumeInfo.currentPartialUpdatesTransactions = [];
        // Segments and SegmentGroups are always handled as immutable. So, no need to copy.
        volumeInfo.prevSegments = activeVolumeTracing.segments;
        volumeInfo.prevSegmentGroups = activeVolumeTracing.segmentGroups;
        volumeInfo.currentBucketSnapshots = [];
      } else if (userBoundingBoxAction) {
        const boundingBoxUndoState = getBoundingBoxToUndoState(
          userBoundingBoxAction,
          prevUserBoundingBoxes,
          previousAction,
        );

        if (boundingBoxUndoState) {
          shouldClearRedoState = true;
          undoStack.push(boundingBoxUndoState);
        }

        previousAction = userBoundingBoxAction;
      } else if (bookmarkAction) {
        // Bookmark changes replayed during rebasing (e.g. of this user) are incorporated with the
        // same actions, but must not be undone. Undo is not available in live collaboration, so
        // the undo stack does not need to account for changes of other users.
        const isRebasingOrForwarding = yield* select(
          (state) => state.save.rebaseRelevantServerAnnotationState.isRebasingOrForwarding,
        );
        if (!isRebasingOrForwarding) {
          shouldClearRedoState = true;
          undoStack.push({ type: "bookmarks", data: prevBookmarks });
        }
      } else if (updateSegment || removeSegment) {
        // Updates to the segment list shouldn't necessarily create new undo states. In particular,
        // no new undo state is created when the updateSegment action is a byproduct of another
        // UI action (mainly by annotating with volume tools). Also, if a segment's anchor position is
        // updated automatically (e.g., by clicking), this should also not add another undo state.
        // On the other hand, a new undo state should be created when the user explicitly caused a
        // change to a segment. For example:
        // - by selecting/hovering a cell so that a new entry gets added to the list
        // - renaming or removing a segment
        // - changing the color of a segment
        const action = updateSegment || removeSegment;
        if (!action) {
          throw new Error("Unexpected action");
        }

        const createNewUndoState = removeSegment != null || updateSegment?.createsNewUndoState;
        if (createNewUndoState) {
          shouldClearRedoState = true;
          const activeVolumeTracing = yield* select((state) =>
            getVolumeTracingByLayerName(state.annotation, action.layerName),
          );
          if (activeVolumeTracing) {
            const volumeInfo = volumeInfoById[activeVolumeTracing.tracingId];
            undoStack.push({
              type: "volume",
              data: {
                buckets: [],
                segments: volumeInfo.prevSegments,
                segmentGroups: volumeInfo.prevSegmentGroups,
                tracingId: activeVolumeTracing.tracingId,
              },
            });
            // Segments and SegmentGroups are always handled as immutable. So, no need to copy.
            volumeInfo.prevSegments = activeVolumeTracing.segments;
            volumeInfo.prevSegmentGroups = activeVolumeTracing.segmentGroups;
          }
        } else {
          // Update most recent undo stack entry in-place.
          const volumeTracing = yield* select((state) =>
            getVolumeTracingByLayerName(state.annotation, action.layerName),
          );

          // If no volume tracing exists (but a segmentation layer exists, otherwise, the action wouldn't
          // have been dispatched), prevSegments doesn't need to be updated, as it's not used.
          if (volumeTracing != null) {
            const volumeInfo = volumeInfoById[volumeTracing.tracingId];
            volumeInfo.prevSegments = volumeTracing.segments;
            volumeInfo.prevSegmentGroups = volumeTracing.segmentGroups;
          }
        }
      } else if (setSegmentGroups || batchUpdateGroupsAndSegments) {
        if (
          setSegmentGroups?.calledFromUndoSaga ||
          (setSegmentGroups == null && (batchUpdateGroupsAndSegments?.payload?.length ?? 0) <= 0)
        ) {
          // Ignore this action as it was dispatched from within this saga.
          // Or in case the BatchUpdateGroupsAndSegmentsAction does not have a payload and thus is a no-op.
          continue;
        }
        shouldClearRedoState = true;
        const layerName =
          setSegmentGroups?.layerName || batchUpdateGroupsAndSegments?.payload?.[0]?.layerName;
        if (layerName == null) {
          throw new Error("Could not find layer name for action.");
        }
        const activeVolumeTracing = yield* select((state) =>
          getVolumeTracingByLayerName(state.annotation, layerName),
        );
        if (activeVolumeTracing) {
          const volumeInfo = volumeInfoById[activeVolumeTracing.tracingId];
          undoStack.push({
            type: "volume",
            data: {
              buckets: [],
              segments: volumeInfo.prevSegments,
              segmentGroups: volumeInfo.prevSegmentGroups,
              tracingId: activeVolumeTracing.tracingId,
            },
          });
          // Segments and SegmentGroups are always handled as immutable. So, no need to copy.
          volumeInfo.prevSegments = activeVolumeTracing.segments;
          volumeInfo.prevSegmentGroups = activeVolumeTracing.segmentGroups;
        }
      }

      if (shouldClearRedoState) {
        // Clear the redo stack when a new action is executed.
        redoStack.splice(0);
      }

      if (undoStack.length > UNDO_HISTORY_SIZE) {
        undoStack.shift();
      }
    }

    // We need the updated tracing here
    prevSkeletonUndoData = yield* select(getSkeletonUndoData);
    prevUserBoundingBoxes = yield* select(getUserBoundingBoxesFromState);
    prevBookmarks = yield* select((state) => state.annotation.bookmarks);
  }
}

function* maybeInterpretUndoAsDiscardUiAction() {
  // Sometimes the user hits undo because they want to undo something
  // which isn't really undoable yet. For example, the quick select preview
  // can be such a case.
  // In that case, we re-interpret the undo action accordingly.
  // The return value of this function signals whether undo was re-interpreted.
  const isQuickSelectActive = yield* select(
    (state) => state.uiInformation.quickSelectState === "active",
  );
  if (!isQuickSelectActive) {
    return false;
  }
  yield* put(cancelQuickSelectAction());
  return true;
}

function* getSkeletonTracingToUndoState(
  skeletonUserAction: SkeletonTracingAction,
  prevSkeletonUndoData: SkeletonUndoData,
  previousAction: Action | null | undefined,
): Saga<SkeletonUndoState | null | undefined> {
  const curTracing = yield* select((state) => enforceSkeletonTracing(state.annotation));

  if (curTracing !== prevSkeletonUndoData.tracing) {
    if (shouldAddToUndoStack(skeletonUserAction, previousAction)) {
      return {
        type: "skeleton",
        data: prevSkeletonUndoData,
      };
    }
  }

  return null;
}

function getBoundingBoxToUndoState(
  userBoundingBoxAction: UserBoundingBoxAction,
  prevUserBoundingBoxes: Array<UserBoundingBox>,
  previousAction: Action | null | undefined,
): BoundingBoxUndoState | null | undefined {
  const isSameActionOnSameBoundingBox =
    previousAction != null &&
    "id" in userBoundingBoxAction &&
    "id" in previousAction &&
    userBoundingBoxAction.type === previousAction.type &&
    userBoundingBoxAction.id === previousAction.id;
  // Used to distinguish between different resizing actions of the same bounding box.
  const isFinishedResizingAction =
    userBoundingBoxAction.type === "FINISHED_RESIZING_USER_BOUNDING_BOX";

  if (!isSameActionOnSameBoundingBox && !isFinishedResizingAction) {
    return {
      type: "bounding_box",
      data: prevUserBoundingBoxes,
    };
  }

  return null;
}

function shouldAddToUndoStack(
  currentUserAction: Action,
  previousAction: Action | null | undefined,
) {
  if (previousAction == null) {
    return true;
  }

  switch (currentUserAction.type) {
    case "SET_NODE_POSITION": {
      // We do not need to save the previous state if the previous and this action both move the same node.
      // This causes the undo queue to only have the state before the node got moved and the state when moving the node finished.
      return !(
        previousAction.type === "SET_NODE_POSITION" &&
        currentUserAction.nodeId === previousAction.nodeId &&
        currentUserAction.treeId === previousAction.treeId
      );
    }

    default:
      return true;
  }
}

// In the proofreading tool, undo and redo of a CAVE graph's edits go to CAVE (performCaveUndoOrRedo).
function isProofreadingCaveGraph(state: WebknossosState): boolean {
  const volumeTracing = getActiveSegmentationTracing(state);
  return (
    state.uiInformation.activeTool === AnnotationTool.PROOFREAD &&
    volumeTracing != null &&
    isCaveMappingOfVolumeTracing(state, volumeTracing)
  );
}

function* applyStateOfStack(
  sourceStack: Array<UndoState>,
  stackToPushTo: Array<UndoState>,
  prevSkeletonUndoData: SkeletonUndoData | null,
  prevUserBoundingBoxes: Array<UserBoundingBox> | null | undefined,
  prevBookmarks: Array<APIAnnotationBookmark>,
  direction: "undo" | "redo",
  pendingMarkers: Map<string, PendingMarker>,
  operationContext: OperationContext,
): Saga<void> {
  if (sourceStack.length <= 0) {
    const warningMessage =
      direction === "undo" ? messages["undo.no_undo"] : messages["undo.no_redo"];
    Toast.info(warningMessage);
    return;
  }

  const activeTool = yield* select((state) => state.uiInformation.activeTool);
  if (activeTool === AnnotationTool.PROOFREAD) {
    Toast.warning(messages["undo.no_undo_during_proofread"]);
    return;
  }

  const stateToRestore = sourceStack.pop();
  if (stateToRestore == null) {
    // Emptiness of stack was already checked above. Satisfy typescript.
    return;
  }

  if (stateToRestore.type === "volume_partial") {
    const isMergerModeEnabled = yield* select(
      (state) => state.temporaryConfiguration.isMergerModeEnabled,
    );
    if (isMergerModeEnabled) {
      Toast.info(messages["tracing.edit_volume_in_merger_mode"]);
      sourceStack.push(stateToRestore);
      return;
    }
    if (!(yield* call(ensureRecentAnnotationVersion, operationContext))) {
      // Syncing failed. That isn't recovered from, so the user is asked to reload. The entry is
      // kept anyway.
      Toast.warning(messages["undo.volume_edit_sync_failed_in_live_collab"]);
      sourceStack.push(stateToRestore);
      return;
    }
    const markerTransactionId = yield* call(applyVolumePartialUndoState, stateToRestore, direction);
    if (markerTransactionId != null) {
      stackToPushTo.push(stateToRestore);
      pendingMarkers.set(markerTransactionId, { undoState: stateToRestore, stack: stackToPushTo });
    }
  } else if (stateToRestore.type === "skeleton") {
    if (prevSkeletonUndoData != null) {
      stackToPushTo.push({
        type: "skeleton",
        data: prevSkeletonUndoData,
      });
    }

    const { tracing, localSkeletonState } = stateToRestore.data;
    yield* put(setSkeletonTracingAction(tracing, localSkeletonState));
    yield* put(centerActiveNodeAction());
  } else if (stateToRestore.type === "volume") {
    const isMergerModeEnabled = yield* select(
      (state) => state.temporaryConfiguration.isMergerModeEnabled,
    );

    if (isMergerModeEnabled) {
      Toast.info(messages["tracing.edit_volume_in_merger_mode"]);
      sourceStack.push(stateToRestore);
      return;
    }

    // Show progress information when undoing/redoing volume operations
    // since this can take some time (as data has to be downloaded
    // potentially).
    const progressCallback = createProgressCallback({
      pauseDelay: 100,
      successMessageDelay: 2000,
    });
    yield* call(progressCallback, false, `Performing ${direction}...`);
    const currentVolumeState = yield* call(applyAndGetRevertingVolumeUndoState, stateToRestore);
    stackToPushTo.push(currentVolumeState);
    yield* call(progressCallback, true, `Finished ${direction}...`);
  } else if (stateToRestore.type === "bounding_box") {
    if (prevUserBoundingBoxes != null) {
      stackToPushTo.push({
        type: "bounding_box",
        data: prevUserBoundingBoxes,
      });
    }

    const newBoundingBoxes = stateToRestore.data;
    yield* put(setUserBoundingBoxesAction(newBoundingBoxes));
  } else if (stateToRestore.type === "bookmarks") {
    stackToPushTo.push({
      type: "bookmarks",
      data: prevBookmarks,
    });
    yield* put(setBookmarksAction(stateToRestore.data));
  } else if (stateToRestore.type === "warning") {
    Toast.info(stateToRestore.reason);
  }
}

// Syncs the annotation if newer versions weren't checked for recently (see
// MAX_AGE_OF_VERSION_CHECK_FOR_UNDO_IN_MS). False if syncing failed.
function* ensureRecentAnnotationVersion(operationContext: OperationContext): Saga<boolean> {
  if (Date.now() - getTimeOfLastVersionCheck() <= MAX_AGE_OF_VERSION_CHECK_FOR_UNDO_IN_MS) {
    return true;
  }
  return yield* call(tryToEnsureHasNewestVersionAsync, Store.dispatch, operationContext);
}

/*
 * Undoes or redoes a volume edit made in live collaboration, without waiting for the backend:
 * refolds the buckets whose journal logs have the edit's entries (see VolumeJournal), and
 * enqueues the invalidation or revalidation of the edit's versions. A marker for an edit that
 * isn't saved yet refers to its transaction, which the save queue resolves to the version when
 * sending. Returns the marker's transaction id, or null if the edit can't be undone or redone
 * anymore (with a warning).
 */
function* applyVolumePartialUndoState(
  undoState: VolumePartialUndoState,
  direction: "undo" | "redo",
): Saga<string | null> {
  const { tracingId, transactions } = undoState.data;
  const volumeTracing = yield* select((state) =>
    getVolumeTracings(state.annotation).find((tracing) => tracing.tracingId === tracingId),
  );
  if (volumeTracing == null || volumeTracing.hasEditableMapping) {
    // The backend can't re-fold a layer with an editable mapping.
    Toast.warning(messages["undo.volume_edit_not_undoable_in_live_collab"]);
    return null;
  }

  const savedVersions = yield* select((state) => state.save.versionByTransactionId);
  const saveQueue = yield* select((state) => state.save.queue);
  const transactionInfos = transactions.map(({ transactionId }) => ({
    transactionId,
    version: savedVersions[transactionId] ?? null,
    isUnsaved: saveQueue.some((entry) => entry.transactionId === transactionId),
  }));
  if (transactionInfos.some(({ version, isUnsaved }) => version == null && !isUnsaved)) {
    // Neither saved recently nor still unsaved, which shouldn't happen.
    Toast.warning(messages["undo.volume_edit_not_undoable_in_live_collab"]);
    return null;
  }
  const knownVersions = transactionInfos.flatMap(({ version }) =>
    version != null ? [version] : [],
  );
  const currentVersion = yield* select((state) => state.annotation.version);
  if (
    knownVersions.length > 0 &&
    currentVersion + 1 - Math.min(...knownVersions) > MAX_UNDO_DISTANCE_IN_VERSIONS
  ) {
    Toast.warning(messages["undo.volume_edit_too_old_in_live_collab"]);
    return null;
  }

  const { cube } = Model.getSegmentationTracingLayer(tracingId);
  const journal = cube.getJournal();
  // The journal knows the user's edits by their transaction, saved or not (see
  // VolumeJournal.commitOpenWrites), until they are trimmed. That only happens beyond the
  // horizon, which the distance check above rules out. Should an edit be missing anyway, the
  // marker is still saved, and its buckets are fetched again afterwards (see
  // refetchWhatTheJournalCantRefold).
  const edits = transactionInfos.flatMap(({ transactionId }) => {
    const edit = journal.editForTransaction(transactionId);
    return edit != null ? [edit] : [];
  });
  const markerTransaction = pushValidityMarkerTransaction(
    transactionInfos.map(({ transactionId, version }) => {
      // The transaction is only needed while the version is unknown, i.e. the edit is unsaved.
      // The save queue resolves it to the version when sending (see resolveMarkedTransactions).
      const reference = version == null ? transactionId : undefined;
      return direction === "undo"
        ? invalidateUpdateActionsFromVersion(version, tracingId, reference)
        : revalidateUpdateActionsFromVersion(version, tracingId, reference);
    }),
  );
  const refoldableAddresses = journal.addUnsavedMarker(
    edits,
    direction === "undo",
    markerTransaction.transactionId,
  );
  for (const address of refoldableAddresses) {
    const bucket = cube.getBucket(address);
    if (bucket.type === "data") bucket.refoldFromJournal();
  }
  yield* put(markerTransaction);
  if (addressesTheJournalCantRefold(undoState).length > 0) {
    // These buckets show the state from before the undo or redo until the marker is saved and
    // they are fetched again (see refetchWhatTheJournalCantRefold). Saving right away keeps that
    // short. Otherwise, the marker is saved with the next regular save.
    yield* put(saveNowAction());
  }
  return markerTransaction.transactionId;
}

/*
 * The buckets that an undo or redo of the given edits can't be applied to locally: they show the
 * edits' state from before it until they are fetched again, once the marker is saved. Those
 * that the journal can't refold, because they lack the edits' entries (e.g. their data was
 * fetched after the edit was saved, or they were evicted and fetched again), and those whose
 * fetched data disagrees with the local state (see VolumeJournal.foldOntoFetched).
 */
function addressesTheJournalCantRefold(undoState: VolumePartialUndoState): BucketAddress[] {
  const { tracingId, transactions } = undoState.data;
  const { cube } = Model.getSegmentationTracingLayer(tracingId);
  const journal = cube.getJournal();
  const addresses: BucketAddress[] = [];
  for (const { transactionId, bucketAddresses } of transactions) {
    const edit = journal.editForTransaction(transactionId);
    for (const address of bucketAddresses) {
      const bucket = cube.getBucket(address);
      // Requests in flight may predate the marker, too.
      const mayShowStaleData = bucket.type === "data" && (bucket.hasData() || bucket.isRequested());
      if (mayShowStaleData && (edit == null || !journal.hasEntryOf(address, edit))) {
        addresses.push(address);
      }
    }
  }
  addresses.push(...journal.staleAddresses());
  return addresses;
}

/*
 * Once an undo's or redo's marker is saved, the backend re-folded the edit's buckets. Fetches
 * those again that the journal can't apply it to (see addressesTheJournalCantRefold). The
 * annotation version includes the marker by now, so the fetched data does, too.
 */
function refetchWhatTheJournalCantRefold(undoState: VolumePartialUndoState): void {
  const addresses = addressesTheJournalCantRefold(undoState);
  if (addresses.length === 0) return;
  const { cube, layerRenderingManager } = Model.getSegmentationTracingLayer(
    undoState.data.tracingId,
  );
  cube.refetchBuckets(addresses);
  layerRenderingManager.refresh();
}

function* applyAndGetRevertingVolumeUndoState(
  volumeUndoState: VolumeUndoState,
): Saga<VolumeUndoState> {
  // Applies a VolumeUndoState and returns a new VolumeUndoState for reverting the undo operation.
  const segmentationLayer = Model.getSegmentationTracingLayer(volumeUndoState.data.tracingId);

  if (!segmentationLayer) {
    throw new Error("Undoing a volume annotation but no volume layer exists.");
  }

  const { cube } = segmentationLayer;
  const allBucketSnapshotsForCurrentState: BucketSnapshot[] = [];

  yield* call(
    [Promise, Promise.all],
    volumeUndoState.data.buckets.map(async (bucketSnapshot) => {
      const bucket = cube.getOrCreateBucket(bucketSnapshot.zoomedAddress);

      if (bucket.type === "null") {
        return;
      }

      // Prepare a snapshot of the bucket's current data so that it can be
      // saved in an VolumeUndoState.
      const currentBucketSnapshot = await bucket.getSnapshotBeforeRestore();
      allBucketSnapshotsForCurrentState.push(currentBucketSnapshot);

      await bucket.restoreToSnapshot(bucketSnapshot);
    }),
  );

  const activeVolumeTracing = yield* select((state) =>
    getVolumeTracingById(state.annotation, volumeUndoState.data.tracingId),
  );
  // Segments and SegmentGroups are always handled as immutable. So, no need to copy.
  const currentSegments = activeVolumeTracing.segments;
  const currentSegmentGroups = activeVolumeTracing.segmentGroups;
  // It's important to update the groups first, since the reducer for setSegments would
  // re-assign the group ids if segments belong to non-existent groups.
  yield* put(
    setSegmentGroupsAction(
      volumeUndoState.data.segmentGroups,
      volumeUndoState.data.tracingId,
      true,
    ),
  );
  yield* put(setSegmentsAction(volumeUndoState.data.segments, volumeUndoState.data.tracingId));
  cube.triggerPushQueue();
  return {
    type: "volume",
    data: {
      buckets: allBucketSnapshotsForCurrentState,
      segments: currentSegments,
      segmentGroups: currentSegmentGroups,
      tracingId: volumeUndoState.data.tracingId,
    },
  };
}

export default manageUndoStates;
