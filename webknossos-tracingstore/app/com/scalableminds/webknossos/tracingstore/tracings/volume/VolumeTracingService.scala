package com.scalableminds.webknossos.tracingstore.tracings.volume

import com.google.inject.Inject
import com.scalableminds.util.Msg
import com.scalableminds.util.accesscontext.TokenContext
import com.scalableminds.util.box.{Box, Empty, Failure, Full}
import com.scalableminds.util.box.Box.tryo
import com.scalableminds.util.cache.AlfuCache
import com.scalableminds.util.geometry.{BoundingBox, Vec3Double, Vec3Int}
import com.scalableminds.util.io.{NamedStream, ZipIO}
import com.scalableminds.util.mvc.Formatter
import com.scalableminds.util.objectid.ObjectId
import com.scalableminds.util.time.Instant
import com.scalableminds.util.tools.{Fox, FoxIterator, MathUtils}
import com.scalableminds.util.tools.Fox.toFox
import com.scalableminds.webknossos.datastore.VolumeTracing.VolumeTracing
import com.scalableminds.webknossos.datastore.VolumeTracing.VolumeTracing.ElementClassProto
import com.scalableminds.webknossos.datastore.dataformats.wkw.WKWDataFormatHelper
import com.scalableminds.webknossos.datastore.geometry.NamedBoundingBoxProto
import com.scalableminds.webknossos.datastore.helpers.ProtoGeometryConversions
import com.scalableminds.webknossos.datastore.models.*
import com.scalableminds.webknossos.datastore.models.datasource.{AdditionalAxis, DataSourceId, ElementClass}
import com.scalableminds.webknossos.datastore.models.requests.DataServiceDataRequest
import com.scalableminds.webknossos.datastore.services.*
import com.scalableminds.webknossos.datastore.services.mesh.{
  AdHocMesh,
  AdHocMeshRequest,
  AdHocMeshService,
  AdHocMeshServiceHolder,
  SegmentSurfaceWithVolume,
  SegmentSurfaceRequest
}
import com.scalableminds.webknossos.tracingstore.annotation.UpdateTimingStats
import com.scalableminds.webknossos.tracingstore.files.TsTempFileService
import com.scalableminds.webknossos.tracingstore.tracings.TracingType.TracingType
import com.scalableminds.webknossos.tracingstore.tracings.*
import com.scalableminds.webknossos.tracingstore.tracings.volume.VolumeDataZipFormat.VolumeDataZipFormat
import com.scalableminds.webknossos.tracingstore.{TSRemoteDatastoreClient, TSRemoteWebknossosClient}
import com.typesafe.scalalogging.LazyLogging
import org.apache.commons.io.FileUtils

import java.io.*
import java.nio.file.Path
import java.util.Base64
import java.util.zip.Deflater
import scala.collection.mutable
import scala.concurrent.ExecutionContext
import scala.concurrent.duration.*

class VolumeTracingService @Inject() (
    tracingDataStore: TracingDataStore,
    adHocMeshServiceHolder: AdHocMeshServiceHolder,
    tempFileService: TsTempFileService,
    volumeSegmentIndexService: VolumeSegmentIndexService,
    datasetErrorLoggingService: TSDatasetErrorLoggingService,
    val temporaryTracingService: TemporaryTracingService,
    val remoteDatastoreClient: TSRemoteDatastoreClient,
    val remoteWebknossosClient: TSRemoteWebknossosClient
)(using ec: ExecutionContext)
    extends VolumeTracingBucketHelper
    with WKWDataFormatHelper
    with FallbackDataHelper
    with DataFinder
    with ColorGenerator
    with BoundingBoxMerger
    with VolumeDataZipHelper
    with ProtoGeometryConversions
    with AnnotationUserStateUtils
    with Formatter
    with LazyLogging {

  implicit val volumeDataStore: FossilDBClient = tracingDataStore.volumeData

  val tracingType: TracingType = TracingType.volume

  val tracingStore: FossilDBClient = tracingDataStore.volumes

  protected val volumeSegmentIndexClient: FossilDBClient = tracingDataStore.volumeSegmentIndex

  /* We want to reuse the bucket loading methods from binaryDataService for the volume tracings, however, it does not
     actually load anything from disk, unlike its “normal” instance in the datastore (only from the volume tracing store) */
  private val binaryDataService =
    new BinaryDataService(None, None, None, datasetErrorLoggingService, bucketProviderCacheTimeToLive = 2 minutes)

  adHocMeshServiceHolder.tracingStoreAdHocMeshConfig = (binaryDataService, 30 seconds, 1)
  val adHocMeshService: AdHocMeshService = adHocMeshServiceHolder.tracingStoreAdHocMeshService

  // The cached bucket providers hold the tracing state (e.g. the mapping name that is applied to fallback data) of the
  // request that created them. Call this when such state changed. Note that this only affects this tracingstore
  // instance, other instances keep their providers until they expire (see bucketProviderCacheTimeToLive).
  // The dummy data source id matches DataServiceRequest.dataSourceIdOrVolumeDummy.
  def clearBucketProviderCache(tracingId: String): Unit =
    binaryDataService.clearBucketProviders(DataSourceId("VolumeTracing", tracingId))

  // (annotationId, fallbackLayerNameOpt, userTokenOpt) → remoteFallbackLayerOpt
  private val fallbackLayerCache: AlfuCache[(ObjectId, Option[String], Option[String]), Option[RemoteFallbackLayer]] =
    AlfuCache(maxCapacity = 100)

  def saveVolume(
      tracingId: String,
      version: Long,
      tracing: VolumeTracing,
      toTemporaryStore: Boolean = false
  ): Fox[Unit] =
    if (toTemporaryStore)
      temporaryTracingService.saveVolume(tracingId, tracing)
    else
      tracingDataStore.volumes.put(tracingId, version, tracing.toByteArray)

  private def updateSegmentIndex(
      volumeLayer: VolumeTracingLayer,
      segmentIndexBuffer: VolumeSegmentIndexBuffer,
      bucketPosition: BucketPosition,
      bucketBytes: Array[Byte],
      previousBucketBytesBox: Box[Array[Byte]],
      editableMappingTracingId: Option[String]
  )(using stats: UpdateTimingStats = new UpdateTimingStats): Fox[Unit] =
    volumeSegmentIndexService.updateFromBucket(
      volumeLayer: VolumeTracingLayer,
      segmentIndexBuffer,
      bucketPosition,
      bucketBytes,
      previousBucketBytesBox,
      editableMappingTracingId
    ) ?~> Msg.Annotation.Volume.SegmentIndex.updateFailed

  def createVolumeBucketBuffer(annotationId: ObjectId, tracingId: String, tracing: VolumeTracing, version: Long)(using
      tc: TokenContext,
      ec: ExecutionContext
  ): VolumeBucketBuffer = {
    val volumeLayer = volumeTracingLayer(annotationId, tracingId, tracing, includeFallbackDataIfAvailable = true)
    new VolumeBucketBuffer(version, volumeLayer, volumeDataStore, temporaryTracingService, toTemporaryStore = false)
  }

  def applyEagerUpdateBucketActions(
      tracingId: String,
      annotationId: ObjectId,
      tracing: VolumeTracing,
      updateActions: Seq[EagerUpdateBucketVolumeAction],
      newVersion: Long
  )(using tc: TokenContext, stats: UpdateTimingStats): Fox[Unit] =
    for {
      // warning, may be called multiple times with the same version number (due to transaction management).
      // frontend ensures that each bucket is only updated once per transaction
      _ <- Fox.successful(())
      volumeLayer = volumeTracingLayer(annotationId, tracingId, tracing, includeFallbackDataIfAvailable = true)
      fallbackLayerOpt <- getFallbackLayer(annotationId, tracing)
      mappingName <- getMappingNameUnlessEditable(volumeLayer.tracing)
      _ = stats.count("volume.bucketMutatingActions", updateActions.length)
      segmentIndexBuffer = new VolumeSegmentIndexBuffer(
        tracingId,
        elementClassFromProto(tracing.elementClass),
        mappingName,
        volumeSegmentIndexClient,
        newVersion,
        remoteDatastoreClient,
        fallbackLayerOpt,
        AdditionalAxis.fromProtosAsOpt(tracing.additionalAxes),
        temporaryTracingService,
        tc,
        stats = stats
      )
      volumeBucketBuffer = new VolumeBucketBuffer(
        newVersion,
        volumeLayer,
        volumeDataStore,
        temporaryTracingService,
        false
      )(using ec)
      _ <- stats.time("volume.prefillBucketBuffer")(
        Fox.runIf(volumeLayer.tracing.getHasSegmentIndex)(
          volumeBucketBuffer.prefill(
            updateActions.map(_.bucketPosition)
          ) ?~> Msg.Annotation.ApplyUpdate.prefillBucketBufferFailed
        )
      )
      _ <- stats.time("volume.bucketLoop")(Fox.serialCombined(updateActions) { action =>
        if (tracing.getHasEditableMapping) {
          Fox.failure("Cannot mutate volume data in annotation with editable mapping.")
        } else
          stats.time("volume.updateBucket")(
            updateBucket(
              tracingId,
              volumeLayer,
              action,
              segmentIndexBuffer,
              volumeBucketBuffer
            )
          ) ?~> "Failed to save volume data."
      })
      _ <- stats.time("volume.bucketBufferFlush")(volumeBucketBuffer.flush())
      _ <- stats.time("volume.segmentIndexBufferFlush")(segmentIndexBuffer.flush())
    } yield ()

  private def updateBucket(
      tracingId: String,
      volumeLayer: VolumeTracingLayer,
      action: EagerUpdateBucketVolumeAction,
      segmentIndexBuffer: VolumeSegmentIndexBuffer,
      volumeBucketBuffer: VolumeBucketBuffer
  )(using stats: UpdateTimingStats): Fox[Unit] =
    for {
      _ <- Fox.fromBool(
        !action.bucketPosition.hasNegativeComponent
      ) ?~> s"Received a bucket at negative position (${action.bucketPosition}), must be positive"
      _ <- assertMagIsValid(
        volumeLayer.tracing,
        action.mag
      ) ?~> s"Received a mag-${action.mag.toMagLiteral(allowScalar = true)} bucket, which is invalid for this annotation."

      actionBucketData <- stats.time("volume.decode")(action.base64Data.map(Base64.getDecoder.decode).toFox)
      _ <- Fox.runIf(volumeLayer.tracing.getHasSegmentIndex) {
        for {
          previousBucketBytes <- stats.time("volume.bufferGetWithFallback")(
            volumeBucketBuffer.getWithFallback(action.bucketPosition).shiftBox
          )
          _ <- stats.time("volume.updateSegmentIndex")(
            updateSegmentIndex(
              volumeLayer,
              segmentIndexBuffer,
              action.bucketPosition,
              actionBucketData,
              previousBucketBytes,
              editableMappingTracingId(volumeLayer.tracing, tracingId)
            )
          ) ?~> "failed to update segment index"
        } yield ()
      }
      _ = volumeBucketBuffer.put(action.bucketPosition, actionBucketData)
    } yield ()

  def editableMappingTracingId(tracing: VolumeTracing, tracingId: String): Option[String] =
    if (tracing.getHasEditableMapping) Some(tracingId) else None

  private def getMappingNameUnlessEditable(tracing: VolumeTracing): Fox[Option[String]] =
    if (tracing.getHasEditableMapping)
      Fox.failure("getMappingNameUnlessEditable called on volumeTracing with editableMapping!")
    else Fox.successful(tracing.mappingName)

  private def assertMagIsValid(tracing: VolumeTracing, mag: Vec3Int): Fox[Unit] =
    if (tracing.mags.nonEmpty) {
      Fox.fromBool(tracing.mags.exists(r => vec3IntFromProto(r) == mag))
    } else { // old volume tracings do not have a mag list, no assert possible. Check compatibility by asserting isotropic mag
      Fox.fromBool(mag.isIsotropic)
    }

  def revertVolumeData(
      tracingId: String,
      annotationId: ObjectId,
      sourceVersion: Long,
      sourceTracing: VolumeTracing,
      newVersion: Long,
      tracingBeforeRevert: VolumeTracing
  )(using tc: TokenContext): Fox[Unit] = {
    val before = Instant.now

    val volumeLayer = volumeTracingLayer(annotationId, tracingId, tracingBeforeRevert)
    val bucketStreamBeforeRevert =
      decompressedBucketStreamWithVersionIncludingReverted(volumeLayer, version = Some(tracingBeforeRevert.version))

    for {
      fallbackLayer <- getFallbackLayer(annotationId, tracingBeforeRevert)
      mappingName <- getMappingNameUnlessEditable(sourceTracing)
      segmentIndexBuffer = new VolumeSegmentIndexBuffer(
        tracingId,
        volumeLayer.elementClass,
        mappingName,
        volumeSegmentIndexClient,
        newVersion,
        remoteDatastoreClient,
        fallbackLayer,
        volumeLayer.additionalAxes,
        temporaryTracingService,
        tc
      )
      _ <- Fox.serialCombined(bucketStreamBeforeRevert) { case (bucketPosition, dataBeforeRevertOpt, version) =>
        if (version > sourceVersion) {
          loadBucket(volumeLayer, bucketPosition, Some(sourceVersion)).shiftBox.flatMap {
            case Empty if dataBeforeRevertOpt.isEmpty =>
              Fox.successful(()) // Already reverted, leave it alone
            case Failure(msg, _, chain) => Fox.failure(msg, Empty, chain)
            case dataAfterRevertBox     =>
              for {
                _ <- saveBucket(volumeLayer, bucketPosition, dataAfterRevertBox.getOrElse(revertedValue), newVersion)
                _ <- Fox.runIfOptionTrue(tracingBeforeRevert.hasSegmentIndex)(
                  for {
                    dataBeforeRevertBox <- withFallbackIfReverted(
                      volumeLayer,
                      bucketPosition,
                      dataBeforeRevertOpt
                    ).shiftBox
                    dataAfterRevert <- withFallbackIfReverted(volumeLayer, bucketPosition, dataAfterRevertBox.toOption)
                      .fillEmpty(revertedValue)
                    _ <- updateSegmentIndex(
                      volumeLayer,
                      segmentIndexBuffer,
                      bucketPosition,
                      dataAfterRevert,
                      dataBeforeRevertBox,
                      editableMappingTracingId(sourceTracing, tracingId)
                    )
                  } yield ()
                )
              } yield ()
          }
        } else Fox.successful(())
      }
      _ <- segmentIndexBuffer.flush()
      _ = Instant.logSince(
        before,
        s"Reverting volume data of $tracingId from v${tracingBeforeRevert.version} to v$sourceVersion, creating v$newVersion"
      )
    } yield ()
  }

  // Reverted buckets show fallback data (if it exists); the segment index differ needs it.
  private def withFallbackIfReverted(
      volumeLayer: VolumeTracingLayer,
      bucketPosition: BucketPosition,
      dataOpt: Option[Array[Byte]]
  )(using tc: TokenContext): Fox[Array[Byte]] =
    Fox.fillOption(dataOpt)(
      if (volumeLayer.tracing.fallbackLayer.nonEmpty) loadFallbackBucket(volumeLayer, bucketPosition) else Fox.empty
    )

  def initializeWithDataMultiple(annotationId: ObjectId, tracingId: String, tracing: VolumeTracing, initialData: File)(
      using tc: TokenContext
  ): Fox[MergedVolumeStats] =
    if (tracing.version != 0L)
      Fox.failure("Tracing has already been edited.")
    else {
      val magSets = new mutable.HashSet[Set[Vec3Int]]()
      val unzippedDir = tempFileService.createDirectory(s"${tracingId}_initialDataMultiple")
      Fox.withCleanup(for {
        dataZips <- unzipMultiZip(initialData, unzippedDir).toFox
        _ = dataZips.foreach { dataZip =>
          val magSet = magSetFromZipfile(dataZip)
          if (magSet.nonEmpty) magSets.add(magSet)
        }
        mappingName <- getMappingNameUnlessEditable(tracing)
        mags <-
          // if none of the tracings contained any volume data do not save buckets, use full mag list, as already initialized on wk-side
          if (magSets.isEmpty)
            Fox.successful(
              MergedVolumeStats(
                tracing.largestSegmentId,
                Set.empty,
                Seq.empty,
                tracing.getHasSegmentIndex
              )
            )
          else {
            val magsDoMatch = magSets.headOption.forall { head =>
              magSets.forall(_ == head)
            }
            if (!magsDoMatch)
              Fox.failure(Msg.Annotation.Volume.magsDoNotMatch)
            else {
              val mergedVolume = new MergedVolume(tracing.elementClass, remapSegmentIds = true)
              for {
                _ <- Fox.serialCombined(dataZips)(mergedVolume.addIdSetFromDataZip)
                _ <- Fox.serialCombined(dataZips.zipWithIndex) { case (dataZip, index) =>
                  mergedVolume.addFromDataZip(index, dataZip)
                }
                _ <- ElementClass.assertLargestSegmentIdIsInRange(
                  mergedVolume.largestSegmentId,
                  elementClassFromProto(tracing.elementClass)
                )
                destinationVolumeLayer = volumeTracingLayer(annotationId, tracingId, tracing)
                fallbackLayer <- getFallbackLayer(annotationId, tracing)
                segmentIndexBuffer = new VolumeSegmentIndexBuffer(
                  tracingId,
                  elementClassFromProto(tracing.elementClass),
                  mappingName,
                  volumeSegmentIndexClient,
                  tracing.version,
                  remoteDatastoreClient,
                  fallbackLayer,
                  AdditionalAxis.fromProtosAsOpt(tracing.additionalAxes),
                  temporaryTracingService,
                  tc
                )
                _ <- mergedVolume.withMergedBuckets { (bucketPosition, bytes) =>
                  for {
                    _ <- saveBucket(destinationVolumeLayer, bucketPosition, bytes, tracing.version)
                    _ <- Fox.runIfOptionTrue(tracing.hasSegmentIndex)(
                      updateSegmentIndex(
                        destinationVolumeLayer,
                        segmentIndexBuffer,
                        bucketPosition,
                        bytes,
                        Empty,
                        editableMappingTracingId(tracing, tracingId)
                      )
                    )
                  } yield ()
                }
                _ <- segmentIndexBuffer.flush()
              } yield mergedVolume.stats(tracing.getHasSegmentIndex)
            }
          }
      } yield mags)(tryo(FileUtils.deleteDirectory(unzippedDir.toFile)))
    }

  def initializeWithData(
      annotationId: ObjectId,
      tracingId: String,
      tracing: VolumeTracing,
      initialData: File,
      magRestrictions: MagRestrictions
  )(using tc: TokenContext): Fox[Set[Vec3Int]] =
    if (tracing.version != 0L) {
      Fox.failure("Tracing has already been edited.")
    } else {
      val volumeLayer = volumeTracingLayer(annotationId, tracingId, tracing)
      val savedMags = new mutable.HashSet[Vec3Int]()
      for {
        fallbackLayer <- getFallbackLayer(annotationId, tracing)
        mappingName <- getMappingNameUnlessEditable(tracing)
        segmentIndexBuffer = new VolumeSegmentIndexBuffer(
          tracingId,
          elementClassFromProto(tracing.elementClass),
          mappingName,
          volumeSegmentIndexClient,
          tracing.version,
          remoteDatastoreClient,
          fallbackLayer,
          AdditionalAxis.fromProtosAsOpt(tracing.additionalAxes),
          temporaryTracingService,
          tc
        )
        _ <- withBucketsFromZip(initialData) { (bucketPosition, bytes) =>
          if (magRestrictions.isForbidden(bucketPosition.mag)) {
            Fox.successful(())
          } else {
            savedMags.add(bucketPosition.mag)
            for {
              _ <- saveBucket(volumeLayer, bucketPosition, bytes, tracing.version)
              _ <- Fox.runIfOptionTrue(tracing.hasSegmentIndex)(
                updateSegmentIndex(
                  volumeLayer,
                  segmentIndexBuffer,
                  bucketPosition,
                  bytes,
                  Empty,
                  editableMappingTracingId(tracing, tracingId)
                )
              )
            } yield ()
          }
        } ?~> "failed to import volume data from zipfile"
        _ <- segmentIndexBuffer.flush()
      } yield
        if (savedMags.isEmpty) {
          magSetFromZipfile(initialData)
        } else {
          savedMags.toSet
        }
    }

  def allDataZip(
      annotationId: ObjectId,
      tracingId: String,
      tracing: VolumeTracing,
      volumeDataZipFormat: VolumeDataZipFormat,
      voxelSize: Option[VoxelSize]
  )(using ec: ExecutionContext): Fox[Path] = {
    val zipped = tempFileService.create(tracingId)
    val os = new BufferedOutputStream(new FileOutputStream(new File(zipped.toString)))
    allDataToOutputStream(annotationId, tracingId, tracing, volumeDataZipFormat, voxelSize, os).map(_ => zipped)
  }

  private def allDataToOutputStream(
      annotationId: ObjectId,
      tracingId: String,
      tracing: VolumeTracing,
      volumeDataZipFormat: VolumeDataZipFormat,
      voxelSize: Option[VoxelSize],
      os: OutputStream
  )(using ec: ExecutionContext): Fox[Unit] = {
    val volumeLayer = volumeTracingLayer(annotationId, tracingId, tracing)
    val buckets: FoxIterator[NamedStream] = volumeDataZipFormat match {
      case VolumeDataZipFormat.wkw =>
        new WKWBucketStreamSink(volumeLayer, tracing.fallbackLayer.nonEmpty)(
          volumeLayer.bucketProvider.bucketStream(Some(tracing.version)),
          tracing.mags.map(mag => vec3IntFromProto(mag))
        )
      case VolumeDataZipFormat.zarr3 =>
        new Zarr3BucketStreamSink(volumeLayer, tracing.fallbackLayer.nonEmpty)(
          volumeLayer.bucketProvider.bucketStream(Some(tracing.version)),
          tracing.mags.map(mag => vec3IntFromProto(mag)),
          voxelSize
        )
    }

    val before = Instant.now
    val zipResult = ZipIO.zip(buckets, os, level = Deflater.BEST_SPEED)

    zipResult.onComplete { resultBox =>
      logger.info(
        s"Zipping volume data for $tracingId took ${formatDuration(Instant.since(before))}. Result: $resultBox"
      )
    }

    zipResult
  }

  def data(
      annotationId: ObjectId,
      tracingId: String,
      tracing: VolumeTracing,
      dataRequests: List[AbstractDataRequest],
      includeFallbackDataIfAvailable: Boolean = false
  )(using tc: TokenContext): Fox[(Array[Byte], Seq[Int], Seq[Int])] =
    for {
      isTemporaryTracing <- temporaryTracingService.isTemporaryTracing(tracingId)
      volumeLayer = volumeTracingLayer(
        annotationId,
        tracingId,
        tracing,
        isTemporaryTracing,
        includeFallbackDataIfAvailable
      )
      requests = dataRequests.map(r =>
        DataServiceDataRequest(
          None,
          None,
          volumeLayer,
          r.cuboid(volumeLayer),
          r.settings.copy(appliedAgglomerate = None)
        )
      )
      data <- binaryDataService.handleDataRequests(requests)
    } yield data

  def dataBucketBoxes(
      annotationId: ObjectId,
      tracingId: String,
      tracing: VolumeTracing,
      dataRequests: List[AbstractDataRequest],
      includeFallbackDataIfAvailable: Boolean = false
  )(using tc: TokenContext): Fox[Seq[Box[Array[Byte]]]] =
    for {
      isTemporaryTracing <- temporaryTracingService.isTemporaryTracing(tracingId)
      volumeLayer = volumeTracingLayer(
        annotationId,
        tracingId,
        tracing,
        isTemporaryTracing,
        includeFallbackDataIfAvailable
      )
      requests = dataRequests.map(r =>
        DataServiceDataRequest(
          None,
          None,
          volumeLayer,
          r.cuboid(volumeLayer),
          r.settings.copy(appliedAgglomerate = None)
        )
      )
      data <- binaryDataService.handleMultipleBucketRequests(requests)
    } yield data

  def adaptVolumeForDuplicate(
      sourceAnnotationId: ObjectId,
      newTracingId: String,
      sourceTracing: VolumeTracing,
      isFromTask: Boolean,
      boundingBox: Option[BoundingBox],
      datasetBoundingBox: Option[BoundingBox],
      magRestrictions: MagRestrictions,
      editPosition: Option[Vec3Int],
      editRotation: Option[Vec3Double],
      newVersion: Long,
      ownerId: ObjectId,
      requestingUserId: ObjectId
  )(using ec: ExecutionContext, tc: TokenContext): Fox[VolumeTracing] = {
    val tracingWithBB = addBoundingBoxFromTaskIfRequired(sourceTracing, isFromTask, datasetBoundingBox)
    val tracingWithMagRestrictions = VolumeTracingMags.restrictMagList(tracingWithBB, magRestrictions)
    for {
      fallbackLayer <- getFallbackLayer(sourceAnnotationId, tracingWithMagRestrictions)
      hasSegmentIndex <- VolumeSegmentIndexService.canHaveSegmentIndex(remoteDatastoreClient, fallbackLayer)
      userStates = Seq(renderVolumeUserStateIntoUserState(tracingWithMagRestrictions, ownerId, requestingUserId))
      newTracing = tracingWithMagRestrictions.copy(
        createdTimestamp = System.currentTimeMillis(),
        editPosition = editPosition.map(vec3IntToProto).getOrElse(tracingWithMagRestrictions.editPosition),
        editRotation = editRotation.map(vec3DoubleToProto).getOrElse(tracingWithMagRestrictions.editRotation),
        boundingBox = boundingBoxOptToProto(boundingBox).getOrElse(tracingWithMagRestrictions.boundingBox),
        mappingName =
          if (tracingWithMagRestrictions.getHasEditableMapping) Some(newTracingId)
          else tracingWithMagRestrictions.mappingName,
        version = newVersion,
        // Adding segment index on duplication if the volume tracing allows it. This will be used in duplicateData
        hasSegmentIndex = Some(hasSegmentIndex),
        userStates = userStates
      )
      _ <- Fox.fromBool(newTracing.mags.nonEmpty) ?~> Msg.Annotation.Volume.magRestrictionsTooTight
    } yield newTracing
  }

  private def addBoundingBoxFromTaskIfRequired(
      tracing: VolumeTracing,
      isFromTask: Boolean,
      datasetBoundingBoxOpt: Option[BoundingBox]
  ): VolumeTracing =
    datasetBoundingBoxOpt match {
      case Some(datasetBoundingBox) if isFromTask =>
        val newId = if (tracing.userBoundingBoxes.isEmpty) 1 else tracing.userBoundingBoxes.map(_.id).max + 1
        tracing
          .addUserBoundingBoxes(
            NamedBoundingBoxProto(
              newId,
              Some("task bounding box"),
              Some(true),
              Some(getRandomColor),
              tracing.boundingBox
            )
          )
          .withBoundingBox(boundingBoxToProto(datasetBoundingBox))
      case _ => tracing
    }

  def duplicateVolumeData(
      sourceAnnotationId: ObjectId,
      sourceTracingId: String,
      sourceTracing: VolumeTracing,
      newAnnotationId: ObjectId,
      newTracingId: String,
      newTracing: VolumeTracing
  )(using tc: TokenContext): Fox[Unit] = {
    var bucketCount = 0
    val before = Instant.now
    for {
      isTemporaryTracing <- temporaryTracingService.isTemporaryTracing(sourceTracingId)
      sourceVolumeLayer = volumeTracingLayer(sourceAnnotationId, sourceTracingId, sourceTracing, isTemporaryTracing)
      destinationVolumeLayer = volumeTracingLayer(newAnnotationId, newTracingId, newTracing)
      // The new tracing gets a segment index whenever possible (see adaptVolumeForDuplicate). If the source is persisted
      // in FossilDB and already has one, it is copied by key prefix. Otherwise (legacy source without segment index,
      // or temporary source tracing), it is computed from the buckets while copying them.
      copySegmentIndexByKey = newTracing.getHasSegmentIndex && sourceTracing.getHasSegmentIndex && !isTemporaryTracing
      computeSegmentIndexFromBuckets = newTracing.getHasSegmentIndex && !copySegmentIndexByKey
      // If the bucket data does not need to be inspected (for the segment index), pass the stored (compressed) bytes through as-is.
      // saveBucket only compresses data that has the uncompressed bucket size, so compressed bytes are stored unchanged.
      copyCompressedBuckets = !isTemporaryTracing && !computeSegmentIndexFromBuckets
      buckets: FoxIterator[(BucketPosition, Array[Byte])] =
        if (copyCompressedBuckets) compressedBucketStream(sourceVolumeLayer, Some(sourceTracing.version))
        else sourceVolumeLayer.bucketProvider.bucketStream(Some(sourceTracing.version))
      fallbackLayer <- getFallbackLayer(sourceAnnotationId, sourceTracing)
      mappingName <- getMappingNameUnlessEditable(sourceTracing)
      segmentIndexBuffer = new VolumeSegmentIndexBuffer(
        newTracingId,
        elementClassFromProto(sourceTracing.elementClass),
        mappingName,
        volumeSegmentIndexClient,
        newTracing.version,
        remoteDatastoreClient,
        fallbackLayer,
        AdditionalAxis.fromProtosAsOpt(sourceTracing.additionalAxes),
        temporaryTracingService,
        tc
      )
      bucketPutBuffer = new FossilDBPutBuffer(volumeDataStore)
      _ <- Fox.serialCombined(buckets) { case (bucketPosition, bucketData) =>
        if (newTracing.mags.contains(vec3IntToProto(bucketPosition.mag))) {
          for {
            _ <- saveBucket(
              destinationVolumeLayer,
              bucketPosition,
              bucketData,
              newTracing.version,
              toTemporaryStore = false,
              Some(bucketPutBuffer)
            )
            _ = bucketCount += 1
            _ <- Fox.runIf(computeSegmentIndexFromBuckets)(
              updateSegmentIndex(
                sourceVolumeLayer,
                segmentIndexBuffer,
                bucketPosition,
                bucketData,
                Empty,
                editableMappingTracingId(sourceTracing, sourceTracingId)
              )
            )
          } yield ()
        } else Fox.successful(())
      }
      _ <- bucketPutBuffer.flush()
      _ <- Fox.runIf(copySegmentIndexByKey)(
        volumeSegmentIndexService.duplicateSegmentIndex(
          sourceTracingId,
          newTracingId,
          sourceTracing.version,
          newTracing.version,
          newTracing.mags.map(vec3IntFromProto).toSet
        )
      )
      _ = Instant.logSince(
        before,
        s"Duplicating $bucketCount volume buckets from $sourceTracingId v${sourceTracing.version} to $newTracingId v${newTracing.version}."
      )
      _ <- segmentIndexBuffer.flush()
    } yield ()
  }

  private def volumeTracingLayer(
      annotationId: ObjectId,
      tracingId: String,
      tracing: VolumeTracing,
      isTemporaryTracing: Boolean = false,
      includeFallbackDataIfAvailable: Boolean = false
  ): VolumeTracingLayer =
    VolumeTracingLayer(
      name = tracingId,
      annotationId = annotationId,
      isTemporaryTracing = isTemporaryTracing,
      volumeTracingService = this,
      temporaryTracingService = this.temporaryTracingService,
      volumeDataStore = volumeDataStore,
      includeFallbackDataIfAvailable = includeFallbackDataIfAvailable,
      tracing = tracing,
      additionalAxes = AdditionalAxis.fromProtosAsOpt(tracing.additionalAxes)
    )

  def updateMagList(tracingId: String, tracing: VolumeTracing, mags: Set[Vec3Int]): Fox[Unit] =
    for {
      _ <- Fox.fromBool(tracing.version == 0L) ?~> "Tracing has already been edited."
      _ <- Fox.fromBool(mags.nonEmpty) ?~> "Initializing without any mags. No data or mag restrictions too tight?"
      _ <- saveVolume(tracingId, tracing.version, tracing.copy(mags = mags.toList.sortBy(_.maxDim).map(vec3IntToProto)))
    } yield ()

  def createAdHocMesh(
      annotationId: ObjectId,
      tracingId: String,
      tracing: VolumeTracing,
      request: WebknossosAdHocMeshRequest
  )(using tc: TokenContext): Fox[AdHocMesh] =
    for {
      adHocMeshRequest <- adHocMeshRequestFor(annotationId, tracingId, tracing, request)
      result <- adHocMeshService.requestAdHocMeshViaActor(adHocMeshRequest)
    } yield result

  // Measures the surface of a segment in the interior of the request's cuboid, see NativeSegmentSurface.
  def measureAdHocSurface(
      annotationId: ObjectId,
      tracingId: String,
      tracing: VolumeTracing,
      request: WebknossosAdHocMeshRequest,
      interiorStart: Vec3Int,
      interiorEnd: Vec3Int
  )(using tc: TokenContext): Fox[SegmentSurfaceWithVolume] =
    for {
      adHocMeshRequest <- adHocMeshRequestFor(annotationId, tracingId, tracing, request)
      surface <- adHocMeshService.requestSurfaceViaActor(
        SegmentSurfaceRequest(adHocMeshRequest, interiorStart, interiorEnd)
      )
    } yield surface

  private def adHocMeshRequestFor(
      annotationId: ObjectId,
      tracingId: String,
      tracing: VolumeTracing,
      request: WebknossosAdHocMeshRequest
  )(using tc: TokenContext): Fox[AdHocMeshRequest] =
    for {
      isTemporaryTracing <- temporaryTracingService.isTemporaryTracing(tracingId)
      volumeLayer = volumeTracingLayer(
        annotationId,
        tracingId,
        tracing,
        includeFallbackDataIfAvailable = true,
        isTemporaryTracing = isTemporaryTracing
      )
    } yield AdHocMeshRequest(
      None,
      None,
      volumeLayer,
      request.cuboid,
      request.segmentId.toLong,
      request.voxelSizeFactorInUnit,
      tc,
      None,
      None,
      request.additionalCoordinates,
      request.annotationVersion,
      request.findNeighbors
    )

  def findData(annotationId: ObjectId, tracingId: String, tracing: VolumeTracing): Fox[Option[Vec3Int]] =
    for {
      isTemporaryTracing <- temporaryTracingService.isTemporaryTracing(tracingId)
      volumeLayer = volumeTracingLayer(annotationId, tracingId, tracing, isTemporaryTracing = isTemporaryTracing)
      firstBucketBox <- volumeLayer.bucketStream.next().shiftBox
      bucketPosOpt <- firstBucketBox match {
        case Full((bucketPos, data)) =>
          Fox.successful(
            getPositionOfNonZeroData(
              data,
              Vec3Int(bucketPos.voxelMag1X, bucketPos.voxelMag1Y, bucketPos.voxelMag1Z),
              volumeLayer.bytesPerElement
            )
          )
        case Empty            => Fox.successful(None)
        case failure: Failure => failure.toFox
      }
    } yield bucketPosOpt

  def merge(
      tracings: Seq[VolumeTracing],
      mergedVolumeStats: MergedVolumeStats,
      newEditableMappingIdOpt: Option[String],
      newVersion: Long,
      additionalBoundingBoxes: Seq[NamedBoundingBox]
  ): Box[VolumeTracing] = {
    def mergeTwoWithStats(
        tracingAWithIndex: Box[(VolumeTracing, Int)],
        tracingBWithIndex: Box[(VolumeTracing, Int)]
    ): Box[(VolumeTracing, Int)] =
      for {
        tracingAWithIndex <- tracingAWithIndex
        tracingBWithIndex <- tracingBWithIndex
        merged <- mergeTwo(tracingAWithIndex._1, tracingBWithIndex._1, tracingBWithIndex._2, mergedVolumeStats)
      } yield (merged, tracingAWithIndex._2)

    // mergeTwo keeps tracing A's segment ids, so the first tracing's id map is applied here, exactly once
    val tracingsWithFirstRemapped = tracings match {
      case first +: rest => remapSegmentIds(first, mergedVolumeStats.idMaps.headOption.getOrElse(Map.empty)) +: rest
      case _             => tracings
    }

    for {
      tracingsWithIndex <- Full(tracingsWithFirstRemapped.zipWithIndex.map(Full(_)))
      tracingAndIndex <- tracingsWithIndex.reduceLeft(mergeTwoWithStats)
      tracing = tracingAndIndex._1
    } yield tracing.copy(
      createdTimestamp = System.currentTimeMillis(),
      version = newVersion,
      mappingName = newEditableMappingIdOpt,
      hasSegmentIndex = Some(mergedVolumeStats.createdSegmentIndex),
      userBoundingBoxes = addAdditionalBoundingBoxes(tracing.userBoundingBoxes, additionalBoundingBoxes),
      mags = mergedVolumeStats.magsMergedWith(tracing.mags),
      largestSegmentId =
        combineLargestSegmentIdsByMaxDefined(mergedVolumeStats.largestSegmentId, tracing.largestSegmentId)
    )
  }

  private def remapSegmentIds(tracing: VolumeTracing, segmentIdMap: Map[Long, Long]): VolumeTracing =
    if (segmentIdMap.isEmpty) tracing
    else
      tracing.copy(
        segments = tracing.segments
          .map(segment => segment.copy(segmentId = segmentIdMap.getOrElse(segment.segmentId, segment.segmentId))),
        activeSegmentId = tracing.activeSegmentId.map(id => segmentIdMap.getOrElse(id, id)),
        userStates = remapSegmentIdsInVolumeUserStates(tracing.userStates, segmentIdMap)
      )

  private def mergeTwo(
      tracingA: VolumeTracing,
      tracingB: VolumeTracing,
      indexB: Int, // Index of tracingB in the labelMaps of the mergedVolumeStats.
      mergedVolumeStats: MergedVolumeStats
  ): Box[VolumeTracing] = {
    val largestSegmentId =
      combineLargestSegmentIdsByMaxDefined(tracingA.largestSegmentId, tracingB.largestSegmentId)
    val groupMappingB = GroupUtils.calculateSegmentGroupMapping(tracingA.segmentGroups, tracingB.segmentGroups)
    val mergedGroups = GroupUtils.mergeSegmentGroups(tracingA.segmentGroups, tracingB.segmentGroups, groupMappingB)
    val mergedBoundingBox = combineBoundingBoxes(Some(tracingA.boundingBox), Some(tracingB.boundingBox))
    // Tracing A's segment ids are not remapped here: A is either the first tracing, whose id map was
    // already applied in merge, or the result of a previous mergeTwo. Tracing B's are (see MergedVolume),
    // matching the A-fixed/B-remapped convention also used for segment groups and tree/node ids. Bounding
    // boxes are the exception (see BoundingBoxMerger): both sides may be remapped there.
    val segmentIdMapB =
      if (indexB >= mergedVolumeStats.idMaps.length) Map.empty[Long, Long] else mergedVolumeStats.idMaps(indexB)
    val (mergedUserBoundingBoxes, bboxIdMapA, bboxIdMapB) = combineUserBoundingBoxes(
      tracingA.userBoundingBox,
      tracingB.userBoundingBox,
      tracingA.userBoundingBoxes,
      tracingB.userBoundingBoxes
    )
    val userStates =
      mergeVolumeUserStates(
        tracingA.userStates,
        tracingB.userStates,
        groupMappingB,
        segmentIdMapB,
        bboxIdMapA,
        bboxIdMapB
      )
    for {
      mergedAdditionalAxes <- AdditionalAxis.mergeAndAssertSameAdditionalAxes(
        Seq(tracingA, tracingB).map(t => AdditionalAxis.fromProtosAsOpt(t.additionalAxes))
      )
      tracingBSegments =
        if (segmentIdMapB.isEmpty) tracingB.segments
        else {
          tracingB.segments.map { segment =>
            segment.copy(
              segmentId = segmentIdMapB.getOrElse(segment.segmentId, segment.segmentId)
            )
          }
        }
      tracingBSegmentsMapped = tracingBSegments.map(s =>
        s.groupId.map(groupId => s.copy(groupId = Some(groupMappingB(groupId)))).getOrElse(s)
      )
    } yield tracingA.copy(
      largestSegmentId = largestSegmentId,
      boundingBox = mergedBoundingBox.getOrElse(
        com.scalableminds.webknossos.datastore.geometry
          .BoundingBoxProto(com.scalableminds.webknossos.datastore.geometry.Vec3IntProto(0, 0, 0), 0, 0, 0)
      ), // should never be empty for volumes
      userBoundingBoxes = mergedUserBoundingBoxes,
      segments = SegmentListMerger.mergeSegmentLists(tracingA.segments, tracingBSegmentsMapped),
      segmentGroups = mergedGroups,
      additionalAxes = AdditionalAxis.toProto(mergedAdditionalAxes),
      userStates = userStates
    )
  }

  private def combineLargestSegmentIdsByMaxDefined(aOpt: Option[Long], bOpt: Option[Long]): Option[Long] =
    (aOpt, bOpt) match {
      case (Some(a), Some(b)) => Some(MathUtils.maxUnsigned(a, b))
      case (Some(a), None)    => Some(a)
      case (None, Some(b))    => Some(b)
      case (None, None)       => None
    }

  def mergeVolumeData(
      firstVolumeAnnotationIdOpt: Option[ObjectId],
      volumeTracingIds: Seq[String],
      volumeTracings: Seq[VolumeTracing],
      newVolumeTracingId: String,
      newVersion: Long,
      toTemporaryStore: Boolean,
      remapSegmentIds: Boolean
  )(using tc: TokenContext): Fox[MergedVolumeStats] =
    for {
      before = Instant.now
      volumeLayers = volumeTracingIds.zip(volumeTracings).map { case (tracingId, tracing) =>
        volumeTracingLayer(ObjectId("annotationIdUnusedInThisContext"), tracingId, tracing)
      }
      shouldCreateSegmentIndex = volumeSegmentIndexService.shouldCreateSegmentIndexForMerged(
        volumeLayers.map(_.tracing)
      )
      magSets <- determineMagSetsForLayersSkipEmpty(volumeLayers)
      result <-
        if (magSets.isEmpty)
          // If none of the tracings contained any volume data. Do not save buckets, do not touch mag list
          Fox.successful(MergedVolumeStats.empty(shouldCreateSegmentIndex))
        else {
          for {
            magsIntersection: Set[Vec3Int] = intersectMagSets(magSets)
            elementClassProto = volumeLayers.headOption.map(_.tracing.elementClass).getOrElse(ElementClassProto.uint8)
            mergedVolume = new MergedVolume(elementClassProto, remapSegmentIds)
            _ <- Fox.serialCombined(volumeLayers) { volumeLayer =>
              mergedVolume.addIdSetFromBucketStream(volumeLayer.bucketStream, magsIntersection)
            }
            _ <- Fox.serialCombined(volumeLayers.zipWithIndex) { case (volumeLayer, sourceVolumeIndex) =>
              mergedVolume.addFromBucketStream(sourceVolumeIndex, volumeLayer.bucketStream, Some(magsIntersection))
            }
            _ <- ElementClass.assertLargestSegmentIdIsInRange(
              mergedVolume.largestSegmentId,
              elementClassFromProto(elementClassProto)
            )
            mergedAdditionalAxes <- AdditionalAxis
              .mergeAndAssertSameAdditionalAxes(
                volumeLayers.map(l => AdditionalAxis.fromProtosAsOpt(l.tracing.additionalAxes))
              )
              .toFox
            firstVolumeLayer <- volumeLayers.headOption.toFox ?~> Msg.Annotation.Volume.mergeLargestSegmentIdUnset
            firstVolumeAnnotationId <- firstVolumeAnnotationIdOpt.toFox
            fallbackLayer <- getFallbackLayer(firstVolumeAnnotationId, firstVolumeLayer.tracing)
            segmentIndexBuffer = new VolumeSegmentIndexBuffer(
              newVolumeTracingId,
              elementClassFromProto(elementClassProto),
              volumeLayers.headOption.flatMap(_.tracing.mappingName),
              volumeSegmentIndexClient,
              newVersion,
              remoteDatastoreClient,
              fallbackLayer,
              mergedAdditionalAxes,
              temporaryTracingService,
              tc,
              isReadOnly = false,
              toTemporaryStore = toTemporaryStore
            )
            volumeBucketPutBuffer = new FossilDBPutBuffer(volumeDataStore, Some(newVersion))
            _ <- mergedVolume.withMergedBuckets { (bucketPosition, bucketBytes) =>
              for {
                _ <- saveBucket(
                  newVolumeTracingId,
                  firstVolumeLayer.expectedUncompressedBucketSize,
                  bucketPosition,
                  bucketBytes,
                  newVersion,
                  toTemporaryStore,
                  mergedAdditionalAxes,
                  Some(volumeBucketPutBuffer)
                )
                _ <- Fox.runIf(shouldCreateSegmentIndex)(
                  updateSegmentIndex(firstVolumeLayer, segmentIndexBuffer, bucketPosition, bucketBytes, Empty, None)
                )
              } yield ()
            }
            _ <- volumeBucketPutBuffer.flush()
            _ <- segmentIndexBuffer.flush()
            _ = Instant.logSince(
              before,
              s"Merging buckets from ${volumeLayers.length} volume tracings into new $newVolumeTracingId, with createSegmentIndex = $shouldCreateSegmentIndex"
            )
          } yield mergedVolume.stats(shouldCreateSegmentIndex)
        }
    } yield result

  private def intersectMagSets(magSets: Seq[Set[Vec3Int]]): Set[Vec3Int] =
    magSets.headOption.map { head =>
      magSets.foldLeft(head) { (acc, element) =>
        acc.intersect(element)
      }
    }.getOrElse(Set.empty)

  private def determineMagSetsForLayersSkipEmpty(volumeLayers: Seq[VolumeTracingLayer]) =
    for {
      magSetsPerLayer <- Fox.serialCombined(volumeLayers) { volumeLayer =>
        val magSet = new mutable.HashSet[Vec3Int]()
        for {
          _ <- volumeLayer.bucketStream.foreach { case (bucketPosition, _) =>
            magSet.add(bucketPosition.mag)
          }
        } yield magSet.toSet
      }
      withoutEmpty = magSetsPerLayer.filter(_.nonEmpty) // empty tracings should have no impact in the downstream check
    } yield withoutEmpty

  def importVolumeData(
      annotationId: ObjectId,
      tracingId: String,
      tracing: VolumeTracing,
      zipFile: File,
      currentVersion: Int,
      remapSegmentIds: Boolean,
      importedSegmentItems: Option[ImportedSegmentItems]
  )(using tc: TokenContext): Fox[VolumeDataImportResult] =
    if (currentVersion != tracing.version)
      Fox.failure(Msg.Annotation.Volume.importVersionMismatch)
    else {
      val magSet = magSetFromZipfile(zipFile)
      val magsDoMatch =
        magSet.isEmpty || magSet == VolumeTracingMags.resolveLegacyMagList(tracing.mags).map(vec3IntFromProto).toSet

      if (!magsDoMatch)
        Fox.failure(Msg.Annotation.Volume.magsDoNotMatch)
      else {
        val volumeLayer = volumeTracingLayer(annotationId, tracingId, tracing)
        for {
          largestSegmentId <- tracing.largestSegmentId.toFox ?~> Msg.Annotation.Volume.mergeLargestSegmentIdUnset
          mergedVolume = new MergedVolume(tracing.elementClass, remapSegmentIds, largestSegmentId)
          _ <- mergedVolume.addIdSetFromDataZip(zipFile)
          _ <- mergedVolume.addFromBucketStream(sourceVolumeIndex = 0, volumeLayer.bucketProvider.bucketStream())
          _ <- mergedVolume.addFromDataZip(sourceVolumeIndex = 1, zipFile)
          largestSegmentIdOfData = mergedVolume.largestSegmentId.getOrElse(largestSegmentId)
          // The tracing's own segment ids are never remapped here (index 0), only the imported ones (index 1).
          remappedSegmentItems = importedSegmentItems.map(
            _.remapSegmentIds(mergedVolume.idMapOfSource(sourceVolumeIndex = 1), largestSegmentIdOfData)
          )
          // Segment items without voxels in the imported data may have ids that are larger than the ids of the
          // volume data. largestSegmentId must cover them, too, so that new segments don't reuse them.
          newLargestSegmentId = remappedSegmentItems
            .flatMap(_.largestSegmentIdOpt)
            .foldLeft(largestSegmentIdOfData)(MathUtils.maxUnsigned)
          // Checked before any bucket is saved, so that a failing import doesn't leave orphaned buckets behind.
          _ <- ElementClass.assertLargestSegmentIdIsInRange(
            Some(newLargestSegmentId),
            elementClassFromProto(tracing.elementClass)
          )
          fallbackLayer <- getFallbackLayer(annotationId, tracing)
          mappingName <- getMappingNameUnlessEditable(tracing)
          segmentIndexBuffer <- Fox.successful(
            new VolumeSegmentIndexBuffer(
              tracingId,
              elementClassFromProto(tracing.elementClass),
              mappingName,
              volumeSegmentIndexClient,
              tracing.version + 1,
              remoteDatastoreClient,
              fallbackLayer,
              volumeLayer.additionalAxes,
              temporaryTracingService,
              tc
            )
          )
          _ <- mergedVolume.withMergedBuckets { (bucketPosition, bucketBytes) =>
            for {
              _ <- saveBucket(volumeLayer, bucketPosition, bucketBytes, tracing.version + 1)
              _ <- Fox.runIfOptionTrue(tracing.hasSegmentIndex) {
                for {
                  previousBucketBytesBox <- loadBucket(volumeLayer, bucketPosition, Some(tracing.version)).shiftBox
                  _ <- updateSegmentIndex(
                    volumeLayer,
                    segmentIndexBuffer,
                    bucketPosition,
                    bucketBytes,
                    previousBucketBytesBox,
                    editableMappingTracingId(tracing, tracingId)
                  ) ?~> Msg.Annotation.Volume.SegmentIndex.updateFailed
                } yield ()
              }
            } yield ()
          }
          _ <- segmentIndexBuffer.flush()
        } yield VolumeDataImportResult(remappedSegmentItems, newLargestSegmentId)
      }
    }

  def getFallbackLayer(annotationId: ObjectId, tracing: VolumeTracing)(using
      tc: TokenContext
  ): Fox[Option[RemoteFallbackLayer]] =
    fallbackLayerCache.getOrLoad(
      (annotationId, tracing.fallbackLayer, tc.userTokenOpt),
      t => getFallbackLayerFromWebknossos(t._1, t._2)
    )

  private def getFallbackLayerFromWebknossos(annotationId: ObjectId, fallbackLayerName: Option[String])(using
      tc: TokenContext
  ): Fox[Option[RemoteFallbackLayer]] =
    for {
      dataSource <- remoteWebknossosClient.getDataSourceForAnnotation(annotationId)
      layerWithFallbackOpt = dataSource.dataLayers.find(_.name == fallbackLayerName.getOrElse(""))
      datasetId <- remoteWebknossosClient.getDatasetIdForAnnotation(annotationId)
      fallbackLayer <- Fox.runOptional(layerWithFallbackOpt) { layerWithFallback =>
        RemoteFallbackLayer.fromDataLayerAndDatasetId(layerWithFallback, datasetId).toFox
      }
    } yield fallbackLayer

}
