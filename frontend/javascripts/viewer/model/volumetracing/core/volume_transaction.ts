import { bucketDiffsOf, type TransactionDiff, type TransactionId } from "./bucket_diff";
import { BucketVoxelMask } from "./bucket_voxel_mask";
import {
  type BucketWriteMap,
  type BucketWriteMapEntry,
  clipBucketWriteMap,
} from "./bucket_write_map";
import { propagate } from "./mag_propagation";
import {
  type BoundingBox,
  type BucketAddress,
  bucketKey,
  type EditContext,
  type MagIndex,
  type MagList,
  type SegmentId,
  type VoxelIndex,
} from "./volume_annotation_types";
import type { TransactionCube } from "./voxel_cube_interfaces";

/**
 * Bucket-scoped write cursor. Obtained once per bucket, then written to in a
 * tight loop — nothing in here computes a bucket address or a BucketKey.
 */
export interface BucketWriter {
  mark(index: VoxelIndex): void;
  markRun(start: VoxelIndex, length: number): void;
  /**
   * Whether a voxel currently holds `ctx.overwritableValue`, resolved once per
   * bucket. Null when the bucket has no authoritative content to test against
   * — absent and pending buckets alike — in which case the overwrite filter is
   * skipped.
   */
  readonly isOverwritable: ((index: VoxelIndex) => boolean) | null;
}

/**
 * One transaction per user interaction. A write recorder, not a snapshot
 * differ: it accumulates a per-bucket mask plus the single value being written,
 * which coalesces repeated writes for free and works for buckets that are not
 * in memory.
 *
 * A transaction never spans an `await`. Data-dependent tools resolve first and
 * hand the finished write set to `recordAll`.
 */
export class VolumeTransaction {
  private readonly bucketWrites: BucketWriteMap = new Map();
  private committed = false;

  constructor(
    readonly id: TransactionId,
    readonly ctx: EditContext,
    private readonly cube: TransactionCube,
    private readonly mags: MagList,
  ) {}

  private entryFor(address: BucketAddress, value: SegmentId): BucketWriteMapEntry {
    const key = bucketKey(address);
    let entry = this.bucketWrites.get(key);
    if (entry == null) {
      entry = { address, write: { mask: new BucketVoxelMask(), value } };
      this.bucketWrites.set(key, entry);
    }
    return entry;
  }

  /**
   * Opens a write cursor for one bucket. Does not require the bucket to be
   * loaded. The bucket joins the write set with its first write, so a cursor
   * that writes nothing leaves no trace. Otherwise, flushToCube and commit would
   * apply an empty write, which journals the unchanged bucket or saves it whole.
   */
  writerFor(address: BucketAddress, value: SegmentId): BucketWriter {
    let entry: BucketWriteMapEntry | null = null;
    const getEntry = () => (entry ??= this.entryFor(address, value));
    const isOverwritable = this.cube.getIsOverwritableFunction(address, this.ctx.overwritableValue);

    return {
      isOverwritable,
      mark(index: VoxelIndex) {
        getEntry().write.mask.mark(index);
      },
      markRun(start: VoxelIndex, length: number) {
        getEntry().write.mask.markRun(start, length);
      },
    };
  }

  /**
   * Merge a whole write set (from the resolver, or a remote peer).
   */
  recordAll(bucketWriteMap: BucketWriteMap): void {
    if (this.bucketWrites.size === 0) {
      // For an empty transaction, we can simply adopt the incoming entries.
      for (const [key, entry] of bucketWriteMap) {
        this.bucketWrites.set(key, entry);
      }
      return;
    }

    for (const incoming of bucketWriteMap.values()) {
      // entryFor rather than writerFor: unlike a rasterizer write cursor,
      // recordAll never reads isOverwritable, so there is no reason to pay for
      // a getIsOverwritableFunction call per bucket here.
      const entry = this.entryFor(incoming.address, incoming.write.value);
      for (const { start, length } of incoming.write.mask.runs()) {
        entry.write.mask.markRun(start, length);
      }
    }
  }

  /** See TransactionCube.getEditableBoundingBox. */
  getEditableBoundingBox(magIndex: MagIndex): BoundingBox {
    return this.cube.getEditableBoundingBox(magIndex);
  }

  /**
   * The writes of one mag that lie within the cube's editable region. The
   * rasterizer and the flood fill traversal stay within it at the source mag,
   * but propagated mags don't: upsampling a source voxel that straddles the
   * region's border writes finer voxels beyond it.
   */
  private clipToEditableRegion(magIndex: MagIndex, writes: BucketWriteMap): BucketWriteMap {
    return clipBucketWriteMap(writes, this.getEditableBoundingBox(magIndex));
  }

  /** Push accumulated source-mag writes into the cube for live feedback. */
  flushToCube(): void {
    const writes = this.clipToEditableRegion(this.ctx.sourceMagIndex, this.bucketWrites);
    for (const entry of writes.values()) {
      this.cube.applyWrites(entry.address, entry.write);
    }
  }

  get sourceWrites(): BucketWriteMap {
    return this.bucketWrites;
  }

  /**
   * Finalize: run mag propagation over the coalesced write set, apply the
   * derived mags to the cube, and build the diff.
   */
  commit(sequence: number, toolName: string): TransactionDiff {
    if (this.committed) throw new Error("Transaction already committed");
    this.committed = true;

    const perMag = propagate(this.bucketWrites, this.ctx, this.mags);
    for (const [magIndex, writes] of perMag) {
      perMag.set(magIndex, this.clipToEditableRegion(magIndex, writes));
    }

    // Every mag, source included. The source mag was already written through
    // during the interaction, but re-applying is idempotent (runs are absolute
    // writes) and covers the case where a fetch landed mid-stroke and replaced
    // the array before these writes were in the journal.
    for (const bucketWriteMap of perMag.values()) {
      for (const entry of bucketWriteMap.values()) {
        this.cube.applyWrites(entry.address, entry.write);
      }
    }

    return {
      id: this.id,
      sequence,
      sourceMagIndex: this.ctx.sourceMagIndex,
      toolName,
      bucketDiffs: bucketDiffsOf(perMag.values()),
    };
  }

  /** Which mags a commit would touch. Exposed for tests. */
  previewMagIndices(): MagIndex[] {
    return [...propagate(this.bucketWrites, this.ctx, this.mags).keys()].sort((a, b) => a - b);
  }
}
