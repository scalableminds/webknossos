import { V3 } from "libs/mjs";
import { call, put } from "typed-redux-saga";
import type { BoundingBoxObject } from "types/bounding_box";
import {
  type ContourMode,
  ContourModeEnum,
  type OrthoView,
  type OverwriteMode,
  OverwriteModeEnum,
  type Vector3,
} from "viewer/constants";
import {
  isConcurrentCollaborationMode,
  mayEditAnnotation,
} from "viewer/model/accessors/annotation_accessor";
import { getLayerByName } from "viewer/model/accessors/dataset_accessor";
import {
  getTransformedDatasetBoundingBox,
  getTransformsForLayer,
} from "viewer/model/accessors/dataset_layer_transformation_accessor";
import { enforceActiveVolumeTracing } from "viewer/model/accessors/volumetracing_accessor";
import {
  type PushSaveQueueTransaction,
  pushSaveQueueTransaction,
} from "viewer/model/actions/save_actions";
import BoundingBox from "viewer/model/bucket_data_handling/bounding_box";
import type DataCube from "viewer/model/bucket_data_handling/data_cube";
import { createSendBucketInfo } from "viewer/model/bucket_data_handling/wkstore_adapter";
import Dimensions from "viewer/model/dimensions";
import type { Saga } from "viewer/model/sagas/effect_generators";
import { select } from "viewer/model/sagas/effect_generators";
import { getHalfViewportExtentsInVx } from "viewer/model/sagas/saga_selectors";
import {
  type UpdateBucketPartialUpdateAction,
  updateBucketPartial,
} from "viewer/model/sagas/volume/update_actions";
import {
  type BucketDiff,
  encodeBucketDiffBase64,
  runAxisForPlane,
} from "viewer/model/volumetracing/core/bucket_diff";
import type { RunAxis } from "viewer/model/volumetracing/core/bucket_voxel_mask";
import { maskShapeFromVoxelBuffer2D } from "viewer/model/volumetracing/integration/fill_mask";
import { runMaskEdit } from "viewer/model/volumetracing/integration/mask_driver";
import type { SaveMode } from "viewer/model/volumetracing/integration/tool_driver_types";
import type SectionLabeler from "viewer/model/volumetracing/legacy/section_labeling";
import {
  TransformedSectionLabeler,
  type VoxelBuffer2D,
} from "viewer/model/volumetracing/legacy/section_labeling";
import { Model } from "viewer/singletons";
import type { VolumeTracing, WebknossosState } from "viewer/store";

export type BooleanBox = {
  value: boolean;
};

/**
 * In live collaboration, volume edits are saved as partial bucket updates, so that
 * they don't overwrite concurrent edits of the same buckets by others. Otherwise,
 * the touched buckets are saved whole, which keeps undo/redo possible.
 */
export function getVolumeSaveModeForState(state: WebknossosState): SaveMode {
  return isConcurrentCollaborationMode(state) ? "partialUpdates" : "fullBuckets";
}

export function* getVolumeSaveMode(): Saga<SaveMode> {
  return yield* select(getVolumeSaveModeForState);
}

/**
 * Commits an edit: the save queue transaction that saves its committed bucket diffs as
 * partial bucket updates, or null if there is nothing to save. The journal records the diffs
 * as the transaction's unsaved edit (see VolumeJournal.commitOpenWrites). The transaction must be
 * pushed to the save queue right away: each update counts as unsaved for its bucket (see
 * DataBucket.partialUpdateState.unsavedCount) until its save is acknowledged.
 */
export function createPartialBucketUpdatesTransaction(
  bucketDiffs: BucketDiff[],
  cube: DataCube,
  tracingId: string,
  runAxis: RunAxis,
): PushSaveQueueTransaction | null {
  // Diffs can address buckets the layer doesn't have: outside of its bounding box,
  // or in a mag that is missing between two existing ones (mag propagation passes
  // through it). Their writes were skipped, so they are not sent.
  // The core's BucketAddress is structurally the viewer's, additional
  // coordinates included, so it goes into createSendBucketInfo as-is.
  const diffsInLayer = bucketDiffs.filter((diff) => cube.isBucketWithinLayer(diff.address));
  if (diffsInLayer.length === 0) {
    cube.getJournalIfExists()?.cancelOpenWrites();
    return null;
  }
  const updates: UpdateBucketPartialUpdateAction[] = diffsInLayer.map((diff) => {
    const bucket = cube.getBucket(diff.address);
    if (bucket.type === "data") bucket.partialUpdateState.unsavedCount++;
    return updateBucketPartial(
      createSendBucketInfo(diff.address, cube.magInfo),
      encodeBucketDiffBase64(diff, runAxis),
      tracingId,
    );
  });
  const transaction = pushSaveQueueTransaction(updates);
  cube.getJournal().commitOpenWrites(transaction.transactionId, diffsInLayer);
  return transaction;
}

/** Sends an edit's committed bucket diffs as partial bucket updates, if it is saved that way. */
export function* pushPartialBucketUpdates(
  saveMode: SaveMode,
  bucketDiffs: BucketDiff[],
  cube: DataCube,
  tracingId: string,
  runAxis: RunAxis,
): Saga<void> {
  if (saveMode !== "partialUpdates") return;
  const transaction = createPartialBucketUpdatesTransaction(bucketDiffs, cube, tracingId, runAxis);
  if (transaction != null) yield* put(transaction);
}

export function* getBoundingBoxForViewport(
  position: Vector3,
  currentViewport: OrthoView,
): Saga<BoundingBox> {
  const [halfViewportExtentX, halfViewportExtentY] = yield* call(
    getHalfViewportExtentsInVx,
    currentViewport,
  );

  const currentViewportBounding = {
    min: V3.sub(
      position,
      Dimensions.transDim([halfViewportExtentX, halfViewportExtentY, 0], currentViewport),
    ),
    max: V3.add(
      position,
      Dimensions.transDim([halfViewportExtentX, halfViewportExtentY, 1], currentViewport),
    ),
  };

  const datasetBoundingBox = yield* select((state) =>
    getTransformedDatasetBoundingBox(
      state.dataset,
      state.datasetConfiguration.nativelyRenderedLayerName,
    ),
  );
  return new BoundingBox(currentViewportBounding).intersectedWith(datasetBoundingBox);
}

export function getBoundingBoxInMag1(boudingBox: BoundingBoxObject, magOfBB: Vector3) {
  return {
    topLeft: [
      boudingBox.topLeft[0] * magOfBB[0],
      boudingBox.topLeft[1] * magOfBB[1],
      boudingBox.topLeft[2] * magOfBB[2],
    ] as Vector3,
    width: boudingBox.width * magOfBB[0],
    height: boudingBox.height * magOfBB[1],
    depth: boudingBox.depth * magOfBB[2],
  };
}

/**
 * Labels the voxels set in a 2D buffer in the plane of the given viewport with the
 * active segment, or erases them, as one transaction (see mask_driver.ts).
 */
export function* labelWithVoxelBuffer2D(
  voxelBuffer: VoxelBuffer2D,
  contourTracingMode: ContourMode,
  overwriteMode: OverwriteMode,
  labeledZoomStep: number,
  viewport: OrthoView,
  wroteVoxelsBox?: BooleanBox,
): Saga<void> {
  const allowUpdate = yield* select(mayEditAnnotation);
  const additionalCoordinates = yield* select((state) => state.flycam.additionalCoordinates);
  if (!allowUpdate) return;
  if (voxelBuffer.isEmpty()) return;
  const volumeTracing = yield* select(enforceActiveVolumeTracing);
  const { activeCellId } = volumeTracing;
  const { cube } = yield* call([Model, Model.getSegmentationTracingLayer], volumeTracing.tracingId);
  const isDeleting = contourTracingMode === ContourModeEnum.DELETE;
  const saveMode = yield* call(getVolumeSaveMode);
  const { voxels, bucketDiffs } = runMaskEdit(
    {
      cube,
      magIndex: labeledZoomStep,
      segmentId: isDeleting ? 0n : activeCellId,
      additionalCoordinates: additionalCoordinates ?? null,
      overwriteMode:
        overwriteMode === OverwriteModeEnum.OVERWRITE_EMPTY
          ? "overwrite-empty-only"
          : "overwrite-all",
      // Under overwrite-empty, painting only writes over background, and erasing
      // only removes the active segment.
      overwritableValue: isDeleting ? activeCellId : 0n,
      saveMode,
    },
    maskShapeFromVoxelBuffer2D(voxelBuffer, viewport),
    "voxelBuffer2D",
  );
  // In the run order in which the viewport's slice is contiguous.
  yield* call(
    pushPartialBucketUpdates,
    saveMode,
    bucketDiffs,
    cube,
    volumeTracing.tracingId,
    runAxisForPlane(viewport),
  );

  if (wroteVoxelsBox != null) {
    wroteVoxelsBox.value = voxels > 0 || wroteVoxelsBox.value;
  }
}

export function* createSectionLabeler(
  volumeTracing: VolumeTracing,
  planeId: OrthoView,
  labeledMags: Vector3,
  getThirdDimValue: (thirdDim: number) => number,
): Saga<SectionLabeler | TransformedSectionLabeler> {
  const dataset = yield* select((state) => state.dataset);
  const datasetConfiguration = yield* select((state) => state.datasetConfiguration);

  const { nativelyRenderedLayerName } = datasetConfiguration;
  const layer = getLayerByName(dataset, volumeTracing.tracingId);
  const segmentationTransforms = getTransformsForLayer(dataset, layer, nativelyRenderedLayerName);

  return new TransformedSectionLabeler(
    volumeTracing.tracingId,
    planeId,
    getThirdDimValue,
    labeledMags,
    segmentationTransforms,
  );
}
