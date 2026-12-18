import Deferred from "libs/async/deferred";
import type { Dispatch } from "redux";
import type { AnnotationIdDomain } from "types/api_types";
import type { IdBlock } from "viewer/store";

// Actions for handing out ids for new entities, see id_reservation_saga.ts.

export type GetNewIdAction = ReturnType<typeof getNewIdAction>;
export type SetIdBlocksForDomainOfTracingAction = ReturnType<
  typeof setIdBlocksForDomainOfTracingAction
>;
export type RequestIdReplenishmentAction = ReturnType<typeof requestIdReplenishmentAction>;
export type IdsReplenishedAction = ReturnType<typeof idsReplenishedAction>;
export type IdsReplenishmentFailedAction = ReturnType<typeof idsReplenishmentFailedAction>;

export type IdReservationAction =
  | GetNewIdAction
  | SetIdBlocksForDomainOfTracingAction
  | RequestIdReplenishmentAction
  | IdsReplenishedAction
  | IdsReplenishmentFailedAction;

export const getNewIdAction = (
  callback: (newIds: number[]) => void,
  errorCallback: (error: unknown) => void,
  tracingId: string,
  domain: AnnotationIdDomain,
  count: number = 1,
) =>
  ({
    type: "GET_NEW_ID",
    callback,
    errorCallback,
    tracingId,
    domain,
    count,
  }) as const;

// Domains for which the id reservation mechanism is actually implemented (as opposed to
// AnnotationIdDomain, which lists all domains the back-end knows about, including ones that
// aren't wired up on the frontend, yet).
export type ReservableIdDomain = Extract<
  AnnotationIdDomain,
  "SegmentGroup" | "BoundingBox" | "Bookmark"
>;

// Bookmarks belong to the annotation rather than a tracing. Their id reservations use
// this value in place of a tracing id. It is an empty string rather than null, because
// tracingId is part of the primary key of annotation_id_counters (see schema.sql) and
// therefore cannot be NULL.
export const ANNOTATION_SCOPED_TRACING_ID = "";

export const dispatchGetNewIdsAsync = async (
  dispatch: Dispatch<any>,
  tracingId: string,
  domain: ReservableIdDomain,
  count: number,
): Promise<number[]> => {
  if (count === 0) {
    return [];
  }
  const readyDeferred = new Deferred<number[], unknown>();
  const action = getNewIdAction(
    (newIds) => readyDeferred.resolve(newIds),
    (error) => readyDeferred.reject(error),
    tracingId,
    domain,
    count,
  );
  dispatch(action);
  return await readyDeferred.promise();
};

export const dispatchGetNewIdAsync = async (
  dispatch: Dispatch<any>,
  tracingId: string,
  domain: ReservableIdDomain,
): Promise<number> => {
  const [newId] = await dispatchGetNewIdsAsync(dispatch, tracingId, domain, 1);
  return newId;
};

export const setIdBlocksForDomainOfTracingAction = (
  tracingId: string,
  domain: ReservableIdDomain,
  blocks: IdBlock[],
) =>
  ({
    type: "SET_ID_BLOCKS_FOR_DOMAIN_OF_TRACING",
    tracingId,
    domain,
    blocks,
  }) as const;

// minCount is the number of ids that should be available after the replenishment.
export const requestIdReplenishmentAction = (
  tracingId: string,
  domain: ReservableIdDomain,
  minCount: number,
) =>
  ({
    type: "REQUEST_ID_REPLENISHMENT",
    tracingId,
    domain,
    minCount,
  }) as const;

export const idsReplenishedAction = (tracingId: string, domain: ReservableIdDomain) =>
  ({
    type: "IDS_REPLENISHED",
    tracingId,
    domain,
  }) as const;

export const idsReplenishmentFailedAction = (
  tracingId: string,
  domain: ReservableIdDomain,
  error: unknown,
) =>
  ({
    type: "IDS_REPLENISHMENT_FAILED",
    tracingId,
    domain,
    error,
  }) as const;
