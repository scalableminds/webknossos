/**
 * Where the brush lies when its shape space differs from the layer's voxels: for a
 * transformed layer, the rendered space. See the brush shape in core/volume_edit_intents.ts.
 */

import type { Vector3 } from "../core/volume_annotation_types";

// Shifts the brush plane off a voxel boundary, in units of the shape space. Must be larger
// than the tolerance of the rasterizer's plane test.
// Warning: the value is fixed and doesn't depend on the voxel size. If a layer voxel is
// thinner than about 2 * PLANE_NUDGE along the plane normal in the shape space (e.g., for a
// layer scaled down by a factor of 1000), the nudge moves the brush into the next voxel
// slice, so the brush paints a different slice than the one shown in the viewport.
const PLANE_NUDGE = 1e-3;

/**
 * The position of the brush plane along `planeAxis` of the shape space, moved slightly
 * towards the center of the layer voxel under the mouse.
 *
 * The viewport shows every layer voxel that its plane cuts through. The rasterizer paints
 * exactly these if the brush lies in that plane. Any offset along the plane axis leaves
 * holes when the plane is oblique to the layer. If the plane lies on a voxel boundary (e.g.,
 * for a rotation by 90°), it only touches the voxels on both sides of it with a face. The
 * viewport shows the voxel that contains the position. If the transform mirrors the plane
 * axis, that voxel lies below the plane in the shape space, not above it. So, the plane is
 * nudged towards the center of that voxel to paint it.
 */
export function getNudgedPlanePosition(
  planePosition: number,
  planeAxis: 0 | 1 | 2,
  positionInLayer: Vector3,
  labeledMag: Vector3,
  layerToShapeSpace: (position: Vector3) => Vector3,
): number {
  const hoveredVoxelCenter = positionInLayer.map(
    (value, axis) => (Math.floor(value / labeledMag[axis]) + 0.5) * labeledMag[axis],
  ) as Vector3;
  const hoveredVoxelOffset = layerToShapeSpace(hoveredVoxelCenter)[planeAxis] - planePosition;
  return planePosition + Math.sign(hoveredVoxelOffset) * PLANE_NUDGE;
}
