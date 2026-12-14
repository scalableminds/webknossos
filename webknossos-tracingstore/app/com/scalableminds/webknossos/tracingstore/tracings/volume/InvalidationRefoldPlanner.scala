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
 * Pure planning logic for invalidateUpdateActionsFromVersion (invalidation markers) and
 * revalidateUpdateActionsFromVersion (revalidation markers), no IO. Both are markers (UpdateActionsValidityVolumeAction).
 *
 * An invalidation marker stored at version T for version v makes the updateBucketPartial actions of v (for this
 * tracing) skipped from T on, and a revalidation marker makes them apply again. For a version, the last marker wins.
 * Applying a marker means re-folding, i.e. recomputing the content of each bucket that v touched from an older state:
 *   1. Find a usable starting state ("base") at or before v − 1. Its version counts as the newer of the bucket's newest
 *      stored entry and the newest annotation materialization, which keeps the replay short. A bucket without a stored
 *      entry starts from fallback data, or empty.
 *   2. If a later marker names a version that is already folded into this base and touched this bucket, the base
 *      doesn't reflect that marker, so go back further (backtrack).
 *   3. Replay the bucket's updateBucketPartial and deleteSegmentData actions from the base up to the marker, and skip
 *      every version whose last marker in that range invalidates it.
 *   4. Write the result through the VolumeBucketBuffer, so that the segment index changes are derived exactly.
 * InvalidationRefoldService does the reading for these steps, this object decides.
 *
 * Formally: inv(X) is the set of versions whose last marker at or before X is an invalidation marker.
 * content(b, X) = fold(empty/fallback, partial actions of b with version ≤ X and version ∉ inv(X)), in stream order.
 * A state of bucket b known at base version S (a materialization) is usable as fold base for a marker at T iff
 * no marker in (S, T] names a version w ≤ S that touched b. Markers at or before S are already reflected in it,
 * and those naming a version after S are handled during the fold, by skipping.
 */
object InvalidationRefoldPlanner {

  // A marker may reach at most this many versions back (T − v).
  val maxMarkerDistance: Long = 1000L

  // Position of an action in the update stream: version of its group, and index within that group.
  case class StreamPosition(version: Long, index: Int)

  object StreamPosition {
    implicit val ordering: Ordering[StreamPosition] = Ordering.by(p => (p.version, p.index))
  }

  // A marker at position, for markedVersion.
  sealed trait ValidityMarker {
    def position: StreamPosition
    def markedVersion: Long
  }
  case class InvalidationMarker(position: StreamPosition, markedVersion: Long) extends ValidityMarker
  case class RevalidationMarker(position: StreamPosition, markedVersion: Long) extends ValidityMarker

  // "invalidation marker" or "revalidation marker", for messages.
  def markerName(action: UpdateActionsValidityVolumeAction): String = action match {
    case _: InvalidateUpdateActionsFromVersionVolumeAction => "invalidation marker"
    case _: RevalidateUpdateActionsFromVersionVolumeAction => "revalidation marker"
  }

  def toMarker(position: StreamPosition, action: UpdateActionsValidityVolumeAction): ValidityMarker = action match {
    case a: InvalidateUpdateActionsFromVersionVolumeAction => InvalidationMarker(position, a.invalidatedVersion)
    case a: RevalidateUpdateActionsFromVersionVolumeAction => RevalidationMarker(position, a.revalidatedVersion)
  }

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
   * The buckets (all mags) whose content a marker for this version changes, one per bucket.
   * Bucket positions throughout are those of the update actions (bucketPosition), which treat absent and empty
   * additional coordinates alike, so they can be compared directly.
   */
  def affectedBuckets(markedGroup: Seq[UpdateAction], tracingId: String): Seq[BucketPosition] =
    markedGroup.collect {
      case a: UpdateBucketPartialVolumeAction if a.actionTracingId == tracingId => a.bucketPosition
    }.distinct

  def touches(markedGroup: Seq[UpdateAction], tracingId: String, bucketPosition: BucketPosition): Boolean =
    markedGroup.exists {
      case a: UpdateBucketPartialVolumeAction => a.actionTracingId == tracingId && a.bucketPosition == bucketPosition
      case _                                  => false
    }

  // Markers (invalidation and revalidation markers) for this tracing at positions up to and including `upTo`.
  def markers(
      groups: Seq[(Long, Seq[UpdateAction])],
      tracingId: String,
      upTo: StreamPosition
  ): Seq[ValidityMarker] =
    markersOf(
      actionsWithPositions(groups).filter { case (position, _) =>
        StreamPosition.ordering.lteq(position, upTo)
      },
      tracingId
    )

  private def markersOf(
      positionedActions: Seq[(StreamPosition, UpdateAction)],
      tracingId: String
  ): Seq[ValidityMarker] =
    positionedActions.collect {
      case (position, a: UpdateActionsValidityVolumeAction) if a.actionTracingId == tracingId => toMarker(position, a)
    }

  // The versions whose last marker (of this tracing) among the given positioned actions is an invalidation marker.
  private def invalidatedVersions(
      positionedActions: Seq[(StreamPosition, UpdateAction)],
      tracingId: String
  ): Set[Long] =
    markersOf(positionedActions, tracingId)
      .groupMapReduce(_.markedVersion)(identity)((_, later) => later)
      .collect { case (version, _: InvalidationMarker) => version }
      .toSet

  /*
   * If the state at baseVersion is not usable as fold base, returns the version to look for an older base at:
   * one before the oldest marked version that forces the backtrack.
   * `markers` must contain all markers (of this tracing) up to and including the one being applied.
   * `touchesBucket(w)` tells whether version w has partial actions for the bucket in question.
   */
  def backtrackTo(baseVersion: Long, markers: Seq[ValidityMarker], touchesBucket: Long => Boolean): Option[Long] =
    markers
      .filter(m => m.position.version > baseVersion && m.markedVersion <= baseVersion)
      .map(_.markedVersion)
      .filter(touchesBucket)
      .minOption
      .map(_ - 1)

  /*
   * The steps that re-create the bucket's content right after the marker at markerPosition, starting from its state
   * at baseVersion. Versions whose last marker in (baseVersion, markerPosition] invalidates them are skipped.
   * `groups` must contain every group in (baseVersion, markerPosition.version].
   */
  def refoldSteps(
      groups: Seq[(Long, Seq[UpdateAction])],
      tracingId: String,
      bucketPosition: BucketPosition,
      baseVersion: Long,
      markerPosition: StreamPosition
  ): Box[Seq[RefoldStep]] =
    refoldStepsFromPositioned(
      actionsWithPositions(groups),
      tracingId,
      bucketPosition,
      baseVersion,
      markerPosition
    )

  // Like refoldSteps, for actions already in stream order (see actionsWithPositions).
  def refoldStepsFromPositioned(
      positionedActions: Seq[(StreamPosition, UpdateAction)],
      tracingId: String,
      bucketPosition: BucketPosition,
      baseVersion: Long,
      markerPosition: StreamPosition
  ): Box[Seq[RefoldStep]] = {
    val inRangeUpToMarker = positionedActions.filter { case (position, _) =>
      position.version > baseVersion && StreamPosition.ordering.lteq(position, markerPosition)
    }
    // Markers for versions after baseVersion lie after them, so all relevant markers are in range.
    val skippedVersions: Set[Long] = invalidatedVersions(inRangeUpToMarker, tracingId)
    val stepBoxes: Seq[Box[Option[RefoldStep]]] = inRangeUpToMarker.collect {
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
   * Checks, at save time, whether the marker at markerPosition may be stored. An invalid marker in
   * annotationUpdates would make every later materialization fail. A version may only be invalidated while it is
   * valid, and revalidated while it is invalidated.
   * `groups` must contain every saved group in [markedVersion, T), plus group T itself as it is being saved.
   * authorId is the author of group T, required. Versions without an author (older ones) may be marked by anyone.
   * earliestAccessibleVersion is that of the newest materialized annotation.
   */
  def validate(
      marker: UpdateActionsValidityVolumeAction,
      markerPosition: StreamPosition,
      authorId: Option[ObjectId],
      earliestAccessibleVersion: Long,
      groups: Seq[(Long, Seq[UpdateAction])]
  ): Box[Unit] = {
    val v = marker.markedVersion
    val t = markerPosition.version
    val tracingId = marker.actionTracingId
    val verb = marker match {
      case _: InvalidateUpdateActionsFromVersionVolumeAction => "invalidate"
      case _: RevalidateUpdateActionsFromVersionVolumeAction => "revalidate"
    }
    val prefix = s"Cannot $verb update actions of v$v at v$t:"
    lazy val markedGroup: Option[Seq[UpdateAction]] = groups.find(_._1 == v).map(_._2)
    lazy val affected = markedGroup.map(affectedBuckets(_, tracingId)).getOrElse(Seq.empty).toSet
    lazy val between = actionsWithPositions(groups).filter { case (position, _) =>
      isInRange(position, v, markerPosition)
    }
    for {
      _ <- Box.fromBool(v < t) ?~> s"$prefix the marked version must be older"
      _ <- Box.fromBool(t - v <= maxMarkerDistance) ?~>
        s"$prefix may reach back at most $maxMarkerDistance versions"
      _ <- Box.fromBool(v >= earliestAccessibleVersion) ?~>
        s"$prefix it is older than the earliest accessible version $earliestAccessibleVersion"
      group <- Box.fromOption(markedGroup) ?~> s"$prefix no update group found for v$v"
      _ <- Box.fromBool(!group.exists(_.isInstanceOf[UpdateActionsValidityVolumeAction])) ?~>
        s"$prefix it contains markers itself"
      partialActions = group.collect {
        case a: UpdateBucketPartialVolumeAction if a.actionTracingId == tracingId => a
      }
      _ <- Box.fromBool(partialActions.nonEmpty) ?~>
        s"$prefix it has no updateBucketPartial actions for tracing $tracingId"
      author <- Box.fromOption(authorId) ?~> s"$prefix markers need an authorId"
      _ <- Box.fromBool(partialActions.forall(_.actionAuthorId.forall(_ == author))) ?~>
        s"$prefix it was authored by a different user"
      isInvalidated = invalidatedVersions(between, tracingId).contains(v)
      _ <- marker match {
        case _: InvalidateUpdateActionsFromVersionVolumeAction =>
          Box.fromBool(!isInvalidated) ?~> s"$prefix it is already invalidated"
        case _: RevalidateUpdateActionsFromVersionVolumeAction =>
          Box.fromBool(isInvalidated) ?~> s"$prefix it is not invalidated"
      }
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
