package com.scalableminds.webknossos.tracingstore.tracings.volume

import com.scalableminds.util.collections.SequenceUtils
import com.scalableminds.util.objectid.ObjectId
import com.scalableminds.util.time.Instant
import com.scalableminds.util.tools.Fox
import com.scalableminds.util.tools.Fox.toFox
import com.scalableminds.webknossos.datastore.Annotation.AnnotationProto
import com.scalableminds.webknossos.datastore.models.BucketPosition
import com.scalableminds.webknossos.tracingstore.annotation.{UpdateAction, UpdateActionGroup}
import com.scalableminds.webknossos.tracingstore.tracings.volume.InvalidationRefoldPlanner.StreamPosition
import com.scalableminds.webknossos.tracingstore.tracings.{KeyValueStoreConversions, TracingDataStore}
import com.typesafe.scalalogging.LazyLogging

import javax.inject.Inject
import play.api.http.Status.UNPROCESSABLE_ENTITY
import scala.collection.mutable
import scala.concurrent.ExecutionContext

/*
 * Applies and validates invalidateUpdateActionsFromVersion (invalidation markers) and revalidateUpdateActionsFromVersion
 * (revalidation markers). The decisions are made by the pure InvalidationRefoldPlanner, this class does the reading
 * from FossilDB.
 */
class InvalidationRefoldService @Inject() (tracingDataStore: TracingDataStore)
    extends KeyValueStoreConversions
    with LazyLogging {

  // How many versions of update groups are read from FossilDB at once.
  private val readBatchSize = 1000L
  // How many buckets are re-folded at once.
  private val refoldChunkSize = 256

  // Update groups of one annotation, read from annotationUpdates on demand. Versions without a group are kept empty.
  private class UpdateGroupCache(annotationId: ObjectId)(using ec: ExecutionContext) {
    private val groups = mutable.Map[Long, Seq[UpdateAction]]()

    def all: Seq[(Long, Seq[UpdateAction])] = groups.toSeq

    def get(version: Long): Seq[UpdateAction] = groups.getOrElse(version, Seq.empty)

    private def read(from: Long, to: Long): Fox[List[(Long, List[UpdateAction])]] =
      tracingDataStore.annotationUpdates.getMultipleVersionsAsVersionValueTuple(
        annotationId.toString,
        newestVersion = Some(to),
        oldestVersion = Some(from)
      )(jsonFromBytes[List[UpdateAction]])

    private def store(read: Seq[(Long, List[UpdateAction])], requested: Seq[Long]): Unit = {
      read.foreach { case (version, actions) => groups.getOrElseUpdate(version, actions) }
      requested.foreach(version => groups.getOrElseUpdate(version, Seq.empty))
    }

    // Reads all groups in [from, to] not read yet, in batches, as groups may hold a lot of voxel runs.
    def ensureRange(from: Long, to: Long): Fox[Unit] = {
      val missing = (from to to).filterNot(groups.contains)
      if (missing.isEmpty) Fox.successful(())
      else
        for {
          batches <- Fox.serialCombined(
            SequenceUtils.batchRangeInclusive(missing.min, missing.max, readBatchSize).toList
          ) { case (batchFrom, batchTo) => read(batchFrom, batchTo) }
          _ = store(batches.flatten, missing)
        } yield ()
    }

    // Reads single groups not read yet, in parallel.
    def ensureVersions(versions: Iterable[Long]): Fox[Unit] = {
      val missing = versions.toSeq.distinct.filterNot(groups.contains)
      for {
        read <- Fox.combined(missing.map(version => read(version, version)))
        _ = store(read.flatten, missing)
      } yield ()
    }
  }

  // backtracks: how often an older base had to be chosen because an invalidation marker made the newer one unusable.
  private case class FoldBase(bucketPosition: BucketPosition, baseVersion: Long, data: Array[Byte], backtracks: Int)

  /*
   * Applies a marker (invalidation or revalidation marker) during materialization: re-folds each bucket that the
   * marked version touched, from a base that predates it, skipping the versions that are invalidated after the marker.
   * The results go into the bucket buffer, which also derives the segment index changes. Buckets not touched by the
   * marked version are not changed.
   * materializedVersion is the version the annotation is materialized at before the current batch, which ends at
   * targetVersion and contains the marker.
   */
  def applyMarker(
      annotationId: ObjectId,
      bucketBuffer: VolumeBucketBuffer,
      action: UpdateActionsValidityVolumeAction,
      materializedVersion: Long,
      targetVersion: Long
  )(using ec: ExecutionContext): Fox[Unit] = {
    val before = Instant.now
    val tracingId = action.actionTracingId
    val markedVersion = action.markedVersion
    val kind = InvalidationRefoldPlanner.markerName(action)
    val groups = new UpdateGroupCache(annotationId)
    for {
      _ <- groups.ensureRange(markedVersion, targetVersion)
      // Markers are applied in stream order. A batch may contain identical markers (e.g. undo, redo, undo), so this
      // one comes after the last one applied in this batch.
      after = bucketBuffer.lastAppliedMarkerPosition.getOrElse(StreamPosition(materializedVersion, Int.MaxValue))
      markerPosition <- findMarkerPosition(groups.all, action, after).toFox ?~>
        s"Could not find the $kind of v$markedVersion in (v$materializedVersion, v$targetVersion]"
      _ = bucketBuffer.lastAppliedMarkerPosition = Some(markerPosition)
      affectedBuckets = InvalidationRefoldPlanner.affectedBuckets(groups.get(markedVersion), tracingId)
      // Chunked, so that only one chunk's bases are in memory at a time (the results go into the bucket buffer).
      results <- Fox
        .serialCombined(affectedBuckets.grouped(refoldChunkSize)) { chunk =>
          refoldChunk(
            annotationId,
            bucketBuffer,
            groups,
            tracingId,
            markerPosition,
            markedVersion,
            chunk
          )
        }
        .map(_.flatten)
      _ = Instant.logSince(
        before,
        s"Applying $kind of v$markedVersion at v${markerPosition.version} for annotation " +
          s"$annotationId (tracing $tracingId): re-folded ${results.length} buckets from base versions " +
          s"${results.map(_.baseVersion).minOption.getOrElse("-")} to ${results.map(_.baseVersion).maxOption.getOrElse("-")}" +
          s" (backtracked for ${results.count(_.backtracks > 0)} buckets, at most ${results.map(_.backtracks).maxOption.getOrElse(0)} times), replayed ${results.map(_.stepCount).sum} steps (at most ${results
              .map(_.stepCount)
              .maxOption
              .getOrElse(0)} per bucket), read ${groups.all.length} update groups,",
        logger
      )
    } yield ()
  }

  // What re-folding one bucket did, for logging.
  private case class RefoldResult(baseVersion: Long, backtracks: Int, stepCount: Int)

  // Finds the bases of these buckets and re-folds them into the bucket buffer.
  private def refoldChunk(
      annotationId: ObjectId,
      bucketBuffer: VolumeBucketBuffer,
      groups: UpdateGroupCache,
      tracingId: String,
      markerPosition: StreamPosition,
      markedVersion: Long,
      bucketPositions: Seq[BucketPosition]
  )(using ec: ExecutionContext): Fox[Seq[RefoldResult]] =
    for {
      bases <- findBases(
        annotationId,
        bucketBuffer,
        groups,
        tracingId,
        markerPosition,
        markedVersion,
        bucketPositions
      )
      // The refold needs each bucket's current content for the segment index diff. Load the unbuffered ones in
      // one batch rather than one by one (buckets of the current batch's actions are buffered already).
      _ <- bucketBuffer.prefill(bases.map(_.bucketPosition))
      // findBases may have read older groups, so this is computed after it.
      positionedActions = InvalidationRefoldPlanner.actionsWithPositions(groups.all)
      results <- Fox.serialCombined(bases) { base =>
        for {
          steps <- InvalidationRefoldPlanner
            .refoldStepsFromPositioned(
              positionedActions,
              tracingId,
              base.bucketPosition,
              base.baseVersion,
              markerPosition
            )
            .toFox
          _ <- bucketBuffer.refold(base.bucketPosition, base.data, steps)
        } yield RefoldResult(base.baseVersion, base.backtracks, steps.length)
      }
    } yield results

  private def findMarkerPosition(
      groups: Seq[(Long, Seq[UpdateAction])],
      action: UpdateActionsValidityVolumeAction,
      after: StreamPosition
  ): Option[StreamPosition] =
    groups
      .filter(_._1 >= after.version)
      .flatMap { case (version, actions) =>
        actions.zipWithIndex.collect {
          // A marker of the same kind, for the same tracing and version.
          case (a: UpdateActionsValidityVolumeAction, index)
              if a.getClass == action.getClass && a.actionTracingId == action.actionTracingId &&
                a.markedVersion == action.markedVersion =>
            StreamPosition(version, index)
        }
      }
      .filter(StreamPosition.ordering.gt(_, after))
      .minOption

  /*
   * Finds a usable fold base for each bucket, starting at markedVersion − 1. At a point (a version), the bucket's
   * state is that of max(its newest stored entry ≤ point, the newest materialized annotation version ≤ point), since
   * materializing the annotation at M writes every bucket's content at M at or before M.
   * Backtracks to an older point while a marker makes that base unusable.
   */
  private def findBases(
      annotationId: ObjectId,
      bucketBuffer: VolumeBucketBuffer,
      groups: UpdateGroupCache,
      tracingId: String,
      markerPosition: StreamPosition,
      markedVersion: Long,
      bucketPositions: Seq[BucketPosition]
  )(using ec: ExecutionContext): Fox[Seq[FoldBase]] = {
    def loop(bucketPositions: Seq[BucketPosition], point: Long, backtracks: Int): Fox[Seq[FoldBase]] =
      if (bucketPositions.isEmpty) Fox.successful(Seq.empty)
      else
        for {
          materializedAnnotationVersion <- tracingDataStore.annotations.getVersion(
            annotationId.toString,
            version = Some(point),
            mayBeEmpty = Some(true),
            emptyFallback = Some(0L)
          )
          loaded <- bucketBuffer.loadBasesWithVersions(bucketPositions, point)
          // The base data is always the newest stored entry ≤ point, possibly much older (or none: fallback/empty).
          // Only the version it counts as differs: if the annotation was materialized at M after that entry, the
          // bucket cannot have changed in between (that materialization would have written a newer entry), so the
          // same data is its content at M. Replaying from M instead of from the entry's own version skips reading
          // the update groups in between, which contain no actions for this bucket.
          candidates = bucketPositions.zip(loaded).map { case (bucketPosition, (bucketVersionOpt, data)) =>
            FoldBase(
              bucketPosition,
              math.max(bucketVersionOpt.getOrElse(0L), materializedAnnotationVersion),
              data,
              backtracks
            )
          }
          _ <- groups.ensureRange(candidates.map(_.baseVersion).min + 1, markerPosition.version)
          markers = InvalidationRefoldPlanner.markers(
            groups.all,
            tracingId,
            markerPosition
          )
          _ <- groups.ensureVersions(markers.map(_.markedVersion))
          backtrackPoints = candidates.map { candidate =>
            InvalidationRefoldPlanner.backtrackTo(
              candidate.baseVersion,
              markers,
              w => InvalidationRefoldPlanner.touches(groups.get(w), tracingId, candidate.bucketPosition)
            )
          }
          usable = candidates.zip(backtrackPoints).collect { case (candidate, None) => candidate }
          toBacktrack = candidates.zip(backtrackPoints).collect { case (candidate, Some(p)) =>
            (p, candidate.bucketPosition)
          }
          backtracked <- Fox.serialCombined(toBacktrack.groupMap(_._1)(_._2).toSeq.sortBy(_._1)) {
            case (olderPoint, positions) => loop(positions, olderPoint, backtracks + 1)
          }
        } yield usable ++ backtracked.flatten

    loop(bucketPositions, markedVersion - 1, backtracks = 0)
  }

  /*
   * Checks the markers (invalidation and revalidation markers) in an update group before it is stored. groupVersion
   * is the version it will be stored at, all earlier versions are already stored.
   */
  def validateMarkers(annotationId: ObjectId, updateGroup: UpdateActionGroup, actions: List[UpdateAction])(using
      ec: ExecutionContext
  ): Fox[Unit] = {
    val markersWithIndex = actions.zipWithIndex.collect { case (a: UpdateActionsValidityVolumeAction, index) =>
      (a, index)
    }
    if (markersWithIndex.isEmpty) Fox.successful(())
    else {
      val groups = new UpdateGroupCache(annotationId)
      val groupVersion = updateGroup.version
      // Validation rejects anything reaching back further than this, so there is no need to read beyond it.
      val oldestVersionToRead = math.max(
        0L,
        math.max(
          markersWithIndex.map(_._1.markedVersion).min,
          groupVersion - InvalidationRefoldPlanner.maxMarkerDistance
        )
      )
      for {
        newestMaterialized <- tracingDataStore.annotations.get[AnnotationProto](
          annotationId.toString,
          mayBeEmpty = Some(true)
        )(fromProtoBytes[AnnotationProto])
        _ <- Fox.runIf(oldestVersionToRead < groupVersion)(groups.ensureRange(oldestVersionToRead, groupVersion - 1))
        allGroups = groups.all :+ (groupVersion, actions)
        _ <- Fox.serialCombined(markersWithIndex) { case (marker, index) =>
          InvalidationRefoldPlanner
            .validate(
              marker,
              StreamPosition(groupVersion, index),
              updateGroup.authorId,
              newestMaterialized.value.earliestAccessibleVersion,
              allGroups
            )
            .toFox ~> UNPROCESSABLE_ENTITY
        }
      } yield ()
    }
  }
}
