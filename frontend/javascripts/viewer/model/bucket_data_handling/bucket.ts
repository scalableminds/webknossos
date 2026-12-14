import ErrorHandling from "libs/error_handling";
import { mod, sleep } from "libs/utils";
import window from "libs/window";
import noop from "lodash-es/noop";
import throttle from "lodash-es/throttle";
import { createNanoEvents, type Emitter } from "nanoevents";
import { Color } from "three";
import type { AdditionalCoordinate, BucketDataArray, ElementClass } from "types/api_types";
import type { BoundingBoxMinMaxType } from "types/bounding_box";
import type { BucketAddress, Vector3 } from "viewer/constants";
import Constants from "viewer/constants";
import type { MaybeUnmergedBucketLoadedPromise } from "viewer/model/actions/volumetracing_actions";
import { addBucketToUndoAction } from "viewer/model/actions/volumetracing_actions";
import type DataCube from "viewer/model/bucket_data_handling/data_cube";
import { PullQueueConstants } from "viewer/model/bucket_data_handling/pullqueue";
import type TemporalBucketManager from "viewer/model/bucket_data_handling/temporal_bucket_manager";
import { bucketPositionToGlobalAddress } from "viewer/model/helpers/position_converter";
import Store from "viewer/store";
import { getActiveMagIndexForLayer } from "../accessors/flycam_accessor";
import { getConstructorForElementClass, uint8ToTypedBuffer } from "../helpers/typed_buffer";
import type { VoxelRun } from "../volumetracing/core/bucket_diff";
import { applyBucketWriteToData, type BucketWrite } from "../volumetracing/core/bucket_write_map";
import type { SegmentBucketData } from "../volumetracing/core/volume_annotation_types";
import BucketSnapshot, { type PendingOperation } from "./bucket_snapshot";

export enum BucketStateEnum {
  UNREQUESTED = "UNREQUESTED",
  REQUESTED = "REQUESTED",
  MISSING = "MISSING", // Missing means that the bucket couldn't be found on the data store
  LOADED = "LOADED",
}
export type BucketStateEnumType = keyof typeof BucketStateEnum;

const WARNING_THROTTLE_THRESHOLD = 10000;

// Number of additional attempts ensureLoaded() makes to load a bucket after its request
// failed (e.g. due to a backend error, a network error or an aborted request caused by a
// concurrent reload), before giving up and throwing an error.
const DEFAULT_ENSURE_LOADED_RETRY_COUNT = 3;

const warnMergeWithoutPendingOperations = throttle(() => {
  ErrorHandling.notify(
    new Error("Bucket.mergeWithFullBucket() was called with an empty list of pending operations."),
  );
}, WARNING_THROTTLE_THRESHOLD);

const warnAwaitedMissingBucket = throttle(() => {
  ErrorHandling.notify(new Error("Awaited missing bucket"));
}, WARNING_THROTTLE_THRESHOLD);

export function assertNonNullBucket(bucket: Bucket): asserts bucket is DataBucket {
  if (bucket.type === "null") {
    throw new Error("Unexpected null bucket.");
  }
}

export class NullBucket {
  readonly type = "null" as const;

  hasData(): boolean {
    return false;
  }

  needsRequest(): boolean {
    return false;
  }

  getData(): BucketDataArray {
    throw new Error("NullBucket has no data.");
  }

  ensureLoaded(): Promise<void> {
    return Promise.resolve();
  }
}

export const NULL_BUCKET = new NullBucket();
export type Bucket = DataBucket | NullBucket;

// This set saves whether a bucket is already added to the current undo volume batch
// and gets cleared when a volume transaction is ended (marked by the action
// FINISH_ANNOTATION_STROKE).
const bucketsAlreadyInUndoState: Set<Bucket> = new Set();
export function markVolumeTransactionEnd() {
  bucketsAlreadyInUndoState.clear();
}

export type SomeContainment =
  | { type: "full" }
  | {
      type: "partial";
      // min is inclusive
      min: Vector3;
      // max is exclusive
      max: Vector3;
    };
export type Containment =
  | SomeContainment
  | {
      type: "no";
    };

// Saving edits as whole buckets (updateBucket), outside of collaborative volume
// annotation. Edits go through startDataMutationForFullBucket and
// endDataMutationForFullBucket, the push queue and undo snapshots. This will be removed
// together with updateBucket.
type FullBucketSaveState = {
  // If dirty, the bucket's data was potentially edited and needs to be
  // saved to the server.
  dirty: boolean;
  // `dirtyCount` reflects how many pending snapshots of the bucket exist.
  // A pending snapshot is a snapshot which was either
  // - not yet saved (after successful saving the dirtyCount is decremented) or
  // - not yet created by the PushQueue, since the PushQueue creates the snapshots
  //   in a debounced manner
  dirtyCount: number;
  // Local writes made while the bucket was loading. mergeWithFullBucket() replays them
  // onto the backend's data.
  pendingOperations: Array<PendingOperation>;
  maybeUnmergedBucketLoadedPromise: MaybeUnmergedBucketLoadedPromise;
};

// Saving edits as partial bucket updates (updateBucketPartial), in collaborative
// volume annotation. Edits go through applyOwnWrite and incorporatePartialUpdate, which
// record them in the cube's journal (see VolumeJournal), and don't use FullBucketSaveState.
type PartialUpdateState = {
  // How many partial updates of this bucket are in the save queue. While there are
  // any, the bucket isn't garbage collected: fetched again, its data would lack them.
  unsavedCount: number;
};

export class DataBucket {
  readonly type = "data" as const;
  readonly elementClass: ElementClass;
  readonly zoomedAddress: BucketAddress;
  cube: DataCube;
  temporalBucketManager: TemporalBucketManager;
  _fallbackBucket: Bucket | null | undefined;

  // Loading and caching
  state: BucketStateEnumType;
  data: BucketDataArray | null | undefined;
  // The full wire-format buffer `data` was extracted from (for most layers this is identical to
  // `data`; for a t-recycling layer's bucket, this is the *shared* 32-t-slice buffer.
  rawBucketData: BucketDataArray | null | undefined;
  // The bucket-picker tick during which this bucket was last marked as needed.
  lastNeededTick: number = -1;
  // Especially, for segmentation buckets, it can be interesting to
  // know whether a certain ID is contained in this bucket. To
  // speed up such requests a cached set of the contained values
  // can be stored in cachedValueSet.
  cachedValueSet: Set<number> | Set<bigint> | null = null;

  // Events and debug visualization
  emitter: Emitter;
  throttledTriggerLabeled: () => void;
  visualizedMesh: Record<string, any> | null | undefined;
  visualizationColor: Color | null | undefined;

  // Saving edits as whole buckets (see FullBucketSaveState).
  fullBucketSaveState: FullBucketSaveState = {
    dirty: false,
    dirtyCount: 0,
    pendingOperations: [],
    maybeUnmergedBucketLoadedPromise: null,
  };

  // Saving edits as partial bucket updates (see PartialUpdateState).
  partialUpdateState: PartialUpdateState = {
    unsavedCount: 0,
  };
  // The annotation version the bucket's backend data was fetched at. Null until it arrives
  // (and for layers without versions). See VolumeJournal.foldOntoFetched.
  fetchedVersion: number | null = null;

  constructor(
    elementClass: ElementClass,
    zoomedAddress: BucketAddress,
    temporalBucketManager: TemporalBucketManager,
    public containment: SomeContainment,
    cube: DataCube,
  ) {
    this.emitter = createNanoEvents();
    this.elementClass = elementClass;
    this.cube = cube;
    this.zoomedAddress = zoomedAddress;
    this.temporalBucketManager = temporalBucketManager;
    this.state = BucketStateEnum.UNREQUESTED;
    this.data = null;
    this.rawBucketData = null;

    if (this.cube.isSegmentation) {
      this.throttledTriggerLabeled = throttle(() => this.trigger("bucketLabeled"), 10);
    } else {
      this.throttledTriggerLabeled = noop;
    }
  }

  once(event: string, callback: (...args: any[]) => any): () => void {
    const unbind = this.emitter.on(event, (...args: any[]) => {
      unbind();
      callback(...args);
    });
    return unbind;
  }

  on(event: string, cb: (...args: any[]) => any): () => void {
    return this.emitter.on(event, cb);
  }

  trigger(event: string, ...args: any[]): void {
    this.emitter.emit(event, ...args);
  }

  getBoundingBox(): BoundingBoxMinMaxType {
    const min = bucketPositionToGlobalAddress(this.zoomedAddress, this.cube.magInfo);
    const bucketMag = this.cube.magInfo.getMagByIndexOrThrow(this.zoomedAddress[3]);
    const max: Vector3 = [
      min[0] + Constants.BUCKET_WIDTH * bucketMag[0],
      min[1] + Constants.BUCKET_WIDTH * bucketMag[1],
      min[2] + Constants.BUCKET_WIDTH * bucketMag[2],
    ];
    return {
      min,
      max,
    };
  }

  getGlobalPosition(): Vector3 {
    return bucketPositionToGlobalAddress(this.zoomedAddress, this.cube.magInfo);
  }

  getTopLeftInMag(): Vector3 {
    return [
      this.zoomedAddress[0] * Constants.BUCKET_WIDTH,
      this.zoomedAddress[1] * Constants.BUCKET_WIDTH,
      this.zoomedAddress[2] * Constants.BUCKET_WIDTH,
    ];
  }

  mayBeGarbageCollected(respectNeededFlag: boolean): boolean {
    const mayBeCollected =
      (!respectNeededFlag || !this.isNeeded()) &&
      !this.fullBucketSaveState.dirty &&
      this.state !== BucketStateEnum.REQUESTED &&
      this.fullBucketSaveState.dirtyCount === 0 &&
      this.partialUpdateState.unsavedCount === 0 &&
      // The edit in progress isn't counted as unsaved yet. Collecting the bucket would drop the
      // write from the journal, so that the edit couldn't be committed.
      !(this.cube.getJournalIfExists()?.hasOpenWrite(this.zoomedAddress) ?? false);
    return mayBeCollected;
  }

  destroy(): void {
    // Since we rely on the GC to collect buckets, we
    // can easily have references to buckets which prohibit GC.
    // As a countermeasure, we set the data attribute to null
    // so that at least the big memory hog is tamed (unfortunately,
    // this doesn't help against references which point directly to this.data)
    this.data = null;
    this.rawBucketData = null;
    this.invalidateValueSet();
    // A new bucket gets the backend's content at a newer version. Buckets with unsaved
    // partial updates are never collected (see mayBeGarbageCollected).
    this.cube.getJournalIfExists()?.dropLog(this.zoomedAddress);
    this.trigger("bucketCollected");
    // Remove all event handlers (see https://github.com/ai/nanoevents#remove-all-listeners)
    this.emitter.events = {};
  }

  needsRequest(): boolean {
    return this.state === BucketStateEnum.UNREQUESTED;
  }

  isRequested(): boolean {
    return this.state === BucketStateEnum.REQUESTED;
  }

  isLoaded(): boolean {
    return this.state === BucketStateEnum.LOADED;
  }

  isMissing(): boolean {
    return this.state === BucketStateEnum.MISSING;
  }

  needsBackendData(): boolean {
    /*
    "Needs backend data" means that the front-end has not received any data (nor "missing" reply) for this bucket, yet.
    The return value does
      - not tell whether the data fetching was already initiated (does not differentiate between UNREQUESTED and REQUESTED)
      - not tell whether the backend actually has data for the address (does not differentiate between LOADED and MISSING)
    */
    return this.state === BucketStateEnum.UNREQUESTED || this.state === BucketStateEnum.REQUESTED;
  }

  getAddress(): Vector3 {
    return [this.zoomedAddress[0], this.zoomedAddress[1], this.zoomedAddress[2]];
  }

  getAdditionalCoordinates(): AdditionalCoordinate[] | undefined | null {
    return this.zoomedAddress[4];
  }

  // The "t" (time) additional coordinate.
  // Returns 0 if the layer has no t-axis; not worth caching.
  getT(): number {
    return this.getAdditionalCoordinates()?.find((coord) => coord.name === "t")?.value ?? 0;
  }

  is3DVoxelInsideBucket = (voxel: Vector3, zoomStep: number) => {
    // Checks whether a given 3D voxel is outside of the bucket it refers to (i.e., a coordinate is negative
    // or greater than 32). If this is the case, the bucket address of the neighbor which contains the position
    // is also returned along with the adjusted voxel coordinate in that neighboring bucket.
    const neighbourBucketAddress: BucketAddress = [
      this.zoomedAddress[0],
      this.zoomedAddress[1],
      this.zoomedAddress[2],
      zoomStep,
      this.getAdditionalCoordinates() || [],
    ];
    let isVoxelOutside = false;
    const adjustedVoxel: Vector3 = [voxel[0], voxel[1], voxel[2]];

    for (const dimensionIndex of [0, 1, 2]) {
      if (voxel[dimensionIndex] < 0 || voxel[dimensionIndex] >= Constants.BUCKET_WIDTH) {
        isVoxelOutside = true;
        const sign = Math.sign(voxel[dimensionIndex]);
        const offset = Math.ceil(Math.abs(voxel[dimensionIndex]) / Constants.BUCKET_WIDTH);
        // If the voxel coordinate is below 0, sign is negative and will lower the neighbor
        // bucket address
        (neighbourBucketAddress[dimensionIndex] as number) += sign * offset;
      }

      adjustedVoxel[dimensionIndex] = mod(adjustedVoxel[dimensionIndex], Constants.BUCKET_WIDTH);
    }

    return {
      isVoxelOutside,
      neighbourBucketAddress,
      adjustedVoxel,
    };
  };

  getCopyOfData(): BucketDataArray {
    const bucketData = this.getOrCreateData();
    return bucketData.slice();
  }

  _markAndAddBucketForUndo() {
    // This method adds a snapshot of the current bucket to the undo stack.
    // Note that the method may be called multiple times during a volume
    // transaction (e.g., when moving the brush over the same buckets for
    // multiple frames). Since a snapshot of the "old" data should be
    // saved to the undo stack, the snapshot only has to be created once
    // for each transaction.
    // This is ensured by checking bucketsAlreadyInUndoState.
    this.fullBucketSaveState.dirty = true;

    if (bucketsAlreadyInUndoState.has(this)) {
      return;
    }

    bucketsAlreadyInUndoState.add(this);

    Store.dispatch(addBucketToUndoAction(this.getSnapshotBeforeMutation()));
  }

  getSnapshotBeforeMutation(): BucketSnapshot {
    // This function is not async because we don't want to block the user during
    // annotating.
    return this.getSnapshot("MUTATION");
  }

  async getSnapshotBeforeRestore(): Promise<BucketSnapshot> {
    // Note that this function is async in contrast to getSnapshotBeforeMutation.
    // Blocking the user on undo/redo is an okay trade-off.
    if (this.data == null) {
      // Only await the data if no local copy exists.
      await this.ensureLoaded();
    }
    return this.getSnapshot("PREPARE_RESTORE_TO_SNAPSHOT");
  }

  private getSnapshot(purpose: "MUTATION" | "PREPARE_RESTORE_TO_SNAPSHOT"): BucketSnapshot {
    // getSnapshot is called in two use cases:
    // 1) The user mutates data.
    //    If this.data is null, it will be allocated. If the bucket isn't loaded yet, it
    //    is added to the pullQueue and temporalBucketManager (see
    //    startDataMutationForFullBucket).
    // 2) The user uses undo/redo which will restore the bucket to another snapshot.
    //    Before this restoration is done, the current version is snapshotted.
    //    In that case, this.data must not be null, because we assume either
    //      (a) a local copy of the data already exists (and the bucket is in the TemporalBucketManager).
    //      (b) the current back-end's version is used for the snapshot and that should have been
    //          awaited by getSnapshotBeforeRestore.

    if (purpose === "PREPARE_RESTORE_TO_SNAPSHOT" && this.data == null) {
      throw new Error("Unexpected getSnapshot call.");
    }

    const dataClone = this.getCopyOfData();

    const state = this.fullBucketSaveState;
    if (this.needsBackendData() && state.maybeUnmergedBucketLoadedPromise == null) {
      state.maybeUnmergedBucketLoadedPromise = new Promise((resolve, _reject) => {
        this.once("unmergedBucketDataLoaded", (data) => {
          // Once the bucket was loaded, maybeUnmergedBucketLoadedPromise can be null'ed
          state.maybeUnmergedBucketLoadedPromise = null;
          resolve(data);
        });
      });
    }

    return new BucketSnapshot(
      this.zoomedAddress,
      dataClone,
      state.maybeUnmergedBucketLoadedPromise,
      state.pendingOperations.slice(),
      this.getTracingId(),
      this.elementClass,
    );
  }

  async restoreToSnapshot(snapshot: BucketSnapshot): Promise<void> {
    // This function is async, but can still finish offline, because
    // getDataForRestore only needs to wait for decompression in the webworker.
    const { newData, newPendingOperations } = await snapshot.getDataForRestore();
    // Set the new bucket data. This will add the bucket directly to the pushqueue, too.
    this.setData(newData, newPendingOperations);

    // needsMergeWithBackendData should be irrelevant. if the snapshot is complete,
    // the bucket should also be loaded.
    // if it's not complete, the bucket should already be requested.
  }

  hasData(): boolean {
    return this.data != null;
  }

  getData(): BucketDataArray {
    const { data } = this;

    if (data == null) {
      throw new Error("Bucket.getData() called, but data does not exist (anymore).");
    }

    this.markAsNeeded();

    return data;
  }

  setData(newData: BucketDataArray, newPendingOperations: Array<PendingOperation>) {
    this.data = newData;
    this.invalidateValueSet();
    this.fullBucketSaveState.pendingOperations = newPendingOperations;
    this.fullBucketSaveState.dirty = true;
    this.endDataMutationForFullBucket();
    if (this.isNeeded()) this.cube.triggerNeededBucketDataChanged();
  }

  isNeeded(): boolean {
    return this.lastNeededTick === this.cube.currentBucketPickerTick;
  }

  markAsNeeded(): void {
    /*
     * Marks this bucket as important for the current tick. There are two reasons for a bucket
     * to be important: the bucket picker selected it for rendering or somebody accessed its
     * data (see getData). Both share the same state, since both mean that the bucket must not
     * be collected and that its content is currently in use.
     * Note that the mark is not cleared explicitly. Instead, it expires as soon as the cube
     * moves on to the next bucket-picker tick.
     */
    const { currentBucketPickerTick, previousBucketPickerTick } = this.cube;
    if (this.lastNeededTick === currentBucketPickerTick) {
      // Already marked during this tick.
      return;
    }
    const wasNeededInPreviousTick = this.lastNeededTick === previousBucketPickerTick;
    this.lastNeededTick = currentBucketPickerTick;
    this.cube.onBucketMarkedAsNeeded(wasNeededInPreviousTick);
  }

  getOrCreateData(): BucketDataArray {
    /*
     * Don't use this method to get the bucket's data, if you want to mutate it.
     * Instead, use
     *   1) the volume tool drivers (viewer/model/volumetracing/integration), which
     *      work for not (yet) loaded buckets
     *   2) or the async method getDataForMutation(), which ensures that the bucket is
     *      loaded before mutation (therefore, no async merge operations have to be
     *      defined). See DataCube.floodFill() for an example usage of this pattern.
     */
    if (this.data == null) {
      const [TypedArrayClass, channelCount] = getConstructorForElementClass(this.elementClass);
      this.data = new TypedArrayClass(channelCount * this.cube.getEffectiveBucketVoxelCount());
    }

    return this.getData();
  }

  async getDataForMutation(): Promise<BucketDataArray> {
    /*
     * You can use the returned data to inspect it. If you decide to mutate the data,
     * please call startDataMutationForFullBucket() before the mutation and endDataMutationForFullBucket() afterwards.
     * Example:
     *
     * const data = await bucket.getDataForMutation();
     * bucket.startDataMutationForFullBucket();
     * data[...] = ...;
     * bucket.endDataMutationForFullBucket();
     */
    await this.ensureLoaded();
    return this.getOrCreateData();
  }

  startDataMutationForFullBucket(): void {
    /*
     * See Bucket.getDataForMutation() for a safe way of using this method.
     */
    // Saving the bucket whole needs its backend data. The TemporalBucketManager requests
    // it and holds back saving until it is merged. A bucket edited in collaborative
    // volume annotation isn't added, as its partial updates are saved without its data.
    if (this.needsBackendData()) {
      this.temporalBucketManager.addBucket(this);
    }
    this._markAndAddBucketForUndo();
  }

  endDataMutationForFullBucket(): void {
    /*
     * See Bucket.getDataForMutation() for a safe way of using this method.
     */
    this.cube.pushQueue.insert(this);
    this.throttledTriggerLabeled();
    // Without backend data, the journal's log is still folded onto the fetched data, before the
    // whole-bucket changes are merged (see mergeWithFullBucket).
    if (this.hasBackendData()) this.dropJournalLog();
  }

  // Whole-bucket changes (outside of live collaboration) bypass the journal, so the bucket's log
  // (e.g., from live collaboration before) wouldn't reflect them. As the bucket's data reflects
  // the log by now, the log is dropped. If live collaboration starts again, the next change
  // starts a new log, with the data as its base.
  private dropJournalLog(): void {
    this.cube.getJournalIfExists()?.dropLog(this.zoomedAddress);
  }

  // Whether the data is the backend's (possibly with changes), rather than a placeholder that
  // shows local changes while the backend's data is loading. A missing bucket is empty on
  // the backend.
  hasBackendData(): boolean {
    return this.isLoaded() || this.isMissing();
  }

  // Starts the bucket's journal log before its data changes (see VolumeJournal.ensureLog).
  // Without backend data, the bucket's current data (e.g., its previous data during a refetch)
  // is shown until the backend's arrives.
  private ensureJournalLog(): void {
    const hasBackendData = this.hasBackendData();
    this.cube
      .getJournal()
      .ensureLog(
        this.zoomedAddress,
        hasBackendData ? (this.getOrCreateData() as SegmentBucketData) : null,
        Store.getState().annotation.version,
        hasBackendData ? null : (this.data as SegmentBucketData | null),
      );
  }

  /**
   * Applies a write of the user's volume edit in progress, in collaborative volume
   * annotation. `write` is cumulative: it contains the edit's earlier writes to this bucket,
   * too. The journal keeps it as the bucket's open write until the edit is committed (see
   * VolumeJournal.commitOpenWrites). A bucket that isn't loaded shows it on placeholder data.
   */
  applyOwnWrite(write: BucketWrite): void {
    this.ensureJournalLog();
    this.cube.getJournal().recordOpenWrite(this.zoomedAddress, write);
    applyBucketWriteToData(this.getOrCreateData() as SegmentBucketData, write);
    this.invalidateValueSet();
    this.throttledTriggerLabeled();
  }

  /**
   * Records another user's partial update of the given version, incorporated during
   * rebasing, in the journal. The data isn't changed: call refoldFromJournal once all
   * missing versions are incorporated, so that the user's unsaved changes stay on top.
   */
  incorporatePartialUpdate(version: number, runs: VoxelRun[]): void {
    this.ensureJournalLog();
    this.cube.getJournal().incorporate(this.zoomedAddress, version, runs);
  }

  /**
   * Replaces the data with its content according to the journal (see VolumeJournal.rebuild):
   * after others' partial updates were incorporated, or an edit was undone or redone. A bucket
   * that isn't loaded refolds its placeholder: its data from when the log started, or else empty
   * data. Returns whether the data could be refolded; a bucket without data has nothing to refold.
   */
  refoldFromJournal(): boolean {
    const journal = this.cube.getJournalIfExists();
    if (journal == null || this.data == null) return false;
    const emptyPlaceholder = this.hasBackendData()
      ? undefined
      : (new (getConstructorForElementClass(this.elementClass)[0])(
          this.data.length,
        ) as SegmentBucketData);
    const rebuilt = journal.rebuild(this.zoomedAddress, emptyPlaceholder);
    if (rebuilt == null) return false;
    (this.data as SegmentBucketData).set(rebuilt as any);
    this.invalidateValueSet();
    this.throttledTriggerLabeled();
    if (this.isNeeded()) this.cube.triggerNeededBucketDataChanged();
    return true;
  }

  // Folds the journal's entries onto fetched (or, if missing, empty) backend data, in place (see
  // VolumeJournal.foldOntoFetched), and fetches the bucket again where that can't make the data
  // agree with the local state.
  private foldJournalOnto(data: BucketDataArray, dataVersion: number): void {
    this.fetchedVersion = dataVersion;
    const journal = this.cube.getJournalIfExists();
    if (journal == null) return;
    let needsRefetch = journal.predatesSavedMarker(dataVersion);
    // Only buckets that changed locally (by the user or, incorporated, by others) have a log.
    if (journal.hasLog(this.zoomedAddress)) {
      const { mismatch, waitsForUnsavedMarker } = journal.foldOntoFetched(
        this.zoomedAddress,
        data as SegmentBucketData,
        dataVersion,
      );
      // Otherwise, the undo saga fetches it again once its marker is saved.
      needsRefetch ||= mismatch && !waitsForUnsavedMarker;
    }
    if (needsRefetch) this.cube.scheduleRefetch(this.zoomedAddress);
  }

  /**
   * Makes the bucket fetch its data from the backend again, because the backend's content
   * changed in a way that can't be applied locally: in collaborative volume annotation, an
   * earlier version's partial updates were undone or redone (see
   * invalidateUpdateActionsFromVersion), which the backend re-folds. Only for buckets
   * without whole-bucket changes, and the caller must abort requests in flight (see
   * PullQueue.abortRequests), so that their responses, which may predate the change, don't
   * land here.
   * The current data stays as preliminary data, so that it is shown until the backend's
   * arrives. The journal folds the changes the fetched data doesn't contain onto it.
   */
  discardDataForRefetch(): void {
    if (this.fullBucketSaveState.dirty || this.fullBucketSaveState.dirtyCount > 0) {
      throw new Error("Cannot refetch a bucket with unsaved whole-bucket changes.");
    }
    if (this.state === BucketStateEnum.UNREQUESTED && this.data == null) {
      return;
    }
    const wasRequested = this.isRequested();
    this.state = BucketStateEnum.UNREQUESTED;
    this.invalidateValueSet();
    // The pull queue ignores the aborted request's failure, as the bucket isn't requested
    // anymore. Without data, nothing requests the bucket again, so those awaiting it (see
    // ensureLoaded) are told to retry.
    if (wasRequested) this.trigger("bucketRequestFailed");
  }

  markAsRequested(): void {
    switch (this.state) {
      case BucketStateEnum.UNREQUESTED: {
        this.state = BucketStateEnum.REQUESTED;
        break;
      }

      default:
        this.unexpectedState();
    }
  }

  // The bucket is not present on the datastore. It transitions to MISSING and stays there.
  // `dataVersion` is the annotation version the request read.
  markAsMissing(dataVersion: number): void {
    // Without data on the backend, the journal's changes apply to empty data.
    const hasJournalChanges =
      this.isRequested() && (this.cube.getJournalIfExists()?.hasLog(this.zoomedAddress) ?? false);
    // A refetch keeps the bucket's previous data visible until the response arrives (see
    // discardDataForRefetch). If the backend has no data anymore, that data is stale and is
    // replaced with empty data.
    const hasStaleDataDueToRefetch =
      this.isRequested() && this.data != null && !this.fullBucketSaveState.dirty;
    const needsNewData = hasJournalChanges || hasStaleDataDueToRefetch;
    if (this.isRequested()) this.fetchedVersion = dataVersion;
    if (needsNewData) {
      const [TypedArrayClass, channelCount] = getConstructorForElementClass(this.elementClass);
      const emptyData = new TypedArrayClass(
        channelCount * this.cube.getEffectiveBucketVoxelCount(),
      );
      this.foldJournalOnto(emptyData, dataVersion);
      if (this.fullBucketSaveState.dirty && this.data != null) {
        // Like for fetched data, the changes made while the bucket was requested come last.
        this.mergeWithFullBucket(emptyData);
      } else {
        this.data = emptyData;
      }
      this.invalidateValueSet();
    } else if (
      this.isRequested() &&
      this.cube.getJournalIfExists()?.predatesSavedMarker(dataVersion)
    ) {
      // The bucket may not be missing anymore (see VolumeJournal.predatesSavedMarker).
      this.cube.scheduleRefetch(this.zoomedAddress);
    }
    this.markAsUnavailable(BucketStateEnum.MISSING, "bucketMissing");
    if (needsNewData) this.throttledTriggerLabeled();
  }

  // The bucket's request could not be read (e.g. transient error or a failure bucket). It
  // transitions back to UNREQUESTED so that it may be requested again later.
  markAsFailed(): void {
    this.markAsUnavailable(BucketStateEnum.UNREQUESTED, "bucketRequestFailed");
  }

  private markAsUnavailable(
    nextState: BucketStateEnum.MISSING | BucketStateEnum.UNREQUESTED,
    event: "bucketMissing" | "bucketRequestFailed",
  ): void {
    switch (this.state) {
      case BucketStateEnum.REQUESTED: {
        this.state = nextState;

        // Notify awaiters (see ensureLoaded). Emitting an event on both outcomes is
        // important because a failure bucket falls back to UNREQUESTED and is only
        // re-requested when it is dirty or still needed (see
        // PullQueue.markAsFailedAndRequeue). Without it, a caller awaiting any other failure
        // bucket (e.g. getDataForBoundingBox) would hang forever.
        this.trigger(event);

        break;
      }

      default:
        this.unexpectedState();
    }
  }

  receiveData(
    arrayBuffer: Uint8Array<ArrayBuffer> | null | undefined,
    // The annotation version the request read (see VolumeJournal.foldOntoFetched).
    dataVersion: number,
    computeValueSet: boolean = false,
    voxelOffsetInWireData: number = 0,
  ): void {
    if (!this.isRequested()) {
      this.unexpectedState();
    }

    // The backend always sends a full 32^3-voxel cube, which is validated below and then
    // sliced down to this layer's (possibly shrunk) bucket footprint. A batched request (see
    // PullQueue.pullBatch) covers several buckets, and voxelOffsetInWireData picks this one's
    // window out of it.
    const wireData = uint8ToTypedBuffer(arrayBuffer, this.elementClass);
    const [_TypedArrayClass, channelCount] = getConstructorForElementClass(this.elementClass);

    if (wireData.length !== channelCount * Constants.BUCKET_SIZE) {
      const debugInfo = // Disable this conditional if you need verbose output here.
        import.meta.env.MODE === "test"
          ? " (<omitted>)"
          : {
              arrayBuffer,
              actual: wireData.length,
              expected: channelCount * Constants.BUCKET_SIZE,
              channelCount,
            };
      console.warn(`bucket.data for ${this.zoomedAddress} has unexpected length`, debugInfo);
      const error = new Error(
        `bucket.data has unexpected length. Details: ${JSON.stringify(debugInfo)}`,
      );
      ErrorHandling.notify(error);
      throw error;
    }

    this.rawBucketData = wireData;

    const effectiveVoxelCount = this.cube.getEffectiveBucketVoxelCount();
    const data =
      effectiveVoxelCount === Constants.BUCKET_SIZE && voxelOffsetInWireData === 0
        ? wireData
        : // subarray creates a view on the data; no data is copied here.
          (wireData.subarray(
            channelCount * voxelOffsetInWireData,
            channelCount * (voxelOffsetInWireData + effectiveVoxelCount),
          ) as BucketDataArray);

    // Preliminary data may already have been uploaded to the GPU, which only listens to
    // bucketLoaded for buckets without data.
    const replacesPreliminaryData = this.data != null && !this.fullBucketSaveState.dirty;

    switch (this.state) {
      case BucketStateEnum.REQUESTED: {
        // The journal's changes are applied before the unmergedBucketDataLoaded event.
        // Swapping the order would work just as well, because the two cases (A) partial
        // changes and B) fullBucketSaveState.dirty) are mutually exclusive.
        this.foldJournalOnto(data, dataVersion);
        if (this.fullBucketSaveState.dirty) {
          // Clone the data for the unmergedBucketDataLoaded event,
          // as the following merge operation is done in-place.
          const dataClone = data.slice();
          this.trigger("unmergedBucketDataLoaded", dataClone);
          this.mergeWithFullBucket(data);
        } else {
          this.data = data;
        }
        this.invalidateValueSet();

        if (computeValueSet) {
          this.ensureValueSet();
        }

        this.state = BucketStateEnum.LOADED;
        this.trigger("bucketLoaded", data);
        if (replacesPreliminaryData) this.throttledTriggerLabeled();
        if (this.isNeeded()) this.cube.triggerNeededBucketDataChanged();
        break;
      }

      default:
        this.unexpectedState();
    }
  }

  private invalidateValueSet() {
    this.cachedValueSet = null;
  }

  private ensureValueSet(): asserts this is { cachedValueSet: Set<number> | Set<bigint> } {
    if (this.cachedValueSet == null) {
      // @ts-expect-error The Set constructor accepts null and BigUint64Arrays just fine.
      this.cachedValueSet = new Set<number | bigint>(this.data);
      if (this.cube.isSegmentation) {
        // We always remove segment 0 from the value set because it should be ignored for all known
        // use cases (e.g., when populating a mapping).
        // @ts-expect-error Removing 0 will always work (regardless of the actual type).
        this.cachedValueSet.delete(0);
        // @ts-expect-error Removing 0n will always work (regardless of the actual type).
        this.cachedValueSet.delete(0n);
      }
    }
  }

  containsValue(value: number | bigint): boolean {
    this.ensureValueSet();
    // @ts-expect-error The Set has function accepts number | bigint values just fine, regardless of what's in it.
    return this.cachedValueSet.has(value);
  }

  getValueSet(): Set<number> | Set<bigint> {
    this.ensureValueSet();
    return this.cachedValueSet;
  }

  markAsPushed(): void {
    switch (this.state) {
      case BucketStateEnum.LOADED:
      case BucketStateEnum.MISSING: {
        this.fullBucketSaveState.dirty = false;
        break;
      }

      default:
        this.unexpectedState();
    }
  }

  unexpectedState(): void {
    throw new Error(`Unexpected state: ${this.state}`);
  }

  getTracingId(): string {
    return this.cube.layerName;
  }

  mergeWithFullBucket(fetchedData: BucketDataArray): void {
    if (this.data == null) {
      throw new Error("Bucket.mergeWithFullBucket() called, but data does not exist.");
    }

    // The frontend just received the backend's data for this bucket.
    // We apply all pendingOperations on the backends data
    // and set it to this.data.
    // The old this.data is discarded/overwritten, since it was only
    // a preliminary version of the data.
    for (const op of this.fullBucketSaveState.pendingOperations) {
      op(fetchedData);
    }

    this.data = fetchedData;
    this.dropJournalLog();

    if (this.fullBucketSaveState.pendingOperations.length === 0) {
      // This can happen when mutating an unloaded bucket and then
      // undoing it. The bucket is still marked as dirty, even though
      // no pending operations are necessary (since the bucket was restored
      // to an untouched version).
      // See this refactoring issue: https://github.com/scalableminds/webknossos/issues/5973
      warnMergeWithoutPendingOperations();
    }

    this.fullBucketSaveState.pendingOperations = [];
  }

  // The following three methods can be used for debugging purposes.
  // The bucket will be rendered in the 3D scene as a wireframe geometry.
  visualize() {
    if (this.visualizedMesh != null) {
      return;
    }

    const colors = [
      new Color(0, 0, 0),
      new Color(1, 0, 0),
      new Color(0, 1, 0),
      new Color(0, 0, 1),
      new Color(1, 0, 1),
      new Color(1, 1, 0),
    ];

    const zoomStep = getActiveMagIndexForLayer(Store.getState(), this.cube.layerName);

    if (this.zoomedAddress[3] === zoomStep) {
      // @ts-expect-error
      this.visualizedMesh = window.addBucketMesh(
        bucketPositionToGlobalAddress(this.zoomedAddress, this.cube.magInfo),
        this.zoomedAddress[3],
        this.cube.magInfo.getMagByIndex(this.zoomedAddress[3]),
        colors[this.zoomedAddress[3]] || this.visualizationColor,
      );
    }
  }

  unvisualize() {
    if (this.visualizedMesh != null) {
      // @ts-expect-error
      window.removeBucketMesh(this.visualizedMesh);
      this.visualizedMesh = null;
    }
  }

  setVisualizationColor(colorDescriptor: string | number) {
    const color = new Color(colorDescriptor);
    this.visualizationColor = color;

    if (this.visualizedMesh != null) {
      this.visualizedMesh.material.color = color;
    }
  }

  // This is a debugging function to enable logging specific
  // to a certain bucket. When drilling down on a specific bucket
  // you can adapt the if-condition (e.g. for only printing logs
  // for a specific bucket address).
  //
  // Example usage:
  // bucket._logMaybe("Data of problematic bucket", bucket.data)
  _logMaybe = (...args: any[]) => {
    const addressStr = this.zoomedAddress.slice(0, 4).join(",");
    // console.log(addressStr, ...args);
    if (addressStr === [19, 30, 16, 0].join(",")) {
      console.log(addressStr, ...args);
    }
  };

  _debuggerMaybe = () => {
    const addressStr = this.zoomedAddress.slice(0, 4).join(",");
    if (addressStr === [19, 30, 16, 0].join(",")) {
      // biome-ignore lint/suspicious/noDebugger: meant for debugging
      debugger;
    }
  };

  async ensureLoaded(maxRetries: number = DEFAULT_ENSURE_LOADED_RETRY_COUNT): Promise<void> {
    const ensureLoadedInner = async (currentRetryCount: number) => {
      let needsToAwaitBucket = false;

      if (this.isRequested()) {
        needsToAwaitBucket = true;
      } else if (this.needsRequest()) {
        this.addToPullQueueWithHighestPriority();
        this.cube.pullQueue.pull();
        needsToAwaitBucket = true;
      } else if (this.isMissing()) {
        // Awaiting is not necessary.
      }

      if (needsToAwaitBucket) {
        const didRequestFail = await new Promise<boolean>((resolve) => {
          const unbindFunctions: (() => void)[] = [];
          const clearAndResolve = (success: boolean) => {
            unbindFunctions.forEach((fn) => {
              fn();
            });
            resolve(success);
          };
          unbindFunctions.push(this.once("bucketLoaded", () => clearAndResolve(false)));
          unbindFunctions.push(this.once("bucketMissing", () => clearAndResolve(false)));
          unbindFunctions.push(this.once("bucketRequestFailed", () => clearAndResolve(true)));
        });

        if (didRequestFail) {
          // The request failed. This covers a backend failure, a network error and a request
          // that was aborted (e.g. because a concurrent reload called pullQueue.abortRequests()).
          // Thus, we should retry now.
          if (currentRetryCount >= maxRetries) {
            throw new Error(
              `Bucket ${this.zoomedAddress.join(",")} could not be loaded after ${maxRetries} retries.`,
            );
          }
          const nextRetryCount = currentRetryCount + 1;
          // Exponential backoff before retry: 400ms -> 800ms -> 1600ms.
          await sleep(2 ** nextRetryCount * 200);
          await ensureLoadedInner(nextRetryCount);
          return;
        }
      }
    };
    await ensureLoadedInner(0);

    // Bucket has been loaded by now or was loaded already
    if (this.isMissing()) {
      // In the past, ensureLoaded() never returned if the bucket
      // was MISSING. This log might help to discover potential
      // bugs which could arise in combination with MISSING buckets.
      warnAwaitedMissingBucket();
    }
  }

  addToPullQueueWithHighestPriority() {
    this.cube.pullQueue.add({
      bucket: this.zoomedAddress,
      priority: PullQueueConstants.PRIORITY_HIGHEST,
    });
  }
}
