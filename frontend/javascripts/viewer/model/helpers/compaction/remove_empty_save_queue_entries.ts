import type { SaveQueueEntry } from "viewer/store";

/*
 * Removes the entries without update actions from the save queue, e.g., after rebasing removed
 * their actions. Each entry would otherwise become a version without any changes.
 *
 * A transaction with more than MAXIMUM_ACTION_COUNT_PER_BATCH update actions is split into several
 * entries (see PUSH_SAVE_QUEUE_TRANSACTION). The tracingstore stores them until the entry with the
 * last index arrives and then commits all of them as one version (see
 * AnnotationTransactionService.handleUpdateGroupOfTransaction). So an empty entry of such a
 * transaction doesn't create a version of its own, and it is kept. This way, the indices and the
 * count of the entries never change, which matters as some entries may have been sent already.
 *
 * Only if none of the entries of a split transaction contains actions anymore, and none of them was
 * sent yet, the whole transaction is removed, as it would become a version without any changes.
 *
 * Must only be called for the whole save queue, not a part of it, as whether a split transaction
 * is empty depends on all of its remaining entries.
 */
export function removeEmptySaveQueueEntries(queue: SaveQueueEntry[]): SaveQueueEntry[] {
  // Fast path: nothing to remove, so the save queue stays untouched (same reference).
  if (queue.every((entry) => entry.actions.length > 0)) return queue;

  // Determine per transaction whether all of its entries are empty and none of them was sent yet.
  const isRemovableByTransaction = new Map<string, boolean>();
  for (const { transactionId, transactionGroupIndex, actions } of queue) {
    // The entries of a transaction are sent in the order of their indices. So if the first
    // remaining entry doesn't have the index 0, the entries before it were sent already, and the
    // transaction has to be completed.
    const isRemovableSoFar =
      isRemovableByTransaction.get(transactionId) ?? transactionGroupIndex === 0;
    isRemovableByTransaction.set(transactionId, isRemovableSoFar && actions.length === 0);
  }

  return queue.filter(
    (entry) =>
      entry.actions.length > 0 ||
      // Empty entries of split transactions are kept, unless the whole transaction is removed.
      (entry.transactionGroupCount > 1 && !isRemovableByTransaction.get(entry.transactionId)),
  );
}
