import { removeEmptySaveQueueEntries } from "viewer/model/helpers/compaction/remove_empty_save_queue_entries";
import { deleteSegmentVolumeAction } from "viewer/model/sagas/volume/update_actions";
import type { SaveQueueEntry } from "viewer/store";
import { describe, expect, it } from "vitest";

const action = deleteSegmentVolumeAction(1n, "volumeTracingId");

// An entry of the given transaction. isEmpty marks entries whose actions were removed.
function entry(
  transactionId: string,
  transactionGroupIndex: number,
  transactionGroupCount: number,
  isEmpty = false,
): SaveQueueEntry {
  return {
    version: -1,
    timestamp: 0,
    authorId: "author",
    actions: isEmpty ? [] : [action],
    transactionId,
    transactionGroupCount,
    transactionGroupIndex,
    stats: null,
    info: "",
  };
}

describe("removeEmptySaveQueueEntries", () => {
  it("returns the save queue if no entry is empty", () => {
    const queue = [entry("a", 0, 1), entry("b", 0, 2), entry("b", 1, 2)];
    expect(removeEmptySaveQueueEntries(queue)).toBe(queue);
  });

  it("removes empty entries and empty unsent split transactions", () => {
    const queue = [
      entry("a", 0, 1, true),
      entry("b", 0, 3, true),
      entry("b", 1, 3),
      entry("b", 2, 3),
      entry("c", 0, 3),
      entry("c", 1, 3, true),
      entry("c", 2, 3),
      entry("d", 0, 2),
      entry("d", 1, 2, true),
      entry("e", 0, 2, true),
      entry("e", 1, 2, true),
      entry("f", 0, 1),
    ];
    // Split transactions keep their empty entries (and thus their indices and count), unless
    // all of their entries are empty.
    expect(removeEmptySaveQueueEntries(queue)).toEqual([
      queue[1],
      queue[2],
      queue[3],
      queue[4],
      queue[5],
      queue[6],
      queue[7],
      queue[8],
      queue[11],
    ]);
  });

  it("keeps the entries of partly sent transactions, even if all of them are empty", () => {
    // Entries 0 and 1 of both transactions were sent already.
    const queue = [
      entry("a", 2, 5),
      entry("a", 3, 5, true),
      entry("a", 4, 5),
      entry("b", 2, 4, true),
      entry("b", 3, 4, true),
    ];
    expect(removeEmptySaveQueueEntries(queue)).toEqual(queue);
  });
});
