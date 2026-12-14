import { mapGroupsDeep } from "libs/utils";
import isEqual from "lodash-es/isEqual";
import { AnnotationLayerEnum, type MetadataEntryProto } from "types/api_types";
import {
  type BatchableUpdateSegmentAction,
  setSegmentGroupsAction,
  updateSegmentAction,
} from "viewer/model/actions/volumetracing_actions";
import type { ParsedNmlVolume } from "viewer/model/helpers/nml_helpers";
import {
  forEachGroups,
  getMaximumGroupId,
} from "viewer/model/reducers/skeletontracing_reducer_helpers";
import {
  diffSegmentGroups,
  uncachedDiffSegmentLists,
} from "viewer/model/sagas/diffing/volume_diffing";
import {
  type ApplicableVolumeServerUpdateAction,
  ApplicableVolumeUpdateActionNamesHelperNamesList,
  updateLargestSegmentId,
  updateVolumeBucketDataHasChanged,
} from "viewer/model/sagas/volume/update_actions";
import type { Segment, SegmentGroup, StoreAnnotation, VolumeTracing } from "viewer/store";

/*
 * Merges two segment items with the same id. The existing entry wins wherever both entries define
 * a value, missing values are filled from the added entry. Metadata is merged per key with the
 * same rule and the earlier creation time is kept.
 * This mirrors SegmentListMerger.mergeTwoSegments in the backend, which is used when annotations are
 * merged or several files are uploaded at once.
 */
export function mergeTwoSegments(existing: Segment, added: Segment): Segment {
  const existingHasAnchorPosition = existing.anchorPosition != null;
  const existingMetadataKeys = new Set(existing.metadata.map((entry) => entry.key));
  const creationTimes = [existing.creationTime, added.creationTime].filter(
    (time): time is number => time != null,
  );
  return {
    ...existing,
    name: existing.name || added.name || existing.name,
    anchorPosition: existingHasAnchorPosition ? existing.anchorPosition : added.anchorPosition,
    additionalCoordinates: existingHasAnchorPosition
      ? existing.additionalCoordinates
      : added.additionalCoordinates,
    creationTime: creationTimes.length > 0 ? Math.min(...creationTimes) : existing.creationTime,
    color: existing.color ?? added.color,
    groupId: existing.groupId ?? added.groupId,
    metadata: [
      ...existing.metadata,
      ...added.metadata.filter((entry: MetadataEntryProto) => !existingMetadataKeys.has(entry.key)),
    ],
  };
}

export function hasSegmentItems(volume: ParsedNmlVolume): boolean {
  return volume.segments.length > 0 || volume.segmentGroups.length > 0;
}

/*
 * Wraps the segment items of an imported volume into a new top-level group (analogous to
 * wrapInNewGroup for trees). Segments that were not part of a group are moved into the new group.
 */
export function wrapSegmentItemsInNewGroup(
  volume: ParsedNmlVolume,
  wrappingGroupName: string,
): ParsedNmlVolume {
  if (!hasSegmentItems(volume)) {
    return volume;
  }
  // Only needs to be unique within the imported groups, because all imported groups get new
  // (reserved) ids when they are merged into the volume tracing (see getSegmentItemsImportActions).
  const wrappingGroupId = getMaximumGroupId(volume.segmentGroups) + 1;
  return {
    ...volume,
    segments: volume.segments.map((segment) => ({
      ...segment,
      groupId: segment.groupId ?? wrappingGroupId,
    })),
    segmentGroups: [
      {
        name: wrappingGroupName,
        groupId: wrappingGroupId,
        isExpanded: true,
        children: volume.segmentGroups,
      },
    ],
  };
}

// Returns the number of segment groups (including nested ones) of an imported volume, i.e., how
// many new group ids need to be reserved for importing it (see getSegmentItemsImportActions).
export function countSegmentGroups(volume: ParsedNmlVolume): number {
  let count = 0;
  forEachGroups(volume.segmentGroups, () => {
    count++;
  });
  return count;
}

/*
 * Assigns the given new ids to the imported segment groups and returns the merged group list
 * together with the imported segments (whose group ids are adapted accordingly).
 */
function mergeSegmentGroups(
  existingGroups: SegmentGroup[],
  importedVolume: ParsedNmlVolume,
  newGroupIds: number[],
): { segmentGroups: SegmentGroup[]; segments: Segment[] } {
  if (newGroupIds.length !== countSegmentGroups(importedVolume)) {
    throw new Error(
      `Expected ${countSegmentGroups(importedVolume)} new segment group ids, got ${newGroupIds.length}.`,
    );
  }
  const groupIdMap: Record<number, number> = {};
  let nextGroupIdIndex = 0;
  const importedGroups = mapGroupsDeep<SegmentGroup, SegmentGroup>(
    importedVolume.segmentGroups,
    (group, children) => {
      const newGroupId = newGroupIds[nextGroupIdIndex++];
      groupIdMap[group.groupId] = newGroupId;
      return { ...group, groupId: newGroupId, children };
    },
  );
  return {
    segmentGroups: [...existingGroups, ...importedGroups],
    segments: importedVolume.segments.map((segment) => ({
      ...segment,
      groupId: segment.groupId != null ? (groupIdMap[segment.groupId] ?? null) : null,
    })),
  };
}

/*
 * Computes the actions that import the segment list and segment groups of an NML volume into an
 * existing volume tracing, without changing any segment ids. Segments whose id already exists are
 * merged with mergeTwoSegments.
 * newGroupIds must contain one new id per imported segment group (see countSegmentGroups). They
 * have to be reserved via dispatchGetNewIdAsync, so that they don't clash with groups that other
 * users create at the same time in live collaboration.
 * The actions are batched so that the import can be undone in one step.
 */
export function getSegmentItemsImportActions(
  volumeTracing: VolumeTracing,
  importedVolume: ParsedNmlVolume,
  newGroupIds: number[],
): BatchableUpdateSegmentAction[] {
  if (!hasSegmentItems(importedVolume)) {
    return [];
  }
  const layerName = volumeTracing.tracingId;
  const { segmentGroups, segments } = mergeSegmentGroups(
    volumeTracing.segmentGroups,
    importedVolume,
    newGroupIds,
  );
  // Also merge duplicates within the imported list itself.
  const mergedById = new Map<bigint, Segment>();
  for (const segment of segments) {
    const alreadyImported = mergedById.get(segment.id);
    mergedById.set(
      segment.id,
      alreadyImported != null ? mergeTwoSegments(alreadyImported, segment) : segment,
    );
  }

  const segmentActions: BatchableUpdateSegmentAction[] = [];
  for (const importedSegment of mergedById.values()) {
    const existingSegment = volumeTracing.segments.getNullable(importedSegment.id);
    const newSegment =
      existingSegment != null
        ? mergeTwoSegments(existingSegment, importedSegment)
        : importedSegment;
    if (existingSegment != null && isEqual(existingSegment, newSegment)) {
      continue;
    }
    segmentActions.push(updateSegmentAction(importedSegment.id, newSegment, layerName));
  }
  const groupActions =
    importedVolume.segmentGroups.length > 0
      ? [setSegmentGroupsAction(segmentGroups, layerName)]
      : [];
  return [...groupActions, ...segmentActions];
}

export function getLargestSegmentIdOfVolume(volume: ParsedNmlVolume): bigint {
  return volume.segments.reduce(
    (largest, segment) => (segment.id > largest ? segment.id : largest),
    0n,
  );
}

export class VolumeLayerAssignmentError extends Error {
  name = "VolumeLayerAssignmentError";
}

/*
 * Determines which volume layer of the annotation each imported NML volume should be imported into.
 * - If the file contains a single volume, it is imported into the active volume layer.
 * - If the file contains multiple volumes, they are matched to the annotation's volume layers by
 *   name. If one of them cannot be matched, a VolumeLayerAssignmentError is thrown so that nothing
 *   is imported.
 * Only volumes that contain something to import should be passed. volumeCountOfFile is the number
 * of all volumes in the file (including the ones without anything to import), so that a single
 * remaining volume of a multi-volume file is still matched by name.
 */
export function assignVolumesToLayers(
  volumes: ParsedNmlVolume[],
  volumeCountOfFile: number,
  annotation: StoreAnnotation,
  activeVolumeTracing: VolumeTracing | null | undefined,
): Array<{ volume: ParsedNmlVolume; volumeTracing: VolumeTracing }> {
  if (volumes.length === 0) {
    return [];
  }
  if (annotation.volumes.length === 0) {
    throw new VolumeLayerAssignmentError(
      "This annotation does not contain a volume layer to import the segments and volume data into. Add a volume layer to this annotation first, or upload the files via the dashboard to create a new annotation.",
    );
  }
  if (volumeCountOfFile === 1) {
    if (activeVolumeTracing == null) {
      throw new VolumeLayerAssignmentError(
        "No editable volume layer is active to import the segments and volume data into. Please make sure that an editable volume layer is visible and try again.",
      );
    }
    return [{ volume: volumes[0], volumeTracing: activeVolumeTracing }];
  }

  const assignments = [];
  const unmatchedNames = [];
  const assignedTracingIds = new Set<string>();
  for (const volume of volumes) {
    const layer = annotation.annotationLayers.find(
      (layer) =>
        layer.typ === AnnotationLayerEnum.Volume &&
        volume.name != null &&
        layer.name === volume.name,
    );
    const volumeTracing =
      layer != null ? annotation.volumes.find((v) => v.tracingId === layer.tracingId) : null;
    if (volumeTracing == null || assignedTracingIds.has(volumeTracing.tracingId)) {
      unmatchedNames.push(volume.name ?? "(unnamed)");
      continue;
    }
    assignedTracingIds.add(volumeTracing.tracingId);
    assignments.push({ volume, volumeTracing });
  }
  if (unmatchedNames.length > 0) {
    throw new VolumeLayerAssignmentError(
      `The imported file contains multiple volume layers, which are matched to the volume layers of this annotation by name. No matching volume layer was found for: ${unmatchedNames.join(", ")}. Rename the volume layers of this annotation accordingly and try again.`,
    );
  }
  return assignments;
}

/*
 * Returns the update actions that transform the segment items (segments, segment groups and the
 * largest segment id) of localTracing into the ones of serverTracing.
 * This is used to adopt changes the server made to the segment items (e.g., when importing volume
 * data, the server merges the imported segment list). Like changes of other users in live
 * collaboration, the actions are meant to be applied via applyVolumeUpdateActionsFromServerAction
 * while forwarding, so that they are not diffed into the save queue again. Setting the segments
 * directly (e.g., via setSegmentsAction) doesn't work in that window, because the rebase edit guard
 * drops such user editing actions (see rebase_edit_guard.ts).
 */
export function getActionsToAdoptServerSegmentItems(
  localTracing: VolumeTracing,
  serverTracing: VolumeTracing,
): ApplicableVolumeServerUpdateAction[] {
  const { tracingId } = localTracing;
  const diffActions = [
    // The groups must be updated before the segments. Otherwise, a segment would be added to a
    // group that doesn't exist yet, and applying the next group action would move the segment to
    // the root group (see removeMissingGroupsFromSegments).
    ...diffSegmentGroups(localTracing.segmentGroups, serverTracing.segmentGroups, tracingId),
    // Passing the same journal twice, because the server state doesn't contain merge operations
    // that would need to be replayed.
    ...uncachedDiffSegmentLists(
      tracingId,
      localTracing.segments,
      serverTracing.segments,
      localTracing.segmentJournal,
      localTracing.segmentJournal,
    ),
    ...(serverTracing.largestSegmentId !== localTracing.largestSegmentId
      ? [updateLargestSegmentId(serverTracing.largestSegmentId, tracingId)]
      : []),
    // Importing volume data writes buckets, so the server marks the bucket data as changed.
    ...(serverTracing.volumeBucketDataHasChanged === true &&
    localTracing.volumeBucketDataHasChanged !== true
      ? [updateVolumeBucketDataHasChanged(true, tracingId)]
      : []),
  ];
  const unsupportedActions = diffActions.filter(
    (action) => !ApplicableVolumeUpdateActionNamesHelperNamesList.includes(action.name),
  );
  if (unsupportedActions.length > 0) {
    // The segment differ should only emit actions the frontend can apply. Fail loudly instead of
    // silently ending up with a diverged segment list.
    throw new Error(
      `Cannot adopt segment items from server: unsupported update actions ${unsupportedActions
        .map((action) => action.name)
        .join(", ")}.`,
    );
  }
  return diffActions.map((action) => ({
    ...action,
    value: {
      ...action.value,
      // These fields are only informational and not used when applying the actions.
      actionTimestamp: Date.now(),
      actionAuthorId: "me",
    },
  })) as ApplicableVolumeServerUpdateAction[];
}
