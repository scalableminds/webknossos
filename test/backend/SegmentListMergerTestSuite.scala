package backend

import com.scalableminds.util.tools.JsonHelper
import com.scalableminds.webknossos.datastore.MetadataEntry.MetadataEntryProto
import com.scalableminds.webknossos.datastore.VolumeTracing.{Segment, SegmentGroup}
import com.scalableminds.webknossos.datastore.geometry.{ColorProto, Vec3IntProto}
import com.scalableminds.webknossos.datastore.helpers.UnsignedLong
import com.scalableminds.webknossos.tracingstore.tracings.volume.{
  ImportVolumeDataVolumeAction,
  ImportedSegment,
  ImportedSegmentItems,
  SegmentListMerger,
  UpdateActionSegmentGroup
}
import org.scalatest.wordspec.AnyWordSpec

class SegmentListMergerTestSuite extends AnyWordSpec {

  private def stringEntry(key: String, value: String) = MetadataEntryProto(key, stringValue = Some(value))

  "SegmentListMerger.mergeSegmentLists" should {
    "keep all segments with distinct ids in order" in {
      val merged = SegmentListMerger.mergeSegmentLists(Seq(Segment(1), Segment(3)), Seq(Segment(2)))
      assert(merged.map(_.segmentId) == Seq(1L, 3L, 2L))
    }

    "merge segments with the same id, letting the existing entry win and filling missing values" in {
      val existing = Segment(
        5,
        name = Some("existing"),
        creationTime = Some(200),
        metadata = Seq(stringEntry("a", "existing"))
      )
      val added = Segment(
        5,
        anchorPosition = Some(Vec3IntProto(1, 2, 3)),
        name = Some("added"),
        creationTime = Some(100),
        color = Some(ColorProto(1, 0, 0, 1)),
        groupId = Some(7),
        metadata = Seq(stringEntry("a", "added"), stringEntry("b", "added"))
      )
      val merged = SegmentListMerger.mergeSegmentLists(Seq(existing), Seq(added))
      assert(merged.length == 1)
      val segment = merged.head
      assert(segment.name.contains("existing"))
      assert(segment.anchorPosition.contains(Vec3IntProto(1, 2, 3)))
      assert(segment.creationTime.contains(100))
      assert(segment.color.contains(ColorProto(1, 0, 0, 1)))
      assert(segment.groupId.contains(7))
      assert(segment.metadata == Seq(stringEntry("a", "existing"), stringEntry("b", "added")))
    }

    "treat an empty name as missing" in {
      val merged =
        SegmentListMerger.mergeSegmentLists(Seq(Segment(5, name = Some(""))), Seq(Segment(5, name = Some("b"))))
      assert(merged.head.name.contains("b"))
    }

    "also merge duplicates within the added list" in {
      val merged =
        SegmentListMerger.mergeSegmentLists(Seq.empty, Seq(Segment(5), Segment(5, name = Some("second"))))
      assert(merged == Seq(Segment(5, name = Some("second"))))
    }
  }

  "ImportVolumeDataVolumeAction" should {
    "merge imported segment items, remapping the imported group ids" in {
      val tracing = Dummies.volumeTracing.copy(
        segments = Seq(Segment(1, name = Some("existing"), groupId = Some(1))),
        segmentGroups = Seq(SegmentGroup("existing group", 1, Seq.empty))
      )
      val importedItems = ImportedSegmentItems(
        segments = Seq(
          ImportedSegment(UnsignedLong(1), name = Some("imported"), groupId = Some(1)),
          ImportedSegment(UnsignedLong(2), name = Some("new"), groupId = Some(1))
        ),
        segmentGroups = Seq(UpdateActionSegmentGroup("imported group", 1, None, List.empty))
      )
      val updated =
        ImportVolumeDataVolumeAction("tracingId", Some(UnsignedLong(10)), Some(importedItems)).applyOn(tracing)

      assert(updated.largestSegmentId.contains(10))
      assert(updated.segmentGroups.map(g => (g.name, g.groupId)) == Seq(("existing group", 1), ("imported group", 2)))
      assert(
        updated.segments.map(s => (s.segmentId, s.name, s.groupId)) == Seq(
          (1L, Some("existing"), Some(1)),
          (2L, Some("new"), Some(2))
        )
      )
    }

    "remap the segment ids of imported segment items that occur in the id map" in {
      val items =
        ImportedSegmentItems(Seq(ImportedSegment(UnsignedLong(1)), ImportedSegment(UnsignedLong(2))), Seq.empty)
      assert(
        items.remapSegmentIds(Map(1L -> 11L), largestSegmentIdOfData = 11).segments.map(_.id.toLong) == Seq(11L, 2L)
      )
    }

    "give segment items without voxels a new id if their id was just assigned to imported volume data" in {
      // The imported voxel ids 1 and 2 become 11 and 12. The segment items 11 and 30 have no voxels.
      // 11 collides with the new id of voxel id 1 and is moved above all ids (30), 30 is kept.
      val items = ImportedSegmentItems(
        Seq(
          ImportedSegment(UnsignedLong(1)),
          ImportedSegment(UnsignedLong(11)),
          ImportedSegment(UnsignedLong(30)),
          ImportedSegment(UnsignedLong(11))
        ),
        Seq.empty
      )
      val remapped = items.remapSegmentIds(Map(1L -> 11L, 2L -> 12L), largestSegmentIdOfData = 12)
      assert(remapped.segments.map(_.id.toLong) == Seq(11L, 31L, 30L, 31L))
    }

    "not change any ids if the volume data was not remapped" in {
      val items = ImportedSegmentItems(Seq(ImportedSegment(UnsignedLong(5))), Seq.empty)
      assert(items.remapSegmentIds(Map.empty, largestSegmentIdOfData = 5) == items)
    }

    "determine the largest segment id of imported segment items, treating ids as unsigned" in {
      val items = ImportedSegmentItems(
        Seq(ImportedSegment(UnsignedLong(5)), ImportedSegment(UnsignedLong(-1L)), ImportedSegment(UnsignedLong(7))),
        Seq.empty
      )
      assert(items.largestSegmentIdOpt.contains(-1L)) // -1L is the largest uint64 id
      assert(ImportedSegmentItems(Seq.empty, Seq.empty).largestSegmentIdOpt.isEmpty)
    }

    "keep the visibility of imported segments" in
      assert(ImportedSegment(UnsignedLong(1), isVisible = Some(false)).toProto.isVisible.contains(false))

    "be deserializable without segment items (as persisted by older versions)" in {
      val action = JsonHelper.parseAs[ImportVolumeDataVolumeAction](
        """{"actionTracingId": "tracingId", "largestSegmentId": 5}"""
      )
      assert(action.toOption.exists(_.importedSegmentItems.isEmpty))
    }
  }
}
