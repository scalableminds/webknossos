/**
 * An in-memory stand-in for the real `DataCube`, so the core can be exercised
 * without the viewer (see volume_test_harness.ts). Production goes through
 * `integration/wk_data_cube_adapter.ts` instead.
 */

import {
  applyBucketWriteToData,
  type BucketWrite,
} from "viewer/model/volumetracing/core/bucket_write_map";
import {
  type AdditionalCoordinate,
  type BoundingBox,
  BUCKET_VOXEL_COUNT,
  type BucketAddress,
  type BucketKey,
  bucketKey,
  type MagIndex,
  type SegmentBucketData,
  type SegmentId,
  type StoredSegmentId,
  UNBOUNDED_BOUNDING_BOX,
  type Vector3,
  voxelIndexOf,
  voxelOffsetInBucket,
} from "viewer/model/volumetracing/core/volume_annotation_types";
import type { VolumeJournal } from "viewer/model/volumetracing/core/volume_journal";
import type {
  BackendLike,
  BucketState,
  LoadingVoxelCube,
} from "viewer/model/volumetracing/core/voxel_cube_interfaces";

interface CubeEntry {
  address: BucketAddress;
  state: BucketState;
  /** Allocated as soon as the bucket becomes `pending`. */
  data: SegmentBucketData;
  /** The backend version the data was fetched at. Null while `pending`. */
  version: number | null;
  fetch: Promise<void> | null;
}

/**
 * The in-memory, renderable representation. One 32³ array per materialized
 * bucket, lazily fetched, feeding the GPU.
 *
 * Two rules the architecture adds:
 *   - Materialization is a *rendering* decision, never a writing one. Writes are
 *     recorded against bucket addresses whether or not the bucket is in memory.
 *   - On load, the journal folds local entries over the fetched data. The cube
 *     does not merge anything itself.
 */
export class WorkingDataCube implements LoadingVoxelCube {
  private readonly buckets = new Map<BucketKey, CubeEntry>();
  /** Buckets whose texture would need re-uploading. Tests assert on this. */
  readonly gpuDirty = new Set<BucketKey>();
  fetchCount = 0;

  constructor(
    private readonly backend: BackendLike,
    private readonly journal: VolumeJournal,
  ) {}

  state(address: BucketAddress): BucketState {
    return this.buckets.get(bucketKey(address))?.state ?? "absent";
  }

  /**
   * Dense content of a *loaded* bucket. Returns undefined for `absent` and
   * for `pending` buckets alike: a zero-filled placeholder must never be
   * mistaken for "all background". Never triggers a fetch.
   */
  getLoadedDataOrUndefined(address: BucketAddress): SegmentBucketData | undefined {
    const entry = this.buckets.get(bucketKey(address));
    return entry?.state === "loaded" ? entry.data : undefined;
  }

  /**
   * The array to write through to for live feedback, if one exists. Unlike
   * getLoadedDataOrUndefined this also returns `pending` buckets, because
   * writing into a placeholder is fine — the fold on arrival replays those
   * writes.
   */
  private materializedData(address: BucketAddress): SegmentBucketData | undefined {
    return this.buckets.get(bucketKey(address))?.data;
  }

  /** absent → pending, and start the fetch. Idempotent. */
  materialize(address: BucketAddress): Promise<void> {
    const key = bucketKey(address);
    let entry = this.buckets.get(key);
    if (entry == null) {
      entry = {
        address,
        state: "pending",
        data: new BigUint64Array(BUCKET_VOXEL_COUNT),
        version: null,
        fetch: null,
      };
      this.buckets.set(key, entry);
    }
    if (entry.state === "loaded") return Promise.resolve();
    if (entry.fetch != null) return entry.fetch;

    this.fetchCount++;
    const currentEntry = entry;
    entry.fetch = this.backend
      .fetchBucket(address)
      .then(({ data, version }) => {
        this.receiveData(address, data, version);
      })
      .finally(() => {
        // Cleared on failure too, not just on success: a cached rejected
        // promise would turn a transient backend failure into a permanent one,
        // because every later materialize() would hand back that same
        // rejection instead of retrying. The entry stays `pending` so its
        // placeholder — and anything already written into it — survives.
        currentEntry.fetch = null;
      });
    return entry.fetch;
  }

  /**
   * Install fetched backend data. The journal performs the fold; the cube only
   * installs the result. The zero-filled placeholder a pending bucket was
   * carrying is replaced outright rather than merged — re-folding from a known
   * base is both simpler and correct.
   */
  receiveData(address: BucketAddress, backendData: SegmentBucketData, version: number): void {
    const key = bucketKey(address);
    const entry = this.buckets.get(key);
    // Folds in place. Without saves, the fetched data can't disagree with the local state.
    this.journal.foldOntoFetched(address, backendData, version);
    if (entry == null) {
      this.buckets.set(key, { address, state: "loaded", data: backendData, version, fetch: null });
    } else {
      entry.data = backendData;
      entry.version = version;
      entry.state = "loaded";
    }
    this.gpuDirty.add(key);
  }

  /** Load a bucket and return its content. The resolver's blocking read. */
  async ensureLoaded(address: BucketAddress): Promise<SegmentBucketData> {
    if (this.state(address) !== "loaded") await this.materialize(address);
    const data = this.getLoadedDataOrUndefined(address);
    if (data == null) throw new Error(`Bucket ${bucketKey(address)} did not become loaded`);
    return data;
  }

  /**
   * Apply a bucket's writes at once, walking the mask's runs. `write` is the
   * transaction's cumulative write to the bucket so far. It is recorded in the
   * journal as the open write, also when the bucket is not materialized: the
   * journal folds it in whenever the bucket is eventually loaded.
   */
  applyWrites(address: BucketAddress, write: BucketWrite): void {
    const entry = this.buckets.get(bucketKey(address));
    // Like DataBucket.ensureJournalLog: the log's base is the backend's data, if it is loaded.
    this.journal.ensureLog(
      address,
      entry?.state === "loaded" ? entry.data : null,
      entry?.version ?? this.backendVersion(),
    );
    this.journal.recordOpenWrite(address, write);
    const data = this.materializedData(address);
    if (data == null) return;
    applyBucketWriteToData(data, write);
    this.gpuDirty.add(bucketKey(address));
  }

  getIsOverwritableFunction(
    address: BucketAddress,
    overwritableValue: SegmentId,
  ): ((index: number) => boolean) | null {
    const data = this.getLoadedDataOrUndefined(address);
    if (data == null) return null;
    return (index: number) => data[index] === overwritableValue;
  }

  /** Unrestricted. Tests that need a restriction override this. */
  getEditableBoundingBox(_magIndex: MagIndex): BoundingBox {
    return UNBOUNDED_BOUNDING_BOX;
  }

  /**
   * Replace a bucket's content with its content according to the journal (undo
   * rebuild). A `pending` bucket refolds its placeholder from scratch.
   */
  refoldFromJournal(address: BucketAddress): void {
    const key = bucketKey(address);
    const entry = this.buckets.get(key);
    if (entry == null) return; // not materialized: nothing on screen to update
    const placeholder =
      entry.state === "loaded" ? undefined : new BigUint64Array(BUCKET_VOXEL_COUNT);
    const rebuilt = this.journal.rebuild(address, placeholder);
    if (rebuilt == null) return;
    entry.data = rebuilt;
    this.gpuDirty.add(key);
  }

  // The version of a bucket without backend data doesn't matter (see VolumeJournal.ensureLog).
  private backendVersion(): number {
    return 0;
  }

  /** Read one voxel of a loaded bucket. Test helper, not a hot path. */
  peek(
    voxel: Vector3,
    magIndex: number,
    additionalCoordinates: AdditionalCoordinate[] | null = null,
  ): StoredSegmentId | undefined {
    const address: BucketAddress = [
      Math.floor(voxel[0] / 32),
      Math.floor(voxel[1] / 32),
      Math.floor(voxel[2] / 32),
      magIndex,
      additionalCoordinates,
    ];
    const data = this.getLoadedDataOrUndefined(address);
    if (data == null) return undefined;
    const [x, y, z] = voxelOffsetInBucket(voxel);
    return data[voxelIndexOf(x, y, z)];
  }
}
