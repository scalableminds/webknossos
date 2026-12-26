/**
 * Accessors for the brush and the erase brush: their diameter, their center, and the voxel
 * grid of the active volume layer in the rendered space, to which both snap.
 */

import { V3 } from "libs/mjs";
import { mod } from "libs/utils";
import { ContourModeEnum, IdentityTransform, type Vector3 } from "viewer/constants";
import { reuseInstanceOnEquality } from "viewer/model/accessors/accessor_helpers";
import { getGlobalVoxelSizeFromState } from "viewer/model/accessors/dataset_layer_transformation_accessor";
import { isRotated } from "viewer/model/accessors/flycam_accessor";
import { AnnotationTool } from "viewer/model/accessors/tool_accessor";
import { getGlobalMousePositionFloating } from "viewer/model/accessors/view_mode_accessor";
import {
  getActiveSegmentationTracing,
  getMaximumBrushSize,
  getRenderableMagForSegmentationTracing,
  getTransformForSegmentationTracing,
} from "viewer/model/accessors/volumetracing_accessor";
import Dimensions from "viewer/model/dimensions";
import { roundIfAlmostInteger, type Transform } from "viewer/model/helpers/transformation_helpers";
import { getVoxelPerPixel } from "viewer/model/scaleinfo";
import type { WebknossosState } from "viewer/store";

// Erasing a stroke with a brush of exactly the same size is finicky, since the
// eraser has to retrace the original stroke precisely to remove all voxels.
// Therefore, the eraser is roughly 5% larger than the draw brush.
const ERASE_BRUSH_SIZE_INCREASE = 0.05;

/**
 * Per-axis diameter (in voxels of the labeled mag) of the eraser, given the diameter of
 * the draw brush in that mag (see getBrushDiameterInMag). The increase is applied per
 * axis in voxels of the labeled mag and rounded to an even number of voxels, so that the
 * rounded diameter keeps its parity. Thus, the eraser is centered exactly like the draw
 * brush (see getBrushCenterInMag) and grows evenly on all sides, regardless of the mag
 * and the voxel size. Consequently, brushes which are smaller than ~20 voxels of the
 * labeled mag are not enlarged. The increase is capped so that the eraser does not
 * exceed maximumDiameterInMag (the diameter of the maximum brush size, see
 * getMaximumBrushSize).
 */
export function getEraseBrushDiameterInMag(
  diameterInMag: Vector3,
  maximumDiameterInMag: Vector3,
): Vector3 {
  return [0, 1, 2].map((axis) => {
    const diameter = diameterInMag[axis];
    const increase = 2 * Math.round((diameter * ERASE_BRUSH_SIZE_INCREASE) / 2);
    const maximumIncrease = 2 * Math.floor(Math.max(0, maximumDiameterInMag[axis] - diameter) / 2);
    return diameter + Math.min(increase, maximumIncrease);
  }) as Vector3;
}

/**
 * Whether the brush preview / stroke uses the eraser size. isEraseShortcutPressed
 * signals that the user holds the modifiers which turn the brush tool into the eraser
 * (see adaptActiveToolToShortcuts), so that the preview already shows the eraser size
 * before the stroke starts.
 */
function isErasingWithBrush(state: WebknossosState, isEraseShortcutPressed: boolean): boolean {
  const { activeTool } = state.uiInformation;
  if (activeTool === AnnotationTool.ERASE_BRUSH) {
    return true;
  }
  if (activeTool !== AnnotationTool.BRUSH) {
    return false;
  }
  if (isEraseShortcutPressed) {
    return true;
  }
  // The brush tool also erases while dragging with a modifier (or with the right mouse
  // button when using legacy bindings). The contour tracing mode keeps its value after
  // the stroke ended, so only consider it during an ongoing stroke.
  const volumeTracing = getActiveSegmentationTracing(state);
  if (volumeTracing == null) {
    return false;
  }
  const localState = state.localSegmentationStateByLayer[volumeTracing.tracingId];
  return (
    localState?.contourTracingMode === ContourModeEnum.DELETE && localState.contourList.length > 0
  );
}

/**
 * Returns the size of one voxel of `mag` in the rendered space, per axis, in mag-1 voxels
 * of that space. Without a transform, this is the mag itself. A rotation by 90° swaps two
 * axes, so it also swaps two entries of the mag, e.g., [2, 2, 1] becomes [2, 1, 2] for a
 * rotation around x. For other rotations, the voxel is a tilted box in the rendered space,
 * and this is the size of the axis-aligned box around it.
 */
export function getMagInRenderedSpace(mag: Vector3, transform: Transform): Vector3 {
  if (transform === IdentityTransform) {
    return mag;
  }
  const matrix = transform.affineMatrix;
  return [0, 1, 2].map(
    (row) =>
      Math.abs(matrix[row * 4]) * mag[0] +
      Math.abs(matrix[row * 4 + 1]) * mag[1] +
      Math.abs(matrix[row * 4 + 2]) * mag[2],
  ) as Vector3;
}

/**
 * Returns the origin of the voxel grid (see VoxelGrid) of a transformed layer. It is the
 * transform's translation, which is where the layer's position 0 (a voxel corner) ends up,
 * modulo `magInRenderedSpace`. The modulo is allowed because each voxel boundary describes
 * the same grid. The grid matches the voxels exactly only if the transform keeps them
 * axis-aligned, i.e., rotates only by multiples of 90°. The origin may not be an integer:
 * e.g., a rotation around the center of a dataset with an odd extent contains a
 * translation by half a voxel.
 */
export function getGridOriginInRenderedSpace(
  magInRenderedSpace: Vector3,
  transform: Transform,
): Vector3 {
  if (transform === IdentityTransform) {
    return [0, 0, 0];
  }
  const matrix = transform.affineMatrix;
  return [0, 1, 2].map((row) =>
    mod(roundIfAlmostInteger(matrix[row * 4 + 3]), magInRenderedSpace[row]),
  ) as Vector3;
}

/**
 * Describes where the voxels of a layer lie in the rendered space, in mag-1 voxels of that
 * space. On each axis, a voxel is `mag` wide, and the voxel boundaries lie at
 * origin + k * mag for every integer k (..., -1, 0, 1, ...). Without a transform, the
 * origin is 0, so the boundaries lie at the multiples of the mag.
 */
export type VoxelGrid = { mag: Vector3; origin: Vector3 };

function _getVoxelGridOfActiveVolumeLayer(state: WebknossosState): VoxelGrid | null {
  const volumeTracing = getActiveSegmentationTracing(state);
  const magWithZoomStep = getRenderableMagForSegmentationTracing(state, volumeTracing);
  if (volumeTracing == null || magWithZoomStep == null) {
    return null;
  }
  const transform = getTransformForSegmentationTracing(state, volumeTracing);
  const mag = getMagInRenderedSpace(magWithZoomStep.mag, transform);
  return { mag, origin: getGridOriginInRenderedSpace(mag, transform) };
}

/**
 * Returns the voxel grid of the active volume layer at its rendered mag (see VoxelGrid).
 * The brush paints whole voxels of this mag, so the brush and its preview snap to this
 * grid. Otherwise, the preview could show a circle that is shifted against the painted
 * voxels.
 */
export const getVoxelGridOfActiveVolumeLayer = reuseInstanceOnEquality(
  _getVoxelGridOfActiveVolumeLayer,
);

/**
 * Per-axis brush diameter in voxels of `mag`. brushSize is a diameter in pixels at zoom
 * step 1 (see getVoxelPerPixel), so this folds in both the voxel size (so the brush is
 * a sphere in physical space, not an ellipsoid) and the mag.
 */
export function getBrushDiameterInMag(
  brushSize: number,
  voxelPerPixel: Vector3,
  mag: Vector3,
): Vector3 {
  return [0, 1, 2].map((axis) => (brushSize * voxelPerPixel[axis]) / mag[axis]) as Vector3;
}

/**
 * Per-axis brush diameter in voxels of `mag` that is currently in effect, i.e., the
 * enlarged eraser diameter while erasing (see getEraseBrushDiameterInMag) and the
 * diameter of the configured brush size otherwise.
 */
export function getEffectiveBrushDiameterInMag(
  state: WebknossosState,
  mag: Vector3,
  isEraseShortcutPressed: boolean = false,
): Vector3 {
  const voxelPerPixel = getVoxelPerPixel(getGlobalVoxelSizeFromState(state));
  const diameterInMag = getBrushDiameterInMag(
    state.userConfiguration.brushSize,
    voxelPerPixel,
    mag,
  );
  if (!isErasingWithBrush(state, isEraseShortcutPressed)) {
    return diameterInMag;
  }
  return getEraseBrushDiameterInMag(
    diameterInMag,
    getBrushDiameterInMag(getMaximumBrushSize(state), voxelPerPixel, mag),
  );
}

/**
 * Brush center in voxel coordinates of `mag` for a floating mag-1 position.
 * Along an in-plane axis with an odd (rounded) diameter, the center snaps to the
 * center of the hovered voxel, so that the brush is symmetric around it. An even
 * diameter can't be symmetric around a voxel, so the center snaps to the closest
 * voxel corner instead. Along the plane axis, the center stays in the hovered slice.
 */
export function getBrushCenterInMag(
  position: Vector3,
  mag: Vector3,
  diameterInMag: Vector3,
  planeAxis: number,
): Vector3 {
  return [0, 1, 2].map((axis) => {
    const positionInMag = position[axis] / mag[axis];
    const isEven = Math.max(1, Math.round(diameterInMag[axis])) % 2 === 0;
    return axis !== planeAxis && isEven
      ? Math.round(positionInMag)
      : Math.floor(positionInMag) + 0.5;
  }) as Vector3;
}

/**
 * Works like getBrushCenterInMag, but takes and returns mag-1 coordinates, and the voxels
 * of the grid start at `grid.origin` instead of at 0.
 */
export function getBrushCenterOnGrid(
  position: Vector3,
  grid: VoxelGrid,
  diameterInMag: Vector3,
  planeAxis: number,
): Vector3 {
  const centerInMag = getBrushCenterInMag(
    V3.sub(position, grid.origin),
    grid.mag,
    diameterInMag,
    planeAxis,
  );
  return V3.add(V3.scale3(centerInMag, grid.mag), grid.origin);
}

function _getBrushPreviewDiameterInMag(
  state: WebknossosState,
  isEraseShortcutPressed: boolean = false,
): Vector3 {
  const mag = getVoxelGridOfActiveVolumeLayer(state)?.mag ?? [1, 1, 1];
  return getEffectiveBrushDiameterInMag(state, mag, isEraseShortcutPressed);
}

/**
 * Returns the per-axis brush diameter in voxels of the active volume layer at its rendered
 * mag (see getVoxelGridOfActiveVolumeLayer), as the brush preview uses it.
 */
export const getBrushPreviewDiameterInMag = reuseInstanceOnEquality(_getBrushPreviewDiameterInMag);

function _getBrushCenterPosition(
  state: WebknossosState,
  isEraseShortcutPressed: boolean = false,
): Vector3 | null {
  const mousePosition = getGlobalMousePositionFloating(state);
  const grid = getVoxelGridOfActiveVolumeLayer(state);
  if (mousePosition == null || grid == null) {
    return null;
  }
  if (isRotated(state.flycam)) {
    // In a rotated viewport, the brush doesn't snap to a voxel grid (see
    // createViewportBrushCenterFn).
    return mousePosition;
  }
  const diameterInMag = getEffectiveBrushDiameterInMag(state, grid.mag, isEraseShortcutPressed);
  const planeAxis = Dimensions.getIndices(state.viewModeData.plane.activeViewport)[2];
  return getBrushCenterOnGrid(mousePosition, grid, diameterInMag, planeAxis);
}

/**
 * Returns the global (mag-1) position of the brush center under the mouse, as the brush
 * preview uses it.
 */
export const getBrushCenterPosition = reuseInstanceOnEquality(_getBrushCenterPosition);
