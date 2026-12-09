import { getAgglomeratesForSegmentsFromDatastore, getCaveRootChanges } from "admin/rest_api";
import Toast from "libs/toast";
import { call, delay, put, spawn } from "typed-redux-saga";
import type { Vector3 } from "viewer/constants";
import { getMappingInfo } from "viewer/model/accessors/dataset_accessor";
import {
  getActiveSegmentationTracing,
  getAllLoadedMeshes,
  getSegmentsForLayer,
  getVolumeTracingById,
  isCaveMappingOfVolumeTracing,
} from "viewer/model/accessors/volumetracing_accessor";
import {
  type RefreshExpiredCaveAgglomeratesAction,
  refreshExpiredCaveAgglomeratesAction,
} from "viewer/model/actions/proofread_actions";
import { setMappingDataAction } from "viewer/model/actions/settings_actions";
import { setActiveCellAction } from "viewer/model/actions/volumetracing_actions";
import type { Saga } from "viewer/model/sagas/effect_generators";
import { select } from "viewer/model/sagas/effect_generators";
import { api } from "viewer/singletons";
import type { NumberLikeMap, WebknossosState } from "viewer/store";
import type { OperationContext } from "../../operation_context_saga";
import { reloadMeshWhileCaveBuildsIt } from "./cave_mesh_reload_saga";
import { markCaveAgglomeratesAsRetired } from "./cave_retired_agglomerates";
import { remapAgglomeratesInMapping } from "./local_mapping_update_sagas";
import { getMappedIdAsBigInt } from "./preparation_sagas";
import type { AgglomerateChangeItem } from "./proofreading_types";
import { refreshProofreadingSegmentsAndMeshes } from "./segment_and_mesh_refresh_sagas";

const POLL_INTERVAL_MS = 10 * 1000;
const FAILED_POLL_PAUSE_MS = 60 * 1000;
// When watching starts, edits of the last hour are looked at, too (the datastore looks back at most
// that far). This catches agglomerates that were retired while the annotation was closed.
const INITIAL_LOOK_BACK_MS = 60 * 60 * 1000;

/*
 * Edits of a CAVE graph by anyone, also outside of WEBKNOSSOS, retire agglomerate ids. While the
 * active volume tracing has a CAVE mapping, the datastore is asked every 10 seconds which ids were
 * retired since the last answer. Ids that the annotation shows are then replaced by their new ids
 * (see refreshExpiredCaveAgglomerates). The user's own edits are included in the answers, but they
 * are not shown anymore at that point, so they don't cause a refresh. The refresh is skipped while
 * another proofreading operation runs, so retired ids that are still shown are sent again with the
 * next poll.
 */
export function* watchCaveRootChanges(): Saga<void> {
  let watchedMapping: string | null = null;
  let since = 0;
  // Retired ids that the annotation showed at the last poll. They are sent again until they are no
  // longer shown, because the refresh is skipped while another proofreading operation runs.
  let pendingExpiredIds = new Set<bigint>();
  while (true) {
    yield* delay(POLL_INTERVAL_MS);
    const volumeTracing = yield* select((state) => getActiveSegmentationTracing(state));
    const isCaveMapping = yield* select(
      (state) => volumeTracing != null && isCaveMappingOfVolumeTracing(state, volumeTracing),
    );
    if (volumeTracing == null || volumeTracing.mappingName == null || !isCaveMapping) {
      watchedMapping = null;
      continue;
    }
    const mappingKey = `${volumeTracing.tracingId}/${volumeTracing.mappingName}`;
    if (mappingKey !== watchedMapping) {
      watchedMapping = mappingKey;
      since = Date.now() - INITIAL_LOOK_BACK_MS;
      pendingExpiredIds = new Set();
    }
    const dataset = yield* select((state) => state.dataset);
    try {
      const changes = yield* call(
        getCaveRootChanges,
        dataset.dataStore.url,
        dataset.id,
        volumeTracing.fallbackLayer ?? volumeTracing.tracingId,
        volumeTracing.mappingName,
        since,
      );
      since = changes.until;
      markCaveAgglomeratesAsRetired(volumeTracing.tracingId, changes.expiredAgglomerateIds);
      const candidates = [...pendingExpiredIds, ...changes.expiredAgglomerateIds];
      const shownExpiredIds = yield* select((state) =>
        filterShownAgglomerateIds(state, volumeTracing.tracingId, candidates),
      );
      pendingExpiredIds = new Set(shownExpiredIds);
      if (shownExpiredIds.length > 0) {
        yield* put(refreshExpiredCaveAgglomeratesAction(volumeTracing.tracingId, shownExpiredIds));
      }
    } catch (error) {
      // E.g. a frozen public version of a graph refuses to list edits after its own time.
      console.warn("[Proofreading] Could not check the CAVE graph for edits by others.", error);
      yield* delay(FAILED_POLL_PAUSE_MS);
    }
  }
}

// The ids that the volume tracing shows: as agglomerates in its local mapping, as segment items or
// as loaded meshes.
function filterShownAgglomerateIds(
  state: WebknossosState,
  volumeTracingId: string,
  agglomerateIds: bigint[],
): bigint[] {
  if (agglomerateIds.length === 0) {
    return [];
  }
  const mapping = getMappingInfo(
    state.temporaryConfiguration.activeMappingByLayer,
    volumeTracingId,
  ).mapping;
  const segments = getSegmentsForLayer(state, volumeTracingId);
  const loadedMeshIds = getAllLoadedMeshes(state, volumeTracingId);
  const idsInMapping = new Set(
    mapping == null ? [] : Array.from((mapping as NumberLikeMap).values(), (id) => BigInt(id)),
  );
  return [...new Set(agglomerateIds)].filter(
    (id) => idsInMapping.has(id) || segments.has(id) || loadedMeshIds.has(id),
  );
}

/*
 * Replaces retired agglomerate ids of a CAVE graph that the annotation shows: in the local mapping
 * (by asking for the new ids of the affected segments), and as segment items and meshes (by the id
 * of the segment at the item's anchor position). Runs in the proofreading operation context, so it
 * doesn't interleave with a merge or split of the user.
 */
export function* refreshExpiredCaveAgglomerates(
  action: RefreshExpiredCaveAgglomeratesAction,
  ctx: OperationContext,
): Saga<void> {
  const { volumeTracingId } = action;
  markCaveAgglomeratesAsRetired(volumeTracingId, action.expiredAgglomerateIds);
  const volumeTracing = yield* select((state) =>
    getVolumeTracingById(state.annotation, volumeTracingId),
  );
  const activeMapping = yield* select((state) =>
    getMappingInfo(state.temporaryConfiguration.activeMappingByLayer, volumeTracingId),
  );
  const mapping = activeMapping.mapping;
  if (volumeTracing.mappingName == null || mapping == null) {
    return;
  }
  const segments = yield* select((state) => getSegmentsForLayer(state, volumeTracingId));
  const expiredShownIds = yield* select((state) =>
    filterShownAgglomerateIds(state, volumeTracingId, action.expiredAgglomerateIds),
  );
  if (expiredShownIds.length === 0) {
    return;
  }
  // Own edits shouldn't leave a retired id shown; this tells where one remained.
  const loadedMeshIds = yield* select((state) => getAllLoadedMeshes(state, volumeTracingId));
  const idsInMapping = new Set(Array.from((mapping as NumberLikeMap).values(), (id) => BigInt(id)));
  const whereShown = expiredShownIds.map((id) => ({
    id: String(id),
    inMapping: idsInMapping.has(id),
    asSegmentItem: segments.has(id),
    asMesh: loadedMeshIds.has(id),
  }));
  console.log(
    `[Proofreading] Agglomerates shown here that CAVE retired: ${JSON.stringify(whereShown)}`,
  );

  // The segment at each anchor position tells which new agglomerate a segment item continues as.
  const anchorsOfExpiredItems: Array<{ expiredId: bigint; anchor: Vector3; segmentId: bigint }> =
    [];
  for (const expiredId of expiredShownIds) {
    const anchor = segments.getNullable(expiredId)?.anchorPosition;
    if (anchor != null) {
      const segmentId = yield* call(
        [api.data, api.data.getDataValue],
        volumeTracingId,
        anchor as Vector3,
        0,
      );
      anchorsOfExpiredItems.push({
        expiredId,
        anchor: anchor as Vector3,
        segmentId: BigInt(segmentId),
      });
    }
  }

  const dataset = yield* select((state) => state.dataset);
  const layerName = volumeTracing.fallbackLayer ?? volumeTracingId;
  const mappingName = volumeTracing.mappingName;
  const { mapping: remappedMapping, fetched } = yield* call(
    remapAgglomeratesInMapping,
    activeMapping,
    expiredShownIds,
    anchorsOfExpiredItems.map(({ segmentId }) => segmentId),
    (segmentIds) =>
      getAgglomeratesForSegmentsFromDatastore(
        dataset.dataStore.url,
        dataset,
        layerName,
        mappingName,
        segmentIds,
      ),
  );
  yield* put(setMappingDataAction(volumeTracingId, remappedMapping, true));

  const refreshInfos: AgglomerateChangeItem[] = anchorsOfExpiredItems.flatMap(
    ({ expiredId, anchor, segmentId }) => {
      const newAgglomerateId = getMappedIdAsBigInt(fetched, segmentId);
      return newAgglomerateId == null || newAgglomerateId === 0n
        ? []
        : [{ oldAgglomerateId: expiredId, newAgglomerateId, nodePosition: anchor }];
    },
  );
  if (refreshInfos.length > 0) {
    yield* call(refreshProofreadingSegmentsAndMeshes, volumeTracingId, refreshInfos, ctx);
  }
  for (const agglomerateId of new Set(refreshInfos.map((item) => item.newAgglomerateId))) {
    yield* spawn(reloadMeshWhileCaveBuildsIt, volumeTracingId, agglomerateId);
  }
  const activeItem = refreshInfos.find(
    (item) => item.oldAgglomerateId === volumeTracing.activeCellId,
  );
  if (activeItem != null) {
    yield* put(setActiveCellAction(activeItem.newAgglomerateId, activeItem.nodePosition));
  }
  Toast.info(
    `${expiredShownIds.length} agglomerate(s) shown here were changed in CAVE, e.g. by another user, and were reloaded.`,
  );
}
