/**
 * The cube contract: what the transaction, the resolver and the rasterizer
 * are allowed to assume about whatever holds bucket data. The production
 * implementation is `integration/wk_data_cube_adapter.ts`, over the real DataCube;
 * `test/model/volumetracing/core/working_data_cube.ts` is the in-memory stand-in used by tests.
 */

import type { BucketWrite } from "./bucket_write_map";
import type {
  BoundingBox,
  BucketAddress,
  MagIndex,
  SegmentBucketData,
  SegmentId,
} from "./volume_annotation_types";

/**
 * What can be done with a bucket right now. Two of the three states have no
 * counterpart in `BucketStateEnum` (bucket.ts), which tracks how far along the
 * *fetch* is rather than what the array is good for:
 *   - `absent`  — nothing allocated, and writes against the address are still
 *     fine (they live in the write set / journal). The real DataCube cannot do
 *     this: `WkDataCubeAdapter.applyWrites` calls `getOrCreateData()` first
 *     thing, so writing always materializes.
 *   - `pending` — an array exists but does not hold backend content yet. Covers
 *     `REQUESTED`, and `UNREQUESTED` after a failed request (which leaves
 *     pendingOperations queued).
 *   - `loaded`  — exactly `BucketStateEnum.LOADED`: the array holds the
 *     backend's content with all known local diffs folded in. Orthogonal to
 *     dirty, in both models.
 */
export type BucketState = "absent" | "pending" | "loaded";

/**
 * The narrow surface a VolumeTransaction needs. Kept separate from
 * WorkingDataCube so a real backing store can be substituted — see
 * `integration/wk_data_cube_adapter.ts`.
 */
export interface TransactionCube {
  applyWrites(address: BucketAddress, write: BucketWrite): void;
  /**
   * A predicate telling whether a voxel of this bucket currently holds
   * `overwritableValue`, for the overwrite-empty-only filter. Null when the
   * bucket has no authoritative content to test against.
   */
  getIsOverwritableFunction(
    address: BucketAddress,
    overwritableValue: SegmentId,
  ): ((index: number) => boolean) | null;
  /**
   * The region of a mag that may be written to (e.g., a task bounding box), in
   * that mag's voxels. The rasterizer and the flood fill traversal stay within
   * it at the source mag, and the transaction clips every mag's writes to it.
   */
  getEditableBoundingBox(magIndex: MagIndex): BoundingBox;
}

/**
 * The narrow surface the resolver needs to load data during a traversal (e.g.
 * flood fill, §5.1: "the only component permitted to await a bucket load").
 * Kept separate from WorkingDataCube for the same reason as TransactionCube —
 * see `integration/wk_data_cube_adapter.ts`.
 */
export interface LoadingVoxelCube extends TransactionCube {
  /**
   * Load a bucket and return its content. The resolver's only await.
   * Null means there is no bucket at this address (outside the dataset).
   */
  ensureLoaded(address: BucketAddress): Promise<SegmentBucketData | null>;
}

/** What the cube fetches from. Tests supply an in-memory implementation. */
export interface BackendLike {
  fetchBucket(address: BucketAddress): Promise<{ data: SegmentBucketData; version: number }>;
}
