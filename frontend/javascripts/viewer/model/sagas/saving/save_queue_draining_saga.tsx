/*
 * This module contains the sagas responsible for sending the contents of the save queue
 * to the back-end (thus, draining the queue).
 */

import { sendSaveRequestWithToken } from "admin/rest_api";
import Date from "libs/date";
import ErrorHandling from "libs/error_handling";
import Toast from "libs/toast";
import window, { alert, location } from "libs/window";
import memoizeOne from "memoize-one";
import messages from "messages";
import { actionChannel, call, delay, flush, put, race, take } from "typed-redux-saga";
import { ControlModeEnum } from "viewer/constants";
import {
  isConcurrentCollaborationMode,
  maySendSaveRequest,
} from "viewer/model/accessors/annotation_accessor";
import { getMagInfo } from "viewer/model/accessors/dataset_accessor";
import { getVolumeTracings } from "viewer/model/accessors/volumetracing_accessor";
import {
  setBookmarkCreatedAtVersionAction,
  setBookmarkThumbnailSavedAtVersionAction,
} from "viewer/model/actions/annotation_actions";
import {
  type OperationId,
  SYNC_RELATED_OPERATION_IDS,
} from "viewer/model/actions/operation_context_actions";
import {
  dispatchEnsureHasNewestVersionAsync,
  notifyAboutRejectedTransactionsAction,
  notifyAboutSavedTransactionsAction,
  type SaveNowAction,
  setHasSaveErrorAction,
  setLastSaveTimestampAction,
  setVersionNumberAction,
  shiftSaveQueueAction,
  snapshotAnnotationStateForNextRebaseAction,
} from "viewer/model/actions/save_actions";
import compactSaveQueue from "viewer/model/helpers/compaction/compact_save_queue";
import {
  globalPositionToBucketPosition,
  globalPositionToBucketPositionWithMag,
} from "viewer/model/helpers/position_converter";
import type { Saga } from "viewer/model/sagas/effect_generators";
import { select } from "viewer/model/sagas/effect_generators";
import {
  getOrCreateOperationContext,
  type OperationContext,
} from "viewer/model/sagas/operation_context_saga";
import { ensureWkInitialized } from "viewer/model/sagas/ready_sagas";
import {
  MAX_SAVE_RETRY_WAITING_TIME,
  MAXIMUM_ACTION_COUNT_PER_SAVE,
  PUSH_THROTTLE_TIME,
  SAVE_RETRY_WAITING_TIME,
} from "viewer/model/sagas/saving/save_saga_constants";
import {
  isValidityMarker,
  type UpdateAction,
  type UpdateActionsValidityAction,
} from "viewer/model/sagas/volume/update_actions";
import type { VolumeJournal } from "viewer/model/volumetracing/core/volume_journal";
import { Model, Store } from "viewer/singletons";
import type { SaveQueueEntry, WebknossosState } from "viewer/store";
import { waitFor } from "../saga_helpers";
import {
  getCurrentMutexFetchingStrategy,
  MutexFetchingStrategy,
  subscribeToAnnotationMutex,
} from "./save_mutex_saga";

const MAX_ON_CONFLICT_RETRIES = 10;
// The tracingstore rejects invalid undo/redo markers with this status (see
// AnnotationTransactionService.validateValidityMarkers).
const UNPROCESSABLE_ENTITY = 422;

export function* pushSaveQueueAsync(): Saga<never> {
  /*
   * This saga continuously drains the save queue by sending its content to the server.
   */
  yield* call(ensureWkInitialized);

  yield* put(setLastSaveTimestampAction());
  const saveNowChannel = yield* actionChannel<SaveNowAction>("SAVE_NOW");
  let loopCounter = 0;

  while (true) {
    loopCounter++;
    let saveQueue;
    // Check whether the save queue is actually empty, the PUSH_SAVE_QUEUE_TRANSACTION action
    // could have been triggered during the call to sendSaveRequestToServer
    saveQueue = yield* select((state) => state.save.queue);

    if (saveQueue.length === 0) {
      if (loopCounter % 100 === 0) {
        // See https://github.com/scalableminds/webknossos/pull/6076 (or 82e16e1) for an explanation
        // of this delay call.
        yield* delay(0);
      }

      yield* take("PUSH_SAVE_QUEUE_TRANSACTION");
      // The save queue was empty and just got filled. Ignore any pre-existing saveNow actions from
      // the buffer as we don't want to immediately save now (new SAVE_NOW actions are needed for that.
      yield* flush(saveNowChannel);
    }

    const { forcePush: firstForcePush } = yield* race({
      timeout: delay(PUSH_THROTTLE_TIME),
      forcePush: take(saveNowChannel),
    });

    let bestForcePush: SaveNowAction | undefined;
    if (firstForcePush != null) {
      const remainingActions = yield* flush(saveNowChannel);
      const allActions = [firstForcePush, ...remainingActions];
      bestForcePush = allActions.find((a) => a.operationContext != null) ?? allActions.at(-1)!;
    }

    yield* waitFor(maySendSaveRequest);

    const enforceEmptySaveQueue = bestForcePush != null;
    const operationContext: OperationContext | null = bestForcePush?.operationContext ?? null;

    function* runSaveRetryLoop(ctx: OperationContext) {
      let shouldRetryOnConflict = true;
      let retryCount = 0;
      while (shouldRetryOnConflict) {
        shouldRetryOnConflict = (yield* call(
          synchronizeAnnotationWithBackend,
          enforceEmptySaveQueue,
          ctx,
        )).hadConflict;
        ++retryCount;
        if (retryCount > MAX_ON_CONFLICT_RETRIES) {
          const annotation = yield* select((state) => state.annotation);
          yield* call(
            [ErrorHandling, ErrorHandling.notify],
            new Error("Saving annotation repeatedly failed due to conflict '409' status code"),
            { annotationVersion: annotation.version, annotationId: annotation.annotationId },
          );
          Toast.error(
            "Saving your changes failed repeatedly due to conflict with other user's changes. Please consider reloading to resolve this. This will lose your latest unsaved changes.",
          );
        }
      }
    }

    const saveCtx = yield* getOrCreateOperationContext(
      {
        id: "SAVE",
        description: "Saving annotation",
        behaviorWhenDisallowed: "ignore",
        allowAdditionalOperation,
      },
      operationContext,
    );
    if (saveCtx != null) {
      yield* saveCtx.execute(() => runSaveRetryLoop(saveCtx));
    } else {
      console.warn(
        "Ignoring request to save because an operation is ongoing. Waiting for new request.",
      );
    }
  }
}

export function* synchronizeAnnotationWithBackend(
  enforceEmptySaveQueue: boolean,
  operationContext?: OperationContext,
): Saga<{ hadConflict: boolean }> {
  let unsubscribeFromAnnotationMutexSaga = null;
  const collaborationMode = yield* select((state) => state.annotation.collaborationMode);
  if (collaborationMode === "Concurrent") {
    // Wait until we may save (due to mutex acquisition).
    unsubscribeFromAnnotationMutexSaga = yield* call(
      subscribeToAnnotationMutex,
      "Save Queue Draining",
    );
    // Wait until we have the newest version. This *must* happen after
    // subscribeToAnnotationMutex, because otherwise there would be a
    // race condition where the frontend thinks that it knows about the newest
    // version when in fact somebody else saved a newer version in the meantime.
    yield* call(dispatchEnsureHasNewestVersionAsync, Store.dispatch, operationContext);
  }
  // Send (parts of) the save queue to the server.
  // There are three main cases:
  // 1) forcePush is true
  //    The user explicitly requested to save an annotation.
  //    In this case, batches are sent to the server until the save
  //    queue is empty. Note that the save queue might be added to
  //    while saving is in progress. Still, the save queue will be
  //    drained until it is empty. If the user hits save and continuously
  //    annotates further, a high number of save-requests might be sent.
  // 2) forcePush is false
  //    The auto-save interval was reached at time T. The following code
  //    will determine how many items are in the save queue at this time T.
  //    Exactly that many items will be sent to the server.
  //    New items that might be added to the save queue during saving, will be
  //    ignored (they will be picked up in the next iteration of this loop).
  //    Otherwise, the risk of a high number of save-requests (see case 1)
  //    would be present here, too (note the risk would be greater, because the
  //    user didn't use the save button which is usually accompanied by a small pause).
  // 3) In a live collab scenario we need to drain the whole save queue to get a state
  //    where we are sure that server is in sync with the backend and after saving the
  //    annotation state can be used as a new rebase-able version (RebaseRelevantAnnotationState).
  //    TODO (#4259): Later iterations of live collaboration might need to change this behaviour here.
  //    e.g. continuous skeleton tracing might save too long / endlessly if traced very fast.
  //    See https://github.com/scalableminds/webknossos/pull/8723#discussion_r2419981285
  const currentMutexFetchingStrategy = yield* call(getCurrentMutexFetchingStrategy);
  const isLiveCollabActive = currentMutexFetchingStrategy === MutexFetchingStrategy.AdHoc;
  const shouldSaveRequestFailOnConflict = !isLiveCollabActive;

  const itemCountToSave =
    enforceEmptySaveQueue || isLiveCollabActive
      ? Number.POSITIVE_INFINITY
      : yield* select((state) => state.save.queue.length);
  let savedItemCount = 0;
  let saveQueue = [];
  while (savedItemCount < itemCountToSave) {
    saveQueue = yield* select((state) => state.save.queue);

    if (saveQueue.length > 0) {
      const { numberOfSentItems, hadConflict } = yield* call(
        sendSaveRequestToServer,
        shouldSaveRequestFailOnConflict,
      );
      savedItemCount += numberOfSentItems;
      if (hadConflict) {
        return { hadConflict: true };
      }
    } else {
      break;
    }
  }
  if (saveQueue.length === 0 && unsubscribeFromAnnotationMutexSaga) {
    yield call(unsubscribeFromAnnotationMutexSaga);
  }
  // Update RebaseRelevantAnnotationState information as new updates have been stored on the server.
  if (saveQueue.length === 0) {
    yield* put(snapshotAnnotationStateForNextRebaseAction());
  }
  return { hadConflict: false };
}

function getRetryWaitTime(retryCount: number) {
  // Exponential backoff up until MAX_SAVE_RETRY_WAITING_TIME
  return Math.min(2 ** retryCount * SAVE_RETRY_WAITING_TIME, MAX_SAVE_RETRY_WAITING_TIME);
}

export function* sendSaveRequestToServer(
  shouldFailOnConflict: boolean,
): Saga<{ numberOfSentItems: number; hadConflict: boolean }> {
  /*
   * Saves a reasonably-sized part of the save queue to the server (plus retry-mechanism).
   * The saga returns the number of save queue items that were saved.
   */

  const saveQueue = yield* select((state) => state.save.queue);
  const batch = sliceAppropriateBatchCount(saveQueue);
  let compactedBatch = compactSaveQueue(batch);
  const version = yield* select((state) => state.annotation.version);
  const annotationId = yield* select((state) => state.annotation.annotationId);
  const tracingStoreUrl = yield* select((state) => state.annotation.tracingStore.url);
  let versionIncrement: number;
  [compactedBatch, versionIncrement] = addVersionNumbers(compactedBatch, version);
  const savedVersions = yield* select((state) => state.save.versionByTransactionId);
  const resolvedBatch = resolveMarkedTransactions(compactedBatch, savedVersions);
  if (resolvedBatch == null) {
    // An undo/redo refers to an edit whose version is unknown. That shouldn't happen: markers are
    // always saved in a request of their own (see sliceAppropriateBatchCount), so the edits they
    // refer to were saved in an earlier request, whose versions are remembered (see
    // MAX_REMEMBERED_TRANSACTION_VERSIONS). Treated like a rejection.
    console.warn("An undo or redo refers to an edit of unknown version. It is dropped.");
    yield* call(dropRejectedMarkers, batch, compactedBatch);
    return { numberOfSentItems: batch.length, hadConflict: false };
  }
  compactedBatch = resolvedBatch;
  let retryCount = 0;

  // This while-loop only exists for the purpose of a retry-mechanism
  while (true) {
    // Errors after the server stored the request aren't retried, as that would send it again.
    let exceptionAfterSuccessfulSave = false;

    try {
      const startTime = Date.now();
      yield* call(
        sendSaveRequestWithToken,
        `${tracingStoreUrl}/tracings/annotation/${annotationId}/update?token=`,
        {
          method: "POST",
          data: compactedBatch,
          compress: process.env.NODE_ENV === "production",
          // Suppressing error toast, as the doWithToken retry with personal token functionality should not show an error.
          // Instead the error is logged and setSaveErrorDisplay should take care of showing an error to the user.
          showErrorToast: false,
        },
      );
      const endTime = Date.now();

      if (endTime - startTime > PUSH_THROTTLE_TIME) {
        yield* call(
          [ErrorHandling, ErrorHandling.notify],
          new Error(
            `Warning: Save request took more than ${Math.ceil(PUSH_THROTTLE_TIME / 1000)} seconds.`,
          ),
        );
      }

      // The journals learn about the save before anything else does, so that they agree with it.
      // Only the last group of a transaction stands for it, as the tracingstore stores the
      // transaction once that group arrives (see updateJournalsAfterSave).
      const lastGroupsOfJournalTransactions = compactedBatch.filter(
        (entry) => isLastTransactionGroup(entry) && isJournalTransaction(entry),
      );
      if (lastGroupsOfJournalTransactions.length > 0) {
        const volumeTracingIds = yield* select((state) =>
          getVolumeTracings(state.annotation).map((tracing) => tracing.tracingId),
        );
        try {
          updateJournalsAfterSave(
            lastGroupsOfJournalTransactions,
            volumeTracingIds,
            version + versionIncrement,
          );
        } catch (error) {
          console.warn("Error when updating the volume journals. No retry possible. Error:", error);
          exceptionAfterSuccessfulSave = true;
          throw error;
        }
      }
      yield* put(setVersionNumberAction(version + versionIncrement));
      yield* put(setLastSaveTimestampAction());
      yield* put(shiftSaveQueueAction(batch.length));
      yield* setSavedBookmarkVersions(compactedBatch);

      yield* put(
        notifyAboutSavedTransactionsAction(
          new Map(compactedBatch.map((entry) => [entry.transactionId, entry.version])),
        ),
      );

      try {
        yield* call(markBucketsAsNotDirty, compactedBatch);
      } catch (error) {
        // If markBucketsAsNotDirty fails some reason, wk cannot recover from this error.
        console.warn("Error when marking buckets as clean. No retry possible. Error:", error);
        exceptionAfterSuccessfulSave = true;
        throw error;
      }

      yield* call(setSaveErrorDisplay, false);
      return { numberOfSentItems: batch.length, hadConflict: false };
    } catch (error) {
      if (exceptionAfterSuccessfulSave) {
        throw error;
      }

      const httpStatus = getHttpStatus(error);
      if (httpStatus === UNPROCESSABLE_ENTITY && compactedBatch.every(consistsOfValidityMarkers)) {
        // The server rejected an undo or redo (see InvalidationRefoldPlanner.validate), before
        // storing it. Retrying won't help, and would block saving forever. So it is dropped, and
        // the undo saga is told. As markers are sent in requests of their own, nothing else is
        // dropped with it. Other failures (e.g., 400 for an unavailable storage) are no verdict
        // on the marker, which may even be stored already, so those are retried.
        console.warn("The server rejected an undo or redo, which is dropped. Error:", error);
        yield* call(dropRejectedMarkers, batch, compactedBatch);
        // The server's error (which contains its reason) isn't an Error, so it is prefixed with a
        // readable title. The rejection is expected occasionally (e.g., for an undo of a version
        // that is too old), so it is reported as a warning.
        yield* call(
          { context: ErrorHandling, fn: ErrorHandling.notifyWithPrefix },
          error,
          "The server rejected an undo or redo: ",
          {
            markers: compactedBatch.flatMap((entry) =>
              entry.actions.filter(isValidityMarker).map((action) => ({
                name: action.name,
                markedVersion:
                  action.name === "invalidateUpdateActionsFromVersion"
                    ? action.value.invalidatedVersion
                    : action.value.revalidatedVersion,
                version: entry.version,
              })),
            ),
            compactedBatch,
          },
          "warning",
        );
        // Earlier attempts may have failed for other reasons. As for a successful save, that
        // error is resolved. The undo saga warns about the rejection separately.
        yield* call(setSaveErrorDisplay, false);
        return { numberOfSentItems: batch.length, hadConflict: false };
      }

      console.warn("Error during saving. Will retry. Error:", error);
      if (httpStatus === 409 && !shouldFailOnConflict) {
        return { numberOfSentItems: 0, hadConflict: true };
      }

      const controlMode = yield* select((state) => state.temporaryConfiguration.controlMode);
      const isViewOrSandboxMode =
        controlMode === ControlModeEnum.VIEW || controlMode === ControlModeEnum.SANDBOX;

      if (!isViewOrSandboxMode) {
        // Notify user about error unless, view or sandbox mode is active. In that case,
        // we do not need to show the error as it is not so important and distracts the user.
        yield* call(setSaveErrorDisplay, true);
      }

      // Log the error to airbrake. Also compactedBatch needs to be within an object
      // as otherwise the entries would be spread by the notify function.
      // @ts-expect-error
      yield* call({ context: ErrorHandling, fn: ErrorHandling.notify }, error, {
        compactedBatch,
        retryCount,
      });

      if (httpStatus === 409) {
        // HTTP Code 409 'conflict' for dirty state
        window.onbeforeunload = null;
        yield* call(
          [ErrorHandling, ErrorHandling.notify],
          new Error("Saving failed due to '409' status code"),
        );

        yield* call(alert, messages["save.failed_simultaneous_tracing"]);
        location.reload();

        throw new Error("Saving failed due to conflict.");
      }

      yield* race({
        timeout: delay(getRetryWaitTime(retryCount)),
        forcePush: take("SAVE_NOW"),
      });
      retryCount++;
    }
  }
}

function allowAdditionalOperation(pendingId: OperationId, state: WebknossosState) {
  if (isConcurrentCollaborationMode(state)) {
    // In concurrent collab mode, we forbid users from editing during saving
    // because editing would interfere with rebase operations. No new operations
    // should be started.
    return false;
  }

  if (SYNC_RELATED_OPERATION_IDS.includes(pendingId)) {
    // We never want to allow starting concurrent sync related operations (saving + rebasing)
    // as high-level operations (child operations are not checked here, since they are
    // granted execution by passing around an existing operation context).
    return false;
  }
  // The current user is the only one that is allowed to edit the annotation currently.
  // The current save operation should not prohibit other operations that the user
  // initiates.
  return true;
}

// The individual actions are needed by the undo saga, so they are not batched.
function* setSavedBookmarkVersions(batch: Array<SaveQueueEntry>) {
  for (const entry of batch) {
    for (const action of entry.actions) {
      if (action.name === "addBookmark") {
        yield* put(setBookmarkCreatedAtVersionAction(action.value.id, entry.version));
      }
      if (
        (action.name === "addBookmark" || action.name === "updateBookmarkThumbnail") &&
        action.value.largeThumbnailDataBase64 != null
      ) {
        yield* put(
          setBookmarkThumbnailSavedAtVersionAction(
            action.value.id,
            entry.version,
            action.value.largeThumbnailDataBase64,
          ),
        );
      }
    }
  }
}

function* markBucketsAsNotDirty(batch: Array<SaveQueueEntry>) {
  const getLayerAndMagInfoForTracingId = memoizeOne((tracingId: string) => {
    const segmentationLayer = Model.getSegmentationTracingLayer(tracingId);
    const segmentationMagInfo = getMagInfo(segmentationLayer.mags);
    return [segmentationLayer, segmentationMagInfo] as const;
  });
  for (const saveEntry of batch) {
    for (const updateAction of saveEntry.actions) {
      if (updateAction.name === "updateBucket") {
        const { actionTracingId: tracingId } = updateAction.value;
        const [segmentationLayer, segmentationMagInfo] = getLayerAndMagInfoForTracingId(tracingId);

        const { position, mag, additionalCoordinates } = updateAction.value;
        const magIndex = segmentationMagInfo.getIndexByMag(mag);
        const zoomedBucketAddress = globalPositionToBucketPosition(
          position,
          segmentationMagInfo.getDenseMags(),
          magIndex,
          additionalCoordinates,
        );
        const bucket = segmentationLayer.cube.getOrCreateBucket(zoomedBucketAddress);

        if (bucket.type === "null") {
          continue;
        }

        bucket.fullBucketSaveState.dirtyCount--;

        if (bucket.fullBucketSaveState.dirtyCount === 0) {
          bucket.markAsPushed();
        }
      } else if (updateAction.name === "updateBucketPartial") {
        // The backend has the partial update now, so the bucket may be garbage collected
        // again once it has no other unsaved ones (see DataBucket.partialUpdateState).
        const { actionTracingId, position, mag, additionalCoordinates } = updateAction.value;
        const { cube } = Model.getSegmentationTracingLayer(actionTracingId);
        const bucket = cube.getBucket(
          globalPositionToBucketPositionWithMag(position, mag, additionalCoordinates),
        );
        if (bucket.type === "data" && bucket.partialUpdateState.unsavedCount > 0) {
          bucket.partialUpdateState.unsavedCount--;
        }
      }
    }
  }
}

export function* setSaveErrorDisplay(
  hasError: boolean,
  permanentError: boolean = false,
): Saga<void> {
  yield* put(setHasSaveErrorAction(hasError));

  if (hasError) {
    const message = permanentError ? messages["save.failed.permanent"] : messages["save.failed"];
    Toast.error(message, {
      sticky: true,
    });
  } else {
    closeSaveErrorToasts();
  }
}

// The toasts are not part of the store, so they are not cleared when the store is reset.
export function closeSaveErrorToasts(): void {
  Toast.close(messages["save.failed.permanent"]);
  Toast.close(messages["save.failed"]);
}

// Drops a request of undo/redo markers from the save queue that can't be saved, reverts them in
// the journals, and tells the undo saga.
function* dropRejectedMarkers(
  batch: Array<SaveQueueEntry>,
  compactedBatch: Array<SaveQueueEntry>,
): Saga<void> {
  yield* put(shiftSaveQueueAction(batch.length));
  for (const entry of compactedBatch) {
    // Marker transactions consist of markers only (see consistsOfValidityMarkers).
    const tracingIds = new Set(
      entry.actions.filter(isValidityMarker).map((action) => action.value.actionTracingId),
    );
    for (const tracingId of tracingIds) {
      const { cube } = Model.getSegmentationTracingLayer(tracingId);
      for (const address of cube.getJournalIfExists()?.removeMarker(entry.transactionId) ?? []) {
        const bucket = cube.getBucket(address);
        if (bucket.type === "data") bucket.refoldFromJournal();
      }
    }
  }
  yield* put(
    notifyAboutRejectedTransactionsAction(compactedBatch.map((entry) => entry.transactionId)),
  );
}

/*
 * Undo/redo markers may refer to the save queue transaction of an edit that wasn't saved yet
 * when the marker was made (see invalidateUpdateActionsFromVersion). Resolves them to the
 * version the transaction was saved at. As markers are always saved in a request of their own
 * (see sliceAppropriateBatchCount), that happened in an earlier request. Null if a version is
 * unknown.
 */
function resolveMarkedTransactions(
  batch: Array<SaveQueueEntry>,
  savedVersions: Readonly<Record<string, number>>,
): Array<SaveQueueEntry> | null {
  const resolvedBatch: Array<SaveQueueEntry> = [];
  for (const entry of batch) {
    const actions: Array<UpdateAction> = [];
    for (const action of entry.actions) {
      if (!isValidityMarker(action) || action.value.markedTransactionId == null) {
        actions.push(action);
        continue;
      }
      const version = savedVersions[action.value.markedTransactionId];
      if (version == null) {
        return null;
      }
      actions.push(withMarkedVersion(action, version));
    }
    resolvedBatch.push({ ...entry, actions });
  }
  return resolvedBatch;
}

// The marker with the given version instead of a transaction (see resolveMarkedTransactions).
function withMarkedVersion(
  marker: UpdateActionsValidityAction,
  version: number,
): UpdateActionsValidityAction {
  if (marker.name === "invalidateUpdateActionsFromVersion") {
    const { markedTransactionId: _markedTransactionId, ...value } = marker.value;
    return { ...marker, value: { ...value, invalidatedVersion: version } };
  }
  const { markedTransactionId: _markedTransactionId, ...value } = marker.value;
  return { ...marker, value: { ...value, revalidatedVersion: version } };
}

// Tells the volume journals at which versions the user's edits and undo/redo markers were saved
// (only the last groups of their transactions, see lastGroupsOfJournalTransactions above), and
// trims the journals (see VolumeJournal).
// A transaction with many update actions is stored in several save queue entries, its transaction
// groups (see transactionGroupIndex and transactionGroupCount). They can be sent in different save
// requests. The tracingstore stores the transaction only once its last group arrives. Until then,
// the backend's data doesn't contain it, even at the transaction's version. So the journals are
// told only about the last group.
// All volume layers' journals are told (there are only a few), which is simpler than keeping track
// of the layers that a transaction's earlier groups changed. A journal ignores transactions of
// other layers.
function updateJournalsAfterSave(
  lastGroupsOfSavedTransactions: Array<SaveQueueEntry>,
  volumeTracingIds: Array<string>,
  newestVersion: number,
): void {
  const cubesWithJournal = volumeTracingIds
    .map((tracingId) => Model.getSegmentationTracingLayer(tracingId).cube)
    .filter((cube) => cube.getJournalIfExists() != null);
  const journals = cubesWithJournal.map((cube) => cube.getJournal());
  for (const lastGroup of lastGroupsOfSavedTransactions) {
    tellJournalsTransactionWasSaved(journals, lastGroup);
  }
  // Trimmed once per request, after the journals were told about all saved transactions, as
  // trimming goes through all logs of a journal.
  for (const cube of cubesWithJournal) cube.trimJournal(newestVersion);
}

// Whether the entry is the last group of its transaction. Every save queue entry belongs to a
// transaction (see transactionId), though most transactions consist of a single entry (group 0 of
// 1), which this is true for as well. Only a transaction with many update actions is split into
// several groups.
function isLastTransactionGroup(entry: SaveQueueEntry): boolean {
  return entry.transactionGroupIndex === entry.transactionGroupCount - 1;
}

// Whether the entry belongs to a transaction the journals know about: an edit saved as partial
// bucket updates or undo/redo markers. These transactions consist of nothing else, so each of
// their groups tells.
function isJournalTransaction(entry: SaveQueueEntry): boolean {
  return entry.actions.some(
    (action) => isValidityMarker(action) || action.name === "updateBucketPartial",
  );
}

function tellJournalsTransactionWasSaved(
  journals: Array<VolumeJournal>,
  lastGroup: SaveQueueEntry,
): void {
  // An entry consists of either undo/redo markers or other update actions (see
  // consistsOfValidityMarkers).
  const isMarkerTransaction = lastGroup.actions.some(isValidityMarker);
  for (const journal of journals) {
    if (isMarkerTransaction) {
      journal.setVersionOfMarker(lastGroup.transactionId, lastGroup.version);
    } else {
      journal.setVersionOfEdit(lastGroup.transactionId, lastGroup.version);
    }
  }
}

// The HTTP status code of a failed request (see handle_request_error_helper), or null for other errors.
function getHttpStatus(error: unknown): number | null {
  return typeof error === "object" &&
    error != null &&
    "status" in error &&
    typeof error.status === "number"
    ? error.status
    : null;
}

// Whether the entry consists of undo/redo markers. Entries that mix them with other update actions
// aren't supported (see pushValidityMarkerTransaction), as a rejection couldn't be handled.
function consistsOfValidityMarkers(entry: SaveQueueEntry): boolean {
  const markerCount = entry.actions.filter(isValidityMarker).length;
  if (markerCount > 0 && markerCount < entry.actions.length) {
    throw new Error("A save queue entry must not mix undo/redo markers with other update actions.");
  }
  return markerCount > 0;
}

// This function returns the first n batches of the provided array, so that the count of
// all actions in these n batches does not exceed MAXIMUM_ACTION_COUNT_PER_SAVE.
// A transaction of undo/redo markers is sent in a request of its own, so that a rejection by the
// server can be attributed to it (see sendSaveRequestToServer).
function sliceAppropriateBatchCount(allBatches: Array<SaveQueueEntry>): Array<SaveQueueEntry> {
  const firstMarkerIndex = allBatches.findIndex(consistsOfValidityMarkers);
  if (firstMarkerIndex === 0) {
    const { transactionId } = allBatches[0];
    const end = allBatches.findIndex((batch) => batch.transactionId !== transactionId);
    return end === -1 ? allBatches : allBatches.slice(0, end);
  }
  const batches = firstMarkerIndex === -1 ? allBatches : allBatches.slice(0, firstMarkerIndex);
  const slicedBatches = [];
  let actionCount = 0;

  for (const batch of batches) {
    const newActionCount = actionCount + batch.actions.length;

    if (newActionCount <= MAXIMUM_ACTION_COUNT_PER_SAVE) {
      actionCount = newActionCount;
      slicedBatches.push(batch);
    } else {
      break;
    }
  }

  return slicedBatches;
}

// Sets the createdAtVersion of added bookmarks and the thumbnailSavedAtVersion of sent thumbnails to the
// version of the save request. As the versions are assigned anew for every save request (e.g.
// after rebasing), so are these. The server rejects the request if they don't match.
function addVersionToBookmarkAction(action: UpdateAction, version: number): UpdateAction {
  if (action.name !== "addBookmark" && action.name !== "updateBookmarkThumbnail") {
    return action;
  }
  const hasThumbnails =
    action.value.largeThumbnailDataBase64 != null || action.value.smallThumbnailDataBase64 != null;
  const thumbnailSavedAtVersion = hasThumbnails ? version : action.value.thumbnailSavedAtVersion;
  return action.name === "addBookmark"
    ? { ...action, value: { ...action.value, createdAtVersion: version, thumbnailSavedAtVersion } }
    : { ...action, value: { ...action.value, thumbnailSavedAtVersion } };
}

export function addVersionNumbers(
  updateActionsBatches: Array<SaveQueueEntry>,
  lastVersion: number,
): [Array<SaveQueueEntry>, number] {
  let versionIncrement = 0;
  const batchesWithVersions = updateActionsBatches.map((batch) => {
    if (batch.transactionGroupIndex === 0) {
      versionIncrement++;
    }
    const version = lastVersion + versionIncrement;
    const actions = batch.actions.some(
      (action) => action.name === "addBookmark" || action.name === "updateBookmarkThumbnail",
    )
      ? batch.actions.map((action) => addVersionToBookmarkAction(action, version))
      : batch.actions;
    return { ...batch, actions, version };
  });
  return [batchesWithVersions, versionIncrement];
}
