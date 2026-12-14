package com.scalableminds.webknossos.tracingstore.tracings.volume

import com.scalableminds.webknossos.datastore.VolumeTracing.Segment

import scala.collection.mutable

// Merges segment lists when two volume tracings are combined (annotation upload of several files, annotation
// merge, viewer import). If both lists contain a segment with the same id, the entries are merged field by
// field instead of dropping one of them: the existing entry (A) wins wherever both entries define a value,
// missing values are filled from the added entry (B). Metadata is merged per key with the same rule. The
// earlier creation time is kept. The same rule is implemented in the frontend (segment_import_helpers.ts).
object SegmentListMerger {

  def mergeSegmentLists(segmentsA: Seq[Segment], segmentsB: Seq[Segment]): Seq[Segment] = {
    val mergedById = mutable.LinkedHashMap[Long, Segment]()
    (segmentsA ++ segmentsB).foreach { segment =>
      mergedById.updateWith(segment.segmentId) {
        case Some(existing) => Some(mergeTwoSegments(existing, segment))
        case None           => Some(segment)
      }
    }
    mergedById.values.toSeq
  }

  def mergeTwoSegments(existing: Segment, added: Segment): Segment = {
    val (anchorPosition, anchorPositionAdditionalCoordinates) =
      if (existing.anchorPosition.isDefined)
        (existing.anchorPosition, existing.anchorPositionAdditionalCoordinates)
      else (added.anchorPosition, added.anchorPositionAdditionalCoordinates)
    val existingMetadataKeys = existing.metadata.map(_.key).toSet
    existing.copy(
      name = existing.name.filter(_.nonEmpty).orElse(added.name.filter(_.nonEmpty)).orElse(existing.name),
      anchorPosition = anchorPosition,
      anchorPositionAdditionalCoordinates = anchorPositionAdditionalCoordinates,
      creationTime = (existing.creationTime ++ added.creationTime).minOption,
      color = existing.color.orElse(added.color),
      groupId = existing.groupId.orElse(added.groupId),
      metadata = existing.metadata ++ added.metadata.filterNot(entry => existingMetadataKeys.contains(entry.key)),
      isVisible = existing.isVisible.orElse(added.isVisible)
    )
  }
}
