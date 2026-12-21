import type { BoundingBox, Vector3 } from "./volume_annotation_types";

/**
 * Two families, split by *how the intent becomes voxels* — synchronously from a
 * region we already know, or asynchronously by reading data to discover one.
 */
export type EditIntent = RasterizableShape | DataDependentShape;

/** Region already known; the Rasterizer converts it synchronously. */
export type RasterizableShape = AnalyticShape | MaskShape;

/** Fully determined by geometry — no voxel reads needed to know the region. */
export type AnalyticShape =
  | {
      kind: "brush";
      /** Pointer path in source-mag voxel coordinates (floats). */
      path: Vector3[];
      /**
       * Per-axis radius in source-mag voxels, constant for the whole stroke.
       *
       * Per-axis rather than scalar because the brush is a sphere in *physical*
       * space, and a voxel is generally not a cube. With a voxel size of
       * 11×11×28 nm, a 100 nm radius is ~9 voxels in x and y but only ~3.5 in
       * z, so a scalar radius would paint an ellipse in every viewport except
       * the one whose two in-plane axes happen to be equally scaled.
       *
       * The mag factor is folded in here too, so the rasterizer needs no
       * knowledge of either voxel size or mag.
       */
      radius: Vector3;
      /** null => 3D sphere brush; otherwise paint one slice along this axis. */
      planeAxis: 0 | 1 | 2 | null;
      /**
       * Maps source-mag voxel coordinates into the space in which `path`,
       * `radius` and `planeAxis` are given. Is omitted when the two coincide.
       *
       * Is used when the layer is rendered with a transform or the viewport is
       * rotated: the brush is a shape in the rendered space or in the viewport
       * space, while the voxels belong to the layer. A voxel is painted if its
       * center lies within the shape and the voxel intersects the painted slice
       * (see rasterizeTransformedCapsule).
       */
      voxelToShapeSpace?: AffineMap;
    }
  | { kind: "box"; min: Vector3; max: Vector3 };

/**
 * Describes the affine map `point ↦ linear · point + offset`, with `linear` as a row-major
 * 3×3 matrix.
 */
export type AffineMap = {
  linear: readonly [number, number, number, number, number, number, number, number, number];
  offset: Vector3;
};

/** Builds the `linear` part of an AffineMap from a function that returns the entry at (row, column). */
export function buildAffineLinear(
  entryAt: (row: number, column: number) => number,
): AffineMap["linear"] {
  return [
    entryAt(0, 0),
    entryAt(0, 1),
    entryAt(0, 2),
    entryAt(1, 0),
    entryAt(1, 1),
    entryAt(1, 2),
    entryAt(2, 0),
    entryAt(2, 1),
    entryAt(2, 2),
  ];
}

/**
 * An explicit dense region over an axis-aligned box, in source-mag voxel space.
 * Emitted directly by ML and quick-select tools, whose models naturally produce
 * a small dense patch and which should not have to know about buckets.
 *
 * `selected` holds one byte per voxel (0 = outside, non-zero = inside), indexed
 * `x + y * size[0] + z * size[0] * size[1]`, x fastest. One byte rather than one
 * bit because this is an interchange format: byte arrays impose no alignment
 * constraint on the producer and have unambiguous byte order across worker and
 * WASM boundaries. If this ever becomes a performance bottleneck, switching
 * to a packed bit representation is a possible future optimization.
 */
export interface MaskShape {
  kind: "mask";
  origin: Vector3;
  size: Vector3;
  selected: Uint8Array;
}

/**
 * Region discovered by reading the data, across buckets that may not be loaded.
 * Handled by the ShapeResolver, not the Rasterizer.
 */
export type DataDependentShape = {
  kind: "floodFill";
  /**
   * An integer voxel coordinate in source-mag space. Unlike AnalyticShape
   * coordinates (which are continuous, for geometric precision), this is used
   * for direct array indexing, so a caller converting from a coarser mag must
   * floor the result rather than pass it through unrounded — a mag1 position
   * only divides evenly by the mag factor when it happens to be mag-aligned.
   */
  seed: Vector3;
  is3D: boolean;
  bounds: BoundingBox | null;
  /**
   * Optional per-edge traversal gate, checked once for each candidate voxel
   * transition (both `from` and `to` in source-mag voxel space), independent
   * of whether the two voxels share a bucket. Returning true prevents the
   * traversal from ever crossing that specific edge, though `to` may still be
   * reached via a different, unblocked edge from another voxel.
   *
   * Exists for the "Split Segments" toolkit, whose caller builds this from a
   * boundary mesh (a 3D raycast against user-drawn geometry) — a concern this
   * module has no reason to know about, so it is injected rather than
   * modelled here.
   */
  isBlocked?: (from: Vector3, to: Vector3) => boolean;
};

export function isDataDependent(intent: EditIntent): intent is DataDependentShape {
  return intent.kind === "floodFill";
}
