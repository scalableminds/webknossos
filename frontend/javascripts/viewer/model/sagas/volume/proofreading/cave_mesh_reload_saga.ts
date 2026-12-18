import type { MeshSegmentInfo } from "admin/api/mesh";
import { call, delay, put } from "typed-redux-saga";
import { getLayerByName } from "viewer/model/accessors/dataset_accessor";
import { getMeshInfoForSegment } from "viewer/model/accessors/volumetracing_accessor";
import { refreshMeshAction } from "viewer/model/actions/annotation_actions";
import type { Saga } from "viewer/model/sagas/effect_generators";
import { select } from "viewer/model/sagas/effect_generators";
import { listMeshChunks } from "viewer/model/sagas/meshes/mesh_chunk_provider_accessors";
import type { WebknossosState } from "viewer/store";
import { getBaseSegmentationName } from "viewer/view/right_border_tabs/segments_tab/segments_view_helper";
import { isRetiredCaveAgglomerate } from "./cave_retired_agglomerates";

// About 8.5 minutes in total. Neuroglancer waits the same way after its own edits, for up to 10 minutes.
const RELOAD_WAITS_IN_SECONDS = [2, 4, 8, 16, 32, 64, 128, 256];

// The chunk ids each shown CAVE mesh was loaded from, by layer name and agglomerate id.
const chunkIdsOfShownMeshes = new Map<string, string>();

// Called by the mesh loading when it listed the chunks of a CAVE mesh.
export function rememberChunksOfShownCaveMesh(
  layerName: string,
  agglomerateId: bigint,
  segmentInfo: MeshSegmentInfo,
): void {
  chunkIdsOfShownMeshes.set(`${layerName}/${agglomerateId}`, getChunkIds(segmentInfo));
}

// All chunk ids of a mesh as one comparable string.
function getChunkIds(segmentInfo: MeshSegmentInfo): string {
  return segmentInfo.lods
    .flatMap((lod) => lod.chunks.map((chunk) => chunk.byteOffset))
    .sort((a, b) => a - b)
    .join(",");
}

/*
 * After an edit of a CAVE graph, CAVE builds the meshes of the new graph nodes in the background, so
 * the mesh of a new agglomerate is incomplete for a while. CAVE doesn't announce when it is done. So
 * the chunk list of the new agglomerate's mesh is asked again after growing waits, and the mesh is
 * reloaded whenever the list differs from the one the shown mesh was loaded from. The datastore lists a young agglomerate again at most every
 * 10 seconds (PcgMeshFileService). A reload is cheap, because the chunks of a CAVE mesh are cached.
 * Nothing happens while the mesh isn't shown, and the watching stops once an edit retired the id.
 */
export function* reloadMeshWhileCaveBuildsIt(layerName: string, agglomerateId: bigint): Saga<void> {
  for (const waitInSeconds of RELOAD_WAITS_IN_SECONDS) {
    yield* delay(waitInSeconds * 1000);
    const meshFileName = yield* select((state) =>
      getShownCaveMeshFileName(state, layerName, agglomerateId),
    );
    if (meshFileName == null) {
      continue;
    }
    const chunkIds = yield* call(listChunkIdsOfMesh, layerName, agglomerateId, meshFileName);
    const shownChunkIds = chunkIdsOfShownMeshes.get(`${layerName}/${agglomerateId}`);
    const comparison =
      shownChunkIds == null
        ? "first load not listed yet"
        : chunkIds === shownChunkIds
          ? "unchanged"
          : "changed";
    console.debug(
      `[Proofreading] Checked the CAVE mesh of ${agglomerateId} after ${waitInSeconds} s: ${comparison}.`,
    );
    // An edit may have retired the agglomerate or the user may have removed its mesh while listing.
    // Nothing else runs between this select and the put.
    const isStillShown = yield* select(
      (state) => getShownCaveMeshFileName(state, layerName, agglomerateId) != null,
    );
    if (isStillShown && chunkIds != null && shownChunkIds != null && chunkIds !== shownChunkIds) {
      console.log(`[Proofreading] CAVE built more of the mesh of ${agglomerateId}, reloading it.`);
      yield* put(refreshMeshAction(layerName, agglomerateId));
    }
  }
}

// The mesh file of the agglomerate's precomputed mesh, if it is shown and the id is not retired.
function getShownCaveMeshFileName(
  state: WebknossosState,
  layerName: string,
  agglomerateId: bigint,
): string | null {
  if (isRetiredCaveAgglomerate(layerName, agglomerateId)) {
    return null;
  }
  const meshInfo = getMeshInfoForSegment(state, null, layerName, agglomerateId);
  return meshInfo != null && meshInfo.isPrecomputed ? meshInfo.meshFileName : null;
}

// The ids of the mesh's chunks as the datastore lists them now, as one comparable string. Null if the
// listing failed; the next attempt asks again.
function* listChunkIdsOfMesh(
  layerName: string,
  agglomerateId: bigint,
  meshFileName: string,
): Saga<string | null> {
  const dataset = yield* select((state) => state.dataset);
  const meshFile = yield* select((state) =>
    state.localSegmentationStateByLayer[layerName]?.availableMeshFiles?.find(
      (file) => file.name === meshFileName,
    ),
  );
  if (meshFile == null) {
    return null;
  }
  try {
    const segmentInfo = yield* call(
      listMeshChunks,
      {
        dataStoreUrl: dataset.dataStore.url,
        datasetId: dataset.id,
        layerName: getBaseSegmentationName(getLayerByName(dataset, layerName)),
        meshFile,
        segmentId: agglomerateId,
        targetMappingName: null,
        editableMapping: null,
        annotationVersion: null,
      },
      false,
    );
    return getChunkIds(segmentInfo);
  } catch (error) {
    console.warn(`[Proofreading] Could not list the mesh of ${agglomerateId}.`, error);
    return null;
  }
}
