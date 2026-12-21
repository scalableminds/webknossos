import { V3 } from "libs/mjs";
import Toast from "libs/toast";
import messages from "messages";
import type { Channel } from "redux-saga";
import type { ActionPattern } from "redux-saga/effects";
import { actionChannel, call, fork, put, takeEvery, takeLatest } from "typed-redux-saga";
import type { ContourMode, OverwriteMode, Vector3 } from "viewer/constants";
import {
  ContourModeEnum,
  IdentityTransform,
  OrthoViews,
  OverwriteModeEnum,
} from "viewer/constants";
import { getSegmentIdsAtPosition } from "viewer/controller/combinations/volume_handlers";
import getSceneController from "viewer/controller/scene_controller_provider";
import { CONTOUR_COLOR_DELETE, CONTOUR_COLOR_NORMAL } from "viewer/geometries/helper_geometries";
import {
  isUserInterfaceBlocked,
  mayEditAnnotation,
} from "viewer/model/accessors/annotation_accessor";
import {
  getBrushCenterInMag,
  getBrushCenterOnGrid,
  getBrushDiameterInMag,
  getEraseBrushDiameterInMag,
  getGridOriginInRenderedSpace,
  getMagInRenderedSpace,
} from "viewer/model/accessors/brush_accessor";
import {
  getElementClass,
  isInSupportedValueRangeForLayer,
} from "viewer/model/accessors/dataset_accessor";
import { getGlobalVoxelSizeFromState } from "viewer/model/accessors/dataset_layer_transformation_accessor";
import { getRotationInRadian } from "viewer/model/accessors/flycam_accessor";
import {
  AnnotationTool,
  isBrushTool,
  isTraceTool,
  isVolumeDrawingTool,
} from "viewer/model/accessors/tool_accessor";
import { getGlobalMousePositionFloating } from "viewer/model/accessors/view_mode_accessor";
import {
  enforceActiveVolumeTracing,
  getActiveSegmentationTracing,
  getContourTracingMode,
  getMaximumBrushSize,
  getRenderableMagForSegmentationTracing,
  getRequestedOrVisibleSegmentationLayer,
  getSegmentsForLayer,
  getTransformForSegmentationTracing,
  isVolumeAnnotationDisallowedForZoom,
} from "viewer/model/accessors/volumetracing_accessor";
import type { Action } from "viewer/model/actions/actions";
import type {
  AddAdHocMeshAction,
  AddPrecomputedMeshAction,
  SetCollaborationModeAction,
} from "viewer/model/actions/annotation_actions";
import {
  updateTemporarySettingAction,
  updateUserSettingAction,
} from "viewer/model/actions/settings_actions";
import type {
  ClickSegmentAction,
  CreateCellAction,
  DeleteSegmentDataAction,
  SetActiveCellAction,
} from "viewer/model/actions/volumetracing_actions";
import {
  finishAnnotationStrokeAction,
  registerLabelPointAction,
  setSelectedSegmentsOrGroupAction,
  updateSegmentAction,
} from "viewer/model/actions/volumetracing_actions";
import { markVolumeTransactionEnd } from "viewer/model/bucket_data_handling/bucket";
import type DataCube from "viewer/model/bucket_data_handling/data_cube";
import Dimensions from "viewer/model/dimensions";
import { getSegmentIdRangeForElementClass } from "viewer/model/helpers/element_class_ranges";
import {
  getTransformPointUnscaledFn,
  type Transform,
} from "viewer/model/helpers/transformation_helpers";
import type { Saga } from "viewer/model/sagas/effect_generators";
import { select, take } from "viewer/model/sagas/effect_generators";
import {
  createOperationContext,
  type OperationContext,
} from "viewer/model/sagas/operation_context_saga";
import {
  requestBucketModificationInVolumeTracing,
  takeEveryInOperationContext,
  takeWithBatchActionSupport,
} from "viewer/model/sagas/saga_helpers";
import listenToMinCut from "viewer/model/sagas/volume/min_cut_saga";
import listenToQuickSelect from "viewer/model/sagas/volume/quick_select/quick_select_saga";
import { deleteSegmentDataVolumeAction } from "viewer/model/sagas/volume/update_actions";
import { getVoxelPerPixel } from "viewer/model/scaleinfo";
import { runAxisForPlane } from "viewer/model/volumetracing/core/bucket_diff";
import type { RunAxis } from "viewer/model/volumetracing/core/bucket_voxel_mask";
import type { AffineMap } from "viewer/model/volumetracing/core/volume_edit_intents";
import { isAffineMapInvertible } from "viewer/model/volumetracing/core/voxel_rasterizer";
import {
  BrushDriver,
  getRunAxisForTransformedBrush,
  voxelToRenderedSpaceMap,
} from "viewer/model/volumetracing/integration/brush_driver";
import {
  createViewportBrushCenterFn,
  getNudgedPlanePosition,
  roundAlmostIntegerPosition,
  voxelToViewportSpaceMap,
} from "viewer/model/volumetracing/integration/brush_plane";
import { maskShapeFromVoxelBuffer2D } from "viewer/model/volumetracing/integration/fill_mask";
import type { SaveMode } from "viewer/model/volumetracing/integration/tool_driver_types";
import type SectionLabeler from "viewer/model/volumetracing/legacy/section_labeling";
import type { TransformedSectionLabeler } from "viewer/model/volumetracing/legacy/section_labeling";
import { api, Model } from "viewer/singletons";
import { pushSaveQueueTransaction } from "../actions/save_actions";
import { ensureWkInitialized } from "./ready_sagas";
import { floodFill } from "./volume/floodfill_saga";
import {
  type BooleanBox,
  createSectionLabeler,
  getVolumeSaveMode,
  labelWithVoxelBuffer2D,
  pushPartialBucketUpdates,
} from "./volume/helpers";
import maybeInterpolateSegmentationLayer from "./volume/volume_interpolation_saga";

const NO_VOXELS_CHANGED_WARNING_KEY = "NO-VOXELS-CHANGED-WARNING";

// Brushing runs through viewer/model/volumetracing, not the VoxelBuffer2D
// path. Buckets are mutated in place; nothing reaches the save queue or the
// undo stack (design doc §12.2). The trace tool is unaffected — it keeps
// using the section labeler.

function* watchVolumeTracingAsync(): Saga<void> {
  yield* call(ensureWkInitialized);
  yield* takeEveryInOperationContext(
    "INTERPOLATE_SEGMENTATION_LAYER",
    maybeInterpolateSegmentationLayer,
    { id: "INTERPOLATE_SEGMENTATION_LAYER", description: "Interpolating segment" },
  );
  yield* takeEveryInOperationContext("DELETE_SEGMENT_DATA", handleDeleteSegmentData, {
    id: "DELETE_SEGMENT",
    description: "Segment is being deleted.",
  });

  yield* fork(warnOfTooLowOpacity);
}

function* warnOfTooLowOpacity(): Saga<void> {
  yield* take("INITIALIZE_SETTINGS");

  if (yield* select((state) => state.annotation.volumes.length === 0)) {
    return;
  }

  const segmentationLayer = yield* call([Model, Model.getVisibleSegmentationLayer]);

  if (!segmentationLayer) {
    return;
  }

  const isOpacityTooLow = yield* select(
    (state) => state.datasetConfiguration.layers[segmentationLayer.name].alpha < 10,
  );

  if (isOpacityTooLow) {
    Toast.warning(
      'Your setting for "segmentation opacity" is set very low.<br />Increase it for better visibility while volume tracing.',
    );
  }
}

function* warnAboutInvalidSegmentId(): Saga<void> {
  yield* takeWithBatchActionSupport("INITIALIZE_VOLUMETRACING");
  while (true) {
    const action = (yield* take(["SET_ACTIVE_CELL", "CREATE_CELL"]) as any) as
      | SetActiveCellAction
      | CreateCellAction;
    const currentSegmentId = yield* select(
      (state) => enforceActiveVolumeTracing(state).activeCellId,
    );
    const requestedSegmentId =
      action.type === "CREATE_CELL" ? action.newSegmentId : action.segmentId;

    if (requestedSegmentId === currentSegmentId) {
      continue;
    }

    const dataset = yield* select((state) => state.dataset);
    const volumeTracing = yield* select(enforceActiveVolumeTracing);
    const segmentationLayer = yield* call(
      [Model, Model.getSegmentationTracingLayer],
      volumeTracing.tracingId,
    );
    if (!isInSupportedValueRangeForLayer(dataset, segmentationLayer.name, requestedSegmentId)) {
      const elementClass = getElementClass(dataset, segmentationLayer.name);
      const validRange = getSegmentIdRangeForElementClass(elementClass);
      Toast.warning(messages["tracing.segment_id_out_of_bounds"](requestedSegmentId, validRange));
    }
  }
}

// A brush stroke in progress: its driver, plus what is needed to save it.
type BrushStroke = {
  driver: BrushDriver;
  cube: DataCube;
  /** Is the run order of the wire encoding in which the stroke is most compact. */
  runAxis: RunAxis;
  saveMode: SaveMode;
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

export function* editVolumeLayerAsync(): Saga<never> {
  // Waiting for the initialization is important. Otherwise, allowUpdate would be
  // false and the saga would terminate.
  yield* takeWithBatchActionSupport("INITIALIZE_VOLUMETRACING");

  while (true) {
    const startEditingAction = yield* take("START_EDITING");
    const allowUpdate = yield* select(mayEditAnnotation);
    if (!allowUpdate) {
      continue;
    }
    const wroteVoxelsBox = { value: false };
    const isBlocked = yield* select(isUserInterfaceBlocked);

    if (isBlocked) {
      console.warn("Ignoring brush request: An operation is currently running.");
      continue;
    }

    if (startEditingAction.type !== "START_EDITING") {
      throw new Error("Unexpected action. Satisfy typescript.");
    }

    const volumeTracing = yield* select(enforceActiveVolumeTracing);
    const contourTracingMode = yield* select((state) =>
      getContourTracingMode(state, volumeTracing),
    );
    const overwriteMode = yield* select((state) => state.userConfiguration.overwriteMode);
    const isDrawing = contourTracingMode === ContourModeEnum.DRAW;
    const activeTool = yield* select((state) => state.uiInformation.activeTool);
    // Depending on the tool, annotation in higher zoom steps might be disallowed.
    const zoomStateForAnnotating = yield* select((state) =>
      isVolumeAnnotationDisallowedForZoom(activeTool, state),
    );

    if (zoomStateForAnnotating.isDisabled) {
      continue;
    }

    if (activeTool === AnnotationTool.MOVE) {
      // This warning can be helpful when debugging tests.
      console.warn("Volume actions are ignored since current tool is the move tool.");
      continue;
    }

    // Only the brush supports an (affinely) transformed segmentation layer and a rotated
    // viewport. The tool rules disable the other tools in these cases (see
    // disabled_tool_accessor.ts).
    const layerTransform = yield* select((state) =>
      getTransformForSegmentationTracing(state, volumeTracing),
    );
    const flycamRotation = yield* select((state) => getRotationInRadian(state.flycam));
    const isLayerTransformed = layerTransform !== IdentityTransform;
    const isFlycamRotated = !V3.equals(flycamRotation, [0, 0, 0]);
    if (
      ((isLayerTransformed || isFlycamRotated) && !isBrushTool(activeTool)) ||
      layerTransform.type !== "affine"
    ) {
      console.warn("Ignoring volume action: The tool does not support the transform or rotation.");
      continue;
    }

    const maybeLabeledMagWithZoomStep = yield* select((state) =>
      getRenderableMagForSegmentationTracing(state, volumeTracing),
    );

    if (!maybeLabeledMagWithZoomStep) {
      // Volume data is currently not rendered. Don't annotate anything.
      continue;
    }

    const activeCellId = yield* select((state) => enforceActiveVolumeTracing(state).activeCellId);
    // As changes to the volume layer will be applied, the potentially existing mapping should be locked to ensure a consistent state.
    const isModificationAllowed = yield* call(
      requestBucketModificationInVolumeTracing,
      volumeTracing,
    );
    if (!isModificationAllowed) {
      continue;
    }

    if (isDrawing && activeCellId === 0n) {
      yield* call(
        [Toast, Toast.warning],
        "The current segment ID is 0. Please change the active segment ID via the status bar, by creating a new segment from the toolbar or by selecting an existing one via context menu.",
        { timeout: 10000 },
      );
      continue;
    }
    const additionalCoordinates = yield* select((state) => state.flycam.additionalCoordinates);

    yield* put(
      updateSegmentAction(
        activeCellId,
        {
          anchorPosition: startEditingAction.positionInLayerSpace,
          additionalCoordinates: additionalCoordinates || undefined,
        },
        volumeTracing.tracingId,
      ),
    );
    const { zoomStep: labeledZoomStep, mag: labeledMag } = maybeLabeledMagWithZoomStep;

    // The section labeler works in an axis-aligned plane of the layer, which the
    // viewport plane isn't for a transformed layer or a rotated viewport. Without it,
    // the brush neither fills closed strokes nor registers them for volume interpolation.
    const currentSectionLabeler =
      isLayerTransformed || isFlycamRotated
        ? null
        : yield* call(
            createSectionLabeler,
            volumeTracing,
            startEditingAction.planeId,
            labeledMag,
            (thirdDim) => startEditingAction.positionInLayerSpace[thirdDim],
          );
    const initialViewport = yield* select((state) => state.viewModeData.plane.activeViewport);
    const segmentationLayer = yield* call(
      [Model, Model.getSegmentationTracingLayer],
      volumeTracing.tracingId,
    );
    // The cube rejects writes outside of its bounding box (e.g., the task bounding box).
    // Remember whether the stroke entered it to explain why no voxels might have been changed.
    const editableBoundingBox = segmentationLayer.cube.boundingBox;
    let didStrokeEnterBoundingBox = editableBoundingBox.containsPoint(
      startEditingAction.positionInLayerSpace,
    );

    // Only the brush is driven from viewer/model/volumetracing; the trace
    // tool below still builds up a section labeler.
    let brushStroke: BrushStroke | null = null;
    // Maps a floating mag-1 position of the layer to the brush center in the shape space
    // (see BrushShape).
    let getBrushCenter: ((position: Vector3) => Vector3) | null = null;
    let lastBrushCenter: Vector3 | null = null;

    if (isBrushTool(activeTool)) {
      const brushSize = yield* select((state) => state.userConfiguration.brushSize);
      const maximumBrushSize = yield* select((state) => getMaximumBrushSize(state));
      const voxelSize = yield* select(getGlobalVoxelSizeFromState);
      const voxelPerPixel = getVoxelPerPixel(voxelSize);
      const dimIndices = Dimensions.getIndices(startEditingAction.planeId);
      const planeAxis = dimIndices[2] as 0 | 1 | 2;
      // For a transformed layer, the brush is defined in the rendered space, in mag-1
      // voxels of that space, and the voxels of the layer are mapped into it. The
      // brush snaps to the layer's mag, aligned with the rendered axes, just as the
      // brush preview does.
      const brushMag = isLayerTransformed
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
      const brushShape = createBrushShape({
        layerTransform,
        flycamRotation: isFlycamRotated ? flycamRotation : null,
        voxelSizeFactor: voxelSize.factor,
        labeledMag,
        brushMag,
        diameterInMag,
        planeAxis,
      });
      const { radius, voxelToShapeSpace } = brushShape;
      if (voxelToShapeSpace != null && !isAffineMapInvertible(voxelToShapeSpace)) {
        // Checks the map before the stroke starts, so that nothing is written when the
        // stroke is skipped.
        yield* call([Toast, Toast.error], messages["tracing.brush_transform_not_invertible"]);
        continue;
      }
      getBrushCenter = brushShape.getBrushCenter;
      lastBrushCenter = getBrushCenter(startEditingAction.floatingPositionInLayerSpace);
      const saveMode = yield* call(getVolumeSaveMode);
      const driver = new BrushDriver(
        {
          cube: segmentationLayer.cube,
          magIndex: labeledZoomStep,
          segmentId: contourTracingMode === ContourModeEnum.DELETE ? 0n : activeCellId,
          overwriteMode:
            overwriteMode === OverwriteModeEnum.OVERWRITE_EMPTY
              ? "overwrite-empty-only"
              : "overwrite-all",
          // As in labelWithVoxelBuffer2D: under overwrite-empty, painting only
          // writes over background, and erasing only removes the active segment.
          overwritableValue: contourTracingMode === ContourModeEnum.DELETE ? activeCellId : 0n,
          additionalCoordinates: additionalCoordinates ?? null,
          radius,
          planeAxis,
          voxelToShapeSpace,
          saveMode,
        },
        lastBrushCenter,
      );
      brushStroke = {
        driver,
        cube: segmentationLayer.cube,
        runAxis:
          voxelToShapeSpace == null
            ? runAxisForPlane(startEditingAction.planeId)
            : getRunAxisForTransformedBrush(voxelToShapeSpace, planeAxis),
        saveMode,
      };
    }

    let lastPosition = startEditingAction.positionInLayerSpace;
    const channel: Channel<Action> = yield* actionChannel([
      "ADD_TO_CONTOUR_LIST",
      "FINISH_EDITING",
    ]);

    while (true) {
      const currentAction = yield* take(channel);
      const { addToContourListAction, finishEditingAction } = {
        addToContourListAction: currentAction.type === "ADD_TO_CONTOUR_LIST" ? currentAction : null,
        finishEditingAction: currentAction.type === "FINISH_EDITING" ? currentAction : null,
      };
      if (finishEditingAction) {
        channel.close();
        break;
      }

      if (addToContourListAction?.type !== "ADD_TO_CONTOUR_LIST") {
        throw new Error("Unexpected action. Satisfy typescript.");
      }

      const activeViewport = yield* select((state) => state.viewModeData.plane.activeViewport);

      if (initialViewport !== activeViewport) {
        // if the current viewport does not match the initial viewport -> dont draw
        continue;
      }

      const currentLayerTransform = yield* select((state) =>
        getTransformForSegmentationTracing(state, volumeTracing),
      );
      const currentFlycamRotation = yield* select((state) => getRotationInRadian(state.flycam));
      if (
        currentLayerTransform !== layerTransform ||
        !V3.equals(currentFlycamRotation, flycamRotation)
      ) {
        // The stroke maps positions with the transform and the viewport rotation from
        // pointer-down. If either changed (e.g., native rendering was toggled), the
        // positions belong to another space, so the stroke ends here.
        channel.close();
        break;
      }

      if (brushStroke != null && getBrushCenter != null && lastBrushCenter != null) {
        // The brush center can change within a mag-1 voxel (see getBrushCenterInMag),
        // which is why this happens before the check below.
        const brushCenter = getBrushCenter(addToContourListAction.floatingPositionInLayerSpace);
        if (!V3.equals(lastBrushCenter, brushCenter)) {
          // One incremental capsule per pointer-move; the transaction's write set
          // coalesces overlap, and mag propagation is deferred to pointer-up.
          brushStroke.driver.extend(brushCenter);
          lastBrushCenter = brushCenter;
        }
      }

      if (V3.equals(lastPosition, addToContourListAction.positionInLayerSpace)) {
        // The voxel position did not change since the last action (the mouse moved
        // within a voxel). There is no need to do anything.
        continue;
      }

      if (
        currentSectionLabeler != null &&
        (isTraceTool(activeTool) || (isBrushTool(activeTool) && isDrawing))
      ) {
        // Close the polygon. When brushing, this causes an auto-fill which is why
        // it's only performed when drawing (not when erasing): a common way to
        // clean up an overfilled cell is to erase along its membrane, and an
        // auto-fill would then erase the whole cell instead of just the stroke.
        // See https://github.com/scalableminds/webknossos/issues/4624.
        currentSectionLabeler.updateArea(addToContourListAction.positionInLayerSpace);
      }

      lastPosition = addToContourListAction.positionInLayerSpace;
      didStrokeEnterBoundingBox ||= editableBoundingBox.containsPoint(lastPosition);
    }

    if (brushStroke != null) {
      // A stroke released near its start fills the area it encloses. The fill
      // joins the stroke's transaction, so both are propagated and saved as one.
      const fill = currentSectionLabeler?.getFillingVoxelBuffer2D(activeTool);
      if (fill != null && !fill.isEmpty()) {
        brushStroke.driver.fill(maskShapeFromVoxelBuffer2D(fill, startEditingAction.planeId));
      }
      // Pointer-up: mag propagation runs once over the coalesced write set.
      const { voxels, bucketDiffs } = brushStroke.driver.finish();
      // Only a stroke that wrote something counts, so that the "no voxels
      // were changed" hint below still fires when overwrite-empty skipped all.
      if (voxels > 0) wroteVoxelsBox.value = true;
      yield* call(
        pushPartialBucketUpdates,
        brushStroke.saveMode,
        bucketDiffs,
        brushStroke.cube,
        volumeTracing.tracingId,
        brushStroke.runAxis,
      );
    }
    // For the trace tool: fills the area enclosed by the stroke, within the
    // same undo step. For every tool, including the brush: registers the stroke
    // for volume interpolation.
    yield* call(
      finishSectionLabeler,
      currentSectionLabeler,
      activeTool,
      contourTracingMode,
      overwriteMode,
      labeledZoomStep,
      wroteVoxelsBox,
    );
    // Update the position of the current segment to the last position of the most recent annotation stroke.
    yield* put(
      updateSegmentAction(
        activeCellId,
        {
          anchorPosition: lastPosition,
          additionalCoordinates: additionalCoordinates || undefined,
        },
        volumeTracing.tracingId,
      ),
    );

    yield* put(finishAnnotationStrokeAction(volumeTracing.tracingId));

    if (!wroteVoxelsBox.value) {
      const overwriteMode = yield* select((state) => state.userConfiguration.overwriteMode);
      if (!didStrokeEnterBoundingBox) {
        yield* call(
          [Toast, Toast.warning],
          "No voxels were changed, because you annotated outside of the bounding box of this volume layer.",
          { key: NO_VOXELS_CHANGED_WARNING_KEY },
        );
      } else if (overwriteMode === OverwriteModeEnum.OVERWRITE_EMPTY)
        yield* call(
          [Toast, Toast.warning],
          "No voxels were changed. You might want to change the overwrite-mode to “Overwrite everything” in the toolbar. Otherwise, only empty voxels will be changed.",
          { key: NO_VOXELS_CHANGED_WARNING_KEY },
        );
    } else {
      yield* call([Toast, Toast.close], NO_VOXELS_CHANGED_WARNING_KEY);
    }
  }
}

export function* finishSectionLabeler(
  sectionLabeler: SectionLabeler | TransformedSectionLabeler | null,
  activeTool: AnnotationTool,
  contourTracingMode: ContourMode,
  overwriteMode: OverwriteMode,
  labeledZoomStep: number,
  wroteVoxelsBox: BooleanBox,
): Saga<void> {
  if (sectionLabeler == null || sectionLabeler.isEmpty()) {
    return;
  }

  // The brush fills within its own transaction (see editVolumeLayerAsync).
  if (isVolumeDrawingTool(activeTool) && !isBrushTool(activeTool)) {
    yield* call(
      labelWithVoxelBuffer2D,
      sectionLabeler.getFillingVoxelBuffer2D(activeTool),
      contourTracingMode,
      overwriteMode,
      labeledZoomStep,
      sectionLabeler.getPlane(),
      wroteVoxelsBox,
    );
  }

  const centroid = sectionLabeler.getUnzoomedCentroid();
  if (centroid != null) {
    yield* put(registerLabelPointAction(centroid));
  }
}

function* ensureSegmentExists(
  action: AddAdHocMeshAction | AddPrecomputedMeshAction | SetActiveCellAction | ClickSegmentAction,
): Saga<void> {
  const layer = yield* select((store) =>
    getRequestedOrVisibleSegmentationLayer(store, "layerName" in action ? action.layerName : null),
  );

  if (!layer) {
    return;
  }

  const layerName = layer.name;
  const segmentId = action.segmentId;

  if (segmentId === 0n || segmentId == null) {
    return;
  }

  if (action.type === "ADD_AD_HOC_MESH" || action.type === "ADD_PRECOMPUTED_MESH") {
    const { seedPosition, seedAdditionalCoordinates } = action;
    yield* put(
      updateSegmentAction(
        segmentId,
        {
          anchorPosition: seedPosition,
          additionalCoordinates: seedAdditionalCoordinates,
        },
        layerName,
      ),
    );
  } else if (action.type === "SET_ACTIVE_CELL" || action.type === "CLICK_SEGMENT") {
    // Update the position even if the cell is already registered with a position.
    // This way the most up-to-date position of a cell is used to jump to when a
    // segment is selected in the segment list. Also, the position of the active
    // cell is used in the proofreading mode.
    const { anchorPosition, additionalCoordinates } = action;

    if (anchorPosition == null) {
      // Not all SetActiveCell actions provide a position (e.g., when simply setting the ID)
      // via the UI.
      return;
    }

    const doesSegmentExist = yield* select((state) =>
      getSegmentsForLayer(state, layerName).has(segmentId),
    );

    yield* put(
      updateSegmentAction(
        segmentId,
        {
          anchorPosition,
          additionalCoordinates: additionalCoordinates,
        },
        layerName,
        undefined,
        !doesSegmentExist,
      ),
    );

    yield* call(updateClickedSegments, action);
  }
}

function* maintainSegmentsMap(): Saga<void> {
  yield* takeEvery(
    ["ADD_AD_HOC_MESH", "ADD_PRECOMPUTED_MESH", "SET_ACTIVE_CELL", "CLICK_SEGMENT"],
    ensureSegmentExists,
  );
}

function* updateHoveredSegmentId(): Saga<void> {
  const activeViewport = yield* select((store) => store.viewModeData.plane.activeViewport);

  if (activeViewport === OrthoViews.TDView) {
    return;
  }

  const globalMousePosition = yield* select(getGlobalMousePositionFloating);

  const { mappedId: id, unmappedId } =
    globalMousePosition != null
      ? getSegmentIdsAtPosition(globalMousePosition)
      : { mappedId: 0n, unmappedId: 0n };

  const oldHoveredSegmentId = yield* select(
    (store) => store.temporaryConfiguration.hoveredSegmentId,
  );
  const oldHoveredUnmappedSegmentId = yield* select(
    (store) => store.temporaryConfiguration.hoveredUnmappedSegmentId,
  );

  if (oldHoveredSegmentId !== id) {
    yield* put(updateTemporarySettingAction("hoveredSegmentId", id));
  }
  if (oldHoveredUnmappedSegmentId !== unmappedId) {
    yield* put(updateTemporarySettingAction("hoveredUnmappedSegmentId", unmappedId));
  }
}

function* updateClickedSegments(action: ClickSegmentAction | SetActiveCellAction): Saga<void> {
  // If one or zero segments are selected, update selected segments in store
  // Otherwise, the multiselection is kept.
  const { segmentId } = action;
  const segmentationLayer = yield* call([Model, Model.getVisibleSegmentationLayer]);
  const layerName = segmentationLayer?.name;
  if (layerName == null) return;
  const clickedSegmentId = segmentId;
  const selectedSegmentsOrGroup = yield* select(
    (state) => state.localSegmentationStateByLayer[layerName]?.selectedIds,
  );
  const numberOfSelectedSegments = selectedSegmentsOrGroup.segments.length;
  if (numberOfSelectedSegments < 2) {
    yield* put(setSelectedSegmentsOrGroupAction([clickedSegmentId], null, layerName));
  }
}

function* maintainHoveredSegmentId(): Saga<void> {
  yield* takeLatest("SET_MOUSE_POSITION", updateHoveredSegmentId);
}

function* maintainContourGeometry(): Saga<void> {
  yield* take("SCENE_CONTROLLER_INITIALIZED");
  const SceneController = yield* call(getSceneController);
  const { contour } = SceneController;

  while (true) {
    yield* take(["ADD_TO_CONTOUR_LIST", "RESET_CONTOUR"]);
    const isTraceToolActive = yield* select((state) => isTraceTool(state.uiInformation.activeTool));
    const volumeTracing = yield* select(getActiveSegmentationTracing);

    if (!volumeTracing || !isTraceToolActive) {
      continue;
    }

    const { contourList, contourTracingMode } = yield* select(
      (state) => state.localSegmentationStateByLayer[volumeTracing.tracingId],
    );
    // Update meshes according to the new contourList
    contour.reset();
    contour.color =
      contourTracingMode === ContourModeEnum.DELETE ? CONTOUR_COLOR_DELETE : CONTOUR_COLOR_NORMAL;
    contourList.forEach((p) => {
      contour.addEdgePoint(p);
    });
  }
}

function* maintainVolumeTransactionEnds(): Saga<void> {
  // When FINISH_ANNOTATION_STROKE is dispatched, the current volume
  // transaction has ended. All following UI actions which
  // mutate buckets should operate on a fresh `bucketsAlreadyInUndoState` set.
  // Therefore, `markVolumeTransactionEnd` should be called immediately
  // when FINISH_ANNOTATION_STROKE is dispatched. There should be no waiting
  // on other operations (such as pending compressions) as it has been the case
  // before. Otherwise, different undo states would "bleed" into each other.
  yield* takeEvery("FINISH_ANNOTATION_STROKE", markVolumeTransactionEnd);
}

function* ensureValidBrushSize(): Saga<void> {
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

function* saveWholeBucketsBeforeLiveCollaboration(): Saga<void> {
  // In live collaboration, volume edits are saved as partial bucket updates (see
  // getVolumeSaveMode). Whole buckets still waiting in a push queue would be saved
  // after such updates and overwrite them, so they are saved first, while the
  // operation context blocks further edits.
  function* saveWholeBuckets(action: SetCollaborationModeAction): Saga<void> {
    if (action.collaborationMode !== "Concurrent") return;
    const arePushQueuesSaved = Object.values(Model.dataLayers ?? {}).every((layer) =>
      layer.pushQueue.stateSaved(),
    );
    if (arePushQueuesSaved) return;
    const ctx = yield* createOperationContext({
      id: "SAVE_BEFORE_LIVE_COLLABORATION",
      description: "Saving volume changes before live collaboration starts.",
      behaviorWhenDisallowed: "wait",
    });
    if (ctx == null) return;
    yield* ctx.execute(function* () {
      yield* call([Model, Model.ensureSavedState], ctx);
    });
  }
  yield* takeEvery("SET_COLLABORATION_MODE", saveWholeBuckets);
}

function* handleDeleteSegmentData(
  action: DeleteSegmentDataAction,
  ctx: OperationContext,
): Saga<void> {
  yield* put(
    pushSaveQueueTransaction([deleteSegmentDataVolumeAction(action.segmentId, action.layerName)]),
  );
  yield* call([Model, Model.ensureSavedState], ctx);

  yield* call(
    [api.data, api.data.reloadBuckets],
    action.layerName,
    (bucket) => bucket.containsValue(action.segmentId),
    ctx,
  );
  if (action.callback) {
    action.callback();
  }
}

export default [
  editVolumeLayerAsync,
  floodFill,
  watchVolumeTracingAsync,
  maintainSegmentsMap,
  maintainHoveredSegmentId,
  listenToMinCut,
  listenToQuickSelect,
  maintainContourGeometry,
  maintainVolumeTransactionEnds,
  ensureValidBrushSize,
  warnAboutInvalidSegmentId,
  saveWholeBucketsBeforeLiveCollaboration,
];
