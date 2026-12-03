import type { MeshChunk, MeshLodInfo } from "admin/api/mesh";
import { getMeshFilesForDatasetLayer } from "admin/rest_api";
import Deferred from "libs/async/deferred";
import processTaskWithPool from "libs/async/task_pool";
import { mergeGeometries } from "libs/BufferGeometryUtils";
import { computeBvhAsync } from "libs/compute_bvh_async";
import { getDracoLoader } from "libs/draco";
import Toast from "libs/toast";
import sortBy from "lodash-es/sortBy";
import zip from "lodash-es/zip";
import messages from "messages";
import type { ActionPattern } from "redux-saga/effects";
import type { BufferGeometry } from "three";
import { actionChannel, all, call, put, race, take, takeEvery } from "typed-redux-saga";
import type {
  AdditionalCoordinate,
  APIDataset,
  APIMeshFileInfo,
  APISegmentationLayer,
} from "types/api_types";
import type { Vector3, Vector4 } from "viewer/constants";
import Constants, { MappingStatusEnum } from "viewer/constants";
import {
  type BufferGeometryWithInfo,
  sortByDistanceTo,
  type UnmergedBufferGeometryWithInfo,
  VertexSegmentMapping,
} from "viewer/controller/mesh_helpers";
import getSceneController from "viewer/controller/scene_controller_provider";
import { getLODIndexForTDViewTarget } from "viewer/controller/segment_lod";
import {
  getMappingInfo,
  getSegmentationLayerByName,
  getVisibleSegmentationLayer,
} from "viewer/model/accessors/dataset_accessor";
import { sortMeshFilesByPreference } from "viewer/model/accessors/mesh_file_accessor";
import {
  getEditableMappingForVolumeTracingId,
  getTracingForSegmentationLayer,
  hasEditableMapping,
  isMeshFileOfCaveMapping,
  isTracingLayerWithoutFallback,
} from "viewer/model/accessors/volumetracing_accessor";
import type { Action } from "viewer/model/actions/actions";
import {
  addPrecomputedMeshAction,
  dispatchMaybeFetchMeshFilesAsync,
  finishedLoadingMeshAction,
  type MaybeFetchMeshFilesAction,
  removeMeshAction,
  startedLoadingMeshAction,
  updateCurrentMeshFileAction,
  updateMeshFileListAction,
} from "viewer/model/actions/annotation_actions";
import type { LoadPrecomputedMeshAction } from "viewer/model/actions/segmentation_actions";
import type { Saga } from "viewer/model/sagas/effect_generators";
import { select } from "viewer/model/sagas/effect_generators";
import Store from "viewer/store";
import { getBaseSegmentationName } from "viewer/view/right_border_tabs/segments_tab/segments_view_helper";
import { ensureSceneControllerInitialized, ensureWkInitialized } from "../ready_sagas";
import { rememberChunksOfShownCaveMesh } from "../volume/proofreading/cave_mesh_reload_saga";
import { isRetiredCaveAgglomerate } from "../volume/proofreading/cave_retired_agglomerates";
import { getMeshExtraInfo } from "./ad_hoc_mesh_saga";
import { acquireMeshWorker, releaseMeshWorker } from "./common_mesh_saga";
import { GlobalMeshChunkProvider } from "./mesh_chunk_provider";
import {
  batchMeshChunksForLoading,
  getMeshChunkData,
  listMeshChunks,
} from "./mesh_chunk_provider_accessors";

const MIN_BATCH_SIZE_IN_BYTES = 2 ** 16;

// Avoid redundant fetches of mesh files for the same layer by
// storing Deferreds per layer lazily.
let fetchDeferredsPerLayer: Record<string, Deferred<Array<APIMeshFileInfo>, unknown>> = {};
function* maybeFetchMeshFiles(action: MaybeFetchMeshFilesAction): Saga<void> {
  const { segmentationLayer, dataset, mustRequest, autoActivate, callback } = action;

  // Only an segmentation | tracing layer with an existing fallback layer can have meshFiles.
  if (!segmentationLayer || isTracingLayerWithoutFallback(segmentationLayer)) {
    callback([]);
    return;
  }

  const layerName = segmentationLayer.name;

  function* maybeActivateMeshFile(availableMeshFiles: APIMeshFileInfo[]) {
    const currentMeshFile = yield* select(
      (state) => state.localSegmentationStateByLayer[layerName].currentMeshFile,
    );
    if (!currentMeshFile && availableMeshFiles.length > 0 && autoActivate) {
      const mappingInfo = yield* select((state) =>
        getMappingInfo(state.temporaryConfiguration.activeMappingByLayer, layerName),
      );
      // A mapping that is still being activated is already taken into account.
      const activeMappingName =
        mappingInfo.mappingStatus !== MappingStatusEnum.DISABLED
          ? (mappingInfo.mappingName ?? null)
          : null;
      const isEditableMappingActive = yield* select((state) =>
        hasEditableMapping(state, layerName),
      );
      const [preferredMeshFile] = sortMeshFilesByPreference(
        availableMeshFiles,
        activeMappingName,
        isEditableMappingActive,
      );
      yield* put(updateCurrentMeshFileAction(layerName, preferredMeshFile.name));
    }
  }

  // If a deferred already exists (and mustRequest is not true), the deferred
  // can be awaited (regardless of whether it's finished or not) and its
  // content used to call the callback.
  if (fetchDeferredsPerLayer[layerName] && !mustRequest) {
    const availableMeshFiles = yield* call(() => fetchDeferredsPerLayer[layerName].promise());
    yield* maybeActivateMeshFile(availableMeshFiles);
    callback(availableMeshFiles);
    return;
  }
  // A request has to be made (either because none was made before or because
  // it is enforced by mustRequest).
  // If mustRequest is true and an old deferred exists, a new deferred will be created which
  // replaces the old one (old references to the first Deferred will still
  // work and will be resolved by the corresponding saga execution).
  const deferred = new Deferred<Array<APIMeshFileInfo>, unknown>();
  fetchDeferredsPerLayer[layerName] = deferred;
  if (mustRequest) {
    // The mesh files of this layer might have been recomputed, so their cached chunks can't be
    // trusted anymore.
    GlobalMeshChunkProvider.clearForLayer({
      dataStoreUrl: dataset.dataStore.url,
      datasetId: dataset.id,
      layerName: getBaseSegmentationName(segmentationLayer),
    });
  }

  const availableMeshFilesResult = yield* call(
    getMeshFilesForDatasetLayer,
    dataset.dataStore.url,
    dataset,
    getBaseSegmentationName(segmentationLayer),
  );
  if (!availableMeshFilesResult.ok) {
    // The user was already notified by the api function. Don't cache the failed request
    // so that the next request can try again. Everybody waiting for the deferred gets an
    // empty list.
    if (fetchDeferredsPerLayer[layerName] === deferred) {
      delete fetchDeferredsPerLayer[layerName];
    }
    deferred.resolve([]);
    callback([]);
    return;
  }
  const availableMeshFiles = availableMeshFilesResult.value;
  yield* put(updateMeshFileListAction(layerName, availableMeshFiles));
  deferred.resolve(availableMeshFiles);

  yield* maybeActivateMeshFile(availableMeshFiles);

  callback(availableMeshFiles);
}

function* loadPrecomputedMesh(action: LoadPrecomputedMeshAction) {
  const {
    segmentId,
    seedPosition,
    seedAdditionalCoordinates,
    meshFileName,
    layerName,
    opacity,
    isVisible,
  } = action;
  const layer = yield* select((state) =>
    layerName != null
      ? getSegmentationLayerByName(state.dataset, layerName)
      : getVisibleSegmentationLayer(state),
  );
  if (layer == null) return;

  // Remove older mesh instance if it exists already.
  yield* put(removeMeshAction(layer.name, action.segmentId));

  // If a REMOVE_MESH action is dispatched and consumed
  // here before loadPrecomputedMeshForSegmentId is finished, the latter saga
  // should be canceled automatically to avoid populating mesh data even though
  // the mesh was removed. This is accomplished by redux-saga's race effect.
  console.log("Start loading mesh for", segmentId);
  const { cancel } = yield* race({
    loadPrecomputedMeshForSegmentId: call(
      loadPrecomputedMeshForSegmentId,
      segmentId,
      seedPosition,
      seedAdditionalCoordinates,
      meshFileName,
      layer,
      opacity,
      isVisible,
    ),
    cancel: take(
      ((otherAction: Action) =>
        otherAction.type === "REMOVE_MESH" &&
        otherAction.segmentId === segmentId &&
        otherAction.layerName === layer.name) as ActionPattern,
    ),
  });
  if (cancel) {
    console.log("cancelled loading mesh for", segmentId);
  } else {
    console.log("Finished loading mesh for", segmentId);
  }
}

type ChunksMap = Record<number, Vector3[] | MeshChunk[] | null | undefined>;

function* loadPrecomputedMeshForSegmentId(
  segmentId: bigint,
  seedPosition: Vector3,
  seedAdditionalCoordinates: AdditionalCoordinate[] | undefined | null,
  meshFileName: string,
  segmentationLayer: APISegmentationLayer,
  opacity: number | undefined,
  isVisible: boolean | undefined,
): Saga<void> {
  const layerName = segmentationLayer.name;
  if (isRetiredCaveAgglomerate(layerName, segmentId)) {
    return;
  }
  const annotationVersion = yield* select((state) => state.annotation.version);
  const mappingName = yield* call(getMappingName, segmentationLayer);
  yield* put(
    addPrecomputedMeshAction(
      layerName,
      segmentId,
      seedPosition,
      seedAdditionalCoordinates,
      meshFileName,
      mappingName,
      opacity,
      isVisible,
    ),
  );
  yield* put(startedLoadingMeshAction(layerName, segmentId));
  const dataset = yield* select((state) => state.dataset);
  const additionalCoordinates = yield* select((state) => state.flycam.additionalCoordinates);

  const availableMeshFiles = yield* call(
    dispatchMaybeFetchMeshFilesAsync,
    Store.dispatch,
    segmentationLayer,
    dataset,
    false,
    false,
  );

  const meshFile = availableMeshFiles.find((file) => file.name === meshFileName);
  if (!meshFile) {
    Toast.error("Could not load mesh, since the requested mesh file was not found.");
    return;
  }
  if (segmentId === 0n) {
    Toast.error("Could not load mesh, since the clicked segment ID is 0.");
    return;
  }

  // Only proofreading changes agglomerates and thus requires reloading their meshes. Other meshes
  // are rarely reloaded, so caching their chunks would only cost memory. Meshes loaded before the
  // first proofreading action, which creates the editable mapping, are not cached either. A CAVE
  // graph is proofread without an editable mapping, and its meshes are reloaded after every edit
  // (by anyone), while CAVE builds the meshes of the new pieces.
  const shouldUseMeshChunkCache = yield* select(
    (state) =>
      getEditableMappingForVolumeTracingId(state, segmentationLayer.tracingId) != null ||
      isMeshFileOfCaveMapping(state, layerName, meshFile),
  );

  // Limit the number of segments that are meshed at the same time. This way,
  // the first meshes are fully visible earlier and the memory pressure of
  // in-flight chunk buffers stays bounded. Note that the loading state for
  // this segment was already set above so that the UI reflects the pending load.
  yield call(acquireMeshWorker);
  try {
    let availableChunksMap: ChunksMap = {};
    let chunkScale: Vector3 | null = null;
    let loadingOrder: number[] | null = null;
    let lods: MeshLodInfo[] | null = null;
    try {
      const chunkDescriptors = yield* call(
        _getChunkLoadingDescriptors,
        segmentId,
        dataset,
        segmentationLayer,
        meshFile,
        annotationVersion,
        shouldUseMeshChunkCache,
      );
      lods = chunkDescriptors.segmentInfo.lods;
      availableChunksMap = chunkDescriptors.availableChunksMap;
      chunkScale = chunkDescriptors.segmentInfo.chunkScale;
      loadingOrder = chunkDescriptors.loadingOrder;
    } catch (exception) {
      Toast.warning(messages["tracing.mesh_listing_failed"](segmentId));
      console.warn(
        `Mesh chunks for segment ${segmentId} couldn't be loaded due to`,
        exception,
        "\nOne possible explanation could be that the segment was not included in the mesh file because it's smaller than the dust threshold that was specified for the mesh computation.",
      );
      yield* put(finishedLoadingMeshAction(layerName, segmentId));
      yield* put(removeMeshAction(layerName, segmentId));
      return;
    }

    for (const lod of loadingOrder) {
      yield* call(
        loadPrecomputedMeshesInChunksForLod,
        dataset,
        layerName,
        meshFile,
        segmentationLayer,
        segmentId,
        seedPosition,
        availableChunksMap,
        lod,
        (lod: number) => extractScaleFromMatrix(lods[lod].transform),
        chunkScale,
        additionalCoordinates,
        opacity,
        shouldUseMeshChunkCache,
      );
    }
  } finally {
    // Also release worker token even when cancelled by a REMOVE_MESH
    // action (see loadPrecomputedMesh).
    yield* call(releaseMeshWorker);
  }

  yield* put(finishedLoadingMeshAction(layerName, segmentId));
}

function* getMappingName(segmentationLayer: APISegmentationLayer) {
  const meshExtraInfo = yield* call(getMeshExtraInfo, segmentationLayer.name, null);
  const editableMapping = yield* select((state) =>
    getEditableMappingForVolumeTracingId(state, segmentationLayer.tracingId),
  );

  // meshExtraInfo.mappingName contains the currently active mapping
  // (can be the id of an editable mapping). However, we always need to
  // use the mapping name of the on-disk mapping.
  return editableMapping != null ? editableMapping.baseMappingName : meshExtraInfo.mappingName;
}

function* _getChunkLoadingDescriptors(
  segmentId: bigint,
  dataset: APIDataset,
  segmentationLayer: APISegmentationLayer,
  meshFile: APIMeshFileInfo,
  annotationVersion: number,
  shouldUseMeshChunkCache: boolean,
) {
  const availableChunksMap: ChunksMap = {};
  let loadingOrder: number[] = [];

  const version = meshFile.formatVersion;

  const editableMapping = yield* select((state) =>
    getEditableMappingForVolumeTracingId(state, segmentationLayer.tracingId),
  );
  const tracing = yield* select((state) =>
    getTracingForSegmentationLayer(state, segmentationLayer),
  );
  const mappingName = yield* call(getMappingName, segmentationLayer);

  if (version < 3) {
    console.warn("The active mesh file uses a version lower than 3, which is not supported");
  }

  // mappingName only exists for versions >= 3
  if (meshFile.mappingName != null && meshFile.mappingName !== mappingName) {
    throw Error(
      `Trying to use a mesh file that was computed for mapping ${meshFile.mappingName} for a requested mapping of ${mappingName}.`,
    );
  }

  const tracingStoreUrl = yield* select((state) => state.annotation.tracingStore.url);
  const isCaveMeshFile = yield* select((state) =>
    isMeshFileOfCaveMapping(state, segmentationLayer.name, meshFile),
  );
  const segmentInfo = yield* call(
    listMeshChunks,
    {
      dataStoreUrl: dataset.dataStore.url,
      datasetId: dataset.id,
      layerName: getBaseSegmentationName(segmentationLayer),
      meshFile,
      segmentId,
      // The back-end should only receive a non-null mapping name,
      // if it should perform extra (reverse) look ups to compute a mesh
      // with a specific mapping from a mesh file that was computed
      // without a mapping.
      targetMappingName: meshFile.mappingName == null ? mappingName : null,
      editableMapping:
        editableMapping != null && tracing
          ? { tracingStoreUrl, tracingId: tracing.tracingId }
          : null,
      annotationVersion,
    },
    shouldUseMeshChunkCache,
  );
  if (isCaveMeshFile) {
    // CAVE may still be building this mesh, see reloadMeshWhileCaveBuildsIt.
    rememberChunksOfShownCaveMesh(segmentationLayer.name, segmentId, segmentInfo);
  }
  segmentInfo.lods.forEach((meshLodInfo, lodIndex) => {
    availableChunksMap[lodIndex] = meshLodInfo?.chunks;
    loadingOrder.push(lodIndex);
    meshLodInfo.transform;
  });
  // The LOD that is shown for a segment depends on its distance to the camera, which
  // isn't known before its chunks are loaded. Approximate it with the LOD at the depth
  // of the 3D viewport's orbit target and load the chunks closest to that LOD first.
  const currentLODIndex = yield* call(getLODIndexForTDViewTarget, Math.max(...loadingOrder));
  loadingOrder.sort((a, b) => Math.abs(a - currentLODIndex) - Math.abs(b - currentLODIndex));

  return {
    availableChunksMap,
    loadingOrder,
    segmentInfo,
  };
}
function extractScaleFromMatrix(transform: [Vector4, Vector4, Vector4]): Vector3 {
  return [transform[0][0], transform[1][1], transform[2][2]];
}

// This runs twice. Once for all cached chunks and once for all needing loading. This helper surrounds
//  processTasksAndReturnError with a try/catch to prevent it from cancelling the other running task pool upon throwing.
function* processTasksAndReturnError(tasks: Array<() => Saga<void>>): Saga<unknown> {
  try {
    yield* call(processTaskWithPool, tasks, Constants.PARALLEL_PRECOMPUTED_MESH_LOADING_COUNT);
    return null;
  } catch (error) {
    return error;
  }
}

// Everything besides the geometry that is needed to add a mesh of one lod of a segment to the scene.
type MeshSceneParams = {
  segmentId: bigint;
  scale: Vector3 | null;
  lod: number;
  layerName: string;
  additionalCoordinates: AdditionalCoordinate[] | null;
  opacity: number | undefined;
};

function* addGeometryToScene(
  sceneParams: MeshSceneParams,
  geometry: BufferGeometry,
  isMerged: boolean,
): Saga<void> {
  const { segmentMeshController } = getSceneController();
  const { segmentId, scale, lod, layerName, additionalCoordinates, opacity } = sceneParams;
  yield* call(
    {
      context: segmentMeshController,
      fn: segmentMeshController.addMeshFromGeometry,
    },
    geometry,
    segmentId,
    scale,
    lod,
    layerName,
    additionalCoordinates,
    opacity,
    isMerged,
  );
}

// Decodes the Draco data of the chunks and moves each geometry to the position of its chunk.
// dataForChunks[i] holds the data of chunks[i]. Chunks that fail to decode are left out of the
// geometries and reported in errors.
function* decodeChunks(
  chunks: MeshChunk[],
  dataForChunks: Array<ArrayBuffer | undefined>,
  chunkScale: Vector3 | null,
): Saga<{
  geometries: UnmergedBufferGeometryWithInfo[];
  errors: Array<{ error: unknown; chunk: MeshChunk | undefined }>;
}> {
  const loader = getDracoLoader();
  const geometries: UnmergedBufferGeometryWithInfo[] = [];
  const errors: Array<{ error: unknown; chunk: MeshChunk | undefined }> = [];

  for (const [chunk, data] of zip(chunks, dataForChunks)) {
    try {
      if (chunk == null || data == null) {
        throw new Error("Unexpected null value.");
      }
      const position = chunk.position;
      const bufferGeometry = (yield* call(
        loader.decodeDracoFileAsync,
        data,
      )) as UnmergedBufferGeometryWithInfo;
      bufferGeometry.unmappedSegmentId = chunk.unmappedSegmentId;
      if (chunkScale != null) {
        bufferGeometry.scale(...chunkScale);
      }

      bufferGeometry.translate(position[0], position[1], position[2]);
      // Compute vertex normals to achieve smooth shading. We do this here
      // within the chunk-specific code (instead of after all chunks are merged)
      // to distribute the workload a bit over time.
      bufferGeometry.computeVertexNormals();

      geometries.push(bufferGeometry);
    } catch (error) {
      errors.push({ error, chunk });
    }
  }
  return { geometries, errors };
}

// Merges the chunk geometries of a segment into one geometry, which also knows which vertices
// belong to which unmapped segment. Returns null if there are no geometries or if merging fails.
function* mergeChunkGeometries(
  chunkGeometries: UnmergedBufferGeometryWithInfo[],
  segmentId: bigint,
): Saga<BufferGeometryWithInfo | null> {
  // mergeGeometries will crash if the array is empty. Even if it's not empty,
  // the function might return null or throw (e.g., when the necessary buffers
  // cannot be allocated because of memory pressure).
  if (chunkGeometries.length === 0) {
    return null;
  }
  const sortedGeometries = sortBy(chunkGeometries, (geometry) => geometry.unmappedSegmentId);
  let mergedGeometry: BufferGeometryWithInfo | null = null;
  try {
    mergedGeometry = mergeGeometries(sortedGeometries, false) as BufferGeometryWithInfo | null;
    if (mergedGeometry != null) {
      mergedGeometry.vertexSegmentMapping = new VertexSegmentMapping(sortedGeometries);
      mergedGeometry.boundsTree = yield* call(computeBvhAsync, mergedGeometry);
    }
  } catch (exception) {
    mergedGeometry?.dispose();
    mergedGeometry = null;
    console.error(`Failed to merge mesh chunks for segment ${segmentId}:`, exception);
  }
  return mergedGeometry;
}

// Features that require the merged geometry (e.g., highlighting of unmapped segments during
// proofreading) won't work for a mesh that is shown in parts.
function warnAboutUnmergedMesh(segmentId: bigint, hasChunks: boolean): void {
  if (hasChunks) {
    Toast.error(
      `The mesh chunks of segment ${segmentId} could not be merged. The mesh is shown in parts, so some features like highlighting segments in the mesh won't work for it. This might be due to not having enough RAM. Consider reloading.`,
    );
  }
  console.warn(
    `Falling back to the unmerged mesh chunks for segment ${segmentId}. See errors above for details.`,
  );
}

// Returns null if the geometries can't be merged, e.g., because the merged buffers can't be
// allocated.
function mergeGeometriesOrNull(geometries: BufferGeometry[]): BufferGeometry | null {
  try {
    return mergeGeometries(geometries, false);
  } catch (exception) {
    console.warn("Could not merge mesh chunks:", exception);
    return null;
  }
}

function* loadPrecomputedMeshesInChunksForLod(
  dataset: APIDataset,
  layerName: string,
  meshFile: APIMeshFileInfo,
  segmentationLayer: APISegmentationLayer,
  segmentId: bigint,
  seedPosition: Vector3,
  availableChunksMap: ChunksMap,
  lod: number,
  getGlobalScale: (lod: number) => Vector3 | null,
  chunkScale: Vector3 | null,
  additionalCoordinates: AdditionalCoordinate[] | null,
  opacity: number | undefined,
  shouldUseMeshChunkCache: boolean,
) {
  if (availableChunksMap[lod] == null) {
    return;
  }
  const availableChunks = availableChunksMap[lod];
  const meshFileLocation = {
    dataStoreUrl: dataset.dataStore.url,
    datasetId: dataset.id,
    layerName: getBaseSegmentationName(segmentationLayer),
    meshFileName: meshFile.name,
  };
  const sceneParams: MeshSceneParams = {
    segmentId,
    // Apply the scale from the segment info, which includes dataset scale and mag
    scale: getGlobalScale(lod),
    lod,
    layerName,
    additionalCoordinates,
    opacity,
  };
  // Sort the chunks by distance to the seedPosition, so that the mesh loads from the inside out
  const sortedAvailableChunks = sortByDistanceTo(availableChunks, seedPosition);

  const { cachedBatches, missingBatches } = batchMeshChunksForLoading(
    meshFileLocation,
    sortedAvailableChunks as MeshChunk[],
    MIN_BATCH_SIZE_IN_BYTES,
    shouldUseMeshChunkCache,
  );

  const allChunkGeometries: UnmergedBufferGeometryWithInfo[] = [];
  const cachedChunkGeometries: UnmergedBufferGeometryWithInfo[] = [];
  // Chunks that aren't shown by an intermediate mesh (see below). Only these need to be added to
  // the scene if the final merge fails.
  const chunkGeometriesWithoutIntermediateMesh: UnmergedBufferGeometryWithInfo[] = [];

  // Shows chunks before the whole mesh is merged. They are merged into one mesh first, because
  // rendering one mesh per chunk is slow for meshes with thousands of chunks. The intermediate
  // meshes are replaced by the merged mesh at the end.
  function* addIntermediateMesh(geometries: UnmergedBufferGeometryWithInfo[]): Saga<void> {
    if (geometries.length === 0) {
      return;
    }
    const geometry = mergeGeometriesOrNull(geometries);
    if (geometry != null) {
      yield* call(addGeometryToScene, sceneParams, geometry, false);
    } else {
      chunkGeometriesWithoutIntermediateMesh.push(...geometries);
    }
  }

  // A batch of chunks from the back-end is shown as soon as it is decoded. Cached chunks are
  // decoded within a fraction of a second, so they are collected and shown together, see below.
  function* onBatchDecoded(
    geometries: UnmergedBufferGeometryWithInfo[],
    isCached: boolean,
  ): Saga<void> {
    if (isCached) {
      cachedChunkGeometries.push(...geometries);
    } else {
      yield* call(addIntermediateMesh, geometries);
    }
  }

  const createLoadTask = (chunks: MeshChunk[], isCached: boolean) =>
    function* loadChunks(): Saga<void> {
      const dataForChunks = yield* call(
        getMeshChunkData,
        meshFileLocation,
        segmentId,
        chunks,
        shouldUseMeshChunkCache,
      );
      const { geometries, errors } = yield* call(decodeChunks, chunks, dataForChunks, chunkScale);
      allChunkGeometries.push(...geometries);
      yield* call(onBatchDecoded, geometries, isCached);

      if (errors.length > 0) {
        console.warn("Errors occurred while decoding mesh chunks:", errors);
        // Use first error as representative
        throw errors[0].error;
      }
    };

  // Split batches that operate on cached chunks and those on non-cached chunks to separate worker pools.
  // This makes the cached mesh chunks appear faster in the UI as they don't need to wait for request responses.
  function* loadCachedBatches(): Saga<unknown> {
    const error = yield* call(
      processTasksAndReturnError,
      cachedBatches.map((chunks) => createLoadTask(chunks, true)),
    );
    // If all chunks are cached, the merged mesh follows right away, so an intermediate mesh would
    // only be shown for a moment. Not rendering it saves some workload. Thus, the merged mesh is shown faster.
    if (missingBatches.length > 0) {
      yield* call(addIntermediateMesh, cachedChunkGeometries);
    } else {
      chunkGeometriesWithoutIntermediateMesh.push(...cachedChunkGeometries);
    }
    return error;
  }

  function* loadBatchesFromBackend(): Saga<unknown> {
    return yield* call(
      processTasksAndReturnError,
      missingBatches.map((chunks) => createLoadTask(chunks, false)),
    );
  }

  const errors = yield* all([call(loadBatchesFromBackend), call(loadCachedBatches)]);
  const error = errors.find((errorOfPool) => errorOfPool != null);
  if (error != null) {
    Toast.warning(`Some mesh chunks could not be loaded for segment ${segmentId}.`);
    console.error(error);
  }

  const mergedGeometry = yield* call(mergeChunkGeometries, allChunkGeometries, segmentId);
  if (mergedGeometry == null) {
    // Don't fail hard. Instead, keep the intermediate meshes and show the remaining chunks as
    // separate meshes so that the mesh is still rendered.
    warnAboutUnmergedMesh(segmentId, allChunkGeometries.length > 0);
    for (const geometry of chunkGeometriesWithoutIntermediateMesh) {
      yield* call(addGeometryToScene, sceneParams, geometry, false);
    }
    return;
  }

  // Replace the intermediate meshes (see above) with the merged mesh.
  const { segmentMeshController } = getSceneController();
  yield* call(
    {
      context: segmentMeshController,
      fn: segmentMeshController.removeMeshById,
    },
    segmentId,
    layerName,
    { lod },
  );
  yield* call(addGeometryToScene, sceneParams, mergedGeometry, true);
}

export default function* precomputedMeshSaga(): Saga<void> {
  // Buffer actions since they might be dispatched before WK_INITIALIZED
  fetchDeferredsPerLayer = {};
  const maybeFetchMeshFilesActionChannel = yield* actionChannel("MAYBE_FETCH_MESH_FILES");
  const loadPrecomputedMeshActionChannel = yield* actionChannel("LOAD_PRECOMPUTED_MESH_ACTION");

  yield* call(ensureSceneControllerInitialized);
  yield* call(ensureWkInitialized);
  yield* takeEvery(maybeFetchMeshFilesActionChannel, maybeFetchMeshFiles);
  yield* takeEvery(loadPrecomputedMeshActionChannel, loadPrecomputedMesh);
}
