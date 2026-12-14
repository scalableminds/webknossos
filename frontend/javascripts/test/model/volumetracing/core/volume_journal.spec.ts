import { BucketVoxelMask } from "viewer/model/volumetracing/core/bucket_voxel_mask";
import type { BucketAddress } from "viewer/model/volumetracing/core/volume_annotation_types";
import {
  JOURNAL_HORIZON_IN_VERSIONS,
  VolumeJournal,
} from "viewer/model/volumetracing/core/volume_journal";
import { describe, expect, it } from "vitest";

// One bucket of 32³ uint16 voxels; the tests only look at the first few.
const address: BucketAddress = [1, 2, 3, 0, null];
const empty = () => new Uint16Array(32 ** 3);
const first = (data: Uint16Array, count = 4) => Array.from(data.subarray(0, count));
// Writes `value` to the voxels [start, start + length).
const runs = (start: number, length: number, value: number) => [
  { start, length, value: BigInt(value) },
];
const diffs = (start: number, length: number, value: number) => [
  { address, runs: runs(start, length, value) },
];

// For trim: no bucket's data is being fetched.
const isNotFetching = () => false;

// A journal with a loaded bucket whose base (at version 10) is empty.
function loadedJournal() {
  const journal = new VolumeJournal();
  journal.ensureLog(address, empty(), 10);
  return journal;
}

describe("VolumeJournal", () => {
  it("puts the user's unsaved edits after others' incorporated ones", () => {
    const journal = loadedJournal();
    journal.commitOpenWrites("mine", diffs(0, 2, 5));
    journal.incorporate(address, 11, runs(1, 2, 7));
    // Mine was made later, but isn't saved: the backend will apply it after version 11.
    expect(first(journal.rebuild(address) as Uint16Array)).toEqual([5, 5, 7, 0]);
  });

  it("applies the open write of the edit in progress last, and replaces it on commit", () => {
    const journal = loadedJournal();
    const mask = new BucketVoxelMask();
    mask.markRun(0, 3);
    journal.recordOpenWrite(address, { mask, value: 4n });
    journal.incorporate(address, 11, runs(2, 2, 7));
    expect(first(journal.rebuild(address) as Uint16Array)).toEqual([4, 4, 4, 7]);
    // The committed diff may differ from the open write (e.g. after mag propagation).
    journal.commitOpenWrites("mine", diffs(0, 1, 4));
    expect(first(journal.rebuild(address) as Uint16Array)).toEqual([4, 0, 7, 7]);
  });

  it("undoes and redoes an edit locally, keeping later edits", () => {
    const journal = loadedJournal();
    journal.commitOpenWrites("mine", diffs(0, 3, 5));
    journal.setVersionOfEdit("mine", 11);
    journal.incorporate(address, 12, runs(2, 2, 7));
    const mine = journal.editForTransaction("mine")!;

    expect(journal.addUnsavedMarker([mine], true, "undo")).toEqual([address]);
    expect(first(journal.rebuild(address) as Uint16Array)).toEqual([0, 0, 7, 7]);
    journal.setVersionOfMarker("undo", 13);
    journal.addUnsavedMarker([mine], false, "redo");
    expect(first(journal.rebuild(address) as Uint16Array)).toEqual([5, 5, 7, 7]);
  });

  it("reverts a rejected marker", () => {
    const journal = loadedJournal();
    journal.commitOpenWrites("mine", diffs(0, 2, 5));
    const mine = journal.editForTransaction("mine")!;
    journal.addUnsavedMarker([mine], true, "undo");
    expect(journal.removeMarker("undo")).toEqual([address]);
    expect(first(journal.rebuild(address) as Uint16Array)).toEqual([5, 5, 0, 0]);
  });

  it("applies others' markers at their versions", () => {
    const journal = loadedJournal();
    journal.incorporate(address, 11, runs(0, 2, 7));
    expect(journal.addIncorporatedMarker(11, 12, true)).toEqual([address]);
    expect(first(journal.rebuild(address) as Uint16Array)).toEqual([0, 0, 0, 0]);
    const edit = journal.editForVersion(11);
    expect(edit.isSkippedOnServerAt(11)).toBe(false);
    expect(edit.isSkippedOnServerAt(12)).toBe(true);
  });

  describe("foldOntoFetched", () => {
    it("applies only the entries the fetched data doesn't contain", () => {
      const journal = new VolumeJournal();
      journal.ensureLog(address, null, 10);
      journal.incorporate(address, 11, runs(0, 1, 7));
      journal.incorporate(address, 12, runs(1, 1, 8));
      journal.commitOpenWrites("mine", diffs(2, 1, 5));
      // The backend's content at version 11 has version 11's write, and something else that
      // version 12 overwrites.
      const fetched = empty();
      fetched.set([7, 3, 3]);
      expect(journal.foldOntoFetched(address, fetched, 11)).toEqual({
        mismatch: false,
        waitsForUnsavedMarker: false,
      });
      expect(first(fetched)).toEqual([7, 8, 5, 0]);
      // The fetched data is the new base; version 11's entry is folded into it.
      expect(journal.baseVersion(address)).toBe(11);
      expect(journal.hasEntryOf(address, journal.editForVersion(11))).toBe(false);
      expect(journal.hasEntryOf(address, journal.editForVersion(12))).toBe(true);
    });

    it("reports data that contains an edit the user undid with an unsaved marker", () => {
      const journal = loadedJournal();
      journal.commitOpenWrites("mine", diffs(0, 2, 5));
      journal.setVersionOfEdit("mine", 11);
      journal.addUnsavedMarker([journal.editForTransaction("mine")!], true, "undo");

      // Fetched before the marker is saved: the data still contains the edit.
      const before = empty();
      before.set([5, 5]);
      expect(journal.foldOntoFetched(address, before, 11)).toEqual({
        mismatch: true,
        waitsForUnsavedMarker: true,
      });
      expect(journal.staleAddresses()).toEqual([address]);

      // Fetched after the marker was saved at 12: the backend agrees.
      journal.setVersionOfMarker("undo", 12);
      expect(journal.foldOntoFetched(address, empty(), 12)).toEqual({
        mismatch: false,
        waitsForUnsavedMarker: false,
      });
      expect(journal.staleAddresses()).toEqual([]);
    });

    it("reports data fetched before another user's marker that it contains", () => {
      const journal = new VolumeJournal();
      journal.ensureLog(address, null, 10);
      journal.incorporate(address, 11, runs(0, 1, 7));
      journal.addIncorporatedMarker(11, 13, true);
      expect(journal.foldOntoFetched(address, empty(), 12)).toEqual({
        mismatch: true,
        waitsForUnsavedMarker: false,
      });
    });
  });

  it("folds entries beyond the horizon into the base, without changing the content", () => {
    const journal = loadedJournal();
    journal.incorporate(address, 11, runs(0, 1, 7));
    journal.commitOpenWrites("mine", diffs(1, 1, 5));
    journal.setVersionOfEdit("mine", 12);
    journal.incorporate(address, 13, runs(2, 1, 8));
    journal.addIncorporatedMarker(13, 14, true);
    const before = first(journal.rebuild(address) as Uint16Array);

    journal.trim(12 + JOURNAL_HORIZON_IN_VERSIONS, isNotFetching);
    expect(first(journal.rebuild(address) as Uint16Array)).toEqual(before);
    expect(journal.editForTransaction("mine")).toBeUndefined();
    expect(journal.hasEntryOf(address, journal.editForVersion(13))).toBe(true);

    // Once everything is beyond the horizon, the log (and its base) is dropped.
    journal.trim(13 + JOURNAL_HORIZON_IN_VERSIONS, isNotFetching);
    expect(journal.logCount).toBe(0);
  });

  it("keeps an edit with an unsaved marker beyond the horizon, so that a rejected marker can be reverted", () => {
    const journal = loadedJournal();
    journal.commitOpenWrites("mine", diffs(0, 2, 5));
    journal.setVersionOfEdit("mine", 11);
    journal.incorporate(address, 12, runs(1, 2, 7));
    journal.addUnsavedMarker([journal.editForTransaction("mine")!], true, "undo");

    // A rebase catches up beyond the horizon before the marker is saved.
    journal.trim(12 + JOURNAL_HORIZON_IN_VERSIONS, isNotFetching);
    expect(first(journal.rebuild(address) as Uint16Array)).toEqual([0, 7, 7, 0]);

    // The server rejects the marker. The edit is valid again, below version 12's write, which
    // overwrites one of its voxels.
    expect(journal.removeMarker("undo")).toEqual([address]);
    expect(first(journal.rebuild(address) as Uint16Array)).toEqual([5, 7, 7, 0]);

    // Once nothing is pending anymore, both are folded into the base.
    journal.trim(12 + JOURNAL_HORIZON_IN_VERSIONS, isNotFetching);
    expect(journal.logCount).toBe(0);
  });

  it("keeps entries beyond the horizon that a bucket's data still to be fetched may predate", () => {
    // The bucket's data was never fetched, and its request is in flight.
    const journal = new VolumeJournal();
    journal.ensureLog(address, null, 10);
    journal.incorporate(address, 11, runs(0, 1, 7));
    journal.trim(11 + JOURNAL_HORIZON_IN_VERSIONS, isNotFetching);
    const fetched = empty();
    journal.foldOntoFetched(address, fetched, 10);
    expect(first(fetched)).toEqual([7, 0, 0, 0]);
  });

  it("keeps entries beyond the horizon that a bucket's data being fetched again may predate", () => {
    const journal = loadedJournal();
    journal.incorporate(address, 11, runs(0, 1, 7));
    journal.trim(11 + JOURNAL_HORIZON_IN_VERSIONS, () => true);
    // The request was sent before version 11 was incorporated.
    const fetched = empty();
    journal.foldOntoFetched(address, fetched, 10);
    expect(first(fetched)).toEqual([7, 0, 0, 0]);
    // Once the data arrived, the entry is folded and forgotten.
    journal.trim(11 + JOURNAL_HORIZON_IN_VERSIONS, isNotFetching);
    expect(journal.logCount).toBe(0);
  });

  it("refolds a placeholder for a bucket without backend data", () => {
    const journal = new VolumeJournal();
    journal.ensureLog(address, null, 10);
    journal.commitOpenWrites("mine", diffs(0, 2, 5));
    expect(journal.rebuild(address)).toBeNull();
    expect(first(journal.rebuild(address, empty()) as Uint16Array)).toEqual([5, 5, 0, 0]);
  });

  it("refuses changes to buckets without a log", () => {
    const journal = new VolumeJournal();
    // ensureLog has to come first, as the log needs the content from before the change.
    expect(() => journal.commitOpenWrites("mine", diffs(0, 2, 5))).toThrow();
    expect(() => journal.incorporate(address, 11, runs(0, 2, 7))).toThrow();
  });

  it("refuses to set an edit's version to one that already has an edit", () => {
    const journal = loadedJournal();
    journal.commitOpenWrites("mine", diffs(0, 2, 5));
    journal.setVersionOfEdit("mine", 11);
    // Another save queue entry of the same transaction.
    journal.setVersionOfEdit("mine", 11);
    expect(() => journal.setVersionOfEdit("mine", 12)).toThrow();
    journal.commitOpenWrites("later", diffs(0, 2, 6));
    expect(() => journal.setVersionOfEdit("later", 11)).toThrow();
  });

  it("ignores the versions of another layer's transactions", () => {
    const journal = loadedJournal();
    journal.setVersionOfEdit("otherLayersEdit", 11);
    // Version 11 is still free for an edit of this layer.
    journal.commitOpenWrites("mine", diffs(0, 2, 5));
    journal.setVersionOfEdit("mine", 11);
    expect(journal.editForTransaction("otherLayersEdit")).toBeUndefined();
    expect(journal.editForTransaction("mine")?.version).toBe(11);
  });

  it("tells whether data at a version predates a marker of an edit it contains", () => {
    const journal = new VolumeJournal();
    // Another user's edit of version 11, undone at version 13.
    journal.addIncorporatedMarker(11, 13, true);
    expect(journal.predatesSavedMarker(10)).toBe(false); // Doesn't contain the edit.
    expect(journal.predatesSavedMarker(11)).toBe(true);
    expect(journal.predatesSavedMarker(12)).toBe(true);
    expect(journal.predatesSavedMarker(13)).toBe(false); // Contains the undo.

    // The user's saved edit of version 14, undone with a marker that isn't saved yet: the undo
    // saga fetches its buckets once the marker is saved.
    const mine = loadedJournal();
    mine.commitOpenWrites("mine", diffs(0, 2, 5));
    mine.setVersionOfEdit("mine", 14);
    mine.addUnsavedMarker([mine.editForTransaction("mine")!], true, "undo");
    expect(mine.predatesSavedMarker(14)).toBe(false);
    mine.setVersionOfMarker("undo", 15);
    expect(mine.predatesSavedMarker(14)).toBe(true);
    expect(mine.predatesSavedMarker(15)).toBe(false);
  });

  it("ignores another user's partial update that the base already contains", () => {
    // The bucket was fetched at version 12, which includes the update of version 11.
    const journal = new VolumeJournal();
    const fetched = empty();
    fetched[0] = 7;
    journal.ensureLog(address, fetched, 12);
    journal.incorporate(address, 11, runs(0, 2, 7));
    expect(first(journal.rebuild(address) as Uint16Array)).toEqual([7, 0, 0, 0]);
    // It isn't an entry: undoing version 11 can't take it out of this bucket.
    expect(journal.hasEntryOf(address, journal.editForVersion(11))).toBe(false);
  });

  it("forgets the log of an evicted bucket, while its edit stays undoable elsewhere", () => {
    const journal = loadedJournal();
    const otherAddress: BucketAddress = [2, 2, 3, 0, null];
    journal.ensureLog(otherAddress, empty(), 10);
    journal.commitOpenWrites("mine", [
      ...diffs(0, 2, 5),
      { address: otherAddress, runs: runs(0, 1, 5) },
    ]);
    journal.dropLog(address);

    expect(journal.hasLog(address)).toBe(false);
    expect(journal.rebuild(address)).toBeNull();
    // Undoing the edit refolds only the bucket that still has a log. The evicted one gets the
    // backend's content when it is fetched again (see predatesSavedMarker and the undo saga).
    const mine = journal.editForTransaction("mine")!;
    expect(journal.addUnsavedMarker([mine], true, "undo")).toEqual([otherAddress]);
    expect(first(journal.rebuild(otherAddress) as Uint16Array)).toEqual([0, 0, 0, 0]);
  });
});
