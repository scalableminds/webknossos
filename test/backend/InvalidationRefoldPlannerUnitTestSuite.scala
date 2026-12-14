package backend

import com.scalableminds.util.box.{Box, Failure, Full}
import com.scalableminds.util.geometry.Vec3Int
import com.scalableminds.util.objectid.ObjectId
import com.scalableminds.webknossos.datastore.helpers.UnsignedLong
import com.scalableminds.webknossos.datastore.models.BucketPosition
import com.scalableminds.webknossos.datastore.models.annotation.AnnotationLayerType
import com.scalableminds.webknossos.tracingstore.annotation.{
  DeleteLayerAnnotationAction,
  RevertToVersionAnnotationAction,
  UpdateAction
}
import com.scalableminds.webknossos.tracingstore.tracings.volume.InvalidationRefoldPlanner.*
import com.scalableminds.webknossos.tracingstore.tracings.volume.{
  CompactVolumeUpdateAction,
  DeleteSegmentDataVolumeAction,
  EagerUpdateBucketVolumeAction,
  InvalidateUpdateActionsFromVersionVolumeAction,
  RevalidateUpdateActionsFromVersionVolumeAction,
  UpdateActionsValidityVolumeAction,
  UpdateBucketPartialVolumeAction,
  UpdateMappingNameVolumeAction
}
import org.scalatest.wordspec.AnyWordSpec

class InvalidationRefoldPlannerUnitTestSuite extends AnyWordSpec {

  private val tracingId = "volumeTracingId"
  private val otherTracingId = "otherTracingId"
  private val me = ObjectId.generate
  private val bob = ObjectId.generate
  private val mag1 = Vec3Int.ones

  private val bucketA = Vec3Int(0, 0, 0)
  private val bucketB = Vec3Int(32, 0, 0)
  private val bucketC = Vec3Int(64, 0, 0)

  private def bucketPosition(position: Vec3Int, mag: Vec3Int = mag1): BucketPosition =
    BucketPosition(position.x, position.y, position.z, mag, None)

  // The runs payload only identifies the action in these tests.
  private def stroke(
      tag: String,
      position: Vec3Int,
      author: ObjectId = me,
      mag: Vec3Int = mag1,
      tracing: String = tracingId
  ): UpdateBucketPartialVolumeAction =
    UpdateBucketPartialVolumeAction(tracing, position, mag, None, tag, actionAuthorId = Some(author))

  private def invalidationMarker(invalidatedVersion: Long, tracing: String = tracingId) =
    InvalidateUpdateActionsFromVersionVolumeAction(tracing, invalidatedVersion)

  private def revalidationMarker(revalidatedVersion: Long, tracing: String = tracingId) =
    RevalidateUpdateActionsFromVersionVolumeAction(tracing, revalidatedVersion)

  private def eager(position: Vec3Int) =
    EagerUpdateBucketVolumeAction(position, 32, mag1, None, None, tracingId)

  private def deleteSegment(id: Long) = DeleteSegmentDataVolumeAction(UnsignedLong(id), tracingId)

  private def tags(steps: Box[Seq[RefoldStep]]): Seq[String] = steps.toOption.get.map {
    case ApplyVoxelRunsStep(a) => a.voxelRunsBase64
    case DeleteSegmentStep(id) => s"delete$id"
  }

  /*
   * Reference semantics, independent of the planner: the steps that make up content(b, X) for a fold from empty,
   * where X is the stream position (inclusive) and inv(X) are the versions whose last marker up to X invalidates them.
   */
  private def definitionalContent(
      groups: Seq[(Long, Seq[UpdateAction])],
      bucket: BucketPosition,
      upTo: StreamPosition
  ): Seq[String] = {
    val positioned = groups.sortBy(_._1).flatMap { case (v, actions) =>
      actions.zipWithIndex.map { case (a, i) => (StreamPosition(v, i), a) }
    }
    val upToX = positioned.filter { case (p, _) => StreamPosition.ordering.lteq(p, upTo) }
    val inv = upToX.collect { case (_, m: UpdateActionsValidityVolumeAction) =>
      (m.markedVersion, m.isInstanceOf[InvalidateUpdateActionsFromVersionVolumeAction])
    }.foldLeft(Map.empty[Long, Boolean]) { case (last, (version, invalidates)) => last.updated(version, invalidates) }
      .collect { case (version, true) => version }
      .toSet
    upToX.collect {
      case (p, a: UpdateBucketPartialVolumeAction) if a.bucketPosition == bucket && !inv.contains(p.version) =>
        a.voxelRunsBase64
      case (_, d: DeleteSegmentDataVolumeAction) => s"delete${d.id.toLong}"
    }
  }

  private def endOf(version: Long): StreamPosition = StreamPosition(version, Int.MaxValue)

  /*
   * Plans like InvalidationRefoldService does, with the materialized bucket states given as the set of versions S at
   * which bucket b has a materialization (content(b, S)). Returns the planned content of b after the marker.
   */
  private def plannedContent(
      groups: Seq[(Long, Seq[UpdateAction])],
      bucket: BucketPosition,
      markerPosition: StreamPosition,
      markedVersion: Long,
      materializedVersions: Set[Long]
  ): (Long, Seq[String]) = {
    val allMarkers = markers(groups, tracingId, markerPosition)
    def touchesBucket(w: Long) = touches(groups.find(_._1 == w).map(_._2).getOrElse(Seq.empty), tracingId, bucket)
    def baseAt(point: Long): Long = {
      val s = materializedVersions.filter(_ <= point).maxOption.getOrElse(0L)
      backtrackTo(s, allMarkers, touchesBucket) match {
        case Some(olderPoint) => baseAt(olderPoint)
        case None             => s
      }
    }
    val base = baseAt(markedVersion - 1)
    val baseContent = definitionalContent(groups, bucket, endOf(base))
    (base, baseContent ++ tags(refoldSteps(groups, tracingId, bucket, base, markerPosition)))
  }

  "refoldSteps and backtrackTo" should {

    // Slides "Goal": bucket C. I paint v6, Bob paints v7 (overlapping), then I undo v6 at v8.
    val goalGroups: Seq[(Long, Seq[UpdateAction])] = Seq(
      1L -> Seq(stroke("v1", bucketC)),
      2L -> Seq(stroke("v2", bucketA)),
      3L -> Seq(stroke("v3", bucketC)),
      4L -> Seq(stroke("v4", bucketB)),
      5L -> Seq(stroke("v5", bucketC)),
      6L -> Seq(stroke("v6", bucketC), stroke("v6b", bucketA)),
      7L -> Seq(stroke("v7", bucketC, author = bob)),
      8L -> Seq(invalidationMarker(6))
    )

    "skip the invalidated version and keep later edits" in {
      val steps = refoldSteps(goalGroups, tracingId, bucketPosition(bucketC), 5, StreamPosition(8, 0))
      assert(tags(steps) == Seq("v7"))
      val fromOlderBase = refoldSteps(goalGroups, tracingId, bucketPosition(bucketC), 1, StreamPosition(8, 0))
      assert(tags(fromOlderBase) == Seq("v3", "v5", "v7"))
    }

    "only consider buckets touched by the invalidated version" in {
      assert(affectedBuckets(goalGroups(5)._2, tracingId).toSet == Set(bucketC, bucketA).map(bucketPosition(_)))
      assert(affectedBuckets(goalGroups(5)._2, otherTracingId).isEmpty)
    }

    "treat absent and empty additional coordinates as the same bucket" in {
      val withEmptyCoordinates = stroke("v6", bucketC).copy(additionalCoordinates = Some(Seq.empty))
      assert(touches(Seq(withEmptyCoordinates), tracingId, bucketPosition(bucketC)))
      val steps = refoldSteps(
        Seq(5L -> Seq(withEmptyCoordinates), 6L -> Seq(invalidationMarker(4))),
        tracingId,
        bucketPosition(bucketC),
        4,
        StreamPosition(6, 0)
      )
      assert(tags(steps) == Seq("v6"))
    }

    "give partial and whole-bucket updates the same position with absent or empty additional coordinates" in {
      val strokeWithEmptyCoordinates = stroke("v1", bucketC).copy(additionalCoordinates = Some(Seq.empty))
      val eagerWithEmptyCoordinates = eager(bucketC).copy(additionalCoordinates = Some(Seq.empty))
      assert(strokeWithEmptyCoordinates.bucketPosition == bucketPosition(bucketC))
      assert(eagerWithEmptyCoordinates.bucketPosition == bucketPosition(bucketC))
      // A whole-bucket update without additional coordinates still blocks the re-fold of a stroke with an empty list.
      val withEager: Seq[(Long, Seq[UpdateAction])] =
        Seq(1L -> Seq(strokeWithEmptyCoordinates), 2L -> Seq(eager(bucketC)), 3L -> Seq(invalidationMarker(1)))
      assert(
        refoldSteps(withEager, tracingId, strokeWithEmptyCoordinates.bucketPosition, 0, StreamPosition(3, 0))
          .isInstanceOf[Failure]
      )
    }

    "not backtrack from a base older than the invalidated version" in {
      val m = markers(goalGroups, tracingId, StreamPosition(8, 0))
      assert(backtrackTo(5, m, _ => true).isEmpty)
    }

    "backtrack from a base that folded the invalidated version" in {
      val m = markers(goalGroups, tracingId, StreamPosition(8, 0))
      assert(backtrackTo(7, m, _ => true).contains(5L))
      // Version 6 did not touch this bucket, so the base stays usable.
      assert(backtrackTo(7, m, _ => false).isEmpty)
    }

    // Slides "Simulator 3": a later invalidation marker makes several older materializations unusable.
    "backtrack across several invalidation markers" in {
      val groups: Seq[(Long, Seq[UpdateAction])] = Seq(
        1L -> Seq(stroke("v1", bucketC)),
        2L -> Seq(stroke("v2", bucketC)),
        3L -> Seq(stroke("v3", bucketC)),
        4L -> Seq(stroke("v4", bucketC)),
        5L -> Seq(invalidationMarker(3)),
        6L -> Seq(stroke("v6", bucketC)),
        7L -> Seq(invalidationMarker(2))
      )
      val invalidationMarkerPosition = StreamPosition(7, 0)
      val m = markers(groups, tracingId, invalidationMarkerPosition)
      // Materialized at 4 (folded 2 and 3): the invalidation marker at 5 for 3 forces a backtrack to 2, the one at 7
      // for 2 to 1.
      assert(backtrackTo(4, m, _ => true).contains(1L))
      assert(backtrackTo(1, m, _ => true).isEmpty)
      // From base 1, the fold skips both 2 and 3.
      assert(
        tags(refoldSteps(groups, tracingId, bucketPosition(bucketC), 1, invalidationMarkerPosition)) == Seq("v4", "v6")
      )
      // From a base at 5 (already without 3), only 2 forces a backtrack.
      assert(backtrackTo(6, m, _ => true).contains(1L))
    }

    "ignore invalidation markers after the one being applied, and of other tracings" in {
      val groups: Seq[(Long, Seq[UpdateAction])] = Seq(
        1L -> Seq(stroke("v1", bucketC)),
        2L -> Seq(stroke("v2", bucketC)),
        3L -> Seq(invalidationMarker(1, tracing = otherTracingId), invalidationMarker(2), invalidationMarker(1))
      )
      val m = markers(groups, tracingId, StreamPosition(3, 1))
      assert(m == Seq(InvalidationMarker(StreamPosition(3, 1), 2)))
      assert(tags(refoldSteps(groups, tracingId, bucketPosition(bucketC), 1, StreamPosition(3, 1))) == Seq())
      assert(tags(refoldSteps(groups, tracingId, bucketPosition(bucketC), 0, StreamPosition(3, 1))) == Seq("v1"))
    }

    "replay actions in the invalidation marker's own group that precede it, but not those after it" in {
      val groups: Seq[(Long, Seq[UpdateAction])] = Seq(
        1L -> Seq(stroke("v1", bucketC)),
        2L -> Seq(stroke("v2", bucketC)),
        3L -> Seq(stroke("v3-before", bucketC), invalidationMarker(2), stroke("v3-after", bucketC))
      )
      assert(
        tags(refoldSteps(groups, tracingId, bucketPosition(bucketC), 1, StreamPosition(3, 1))) == Seq("v3-before")
      )
    }

    "replay deleteSegmentData, of this tracing only" in {
      val groups: Seq[(Long, Seq[UpdateAction])] = Seq(
        1L -> Seq(stroke("v1", bucketC)),
        2L -> Seq(stroke("v2", bucketC)),
        3L -> Seq(deleteSegment(5), deleteSegment(6).copy(actionTracingId = otherTracingId)),
        4L -> Seq(invalidationMarker(2))
      )
      assert(
        tags(refoldSteps(groups, tracingId, bucketPosition(bucketC), 1, StreamPosition(4, 0))) == Seq("delete5")
      )
    }

    "keep mags apart" in {
      val mag2 = Vec3Int(2, 2, 2)
      val groups: Seq[(Long, Seq[UpdateAction])] = Seq(
        1L -> Seq(stroke("v1-mag1", bucketA), stroke("v1-mag2", bucketA, mag = mag2)),
        2L -> Seq(invalidationMarker(1))
      )
      assert(affectedBuckets(groups.head._2, tracingId).length == 2)
      assert(tags(refoldSteps(groups, tracingId, bucketPosition(bucketA, mag2), 0, StreamPosition(2, 0))) == Seq())
    }

    "refuse to fold across a whole-bucket update of the bucket, or a revert" in {
      val withEager: Seq[(Long, Seq[UpdateAction])] =
        Seq(1L -> Seq(stroke("v1", bucketC)), 2L -> Seq(eager(bucketC)), 3L -> Seq(invalidationMarker(1)))
      assert(refoldSteps(withEager, tracingId, bucketPosition(bucketC), 0, StreamPosition(3, 0)).isInstanceOf[Failure])
      assert(refoldSteps(withEager, tracingId, bucketPosition(bucketA), 0, StreamPosition(3, 0)).isInstanceOf[Full[?]])
      val withRevert: Seq[(Long, Seq[UpdateAction])] =
        Seq(
          1L -> Seq(stroke("v1", bucketC)),
          2L -> Seq(RevertToVersionAnnotationAction(0)),
          3L -> Seq(invalidationMarker(1))
        )
      assert(
        refoldSteps(withRevert, tracingId, bucketPosition(bucketC), 0, StreamPosition(3, 0)).isInstanceOf[Failure]
      )
    }

    "apply a revalidated version again, also across other edits" in {
      val groups: Seq[(Long, Seq[UpdateAction])] = Seq(
        1L -> Seq(stroke("v1", bucketC)),
        2L -> Seq(stroke("v2", bucketC)),
        3L -> Seq(invalidationMarker(2)),
        4L -> Seq(stroke("v4", bucketC, author = bob)),
        5L -> Seq(revalidationMarker(2))
      )
      val revalidationPosition = StreamPosition(5, 0)
      assert(tags(refoldSteps(groups, tracingId, bucketPosition(bucketC), 1, revalidationPosition)) == Seq("v2", "v4"))
      val m = markers(groups, tracingId, revalidationPosition)
      assert(m == Seq(InvalidationMarker(StreamPosition(3, 0), 2), RevalidationMarker(revalidationPosition, 2)))
      // A base materialized while v2 was invalidated lacks it, so it is not usable.
      assert(backtrackTo(4, m, _ => true).contains(1L))
      assert(backtrackTo(3, m, _ => true).contains(1L))
      assert(backtrackTo(1, m, _ => true).isEmpty)
      // Before the revalidation, v2 is still skipped.
      assert(tags(refoldSteps(groups, tracingId, bucketPosition(bucketC), 1, StreamPosition(4, 0))) == Seq("v4"))
    }

    "let the last marker of a version win when undoing and redoing repeatedly" in {
      val groups: Seq[(Long, Seq[UpdateAction])] = Seq(
        1L -> Seq(stroke("v1", bucketC)),
        2L -> Seq(invalidationMarker(1)),
        3L -> Seq(revalidationMarker(1), invalidationMarker(1)),
        4L -> Seq(revalidationMarker(1))
      )
      assert(tags(refoldSteps(groups, tracingId, bucketPosition(bucketC), 0, StreamPosition(3, 1))) == Seq())
      assert(tags(refoldSteps(groups, tracingId, bucketPosition(bucketC), 0, StreamPosition(3, 0))) == Seq("v1"))
      assert(tags(refoldSteps(groups, tracingId, bucketPosition(bucketC), 0, StreamPosition(4, 0))) == Seq("v1"))
    }

    "match the definition of content(b, X) for every choice of materialized versions, with revalidations" in {
      val groups: Seq[(Long, Seq[UpdateAction])] = Seq(
        1L -> Seq(stroke("v1", bucketC)),
        2L -> Seq(stroke("v2", bucketC), stroke("v2a", bucketA)),
        3L -> Seq(stroke("v3", bucketA)),
        4L -> Seq(invalidationMarker(2), stroke("v4", bucketC)),
        5L -> Seq(stroke("v5", bucketC, author = bob), deleteSegment(1)),
        6L -> Seq(invalidationMarker(3)),
        7L -> Seq(revalidationMarker(2), stroke("v7", bucketA)),
        8L -> Seq(stroke("v8", bucketC)),
        9L -> Seq(stroke("v9-before", bucketA), revalidationMarker(3), stroke("v9-after", bucketC))
      )
      for {
        (markerPosition, markedVersion) <- Seq((StreamPosition(7, 0), 2L), (StreamPosition(9, 1), 3L))
        bucket <- Seq(bucketA, bucketC).map(bucketPosition(_))
        materialized <- (1L until markerPosition.version).toSet.subsets()
      } {
        val (base, planned) = plannedContent(groups, bucket, markerPosition, markedVersion, materialized)
        assert(base < markedVersion)
        assert(
          planned == definitionalContent(groups, bucket, markerPosition),
          s"marker at $markerPosition, bucket $bucket, materialized at ${materialized.toSeq.sorted}, base $base"
        )
      }
    }

    "match the definition of content(b, X) for every choice of materialized versions" in {
      val groups: Seq[(Long, Seq[UpdateAction])] = Seq(
        1L -> Seq(stroke("v1", bucketC)),
        2L -> Seq(stroke("v2", bucketC), stroke("v2a", bucketA)),
        3L -> Seq(stroke("v3", bucketA)),
        4L -> Seq(stroke("v4", bucketC)),
        5L -> Seq(invalidationMarker(2), stroke("v5", bucketC)),
        6L -> Seq(stroke("v6", bucketC, author = bob), deleteSegment(1)),
        7L -> Seq(stroke("v7", bucketC), stroke("v7a", bucketA)),
        8L -> Seq(invalidationMarker(4)),
        9L -> Seq(stroke("v9", bucketA)),
        10L -> Seq(stroke("v10-before", bucketC), invalidationMarker(7), stroke("v10-after", bucketC))
      )
      val invalidationMarkerPosition = StreamPosition(10, 1)
      val candidateVersions = (1L to 9L).toSet
      for {
        bucket <- Seq(bucketA, bucketC).map(bucketPosition(_))
        materialized <- candidateVersions.subsets()
      } {
        val (base, planned) = plannedContent(groups, bucket, invalidationMarkerPosition, 7, materialized)
        assert(base < 7)
        assert(
          planned == definitionalContent(groups, bucket, invalidationMarkerPosition),
          s"bucket $bucket, materialized at ${materialized.toSeq.sorted}, base $base"
        )
      }
    }
  }

  "validate" should {

    val groups: Seq[(Long, Seq[UpdateAction])] = Seq(
      3L -> Seq(stroke("v3", bucketA, author = bob)),
      4L -> Seq(stroke("v4", bucketC), deleteSegment(3)),
      5L -> Seq(stroke("v5", bucketB, author = bob)),
      6L -> Seq(stroke("v6", bucketC, author = bob))
    )

    def validateAt(
        t: StreamPosition,
        markerAction: UpdateActionsValidityVolumeAction,
        groupT: Seq[UpdateAction],
        author: Option[ObjectId] = Some(me),
        earlierGroups: Seq[(Long, Seq[UpdateAction])] = groups,
        earliestAccessibleVersion: Long = 0
    ): Box[Unit] =
      validate(markerAction, t, author, earliestAccessibleVersion, earlierGroups :+ (t.version -> groupT))

    "accept an invalidation marker for an own stroke with later partial edits in between" in
      assert(validateAt(StreamPosition(7, 0), invalidationMarker(4), Seq(invalidationMarker(4))) == Full(()))

    "accept several invalidation markers in one group, mixed with other lazy actions" in {
      val groupT = Seq(stroke("v7", bucketA), invalidationMarker(4), invalidationMarker(6))
      assert(validateAt(StreamPosition(7, 1), invalidationMarker(4), groupT) == Full(()))
      assert(validateAt(StreamPosition(7, 2), invalidationMarker(6), groupT, author = Some(bob)) == Full(()))
    }

    "reject an invalidation marker for another user's stroke" in
      assert(validateAt(StreamPosition(7, 0), invalidationMarker(3), Seq(invalidationMarker(3))).isInstanceOf[Failure])

    "reject an invalidation marker without author" in {
      assert(
        validateAt(StreamPosition(7, 0), invalidationMarker(3), Seq(invalidationMarker(3)), author = None)
          .isInstanceOf[Failure]
      )
      assert(
        validateAt(StreamPosition(7, 0), invalidationMarker(4), Seq(invalidationMarker(4)), author = None)
          .isInstanceOf[Failure]
      )
    }

    "let anyone invalidate a version without author" in {
      val authorless = Seq(4L -> Seq(stroke("v4", bucketC).copy(actionAuthorId = None)))
      assert(
        validateAt(
          StreamPosition(5, 0),
          invalidationMarker(4),
          Seq(invalidationMarker(4)),
          earlierGroups = authorless
        ) == Full(())
      )
      assert(
        validateAt(
          StreamPosition(5, 0),
          invalidationMarker(4),
          Seq(invalidationMarker(4)),
          Some(bob),
          earlierGroups = authorless
        ) ==
          Full(())
      )
    }

    "reject when the layer was deleted or got an editable mapping in between" in {
      val deleted = DeleteLayerAnnotationAction(tracingId, "layer", AnnotationLayerType.Volume)
      assert(
        validateAt(StreamPosition(7, 1), invalidationMarker(4), Seq(deleted, invalidationMarker(4)))
          .isInstanceOf[Failure]
      )
      val editable = UpdateMappingNameVolumeAction(Some("mapping"), Some(true), None, tracingId, None)
      assert(
        validateAt(
          StreamPosition(8, 0),
          invalidationMarker(4),
          Seq(invalidationMarker(4)),
          earlierGroups = groups :+ (7L -> Seq(editable))
        ).isInstanceOf[Failure]
      )
      // Deleting another layer is fine.
      val otherDeleted = deleted.copy(tracingId = otherTracingId)
      assert(
        validateAt(StreamPosition(7, 1), invalidationMarker(4), Seq(otherDeleted, invalidationMarker(4))) == Full(())
      )
    }

    "reject versions that are not older, too old, or not accessible" in {
      assert(validateAt(StreamPosition(7, 0), invalidationMarker(7), Seq(invalidationMarker(7))).isInstanceOf[Failure])
      assert(validateAt(StreamPosition(7, 0), invalidationMarker(8), Seq(invalidationMarker(8))).isInstanceOf[Failure])
      val farGroups = Seq(4L -> Seq(stroke("v4", bucketC)))
      val farT = StreamPosition(4 + maxMarkerDistance + 1, 0)
      assert(
        validateAt(farT, invalidationMarker(4), Seq(invalidationMarker(4)), earlierGroups = farGroups)
          .isInstanceOf[Failure]
      )
      val nearT = StreamPosition(4 + maxMarkerDistance, 0)
      assert(
        validateAt(nearT, invalidationMarker(4), Seq(invalidationMarker(4)), earlierGroups = farGroups) == Full(())
      )
      assert(
        validateAt(
          StreamPosition(7, 0),
          invalidationMarker(4),
          Seq(invalidationMarker(4)),
          earliestAccessibleVersion = 5
        ).isInstanceOf[Failure]
      )
    }

    "reject versions without partial updates of this tracing, and invalidation marker versions" in {
      assert(validateAt(StreamPosition(7, 0), invalidationMarker(2), Seq(invalidationMarker(2))).isInstanceOf[Failure])
      assert(
        validateAt(
          StreamPosition(7, 0),
          invalidationMarker(4, tracing = otherTracingId),
          Seq(invalidationMarker(4, otherTracingId))
        ).isInstanceOf[Failure]
      )
      val withInvalidationMarkerGroup = groups :+ (7L -> Seq(invalidationMarker(4), stroke("v7", bucketA)))
      assert(
        validateAt(
          StreamPosition(8, 0),
          invalidationMarker(7),
          Seq(invalidationMarker(7)),
          earlierGroups = withInvalidationMarkerGroup
        ).isInstanceOf[Failure]
      )
    }

    "reject a version that is already invalidated, also within the same group" in {
      val withInvalidationMarker = groups :+ (7L -> Seq(invalidationMarker(4)))
      assert(
        validateAt(
          StreamPosition(8, 0),
          invalidationMarker(4),
          Seq(invalidationMarker(4)),
          earlierGroups = withInvalidationMarker
        ).isInstanceOf[Failure]
      )
      assert(
        validateAt(StreamPosition(7, 1), invalidationMarker(4), Seq(invalidationMarker(4), invalidationMarker(4)))
          .isInstanceOf[Failure]
      )
      // Invalidating a different version is fine.
      assert(
        validateAt(
          StreamPosition(8, 0),
          invalidationMarker(6),
          Seq(invalidationMarker(6)),
          author = Some(bob),
          earlierGroups = withInvalidationMarker
        ) == Full(())
      )
    }

    "accept a revalidation of an own invalidated version only" in {
      val withInvalidationMarker = groups :+ (7L -> Seq(invalidationMarker(4)))
      assert(
        validateAt(
          StreamPosition(8, 0),
          revalidationMarker(4),
          Seq(revalidationMarker(4)),
          earlierGroups = withInvalidationMarker
        ) ==
          Full(())
      )
      // Not invalidated.
      assert(validateAt(StreamPosition(7, 0), revalidationMarker(4), Seq(revalidationMarker(4))).isInstanceOf[Failure])
      // Another user's version.
      val withBobsInvalidationMarker = groups :+ (7L -> Seq(invalidationMarker(6)))
      assert(
        validateAt(
          StreamPosition(8, 0),
          revalidationMarker(6),
          Seq(revalidationMarker(6)),
          earlierGroups = withBobsInvalidationMarker
        ).isInstanceOf[Failure]
      )
      // Already revalidated.
      val withRevalidation = withInvalidationMarker :+ (8L -> Seq(revalidationMarker(4)))
      assert(
        validateAt(
          StreamPosition(9, 0),
          revalidationMarker(4),
          Seq(revalidationMarker(4)),
          earlierGroups = withRevalidation
        ).isInstanceOf[Failure]
      )
      // Invalidating it again is fine, also within one group.
      assert(
        validateAt(
          StreamPosition(9, 0),
          invalidationMarker(4),
          Seq(invalidationMarker(4)),
          earlierGroups = withRevalidation
        ) == Full(())
      )
      assert(
        validateAt(
          StreamPosition(8, 1),
          invalidationMarker(4),
          Seq(revalidationMarker(4), invalidationMarker(4)),
          earlierGroups = withInvalidationMarker
        )
          == Full(())
      )
      // A version that contains a revalidation can't be invalidated.
      assert(
        validateAt(
          StreamPosition(9, 0),
          invalidationMarker(8),
          Seq(invalidationMarker(8)),
          earlierGroups = withRevalidation
        ).isInstanceOf[Failure]
      )
    }

    "reject a revert in between" in {
      val withRevert = groups :+ (7L -> Seq(RevertToVersionAnnotationAction(2)))
      assert(
        validateAt(StreamPosition(8, 0), invalidationMarker(4), Seq(invalidationMarker(4)), earlierGroups = withRevert)
          .isInstanceOf[Failure]
      )
      // A revert before the invalidated version is fine.
      val revertBefore = (2L -> Seq(RevertToVersionAnnotationAction(1))) +: groups
      assert(
        validateAt(
          StreamPosition(7, 0),
          invalidationMarker(4),
          Seq(invalidationMarker(4)),
          earlierGroups = revertBefore
        ) == Full(())
      )
    }

    "reject a legacy compacted bucket update in between" in {
      val legacy = CompactVolumeUpdateAction("updateBucket", tracingId, None, None, play.api.libs.json.Json.obj())
      val withLegacy = groups :+ (7L -> Seq(legacy))
      assert(
        validateAt(StreamPosition(8, 0), invalidationMarker(4), Seq(invalidationMarker(4)), earlierGroups = withLegacy)
          .isInstanceOf[Failure]
      )
      assert(
        refoldSteps(
          withLegacy :+ (8L -> Seq(invalidationMarker(4))),
          tracingId,
          bucketPosition(bucketC),
          3,
          StreamPosition(8, 0)
        ).isInstanceOf[Failure]
      )
    }

    "reject a whole-bucket update of an affected bucket in between, but not of other buckets" in {
      val eagerOnAffected = groups :+ (7L -> Seq(eager(bucketC)))
      assert(
        validateAt(
          StreamPosition(8, 0),
          invalidationMarker(4),
          Seq(invalidationMarker(4)),
          earlierGroups = eagerOnAffected
        ).isInstanceOf[Failure]
      )
      val eagerOnOther = groups :+ (7L -> Seq(eager(bucketA)))
      assert(
        validateAt(
          StreamPosition(8, 0),
          invalidationMarker(4),
          Seq(invalidationMarker(4)),
          earlierGroups = eagerOnOther
        ) == Full(())
      )
    }
  }
}
