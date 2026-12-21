/**
 * Starts, extends and finishes a stroke of the brush or the erase brush. editVolumeLayerAsync
 * (volumetracing_saga.tsx) owns the event loop and calls these functions.
 *
 * Brushing runs through viewer/model/volumetracing, not the VoxelBuffer2D path. Buckets are
 * mutated in place; nothing reaches the save queue or the undo stack (design doc §12.2).
 * The trace tool is unaffected: it keeps using the section labeler.
 */

import { V3 } from "libs/mjs";
import Toast from "libs/toast";
import messages from "messages";
import type { ActionPattern } from "redux-saga/effects";
import { call, put, takeLatest } from "typed-redux-saga";
import type {
  AdditionalCoordinate,
  ContourMode,
  OrthoView,
  OverwriteMode,
  Vector3,
} from "viewer/constants";
import { ContourModeEnum, IdentityTransform, OverwriteModeEnum } from "viewer/constants";
import {
  getBrushCenterInMag,
  getBrushCenterOnGrid,
  getBrushDiameterInMag,
  getEraseBrushDiameterInMag,
  getGridOriginInRenderedSpace,
  getMagInRenderedSpace,
} from "viewer/model/accessors/brush_accessor";
import { getGlobalVoxelSizeFromState } from "viewer/model/accessors/dataset_layer_transformation_accessor";
import type { AnnotationTool } from "viewer/model/accessors/tool_accessor";
import { getMaximumBrushSize } from "viewer/model/accessors/volumetracing_accessor";
import type { Action } from "viewer/model/actions/actions";
import { updateUserSettingAction } from "viewer/model/actions/settings_actions";
import type DataCube from "viewer/model/bucket_data_handling/data_cube";
import Dimensions from "viewer/model/dimensions";
import {
  getTransformPointUnscaledFn,
  type Transform,
} from "viewer/model/helpers/transformation_helpers";
import type { Saga } from "viewer/model/sagas/effect_generators";
import { select } from "viewer/model/sagas/effect_generators";
import { getVoxelPerPixel } from "viewer/model/scaleinfo";
import { type AffineMap, isAffineMapInvertible } from "viewer/model/volumetracing/core/affine_map";
import { runAxisForPlane } from "viewer/model/volumetracing/core/bucket_diff";
import type { RunAxis } from "viewer/model/volumetracing/core/bucket_voxel_mask";
import {
  BrushDriver,
  getRunAxisForTransformedBrush,
} from "viewer/model/volumetracing/integration/brush_driver";
import {
  createViewportBrushCenterFn,
  getNudgedPlanePosition,
  roundAlmostIntegerPosition,
  voxelToRenderedSpaceMap,
  voxelToViewportSpaceMap,
} from "viewer/model/volumetracing/integration/brush_plane";
import { maskShapeFromVoxelBuffer2D } from "viewer/model/volumetracing/integration/fill_mask";
import type { SaveMode } from "viewer/model/volumetracing/integration/tool_driver_types";
import type SectionLabeler from "viewer/model/volumetracing/legacy/section_labeling";
import type { TransformedSectionLabeler } from "viewer/model/volumetracing/legacy/section_labeling";
import { getVolumeSaveMode, pushPartialBucketUpdates } from "./helpers";

// A brush stroke in progress: its driver, plus what is needed to extend and save it.
export type BrushStroke = {
  driver: BrushDriver;
  cube: DataCube;
  /** Is the run order of the wire encoding in which the stroke is most compact. */
  runAxis: RunAxis;
  saveMode: SaveMode;
  /** Maps a floating mag-1 position of the layer to the brush center in the shape space. */
  getBrushCenter: (position: Vector3) => Vector3;
  lastBrushCenter: Vector3;
};

type BrushShape = {
  /** Contains the per-axis brush radius in units of the shape space. */
  radius: Vector3;
  /**
   * Maps source-mag voxels of the layer into the space of the brush shape. Is undefined if
   * the brush is given in source-mag voxels of the layer.
   */
  voxelToShapeSpace: AffineMap | undefined;
  /** Maps a floating mag-1 position of the layer to the brush center in the shape space. */
  getBrushCenter: (position: Vector3) => Vector3;
};

/**
 * Returns the shape of a brush stroke. In a rotated viewport, the brush is a round disk in the
 * viewport space (see voxelToViewportSpaceMap). For a transformed layer, it is given in
 * mag-1 voxels of the rendered space and snaps to the layer's mag in that space, just as
 * the brush preview does. Otherwise, it is given in source-mag voxels of the layer.
 */
function createBrushShape({
  layerTransform,
  flycamRotation,
  voxelSizeFactor,
  labeledMag,
  brushMag,
  diameterInMag,
  planeAxis,
}: {
  layerTransform: Transform;
  /** Is null if the viewport isn't rotated. */
  flycamRotation: Vector3 | null;
  voxelSizeFactor: Vector3;
  labeledMag: Vector3;
  brushMag: Vector3;
  diameterInMag: Vector3;
  planeAxis: 0 | 1 | 2;
}): BrushShape {
  // Keeps the radius unrounded. Together with the strict inside test of the rasterizer,
  // a brush of size 1 then paints exactly the hovered voxel.
  const radiusInMag = V3.scale(diameterInMag, 0.5);
  if (flycamRotation != null) {
    // Like the brush preview, the disk takes its diameter along x.
    const radiusInUnit = (diameterInMag[0] * brushMag[0] * voxelSizeFactor[0]) / 2;
    return {
      radius: [radiusInUnit, radiusInUnit, radiusInUnit],
      voxelToShapeSpace: voxelToViewportSpaceMap(
        layerTransform,
        labeledMag,
        voxelSizeFactor,
        flycamRotation,
      ),
      getBrushCenter: createViewportBrushCenterFn(
        voxelToViewportSpaceMap(layerTransform, [1, 1, 1], voxelSizeFactor, flycamRotation),
        planeAxis,
        labeledMag,
      ),
    };
  }
  if (layerTransform !== IdentityTransform) {
    const voxelGrid = {
      mag: brushMag,
      origin: getGridOriginInRenderedSpace(brushMag, layerTransform),
    };
    const layerToRenderedSpace = getTransformPointUnscaledFn(layerTransform);
    return {
      radius: V3.scale3(radiusInMag, brushMag),
      voxelToShapeSpace: voxelToRenderedSpaceMap(layerTransform, labeledMag),
      getBrushCenter: (position) => {
        const positionInLayer = roundAlmostIntegerPosition(position);
        const positionInRenderedSpace = roundAlmostIntegerPosition(
          layerToRenderedSpace(positionInLayer),
        );
        const center = getBrushCenterOnGrid(
          positionInRenderedSpace,
          voxelGrid,
          diameterInMag,
          planeAxis,
        );
        center[planeAxis] = getNudgedPlanePosition(
          positionInRenderedSpace[planeAxis],
          planeAxis,
          positionInLayer,
          labeledMag,
          layerToRenderedSpace,
        );
        return center;
      },
    };
  }
  return {
    radius: radiusInMag,
    voxelToShapeSpace: undefined,
    getBrushCenter: (position) =>
      getBrushCenterInMag(position, labeledMag, diameterInMag, planeAxis),
  };
}

/**
 * Starts a brush stroke in the viewport `planeId` at `startPosition`, a floating mag-1
 * position of the layer. Returns null if the stroke is skipped because the transform of the
 * layer can't be inverted. Then, nothing was written.
 */
export function* startBrushStroke({
  planeId,
  startPosition,
  cube,
  labeledMag,
  labeledZoomStep,
  layerTransform,
  flycamRotation,
  contourTracingMode,
  overwriteMode,
  activeCellId,
  additionalCoordinates,
}: {
  planeId: OrthoView;
  startPosition: Vector3;
  cube: DataCube;
  labeledMag: Vector3;
  labeledZoomStep: number;
  layerTransform: Transform;
  /** Is null if the viewport isn't rotated. */
  flycamRotation: Vector3 | null;
  contourTracingMode: ContourMode;
  overwriteMode: OverwriteMode;
  activeCellId: bigint;
  additionalCoordinates: AdditionalCoordinate[] | null;
}): Saga<BrushStroke | null> {
  const brushSize = yield* select((state) => state.userConfiguration.brushSize);
  const maximumBrushSize = yield* select((state) => getMaximumBrushSize(state));
  const voxelSize = yield* select(getGlobalVoxelSizeFromState);
  const voxelPerPixel = getVoxelPerPixel(voxelSize);
  const dimIndices = Dimensions.getIndices(planeId);
  const planeAxis = dimIndices[2] as 0 | 1 | 2;
  // For a transformed layer, the brush is defined in the rendered space, in mag-1
  // voxels of that space, and the voxels of the layer are mapped into it. The
  // brush snaps to the layer's mag, aligned with the rendered axes, just as the
  // brush preview does.
  const brushMag =
    layerTransform !== IdentityTransform
      ? getMagInRenderedSpace(labeledMag, layerTransform)
      : labeledMag;
  const drawDiameterInMag = getBrushDiameterInMag(brushSize, voxelPerPixel, brushMag);
  // The eraser is slightly larger than the draw brush (see getEraseBrushDiameterInMag).
  const diameterInMag =
    contourTracingMode === ContourModeEnum.DELETE
      ? getEraseBrushDiameterInMag(
          drawDiameterInMag,
          getBrushDiameterInMag(maximumBrushSize, voxelPerPixel, brushMag),
        )
      : drawDiameterInMag;
  const { radius, voxelToShapeSpace, getBrushCenter } = createBrushShape({
    layerTransform,
    flycamRotation,
    voxelSizeFactor: voxelSize.factor,
    labeledMag,
    brushMag,
    diameterInMag,
    planeAxis,
  });
  if (voxelToShapeSpace != null && !isAffineMapInvertible(voxelToShapeSpace)) {
    // Checks the map before the stroke starts, so that nothing is written when the
    // stroke is skipped.
    yield* call([Toast, Toast.error], messages["tracing.brush_transform_not_invertible"]);
    return null;
  }
  const lastBrushCenter = getBrushCenter(startPosition);
  const saveMode = yield* call(getVolumeSaveMode);
  const driver = new BrushDriver(
    {
      cube,
      magIndex: labeledZoomStep,
      segmentId: contourTracingMode === ContourModeEnum.DELETE ? 0n : activeCellId,
      overwriteMode:
        overwriteMode === OverwriteModeEnum.OVERWRITE_EMPTY
          ? "overwrite-empty-only"
          : "overwrite-all",
      // As in labelWithVoxelBuffer2D: under overwrite-empty, painting only
      // writes over background, and erasing only removes the active segment.
      overwritableValue: contourTracingMode === ContourModeEnum.DELETE ? activeCellId : 0n,
      additionalCoordinates,
      radius,
      planeAxis,
      voxelToShapeSpace,
      saveMode,
    },
    lastBrushCenter,
  );
  return {
    driver,
    cube,
    runAxis:
      voxelToShapeSpace == null
        ? runAxisForPlane(planeId)
        : getRunAxisForTransformedBrush(voxelToShapeSpace, planeAxis),
    saveMode,
    getBrushCenter,
    lastBrushCenter,
  };
}

/**
 * Extends the stroke to the brush center at the given floating mag-1 position of the layer.
 * One incremental capsule per pointer-move; the transaction's write set coalesces overlap,
 * and mag propagation is deferred to pointer-up.
 */
export function extendBrushStroke(stroke: BrushStroke, position: Vector3): void {
  const brushCenter = stroke.getBrushCenter(position);
  if (!V3.equals(stroke.lastBrushCenter, brushCenter)) {
    stroke.driver.extend(brushCenter);
    stroke.lastBrushCenter = brushCenter;
  }
}

/**
 * Finishes the stroke on pointer-up and saves it. Returns whether the stroke changed any
 * voxels.
 */
export function* finishBrushStroke(
  stroke: BrushStroke,
  sectionLabeler: SectionLabeler | TransformedSectionLabeler | null,
  activeTool: AnnotationTool,
  planeId: OrthoView,
  tracingId: string,
): Saga<boolean> {
  // A stroke released near its start fills the area it encloses. The fill
  // joins the stroke's transaction, so both are propagated and saved as one.
  const fill = sectionLabeler?.getFillingVoxelBuffer2D(activeTool);
  if (fill != null && !fill.isEmpty()) {
    stroke.driver.fill(maskShapeFromVoxelBuffer2D(fill, planeId));
  }
  // Pointer-up: mag propagation runs once over the coalesced write set.
  const { voxels, bucketDiffs } = stroke.driver.finish();
  yield* call(
    pushPartialBucketUpdates,
    stroke.saveMode,
    bucketDiffs,
    stroke.cube,
    tracingId,
    stroke.runAxis,
  );
  return voxels > 0;
}

export function* ensureValidBrushSize(): Saga<void> {
  // A valid brush size needs to be ensured in certain events,
  // since the maximum brush size depends on the available magnifications
  // of the active volume layer.
  // Currently, these events are:
  // - when webKnossos is loaded
  // - when a layer's visibility is toggled
  function* maybeClampBrushSize(): Saga<void> {
    const currentBrushSize = yield* select((state) => state.userConfiguration.brushSize);
    const maximumBrushSize = yield* select((state) => getMaximumBrushSize(state));

    if (currentBrushSize > maximumBrushSize) {
      yield* put(updateUserSettingAction("brushSize", maximumBrushSize));
    }
  }

  yield* takeLatest(
    [
      "WK_INITIALIZED",
      (action: Action) =>
        action.type === "UPDATE_LAYER_SETTING" && action.propertyName === "isDisabled",
    ] as ActionPattern<Action>,
    maybeClampBrushSize,
  );
}
