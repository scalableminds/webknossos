import { diffDiffableMaps } from "libs/diffable_map";
import { diffArrays } from "libs/utils";
import isEqual from "lodash-es/isEqual";
import keyBy from "lodash-es/keyBy";
import sortedIndexBy from "lodash-es/sortedIndexBy";
import memoizeOne from "memoize-one";
import { AnnotationLayerEnum, type MetadataEntryProto } from "types/api_types";
import { getUpdatedSourcePropsAfterMerge } from "viewer/model/reducers/volumetracing_reducer_helpers";
import {
  buildOrderDependencies,
  diffGroupsGranular,
  type GranularGroupDiff,
  type ParentUpdate,
  topologicallySortUpdates,
} from "viewer/model/sagas/diffing/group_diffing";
import {
  createSegmentVolumeAction,
  deleteSegmentGroupUpdateAction,
  deleteSegmentVolumeAction,
  mergeSegmentItemsVolumeAction,
  removeFallbackLayer,
  type UpdateActionWithoutIsolationRequirement,
  updateActiveSegmentId,
  updateLargestSegmentId,
  updateMappingName,
  updateMetadataOfSegmentUpdateAction,
  updateSegmentGroupsExpandedState,
  updateSegmentPartialVolumeAction,
  updateSegmentVisibilityVolumeAction,
  updateVolumeBucketDataHasChanged,
  upsertSegmentGroupUpdateAction,
} from "viewer/model/sagas/volume/update_actions";
import {
  type Segment,
  type SegmentGroup,
  type SegmentJournalEntry,
  type SegmentMap,
  SegmentPropertiesWithoutUserState,
  type VolumeTracing,
} from "viewer/store";
import { diffBoundingBoxes } from "./bounding_box_diffing";

export function* diffVolumeTracing(
  prevVolumeTracing: VolumeTracing,
  volumeTracing: VolumeTracing,
): Generator<UpdateActionWithoutIsolationRequirement, void, void> {
  if (prevVolumeTracing === volumeTracing) {
    return;
  }
  if (prevVolumeTracing.activeCellId !== volumeTracing.activeCellId) {
    yield updateActiveSegmentId(volumeTracing.activeCellId, volumeTracing.tracingId);
  }
  if (prevVolumeTracing.largestSegmentId !== volumeTracing.largestSegmentId) {
    yield updateLargestSegmentId(volumeTracing.largestSegmentId, volumeTracing.tracingId);
  }
  if (prevVolumeTracing.volumeBucketDataHasChanged !== volumeTracing.volumeBucketDataHasChanged) {
    yield updateVolumeBucketDataHasChanged(
      volumeTracing.volumeBucketDataHasChanged ?? true,
      volumeTracing.tracingId,
    );
  }

  yield* diffBoundingBoxes(
    prevVolumeTracing.userBoundingBoxes,
    volumeTracing.userBoundingBoxes,
    volumeTracing.tracingId,
    AnnotationLayerEnum.Volume,
  );

  // The segment groups are diffed before the segments. When the resulting update actions are
  // applied by other clients (live collaboration) or replayed during rebasing, a segment that
  // references a group that doesn't exist yet would be moved to the root group as soon as the
  // next group action is applied (see removeMissingGroupsFromSegments). Segments of deleted groups
  // are updated by the segment actions afterwards, so this order is also fine for deletions.
  yield* diffSegmentGroups(
    prevVolumeTracing.segmentGroups,
    volumeTracing.segmentGroups,
    volumeTracing.tracingId,
  );

  if (
    prevVolumeTracing.segments !== volumeTracing.segments ||
    prevVolumeTracing.segmentJournal !== volumeTracing.segmentJournal
  ) {
    for (const action of cachedDiffSegmentLists(
      volumeTracing.tracingId,
      prevVolumeTracing.segments,
      volumeTracing.segments,
      prevVolumeTracing.segmentJournal,
      volumeTracing.segmentJournal,
    )) {
      yield action;
    }
  }

  if (prevVolumeTracing.fallbackLayer != null && volumeTracing.fallbackLayer == null) {
    yield removeFallbackLayer(volumeTracing.tracingId);
  }

  if (
    prevVolumeTracing.mappingName !== volumeTracing.mappingName ||
    prevVolumeTracing.mappingIsLocked !== volumeTracing.mappingIsLocked
  ) {
    // Once the first volume action is performed on a volume layer, the mapping state is locked.
    // In case no mapping is active, this is denoted by setting the mapping name to null.
    const action = updateMappingName(
      volumeTracing.mappingName || null,
      volumeTracing.hasEditableMapping || null,
      volumeTracing.mappingIsLocked,
      volumeTracing.tracingId,
    );
    yield action;
  }
}

export const cachedDiffSegmentLists = memoizeOne(
  (
    tracingId: string,
    prevSegments: SegmentMap,
    newSegments: SegmentMap,
    prevSegmentJournal: Array<SegmentJournalEntry>,
    segmentJournal: Array<SegmentJournalEntry>,
  ) =>
    Array.from(
      uncachedDiffSegmentLists(
        tracingId,
        prevSegments,
        newSegments,
        prevSegmentJournal,
        segmentJournal,
      ),
    ),
);

function diffSegmentJournals(
  prevSegmentJournal: SegmentJournalEntry[],
  segmentJournal: SegmentJournalEntry[],
) {
  const prevLatestJournalEntryIndex = prevSegmentJournal.at(-1)?.entryIndex;
  const journalDiff =
    prevLatestJournalEntryIndex == null
      ? segmentJournal
      : (() => {
          const splitIndex = sortedIndexBy<{ entryIndex: number }>(
            segmentJournal,
            { entryIndex: prevLatestJournalEntryIndex },
            "entryIndex",
          );

          return segmentJournal.slice(splitIndex + 1);
        })();
  return journalDiff;
}

export function* uncachedDiffSegmentLists(
  tracingId: string,
  prevSegments: SegmentMap,
  newSegments: SegmentMap,
  prevSegmentJournal: Array<SegmentJournalEntry>,
  segmentJournal: Array<SegmentJournalEntry>,
): Generator<UpdateActionWithoutIsolationRequirement, void, void> {
  /*
   * This function diffs (a) prevSegments and (b) newSegments and outputs UpdateActions
   * that transform a to b.
   * Additionally, the segmentJournals for "prev" and "current" are passed.
   * These journals are also diffed so that we can infer whether a mergeSegments operation
   * happened (currently, this can only happen during proofreading).
   * If such mergeSegments operations were found, `prevSegments` will be transformed
   * by applying these merge operations.
   * Afterwards, the "new" `prevSegments` will be diffed against `segments`. This approach
   * ensures that we can still detect additional changes to segments that were also part of a
   * mergeSegments operation.
   * The downside of this approach is that we always assume that a merge operation happened *first*
   * and only afterwards the segments were edited. In practice, the diff is computed so frequently
   * that this shouldn't matter, though.
   */
  const journalDiff = diffSegmentJournals(prevSegmentJournal, segmentJournal);
  prevSegments = applyJournalDiffOnSegments(prevSegments, newSegments, journalDiff);

  for (const journalEntry of journalDiff) {
    yield mergeSegmentItemsVolumeAction(
      journalEntry.agglomerateId1,
      journalEntry.agglomerateId2,
      journalEntry.segmentId1,
      journalEntry.segmentId2,
      tracingId,
    );
  }

  const {
    onlyA: initialDeletedSegmentIds,
    onlyB: addedSegmentIds,
    changed: bothSegmentIds,
  } = diffDiffableMaps(prevSegments, newSegments);
  const deletedSegmentIdSet = new Set(initialDeletedSegmentIds);

  for (const segmentId of deletedSegmentIdSet) {
    yield deleteSegmentVolumeAction(segmentId, tracingId);
  }

  for (const segmentId of addedSegmentIds) {
    const segment = newSegments.getOrThrow(segmentId);
    yield createSegmentVolumeAction(
      segment.id,
      segment.anchorPosition,
      segment.additionalCoordinates,
      segment.name,
      segment.color,
      segment.groupId,
      segment.metadata,
      tracingId,
    );
    if (!segment.isVisible) {
      yield updateSegmentVisibilityVolumeAction(segment.id, segment.isVisible, tracingId);
    }
  }

  for (const segmentId of bothSegmentIds) {
    const segment = newSegments.getOrThrow(segmentId);
    const prevSegment = prevSegments.getOrThrow(segmentId);

    const changedPropertyNames: Set<Exclude<keyof Segment, "isVisible">> = new Set();
    for (const propertyName of SegmentPropertiesWithoutUserState) {
      if (!isEqual(prevSegment[propertyName], segment[propertyName])) {
        changedPropertyNames.add(propertyName);
      }
    }
    if (changedPropertyNames.has("metadata")) {
      changedPropertyNames.delete("metadata");
      yield* diffMetadataOfSegments(segment, prevSegment, tracingId);
    }
    if (changedPropertyNames.size > 0) {
      yield updateSegmentPartialVolumeAction(
        Object.fromEntries([
          ["id", segment.id],
          ...Array.from(changedPropertyNames).map((prop) => [prop, segment[prop]]),
        ]),
        tracingId,
      );
    }

    if (segment.isVisible !== prevSegment.isVisible) {
      yield updateSegmentVisibilityVolumeAction(segment.id, segment.isVisible, tracingId);
    }
  }
}

export function* diffMetadataOfSegments(segment: Segment, prevSegment: Segment, tracingId: string) {
  const { metadata } = segment;
  const { metadata: prevMetadata } = prevSegment;

  if (metadata === prevMetadata) {
    return;
  }

  const { upsertEntriesByKey, removeEntriesByKey } = diffMetadata(prevMetadata, metadata);
  yield updateMetadataOfSegmentUpdateAction(
    segment.id,
    upsertEntriesByKey,
    removeEntriesByKey,
    tracingId,
  );
}

export function diffMetadata(prevMetadata: MetadataEntryProto[], metadata: MetadataEntryProto[]) {
  const metadataDict = keyBy(metadata, "key");
  const prevMetadataDict = keyBy(prevMetadata, "key");

  const { both, onlyA, onlyB } = diffArrays(
    prevMetadata.map((m) => m.key),
    metadata.map((m) => m.key),
  );

  const changedKeys = both.filter((key) => !isEqual(metadataDict[key], prevMetadataDict[key]));
  const upsertEntriesByKey = [
    ...changedKeys.map((key) => metadataDict[key]),
    ...onlyB.map((key) => metadataDict[key]),
  ];
  return { upsertEntriesByKey, removeEntriesByKey: onlyA };
}

export function* diffSegmentGroups(
  prevSegmentGroups: SegmentGroup[],
  segmentGroups: SegmentGroup[],
  volumeTracingId: string,
) {
  const groupDiff = diffGroupsGranular(prevSegmentGroups, segmentGroups);

  // Delete groups that don't exist in volumeTracing anymore
  for (const groupId of groupDiff.onlyA) {
    yield deleteSegmentGroupUpdateAction(groupId, volumeTracingId);
  }

  // Update groups that were changed
  yield* getOrderedUpsertsForChangedItems(groupDiff, volumeTracingId);

  // Add new groups
  for (const groupId of groupDiff.onlyB) {
    const group = groupDiff.groupsById.get(groupId)!;
    yield upsertSegmentGroupUpdateAction(
      groupId,
      {
        name: group.name,
        newParentId: group.parentGroupId,
      },
      volumeTracingId,
    );
  }

  // Update expanded state
  if (groupDiff.newlyExpandedIds.length > 0) {
    yield updateSegmentGroupsExpandedState(groupDiff.newlyExpandedIds, true, volumeTracingId);
  }
  if (groupDiff.newlyNotExpandedIds.length > 0) {
    yield updateSegmentGroupsExpandedState(groupDiff.newlyNotExpandedIds, false, volumeTracingId);
  }
}

function* getOrderedUpsertsForChangedItems(groupDiff: GranularGroupDiff, volumeTracingId: string) {
  // Groups are diffed by comparing old and new properties. When updating
  // the parentGroupId, we must be careful that we don't move a group into one
  // of its subgroups first (instead, that action should come after an update action
  // that hoists the subgroup).
  // For that we first build temporary ParentUpdate descriptors, sort these and then
  // yield the actual upsertSegmentGroupUpdateAction.

  const parentUpdates: ParentUpdate[] = [];

  for (const groupId of groupDiff.changed) {
    const prevGroup = groupDiff.prevGroupsById.get(groupId)!;
    const group = groupDiff.groupsById.get(groupId)!;

    const parentChanged = prevGroup.parentGroupId !== group.parentGroupId;
    const nameChanged = prevGroup.name !== group.name;

    if (!parentChanged && !nameChanged) continue;

    parentUpdates.push({
      groupId,
      from: prevGroup.parentGroupId,
      to: group.parentGroupId,
      nameChanged,
      newName: nameChanged ? group.name : undefined,
    });
  }

  const deps = buildOrderDependencies(parentUpdates, groupDiff.prevGroupsById);
  const orderedUpdates = topologicallySortUpdates(parentUpdates, deps);

  for (const u of orderedUpdates) {
    yield upsertSegmentGroupUpdateAction(
      u.groupId,
      {
        ...(u.nameChanged ? { name: u.newName } : {}),
        ...(u.from !== u.to ? { newParentId: u.to } : {}),
      },
      volumeTracingId,
    );
  }
}

function applyJournalDiffOnSegments(
  prevSegments: SegmentMap,
  newSegments: SegmentMap,
  journalDiff: SegmentJournalEntry[],
): SegmentMap {
  /*
   * All operations in journalDiff are applied on prevSegments
   * and a new SegmentMap is returned as a result.
   * See the docstring in uncachedDiffSegmentLists for an explanation
   * of the context.
   * `newSegments` is only needed to provide a safe fallback value
   * for the creationTime because the timestamp cannot be reliably
   * reconstructed otherwise.
   */
  for (const journalEntry of journalDiff) {
    const prevSourceSegment = prevSegments.getNullable(journalEntry.agglomerateId1);
    const fallbackCreationTime = newSegments.getNullable(journalEntry.agglomerateId1)?.creationTime;
    const updatedSourceProps = getUpdatedSourcePropsAfterMerge(
      journalEntry.agglomerateId1,
      journalEntry.agglomerateId2,
      prevSourceSegment,
      prevSegments.getNullable(journalEntry.agglomerateId2),
    );

    const newSourceSegment: Segment =
      prevSourceSegment != null
        ? {
            ...prevSourceSegment,
            ...updatedSourceProps,
          }
        : {
            id: journalEntry.agglomerateId1,
            creationTime: fallbackCreationTime ?? 0,
            name: null,
            color: null,
            groupId: null,
            isVisible: true,
            anchorPosition: undefined,
            metadata: [],
            ...updatedSourceProps,
          };

    // Note the immutability of set and delete.
    prevSegments = prevSegments.set(journalEntry.agglomerateId1, newSourceSegment);
    prevSegments = prevSegments.delete(journalEntry.agglomerateId2);
  }

  return prevSegments;
}
