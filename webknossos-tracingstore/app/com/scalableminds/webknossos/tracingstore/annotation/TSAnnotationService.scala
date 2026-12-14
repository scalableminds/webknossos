package com.scalableminds.webknossos.tracingstore.annotation

import com.scalableminds.util.Msg
import com.scalableminds.util.accesscontext.TokenContext
import com.scalableminds.util.box.{Empty, Full}
import com.scalableminds.util.cache.AlfuCache
import com.scalableminds.util.collections.SequenceUtils
import com.scalableminds.util.geometry.{BoundingBox, Vec3Double, Vec3Int}
import com.scalableminds.util.objectid.ObjectId
import com.scalableminds.util.time.Instant
import com.scalableminds.util.tools.Fox
import com.scalableminds.util.tools.Fox.toFox
import com.scalableminds.webknossos.datastore.Annotation.{
  AnnotationLayerProto,
  AnnotationLayerTypeProto,
  AnnotationProto
}
import com.scalableminds.webknossos.datastore.AnnotationBookmark.AnnotationBookmarkProto
import com.scalableminds.webknossos.datastore.EditableMappingInfo.EditableMappingInfo
import com.scalableminds.webknossos.datastore.SkeletonTracing.{SkeletonTracing, Tree, TreeBody}
import com.scalableminds.webknossos.datastore.VolumeTracing.VolumeTracing
import com.scalableminds.webknossos.datastore.helpers.ProtoGeometryConversions
import com.scalableminds.webknossos.datastore.models.annotation.AnnotationLayerType
import com.scalableminds.webknossos.datastore.models.datasource.LayerAttachmentDataformat
import com.scalableminds.webknossos.tracingstore.tracings.*
import com.scalableminds.webknossos.tracingstore.tracings.editablemapping.{
  EditableMappingLayer,
  EditableMappingService,
  EditableMappingUpdateAction,
  EditableMappingUpdater
}
import com.scalableminds.webknossos.tracingstore.tracings.skeleton.{
  SkeletonTracingService,
  SkeletonTracingWithUpdatedTreeIds
}
import com.scalableminds.webknossos.tracingstore.tracings.skeleton.updating.SkeletonUpdateAction
import com.scalableminds.webknossos.tracingstore.tracings.volume.*
import com.scalableminds.webknossos.tracingstore.{TSRemoteDatastoreClient, TSRemoteWebknossosClient}
import com.typesafe.scalalogging.LazyLogging
import play.api.http.Status.UNPROCESSABLE_ENTITY
import play.api.libs.json.{JsObject, JsValue, Json}

import javax.inject.Inject
import scala.concurrent.ExecutionContext

class TSAnnotationService @Inject() (
    val remoteWebknossosClient: TSRemoteWebknossosClient,
    editableMappingService: EditableMappingService,
    val volumeTracingService: VolumeTracingService,
    volumeSegmentIndexService: VolumeSegmentIndexService,
    skeletonTracingService: SkeletonTracingService,
    skeletonTracingMigrationService: SkeletonTracingMigrationService,
    volumeTracingMigrationService: VolumeTracingMigrationService,
    temporaryTracingService: TemporaryTracingService,
    annotationBookmarkService: AnnotationBookmarkService,
    val remoteDatastoreClient: TSRemoteDatastoreClient,
    tracingDataStore: TracingDataStore,
    invalidationRefoldService: InvalidationRefoldService
) extends KeyValueStoreConversions
    with FallbackDataHelper
    with ProtoGeometryConversions
    with AnnotationReversion
    with UpdateGroupHandling
    with LazyLogging {

  // two-level caching: outer key: annotation id; inner key version
  // This way we cache at most two versions of the same annotation, and at most 1000 different annotations
  private lazy val materializedAnnotationWithTracingCache =
    AlfuCache[ObjectId, AlfuCache[Long, AnnotationWithTracings]](maxCapacity = 1000)

  private def newInnerCache(implicit ec: ExecutionContext): Fox[AlfuCache[Long, AnnotationWithTracings]] =
    Fox.successful(AlfuCache[Long, AnnotationWithTracings](maxCapacity = 2))

  def get(annotationId: ObjectId, version: Option[Long])(using
      ec: ExecutionContext,
      tc: TokenContext
  ): Fox[AnnotationProto] =
    for {
      isTemporaryAnnotation <- temporaryTracingService.isTemporaryAnnotation(annotationId)
      annotation <-
        if (isTemporaryAnnotation) temporaryTracingService.getAnnotation(annotationId)
        else
          for {
            withTracings <- getWithTracings(annotationId, version) ?~> Msg.Annotation.notFound
          } yield withTracings.annotation
    } yield annotation

  def getMultiple(
      annotationIds: Seq[ObjectId]
  )(using ec: ExecutionContext, tc: TokenContext): Fox[Seq[AnnotationProto]] =
    Fox.serialCombined(annotationIds) { annotationId =>
      get(annotationId, None)
    }

  private def getWithTracings(annotationId: ObjectId, version: Option[Long])(using
      ec: ExecutionContext,
      tc: TokenContext
  ): Fox[AnnotationWithTracings] =
    for {
      // First, fetch the very newest materialized (even if an older one was requested), to determine correct targetVersion
      newestMaterialized <- getNewestMatchingMaterializedAnnotation(
        annotationId,
        version = None
      ) ?~> Msg.Annotation.getNewestMaterializedFailed
      targetVersion <- determineTargetVersion(
        annotationId,
        newestMaterialized,
        version
      ) ?~> Msg.Annotation.determineTargetVersionFailed
      // When requesting any other than the newest version, do not consider the changes final
      reportChangesToWk = version.isEmpty || version.contains(targetVersion)
      materializedAnnotationInnerCache <- materializedAnnotationWithTracingCache.getOrLoad(
        annotationId,
        _ => newInnerCache
      )
      updatedAnnotation <- materializedAnnotationInnerCache.getOrLoad(
        targetVersion,
        _ => getWithTracingsVersioned(annotationId, targetVersion, reportChangesToWk = reportChangesToWk)
      )
    } yield updatedAnnotation

  private def getWithTracingsVersioned(annotationId: ObjectId, targetVersion: Long, reportChangesToWk: Boolean)(using
      ec: ExecutionContext,
      tc: TokenContext
  ): Fox[AnnotationWithTracings] =
    for {
      materializedAnnotation <- getNewestMatchingMaterializedAnnotation(annotationId, Some(targetVersion))
      annotationWithTracings <- findTracingsForAnnotation(materializedAnnotation) ?~> Msg.Annotation.findTracingsFailed
      annotationWithTracingsAndMappings <- findEditableMappingsForAnnotation(
        annotationId,
        annotationWithTracings,
        materializedAnnotation.version,
        targetVersion // Note: this targetVersion is used for the updater buffers, and is overwritten for each update group, see annotation.withNewUpdaters
      ) ?~> Msg.Annotation.findEditableMappingsFailed
      annotationWithTracingsAndBuffers = findVolumeBucketBuffersForAnnotation(
        annotationId,
        annotationWithTracingsAndMappings,
        targetVersion
      )
      updated <- applyPendingUpdates(
        annotationWithTracingsAndBuffers,
        annotationId,
        targetVersion,
        reportChangesToWk
      ) ?~> Msg.Annotation.ApplyUpdate.failed
    } yield updated

  def currentMaterializableVersion(annotationId: ObjectId): Fox[Long] =
    tracingDataStore.annotationUpdates.getVersion(
      annotationId.toString,
      mayBeEmpty = Some(true),
      emptyFallback = Some(0L)
    )

  def currentMaterializedVersion(annotationId: ObjectId): Fox[Long] =
    tracingDataStore.annotations.getVersion(annotationId.toString, mayBeEmpty = Some(true), emptyFallback = Some(0L))

  private def newestMatchingMaterializedSkeletonVersion(tracingId: String, targetVersion: Long): Fox[Long] =
    tracingDataStore.skeletons.getVersion(
      tracingId,
      version = Some(targetVersion),
      mayBeEmpty = Some(true),
      emptyFallback = Some(0L)
    )

  private def newestMatchingMaterializedEditableMappingVersion(tracingId: String, targetVersion: Long): Fox[Long] =
    tracingDataStore.editableMappingsInfo.getVersion(
      tracingId,
      version = Some(targetVersion),
      mayBeEmpty = Some(true),
      emptyFallback = Some(0L)
    )

  private def getNewestMatchingMaterializedAnnotation(
      annotationId: ObjectId,
      version: Option[Long]
  ): Fox[AnnotationProto] =
    for {
      keyValuePair <- tracingDataStore.annotations.get[AnnotationProto](
        annotationId.toString,
        mayBeEmpty = Some(true),
        version = version
      )(fromProtoBytes[AnnotationProto]) ?~> Msg.Annotation.getAnnotationFailed
    } yield keyValuePair.value

  private def applyUpdate(
      annotationId: ObjectId,
      annotationWithTracings: AnnotationWithTracings,
      updateAction: UpdateAction,
      targetVersion: Long // Note: this is not the target version of this one update, but of all pending
  )(using ec: ExecutionContext, tc: TokenContext): Fox[AnnotationWithTracings] =
    updateAction match {
      case a: AddLayerAnnotationAction =>
        addLayer(annotationId, annotationWithTracings, a, targetVersion) ?~> Msg.Annotation.ApplyUpdate.addLayerFailed
      case a: DeleteLayerAnnotationAction =>
        Fox.successful(annotationWithTracings.deleteLayer(a))
      case a: UpdateLayerMetadataAnnotationAction =>
        Fox.successful(annotationWithTracings.updateLayerMetadata(a))
      case a: UpdateMetadataAnnotationAction =>
        Fox.successful(annotationWithTracings.updateMetadata(a))
      case a: UpdateCameraAnnotationAction =>
        Fox.successful(annotationWithTracings.updateCamera(a))
      case a: SkeletonUpdateAction =>
        annotationWithTracings.applySkeletonAction(a).toFox ?~> Msg.Annotation.ApplyUpdate.skeletonActionFailed
      case a: UpdateMappingNameVolumeAction if a.isEditable.contains(true) =>
        for {
          withNewEditableMapping <- addEditableMapping(
            annotationId,
            annotationWithTracings,
            a,
            targetVersion
          ) ?~> Msg.Annotation.ApplyUpdate.addEditableMappingFailed
          withApplyedVolumeAction <- withNewEditableMapping.applyVolumeAction(a).toFox
        } yield withApplyedVolumeAction
      case a: UpdateVolumeBucketDataHasChangedVolumeAction if !a.volumeBucketDataHasChanged =>
        // volumeBucketDataHasChanged can only ever be set to true (once bucket data was
        // mutated) and never back to false. A false value indicates a frontend bug.
        Fox.failure("Received updateVolumeBucketDataHasChanged action with value=false, which is not allowed.")
      case a: UpdateBucketPartialVolumeAction =>
        annotationWithTracings.applyUpdateBucketPartialVolumeAction(a)
      case a: UpdateActionsValidityVolumeAction =>
        applyValidityMarker(annotationId, annotationWithTracings, a, targetVersion) ?~>
          s"Failed to apply the ${InvalidationRefoldPlanner.markerName(a)} for v${a.markedVersion}."
      case a: DeleteSegmentDataVolumeAction =>
        applyDeleteSegmentDataVolumeAction(annotationId, annotationWithTracings, a, targetVersion) ?~>
          "Failed to delete segment data."
      case a: ApplyableVolumeUpdateAction =>
        annotationWithTracings.applyVolumeAction(a).toFox ?~> Msg.Annotation.ApplyUpdate.volumeActionFailed
      case a: AddBookmarkAnnotationAction =>
        Fox.successful(annotationWithTracings.addBookmark(a))
      case a: ApplyableBookmarkUpdateAction =>
        updateBookmark(annotationId, annotationWithTracings, a.id)(a.applyOn) ?~>
          Msg.Annotation.ApplyUpdate.updateBookmarkFailed
      case a: DeleteBookmarkAnnotationAction =>
        Fox.successful(annotationWithTracings.deleteBookmark(a))
      case a: EditableMappingUpdateAction =>
        annotationWithTracings.applyEditableMappingAction(a) ?~> Msg.Annotation.ApplyUpdate.editableMappingActionFailed
      case a: RevertToVersionAnnotationAction =>
        revertToVersion(
          annotationId,
          annotationWithTracings,
          a,
          targetVersion
        ) ?~> Msg.Annotation.ApplyUpdate.revertToVersionFailed
      case _: ResetToBaseAnnotationAction =>
        resetToBase(
          annotationId,
          annotationWithTracings,
          targetVersion
        ) ?~> Msg.Annotation.ApplyUpdate.resetToBaseFailed
      case _: CompactVolumeUpdateAction =>
        Fox.successful(annotationWithTracings) // No-op, as legacy compacted update actions cannot be applied
      case _: UpdateTdCameraAnnotationAction =>
        Fox.successful(annotationWithTracings) // No-op, exists just to mark these updates in the history / count times
      case _ => Fox.failure(s"Received unsupported AnnotationUpdateAction action ${Json.toJson(updateAction)}")
    }

  private def addLayer(
      annotationId: ObjectId,
      annotationWithTracings: AnnotationWithTracings,
      action: AddLayerAnnotationAction,
      targetVersion: Long
  )(using ec: ExecutionContext, tc: TokenContext): Fox[AnnotationWithTracings] =
    for {
      tracingId <- action.tracingId.toFox ?~> "add layer action has no tracingId"
      _ <- Fox.fromBool(
        !annotationWithTracings.annotation.annotationLayers.exists(_.name == action.layerParameters.getNameWithDefault)
      ) ?~> Msg.Annotation.ApplyUpdate.layerNameTaken
      _ <- Fox.fromBool(
        !annotationWithTracings.annotation.annotationLayers.exists(
          _.typ == AnnotationLayerTypeProto.Skeleton && action.layerParameters.typ == AnnotationLayerType.Skeleton
        )
      ) ?~> Msg.Annotation.ApplyUpdate.onlyOneSkeletonAllowed
      newTracing <- remoteWebknossosClient.createTracingFor(
        annotationId,
        action.layerParameters,
        previousVersion = targetVersion - 1
      )
      withNewLayer = annotationWithTracings.addLayer(action, tracingId, newTracing)

      withNewLayerAndBuffer = newTracing match {
        case Right(volumeTracing) if !volumeTracing.getHasEditableMapping =>
          withNewLayer.copy(volumeBucketBuffersByTracingId =
            withNewLayer.volumeBucketBuffersByTracingId.updated(
              tracingId,
              volumeTracingService.createVolumeBucketBuffer(annotationId, tracingId, volumeTracing, targetVersion)
            )
          )
        case _ => withNewLayer
      }
    } yield withNewLayerAndBuffer

  private def updateBookmark(
      annotationId: ObjectId,
      annotationWithTracings: AnnotationWithTracings,
      bookmarkId: Int
  )(transform: AnnotationBookmarkProto => AnnotationBookmarkProto)(implicit
      ec: ExecutionContext
  ): Fox[AnnotationWithTracings] =
    if (!annotationWithTracings.annotation.bookmarkIds.contains(bookmarkId)) Fox.successful(annotationWithTracings)
    else
      for {
        bookmark <- annotationWithTracings.updatedBookmarks.get(bookmarkId) match {
          case Some(updatedBookmark) => Fox.successful(updatedBookmark)
          case None                  =>
            annotationBookmarkService.findBookmark(annotationId, bookmarkId, annotationWithTracings.version)
        }
      } yield annotationWithTracings.withUpdatedBookmarks(Seq(transform(bookmark)))

  // After a revert, the bookmarks of the source version have to be written again at the new version.
  private def markAllBookmarksAsChanged(annotationId: ObjectId, sourceAnnotation: AnnotationWithTracings)(implicit
      ec: ExecutionContext
  ): Fox[AnnotationWithTracings] =
    for {
      bookmarks <- annotationBookmarkService.findBookmarks(
        annotationId,
        sourceAnnotation.annotation.bookmarkIds,
        sourceAnnotation.version
      )
    } yield sourceAnnotation.withUpdatedBookmarks(bookmarks)

  private def revertToVersion(
      annotationId: ObjectId,
      annotationWithTracings: AnnotationWithTracings,
      revertAction: RevertToVersionAnnotationAction,
      newVersion: Long
  )(using ec: ExecutionContext, tc: TokenContext): Fox[AnnotationWithTracings] =
    // Note: works only if revert actions are in separate update groups
    for {
      _ <- Fox.fromBool(
        revertAction.sourceVersion >= annotationWithTracings.annotation.earliestAccessibleVersion
      ) ?~> f"Trying to revert to ${revertAction.sourceVersion}, but earliest accessible is ${annotationWithTracings.annotation.earliestAccessibleVersion}"
      _ <- Fox.fromBool(
        revertAction.sourceVersion < newVersion
      ) ?~> Msg.Annotation.Revert.sourceVersionNotEarlier(revertAction.sourceVersion, newVersion)
      before = Instant.now
      sourceAnnotation: AnnotationWithTracings <- getWithTracings(
        annotationId,
        Some(revertAction.sourceVersion)
      ) ?~> Msg.Annotation.Revert.getSourceFailed
      _ <- revertDistributedElements(
        annotationId,
        annotationWithTracings,
        sourceAnnotation,
        revertAction.sourceVersion,
        newVersion
      ) ?~> Msg.Annotation.Revert.revertDistributedElementsFailed
      withBookmarks <- markAllBookmarksAsChanged(annotationId, sourceAnnotation)
      _ = Instant.logSince(
        before,
        s"Reverting annotation $annotationId from v${annotationWithTracings.version} to v${revertAction.sourceVersion}"
      )
    } yield withBookmarks.withLargestBookmarkIdOf(annotationWithTracings.annotation).markAllTreeBodiesAsChanged

  private def resetToBase(
      annotationId: ObjectId,
      annotationWithTracings: AnnotationWithTracings,
      newVersion: Long
  )(using ec: ExecutionContext, tc: TokenContext): Fox[AnnotationWithTracings] = {
    // Note: works only if reset actions are in separate update groups
    val sourceVersion = 0L // Tasks are currently always created with v0
    val before = Instant.now
    for {
      sourceAnnotation: AnnotationWithTracings <- getWithTracings(annotationId, Some(sourceVersion))
      _ <- revertDistributedElements(annotationId, annotationWithTracings, sourceAnnotation, sourceVersion, newVersion)
      withBookmarks <- markAllBookmarksAsChanged(annotationId, sourceAnnotation)
      _ = Instant.logSince(before, s"Resetting annotation $annotationId to base (v$sourceVersion)")
    } yield withBookmarks.withLargestBookmarkIdOf(annotationWithTracings.annotation).markAllTreeBodiesAsChanged
  }

  def saveAnnotationProto(
      annotationId: ObjectId,
      version: Long,
      annotationProto: AnnotationProto,
      toTemporaryStore: Boolean = false
  ): Fox[Unit] =
    if (toTemporaryStore)
      temporaryTracingService.saveAnnotationProto(annotationId, annotationProto)
    else
      tracingDataStore.annotations.put(annotationId.toString, version, annotationProto.toByteArray)

  def updateActionLog(
      annotationId: ObjectId,
      requestedNewestVersion: Option[Long],
      requestedOldestVersion: Option[Long],
      truncate: Boolean
  )(implicit
      ec: ExecutionContext
  ): Fox[JsValue] = {
    val MaxUpdateActionEntriesPerVersion = 1000
    def versionedTupleToJson(tuple: (Long, List[UpdateAction])): JsObject =
      Json.obj(
        "version" -> tuple._1,
        "value" -> Json.toJson(tuple._2)
      )

    for {
      isTemporaryAnnotation <- temporaryTracingService.isTemporaryAnnotation(annotationId)
      newestMaterializableVersion <- currentMaterializableVersion(annotationId)
      earliestAccessibleVersion <-
        if (isTemporaryAnnotation) Fox.successful(0L)
        else
          getNewestMatchingMaterializedAnnotation(annotationId, version = None)
            .map(_.earliestAccessibleVersion) ?~> Msg.Annotation.getNewestMaterializedFailed
      newestVersion = requestedNewestVersion.fold(newestMaterializableVersion)(math.min(_, newestMaterializableVersion))
      oldestVersion = math.max(requestedOldestVersion.getOrElse(0L), earliestAccessibleVersion)
      batchRanges =
        if (oldestVersion > newestVersion) Seq.empty
        else SequenceUtils.batchRangeInclusive(oldestVersion, newestVersion, batchSize = 1000).reverse
      updateActionBatches <- Fox.serialCombined(batchRanges.toList) { batchRange =>
        val batchFrom = batchRange._1
        val batchTo = batchRange._2
        tracingDataStore.annotationUpdates.getMultipleVersionsAsVersionValueTuple(
          annotationId.toString,
          Some(batchTo),
          Some(batchFrom)
        )(jsonFromBytes[List[UpdateAction]])
      }
      truncatedUpdateActionBatches =
        if (truncate)
          updateActionBatches.map(batch =>
            batch.map { case (version, updateActions) =>
              (
                version,
                withoutDuplicateBucketActions(updateActions).take(MaxUpdateActionEntriesPerVersion).map(_.truncated)
              )
            }
          )
        else updateActionBatches
    } yield Json.toJson(truncatedUpdateActionBatches.flatten.map(versionedTupleToJson))
  }

  // The version restore view only needs one of these per version to describe it
  private def withoutDuplicateBucketActions(updateActions: List[UpdateAction]): List[UpdateAction] = {
    val bucketPartialActions = updateActions.collect { case a: UpdateBucketPartialVolumeAction => a }
    val eagerBucketActions = updateActions.collect { case a: EagerUpdateBucketVolumeAction => a }
    val otherActions = updateActions.filter {
      case _: UpdateBucketPartialVolumeAction | _: EagerUpdateBucketVolumeAction => false
      case _                                                                     => true
    }
    bucketPartialActions.take(1) ++ eagerBucketActions.take(1) ++ otherActions
  }

  def findEditableMappingInfo(annotationId: ObjectId, tracingId: String, version: Option[Long] = None)(using
      ec: ExecutionContext,
      tc: TokenContext
  ): Fox[EditableMappingInfo] =
    for {
      annotation <- getWithTracings(annotationId, version) ?~> Msg.Annotation.getWithTracingsFailed
      tracing <- annotation.getEditableMappingInfo(tracingId).toFox ?~> Msg.Annotation.getEditableMappingFailed
    } yield tracing

  private def addEditableMapping(
      annotationId: ObjectId,
      annotationWithTracings: AnnotationWithTracings,
      action: UpdateMappingNameVolumeAction,
      targetVersion: Long
  )(using tc: TokenContext, ec: ExecutionContext): Fox[AnnotationWithTracings] =
    for {
      volumeTracing <- annotationWithTracings.getVolume(action.actionTracingId).toFox
      _ <- assertMappingIsNotLocked(volumeTracing)
      _ <- Fox.fromBool(
        !volumeTracing.volumeBucketDataHasChanged.getOrElse(false)
      ) ?~> Msg.Annotation.volumeBucketsNotEmpty
      baseMappingName <- volumeTracing.mappingName.toFox ?~> Msg.Annotation.makeEditableNoBaseMapping
      editableMappingInfo = editableMappingService.create(baseMappingName)
      updater <- editableMappingUpdaterFor(
        annotationId,
        action.actionTracingId,
        volumeTracing,
        editableMappingInfo,
        annotationWithTracings.version,
        targetVersion
      )
    } yield annotationWithTracings.addEditableMapping(action.actionTracingId, editableMappingInfo, updater)

  def assertMappingIsNotChunkedGraph(
      annotationId: ObjectId,
      volumeTracing: VolumeTracing,
      mappingName: String
  )(using ec: ExecutionContext, tc: TokenContext): Fox[Unit] =
    for {
      isChunkedGraph <- isChunkedGraphMapping(annotationId, volumeTracing, mappingName)
      _ <- Fox.fromBool(!isChunkedGraph) ?~> Msg.Annotation.makeEditableChunkedGraphMapping
    } yield ()

  /** Restoring an older version is refused while a volume layer uses a chunkedgraph (CAVE) mapping. Edits of the graph
    * go to CAVE directly and are not part of the annotation's history, so a restore could not take them back.
    */
  def assertNoChunkedGraphMappingIsUsed(annotationId: ObjectId)(using
      ec: ExecutionContext,
      tc: TokenContext
  ): Fox[Unit] =
    for {
      annotation <- get(annotationId, None)
      volumeTracingIds = annotation.annotationLayers.filter(_.typ == AnnotationLayerTypeProto.Volume).map(_.tracingId)
      _ <- Fox.serialCombined(volumeTracingIds.toList) { tracingId =>
        for {
          volumeTracing <- findVolume(annotationId, tracingId)
          isChunkedGraph <- Fox
            .runOptional(volumeTracing.mappingName)(isChunkedGraphMapping(annotationId, volumeTracing, _))
            .map(_.getOrElse(false))
          _ <- Fox.fromBool(!isChunkedGraph) ?~> Msg.Annotation.revertWithChunkedGraphMapping
        } yield ()
      }
    } yield ()

  // The mapping is an agglomerate attachment of the fallback layer with the data format pcg.
  private def isChunkedGraphMapping(
      annotationId: ObjectId,
      volumeTracing: VolumeTracing,
      mappingName: String
  )(using ec: ExecutionContext, tc: TokenContext): Fox[Boolean] =
    volumeTracing.fallbackLayer match {
      case None            => Fox.successful(false)
      case Some(layerName) =>
        for {
          dataSource <- remoteWebknossosClient.getDataSourceForAnnotation(annotationId)
        } yield (for {
          layer <- dataSource.getDataLayer(layerName)
          attachments <- layer.attachments
          agglomerate <- attachments.agglomerates.find(_.name == mappingName)
        } yield agglomerate.dataFormat == LayerAttachmentDataformat.pcg).getOrElse(false)
    }

  private def assertMappingIsNotLocked(volumeTracing: VolumeTracing)(implicit ec: ExecutionContext): Fox[Unit] =
    Fox.fromBool(!volumeTracing.mappingIsLocked.getOrElse(false)) ?~> Msg.Annotation.ApplyUpdate.mappingIsLocked

  private def applyDeleteSegmentDataVolumeAction(
      annotationId: ObjectId,
      annotationWithTracings: AnnotationWithTracings,
      action: DeleteSegmentDataVolumeAction,
      targetVersion: Long
  )(using ec: ExecutionContext, tc: TokenContext): Fox[AnnotationWithTracings] =
    for {
      tracing <- annotationWithTracings.getVolume(action.actionTracingId).toFox
      _ <- Fox.fromBool(
        tracing.getHasSegmentIndex
      ) ?~> "Cannot delete segment data for annotations without segment index."
      bucketBuffer <- annotationWithTracings.volumeBucketBuffersByTracingId.get(action.actionTracingId).toFox
      fallbackLayerOpt <- volumeTracingService.getFallbackLayer(annotationId, tracing)
      // At targetVersion rather than tracing.version, so that the index includes eager bucket updates saved
      // within the update groups currently being applied.
      indexedBucketPositions <- volumeSegmentIndexService.getAllBucketPositionsForSegment(
        tracing,
        fallbackLayerOpt,
        action.actionTracingId,
        action.id.toLong,
        tracing.mappingName,
        editableMappingTracingId = None, // bucket buffers only exist for volumesThatDoNotHaveEditableMapping
        targetVersion
      )
      // Lazy bucket updates earlier in these update groups reach the index only after they are all applied.
      bufferedBucketPositions = bucketBuffer.bucketPositionsWithPendingAddition(action.id.toLong)
      bucketPositions = (indexedBucketPositions ++ bufferedBucketPositions).distinct
      _ <- bucketBuffer.applyDeleteSegmentDataAction(bucketPositions, action.id.toLong)
    } yield annotationWithTracings

  /*
   * Markers (invalidation and revalidation markers) are applied by re-folding the layer's buckets in its bucket buffer,
   * which only exists for persisted volume layers without an editable mapping. Checked when saving, on the newest
   * version before the markers (InvalidationRefoldPlanner.validate covers changes between the marked version and the
   * marker).
   */
  def assertCanApplyValidityMarkers(annotationId: ObjectId, tracingIds: Set[String])(using
      ec: ExecutionContext,
      tc: TokenContext
  ): Fox[Unit] =
    for {
      isTemporaryAnnotation <- temporaryTracingService.isTemporaryAnnotation(annotationId)
      _ <- Fox.fromBool(!isTemporaryAnnotation) ?~>
        "Cannot invalidate or revalidate update actions of temporary annotations." ~> UNPROCESSABLE_ENTITY
      annotation <- getWithTracings(annotationId, None)
      _ <- Fox.serialCombined(tracingIds.toSeq) { tracingId =>
        for {
          tracing <- annotation.getVolume(tracingId).toFox ?~>
            s"Cannot invalidate or revalidate update actions: no volume layer $tracingId." ~> UNPROCESSABLE_ENTITY
          _ <- Fox.fromBool(!tracing.getHasEditableMapping) ?~>
            s"Cannot invalidate or revalidate update actions of volume layer $tracingId, it has an editable mapping." ~>
            UNPROCESSABLE_ENTITY
        } yield ()
      }
    } yield ()

  private def applyValidityMarker(
      annotationId: ObjectId,
      annotationWithTracings: AnnotationWithTracings,
      action: UpdateActionsValidityVolumeAction,
      targetVersion: Long
  )(using ec: ExecutionContext): Fox[AnnotationWithTracings] =
    for {
      _ <- annotationWithTracings.getVolume(action.actionTracingId).toFox
      bucketBuffer <- annotationWithTracings.volumeBucketBuffersByTracingId.get(action.actionTracingId).toFox ?~>
        "Cannot invalidate or revalidate update actions of volume layers with an editable mapping."
      _ <- invalidationRefoldService.applyMarker(
        annotationId,
        bucketBuffer,
        action,
        materializedVersion = annotationWithTracings.version,
        targetVersion
      )
    } yield annotationWithTracings

  private def applyPendingUpdates(
      annotationWithTracingsAndMappings: AnnotationWithTracings,
      annotationId: ObjectId,
      targetVersion: Long,
      reportChangesToWk: Boolean
  )(using ec: ExecutionContext, tc: TokenContext): Fox[AnnotationWithTracings] =
    for {
      updateGroupsAsSaved <- findPendingUpdates(
        annotationId,
        annotationWithTracingsAndMappings,
        targetVersion
      ) ?~> Msg.Annotation.findPendingUpdatesFailed
      updatesGroupsRegrouped <- reorderAndRegroupByIsolationSensitiveActions(updateGroupsAsSaved).toFox
      updated <- applyUpdatesGrouped(
        annotationWithTracingsAndMappings,
        annotationId,
        updatesGroupsRegrouped,
        reportChangesToWk
      ) ?~> Msg.Annotation.ApplyUpdate.innerFailed
    } yield updated.withVersion(
      targetVersion
    ) // set version again, because extraSkeleton update filtering may skip latest version

  private def findPendingUpdates(annotationId: ObjectId, annotation: AnnotationWithTracings, desiredVersion: Long)(
      implicit ec: ExecutionContext
  ): Fox[List[(Long, List[UpdateAction])]] =
    for {
      extraSkeletonUpdates <- findExtraSkeletonUpdates(annotationId, annotation, desiredVersion)
      extraEditableMappingUpdates <- findExtraEditableMappingUpdates(annotationId, annotation, desiredVersion)
      existingVersion = annotation.version
      pendingAnnotationUpdates <-
        if (desiredVersion == existingVersion) Fox.successful(List.empty)
        else {
          tracingDataStore.annotationUpdates.getMultipleVersionsAsVersionValueTuple(
            annotationId.toString,
            Some(desiredVersion),
            Some(existingVersion + 1)
          )(jsonFromBytes[List[UpdateAction]])
        }
    } yield
      // Ordering must be preserved (newest versions first). Thus we append, not prepend the (older) extra updates.
      pendingAnnotationUpdates ++ (extraSkeletonUpdates ++ extraEditableMappingUpdates).sortBy(_._1)(using
        Ordering[Long].reverse
      )

  /*
   * The migration of https://github.com/scalableminds/webknossos/pull/7917 does not guarantee that the skeleton layer
   * is materialized at the same version as the annotation. So even if we have an existing annotation version,
   * we may fetch skeleton updates *older* than it, in order to fully construct the state of that version.
   * Only annotations from before that migration have this skeletonMayHavePendingUpdates=Some(true).
   */
  private def findExtraSkeletonUpdates(annotationId: ObjectId, annotation: AnnotationWithTracings, targetVersion: Long)(
      implicit ec: ExecutionContext
  ): Fox[List[(Long, List[UpdateAction])]] =
    if (annotation.annotation.skeletonMayHavePendingUpdates.getOrElse(false)) {
      annotation.getSkeletonId.map { skeletonId =>
        for {
          materializedSkeletonVersion <- newestMatchingMaterializedSkeletonVersion(skeletonId, targetVersion)
          extraUpdates <-
            if (materializedSkeletonVersion < annotation.version) {
              tracingDataStore.annotationUpdates.getMultipleVersionsAsVersionValueTuple(
                annotationId.toString,
                Some(annotation.version),
                Some(materializedSkeletonVersion + 1)
              )(jsonFromBytes[List[UpdateAction]])
            } else Fox.successful(List.empty)
          extraSkeletonUpdates = filterSkeletonUpdates(extraUpdates)
        } yield extraSkeletonUpdates
      }.getOrElse(Fox.successful(List.empty))
    } else Fox.successful(List.empty)

  private def filterSkeletonUpdates(
      updateGroups: List[(Long, List[UpdateAction])]
  ): List[(Long, List[SkeletonUpdateAction])] =
    updateGroups.flatMap { case (version, updateGroup) =>
      val updateGroupFiltered = updateGroup.flatMap {
        case a: SkeletonUpdateAction => Some(a)
        case _                       => None
      }
      if (updateGroupFiltered.nonEmpty) {
        Some((version, updateGroupFiltered))
      } else None
    }

  // Same problem as with skeletons, see comment above
  // Note that the EditableMappingUpdaters are passed only the “oldVersion” that is the materialized annotation version
  // not the actual materialized editableMapping version, but that should yield the same data when loading from fossil.
  private def findExtraEditableMappingUpdates(
      annotationId: ObjectId,
      annotation: AnnotationWithTracings,
      targetVersion: Long
  )(implicit ec: ExecutionContext): Fox[List[(Long, List[UpdateAction])]] =
    if (annotation.annotation.editableMappingsMayHavePendingUpdates.getOrElse(false)) {
      for {
        updatesByEditableMapping <- Fox.serialCombined(annotation.getEditableMappingTracingIds) { tracingId =>
          for {
            materializedEditableMappingVersion <- newestMatchingMaterializedEditableMappingVersion(
              tracingId,
              targetVersion
            )
            extraUpdates <-
              if (materializedEditableMappingVersion < annotation.version) {
                tracingDataStore.annotationUpdates.getMultipleVersionsAsVersionValueTuple(
                  annotationId.toString,
                  Some(annotation.version),
                  Some(materializedEditableMappingVersion + 1)
                )(jsonFromBytes[List[UpdateAction]])
              } else Fox.successful(List.empty)
            extraUpdatesForThisMapping = filterEditableMappingUpdates(extraUpdates, tracingId)
          } yield extraUpdatesForThisMapping
        }
      } yield updatesByEditableMapping.flatten
    } else Fox.successful(List.empty)

  private def filterEditableMappingUpdates(
      updateGroups: List[(Long, List[UpdateAction])],
      tracingId: String
  ): List[(Long, List[EditableMappingUpdateAction])] =
    updateGroups.flatMap { case (version, updateGroup) =>
      val updateGroupFiltered = updateGroup.flatMap {
        case a: EditableMappingUpdateAction if a.actionTracingId == tracingId => Some(a)
        case _                                                                => None
      }
      if (updateGroupFiltered.nonEmpty) {
        Some((version, updateGroupFiltered))
      } else None
    }

  private def findTracingsForAnnotation(
      annotation: AnnotationProto
  )(implicit ec: ExecutionContext): Fox[AnnotationWithTracings] = {
    val skeletonTracingIds =
      annotation.annotationLayers.filter(_.typ == AnnotationLayerTypeProto.Skeleton).map(_.tracingId)
    val volumeTracingIds =
      annotation.annotationLayers.filter(_.typ == AnnotationLayerTypeProto.Volume).map(_.tracingId)
    for {
      skeletonTracings <- Fox.serialCombined(skeletonTracingIds.toList)(id =>
        findSkeletonRawFilledWithTreeBodies(id, Some(annotation.version))
      ) ?~> Msg.Annotation.findSkeletonRawFailed
      volumeTracings <- Fox.serialCombined(volumeTracingIds.toList)(id =>
        findVolumeRaw(id, Some(annotation.version))
      ) ?~> Msg.Annotation.findVolumeRawFailed
      skeletonTracingsMap: Map[String, Either[SkeletonTracingWithUpdatedTreeIds, VolumeTracing]] = skeletonTracingIds
        .zip(
          skeletonTracings.map(versioned =>
            Left[SkeletonTracingWithUpdatedTreeIds, VolumeTracing](
              SkeletonTracingWithUpdatedTreeIds(versioned.value, Set.empty)
            )
          )
        )
        .toMap
      volumeTracingsMap: Map[String, Either[SkeletonTracingWithUpdatedTreeIds, VolumeTracing]] = volumeTracingIds
        .zip(volumeTracings.map(versioned => Right[SkeletonTracingWithUpdatedTreeIds, VolumeTracing](versioned.value)))
        .toMap
    } yield AnnotationWithTracings(annotation, skeletonTracingsMap ++ volumeTracingsMap, Map.empty, Map.empty)
  }

  private def findEditableMappingsForAnnotation(
      annotationId: ObjectId,
      annotationWithTracings: AnnotationWithTracings,
      currentMaterializedVersion: Long,
      targetVersion: Long
  )(using ec: ExecutionContext, tc: TokenContext) = {
    val volumeWithEditableMapping = annotationWithTracings.volumesThatHaveEditableMapping
    for {
      idInfoUpdaterTuples <- Fox.serialCombined(volumeWithEditableMapping) { case (volumeTracing, volumeTracingId) =>
        for {
          editableMappingInfo <- getEditableMappingInfoRaw(
            volumeTracingId,
            Some(annotationWithTracings.version)
          ) ?~> Msg.Annotation.getEditableMappingInfoRawFailed
          updater <- editableMappingUpdaterFor(
            annotationId,
            volumeTracingId,
            volumeTracing,
            editableMappingInfo.value,
            currentMaterializedVersion,
            targetVersion
          ) ?~> "EditableMappingUpdater.initialize.failed"
        } yield (editableMappingInfo.key, (editableMappingInfo.value, updater))
      }
    } yield annotationWithTracings.copy(editableMappingsByTracingId = idInfoUpdaterTuples.toMap)
  }

  private def findVolumeBucketBuffersForAnnotation(
      annotationId: ObjectId,
      annotationWithTracings: AnnotationWithTracings,
      targetVersion: Long
  )(using ec: ExecutionContext, tc: TokenContext): AnnotationWithTracings = {
    val volumesWithoutEditableMapping = annotationWithTracings.volumesThatDoNotHaveEditableMapping
    val bucketBuffersById = volumesWithoutEditableMapping.map { case (volumeTracing, volumeTracingId) =>
      volumeTracingId -> volumeTracingService.createVolumeBucketBuffer(
        annotationId,
        volumeTracingId,
        volumeTracing,
        targetVersion
      )
    }.toMap
    annotationWithTracings.copy(volumeBucketBuffersByTracingId = bucketBuffersById)
  }

  protected def getEditableMappingInfoRaw(
      volumeTracingId: String,
      version: Option[Long]
  ): Fox[VersionedKeyValuePair[EditableMappingInfo]] =
    tracingDataStore.editableMappingsInfo.get(volumeTracingId, version = version)(fromProtoBytes[EditableMappingInfo])

  private def editableMappingUpdaterFor(
      tracingId: String,
      remoteFallbackLayer: RemoteFallbackLayer,
      editableMappingInfo: EditableMappingInfo,
      currentMaterializedVersion: Long,
      targetVersion: Long
  )(using tc: TokenContext): EditableMappingUpdater =
    new EditableMappingUpdater(
      tracingId,
      editableMappingInfo.baseMappingName,
      currentMaterializedVersion,
      targetVersion,
      remoteFallbackLayer,
      tc,
      remoteDatastoreClient,
      editableMappingService,
      tracingDataStore
    )

  protected def editableMappingUpdaterFor(
      annotationId: ObjectId,
      tracingId: String,
      volumeTracing: VolumeTracing,
      editableMappingInfo: EditableMappingInfo,
      currentMaterializedVersion: Long,
      targetVersion: Long
  )(using tc: TokenContext, ec: ExecutionContext): Fox[EditableMappingUpdater] =
    for {
      remoteFallbackLayer <- remoteFallbackLayerForVolumeTracing(volumeTracing, annotationId)
    } yield editableMappingUpdaterFor(
      tracingId,
      remoteFallbackLayer,
      editableMappingInfo,
      currentMaterializedVersion,
      targetVersion
    )

  private def applyUpdatesGrouped(
      annotation: AnnotationWithTracings,
      annotationId: ObjectId,
      updateGroups: List[(Long, List[UpdateAction])],
      reportChangesToWk: Boolean
  )(using ec: ExecutionContext, tc: TokenContext): Fox[AnnotationWithTracings] = {
    def updateGroupedIter(
        annotationWithTracingsFox: Fox[AnnotationWithTracings],
        remainingUpdateGroups: List[(Long, List[UpdateAction])]
    ): Fox[AnnotationWithTracings] =
      annotationWithTracingsFox.shiftBox.flatMap {
        case Empty                        => Fox.empty
        case Full(annotationWithTracings) =>
          remainingUpdateGroups match {
            case List()              => Fox.successful(annotationWithTracings)
            case updateGroup :: tail =>
              updateGroupedIter(
                applyUpdates(annotationWithTracings, annotationId, updateGroup._2, updateGroup._1, reportChangesToWk),
                tail
              )
          }
        case _ => annotationWithTracingsFox
      }

    updateGroupedIter(Fox.successful(annotation), updateGroups)
  }

  private def applyUpdates(
      annotationWithTracings: AnnotationWithTracings,
      annotationId: ObjectId,
      updates: List[UpdateAction],
      targetVersion: Long,
      reportChangesToWk: Boolean
  )(using ec: ExecutionContext, tc: TokenContext): Fox[AnnotationWithTracings] = {

    def updateIter(
        annotationWithTracingsFox: Fox[AnnotationWithTracings],
        remainingUpdates: List[UpdateAction]
    ): Fox[AnnotationWithTracings] =
      annotationWithTracingsFox.shiftBox.flatMap {
        case Empty                        => Fox.empty
        case Full(annotationWithTracings) =>
          remainingUpdates match {
            case List()         => Fox.successful(annotationWithTracings)
            case update :: tail =>
              updateIter(applyUpdate(annotationId, annotationWithTracings, update, targetVersion), tail)
          }
        case _ => annotationWithTracingsFox
      }

    if (updates.isEmpty) Fox.successful(annotationWithTracings)
    else {
      for {
        withNewUpdaters = annotationWithTracings.withNewUpdaters(annotationWithTracings.version, targetVersion)
        _ <- withNewUpdaters.prefillVolumeBucketBuffers(updates) ?~> "Failed to prefill volume bucket buffers."
        updated <- updateIter(Fox.successful(withNewUpdaters), updates)
        updatedWithNewVersion = updated.withVersion(targetVersion)
        _ <- updatedWithNewVersion
          .flushEditableMappingUpdaterBuffers() ?~> Msg.Annotation.flushEditableMappingUpdaterBuffersFailed
        _ <- flushUpdatedTracings(updatedWithNewVersion, updates) ?~> Msg.Annotation.flushUpdatedTracingsFailed
        _ <- updatedWithNewVersion.flushVolumeBucketBuffers()
        _ <- updateSegmentIndicesFromBucketBuffers(updatedWithNewVersion, annotationId) ?~>
          "Failed to update segment index from volume bucket buffers."
        // Bookmarks are flushed before the annotation proto that references them.
        _ <- annotationBookmarkService.saveBookmarks(
          annotationId,
          targetVersion,
          updatedWithNewVersion.updatedBookmarks.values
        ) ?~> Msg.Annotation.flushBookmarksFailed
        _ <- flushAnnotationInfo(annotationId, updatedWithNewVersion) ?~> Msg.Annotation.flushAnnotationInfoFailed
        _ <- Fox.runIf(reportChangesToWk && annotationWithTracings.annotation != updated.annotation)(
          remoteWebknossosClient.updateAnnotation(annotationId, updatedWithNewVersion.annotation)
        ) ?~> Msg.Annotation.updateRemoteFailed
      } yield updatedWithNewVersion.withoutUpdatedBookmarks
    }
  }

  private def flushUpdatedTracings(annotationWithTracings: AnnotationWithTracings, updates: List[UpdateAction])(implicit
      ec: ExecutionContext
  ) = {
    // Flush updated tracing objects, but only if they were updated.
    // If they weren’t updated, the older versions that will automatically be fetched are guaranteed identical
    val allMayHaveUpdates = updates.exists {
      case _: RevertToVersionAnnotationAction => true
      case _: ResetToBaseAnnotationAction     => true
      case _                                  => false
    }
    val tracingIdsWithUpdates: Set[String] = updates.flatMap {
      // These only mutate bucket data / the segment index (flushed separately), never the tracing proto itself.
      case _: LazyBucketMutatingVolumeUpdateAction => None
      case a: LayerUpdateAction                    => Some(a.actionTracingId)
      case a: AddLayerAnnotationAction => a.tracingId // tracingId is an option, but filled on save. Drop Nones
      case _                           => None
    }.toSet
    // Cached bucket providers of the volume tracing store must not outlive a mapping change, because the mapping is
    // applied to the fallback data. A revert or reset may change it as well.
    val tracingIdsWithMappingChange: Set[String] = updates.collect { case a: UpdateMappingNameVolumeAction =>
      a.actionTracingId
    }.toSet
    for {
      _ <- Fox.serialCombined(annotationWithTracings.getVolumes) {
        case (volumeTracingId, volumeTracing) if allMayHaveUpdates || tracingIdsWithUpdates.contains(volumeTracingId) =>
          for {
            _ <- volumeTracingService.saveVolume(volumeTracingId, volumeTracing.version, volumeTracing)
            _ = if (allMayHaveUpdates || tracingIdsWithMappingChange.contains(volumeTracingId))
              volumeTracingService.clearBucketProviderCache(volumeTracingId)
          } yield ()
        case _ => Fox.successful(())
      }
      _ <- Fox.serialCombined(annotationWithTracings.getSkeletons) {
        case (skeletonTracingId, skeletonTracing)
            if allMayHaveUpdates || tracingIdsWithUpdates.contains(skeletonTracingId) =>
          flushSkeletonTracingWithSeparatedTreeBodies(annotationWithTracings, skeletonTracingId, skeletonTracing)
        case _ => Fox.successful(())
      }
      _ <- Fox.serialCombined(annotationWithTracings.getEditableMappingsInfo) {
        case (volumeTracingId, editableMappingInfo)
            if allMayHaveUpdates || tracingIdsWithUpdates.contains(volumeTracingId) =>
          tracingDataStore.editableMappingsInfo.put(
            volumeTracingId,
            annotationWithTracings.version,
            editableMappingInfo.toByteArray
          )
        case _ => Fox.successful(())
      }
    } yield ()
  }

  private def flushSkeletonTracingWithSeparatedTreeBodies(
      annotationWithTracings: AnnotationWithTracings,
      skeletonTracingId: String,
      skeletonTracing: SkeletonTracing
  )(implicit ec: ExecutionContext): Fox[Unit] =
    for {
      // All tree bodies that were changed by the update actions need to be stored
      updatedTreeIds <- annotationWithTracings.getUpdatedTreeBodyIdsForSkeleton(skeletonTracingId).toFox
      _ <- skeletonTracingService.saveSkeleton(
        skeletonTracingId,
        skeletonTracing.version,
        skeletonTracing,
        flushOnlyTheseTreeIds = Some(updatedTreeIds)
      )
    } yield ()

  private def flushAnnotationInfo(annotationId: ObjectId, annotationWithTracings: AnnotationWithTracings) =
    saveAnnotationProto(annotationId, annotationWithTracings.version, annotationWithTracings.annotation)

  private def updateSegmentIndicesFromBucketBuffers(
      annotationWithTracings: AnnotationWithTracings,
      annotationId: ObjectId
  )(using ec: ExecutionContext, tc: TokenContext): Fox[Unit] =
    Fox
      .serialCombined(annotationWithTracings.volumeBucketBuffersByTracingId.toList) { case (tracingId, bucketBuffer) =>
        for {
          tracing <- annotationWithTracings.getVolume(tracingId).toFox
          hasSegmentIndexChanges =
            bucketBuffer.segmentAdditions.values.exists(_.nonEmpty) ||
              bucketBuffer.segmentRemovals.values.exists(_.nonEmpty)
          _ <- Fox.runIf(tracing.getHasSegmentIndex && hasSegmentIndexChanges) {
            for {
              fallbackLayerOpt <- volumeTracingService.getFallbackLayer(annotationId, tracing)
              _ <- volumeSegmentIndexService.updateFromBucketRemovalsAndAdditions(
                tracingId,
                tracing,
                fallbackLayerOpt,
                annotationWithTracings.version,
                bucketBuffer.segmentAdditions,
                bucketBuffer.segmentRemovals
              )
            } yield ()
          }
        } yield ()
      }
      .map(_ => ())

  private def determineTargetVersion(
      annotationId: ObjectId,
      newestMaterializedAnnotation: AnnotationProto,
      requestedVersionOpt: Option[Long]
  ): Fox[Long] =
    /*
     * Determines the newest saved version from the updates column.
     * if there are no updates at all, assume annotation is brand new (possibly created from NML,
     * hence the emptyFallbck newestMaterializedAnnotation.version)
     */
    for {
      newestUpdateVersion <- tracingDataStore.annotationUpdates.getVersion(
        annotationId.toString,
        mayBeEmpty = Some(true),
        emptyFallback = Some(newestMaterializedAnnotation.version)
      )
      targetVersion = requestedVersionOpt match {
        case None                   => newestUpdateVersion
        case Some(requestedVersion) =>
          math.max(
            newestMaterializedAnnotation.earliestAccessibleVersion,
            math.min(requestedVersion, newestUpdateVersion)
          )
      }
    } yield targetVersion

  def editableMappingLayer(annotationId: ObjectId, tracingId: String, tracing: VolumeTracing): EditableMappingLayer =
    EditableMappingLayer(
      name = tracingId,
      boundingBox = boundingBoxFromProto(tracing.boundingBox),
      resolutions = tracing.mags.map(vec3IntFromProto).toList,
      largestSegmentId = Some(0L),
      elementClass = elementClassFromProto(tracing.elementClass),
      tracing = tracing,
      annotationId = annotationId,
      annotationService = this,
      editableMappingService = editableMappingService
    )

  def baseMappingName(annotationId: ObjectId, tracingId: String, tracing: VolumeTracing)(using
      ec: ExecutionContext,
      tc: TokenContext
  ): Fox[Option[String]] =
    if (tracing.getHasEditableMapping)
      for {
        editableMappingInfo <- findEditableMappingInfo(annotationId, tracingId)
      } yield Some(editableMappingInfo.baseMappingName)
    else Fox.successful(tracing.mappingName)

  def findVolumeRaw(tracingId: String, version: Option[Long] = None): Fox[VersionedKeyValuePair[VolumeTracing]] =
    tracingDataStore.volumes
      .get[VolumeTracing](tracingId, version, mayBeEmpty = Some(true))(fromProtoBytes[VolumeTracing])

  private def findSkeletonRawFilledWithTreeBodies(tracingId: String, version: Option[Long])(implicit
      ec: ExecutionContext
  ): Fox[VersionedKeyValuePair[SkeletonTracing]] =
    for {
      skeletonRawKeyValuePair <- findSkeletonRaw(tracingId, version)
      skeletonRaw = skeletonRawKeyValuePair.value
      newTrees: Seq[Tree] <-
        if (skeletonRaw.getStoredWithExternalTreeBodies) {
          Fox.serialCombined(skeletonRaw.trees) { tree =>
            for {
              treeBodyKeyValuePair <- tracingDataStore.skeletonTreeBodies
                .get[TreeBody](s"$tracingId/${tree.treeId}", version)(fromProtoBytes[TreeBody])
              treeBody = treeBodyKeyValuePair.value
            } yield tree.copy(nodes = treeBody.nodes, edges = treeBody.edges)
          }
        } else Fox.successful(skeletonRaw.trees)
      newSkeletonRaw = skeletonRaw.copy(trees = newTrees)
    } yield skeletonRawKeyValuePair.copy(value = newSkeletonRaw)

  private def findSkeletonRaw(tracingId: String, version: Option[Long]): Fox[VersionedKeyValuePair[SkeletonTracing]] =
    tracingDataStore.skeletons
      .get[SkeletonTracing](tracingId, version, mayBeEmpty = Some(true))(fromProtoBytes[SkeletonTracing])

  private def assertTemporaryAnnotationHasLayer(annotationId: ObjectId, tracingId: String)(using
      ec: ExecutionContext
  ): Fox[Unit] =
    for {
      annotation <- temporaryTracingService.getAnnotation(annotationId)
      _ <- Fox.fromBool(annotation.annotationLayers.exists(_.tracingId == tracingId)) ?~> Msg.Annotation.notFound
    } yield ()

  def findVolume(annotationId: ObjectId, tracingId: String, version: Option[Long] = None)(using
      tc: TokenContext,
      ec: ExecutionContext
  ): Fox[VolumeTracing] =
    for {
      isTemporaryAnnotation <- temporaryTracingService.isTemporaryAnnotation(annotationId)
      tracing <-
        if (isTemporaryAnnotation)
          for {
            _ <- assertTemporaryAnnotationHasLayer(annotationId, tracingId)
            tracing <- temporaryTracingService.getVolume(tracingId)
          } yield tracing
        else
          for {
            annotation <- getWithTracings(annotationId, version)
            tracing <- annotation.getVolume(tracingId).toFox
            migrated <- volumeTracingMigrationService.migrateTracing(tracing)
          } yield migrated
    } yield tracing

  def findSkeleton(
      annotationId: ObjectId,
      tracingId: String,
      version: Option[Long] = None
  )(using tc: TokenContext, ec: ExecutionContext): Fox[SkeletonTracing] =
    if (tracingId == TracingId.dummy)
      Fox.successful(skeletonTracingService.dummyTracing)
    else {
      for {
        isTemporaryAnnotation <- temporaryTracingService.isTemporaryAnnotation(annotationId)
        tracing <-
          if (isTemporaryAnnotation)
            for {
              _ <- assertTemporaryAnnotationHasLayer(annotationId, tracingId)
              tracing <- temporaryTracingService.getSkeleton(tracingId)
            } yield tracing
          else
            for {
              annotation <- getWithTracings(annotationId, version)
              tracing <- annotation.getSkeleton(tracingId).toFox
              migrated <- skeletonTracingMigrationService.migrateTracing(tracing)
            } yield migrated
      } yield tracing
    }

  def findMultipleVolumes(
      selectors: Seq[Option[TracingSelector]]
  )(using tc: TokenContext, ec: ExecutionContext): Fox[List[Option[VolumeTracing]]] =
    Fox.combined {
      selectors.map {
        case Some(selector) =>
          for {
            annotationId <- remoteWebknossosClient.getAnnotationIdForTracing(selector.tracingId)
            tracing <- findVolume(annotationId, selector.tracingId, selector.version).map(Some(_))
          } yield tracing
        case None => Fox.successful(None)
      }
    }

  def findMultipleSkeletons(
      selectors: Seq[Option[TracingSelector]]
  )(using tc: TokenContext, ec: ExecutionContext): Fox[List[Option[SkeletonTracing]]] =
    Fox.combined {
      selectors.map {
        case Some(selector) =>
          for {
            annotationId <- remoteWebknossosClient.getAnnotationIdForTracing(selector.tracingId)
            tracing <- findSkeleton(annotationId, selector.tracingId, selector.version).map(Some(_))
          } yield tracing
        case None => Fox.successful(None)
      }
    }

  // Bookmark ids and versions are kept, only their references to the duplicated tracings change.
  private def duplicateBookmarks(
      annotationId: ObjectId,
      newAnnotationId: ObjectId,
      annotation: AnnotationProto,
      tracingIdMap: Map[String, String]
  )(implicit ec: ExecutionContext): Fox[Unit] =
    for {
      bookmarks <- annotationBookmarkService.findBookmarks(annotationId, annotation.bookmarkIds, annotation.version)
      tracingRemapping = BookmarkTracingRemapping.forDuplicate(tracingIdMap)
      remappedBookmarks = bookmarks.map(bookmark => bookmark.withState(tracingRemapping(bookmark.state)))
      _ <- annotationBookmarkService.saveBookmarks(newAnnotationId, annotation.version, remappedBookmarks)
      _ <- annotationBookmarkService.duplicateThumbnails(annotationId, newAnnotationId, bookmarks)
    } yield ()

  def duplicate(
      annotationId: ObjectId,
      newAnnotationId: ObjectId,
      ownerId: ObjectId,
      requestingUserId: ObjectId,
      version: Option[Long],
      isFromTask: Boolean,
      datasetBoundingBox: Option[BoundingBox]
  )(using ec: ExecutionContext, tc: TokenContext): Fox[AnnotationProto] =
    for {
      v0Annotation <- get(annotationId, Some(0L))
      currentAnnotation <- get(annotationId, version)

      // Duplicate updates
      tracingIdMap <- duplicateUpdates(
        annotationId,
        newAnnotationId,
        v0Annotation.annotationLayers.map(_.tracingId),
        currentAnnotation.version
      )

      // Duplicate v0
      v0NewLayers <- Fox.serialCombined(v0Annotation.annotationLayers)(layer =>
        duplicateLayer(
          annotationId,
          newAnnotationId,
          ownerId,
          requestingUserId,
          layer,
          tracingIdMap,
          v0Annotation.version,
          isFromTask,
          datasetBoundingBox
        )
      )
      v0DuplicatedAnnotation = v0Annotation.copy(
        annotationLayers = v0NewLayers,
        earliestAccessibleVersion = v0Annotation.version
      )

      _ <- duplicateBookmarks(annotationId, newAnnotationId, v0Annotation, tracingIdMap)
      _ <- saveAnnotationProto(newAnnotationId, v0Annotation.version, v0DuplicatedAnnotation)

      // Duplicate current
      duplicatedAnnotation <-
        if (currentAnnotation.version > 0L) {
          for {
            newLayers <- Fox.serialCombined(currentAnnotation.annotationLayers)(layer =>
              duplicateLayer(
                annotationId,
                newAnnotationId,
                ownerId,
                requestingUserId,
                layer,
                tracingIdMap,
                currentAnnotation.version,
                isFromTask,
                datasetBoundingBox
              )
            )
            currentDuplicatedAnnotation = currentAnnotation.copy(
              annotationLayers = newLayers,
              earliestAccessibleVersion = currentAnnotation.version
            )
            _ <- duplicateBookmarks(annotationId, newAnnotationId, currentAnnotation, tracingIdMap)
            _ <- saveAnnotationProto(newAnnotationId, currentAnnotation.version, currentDuplicatedAnnotation)
          } yield currentDuplicatedAnnotation
        } else Fox.successful(v0DuplicatedAnnotation)

    } yield duplicatedAnnotation

  // Only needed to merge editable mappings (replays their updates), so only actionTracingIds are remapped.
  private def duplicateUpdates(
      annotationId: ObjectId,
      newAnnotationId: ObjectId,
      v0TracingIds: Seq[String],
      newestVersion: Long
  )(implicit ec: ExecutionContext): Fox[Map[String, String]] = {
    val tracingIdMapMutable = scala.collection.mutable.Map[String, String]()
    v0TracingIds.foreach { v0TracingId =>
      tracingIdMapMutable.put(v0TracingId, TracingId.generate)
    }
    val updateBatchRanges = SequenceUtils.batchRangeInclusive(0L, newestVersion, batchSize = 100)
    val updatesPutBuffer = new FossilDBPutBuffer(tracingDataStore.annotationUpdates)
    Fox
      .serialCombined(updateBatchRanges.toList) { batchRange =>
        for {
          updateLists: Seq[(Long, List[UpdateAction])] <- tracingDataStore.annotationUpdates
            .getMultipleVersionsAsVersionValueTuple(
              annotationId.toString,
              oldestVersion = Some(batchRange._1),
              newestVersion = Some(batchRange._2)
            )(jsonFromBytes[List[UpdateAction]])
          _ <- Fox.serialCombined(
            updateLists.reverse
          ) { // we reverse (order asc by version) so that addLayer comes before the layer’s updates
            case (version, updateList) =>
              for {
                updateListAdapted <- Fox.serialCombined(updateList) {
                  case a: AddLayerAnnotationAction =>
                    for {
                      actionTracingId <- a.tracingId.toFox ?~> "duplicating addLayer without tracingId"
                      _ = if (!tracingIdMapMutable.contains(actionTracingId)) {
                        a.tracingId
                          .foreach(actionTracingId => tracingIdMapMutable.put(actionTracingId, TracingId.generate))
                      }
                      mappedTracingId <- tracingIdMapMutable
                        .get(actionTracingId)
                        .toFox ?~> s"Trying to duplicate addLayer update action v$version for unknown layer $actionTracingId. Current layer map: ${tracingIdMapMutable.toMap}"
                    } yield a.copy(tracingId = Some(mappedTracingId))
                  case a: LayerUpdateAction =>
                    for {
                      mappedTracingId <- tracingIdMapMutable
                        .get(a.actionTracingId)
                        .toFox ?~> s"Trying to duplicate layer update action v$version for unknown layer ${a.actionTracingId}. Current layer map: ${tracingIdMapMutable.toMap}, v0TracingIds: $v0TracingIds"
                    } yield a.withActionTracingId(mappedTracingId)
                  case a: UpdateAction =>
                    Fox.successful(a)
                }
                _ <- updatesPutBuffer.put(
                  newAnnotationId.toString,
                  version,
                  jsonToBytes(Json.toJson(updateListAdapted))
                )
              } yield ()
          }
        } yield ()
      }
      .flatMap(_ => updatesPutBuffer.flush())
      .map(_ => tracingIdMapMutable.toMap)
  }

  private def duplicateLayer(
      annotationId: ObjectId,
      newAnnotationId: ObjectId,
      ownerId: ObjectId,
      requestingUserId: ObjectId,
      layer: AnnotationLayerProto,
      tracingIdMap: Map[String, String],
      version: Long,
      isFromTask: Boolean,
      datasetBoundingBox: Option[BoundingBox]
  )(using ec: ExecutionContext, tc: TokenContext): Fox[AnnotationLayerProto] =
    for {
      newTracingId <- tracingIdMap.get(layer.tracingId).toFox ?~> "duplicate unknown layer"
      _ <- layer.typ match {
        case AnnotationLayerTypeProto.Volume =>
          duplicateVolumeTracing(
            annotationId,
            layer.tracingId,
            version,
            newAnnotationId,
            newTracingId,
            version,
            ownerId,
            requestingUserId,
            isFromTask,
            None,
            datasetBoundingBox,
            MagRestrictions.empty,
            None,
            None
          )
        case AnnotationLayerTypeProto.Skeleton =>
          duplicateSkeletonTracing(
            annotationId,
            layer.tracingId,
            version,
            newTracingId,
            version,
            ownerId,
            requestingUserId,
            isFromTask,
            None,
            None,
            None
          )
        case AnnotationLayerTypeProto.Unrecognized(num) => Fox.failure(f"unrecognized annotation layer type: $num")
      }
    } yield layer.copy(tracingId = newTracingId)

  def duplicateVolumeTracing(
      sourceAnnotationId: ObjectId,
      sourceTracingId: String,
      sourceVersion: Long,
      newAnnotationId: ObjectId,
      newTracingId: String,
      newVersion: Long,
      ownerId: ObjectId,
      requestingUserId: ObjectId,
      isFromTask: Boolean,
      boundingBox: Option[BoundingBox],
      datasetBoundingBox: Option[BoundingBox],
      magRestrictions: MagRestrictions,
      editPosition: Option[Vec3Int],
      editRotation: Option[Vec3Double]
  )(using ec: ExecutionContext, tc: TokenContext): Fox[String] =
    for {
      sourceTracing <- findVolume(sourceAnnotationId, sourceTracingId, Some(sourceVersion))
      newTracing <- volumeTracingService.adaptVolumeForDuplicate(
        sourceAnnotationId,
        newTracingId,
        sourceTracing,
        isFromTask,
        boundingBox,
        datasetBoundingBox,
        magRestrictions,
        editPosition,
        editRotation,
        newVersion,
        ownerId,
        requestingUserId
      )
      _ <- volumeTracingService.saveVolume(newTracingId, newVersion, newTracing)
      _ <- Fox.runIf(!newTracing.getHasEditableMapping)(
        volumeTracingService.duplicateVolumeData(
          sourceAnnotationId,
          sourceTracingId,
          sourceTracing,
          newAnnotationId,
          newTracingId,
          newTracing
        )
      )
      _ <- Fox.runIf(newTracing.getHasEditableMapping)(
        duplicateEditableMapping(sourceAnnotationId, sourceTracingId, newTracingId, sourceVersion, newVersion)
      )
    } yield newTracingId

  private def duplicateEditableMapping(
      sourceAnnotationId: ObjectId,
      sourceTracingId: String,
      newTracingId: String,
      sourceVersion: Long,
      newVersion: Long
  )(using ec: ExecutionContext, tc: TokenContext): Fox[Unit] =
    for {
      editableMappingInfo <- findEditableMappingInfo(sourceAnnotationId, sourceTracingId, Some(sourceVersion))
      _ <- tracingDataStore.editableMappingsInfo.put(newTracingId, newVersion, editableMappingInfo.toByteArray)
      _ <- editableMappingService.duplicateSegmentToAgglomerate(
        sourceTracingId,
        newTracingId,
        sourceVersion,
        newVersion
      )
      _ <- editableMappingService.duplicateAgglomerateToGraph(sourceTracingId, newTracingId, sourceVersion, newVersion)
    } yield ()

  def duplicateSkeletonTracing(
      sourceAnnotationId: ObjectId,
      sourceTracingId: String,
      sourceVersion: Long,
      newTracingId: String,
      newVersion: Long,
      ownerId: ObjectId,
      requestingUserId: ObjectId,
      isFromTask: Boolean,
      editPosition: Option[Vec3Int],
      editRotation: Option[Vec3Double],
      boundingBox: Option[BoundingBox]
  )(using ec: ExecutionContext, tc: TokenContext): Fox[Unit] =
    for {
      skeleton <- findSkeleton(sourceAnnotationId, sourceTracingId, Some(sourceVersion))
      adaptedSkeleton = skeletonTracingService.adaptSkeletonForDuplicate(
        skeleton,
        isFromTask,
        editPosition,
        editRotation,
        boundingBox,
        newVersion,
        ownerId,
        requestingUserId
      )
      _ <- skeletonTracingService.saveSkeleton(newTracingId, newVersion, adaptedSkeleton)
    } yield ()

}
