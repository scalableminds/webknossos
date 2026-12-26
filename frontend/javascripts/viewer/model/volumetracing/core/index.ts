/**
 * The volume-annotation core described in
 * `design/volume_annotation_architecture.md` (§12 for what is built so far).
 *
 * Framework-free by construction: no store, no sagas, no React, and only two
 * imports from `viewer/` (see volume_annotation_types.ts). Everything that bridges to the running
 * app lives in `../integration`. The in-memory stand-ins that exercise this code
 * without the viewer live in `test/model/volumetracing/core`.
 */

export {
  type AffineMap,
  applyAffineMap,
  buildAffineLinear,
  getLinearRow,
  invertAffineMap,
  isAffineMapInvertible,
} from "./affine_map";
export {
  applyRun,
  BUCKET_DIFF_FORMAT_VERSION,
  type BucketDiff,
  bucketDiffsOf,
  countDiffVoxels,
  decodeBucketDiff,
  encodeBucketDiff,
  runAxisForPlane,
  runAxisForPlaneNormal,
  type TransactionDiff,
  type TransactionId,
  toRuns,
  type VoxelRun,
} from "./bucket_diff";
export { BucketVoxelMask, type RunAxis } from "./bucket_voxel_mask";
export {
  type BucketWrite,
  type BucketWriteMap,
  BucketWriteMapBuilder,
  clipBucketWriteMap,
  countVoxels,
} from "./bucket_write_map";
export { resolve, resolveFloodFill } from "./flood_fill_resolver";
export { downsampleOneLevel, propagate, upsampleOneLevel } from "./mag_propagation";
export {
  type AdditionalCoordinate,
  type BoundingBox,
  BUCKET_VOXEL_COUNT,
  BUCKET_WIDTH,
  type BucketAddress,
  type BucketKey,
  bucketAddressOfVoxel,
  bucketKey,
  type EditContext,
  FINEST_MAG_INDEX,
  type Mag,
  type MagIndex,
  MagList,
  type OverwriteMode,
  originVoxelOf,
  type SegmentBucketData,
  type SegmentId,
  type StoredSegmentId,
  UNBOUNDED_BOUNDING_BOX,
  type Vector3,
  type VoxelIndex,
  voxelIndexOf,
  voxelOffsetInBucket,
  voxelOffsetOf,
} from "./volume_annotation_types";
export type {
  AnalyticShape,
  DataDependentShape,
  EditIntent,
  MaskShape,
  RasterizableShape,
} from "./volume_edit_intents";
export { type BucketWriter, VolumeTransaction } from "./volume_transaction";
export type {
  BackendLike,
  BucketState,
  LoadingVoxelCube,
  TransactionCube,
} from "./voxel_cube_interfaces";
export { rasterize } from "./voxel_rasterizer";
