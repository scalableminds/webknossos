package controllers

import com.scalableminds.util.Msg
import play.silhouette.api.Silhouette
import com.scalableminds.util.geometry.{BoundingBox, Vec3Int}
import com.scalableminds.util.accesscontext.{AuthorizedAccessContext, DBAccessContext, GlobalAccessContext}
import com.scalableminds.util.tools.{JsonAutoFormat, Fox, JsonHelper}
import com.scalableminds.util.tools.Fox.toFox
import models.alignmentproject.{AlignmentProjectDAO, AlignmentProjectService}
import models.dataset.{DataStoreDAO, Dataset, DatasetDAO, DatasetLayerAdditionalAxesDAO, DatasetService}
import models.job.*
import models.organization.{CreditTransactionDAO, CreditTransactionService, OrganizationDAO, PricingPlan}
import models.user.{MultiUserDAO, User, UserService}
import play.api.mvc.{Action, AnyContent, PlayBodyParsers}
import security.{URLSharing, WkEnv, WkSilhouetteEnvironment}
import telemetry.SlackNotificationService
import utils.WkConf

import java.util.Date
import javax.inject.Inject
import scala.concurrent.ExecutionContext
import com.scalableminds.util.enumeration.ExtendedEnumeration
import com.scalableminds.util.objectid.ObjectId
import com.scalableminds.webknossos.datastore.dataformats.zarr.Zarr3OutputHelper
import com.scalableminds.webknossos.datastore.datareaders.{AxisOrder, FullAxisOrder, NDBoundingBox}
import com.scalableminds.webknossos.datastore.models.AdditionalCoordinate
import play.api.libs.json.{JsObject, JsValue, Json}

object MovieResolutionSetting extends ExtendedEnumeration {
  val SD, HD = Value
}

object MovieDurationSetting extends ExtendedEnumeration {
  val SHORT, STANDARD, LONG = Value
}

object CameraPositionSetting extends ExtendedEnumeration {
  val MOVING, STATIC_ISOMETRIC, STATIC_XY, STATIC_XZ, STATIC_YZ = Value
}

case class AnimationJobOptions(
    layerName: String,
    boundingBox: BoundingBox,
    includeWatermark: Boolean,
    meshes: JsValue,
    movieResolution: MovieResolutionSetting.Value,
    movieDuration: MovieDurationSetting.Value,
    cameraPosition: CameraPositionSetting.Value,
    magForTextures: Vec3Int,
    annotationId: Option[ObjectId],
    includeSkeletons: Boolean,
    hideImageData: Boolean,
    saveBlenderFile: Boolean,
    segmentationLayerName: Option[String]
) derives JsonAutoFormat

case class AlignSectionsJobOptions(
    layerName: String,
    newDatasetName: String,
    annotationId: Option[ObjectId],
    customConfiguration: Option[JsObject],
    fineAlignmentMaxJumpSize: Option[Int]
) derives JsonAutoFormat

class JobController @Inject() (
    jobDAO: JobDAO,
    sil: Silhouette[WkEnv],
    datasetDAO: DatasetDAO,
    datasetService: DatasetService,
    jobService: JobService,
    workerService: WorkerService,
    workerDAO: WorkerDAO,
    datasetLayerAdditionalAxesDAO: DatasetLayerAdditionalAxesDAO,
    wkconf: WkConf,
    multiUserDAO: MultiUserDAO,
    wkSilhouetteEnvironment: WkSilhouetteEnvironment,
    slackNotificationService: SlackNotificationService,
    organizationDAO: OrganizationDAO,
    creditTransactionService: CreditTransactionService,
    creditTransactionDAO: CreditTransactionDAO,
    dataStoreDAO: DataStoreDAO,
    userService: UserService,
    alignmentProjectDAO: AlignmentProjectDAO,
    alignmentProjectService: AlignmentProjectService
)(implicit ec: ExecutionContext, playBodyParsers: PlayBodyParsers)
    extends Controller
    with Zarr3OutputHelper {

  def status: Action[AnyContent] = sil.SecuredAction.fox { _ =>
    for {
      _ <- Fox.successful(())
      jobCountsByState <- jobDAO.countByState
      workers <- workerDAO.findAll(using GlobalAccessContext)
      workersJson = workers.map(workerService.publicWrites)
      jsStatus = Json.obj(
        "workers" -> workersJson,
        "jobsByState" -> Json.toJson(jobCountsByState)
      )
    } yield Ok(jsStatus)
  }

  def list(
      command: Option[String],
      skipForDeletedDatasets: Option[Boolean],
      alignmentProjectId: Option[ObjectId]
  ): Action[AnyContent] =
    sil.SecuredAction.fox { implicit request =>
      for {
        _ <- Fox.fromBool(wkconf.Features.jobsEnabled) ?~> Msg.Job.notEnabled
        commandValidatedOpt <- Fox.runOptional(command)(JobCommand.fromString(_).toFox)
        jobsCompact <- alignmentProjectId match {
          // Everyone who may access the alignment project sees all of its jobs, regardless of their owner.
          case Some(projectId) =>
            for {
              _ <- alignmentProjectService.assertMayAccessAlignmentProjects(request.identity)
              _ <- alignmentProjectDAO.findOne(projectId) ?~> Msg.AlignmentProject.notFound ~> NOT_FOUND
              jobs <- jobDAO.findAllCompact(
                commandValidatedOpt,
                skipForDeletedDatasets.getOrElse(false),
                Some(projectId)
              )(using GlobalAccessContext)
            } yield jobs
          case None => jobDAO.findAllCompact(commandValidatedOpt, skipForDeletedDatasets.getOrElse(false))
        }
      } yield Ok(Json.toJson(jobsCompact.map(_.enrich)))
    }

  def get(id: ObjectId): Action[AnyContent] = sil.SecuredAction.fox { implicit request =>
    for {
      _ <- Fox.fromBool(wkconf.Features.jobsEnabled) ?~> Msg.Job.notEnabled
      job <- jobDAO.findOne(id) ?~> Msg.Job.notFound
      js <- jobService.publicWrites(job)
    } yield Ok(js)
  }

  /*
   * Job cancelling protocol:
   * When a user cancels a job, the manualState is immediately set. Thus, the job looks cancelled to the user
   * The worker-written “state” field is later updated by the worker when it has successfully cancelled the job run.
   * When both fields are set, the cancelling is complete and wk no longer includes the job in the to_cancel list sent to worker
   */
  def cancel(id: ObjectId): Action[AnyContent] = sil.SecuredAction.fox { implicit request =>
    for {
      _ <- Fox.fromBool(wkconf.Features.jobsEnabled) ?~> Msg.Job.notEnabled
      job <- jobDAO.findOne(id)(using GlobalAccessContext) ?~> Msg.Job.notFound
      _ <- assertMayCancel(job, request.identity)
      // The job was authorized above, either directly or via its alignment project.
      _ <- jobService.cancelJob(job)(using GlobalAccessContext)
      js <- jobService.publicWrites(job)(using GlobalAccessContext)
    } yield Ok(js)
  }

  // Users may cancel the jobs they have update access to, e.g., their own (even if the alignment project of the job
  // was deleted in the meantime). Additionally, everyone who may access an alignment project may cancel all of its
  // jobs, regardless of their owner.
  private def assertMayCancel(job: Job, user: User): Fox[Unit] = {
    val viaJobAccess = jobDAO.assertUpdateAccess(job._id)(using AuthorizedAccessContext(user))
    (job._alignmentProject match {
      case Some(alignmentProjectId) =>
        viaJobAccess.orElse(for {
          _ <- alignmentProjectService.assertMayAccessAlignmentProjects(user)
          _ <- alignmentProjectDAO.findOne(alignmentProjectId)(using AuthorizedAccessContext(user))
        } yield ())
      case None => viaJobAccess
    }) ?~> Msg.Job.notFound
  }

  /*
   * Users may retry their failed jobs once (a second failure is likely persistent,
   * so they are asked to contact administrators instead). Super users may always retry.
   */
  def retry(id: ObjectId): Action[AnyContent] = sil.SecuredAction.fox { implicit request =>
    for {
      _ <- Fox.fromBool(wkconf.Features.jobsEnabled) ?~> Msg.Job.notEnabled
      job <- jobDAO.findOne(id) ?~> Msg.Job.notFound
      multiUser <- multiUserDAO.findOne(request.identity._multiUser)
      _ <- Fox.fromBool(multiUser.isSuperUser || job.lastRetry.isEmpty) ?~> Msg.Job.alreadyRetried ~> FORBIDDEN
      _ <- Fox.runOptional(job._alignmentProject) { alignmentProjectId =>
        for {
          project <- alignmentProjectDAO.findOne(alignmentProjectId)(using GlobalAccessContext)
          _ <- Fox.fromBool(!project.isInputDataDeleted) ?~> Msg.AlignmentProject.inputDataDeleted
        } yield ()
      }
      _ <- jobService.assertJobCanBeRetriedByPricingPlan(job)
      _ <- creditTransactionService.reserveCreditsForRetry(job._id)
      _ <- jobDAO.retryOne(id, retriedBySuperUser = multiUser.isSuperUser)
      js <- jobService.publicWrites(job)
    } yield Ok(js)
  }

  def runComputeMeshFileJob(
      datasetId: ObjectId,
      layerName: String,
      mag: String,
      agglomerateView: Option[String]
  ): Action[AnyContent] =
    sil.SecuredAction.fox { implicit request =>
      for {
        dataset <- datasetDAO.findOne(datasetId) ?~> Msg.Dataset.notFound(datasetId) ~> NOT_FOUND
        organization <- organizationDAO.findOne(dataset._organization)(using GlobalAccessContext) ?~> Msg.Organization
          .notFound(dataset._organization)
        _ <- Fox.fromBool(
          request.identity._organization == organization._id
        ) ?~> Msg.Job.ComputeMeshFile.wrongOrga ~> FORBIDDEN
        _ <- datasetService.assertValidLayerNameLax(layerName)
        command = JobCommand.compute_mesh_file
        commandArgs = Json.obj(
          "organization_id" -> organization._id,
          "dataset_name" -> dataset.name,
          "dataset_id" -> dataset._id,
          "dataset_directory_name" -> dataset.directoryName,
          "layer_name" -> layerName,
          "mag" -> mag,
          "agglomerate_view" -> agglomerateView
        )
        job <- jobService.submitJob(
          command,
          commandArgs,
          request.identity,
          dataset._dataStore
        ) ?~> Msg.Job.ComputeMeshFile.submitFailed
        js <- jobService.publicWrites(job)
      } yield Ok(js)
    }

  def runComputeSegmentIndexFileJob(datasetId: ObjectId, layerName: String): Action[AnyContent] =
    sil.SecuredAction.fox { implicit request =>
      for {
        dataset <- datasetDAO.findOne(datasetId) ?~> Msg.Dataset.notFound(datasetId) ~> NOT_FOUND
        organization <- organizationDAO.findOne(dataset._organization)(using GlobalAccessContext) ?~> Msg.Organization
          .notFound(dataset._organization)
        _ <- Fox.fromBool(
          request.identity._organization == organization._id
        ) ?~> Msg.Job.ComputeSegmentIndex.wrongOrga ~> FORBIDDEN
        _ <- datasetService.assertValidLayerNameLax(layerName)
        command = JobCommand.compute_segment_index_file
        commandArgs = Json.obj(
          "dataset_id" -> dataset._id,
          "organization_id" -> dataset._organization,
          "dataset_name" -> dataset.name,
          "dataset_directory_name" -> dataset.directoryName,
          "segmentation_layer_name" -> layerName
        )
        job <- jobService.submitJob(
          command,
          commandArgs,
          request.identity,
          dataset._dataStore
        ) ?~> Msg.Job.ComputeSegmentIndex.submitFailed
        js <- jobService.publicWrites(job)
      } yield Ok(js)
    }

  def runInferMitochondriaJob(
      datasetId: ObjectId,
      layerName: String,
      bbox: String,
      newDatasetName: String
  ): Action[AnyContent] =
    sil.SecuredAction.fox { implicit request =>
      log(Some(slackNotificationService.noticeFailedJobRequest)) {
        for {
          dataset <- datasetDAO.findOne(datasetId) ?~> Msg.Dataset.notFound(datasetId) ~> NOT_FOUND
          organization <- organizationDAO.findOne(dataset._organization)(using GlobalAccessContext) ?~> Msg.Organization
            .notFound(dataset._organization)
          _ <- Fox.fromBool(
            request.identity._organization == organization._id
          ) ?~> Msg.Job.Inference.wrongOrga ~> FORBIDDEN
          _ <- datasetService.assertValidDatasetName(newDatasetName)
          _ <- datasetService.assertValidLayerNameLax(layerName)
          (_, dataLayer) <- datasetService.getDataSourceAndLayerFor(dataset, layerName)
          command = JobCommand.infer_mitochondria
          mag1BoundingBox <- BoundingBox.fromLiteral(bbox).toFox
          targetMag <- dataLayer.finestMag.toFox
          targetMagBoundingBox <- mag1BoundingBox.toMagWithValidation(targetMag).toFox
          commandArgs = Json.obj(
            "dataset_id" -> dataset._id,
            "organization_id" -> dataset._organization,
            "dataset_name" -> dataset.name,
            "dataset_directory_name" -> dataset.directoryName,
            "new_dataset_name" -> newDatasetName,
            "layer_name" -> layerName,
            "bbox" -> bbox
          )
          creditTransactionComment = s"Run for AI mitochondria segmentation for dataset ${dataset.name}"
          job <- jobService.submitPaidJob(
            command,
            commandArgs,
            targetMagBoundingBox,
            creditTransactionComment,
            request.identity,
            dataset._dataStore
          ) ?~> Msg.Job.Inference.submitFailed
          jobAsJs <- jobService.publicWrites(job)
        } yield Ok(jobAsJs)
      }
    }

  def runAlignSectionsJob(datasetId: ObjectId): Action[AlignSectionsJobOptions] =
    sil.SecuredAction.fox(validateJson[AlignSectionsJobOptions]) { implicit request =>
      log(Some(slackNotificationService.noticeFailedJobRequest)) {
        for {
          dataset <- datasetDAO.findOne(datasetId) ?~> Msg.Dataset.notFound(datasetId) ~> NOT_FOUND
          organization <- organizationDAO.findOne(dataset._organization)(using GlobalAccessContext) ?~> Msg.Organization
            .notFound(dataset._organization)
          _ <- Fox.fromBool(
            request.identity._organization == organization._id
          ) ?~> Msg.Job.AlignSections.wrongOrga ~> FORBIDDEN
          _ <- datasetService.assertValidDatasetName(request.body.newDatasetName)
          _ <- datasetService.assertValidLayerNameLax(request.body.layerName)
          _ <- jobService.assertCustomConfigurationAllowed(request.body.customConfiguration, request.identity)
          (dataSource, layer) <- datasetService.getDataSourceAndLayerFor(
            dataset,
            request.body.layerName
          ) ?~> Msg.Dataset.notUsable(dataset._id)
          layerMag <- layer.finestMag.toFox ?~> Msg.Dataset.noMags
          finestMagDatasetBoundingBox <- dataSource.boundingBox.toMagWithValidation(layerMag).toFox
          command = JobCommand.align_sections
          commandArgs = Json.obj(
            "dataset_id" -> dataset._id,
            "organization_id" -> organization._id,
            "dataset_name" -> dataset.name,
            "dataset_directory_name" -> dataset.directoryName,
            "new_dataset_name" -> request.body.newDatasetName,
            "layer_name" -> request.body.layerName,
            "annotation_id" -> request.body.annotationId,
            "custom_configuration" -> request.body.customConfiguration,
            "fine_alignment_max_jump_size" -> request.body.fineAlignmentMaxJumpSize
          )
          creditTransactionComment = s"Align dataset ${dataset.name}"
          job <- jobService.submitPaidJob(
            command,
            commandArgs,
            finestMagDatasetBoundingBox,
            creditTransactionComment,
            request.identity,
            dataset._dataStore
          ) ?~> Msg.Job.AlignSections.submitFailed
          jobAsJs <- jobService.publicWrites(job)
        } yield Ok(jobAsJs)
      }
    }

  private def exportFileExtensionFor(exportFormat: String): Option[String] = exportFormat match {
    case "ome_tiff"   => Some("ome.tif")
    case "tiff_stack" => Some("zip")
    case "ozx"        => Some("ozx")
    case _            => None
  }

  def runExportTiffJob(
      datasetId: ObjectId,
      bbox: String,
      additionalCoordinates: Option[String],
      layerName: Option[String],
      mag: Option[String],
      annotationLayerName: Option[String],
      annotationId: Option[ObjectId],
      exportFormat: String,
      sharingToken: Option[String]
  ): Action[AnyContent] =
    sil.SecuredAction.fox { implicit request =>
      log(Some(slackNotificationService.noticeFailedJobRequest)) {
        for {
          (dataset, sharingTokenForWorker) <- findDatasetForExport(
            datasetId,
            // The worker can only read dataset layers with a sharing token, not annotation layers.
            sharingToken.filter(_ => annotationId.isEmpty)
          ) ?~> Msg.Dataset.notFound(datasetId) ~> NOT_FOUND
          datasetOrganization <- organizationDAO.findOne(dataset._organization)(using
            GlobalAccessContext
          ) ?~> Msg.Organization.notFound(dataset._organization)
          _ <- Fox.runOptional(layerName)(datasetService.assertValidLayerNameLax)
          _ <- Fox.runOptional(annotationLayerName)(datasetService.assertValidLayerNameLax)
          fileExtension <- exportFileExtensionFor(exportFormat).toFox ?~> Msg.Job.ExportTiff.invalidFormat
          _ <- jobService.assertBoundingBoxLimits(bbox, mag)
          additionalAxesOpt <- Fox.runOptional(layerName)(layerName =>
            datasetLayerAdditionalAxesDAO.findAllForDatasetAndDataLayerName(dataset._id, layerName)
          )
          additionalAxesOpt <- Fox.runOptional(additionalAxesOpt)(a => Fox.successful(reorderAdditionalAxes(a)))
          rank = additionalAxesOpt.map(_.length).getOrElse(0) + 4
          axisOrder = FullAxisOrder.fromAxisOrderAndAdditionalAxes(
            rank,
            AxisOrder.cAdditionalxyz(rank),
            additionalAxesOpt
          )
          threeDBBox <- BoundingBox.fromLiteral(bbox).toFox ?~> Msg.Job.invalidBoundingBox
          parsedAdditionalCoordinatesOpt <- Fox.runOptional(additionalCoordinates)(coords =>
            JsonHelper.parseAs[Seq[AdditionalCoordinate]](coords).toFox
          ) ?~> Msg.Zarr.invalidAdditionalCoordinates
          parsedAdditionalCoordinates = parsedAdditionalCoordinatesOpt.getOrElse(Seq.empty)
          additionalAxesOfNdBBox = additionalAxesOpt.map(additionalAxes =>
            additionalAxes.map(_.intersectWithAdditionalCoordinates(parsedAdditionalCoordinates))
          )
          ndBoundingBox = NDBoundingBox(threeDBBox, additionalAxesOfNdBBox.getOrElse(Seq.empty), axisOrder)
          command = JobCommand.export_tiff
          dataStoreClient <- datasetService.clientFor(dataset)
          userOrganizationBaseDirectory <- dataStoreClient.getOrganizationBaseDirectory(
            request.identity._organization,
            requireLocal = true
          )
          exportFileName =
            s"${formatDateForFilename(new Date())}__${dataset.name}__${annotationLayerName
                .map(_ => "volume")
                .getOrElse(layerName.getOrElse(""))}.$fileExtension"

          commandArgs = Json.obj(
            "dataset_id" -> dataset._id,
            "dataset_directory_name" -> dataset.directoryName,
            "organization_id" -> datasetOrganization._id,
            "user_organization_base_directory" -> userOrganizationBaseDirectory,
            "dataset_name" -> dataset.name,
            "nd_bbox" -> ndBoundingBox.toWkLibsDict,
            "export_file_name" -> exportFileName,
            "export_format" -> exportFormat,
            "layer_name" -> layerName,
            "mag" -> mag,
            "annotation_layer_name" -> annotationLayerName,
            "annotation_id" -> annotationId
          ) ++ sharingTokenForWorker.map(token => Json.obj("sharing_token" -> token)).getOrElse(Json.obj())
          job <- jobService.submitJob(
            command,
            commandArgs,
            request.identity,
            dataset._dataStore
          ) ?~> Msg.Job.ExportTiff.submitFailed
          js <- jobService.publicWrites(job)
        } yield Ok(js)
      }
    }

  // Users may export datasets they can only see via a sharing token (e.g. of another organization).
  // The token is only handed to the worker if the user cannot read the dataset on their own, so the
  // worker keeps reading with the user's token whenever that suffices. Workers that predate the
  // sharing_token argument fail on it, so it is left out of the job args when not needed.
  private def findDatasetForExport(datasetId: ObjectId, sharingToken: Option[String])(using
      ctx: DBAccessContext
  ): Fox[(Dataset, Option[String])] =
    datasetDAO
      .findOne(datasetId)
      .map(dataset => (dataset, Option.empty[String]))
      .orElse(for {
        token <- sharingToken.toFox
        dataset <- datasetDAO.findOne(datasetId)(using URLSharing.fallbackTokenAccessContext(sharingToken))
      } yield (dataset, Some(token)))

  def runMaterializeVolumeAnnotationJob(
      datasetId: ObjectId,
      fallbackLayerName: String,
      annotationId: ObjectId,
      annotationType: String,
      newDatasetName: String,
      outputSegmentationLayerName: String,
      mergeSegments: Boolean,
      volumeLayerName: Option[String],
      includesEditableMapping: Boolean,
      boundingBox: Option[String]
  ): Action[AnyContent] =
    sil.SecuredAction.fox { implicit request =>
      log(Some(slackNotificationService.noticeFailedJobRequest)) {
        for {
          dataset <- datasetDAO.findOne(datasetId) ?~> Msg.Dataset.notFound(datasetId) ~> NOT_FOUND
          organization <- organizationDAO.findOne(dataset._organization)(using GlobalAccessContext) ?~> Msg.Organization
            .notFound(dataset._organization)
          _ <- Fox.fromBool(
            request.identity._organization == organization._id
          ) ?~> Msg.Job.MaterializeVolumeAnnotation.wrongOrga ~> FORBIDDEN
          _ <- datasetService.assertValidLayerNameLax(fallbackLayerName)
          command = JobCommand.materialize_volume_annotation
          _ <- datasetService.assertValidDatasetName(newDatasetName)
          _ <- datasetService.assertValidLayerNameLax(outputSegmentationLayerName)
          multiUser <- multiUserDAO.findOne(request.identity._multiUser)
          dataStoreClient <- datasetService.clientFor(dataset)
          organizationBaseDirectory <- dataStoreClient.getOrganizationBaseDirectory(
            request.identity._organization,
            requireLocal = true
          )
          _ <- Fox.runIf(!multiUser.isSuperUser && includesEditableMapping)(
            Fox.runOptional(boundingBox)(bbox => jobService.assertBoundingBoxLimits(bbox, None))
          )
          commandArgs = Json.obj(
            "dataset_id" -> dataset._id,
            "organization_id" -> organization._id,
            "organization_base_directory" -> organizationBaseDirectory,
            "dataset_name" -> dataset.name,
            "dataset_directory_name" -> dataset.directoryName,
            "fallback_layer_name" -> fallbackLayerName,
            "annotation_id" -> annotationId,
            "output_segmentation_layer_name" -> outputSegmentationLayerName,
            "annotation_type" -> annotationType,
            "new_dataset_name" -> newDatasetName,
            "merge_segments" -> mergeSegments,
            "volume_layer_name" -> volumeLayerName,
            "use_zarr_streaming" -> includesEditableMapping,
            "bounding_box" -> boundingBox
          )
          job <- jobService.submitJob(
            command,
            commandArgs,
            request.identity,
            dataset._dataStore
          ) ?~> Msg.Job.MaterializeVolumeAnnotation.submitFailed
          js <- jobService.publicWrites(job)
        } yield Ok(js)
      }
    }

  def runFindLargestSegmentIdJob(datasetId: ObjectId, layerName: String): Action[AnyContent] =
    sil.SecuredAction.fox { implicit request =>
      log(Some(slackNotificationService.noticeFailedJobRequest)) {
        for {
          dataset <- datasetDAO.findOne(datasetId) ?~> Msg.Dataset.notFound(datasetId) ~> NOT_FOUND
          organization <- organizationDAO.findOne(dataset._organization)(using GlobalAccessContext) ?~> Msg.Organization
            .notFound(dataset._organization)
          _ <- Fox.fromBool(
            request.identity._organization == organization._id
          ) ?~> Msg.Job.FindLargestSegmentId.wrongOrga ~> FORBIDDEN
          _ <- datasetService.assertValidLayerNameLax(layerName)
          command = JobCommand.find_largest_segment_id
          commandArgs = Json.obj(
            "dataset_id" -> dataset._id,
            "organization_id" -> organization._id,
            "dataset_name" -> dataset.name,
            "dataset_directory_name" -> dataset.directoryName,
            "layer_name" -> layerName
          )
          job <- jobService.submitJob(
            command,
            commandArgs,
            request.identity,
            dataset._dataStore
          ) ?~> Msg.Job.FindLargestSegmentId.submitFailed
          js <- jobService.publicWrites(job)
        } yield Ok(js)
      }
    }

  def runRenderAnimationJob(datasetId: ObjectId): Action[AnimationJobOptions] =
    sil.SecuredAction.fox(validateJson[AnimationJobOptions]) { implicit request =>
      log(Some(slackNotificationService.noticeFailedJobRequest)) {
        for {
          dataset <- datasetDAO.findOne(datasetId) ?~> Msg.Dataset.notFound(datasetId) ~> NOT_FOUND
          organization <- organizationDAO.findOne(dataset._organization)(using GlobalAccessContext) ?~> Msg.Organization
            .notFound(dataset._organization)
          userOrganization <- organizationDAO.findOne(request.identity._organization)
          animationJobOptions = request.body
          _ <- Fox.runIf(!PricingPlan.isPaidPlan(userOrganization.pricingPlan)) {
            Fox.fromBool(animationJobOptions.includeWatermark) ?~> Msg.Job.RenderAnimation.mustIncludeWatermark
          }
          _ <- Fox.runIf(!PricingPlan.isPaidPlan(userOrganization.pricingPlan)) {
            Fox.fromBool(
              animationJobOptions.movieResolution == MovieResolutionSetting.SD
            ) ?~> Msg.Job.RenderAnimation.resolutionMustBeSD
          }
          _ <- Fox.runIf(animationJobOptions.saveBlenderFile) {
            userService.assertIsSuperUser(request.identity) ?~> Msg.notAllowed ~> FORBIDDEN
          }
          layerName = animationJobOptions.layerName
          _ <- datasetService.assertValidLayerNameLax(layerName)
          _ <- Fox.runOptional(animationJobOptions.segmentationLayerName)(datasetService.assertValidLayerNameLax)
          dataStoreClient <- datasetService.clientFor(dataset)
          userOrganizationBaseDirectory <- dataStoreClient.getOrganizationBaseDirectory(
            request.identity._organization,
            requireLocal = true
          )
          exportFileName = s"webknossos_animation_${formatDateForFilename(new Date())}__${dataset.name}__$layerName.mp4"
          command = JobCommand.render_animation
          commandArgs = Json.obj(
            "dataset_id" -> dataset._id,
            "organization_id" -> organization._id,
            "user_organization_base_directory" -> userOrganizationBaseDirectory,
            "dataset_name" -> dataset.name,
            "dataset_directory_name" -> dataset.directoryName,
            "export_file_name" -> exportFileName,
            "layer_name" -> animationJobOptions.layerName,
            "segmentation_layer_name" -> animationJobOptions.segmentationLayerName,
            "bounding_box" -> animationJobOptions.boundingBox.toLiteral,
            "include_watermark" -> animationJobOptions.includeWatermark,
            "meshes" -> animationJobOptions.meshes,
            "movie_resolution" -> animationJobOptions.movieResolution,
            "movie_duration" -> animationJobOptions.movieDuration,
            "camera_position" -> animationJobOptions.cameraPosition,
            "mag_for_textures" -> animationJobOptions.magForTextures,
            "annotation_id" -> animationJobOptions.annotationId,
            "include_skeletons" -> animationJobOptions.includeSkeletons,
            "hide_image_data" -> animationJobOptions.hideImageData,
            "save_blender_file" -> animationJobOptions.saveBlenderFile
          )
          job <- jobService.submitJob(
            command,
            commandArgs,
            request.identity,
            dataset._dataStore
          ) ?~> Msg.Job.RenderAnimation.submitFailed
          js <- jobService.publicWrites(job)
        } yield Ok(js)
      }
    }

  def redirectToExport(jobId: ObjectId): Action[AnyContent] =
    sil.SecuredAction.fox { implicit request =>
      for {
        job <- jobDAO.findOne(jobId)
        dataStore <- dataStoreDAO.findOneByName(job._dataStore) ?~> Msg.DataStore.notFound
        userAuthToken <- Fox.fromFuture(
          wkSilhouetteEnvironment.combinedAuthenticatorService.findOrCreateTokenForUser(request.identity._id)
        )
        uri = s"${dataStore.publicUrl}/data/exports/$jobId/download"
      } yield Redirect(uri, Map(("token", Seq(userAuthToken.id))))
    }

  def getJobCreditCost(command: String, boundingBoxInMag: String): Action[AnyContent] =
    sil.SecuredAction.fox { implicit request =>
      for {
        parsedBoundingBox <- BoundingBox.fromLiteral(boundingBoxInMag).toFox
        // Same check as on job submission, so the preview never quotes a box that would be rejected (e.g. as free).
        boundingBox <- parsedBoundingBox.toMagWithValidation(Vec3Int.ones).toFox
        jobCommand <- JobCommand.fromString(command).toFox
        jobCostInMilliCredits <- jobService.calculateJobCostInMilliCredits(boundingBox, jobCommand)
        organizationCreditBalance <- creditTransactionDAO.getMilliCreditBalance(request.identity._organization)
        hasEnoughCredits = jobCostInMilliCredits <= organizationCreditBalance
        js = Json.obj(
          "costInMilliCredits" -> jobCostInMilliCredits,
          "hasEnoughCredits" -> hasEnoughCredits,
          "organizationMilliCredits" -> organizationCreditBalance
        )
      } yield Ok(js)
    }

}
