package com.scalableminds.webknossos.tracingstore.controllers

import com.google.inject.Inject
import com.scalableminds.util.Msg
import com.scalableminds.util.accesscontext.TokenContext
import com.scalableminds.util.collections.SequenceUtils
import com.scalableminds.util.geometry.{BoundingBox, Vec3Double, Vec3Int}
import com.scalableminds.util.objectid.ObjectId
import com.scalableminds.util.tools.StringNumberConversions.toIntOpt
import com.scalableminds.util.tools.Fox
import com.scalableminds.util.tools.Fox.toFox
import com.scalableminds.util.tools.JsonHelper
import com.scalableminds.util.tools.JsonHelper.optionFormat
import com.scalableminds.webknossos.datastore.VolumeTracing.{VolumeTracing, VolumeTracingOpt, VolumeTracings}
import com.scalableminds.webknossos.datastore.controllers.Controller
import com.scalableminds.webknossos.datastore.geometry.Vec3IntProto
import com.scalableminds.webknossos.datastore.helpers.{
  GetSegmentIndexParameters,
  MissingBucketHeaders,
  ProtoGeometryConversions,
  SegmentStatisticsParameters,
  SegmentStatisticsParametersMeshBased,
  UnsignedLong
}
import com.scalableminds.webknossos.datastore.models.datasource.DataLayer
import com.scalableminds.webknossos.datastore.models.{
  AdditionalCoordinate,
  LengthUnit,
  VoxelSize,
  WebknossosAdHocMeshRequest,
  WebknossosDataRequest
}
import com.scalableminds.webknossos.datastore.services.UserAccessRequest
import com.scalableminds.webknossos.datastore.services.mesh.{FullMeshRequest, MappingType, SegmentSurfaceWithVolume}
import com.scalableminds.webknossos.datastore.services.segmentstatistics.SegmentStatisticsMath
import com.scalableminds.webknossos.tracingstore.annotation.{AnnotationTransactionService, TSAnnotationService}
import com.scalableminds.webknossos.tracingstore.slacknotification.TSSlackNotificationService
import com.scalableminds.webknossos.tracingstore.tracings.editablemapping.EditableMappingService
import com.scalableminds.webknossos.tracingstore.tracings.volume.*
import com.scalableminds.webknossos.tracingstore.tracings.{
  KeyValueStoreConversions,
  TemporaryMergedVolumeStatsStore,
  TracingSelector
}
import com.scalableminds.webknossos.tracingstore.{TSRemoteWebknossosClient, TracingStoreAccessTokenService}
import play.api.libs.Files.TemporaryFile
import play.api.libs.json.Json
import play.api.mvc.{Action, AnyContent, MultipartFormData, PlayBodyParsers}

import java.io.File
import scala.concurrent.ExecutionContext
import scala.concurrent.duration.DurationInt

class VolumeTracingController @Inject() (
    val volumeTracingService: VolumeTracingService,
    val accessTokenService: TracingStoreAccessTokenService,
    annotationService: TSAnnotationService,
    editableMappingService: EditableMappingService,
    val slackNotificationService: TSSlackNotificationService,
    val remoteWebknossosClient: TSRemoteWebknossosClient,
    annotationTransactionService: AnnotationTransactionService,
    volumeSegmentStatisticsService: VolumeSegmentStatisticsService,
    volumeSegmentIndexService: VolumeSegmentIndexService,
    fullMeshService: TSFullMeshService,
    temporaryMergedVolumeStatsStore: TemporaryMergedVolumeStatsStore
)(implicit val ec: ExecutionContext, val bodyParsers: PlayBodyParsers)
    extends Controller
    with ProtoGeometryConversions
    with MissingBucketHeaders
    with KeyValueStoreConversions {

  override def allowRemoteOrigin: Boolean = true

  private def packMultiple(tracings: Seq[Option[VolumeTracing]]): VolumeTracings =
    VolumeTracings(tracings.map(t => VolumeTracingOpt(t)))

  private def unpackMultiple(tracings: VolumeTracings): Seq[Option[VolumeTracing]] =
    tracings.tracings.toList.map(_.tracing)

  def save(newTracingId: String): Action[VolumeTracing] = Action.fox(validateProto[VolumeTracing]) { implicit request =>
    log() {
      logTime(slackNotificationService.noticeSlowRequest) {
        accessTokenService.validateAccessFromTokenContext(UserAccessRequest.webknossos) {
          for {
            _ <- volumeTracingService.saveVolume(newTracingId, version = 0, request.body)
          } yield Ok
        }
      }
    }
  }

  def get(tracingId: String, annotationId: ObjectId, version: Option[Long]): Action[AnyContent] =
    Action.fox { implicit request =>
      log() {
        accessTokenService.validateAccessFromTokenContext(UserAccessRequest.readAnnotation(annotationId)) {
          for {
            tracing <- annotationService.findVolume(annotationId, tracingId, version) ?~> Msg.Annotation.notFound
          } yield Ok(tracing.toByteArray).as(protobufMimeType)
        }
      }
    }

  def getMultiple: Action[List[Option[TracingSelector]]] =
    Action.fox(validateJson[List[Option[TracingSelector]]]) { implicit request =>
      log() {
        accessTokenService.validateAccessFromTokenContext(UserAccessRequest.webknossos) {
          for {
            tracings <- annotationService.findMultipleVolumes(request.body)
          } yield Ok(packMultiple(tracings).toByteArray).as(protobufMimeType)
        }
      }
    }

  def initialData(
      annotationId: ObjectId,
      tracingId: String,
      minMag: Option[Int],
      maxMag: Option[Int]
  ): Action[AnyContent] =
    Action.fox { implicit request =>
      log() {
        logTime(slackNotificationService.noticeSlowRequest) {
          accessTokenService.validateAccessFromTokenContext(UserAccessRequest.webknossos) {
            for {
              initialData <- request.body.asRaw.map(_.asFile).toFox ?~> Msg.Nml.zipFileNotFound
              // The annotation object may not yet exist here. Caller is responsible to save that too.
              tracing <- annotationService.findVolumeRaw(tracingId) ?~> Msg.Annotation.notFound
              magRestrictions = MagRestrictions(minMag, maxMag)
              mags <- volumeTracingService.initializeWithData(
                annotationId,
                tracingId,
                tracing.value,
                initialData,
                magRestrictions
              )
              _ <- volumeTracingService.updateMagList(tracingId, tracing.value, mags)
            } yield Ok(Json.toJson(tracingId))
          }
        }
      }
    }

  /*
   * First, create tracing that is *like* the final merged one but is “emptied” (no segments, bboxes, groups, user state)
   * (Note that this can already be done on the client side to save bandwidth)
   * After volumeData is merged, this tracing object (version 0L will later be overwritten by the actual merged tracing)
   */
  def initializeForMerge(newTracingId: String): Action[VolumeTracings] =
    Action.fox(validateProto[VolumeTracings]) { implicit request =>
      log() {
        accessTokenService.validateAccessFromTokenContext(UserAccessRequest.webknossos) {
          val tracingsFlat = unpackMultiple(request.body).flatten
          val shouldCreateSegmentIndex = volumeSegmentIndexService.shouldCreateSegmentIndexForMerged(tracingsFlat)
          for {
            mergedTracingRaw <- volumeTracingService
              .merge(
                tracingsFlat,
                MergedVolumeStats.empty(shouldCreateSegmentIndex),
                None,
                newVersion = 0L,
                additionalBoundingBoxes = Seq.empty
              )
              .toFox
            mergedTracing = mergedTracingRaw.copy(
              segments = Seq.empty,
              segmentGroups = Seq.empty,
              userBoundingBoxes = Seq.empty,
              userStates = Seq.empty
            )
            _ <- volumeTracingService.saveVolume(newTracingId, mergedTracing.version, mergedTracing)
          } yield Ok
        }
      }
    }

  /*
   * Assume initializeForMerge has already run. We can now merge the actual volume data an store the resulting stats
   */
  def initialDataMultiple(annotationId: ObjectId, tracingId: String): Action[AnyContent] =
    Action.fox { implicit request =>
      log() {
        logTime(slackNotificationService.noticeSlowRequest) {
          accessTokenService.validateAccessFromTokenContext(UserAccessRequest.webknossos) {
            for {
              initialData <- request.body.asRaw.map(_.asFile).toFox ?~> Msg.Nml.zipFileNotFound
              // The annotation object may not yet exist here. Caller is responsible to save that too.
              tracing <- annotationService.findVolumeRaw(tracingId) ?~> Msg.Annotation.notFound
              mergedVolumeStats <- volumeTracingService.initializeWithDataMultiple(
                annotationId,
                tracingId,
                tracing.value,
                initialData
              )
              _ = temporaryMergedVolumeStatsStore.insert(tracingId, mergedVolumeStats, to = Some(1 hour))
            } yield Ok
          }
        }
      }
    }

  /*
   * Assume initializeForMerge and initialDataMultiple has already run.
   * We now have the mergedVolumeStats to do the “real” merge of the
   * VolumeTracing objects and overwrite the initialized one.
   */
  def mergedFromContents(newTracingId: String): Action[VolumeTracings] =
    Action.fox(validateProto[VolumeTracings]) { implicit request =>
      log() {
        accessTokenService.validateAccessFromTokenContext(UserAccessRequest.webknossos) {
          val tracingsFlat = unpackMultiple(request.body).flatten
          for {
            mergedVolumeStats <- temporaryMergedVolumeStatsStore
              .pop(newTracingId)
              .toFox ?~> Msg.Annotation.Volume.mergedVolumeStatsNotFound
            mergedTracing <- volumeTracingService
              .merge(tracingsFlat, mergedVolumeStats, None, newVersion = 0L, additionalBoundingBoxes = Seq.empty)
              .toFox
            _ <- volumeTracingService.saveVolume(newTracingId, mergedTracing.version, mergedTracing)
          } yield Ok
        }
      }
    }

  def allDataZip(
      tracingId: String,
      annotationId: Option[ObjectId],
      version: Option[Long],
      volumeDataZipFormat: String,
      voxelSizeFactor: Option[String],
      voxelSizeUnit: Option[String]
  ): Action[AnyContent] =
    Action.fox { implicit request =>
      log() {
        accessTokenService.validateAccessFromTokenContext(UserAccessRequest.webknossos) {
          for {
            _ <- Fox.fromBool(
              if (version.isDefined) annotationId.isDefined else true
            ) ?~> "Volume data request with version needs passed annotationId"
            annotationIdFilled <- Fox.fillOption(annotationId)(
              remoteWebknossosClient.getAnnotationIdForTracing(tracingId)
            )
            tracing <- annotationService.findVolume(annotationIdFilled, tracingId, version) ?~> Msg.Annotation.notFound
            volumeDataZipFormatParsed <- VolumeDataZipFormat.fromString(volumeDataZipFormat).toFox
            voxelSizeFactorParsedOpt <- Fox.runOptional(voxelSizeFactor)(f => Vec3Double.fromUriLiteral(f).toFox)
            voxelSizeUnitParsedOpt <- Fox.runOptional(voxelSizeUnit)(u => LengthUnit.fromString(u).toFox)
            voxelSize = voxelSizeFactorParsedOpt.map(voxelSizeParsed =>
              VoxelSize.fromFactorAndUnitWithDefault(voxelSizeParsed, voxelSizeUnitParsedOpt)
            )
            data <- volumeTracingService.allDataZip(
              annotationIdFilled,
              tracingId,
              tracing,
              volumeDataZipFormatParsed,
              voxelSize
            )
          } yield Ok.sendPath(data)
        }
      }
    }

  def data(tracingId: String, annotationId: ObjectId): Action[List[WebknossosDataRequest]] =
    Action.fox(validateJson[List[WebknossosDataRequest]]) { implicit request =>
      log() {
        accessTokenService.validateAccessFromTokenContext(UserAccessRequest.readAnnotation(annotationId)) {
          for {
            requestedVersion <- SequenceUtils
              .findUniqueElement(request.body.map(_.version))
              .toFox ?~> "All data requests must request the same volume version"
            tracing <- annotationService.findVolume(
              annotationId,
              tracingId,
              requestedVersion
            ) ?~> Msg.Annotation.notFound
            (data, emptyIndices, failureIndices) <-
              if (tracing.getHasEditableMapping) {
                val mappingLayer = annotationService.editableMappingLayer(annotationId, tracingId, tracing)
                editableMappingService.volumeData(mappingLayer, request.body)
              } else volumeTracingService.data(annotationId, tracingId, tracing, request.body)
          } yield Ok(data).withHeaders(createMissingBucketsHeaders(emptyIndices, failureIndices)*)
        }
      }
    }

  def importVolumeData(tracingId: String): Action[MultipartFormData[TemporaryFile]] =
    Action.fox(parse.multipartFormData) { implicit request =>
      log() {
        accessTokenService.validateAccessFromTokenContext(
          UserAccessRequest.writeTracing(tracingId),
          useCaching = false
        ) {
          for {
            annotationId <- remoteWebknossosClient.getAnnotationIdForTracing(tracingId)
            tracing <- annotationService.findVolume(annotationId, tracingId) ?~> Msg.Annotation.notFound
            currentVersion <- request.body.dataParts("currentVersion").headOption.flatMap(_.toIntOpt).toFox
            remapSegmentIds = request.body.dataParts.get("remapSegmentIds").flatMap(_.headOption).forall(_ != "false")
            importedSegmentItemsOpt <- Fox.runOptional(
              request.body.dataParts.get("segmentItems").flatMap(_.headOption)
            )(segmentItemsJson =>
              JsonHelper.parseAs[ImportedSegmentItems](segmentItemsJson).toFox ?~> "Could not parse segment items"
            )
            zipFile <- request.body.files.headOption.map(f => new File(f.ref.path.toString)).toFox
            importResult <- volumeTracingService.importVolumeData(
              annotationId,
              tracingId,
              tracing,
              zipFile,
              currentVersion,
              remapSegmentIds,
              importedSegmentItemsOpt
            )
            largestSegmentId = UnsignedLong(importResult.largestSegmentId)
            _ <- annotationTransactionService.handleSingleUpdateAction(
              annotationId,
              tracing.version,
              ImportVolumeDataVolumeAction(tracingId, Some(largestSegmentId), importResult.remappedSegmentItems)
            )
          } yield Ok(Json.toJson(largestSegmentId))
        }
      }
    }

  def requestAdHocMesh(tracingId: String): Action[WebknossosAdHocMeshRequest] =
    Action.fox(validateJson[WebknossosAdHocMeshRequest]) { implicit request =>
      accessTokenService.validateAccessFromTokenContext(UserAccessRequest.readTracing(tracingId)) {
        for {
          annotationId <- remoteWebknossosClient.getAnnotationIdForTracing(tracingId)
          tracing <- annotationService.findVolume(annotationId, tracingId) ?~> Msg.Annotation.notFound
          mesh <-
            if (tracing.getHasEditableMapping) {
              val editableMappingLayer = annotationService.editableMappingLayer(annotationId, tracingId, tracing)
              editableMappingService.createAdHocMesh(editableMappingLayer, request.body)
            } else volumeTracingService.createAdHocMesh(annotationId, tracingId, tracing, request.body)
        } yield Ok(mesh.toBytes).withHeaders(mesh.responseHeaders*)
      }
    }

  def loadFullMeshStl(tracingId: String): Action[FullMeshRequest] =
    Action.fox(validateJson[FullMeshRequest]) { implicit request =>
      accessTokenService.validateAccessFromTokenContext(UserAccessRequest.readTracing(tracingId)) {
        for {
          annotationId <- remoteWebknossosClient.getAnnotationIdForTracing(tracingId)
          data: Array[Byte] <- fullMeshService.loadFor(
            annotationId,
            tracingId,
            request.body,
            version = None
          ) ?~> Msg.Mesh.loadFullFailed
        } yield Ok(data)
      }
    }

  def findData(tracingId: String): Action[AnyContent] = Action.fox { implicit request =>
    accessTokenService.validateAccessFromTokenContext(UserAccessRequest.readTracing(tracingId)) {
      for {
        annotationId <- remoteWebknossosClient.getAnnotationIdForTracing(tracingId)
        tracing <- annotationService.findVolume(annotationId, tracingId)
        positionOpt <- volumeTracingService.findData(annotationId, tracingId, tracing)
      } yield Ok(Json.obj("position" -> positionOpt, "mag" -> positionOpt.map(_ => Vec3Int.ones)))
    }
  }

  def getSegmentVolume(tracingId: String): Action[SegmentStatisticsParameters] =
    Action.fox(validateJson[SegmentStatisticsParameters]) { implicit request =>
      accessTokenService.validateAccessFromTokenContext(UserAccessRequest.readTracing(tracingId)) {
        for {
          annotationId <- remoteWebknossosClient.getAnnotationIdForTracing(tracingId)
          tracing <- annotationService.findVolume(annotationId, tracingId)
          mappingName <- annotationService.baseMappingName(annotationId, tracingId, tracing)
          segmentVolumes <- Fox.serialCombined(request.body.segmentIds) { segmentId =>
            volumeSegmentStatisticsService.getSegmentVolume(
              annotationId,
              tracingId,
              segmentId.toLong,
              request.body.mag,
              mappingName,
              request.body.additionalCoordinates,
              request.body.annotationVersion
            )
          }
        } yield Ok(Json.toJson(segmentVolumes))
      }
    }

  def getSegmentBoundingBox(tracingId: String): Action[SegmentStatisticsParameters] =
    Action.fox(validateJson[SegmentStatisticsParameters]) { implicit request =>
      accessTokenService.validateAccessFromTokenContext(UserAccessRequest.readTracing(tracingId)) {
        for {
          annotationId <- remoteWebknossosClient.getAnnotationIdForTracing(tracingId)
          tracing <- annotationService.findVolume(annotationId, tracingId)
          mappingName <- annotationService.baseMappingName(annotationId, tracingId, tracing)
          segmentBoundingBoxes: List[BoundingBox] <- Fox.serialCombined(request.body.segmentIds) { segmentId =>
            volumeSegmentStatisticsService.getSegmentBoundingBox(
              annotationId,
              tracingId,
              segmentId.toLong,
              request.body.mag,
              mappingName,
              request.body.additionalCoordinates,
              request.body.annotationVersion
            )
          }
        } yield Ok(Json.toJson(segmentBoundingBoxes))
      }
    }

  def getSegmentSurfaceArea(tracingId: String): Action[SegmentStatisticsParametersMeshBased] =
    Action.fox(validateJson[SegmentStatisticsParametersMeshBased]) { implicit request =>
      accessTokenService.validateAccessFromTokenContext(UserAccessRequest.readTracing(tracingId)) {
        for {
          annotationId <- remoteWebknossosClient.getAnnotationIdForTracing(tracingId)
          surfaces <- measureSegmentSurfaces(
            annotationId,
            tracingId,
            request.body.segmentIds,
            request.body.mag,
            request.body.additionalCoordinates,
            request.body.annotationVersion
          )
        } yield Ok(Json.toJson(surfaces.map(_.area)))
      }
    }

  /** Computed from the surface and voxel count of each segment's ad-hoc mesh, like the sphericities of segment
    * statistics files.
    */
  def getSegmentSphericity(tracingId: String): Action[SegmentStatisticsParameters] =
    Action.fox(validateJson[SegmentStatisticsParameters]) { implicit request =>
      accessTokenService.validateAccessFromTokenContext(UserAccessRequest.readTracing(tracingId)) {
        for {
          annotationId <- remoteWebknossosClient.getAnnotationIdForTracing(tracingId)
          surfaces <- measureSegmentSurfaces(
            annotationId,
            tracingId,
            request.body.segmentIds,
            request.body.mag,
            request.body.additionalCoordinates,
            request.body.annotationVersion
          )
          voxelSize <- remoteWebknossosClient.voxelSizeForAnnotationWithCache(
            annotationId
          ) ?~> Msg.Dataset.voxelSizeFailedToFetch
          voxelSizeInMag = Vec3Double(request.body.mag) * voxelSize.factor
        } yield Ok(
          Json.toJson(
            surfaces.map(surface => SegmentStatisticsMath.sphericity(surface.area, surface.voxelCount, voxelSizeInMag))
          )
        )
      }
    }

  private def measureSegmentSurfaces(
      annotationId: ObjectId,
      tracingId: String,
      segmentIds: List[UnsignedLong],
      mag: Vec3Int,
      additionalCoordinates: Option[Seq[AdditionalCoordinate]],
      annotationVersion: Option[Long]
  )(using tc: TokenContext): Fox[List[SegmentSurfaceWithVolume]] =
    for {
      tracing <- annotationService.findVolume(annotationId, tracingId, annotationVersion) ?~> Msg.Annotation.notFound
      baseMappingName <- annotationService.baseMappingName(annotationId, tracingId, tracing)
      surfaces <- Fox.serialCombined(segmentIds) { segmentId =>
        val fullMeshRequest = FullMeshRequest(
          meshFileName = None, // Cannot use static meshfiles for dynamic volume layers
          lod = None,
          segmentId = segmentId,
          mappingName = baseMappingName,
          mappingType = baseMappingName.map(_ => MappingType.AGGLOMERATE),
          editableMappingTracingId =
            None, // This param is used only when loading meshes from static meshfiles. Here, the underlying load bucket function will apply the editable mapping if there is one.
          annotationVersion = None,
          mag = Some(mag),
          seedPosition = None,
          additionalCoordinates = additionalCoordinates
        )
        fullMeshService.measureSurface(annotationId, tracingId, tracing, fullMeshRequest) ?~>
          Msg.Mesh.measureSurfaceFailed
      }
    } yield surfaces

  def getSegmentIndex(tracingId: String, segmentId: Long): Action[GetSegmentIndexParameters] =
    Action.fox(validateJson[GetSegmentIndexParameters]) { implicit request =>
      accessTokenService.validateAccessFromTokenContext(UserAccessRequest.readTracing(tracingId)) {
        for {
          annotationId <- remoteWebknossosClient.getAnnotationIdForTracing(tracingId)
          tracing <- annotationService.findVolume(annotationId, tracingId)
          fallbackLayer <- volumeTracingService.getFallbackLayer(annotationId, tracing)
          mappingName <- annotationService.baseMappingName(annotationId, tracingId, tracing)
          _ <- Fox.fromBool(
            DataLayer.bucketSize <= request.body.cubeSize
          ) ?~> "cubeSize must be at least one bucket (32³)"
          bucketPositions: Set[Vec3IntProto] <- volumeSegmentIndexService.getSegmentToBucketIndex(
            tracing,
            fallbackLayer,
            tracingId,
            segmentId,
            request.body.mag,
            additionalCoordinates = request.body.additionalCoordinates,
            mappingName = mappingName,
            editableMappingTracingId = volumeTracingService.editableMappingTracingId(tracing, tracingId),
            annotationVersion = request.body.annotationVersion.getOrElse(tracing.version)
          )
          bucketPositionsForCubeSize = bucketPositions.toSeq
            .map(vec3IntFromProto)
            .map(_.scale(DataLayer.bucketLength)) // bucket positions raw are indices of 32³ buckets
            .map(_ / request.body.cubeSize)
            .distinct // divide by requested cube size to map them to larger buckets, select unique
            .map(_ * request.body.cubeSize) // return positions, not indices
        } yield Ok(Json.toJson(bucketPositionsForCubeSize))
      }
    }

  // Used in task creation. History is dropped. Caller is responsible to create and save a matching AnnotationProto object
  def duplicate(
      tracingId: String,
      newAnnotationId: ObjectId,
      newTracingId: String,
      ownerId: ObjectId,
      requestingUserId: ObjectId,
      minMag: Option[Int],
      maxMag: Option[Int],
      editPosition: Option[String],
      editRotation: Option[String],
      boundingBox: Option[String]
  ): Action[AnyContent] =
    Action.fox { implicit request =>
      log() {
        logTime(slackNotificationService.noticeSlowRequest) {
          accessTokenService.validateAccessFromTokenContext(UserAccessRequest.webknossos) {
            for {
              annotationId <- remoteWebknossosClient.getAnnotationIdForTracing(tracingId)
              editPositionParsed <- Fox.runOptional(editPosition)(p => Vec3Int.fromUriLiteral(p).toFox)
              editRotationParsed <- Fox.runOptional(editRotation)(r => Vec3Double.fromUriLiteral(r).toFox)
              boundingBoxParsed <- Fox.runOptional(boundingBox)(b => BoundingBox.fromLiteral(b).toFox)
              magRestrictions = MagRestrictions(minMag, maxMag)
              newestSourceVersion <- annotationService.currentMaterializableVersion(annotationId)
              _ <- annotationService.duplicateVolumeTracing(
                annotationId,
                sourceTracingId = tracingId,
                sourceVersion = newestSourceVersion,
                newAnnotationId = newAnnotationId,
                newTracingId = newTracingId,
                newVersion = 0,
                ownerId = ownerId,
                requestingUserId = requestingUserId,
                editPosition = editPositionParsed,
                editRotation = editRotationParsed,
                boundingBox = boundingBoxParsed,
                datasetBoundingBox = None,
                isFromTask = false,
                magRestrictions = magRestrictions
              )
            } yield Ok
          }
        }
      }
    }
}
