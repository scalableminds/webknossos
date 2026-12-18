import type { RetryOptions } from "admin/api/api_result";
import { releaseUnusedIdsWithBeacon, reserveIdBlock, type UnusedIdRange } from "admin/rest_api";
import { actionChannel, call, fork, put, takeEvery } from "typed-redux-saga";
import type { AnnotationIdDomain } from "types/api_types";
import Constants from "viewer/constants";
import { ensureWkInitialized } from "viewer/model/sagas/ready_sagas";
import type { IdBlock, SkeletonTracing, VolumeTracing, WebknossosState } from "viewer/store";
import { getIdBlocks, getTracingById } from "../accessors/tracing_accessor";
import {
  ANNOTATION_SCOPED_TRACING_ID,
  type GetNewIdAction,
  type IdsReplenishedAction,
  type IdsReplenishmentFailedAction,
  idsReplenishedAction,
  idsReplenishmentFailedAction,
  type RequestIdReplenishmentAction,
  type ReservableIdDomain,
  requestIdReplenishmentAction,
  setIdBlocksForDomainOfTracingAction,
} from "../actions/id_reservation_actions";
import { getMaximumGroupId } from "../reducers/skeletontracing_reducer_helpers";
import { getGroupIdSet } from "../reducers/volumetracing_reducer_helpers";
import { type Saga, select, take } from "./effect_generators";

/*
 * Hands out ids for new segment groups, bounding boxes and bookmarks.
 *
 * In live collaboration mode, ids come from blocks that are reserved at the backend.
 * The backend only stores the largest id it ever handed out per domain and starts every
 * new block after it, so no other tab gets the same ids. Blocks are only kept in memory:
 * - Nothing is reserved until the first id is requested.
 * - When the page is left, the unused rest of the most recent block is given back (see
 *   releaseUnusedIdsOnExit). The backend only takes it back if nobody reserved after it.
 *   Otherwise, these ids are skipped.
 *
 * In the other modes, there is only one editor, so blocks are created locally after the
 * largest existing id.
 */

const { IDEAL_ID_BUFFER_SIZE, MAX_ID_BLOCK_SIZE } = Constants;

const RESERVE_IDS_RETRY_OPTIONS: RetryOptions = {
  retries: 2,
  initialDelayMs: import.meta.env.MODE === "test" ? 1 : 500,
};

const RESERVABLE_DOMAINS: readonly ReservableIdDomain[] = [
  "SegmentGroup",
  "BoundingBox",
  "Bookmark",
];

function isSupportedDomain(domain: AnnotationIdDomain): domain is ReservableIdDomain {
  return RESERVABLE_DOMAINS.some((reservableDomain) => reservableDomain === domain);
}

type SupportedTracing = VolumeTracing | SkeletonTracing;

// Bookmarks belong to the annotation instead of a tracing, so their reservations use
// ANNOTATION_SCOPED_TRACING_ID in place of a tracing id.
// SegmentGroup reservations only make sense for volume tracings (segment groups don't exist
// on skeleton tracings). BoundingBox reservations are valid for both, since user bounding boxes
// are mirrored across all tracings of an annotation (see updateUserBoundingBoxes in
// annotation_reducer.ts).
function isScopeSupportedForDomain(
  state: WebknossosState,
  tracingId: string,
  domain: ReservableIdDomain,
): boolean {
  if (domain === "Bookmark") {
    return tracingId === ANNOTATION_SCOPED_TRACING_ID;
  }
  const tracing = getTracingById(state, tracingId);
  if (domain === "SegmentGroup") {
    return tracing.type === "volume";
  }
  return tracing.type === "volume" || tracing.type === "skeleton";
}

function getExistingIds(
  state: WebknossosState,
  tracingId: string,
  domain: ReservableIdDomain,
): number[] {
  if (domain === "Bookmark") {
    return state.annotation.bookmarks.map((bookmark) => bookmark.id);
  }
  const tracing = getTracingById(state, tracingId) as SupportedTracing;
  if (domain === "SegmentGroup") {
    return Array.from(getGroupIdSet((tracing as VolumeTracing).segmentGroups));
  }
  return tracing.userBoundingBoxes.map((bbox) => bbox.id);
}

function getMaxExistingId(
  state: WebknossosState,
  tracingId: string,
  domain: ReservableIdDomain,
): number {
  if (domain === "SegmentGroup") {
    const tracing = getTracingById(state, tracingId) as VolumeTracing;
    return getMaximumGroupId(tracing.segmentGroups);
  }
  if (domain === "Bookmark") {
    return Math.max(
      state.annotation.largestBookmarkIdOnLoad,
      ...getExistingIds(state, tracingId, domain),
    );
  }
  return Math.max(0, ...getExistingIds(state, tracingId, domain));
}

function countAvailableIds(blocks: IdBlock[]): number {
  return blocks.reduce((sum, block) => sum + Math.max(0, block.lastId - block.nextId + 1), 0);
}

// Takes up to `count` ids from the blocks. Ids in existingIds are skipped (see the comment in
// handleReservationRequest for when this is needed).
// Exhausted blocks are dropped, except for the last one: it stays as an empty block
// (nextId > lastId), because its lastId is the highest id that was handed out so far. New local
// blocks must start after it, since callers may not have added the ids to the annotation yet
// (see fetchNewBlock).
export function takeIdsFromBlocks(
  blocks: IdBlock[],
  count: number,
  existingIds: Set<number>,
): { ids: number[]; remainingBlocks: IdBlock[] } {
  const ids: number[] = [];
  const remainingBlocks: IdBlock[] = [];
  blocks.forEach((block, index) => {
    let { nextId } = block;
    while (ids.length < count && nextId <= block.lastId) {
      if (!existingIds.has(nextId)) {
        ids.push(nextId);
      }
      nextId++;
    }
    if (nextId <= block.lastId || index === blocks.length - 1) {
      remainingBlocks.push({ ...block, nextId });
    }
  });
  return { ids, remainingBlocks };
}

// Appends a new block. If it directly follows the last block, both are merged, so that
// releaseUnusedIdsOnExit can give back the unused ids of both.
export function appendBlock(blocks: IdBlock[], newBlock: IdBlock): IdBlock[] {
  const lastBlock = blocks.at(-1);
  if (
    lastBlock != null &&
    lastBlock.domain === newBlock.domain &&
    lastBlock.tracingId === newBlock.tracingId &&
    lastBlock.lastId + 1 === newBlock.nextId
  ) {
    // The reservationId of the newer block identifies the latest reservation, which is what the backend checks.
    return [
      ...blocks.slice(0, -1),
      { ...lastBlock, lastId: newBlock.lastId, reservationId: newBlock.reservationId },
    ];
  }
  return [...blocks, newBlock];
}

export default function* idReservationSaga(): Saga<void> {
  yield* call(ensureWkInitialized);

  const getNewIdActionChannel = yield* actionChannel<GetNewIdAction>("GET_NEW_ID");

  // One replenishmentLoop runs per supported domain. In theory, one could have a
  // replenishmentLoop per supported domain x tracing. This approach would allow parallel
  // replenishment requests for multiple tracings. However, this is probably overkill right now.
  for (const domain of RESERVABLE_DOMAINS) {
    yield* fork(replenishmentLoop, domain);
  }
  yield* takeEvery("EXITING_ANNOTATION", releaseUnusedIdsOnExit);

  while (true) {
    const action = (yield* take(getNewIdActionChannel)) as GetNewIdAction;
    yield* call(handleReservationRequest, action);
  }
}

function* replenishmentLoop(domain: ReservableIdDomain): Saga<void> {
  const replenishChannel = yield* actionChannel<RequestIdReplenishmentAction>(
    (action: { type: string }) =>
      action.type === "REQUEST_ID_REPLENISHMENT" &&
      (action as RequestIdReplenishmentAction).domain === domain,
  );

  while (true) {
    const action = (yield* take(replenishChannel)) as RequestIdReplenishmentAction;
    const { tracingId, minCount } = action;

    const isSupported = yield* select((state) =>
      isScopeSupportedForDomain(state, tracingId, domain),
    );
    if (!isSupported) {
      continue;
    }

    const availableCount = yield* select((state) =>
      countAvailableIds(getIdBlocks(state, tracingId, domain)),
    );
    if (availableCount < Math.max(minCount, IDEAL_ID_BUFFER_SIZE / 2)) {
      // Large requests get a small buffer on top, so that the next create doesn't need another
      // request right away.
      const count = Math.min(
        MAX_ID_BLOCK_SIZE,
        Math.max(IDEAL_ID_BUFFER_SIZE, minCount + Math.ceil(IDEAL_ID_BUFFER_SIZE / 2)) -
          availableCount,
      );
      // This will block until the new block was fetched.
      try {
        yield* call(fetchNewBlock, tracingId, domain, count);
      } catch (error) {
        yield* put(idsReplenishmentFailedAction(tracingId, domain, error));
      }
    } else {
      // Buffer is already sufficient (e.g., a previous replenishment already ran);
      // no fetch needed but still signal completion so any waiter can proceed.
      yield* put(idsReplenishedAction(tracingId, domain));
    }
  }
}

function* handleReservationRequest(action: GetNewIdAction): Saga<void> {
  const { domain, tracingId, count } = action;

  if (!isSupportedDomain(domain)) {
    const error = new Error(`getNewId is not implemented for domain "${domain}", yet.`);
    console.warn(error.message);
    action.errorCallback(error);
    return;
  }

  const isSupported = yield* select((state) => isScopeSupportedForDomain(state, tracingId, domain));
  if (!isSupported) {
    const error = new Error(`Domain "${domain}" is not supported for "${tracingId}".`);
    console.warn(error.message);
    action.errorCallback(error);
    return;
  }

  const ids: number[] = [];
  while (true) {
    const blocks = yield* select((state) => getIdBlocks(state, tracingId, domain));
    // Ids that already exist in the annotation must never be handed out, because entities with the
    // same id overwrite each other when saving. In Concurrent mode, the blocks alone don't guarantee
    // this: the backend counter is seeded from the ids that exist when the counter is created, so
    // entities that were deleted back then are not accounted for. Restoring an older version can bring
    // them back, with ids above the counter. Example: box 105 is created in OwnerOnly mode and deleted,
    // the mode is switched to Concurrent (counter starts at 100), and a version containing box 105 is
    // restored. The block 101..150 then contains 105.
    // Outside of Concurrent mode, no case is known in which this check matters: a tab that may edit
    // doesn't poll for newer versions, and in Exclusive mode, a tab that lost the mutex can't edit
    // anymore without reloading (which clears the blocks). The check is kept as a safeguard, e.g. for
    // when tabs that may edit also poll in the future.
    // The lookup is linear in the number of entities, but only happens once per request (not per id).
    const existingIds = yield* select((state) => new Set(getExistingIds(state, tracingId, domain)));
    const { ids: takenIds, remainingBlocks } = takeIdsFromBlocks(
      blocks,
      count - ids.length,
      existingIds,
    );
    ids.push(...takenIds);
    yield* put(setIdBlocksForDomainOfTracingAction(tracingId, domain, remainingBlocks));

    if (ids.length === count) {
      action.callback(ids);
      if (countAvailableIds(remainingBlocks) < IDEAL_ID_BUFFER_SIZE / 2) {
        // Trigger pre-fetching without blocking — the replenishment loop handles it.
        yield* put(requestIdReplenishmentAction(tracingId, domain, 1));
      }
      return;
    }

    // Not enough ids: request replenishment and wait for it to complete before trying again.
    const replenishResultChannel = yield* actionChannel<
      IdsReplenishedAction | IdsReplenishmentFailedAction
    >(
      (a: { type: string }) =>
        (a.type === "IDS_REPLENISHED" || a.type === "IDS_REPLENISHMENT_FAILED") &&
        (a as IdsReplenishedAction).tracingId === tracingId &&
        (a as IdsReplenishedAction).domain === domain,
    );
    yield* put(requestIdReplenishmentAction(tracingId, domain, count - ids.length));
    const result = (yield* take(replenishResultChannel)) as
      | IdsReplenishedAction
      | IdsReplenishmentFailedAction;
    replenishResultChannel.close();

    if (result.type === "IDS_REPLENISHMENT_FAILED") {
      // The ids taken so far are lost, which is fine.
      action.errorCallback(result.error);
      return;
    }
  }
}

function* fetchNewBlock(tracingId: string, domain: ReservableIdDomain, count: number): Saga<void> {
  const collaborationMode = yield* select((state) => state.annotation.collaborationMode);
  let newBlock: IdBlock;

  if (collaborationMode === "Concurrent") {
    const annotationId = yield* select((state) => state.annotation.annotationId);
    const result = yield* call(
      reserveIdBlock,
      annotationId,
      tracingId,
      domain,
      count,
      {},
      RESERVE_IDS_RETRY_OPTIONS,
    );
    if (!result.ok) {
      // The caller turns this into an IDS_REPLENISHMENT_FAILED action.
      throw result.error.cause;
    }
    newBlock = {
      domain,
      tracingId,
      nextId: result.value.firstId,
      lastId: result.value.lastId,
      reservationId: result.value.reservationId,
    };
  } else {
    const maxExistingId = yield* select((state) => getMaxExistingId(state, tracingId, domain));
    const blocks = yield* select((state) => getIdBlocks(state, tracingId, domain));
    const startId = Math.max(maxExistingId, ...blocks.map((block) => block.lastId)) + 1;
    newBlock = { domain, tracingId, nextId: startId, lastId: startId + count - 1 };
  }

  // Re-read fresh state: the async call above may have suspended this saga long enough for
  // ids to be taken from the blocks in the meantime or for the collaboration mode to change.
  const currentMode = yield* select((state) => state.annotation.collaborationMode);
  if (currentMode !== collaborationMode) {
    // The block belongs to the previous mode, whose blocks were marked as exhausted. Waiting
    // callers retry.
    yield* put(idsReplenishedAction(tracingId, domain));
    return;
  }
  const isStillSupported = yield* select((state) =>
    isScopeSupportedForDomain(state, tracingId, domain),
  );
  const freshBlocks = isStillSupported
    ? yield* select((state) => getIdBlocks(state, tracingId, domain))
    : [];
  yield* put(
    setIdBlocksForDomainOfTracingAction(tracingId, domain, appendBlock(freshBlocks, newBlock)),
  );
  yield* put(idsReplenishedAction(tracingId, domain));
}

export function getUnusedIdRanges(state: WebknossosState): UnusedIdRange[] {
  // Only the unused ids of the most recent block per (domain, tracing) can be given back:
  // the backend only takes ids back if nobody reserved ids after them.
  // The blocks of one (domain, tracing) are ordered from old to new (see appendBlock and the
  // SET_ID_BLOCKS_FOR_DOMAIN_OF_TRACING reducer), so the last one per key is the most recent.
  const lastBlocks = new Map<string, IdBlock>();
  for (const block of state.localAnnotationState.idBlocks) {
    lastBlocks.set(`${block.domain}/${block.tracingId}`, block);
  }
  return [...lastBlocks.values()].flatMap((block) =>
    // Blocks without a reservationId were created locally, there is nothing to give back.
    block.reservationId != null && block.nextId <= block.lastId
      ? [
          {
            domain: block.domain,
            tracingId: block.tracingId,
            firstUnusedId: block.nextId,
            lastUnusedId: block.lastId,
            reservationId: block.reservationId,
          },
        ]
      : [],
  );
}

function* releaseUnusedIdsOnExit(): Saga<void> {
  const collaborationMode = yield* select((state) => state.annotation.collaborationMode);
  if (collaborationMode !== "Concurrent") {
    // Blocks were created locally, so there is nothing to give back.
    return;
  }
  const ranges = yield* select(getUnusedIdRanges);
  if (ranges.length === 0) {
    return;
  }
  const annotationId = yield* select((state) => state.annotation.annotationId);
  releaseUnusedIdsWithBeacon(annotationId, ranges);

  // The page might stay open, e.g. when a link with a custom scheme triggered beforeunload. The
  // given back ids may then be reserved by others, so they must not be used here anymore. The
  // blocks stay as exhausted blocks, so that new blocks still start after them.
  const releasedBlocks = yield* select((state) =>
    state.localAnnotationState.idBlocks.filter((block) =>
      ranges.some(
        (range) =>
          range.domain === block.domain &&
          range.tracingId === block.tracingId &&
          range.lastUnusedId === block.lastId,
      ),
    ),
  );
  for (const { domain, tracingId, lastId } of releasedBlocks) {
    const blocks = yield* select((state) => getIdBlocks(state, tracingId, domain));
    yield* put(
      setIdBlocksForDomainOfTracingAction(
        tracingId,
        domain,
        blocks.map((block) =>
          block.lastId === lastId
            ? { ...block, nextId: lastId + 1, reservationId: undefined }
            : block,
        ),
      ),
    );
  }
}
