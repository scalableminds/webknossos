import flow from "lodash-es/flow";
import isEqual from "lodash-es/isEqual";
import without from "lodash-es/without";
import type {
  UpdateUserBoundingBoxInSkeletonTracingAction,
  UpdateUserBoundingBoxInVolumeTracingAction,
} from "viewer/model/sagas/volume/update_actions";
import type { SaveQueueEntry } from "viewer/store";

/*
 * Whether the entry consists of one update action that compaction may remove or merge. Entries of
 * a transaction that was split into several entries (see PUSH_SAVE_QUEUE_TRANSACTION) are never
 * removed: the tracingstore commits such a transaction only once all of its entries arrived (see
 * AnnotationTransactionService.handleUpdateGroupOfTransaction).
 */
function isSingleActionEntry(entry: SaveQueueEntry): boolean {
  return entry.actions.length === 1 && entry.transactionGroupCount === 1;
}

function removeAllButLastUpdateActiveItemAndCameraAction(
  updateActionsBatches: Array<SaveQueueEntry>,
) {
  // This part of the code removes all entries from the save queue that consist only of
  // one update{ActiveNode,ActiveSegmentId,Camera} update action, except for the last one
  const updateActiveNodeOnlyBatches = updateActionsBatches.filter(
    (batch) => isSingleActionEntry(batch) && batch.actions[0].name === "updateActiveNode",
  );
  const updateActiveSegmentIdOnlyBatches = updateActionsBatches.filter(
    (batch) => isSingleActionEntry(batch) && batch.actions[0].name === "updateActiveSegmentId",
  );

  const updateCameraOnlyBatches = updateActionsBatches.filter(
    (batch) => isSingleActionEntry(batch) && batch.actions[0].name === "updateCamera",
  );

  return without(
    updateActionsBatches,
    ...updateActiveNodeOnlyBatches.slice(0, -1),
    ...updateActiveSegmentIdOnlyBatches.slice(0, -1),
    ...updateCameraOnlyBatches.slice(0, -1),
  );
}

function removeAllButLastUpdateTdCameraAction(updateActionsBatches: Array<SaveQueueEntry>) {
  // This part of the code removes all entries from the save queue that consist only of
  // one updateTdCamera update action, except for the last one
  const updateTracingOnlyBatches = updateActionsBatches.filter(
    (batch) => isSingleActionEntry(batch) && batch.actions[0].name === "updateTdCamera",
  );
  return without(updateActionsBatches, ...updateTracingOnlyBatches.slice(0, -1));
}

function removeSubsequentUpdateTreeActions(updateActionsBatches: Array<SaveQueueEntry>) {
  const obsoleteUpdateActions = [];

  // If two updateTree update actions for the same treeId follow one another, the first one is obsolete
  for (let i = 0; i < updateActionsBatches.length - 1; i++) {
    const currentBatch = updateActionsBatches[i];
    const nextBatch = updateActionsBatches[i + 1];
    const currentActions = currentBatch.actions;
    const nextActions = nextBatch.actions;

    if (
      isSingleActionEntry(currentBatch) &&
      currentActions[0].name === "updateTree" &&
      isSingleActionEntry(nextBatch) &&
      nextActions[0].name === "updateTree" &&
      currentActions[0].value.id === nextActions[0].value.id
    ) {
      obsoleteUpdateActions.push(currentBatch);
    }
  }

  return without(updateActionsBatches, ...obsoleteUpdateActions);
}

function removeSubsequentUpdateNodeActions(updateActionsBatches: Array<SaveQueueEntry>) {
  const obsoleteUpdateActions = [];

  // If two updateNode update actions for the same nodeId follow one another, the first one is obsolete
  for (let i = 0; i < updateActionsBatches.length - 1; i++) {
    const currentBatch = updateActionsBatches[i];
    const nextBatch = updateActionsBatches[i + 1];
    const currentActions = currentBatch.actions;
    const nextActions = nextBatch.actions;

    if (
      isSingleActionEntry(currentBatch) &&
      currentActions[0].name === "updateNode" &&
      isSingleActionEntry(nextBatch) &&
      nextActions[0].name === "updateNode" &&
      currentActions[0].value.id === nextActions[0].value.id
    ) {
      obsoleteUpdateActions.push(currentBatch);
    }
  }

  return without(updateActionsBatches, ...obsoleteUpdateActions);
}

export function removeSubsequentUpdateBBoxActions(updateActionsBatches: Array<SaveQueueEntry>) {
  // Actions are obsolete, if they are for the same bounding box and for the same prop.
  // E.g. when rezising a bounding box, multiple updateActions are sent during the resize, while only the last one is needed.
  const previousActionsById: Record<
    string,
    UpdateUserBoundingBoxInSkeletonTracingAction | UpdateUserBoundingBoxInVolumeTracingAction
  > = {};

  const relevantActions = [];
  for (let i = updateActionsBatches.length - 1; i >= 0; i--) {
    const currentBatch = updateActionsBatches[i];
    const currentActions = currentBatch.actions;
    if (
      isSingleActionEntry(currentBatch) &&
      ["updateUserBoundingBoxInSkeletonTracing", "updateUserBoundingBoxInVolumeTracing"].includes(
        currentActions[0].name,
      )
    ) {
      const currentAction = currentActions[0] as
        | UpdateUserBoundingBoxInSkeletonTracingAction
        | UpdateUserBoundingBoxInVolumeTracingAction;
      const previousAction = previousActionsById[currentAction.value.actionTracingId];
      if (
        previousAction == null ||
        previousAction.name !== currentAction.name ||
        previousAction.value.boundingBoxId !== currentAction.value.boundingBoxId ||
        !isEqual(
          new Set(Object.keys(previousAction.value)),
          new Set(Object.keys(currentAction.value)),
        )
      ) {
        relevantActions.unshift(currentBatch);
      }
      previousActionsById[currentAction.value.actionTracingId] = currentAction;
    } else {
      relevantActions.unshift(currentBatch);
    }
  }
  return relevantActions;
}

function removeSubsequentUpdateSegmentActions(
  updateActionsBatches: SaveQueueEntry[],
): SaveQueueEntry[] {
  /*
   * Multiple updateSegmentPartial actions are merged if they
   * are consecutive and refer to the same segment.
   * The most important use case for this is when using the color
   * picker for changing a segment's color as this emits update
   * actions on each change.
   */
  const result: SaveQueueEntry[] = [];

  let i = 0;
  while (i < updateActionsBatches.length) {
    const currentBatch = updateActionsBatches[i];
    const currentActions = currentBatch.actions;

    // Merging of subsequent update actions is only done
    // when a batch contains exactly one updateSegmentPartial action.
    const currentAction = currentActions[0];
    if (isSingleActionEntry(currentBatch) && currentAction.name === "updateSegmentPartial") {
      let mergedValue = { ...currentAction.value };
      let j = i + 1;

      // Merge all following same-id updates
      while (j < updateActionsBatches.length) {
        const nextBatch = updateActionsBatches[j];
        const nextActions = nextBatch.actions;
        const nextAction = nextActions[0];

        if (
          isSingleActionEntry(nextBatch) &&
          nextAction.name === "updateSegmentPartial" &&
          nextAction.value.id === currentAction.value.id &&
          nextAction.value.actionTracingId === currentAction.value.actionTracingId
        ) {
          mergedValue = { ...mergedValue, ...nextAction.value };
          j++;
        } else {
          break;
        }
      }

      result.push({
        ...currentBatch,
        actions: [
          {
            name: "updateSegmentPartial",
            value: mergedValue,
          },
        ],
      });

      i = j;
    } else {
      result.push(currentBatch);
      i++;
    }
  }

  return result;
}

const compactAll = flow([
  removeAllButLastUpdateActiveItemAndCameraAction,
  removeAllButLastUpdateTdCameraAction,
  removeSubsequentUpdateNodeActions,
  removeSubsequentUpdateTreeActions,
  removeSubsequentUpdateSegmentActions,
  removeSubsequentUpdateBBoxActions,
]);

export default function compactSaveQueue(
  updateActionsBatches: Array<SaveQueueEntry>,
): Array<SaveQueueEntry> {
  // Remove empty batches, except for those of split transactions, which keep their indices and
  // count (see removeEmptySaveQueueEntries).
  const result = updateActionsBatches.filter(
    (updateActionsBatch) =>
      updateActionsBatch.actions.length > 0 || updateActionsBatch.transactionGroupCount > 1,
  );

  return compactAll(result);
}
