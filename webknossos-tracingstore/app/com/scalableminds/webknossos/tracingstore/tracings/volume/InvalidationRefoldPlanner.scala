package com.scalableminds.webknossos.tracingstore.tracings.volume

import com.scalableminds.util.box.{Box, Failure, Full}
import com.scalableminds.util.objectid.ObjectId
import com.scalableminds.webknossos.datastore.models.BucketPosition
import com.scalableminds.webknossos.tracingstore.annotation.{
  DeleteLayerAnnotationAction,
  ResetToBaseAnnotationAction,
  RevertToVersionAnnotationAction,
  UpdateAction
}

/*
 * Pure planning logic for invalidateUpdateActionsFromVersion (invalidation markers), no IO.
 *
 * An invalidation marker stored at version T for version v makes the updateBucketPartial actions of v (for this
 * tracing) skipped from T on. Applying it means re-folding, i.e. recomputing the content of each bucket that v touched
 * from an older state:
 *   1. Find a usable starting state ("base") at or before v − 1. Its version counts as the newer of the bucket's newest
 *      stored entry and the newest annotation materialization, which keeps the replay short. A bucket without a stored
 *      entry starts from fallback data, or empty.
 *   2. If a later invalidation marker names a version that is already folded into this base and touched this bucket,
 *      the base still contains that version's actions, so go back further (backtrack).
 *   3. Replay the bucket's updateBucketPartial and deleteSegmentData actions from the base up to the invalidation
 *      marker, and skip every version invalidated in that range.
 *   4. Write the result through the VolumeBucketBuffer, so that the segment index changes are derived exactly.
 * InvalidationRefoldService does the reading for these steps, this object decides.
 *
 * Formally: inv(X) is the set of versions invalidated by invalidation markers at or before X.
 * content(b, X) = fold(empty/fallback, partial actions of b with version ≤ X and version ∉ inv(X)), in stream order.
 * A state of bucket b known at base version S (a materialization) is usable as fold base for an invalidation marker
 * at T iff no invalidation marker in (S, T] names a version w ≤ S that touched b. Invalidation markers at or before S
 * are already reflected in it, and those naming a version after S are handled during the fold, by skipping.
 */
object InvalidationRefoldPlanner {

  // An invalidation marker may reach at most this many versions back (T − v).
  val maxInvalidationDistance: Long = 1000L

  // Position of an action in the update stream: version of its group, and index within that group.
  case class StreamPosition(version: Long, index: Int)

  object StreamPosition {
    implicit val ordering: Ordering[StreamPosition] = Ordering.by(p => (p.version, p.index))
  }

  case class InvalidationMarker(position: StreamPosition, invalidatedVersion: Long)

  sealed trait RefoldStep
  case class ApplyVoxelRunsStep(action: UpdateBucketPartialVolumeAction) extends RefoldStep
  case class DeleteSegmentStep(segmentId: Long) extends RefoldStep

  private def isInRange(position: StreamPosition, afterVersion: Long, before: StreamPosition): Boolean =
    position.version > afterVersion && StreamPosition.ordering.lt(position, before)

  // The actions of the given groups in stream order, with their positions.
  def actionsWithPositions(groups: Seq[(Long, Seq[UpdateAction])]): Seq[(StreamPosition, UpdateAction)] =
    groups.sortBy(_._1).flatMap { case (version, actions) =>
      actions.zipWithIndex.map { case (action, index) => (StreamPosition(version, index), action) }
    }

  // Legacy whole-bucket updates, stored compacted (without data) before updates were applied lazily.
  private def isLegacyBucketUpdate(action: UpdateAction, tracingId: String): Boolean = action match {
    case a: CompactVolumeUpdateAction => a.actionTracingId == tracingId && a.name == "updateBucket"
    case _                            => false
  }

  /*
   * The buckets (all mags) whose content an invalidation marker for this version changes, one per bucket.
   * Bucket positions throughout are those of the update actions (bucketPosition), which treat absent and empty
   * additional coordinates alike, so they can be compared directly.
   */
  def affectedBuckets(invalidatedGroup: Seq[UpdateAction], tracingId: String): Seq[BucketPosition] =
    invalidatedGroup.collect {
      case a: UpdateBucketPartialVolumeAction if a.actionTracingId == tracingId => a.bucketPosition
    }.distinct

  def touches(invalidatedGroup: Seq[UpdateAction], tracingId: String, bucketPosition: BucketPosition): Boolean =
    invalidatedGroup.exists {
      case a: UpdateBucketPartialVolumeAction => a.actionTracingId == tracingId && a.bucketPosition == bucketPosition
      case _                                  => false
    }

  // Invalidation markers for this tracing at positions up to and including `upTo`.
  def invalidationMarkers(
      groups: Seq[(Long, Seq[UpdateAction])],
      tracingId: String,
      upTo: StreamPosition
  ): Seq[InvalidationMarker] =
    actionsWithPositions(groups).collect {
      case (position, a: InvalidateUpdateActionsFromVersionVolumeAction)
          if a.actionTracingId == tracingId && StreamPosition.ordering.lteq(position, upTo) =>
        InvalidationMarker(position, a.invalidatedVersion)
    }

  /*
   * If the state at baseVersion is not usable as fold base, returns the version to look for an older base at:
   * one before the oldest invalidated version that forces the backtrack.
   * `invalidationMarkers` must contain all invalidation markers (of this tracing) up to and including the one being
   * applied.
   * `touchesBucket(w)` tells whether version w has partial actions for the bucket in question.
   */
  def backtrackTo(
      baseVersion: Long,
      invalidationMarkers: Seq[InvalidationMarker],
      touchesBucket: Long => Boolean
  ): Option[Long] =
    invalidationMarkers
      .filter(m => m.position.version > baseVersion && m.invalidatedVersion <= baseVersion)
      .map(_.invalidatedVersion)
      .filter(touchesBucket)
      .minOption
      .map(_ - 1)

  /*
   * The steps that re-create the bucket's content right before the invalidation marker at invalidationMarkerPosition
   * (which is included in the skipped versions), starting from its state at baseVersion.
   * `groups` must contain every group in (baseVersion, invalidationMarkerPosition.version].
   */
  def refoldSteps(
      groups: Seq[(Long, Seq[UpdateAction])],
      tracingId: String,
      bucketPosition: BucketPosition,
      baseVersion: Long,
      invalidationMarkerPosition: StreamPosition
  ): Box[Seq[RefoldStep]] =
    refoldStepsFromPositioned(
      actionsWithPositions(groups),
      tracingId,
      bucketPosition,
      baseVersion,
      invalidationMarkerPosition
    )

  // Like refoldSteps, for actions already in stream order (see actionsWithPositions).
  def refoldStepsFromPositioned(
      positionedActions: Seq[(StreamPosition, UpdateAction)],
      tracingId: String,
      bucketPosition: BucketPosition,
      baseVersion: Long,
      invalidationMarkerPosition: StreamPosition
  ): Box[Seq[RefoldStep]] = {
    val inRangeUpToInvalidationMarker = positionedActions.filter { case (position, _) =>
      position.version > baseVersion && StreamPosition.ordering.lteq(position, invalidationMarkerPosition)
    }
    val skippedVersions: Set[Long] = inRangeUpToInvalidationMarker.collect {
      case (_, a: InvalidateUpdateActionsFromVersionVolumeAction) if a.actionTracingId == tracingId =>
        a.invalidatedVersion
    }.toSet
    val stepBoxes: Seq[Box[Option[RefoldStep]]] = inRangeUpToInvalidationMarker.collect {
      case (position, a: UpdateBucketPartialVolumeAction)
          if a.actionTracingId == tracingId && a.bucketPosition == bucketPosition =>
        Full(Option.when(!skippedVersions.contains(position.version))(ApplyVoxelRunsStep(a)))
      case (_, a: DeleteSegmentDataVolumeAction) if a.actionTracingId == tracingId =>
        Full(Some(DeleteSegmentStep(a.id.toLong)))
      case (position, a: EagerUpdateBucketVolumeAction)
          if a.actionTracingId == tracingId && a.bucketPosition == bucketPosition =>
        Failure(s"Cannot re-fold bucket $bucketPosition: it has a whole-bucket update at v${position.version}")
      case (position, _: RevertToVersionAnnotationAction) =>
        Failure(s"Cannot re-fold bucket $bucketPosition across the revert at v${position.version}")
      case (position, _: ResetToBaseAnnotationAction) =>
        Failure(s"Cannot re-fold bucket $bucketPosition across the reset at v${position.version}")
      case (position, a) if isLegacyBucketUpdate(a, tracingId) =>
        Failure(s"Cannot re-fold bucket $bucketPosition across the legacy bucket update at v${position.version}")
    }
    Box.combined(stepBoxes).map(_.flatten)
  }

  /*
   * Checks, at save time, whether the invalidation marker at invalidationMarkerPosition may be stored. An invalid
   * invalidation marker in annotationUpdates would make every later materialization fail.
   * `groups` must contain every saved group in [invalidatedVersion, T), plus group T itself as it is being saved.
   * authorId is the author of group T, required. Versions without an author (older ones) may be invalidated by anyone.
   * earliestAccessibleVersion is that of the newest materialized annotation.
   */
  def validate(
      invalidationMarker: InvalidateUpdateActionsFromVersionVolumeAction,
      invalidationMarkerPosition: StreamPosition,
      authorId: Option[ObjectId],
      earliestAccessibleVersion: Long,
      groups: Seq[(Long, Seq[UpdateAction])]
  ): Box[Unit] = {
    val v = invalidationMarker.invalidatedVersion
    val t = invalidationMarkerPosition.version
    val tracingId = invalidationMarker.actionTracingId
    val prefix = s"Cannot invalidate update actions of v$v at v$t:"
    lazy val invalidatedGroup: Option[Seq[UpdateAction]] = groups.find(_._1 == v).map(_._2)
    lazy val affected = invalidatedGroup.map(affectedBuckets(_, tracingId)).getOrElse(Seq.empty).toSet
    lazy val between = actionsWithPositions(groups).filter { case (position, _) =>
      isInRange(position, v, invalidationMarkerPosition)
    }
    for {
      _ <- Box.fromBool(v < t) ?~> s"$prefix the invalidated version must be older"
      _ <- Box.fromBool(t - v <= maxInvalidationDistance) ?~>
        s"$prefix may reach back at most $maxInvalidationDistance versions"
      _ <- Box.fromBool(v >= earliestAccessibleVersion) ?~>
        s"$prefix it is older than the earliest accessible version $earliestAccessibleVersion"
      group <- Box.fromOption(invalidatedGroup) ?~> s"$prefix no update group found for v$v"
      _ <- Box.fromBool(!group.exists(_.isInstanceOf[InvalidateUpdateActionsFromVersionVolumeAction])) ?~>
        s"$prefix it contains invalidations itself"
      partialActions = group.collect {
        case a: UpdateBucketPartialVolumeAction if a.actionTracingId == tracingId => a
      }
      _ <- Box.fromBool(partialActions.nonEmpty) ?~>
        s"$prefix it has no updateBucketPartial actions for tracing $tracingId"
      author <- Box.fromOption(authorId) ?~> s"$prefix invalidations need an authorId"
      _ <- Box.fromBool(partialActions.forall(_.actionAuthorId.forall(_ == author))) ?~>
        s"$prefix it was authored by a different user"
      _ <- Box.fromBool(!between.exists {
        case (_, a: InvalidateUpdateActionsFromVersionVolumeAction) =>
          a.actionTracingId == tracingId && a.invalidatedVersion == v
        case _ => false
      }) ?~> s"$prefix it is already invalidated"
      _ <- Box.fromBool(!between.exists {
        case (_, _: RevertToVersionAnnotationAction | _: ResetToBaseAnnotationAction) => true
        case _                                                                        => false
      }) ?~> s"$prefix there is a revert or reset in between"
      _ <- Box.fromBool(!between.exists {
        case (_, a: EagerUpdateBucketVolumeAction) =>
          a.actionTracingId == tracingId && affected.contains(a.bucketPosition)
        case (_, a) => isLegacyBucketUpdate(a, tracingId)
      }) ?~> s"$prefix an affected bucket has a whole-bucket update in between"
      // Re-folding needs the layer's bucket buffer, which deleted layers and layers with an editable mapping lack.
      _ <- Box.fromBool(!between.exists {
        case (_, a: DeleteLayerAnnotationAction)   => a.tracingId == tracingId
        case (_, a: UpdateMappingNameVolumeAction) => a.actionTracingId == tracingId && a.isEditable.contains(true)
        case _                                     => false
      }) ?~> s"$prefix the layer was deleted or got an editable mapping in between"
    } yield ()
  }
}
