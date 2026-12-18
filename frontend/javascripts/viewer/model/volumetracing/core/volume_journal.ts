/**
 * Per-bucket logs of the volume edits in live collaboration, where edits are saved as partial
 * bucket updates and undone with markers.
 *
 * A bucket's content is defined as its base (the backend's content at some version) plus the
 * entries since then, in the backend's order: other users' partial updates as they are
 * incorporated, the user's saved edits at their versions, and the user's unsaved edits last
 * (rebasing re-applies them after everybody else's). An entry is skipped while the last
 * marker of its edit invalidates it.
 *
 * The journal serves three purposes:
 *   1. Bucket load: fold the entries the fetched data doesn't contain onto it.
 *   2. Undo/redo, the user's and others': refold a bucket from its base, without a request.
 *   3. Telling whether the backend's data at some version agrees with the local state, so that
 *      a bucket can be fetched again where it can't be refolded.
 */

import { applyRun, type BucketDiff, type TransactionId, type VoxelRun } from "./bucket_diff";
import { applyBucketWriteToData, type BucketWrite } from "./bucket_write_map";
import {
  type BucketKey,
  type BucketAddress as CoreBucketAddress,
  bucketKey as coreBucketKey,
  type SegmentBucketData,
} from "./volume_annotation_types";

/**
 * The viewer's bucket addresses may omit the additional coordinates, which mean the same as
 * empty ones (see bucketKey).
 */
type BucketAddress = CoreBucketAddress | readonly [number, number, number, number];
export const bucketKey = (address: BucketAddress): BucketKey =>
  coreBucketKey(
    address.length === 5 ? address : [address[0], address[1], address[2], address[3], null],
  );

/**
 * How far back (in versions) entries are kept. The backend lets a marker reach back at most
 * this far (InvalidationRefoldPlanner.maxMarkerDistance), so older entries can't be
 * undone anymore and are folded into the base.
 */
export const JOURNAL_HORIZON_IN_VERSIONS = 1000;

/** An undo (skipped) or redo (not skipped) of an edit. */
type ValidityEvent = {
  skipped: boolean;
  /** The version the marker was saved at. Null while the user's own marker is unsaved. */
  version: number | null;
  /** The save queue transaction of the user's own marker. Null for others' markers. */
  markerTransactionId: string | null;
};

/**
 * One edit: a save queue transaction of the user, or a version of another user. Its entries in
 * all bucket logs share it, so that undoing it affects all of them at once.
 */
export class JournalEdit {
  /** The version the edit was saved at. Null while the user's own edit is unsaved. */
  version: number | null;
  readonly transactionId: TransactionId | null;
  /** The current JournalEdit might have been invalidated and/or revalidated by later versions.
   *  `events` contains all such re-/invalidations so that the last entry in the list tells whether
   *  the edit itself should be skipped during refolding.
   */
  readonly events: ValidityEvent[] = [];

  constructor(version: number | null, transactionId: TransactionId | null) {
    this.version = version;
    this.transactionId = transactionId;
  }

  /** Whether the edit is undone locally, including the user's unsaved markers. */
  get isSkipped(): boolean {
    return this.events.at(-1)?.skipped ?? false;
  }

  /** Whether the edit is undone in the backend's data at the given version. */
  isSkippedOnServerAt(version: number): boolean {
    for (let i = this.events.length - 1; i >= 0; i--) {
      const event = this.events[i];
      if (event.version != null && event.version <= version) return event.skipped;
    }
    return false;
  }

  get hasUnsavedMarkers(): boolean {
    return this.events.some((event) => event.version == null);
  }
}

interface LogEntry {
  edit: JournalEdit;
  runs: VoxelRun[];
}

interface BucketLog {
  address: BucketAddress;
  /**
   * The backend's content at `version`, with the entries of that version and before folded in.
   * Null while the bucket has no backend data yet.
   */
  base: { data: SegmentBucketData; version: number } | null;
  /**
   * While there is no base: the bucket's content when the log started, e.g. its previous data
   * during a refetch. Shown instead of the base until the backend's data arrives (see rebuild).
   */
  placeholder: SegmentBucketData | null;
  /** Ascending in the backend's order; unsaved entries last. */
  entries: LogEntry[];
  /** The write of the edit that is still in progress (e.g., a brush stroke), if any. */
  openWrite: BucketWrite | null;
  /**
   * The bucket's data disagrees with the local state, and the base can't fix that: fetched data
   * contains an edit that is undone locally, or lacks one that is redone. Fetched again once
   * the backend agrees (see foldOntoFetched).
   */
  stale: boolean;
}

/** What foldOntoFetched found out about the fetched data. */
export type FoldResult = {
  /** The data disagrees with the local state about an edit it already contains. */
  mismatch: boolean;
  /**
   * The disagreement stems from the user's own unsaved marker. Fetching again only helps once
   * that marker is saved.
   */
  waitsForUnsavedMarker: boolean;
};

export class VolumeJournal {
  private readonly logs = new Map<BucketKey, BucketLog>();
  private readonly editsByTransactionId = new Map<TransactionId, JournalEdit>();
  private readonly editsByVersion = new Map<number, JournalEdit>();
  // The newest version a marker (the user's or another user's) was saved at, if any.
  private _newestSavedMarkerVersion = Number.NEGATIVE_INFINITY;

  // The log of a bucket that is known to have one: ensureLog has to be called before the bucket
  // changes, as the log needs the content from before the change as its base.
  private logFor(address: BucketAddress): BucketLog {
    const log = this.logs.get(bucketKey(address));
    if (log == null) {
      throw new Error(`The volume journal has no log for bucket ${address}. Call ensureLog first.`);
    }
    return log;
  }

  hasLog(address: BucketAddress): boolean {
    return this.logs.has(bucketKey(address));
  }

  /** Whether the edit in progress wrote to the bucket (see recordOpenWrite). */
  hasOpenWrite(address: BucketAddress): boolean {
    return this.logs.get(bucketKey(address))?.openWrite != null;
  }

  /**
   * Starts a log for a bucket that is about to change, before the change is applied. `data` is
   * its current content if it has backend data (loaded, or known to be empty on the backend),
   * and `version` the annotation version that content reflects. Without backend data, the log
   * has no base until the data is fetched (see foldOntoFetched). Its current content, if any, is
   * the `placeholder` meanwhile. No-op if the log exists.
   */
  ensureLog(
    address: BucketAddress,
    data: SegmentBucketData | null,
    version: number,
    placeholder: SegmentBucketData | null = null,
  ): void {
    const key = bucketKey(address);
    if (this.logs.has(key)) return;
    this.logs.set(key, {
      address,
      base: data != null ? { data: data.slice(), version } : null,
      placeholder: data == null && placeholder != null ? placeholder.slice() : null,
      entries: [],
      openWrite: null,
      stale: false,
    });
  }

  /**
   * Records the write of the edit in progress. Since the writes of an ongoing edit are cumulative
   * (see BucketWrite), this just replaces the bucket's previous open write. Call ensureLog first.
   */
  recordOpenWrite(address: BucketAddress, write: BucketWrite): void {
    this.logFor(address).openWrite = write;
  }

  /**
   * Ends the edit in progress: its open writes are replaced by entries with the committed runs,
   * as an unsaved edit of the given save queue transaction.
   */
  commitOpenWrites(transactionId: TransactionId, bucketDiffs: BucketDiff[]): void {
    this.cancelOpenWrites();
    if (bucketDiffs.length === 0) return;
    const edit = new JournalEdit(null, transactionId);
    this.editsByTransactionId.set(transactionId, edit);
    for (const diff of bucketDiffs) {
      this.logFor(diff.address).entries.push({ edit, runs: diff.runs });
    }
  }

  /**
   * Ends the edit in progress without anything to save (e.g., all writes were outside of the
   * layer): its open writes are dropped.
   */
  cancelOpenWrites(): void {
    for (const log of this.logs.values()) log.openWrite = null;
  }

  /**
   * Sets the version the user's edit was saved at. No-op if the journal has no edit for the
   * transaction, e.g. because the transaction changed another layer.
   */
  setVersionOfEdit(transactionId: TransactionId, version: number): void {
    const edit = this.editsByTransactionId.get(transactionId);
    if (edit == null) return;
    // Several save queue entries can belong to one transaction, and thus to one version.
    if (edit.version === version) return;
    const editOfVersion = this.editsByVersion.get(version);
    if (edit.version != null || editOfVersion != null) {
      // E.g., editForVersion was called for the version before the edit's version was set.
      throw new Error(
        `Cannot set version ${version} for transaction ${transactionId}: ` +
          `it already has version ${edit.version}, or the version has another edit.`,
      );
    }
    edit.version = version;
    this.editsByVersion.set(version, edit);
  }

  /**
   * Another user's partial update of the given version, incorporated during rebasing. Inserted
   * before the user's unsaved entries. Call ensureLog first.
   */
  incorporate(address: BucketAddress, version: number, runs: VoxelRun[]): void {
    const log = this.logFor(address);
    const edit = this.editForVersion(version);
    // Contained in the base already, e.g. when the bucket was fetched meanwhile.
    if (log.base != null && version <= log.base.version) return;
    const firstUnsaved = log.entries.findIndex((entry) => entry.edit.version == null);
    const entry = { edit, runs };
    if (firstUnsaved === -1) log.entries.push(entry);
    else log.entries.splice(firstUnsaved, 0, entry);
  }

  editForVersion(version: number): JournalEdit {
    let edit = this.editsByVersion.get(version);
    if (edit == null) {
      edit = new JournalEdit(version, null);
      this.editsByVersion.set(version, edit);
    }
    return edit;
  }

  editForTransaction(transactionId: TransactionId): JournalEdit | undefined {
    return this.editsByTransactionId.get(transactionId);
  }

  /**
   * The user undoes (skipped) or redoes their edits with a marker that isn't saved yet. Returns
   * the buckets with entries of these edits, which can be refolded.
   */
  addUnsavedMarker(
    edits: JournalEdit[],
    skipped: boolean,
    markerTransactionId: string,
  ): BucketAddress[] {
    for (const edit of edits) edit.events.push({ skipped, version: null, markerTransactionId });
    return this.addressesWithEntriesOf(edits);
  }

  /**
   * Sets the version the user's marker was saved at. No-op if the marker didn't mark any of the
   * journal's edits, e.g. because it was for another layer.
   */
  setVersionOfMarker(markerTransactionId: string, version: number): void {
    let isMarkerOfJournal = false;
    for (const edit of this.allEdits()) {
      for (const event of edit.events) {
        if (event.markerTransactionId === markerTransactionId) {
          event.version = version;
          isMarkerOfJournal = true;
        }
      }
    }
    if (isMarkerOfJournal) {
      this._newestSavedMarkerVersion = Math.max(this._newestSavedMarkerVersion, version);
    }
  }

  /**
   * Removes the user's marker (e.g., because it was rejected) from the edits it marked. Returns
   * the buckets with entries of these edits, which have to be refolded.
   */
  removeMarker(markerTransactionId: string): BucketAddress[] {
    const affected: JournalEdit[] = [];
    for (const edit of this.allEdits()) {
      const index = edit.events.findIndex(
        (event) => event.markerTransactionId === markerTransactionId,
      );
      if (index !== -1) {
        edit.events.splice(index, 1);
        affected.push(edit);
      }
    }
    return this.addressesWithEntriesOf(affected);
  }

  /**
   * Another user's marker for `markedVersion`, saved at `markerVersion`, incorporated during
   * rebasing. Returns the buckets with entries of that version, which can be refolded.
   */
  addIncorporatedMarker(
    markedVersion: number,
    markerVersion: number,
    skipped: boolean,
  ): BucketAddress[] {
    const edit = this.editForVersion(markedVersion);
    edit.events.push({ skipped, version: markerVersion, markerTransactionId: null });
    this._newestSavedMarkerVersion = Math.max(this._newestSavedMarkerVersion, markerVersion);
    return this.addressesWithEntriesOf([edit]);
  }

  /**
   * Whether the backend's data at `version` may disagree with the local state about an edit,
   * because a marker saved after `version` undid or redid it. That's the case for responses to
   * requests that raced with the marker, e.g. requests in flight while another user's marker is
   * incorporated. As it is unknown which buckets the edit touched, any bucket's data at such a
   * version is suspicious, whether or not the bucket has a log.
   * The user's unsaved markers don't count: once they are saved, the undo saga fetches the
   * edit's buckets again (see foldOntoFetched for the bucket's own entries).
   */
  predatesSavedMarker(version: number): boolean {
    if (version >= this._newestSavedMarkerVersion) return false;
    for (const edit of this.allEdits()) {
      if (edit.version == null || edit.version > version || edit.hasUnsavedMarkers) continue;
      if (edit.isSkippedOnServerAt(version) !== edit.isSkipped) return true;
    }
    return false;
  }

  /** The newest version a marker (the user's or another user's) was saved at, if any. */
  get newestSavedMarkerVersion(): number {
    return this._newestSavedMarkerVersion;
  }

  /** Whether the bucket's log holds an entry of the edit, so that it can be refolded locally. */
  hasEntryOf(address: BucketAddress, edit: JournalEdit): boolean {
    const log = this.logs.get(bucketKey(address));
    return log?.entries.some((entry) => entry.edit === edit) ?? false;
  }

  /** The version the bucket's base reflects, if it has one. */
  baseVersion(address: BucketAddress): number | null {
    return this.logs.get(bucketKey(address))?.base?.version ?? null;
  }

  private addressesWithEntriesOf(edits: JournalEdit[]): BucketAddress[] {
    const editSet = new Set(edits);
    const addresses = [];
    for (const log of this.logs.values()) {
      if (log.entries.some((entry) => editSet.has(entry.edit))) addresses.push(log.address);
    }
    return addresses;
  }

  private allEdits(): Set<JournalEdit> {
    return new Set([...this.editsByTransactionId.values(), ...this.editsByVersion.values()]);
  }

  /**
   * The bucket's content according to the log, or null if it has no base. Without a base, the
   * log's placeholder is used (see ensureLog), or else `emptyPlaceholder`, for a bucket that shows
   * local changes while its backend data is loading.
   */
  rebuild(address: BucketAddress, emptyPlaceholder?: SegmentBucketData): SegmentBucketData | null {
    const log = this.logs.get(bucketKey(address));
    if (log == null) return null;
    const start = log.base?.data ?? log.placeholder ?? emptyPlaceholder;
    if (start == null) return null;
    const data = start.slice();
    this.applyEntries(log, data);
    return data;
  }

  // Applies the log's entries that aren't skipped, and its open write, to `data`, in place.
  private applyEntries(log: BucketLog, data: SegmentBucketData): void {
    for (const entry of log.entries) {
      if (entry.edit.isSkipped) continue;
      for (const run of entry.runs) applyRun(data, run);
    }
    if (log.openWrite != null) applyBucketWriteToData(data, log.openWrite);
  }

  /**
   * The backend's content at `version` arrived for the bucket. It becomes the base, the entries
   * it contains are dropped, and the others are applied to `data`, in place.
   *
   * Fetched data can disagree with the local state about an entry it contains: the entry is
   * undone locally but valid at `version`, or vice versa. That can't be fixed from this data, so
   * the result reports it, and the log is marked stale until the bucket is fetched again.
   */
  foldOntoFetched(address: BucketAddress, data: SegmentBucketData, version: number): FoldResult {
    const log = this.logs.get(bucketKey(address));
    const result: FoldResult = { mismatch: false, waitsForUnsavedMarker: false };
    if (log == null) return result;
    const remaining: LogEntry[] = [];
    for (const entry of log.entries) {
      const { edit } = entry;
      if (edit.version == null || edit.version > version) {
        remaining.push(entry);
      } else if (edit.isSkippedOnServerAt(version) !== edit.isSkipped) {
        result.mismatch = true;
        result.waitsForUnsavedMarker ||= edit.hasUnsavedMarkers;
      }
    }
    log.base = { data: data.slice(), version };
    log.placeholder = null;
    log.entries = remaining;
    log.stale = result.mismatch;
    this.applyEntries(log, data);
    return result;
  }

  /** Buckets whose data disagrees with the local state (see BucketLog.stale). */
  staleAddresses(): BucketAddress[] {
    return [...this.logs.values()].filter((log) => log.stale).map((log) => log.address);
  }

  /** The bucket left the cache; a new one gets the backend's content at a newer version. */
  dropLog(address: BucketAddress): void {
    this.logs.delete(bucketKey(address));
  }

  /**
   * Folds entries older than the horizon into their bases and forgets about them, as they can't
   * be undone anymore. Logs left without anything to fold are dropped, which frees their base.
   * The horizon is only about new markers, though. Entries are kept that may still be needed:
   * - those of edits with unsaved markers: if a marker is rejected, the edit has to be refolded
   *   in its previous state (see removeMarker).
   * - those of buckets whose data is still to be fetched (logs without a base) or is being
   *   fetched again (`isFetching`): the data may predate them (see foldOntoFetched).
   * As a log's entries are folded in order, an entry that is kept keeps the later ones, too.
   * Otherwise, it would be applied on top of them, e.g. overriding later writes of other users.
   */
  trim(currentVersion: number, isFetching: (address: BucketAddress) => boolean): void {
    const threshold = currentVersion - JOURNAL_HORIZON_IN_VERSIONS;
    const isOld = (edit: JournalEdit) =>
      edit.version != null && edit.version <= threshold && !edit.hasUnsavedMarkers;
    const editsWithEntries = new Set<JournalEdit>();
    for (const [key, log] of this.logs) {
      const { base } = log;
      let foldedCount = 0;
      if (base != null && !isFetching(log.address)) {
        while (foldedCount < log.entries.length && isOld(log.entries[foldedCount].edit)) {
          const { edit, runs } = log.entries[foldedCount];
          if (!edit.isSkipped) for (const run of runs) applyRun(base.data, run);
          base.version = Math.max(base.version, edit.version as number);
          foldedCount++;
        }
      }
      log.entries = log.entries.slice(foldedCount);
      for (const entry of log.entries) editsWithEntries.add(entry.edit);
      // Stale logs are kept, as they tell which buckets have to be fetched again (see
      // staleAddresses).
      if (log.entries.length === 0 && log.openWrite == null && !log.stale) this.logs.delete(key);
    }
    for (const [version, edit] of this.editsByVersion) {
      if (!isOld(edit) || editsWithEntries.has(edit)) continue;
      this.editsByVersion.delete(version);
      if (edit.transactionId != null) this.editsByTransactionId.delete(edit.transactionId);
    }
  }

  /** For tests and debugging. */
  get logCount(): number {
    return this.logs.size;
  }
}
