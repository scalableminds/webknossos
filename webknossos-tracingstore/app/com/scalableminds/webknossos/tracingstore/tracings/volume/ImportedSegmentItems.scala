package com.scalableminds.webknossos.tracingstore.tracings.volume

import com.scalableminds.util.geometry.Vec3Int
import com.scalableminds.util.image.Color
import com.scalableminds.util.tools.{JsonAutoFormat, MathUtils}
import com.scalableminds.webknossos.datastore.VolumeTracing.Segment
import com.scalableminds.webknossos.datastore.helpers.{ProtoGeometryConversions, UnsignedLong}
import com.scalableminds.webknossos.datastore.models.AdditionalCoordinate
import com.scalableminds.webknossos.tracingstore.tracings.MetadataEntry

// A segment item that is imported along with volume data (see ImportVolumeDataVolumeAction).
case class ImportedSegment(
    id: UnsignedLong,
    anchorPosition: Option[Vec3Int] = None,
    additionalCoordinates: Option[Seq[AdditionalCoordinate]] = None,
    name: Option[String] = None,
    color: Option[Color] = None,
    groupId: Option[Int] = None,
    creationTime: Option[Long] = None,
    metadata: Option[Seq[MetadataEntry]] = None,
    isVisible: Option[Boolean] = None
) extends ProtoGeometryConversions derives JsonAutoFormat {
  def toProto: Segment =
    Segment(
      id.toLong,
      anchorPosition.map(vec3IntToProto),
      name,
      creationTime,
      colorOptToProto(color),
      groupId,
      AdditionalCoordinate.toProto(additionalCoordinates),
      metadata = MetadataEntry.toProtoMultiple(MetadataEntry.deduplicate(metadata)),
      isVisible = isVisible
    )

  def withSegmentId(newId: Long): ImportedSegment = this.copy(id = UnsignedLong(newId))
}

// The segment list and segment groups of an imported annotation file (see VolumeTracingController.importVolumeData).
// The segment ids refer to the ids of the imported volume data (before remapping), the group ids are the ones of the
// imported file and are remapped when they are merged into the existing segment groups.
case class ImportedSegmentItems(
    segments: Seq[ImportedSegment],
    segmentGroups: Seq[UpdateActionSegmentGroup]
) derives JsonAutoFormat {
  // Segment items whose id doesn't occur in the imported volume data are not remapped and keep their id.
  def largestSegmentIdOpt: Option[Long] =
    segments.map(_.id.toLong).reduceOption(MathUtils.maxUnsigned)

  /*
   * Applies the id map of the imported volume data (old id -> new id) to the segment items.
   * Segment items whose id doesn't occur in the imported volume data keep their id (they may refer to segments of
   * the fallback layer), unless that id was just assigned to another segment of the imported volume data. Then they
   * get a new id above all other ids, so that two unrelated imported segments are not merged.
   * largestSegmentIdOfData is the largest segment id of the volume after the import.
   */
  def remapSegmentIds(segmentIdMap: Map[Long, Long], largestSegmentIdOfData: Long): ImportedSegmentItems =
    if (segmentIdMap.isEmpty) this
    else {
      val newDataIds = segmentIdMap.values.toSet
      val keptIds = segments.map(_.id.toLong).filterNot(segmentIdMap.contains)
      val collidingIds = keptIds.filter(newDataIds.contains).distinct
      val largestId = (keptIds :+ largestSegmentIdOfData).reduce(MathUtils.maxUnsigned)
      // -1L is the largest uint64 id, there is no larger id that could be assigned.
      val reassignedIds =
        if (largestId == -1L) Map.empty[Long, Long]
        else collidingIds.zipWithIndex.map { case (id, index) => id -> (largestId + 1 + index) }.toMap
      this.copy(segments = segments.map { segment =>
        val id = segment.id.toLong
        segment.withSegmentId(segmentIdMap.getOrElse(id, reassignedIds.getOrElse(id, id)))
      })
    }
}
