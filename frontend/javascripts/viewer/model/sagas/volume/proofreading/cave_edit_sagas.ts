import {
  type CaveEditResult,
  editCaveAgglomerates,
  getAgglomeratesForSegmentsFromDatastore,
} from "admin/rest_api";
import Toast from "libs/toast";
import { call, put, spawn } from "typed-redux-saga";
import type { APIMetadataEntry } from "types/api_types";
import type { Vector3 } from "viewer/constants";
import { setMappingDataAction } from "viewer/model/actions/settings_actions";
import { setActiveCellAction } from "viewer/model/actions/volumetracing_actions";
import type { Saga } from "viewer/model/sagas/effect_generators";
import { select } from "viewer/model/sagas/effect_generators";
import type { Mapping } from "viewer/store";
import type { OperationContext } from "../../operation_context_saga";
import { subscribeToAnnotationMutexInLiveCollab } from "./backend_sync_helper_sagas";
import { reloadMeshWhileCaveBuildsIt } from "./cave_mesh_reload_saga";
import { markCaveAgglomeratesAsRetired } from "./cave_retired_agglomerates";
import {
  relabelAgglomeratesInMapping,
  remapAgglomeratesInMapping,
} from "./local_mapping_update_sagas";
import { getMappedIdAsBigInt } from "./preparation_sagas";
import type { IdInfoOpt, Preparation } from "./proofreading_types";
import { refreshProofreadingSegmentsAndMeshes } from "./segment_and_mesh_refresh_sagas";

/*
 * Proofreading a CAVE graph (an agglomerate mapping with the data format "pcg"). A merge or split is
 * sent to the graph through the datastore, with the user's own CAVE token, and changes the graph for
 * everyone who reads it, also outside of WEBKNOSSOS. No update action is stored for it: an annotation
 * version could not take a CAVE edit back.
 *
 * Every edit retires the agglomerate ids involved and creates new ones (a merge of A and B yields a
 * new C, a split of A yields two new ids). Afterwards, the local mapping, the segment items and the
 * meshes are moved to the new ids.
 */
export function* performCaveEdit(
  operation: "merge" | "split",
  preparation: Preparation,
  sourceInfo: IdInfoOpt,
  targetInfo: IdInfoOpt,
  ctx: OperationContext,
): Saga<void> {
  const { volumeTracing, activeMapping } = preparation;
  const sourcePosition = sourceInfo.position;
  const targetPosition = targetInfo.position;
  if (sourcePosition == null || targetPosition == null || activeMapping.mapping == null) {
    // The 3D viewport doesn't provide the positions, and looking them up fails on the large
    // chunks of CAVE graphs.
    Toast.warning(
      `To ${operation} in a CAVE graph, select both segments in a data viewport (not in the 3D viewport).`,
    );
    return;
  }
  const dataset = yield* select((state) => state.dataset);
  if (!isCaveEditingAllowed(dataset.metadata)) {
    Toast.warning(CAVE_EDITING_SWITCHED_OFF);
    return;
  }
  const annotationId = yield* select((state) => state.annotation.annotationId);
  const layerName = volumeTracing.fallbackLayer ?? volumeTracing.tracingId;
  const mappingName = volumeTracing.mappingName;

  let result: CaveEditResult;
  try {
    result = yield* call(
      editCaveAgglomerates,
      dataset.dataStore.url,
      dataset.id,
      layerName,
      mappingName,
      operation,
      {
        segmentId1: sourceInfo.unmappedId,
        position1: sourcePosition,
        segmentId2: targetInfo.unmappedId,
        position2: targetPosition,
      },
      annotationId,
    );
  } catch (error) {
    Toast.error(describeCaveRefusal(operation, getCaveErrorMessage(error)));
    console.error(error);
    return;
  }
  console.log(`[Proofreading] CAVE ${operation}`, result);
  markCaveAgglomeratesAsRetired(volumeTracing.tracingId, [
    sourceInfo.agglomerateId,
    targetInfo.agglomerateId,
    ...result.oldRootIds,
  ]);

  const unsubscribeFromAnnotationMutex = yield* call(
    subscribeToAnnotationMutexInLiveCollab,
    `CAVE ${operation}`,
  );
  try {
    let newSourceAgglomerateId: bigint;
    let newTargetAgglomerateId: bigint;
    let updatedMapping: Mapping;
    if (operation === "merge") {
      // Exactly the two merged agglomerates change, so the new id can be assigned locally.
      newSourceAgglomerateId = result.newRootIds[0];
      newTargetAgglomerateId = newSourceAgglomerateId;
      updatedMapping = relabelAgglomeratesInMapping(
        activeMapping.mapping,
        [sourceInfo.agglomerateId, targetInfo.agglomerateId, ...result.oldRootIds],
        newSourceAgglomerateId,
      );
    } else {
      // Which side each segment of the split agglomerate ended up in is only known to the graph.
      const { mapping, fetched } = yield* call(
        remapAgglomeratesInMapping,
        activeMapping,
        [sourceInfo.agglomerateId, ...result.oldRootIds],
        [sourceInfo.unmappedId, targetInfo.unmappedId],
        (segmentIds) =>
          getAgglomeratesForSegmentsFromDatastore(
            dataset.dataStore.url,
            dataset,
            layerName,
            mappingName,
            segmentIds,
          ),
      );
      updatedMapping = mapping;
      newSourceAgglomerateId =
        getMappedIdAsBigInt(fetched, sourceInfo.unmappedId) ?? result.newRootIds[0];
      newTargetAgglomerateId =
        getMappedIdAsBigInt(fetched, targetInfo.unmappedId) ?? result.newRootIds[1];
    }
    // The graph already has the edit, so the mapping must survive a rewind of unsaved actions.
    yield* put(setMappingDataAction(volumeTracing.tracingId, updatedMapping, true));
    // The active segment was the source agglomerate, whose id the edit retired.
    yield* put(setActiveCellAction(newSourceAgglomerateId, sourcePosition));

    yield* call(
      refreshProofreadingSegmentsAndMeshes,
      volumeTracing.tracingId,
      [
        {
          oldAgglomerateId: sourceInfo.agglomerateId,
          newAgglomerateId: newSourceAgglomerateId,
          nodePosition: sourcePosition as Vector3,
        },
        {
          oldAgglomerateId: targetInfo.agglomerateId,
          newAgglomerateId: newTargetAgglomerateId,
          nodePosition: targetPosition as Vector3,
        },
      ],
      ctx,
    );
    // Detached, so that the edit doesn't wait for it.
    for (const agglomerateId of new Set([newSourceAgglomerateId, newTargetAgglomerateId])) {
      yield* spawn(reloadMeshWhileCaveBuildsIt, volumeTracing.tracingId, agglomerateId);
    }
  } finally {
    if (unsubscribeFromAnnotationMutex) {
      yield* call(unsubscribeFromAnnotationMutex);
    }
  }
}

/*
 * Editing a CAVE graph from WEBKNOSSOS changes a graph that many people use, so it is off unless
 * someone who may edit the dataset switches it on. Spike: the switch is a dataset metadata entry.
 * WEBKNOSSOS checks the same entry before it hands the user's CAVE token to the datastore
 * (CaveTokenController).
 */
const ALLOW_CAVE_EDITING_KEY = "allowCaveEditing";
const CAVE_EDITING_SWITCHED_OFF = `Editing the CAVE graph from WEBKNOSSOS is switched off for this dataset. Someone who may edit the dataset can switch it on: add the metadata entry “${ALLOW_CAVE_EDITING_KEY}” with the value “true” in the dataset settings.`;

export function isCaveEditingAllowed(metadata: APIMetadataEntry[] | null | undefined): boolean {
  return (metadata ?? []).some(
    (entry) =>
      entry.key === ALLOW_CAVE_EDITING_KEY &&
      typeof entry.value === "string" &&
      entry.value.trim().toLowerCase() === "true",
  );
}

// The datastore passes CAVE's refusal on as the last message of its error chain, e.g.
// "... Response: 400 '{ "message": "[400]: All supervoxel must belong to the same object." }'".
// The status prefix ("[400]: ") is dropped. A refusal by WEBKNOSSOS itself (e.g. editing is
// switched off) comes as '{"messages":[{"error":"..."}]}' in the chain instead.
export function getCaveErrorMessage(error: unknown): string {
  const messages: Array<Record<string, string>> =
    error != null && typeof error === "object" && "messages" in error
      ? (error.messages as Array<Record<string, string>>)
      : [];
  const texts = messages.flatMap((message) => Object.values(message));
  const findInChain = (pattern: RegExp) =>
    texts.map((text) => text.match(pattern)?.[1]).find((match) => match != null);
  const caveMessage = findInChain(/"message":\s*"([^"]+)"/);
  const webknossosMessage = findInChain(/'\{"messages":\[\{"error":"([^"]+)"/);
  return (caveMessage ?? webknossosMessage ?? texts[0] ?? String(error)).replace(
    /^\[\d+\]:\s*/,
    "",
  );
}

/*
 * The toast for an edit that CAVE refused. Two refusals come from rules of CAVE that WEBKNOSSOS's own
 * proofreading doesn't have, so they are explained:
 * - A split is a min-cut in the part of the graph close to the selected points only. Segments that
 *   are connected only further away can't be split there.
 * - A merge of segments that lie more than a few CAVE chunks apart is refused, to protect the shared
 *   graph from wrong long-range merges.
 */
export function describeCaveRefusal(operation: "merge" | "split", caveMessage: string): string {
  if (caveMessage.includes("not connected through the local graph")) {
    return (
      "CAVE did not split the segments. CAVE only cuts close to the two selected points, and there " +
      "the two segments are not connected: they are connected only further away. Select two points " +
      "close to where the two parts touch, one on each side."
    );
  }
  if (caveMessage.includes("Chebyshev distance")) {
    return (
      "CAVE did not merge the segments, because they are too far apart. CAVE refuses merges of " +
      "segments that lie more than 3 of its chunks apart, to protect the shared graph from wrong " +
      "long-range merges. Select two segments closer to each other."
    );
  }
  return `CAVE did not ${operation} the segments: ${caveMessage}`;
}
