/**
 * Contains helpers that place the brush when its shape space differs from the layer's
 * voxels. This is the case for a transformed layer, where the shape space is the rendered
 * space, and for a rotated viewport, where it is the viewport space (see
 * voxelToViewportSpaceMap). See the brush shape in core/volume_edit_intents.ts.
 */

import { map3 } from "libs/utils";
import { Euler, Matrix4 } from "three";
import { roundIfAlmostInteger, type Transform } from "viewer/model/helpers/transformation_helpers";
import { type AffineMap, applyAffineMap, buildAffineLinear } from "../core/affine_map";
import type { Vector3 } from "../core/volume_annotation_types";

/**
 * Is the distance by which getNudgedPlanePosition shifts the brush plane off a voxel
 * boundary, in units of the shape space. It must be larger than the tolerance of the
 * rasterizer's plane test.
 *
 * Warning: the value is fixed and doesn't depend on the voxel size. If a layer voxel is
 * thinner than about 2 * PLANE_NUDGE along the plane normal in the shape space (e.g., for a
 * layer scaled down by a factor of 1000), the nudge moves the brush into the next voxel
 * slice, so the brush paints a different slice than the one shown in the viewport.
 */
const PLANE_NUDGE = 1e-3;

/**
 * Rounds the coordinates of a floating mag-1 position of the layer that are almost
 * integers. With a transformed layer, the position was mapped from the rendered space to
 * the layer before, which can turn 192 into 191.99999999 and select the wrong voxel.
 */
export function roundAlmostIntegerPosition(position: Vector3): Vector3 {
  return map3(roundIfAlmostInteger, position);
}

/**
 * Returns the position of the brush plane along `planeAxis` of the shape space, moved
 * slightly towards the center of the layer voxel under the mouse.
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
  const hoveredVoxelCenter = map3(
    (value, axis) => (Math.floor(value / labeledMag[axis]) + 0.5) * labeledMag[axis],
    positionInLayer,
  );
  const hoveredVoxelOffset = layerToShapeSpace(hoveredVoxelCenter)[planeAxis] - planePosition;
  return planePosition + Math.sign(hoveredVoxelOffset) * PLANE_NUDGE;
}

/**
 * Maps voxels of `mag` of a layer to mag-1 voxels of the rendered space, for a
 * layer that is rendered with the given affine transform.
 */
export function voxelToRenderedSpaceMap(transform: Transform, mag: Vector3): AffineMap {
  if (transform.type !== "affine") {
    throw new Error("The brush only supports affine transforms.");
  }
  // The matrix is row-major and maps mag-1 voxels of the layer to the rendered space.
  const matrix = transform.affineMatrix;
  const linear = buildAffineLinear((row, column) =>
    roundIfAlmostInteger(matrix[row * 4 + column] * mag[column]),
  );
  const offset = [0, 1, 2].map((row) => roundIfAlmostInteger(matrix[row * 4 + 3])) as Vector3;
  return { linear, offset };
}

/**
 * Maps voxels of `mag` of a layer into the viewport space of a rotated camera, measured in
 * the unit of the voxel size (e.g., nm): first into the rendered space (see
 * voxelToRenderedSpaceMap), then scaled by the voxel size and rotated by the inverse of the
 * camera rotation. The camera rotates in physical space (see calculateGlobalPos). So, the
 * viewport plane is perpendicular to the viewport's third axis in this space, and a round
 * brush is a round disk in it.
 */
export function voxelToViewportSpaceMap(
  transform: Transform,
  mag: Vector3,
  voxelSize: Vector3,
  rotationInRadian: Vector3,
): AffineMap {
  // Builds the rotation as calculateGlobalPos does.
  const rotation = new Matrix4().makeRotationFromEuler(new Euler(...rotationInRadian, "ZYX"));
  // The elements are column-major, so row r of the inverse rotation is elements[4r..4r+2].
  const elements = rotation.elements;
  const renderedToViewport = (row: number, column: number) =>
    elements[row * 4 + column] * voxelSize[column];

  const { linear, offset } = voxelToRenderedSpaceMap(transform, mag);
  const composedLinear = buildAffineLinear((row, column) =>
    // Without rounding, a rotation by 90° would leave entries like 1e-15 instead of 0.
    roundIfAlmostInteger(
      [0, 1, 2].reduce((sum, k) => sum + renderedToViewport(row, k) * linear[k * 3 + column], 0),
    ),
  );
  const composedOffset = [0, 1, 2].map((row) =>
    [0, 1, 2].reduce((sum, k) => sum + renderedToViewport(row, k) * offset[k], 0),
  ) as Vector3;
  return { linear: composedLinear, offset: composedOffset };
}

/**
 * Maps a floating mag-1 position of the layer to the brush center in the viewport space of
 * a rotated camera (see voxelToViewportSpaceMap). Unlike in an unrotated viewport, the
 * center doesn't snap to a voxel grid: the layer's grid is oblique to the viewport.
 */
export function createViewportBrushCenterFn(
  layerToViewportSpace: AffineMap,
  planeAxis: 0 | 1 | 2,
  labeledMag: Vector3,
): (position: Vector3) => Vector3 {
  const toViewportSpace = (position: Vector3) => applyAffineMap(layerToViewportSpace, position);
  return (position) => {
    const positionInLayer = roundAlmostIntegerPosition(position);
    const center = toViewportSpace(positionInLayer);
    center[planeAxis] = getNudgedPlanePosition(
      center[planeAxis],
      planeAxis,
      positionInLayer,
      labeledMag,
      toViewportSpace,
    );
    return center;
  };
}
