package controllers

import com.scalableminds.util.Msg
import com.scalableminds.util.accesscontext.{DBAccessContext, GlobalAccessContext}
import com.scalableminds.util.objectid.ObjectId
import com.scalableminds.util.time.Instant
import com.scalableminds.util.tools.{JsonAutoFormat, Fox}
import com.scalableminds.util.tools.Fox.toFox
import com.scalableminds.webknossos.datastore.models.annotation.AnnotationIdDomain.AnnotationIdDomain
import com.scalableminds.webknossos.datastore.models.annotation.{
  AnnotationIdDomain,
  AnnotationLayer,
  AnnotationLayerStatistics,
  AnnotationLayerType
}
import com.scalableminds.webknossos.tracingstore.annotation.AnnotationLayerParameters
import com.scalableminds.webknossos.tracingstore.tracings.{TracingId, TracingType}
import mail.{AccessChangeEmailService, MailchimpClient, MailchimpTag}
import models.analytics.{AnalyticsService, CreateAnnotationEvent, OpenAnnotationEvent}
import models.annotation.AnnotationState.Cancelled
import models.annotation.*
import models.dataset.{DatasetDAO, DatasetService}
import models.project.ProjectDAO
import models.task.{TaskDAO, TaskService}
import models.team.{TeamDAO, TeamService}
import models.user.time.*
import models.user.{User, UserDAO, UserService}
import play.api.libs.json.*
import play.api.mvc.{Action, AnyContent, PlayBodyParsers}
import play.silhouette.api.Silhouette
import security.{URLSharing, UserAwareRequestLogging, WkEnv}
import telemetry.SlackNotificationService
import utils.WkConf

import javax.inject.Inject
import scala.concurrent.ExecutionContext
import scala.concurrent.duration.*

case class ReserveIdBlockParameters(domain: AnnotationIdDomain, tracingId: String, count: Int) derives JsonAutoFormat

// The ids firstUnusedId..lastUnusedId (inclusive) of a previously reserved block were never used by the client.
// lastUnusedId is the last id of the block. The reservationId is the one that was returned when the block was reserved.
case class UnusedIdRange(
    domain: AnnotationIdDomain,
    tracingId: String,
    firstUnusedId: Long,
    lastUnusedId: Long,
    reservationId: String
) derives JsonAutoFormat

case class ReleaseUnusedIdsParameters(ranges: Seq[UnusedIdRange]) derives JsonAutoFormat

case class FinishAllParameters(annotations: Seq[ObjectId]) derives JsonAutoFormat

case class EditAnnotationParameters(
    name: Option[String],
    visibility: Option[AnnotationVisibility.Value],
    tags: Option[Seq[String]],
    viewConfiguration: Option[JsObject]
) derives JsonAutoFormat

case class TransferAnnotationParameters(userId: ObjectId) derives JsonAutoFormat

class AnnotationController @Inject() (
    annotationDAO: AnnotationDAO,
    annotationLayerRegistrationDAO: AnnotationLayerRegistrationDAO,
    taskDAO: TaskDAO,
    userDAO: UserDAO,
    datasetDAO: DatasetDAO,
    datasetService: DatasetService,
    annotationService: AnnotationService,
    annotationMutexService: AnnotationMutexService,
    annotationIdReservationService: AnnotationReservedIdsService,
    userService: UserService,
    teamService: TeamService,
    accessChangeEmailService: AccessChangeEmailService,
    projectDAO: ProjectDAO,
    teamDAO: TeamDAO,
    timeSpanService: TimeSpanService,
    annotationMerger: AnnotationMerger,
    tracingStoreService: TracingStoreService,
    provider: AnnotationInformationProvider,
    annotationRestrictionDefaults: AnnotationRestrictionDefaults,
    taskService: TaskService,
    analyticsService: AnalyticsService,
    slackNotificationService: SlackNotificationService,
    mailchimpClient: MailchimpClient,
    conf: WkConf,
    sil: Silhouette[WkEnv]
)(implicit ec: ExecutionContext, bodyParsers: PlayBodyParsers)
    extends Controller
    with UserAwareRequestLogging {

  private val taskReopenAllowed = conf.Features.taskReopenAllowed + (10 seconds)

  // Note: this limit should match MAX_ID_BLOCK_SIZE in the frontend constants.
  private val maxIdBlockSize = 1000

  def info( // Type of the annotation, one of Task, Explorational, CompoundTask, CompoundProject, CompoundTaskType
      typ: String,
      // For Task and Explorational annotations, id is an annotation id. For CompoundTask, id is a task id. For CompoundProject, id is a project id. For CompoundTaskType, id is a task type id
      id: ObjectId,
      // Timestamp in milliseconds (time at which the request is sent)
      timestamp: Option[Long]
  ): Action[AnyContent] = sil.UserAwareAction.fox { implicit request =>
    log() {
      val notFoundMessage =
        if (request.identity.isEmpty) Msg.Annotation.notFoundConsiderLogin else Msg.Annotation.notFound
      for {
        annotation <- provider.provideAnnotation(typ, id, request.identity) ?~> notFoundMessage ~> NOT_FOUND
        _ <- Fox.fromBool(annotation.state != Cancelled) ?~> Msg.Annotation.cancelled
        restrictions <- provider.restrictionsFor(typ, id) ?~> Msg.Annotation.Restrictions.notFound ~> NOT_FOUND
        _ <- Fox.assertTrue(restrictions.allowAccess(request.identity)) ?~> Msg.notAllowed ~> FORBIDDEN
        typedTyp <- AnnotationType.fromString(typ).toFox ?~> Msg.Annotation.invalidType(typ) ~> NOT_FOUND
        js <- annotationService.publicWrites(
          annotation,
          request.identity,
          Some(restrictions)
        ) ?~> Msg.Annotation.publicWritesFailed
        _ <- Fox.runOptional(request.identity) { user =>
          Fox.runOptional(timestamp) { timestampDefined =>
            if (typedTyp == AnnotationType.Task || typedTyp == AnnotationType.Explorational) {
              timeSpanService.logUserInteractionIfTheyArePotentialContributor(
                Instant(timestampDefined),
                user,
                annotation
              ) // log time when a user starts working
            } else Fox.successful(())
          }
        }
        _ = Fox.runOptional(request.identity)(user => userDAO.updateLastActivity(user._id))
        _ = request.identity.foreach { user =>
          analyticsService.track(OpenAnnotationEvent(user, annotation))
        }
      } yield Ok(js)
    }
  }

  def infoWithoutType(
      id: ObjectId,
      // Timestamp in milliseconds (time at which the request is sent)
      timestamp: Option[Long]
  ): Action[AnyContent] = sil.UserAwareAction.fox { implicit request =>
    log() {
      for {
        annotation <- provider.provideAnnotation(id, request.identity) ?~> Msg.Annotation.notFound ~> NOT_FOUND
        result <- Fox.fromFuture(info(annotation.typ.toString, id, timestamp)(request))
      } yield result

    }
  }

  def merge(
      typ: String,
      id: ObjectId,
      mergedTyp: String,
      mergedId: ObjectId,
      remapSegmentIds: Option[Boolean]
  ): Action[AnyContent] =
    sil.SecuredAction.fox { implicit request =>
      for {
        annotationA <- provider.provideAnnotation(typ, id, request.identity) ?~> Msg.Annotation.notFound ~> NOT_FOUND
        annotationB <- provider.provideAnnotation(
          mergedTyp,
          mergedId,
          request.identity
        ) ?~> Msg.Annotation.notFound ~> NOT_FOUND
        mergedAnnotation <- annotationMerger.mergeTwo(
          annotationA,
          annotationB,
          request.identity,
          remapSegmentIds.getOrElse(true)
        ) ?~> Msg.Annotation.Merge.failed
        restrictions = annotationRestrictionDefaults.defaultsFor(mergedAnnotation)
        _ <- Fox.assertTrue(
          restrictions.allowAccess(request.identity)
        ) ?~> Msg.Annotation.Merge.noAccessOnMerged ~> FORBIDDEN
        _ <- annotationDAO.insertOne(mergedAnnotation)
        js <- annotationService.publicWrites(
          mergedAnnotation,
          Some(request.identity),
          Some(restrictions)
        ) ?~> Msg.Annotation.publicWritesFailed
      } yield JsonOk(js, Msg.Annotation.Merge.success)
    }

  def mergeWithoutType(
      id: ObjectId,
      mergedTyp: String,
      mergedId: ObjectId,
      remapSegmentIds: Option[Boolean]
  ): Action[AnyContent] =
    sil.SecuredAction.fox { implicit request =>
      for {
        annotation <- provider.provideAnnotation(id, request.identity) ?~> Msg.Annotation.notFound ~> NOT_FOUND
        result <- Fox.fromFuture(merge(annotation.typ.toString, id, mergedTyp, mergedId, remapSegmentIds)(request))
      } yield result
    }

  def reset(typ: String, id: ObjectId): Action[AnyContent] = sil.SecuredAction.fox { implicit request =>
    for {
      annotation <- provider.provideAnnotation(typ, id, request.identity) ?~> Msg.Annotation.notFound ~> NOT_FOUND
      owner <- userService.findOneCached(annotation._user)(using GlobalAccessContext)
      _ <- Fox.assertTrue(userService.isTeamManagerOrAdminOf(request.identity, owner._organization, annotation._task))
      _ <- annotationService.resetToBase(annotation) ?~> Msg.Annotation.Reset.failed
      updated <- provider.provideAnnotation(typ, id, request.identity)
      json <- annotationService.publicWrites(updated, Some(request.identity))
    } yield JsonOk(json, Msg.Annotation.Reset.success)
  }

  def reopen(typ: String, id: ObjectId): Action[AnyContent] = sil.SecuredAction.fox { implicit request =>
    def isReopenAllowed(user: User, annotation: Annotation) =
      for {
        owner <- userService.findOneCached(annotation._user)(using GlobalAccessContext)
        isAdminOrTeamManager <- userService.isTeamManagerOrAdminOf(user, owner._organization, annotation._task)
        _ <- Fox.fromBool(annotation.state == AnnotationState.Finished) ?~> Msg.Annotation.Reopen.notFinished
        _ <- Fox.fromBool(isAdminOrTeamManager || annotation._user == user._id) ?~> Msg.Annotation.Reopen.notAllowed
        _ <- Fox.fromBool(
          isAdminOrTeamManager || !(annotation.modified + taskReopenAllowed).isPast
        ) ?~> Msg.Annotation.Reopen.tooLate(conf.Features.taskReopenAllowed)
      } yield ()

    for {
      annotation <- provider.provideAnnotation(typ, id, request.identity)
      _ <- isReopenAllowed(request.identity, annotation) ?~> Msg.Annotation.Reopen.failed
      _ = logger.info(
        s"Reopening annotation $id, new state will be ${AnnotationState.Active.toString}, access context: ${request.identity.toStringAnonymous}"
      )
      _ <- annotationDAO.updateState(annotation._id, AnnotationState.Active) ?~> Msg.Annotation.Reopen.updateStateFailed
      _ <- Fox.runOptional(annotation._task)(taskService.clearCompoundCache)
      updatedAnnotation <- provider.provideAnnotation(typ, id, request.identity) ~> NOT_FOUND
      json <- annotationService.publicWrites(
        updatedAnnotation,
        Some(request.identity)
      ) ?~> Msg.Annotation.publicWritesFailed
    } yield JsonOk(json, Msg.Annotation.Reopen.success)
  }

  def editLockedState(typ: String, id: ObjectId, isLockedByOwner: Boolean): Action[AnyContent] =
    sil.SecuredAction.fox { implicit request =>
      for {
        annotation <- provider.provideAnnotation(typ, id, request.identity)
        _ <- Fox.fromBool(annotation._user == request.identity._id) ?~> Msg.Annotation.Lock.notAllowed
        _ <- Fox.fromBool(annotation.typ == AnnotationType.Explorational) ?~> Msg.Annotation.Lock.explorationalsOnly
        _ = logger.info(
          s"Locking annotation $id, new locked state will be ${isLockedByOwner.toString}, access context: ${request.identity.toStringAnonymous}"
        )
        _ <- annotationDAO.updateLockedState(annotation._id, isLockedByOwner) ?~> Msg.Annotation.Lock.failed
        updatedAnnotation <- provider.provideAnnotation(typ, id, request.identity) ~> NOT_FOUND
        json <- annotationService.publicWrites(
          updatedAnnotation,
          Some(request.identity)
        ) ?~> Msg.Annotation.publicWritesFailed
      } yield JsonOk(json, Msg.Annotation.Lock.success)
    }

  def createExplorational(datasetId: ObjectId): Action[List[AnnotationLayerParameters]] =
    sil.SecuredAction.fox(validateJson[List[AnnotationLayerParameters]]) { implicit request =>
      for {
        dataset <- datasetDAO.findOne(datasetId) ?~> Msg.Dataset.notFound(datasetId) ~> NOT_FOUND
        annotation <- annotationService.createExplorationalFor(
          request.identity,
          dataset,
          request.body
        ) ?~> Msg.Annotation.createFailed
        _ = analyticsService.track(CreateAnnotationEvent(request.identity: User, annotation: Annotation))
        _ = mailchimpClient.tagUser(request.identity, MailchimpTag.HasAnnotated)
        json <- annotationService.publicWrites(annotation, Some(request.identity)) ?~> Msg.Annotation.publicWritesFailed
      } yield JsonOk(json)
    }

  def createLayerRegistration(datasetId: ObjectId): Action[AnnotationLayerRegistration] =
    sil.SecuredAction.fox(validateJson[AnnotationLayerRegistration]) { implicit request =>
      for {
        dataset <- datasetDAO.findOne(datasetId) ?~> Msg.Dataset.notFound(datasetId) ~> NOT_FOUND
        annotation <- annotationService.createLayerRegistrationAnnotationFor(
          request.identity,
          dataset,
          request.body
        ) ?~> Msg.Annotation.LayerRegistration.createFailed
        _ = analyticsService.track(CreateAnnotationEvent(request.identity: User, annotation: Annotation))
        json <- annotationService.publicWrites(annotation, Some(request.identity)) ?~> Msg.Annotation.publicWritesFailed
      } yield JsonOk(json)
    }

  def listLayerRegistrations(datasetId: ObjectId): Action[AnyContent] =
    sil.SecuredAction.fox { implicit request =>
      for {
        _ <- datasetDAO.findOne(datasetId) ?~> Msg.Dataset.notFound(datasetId) ~> NOT_FOUND
        annotationInfos <- annotationDAO.findAllListableExplorationals(
          isFinished = None,
          forUser = None,
          filterOwnedOrShared = true,
          datasetId = Some(datasetId),
          limit = annotationService.DefaultAnnotationListLimit,
          onlyLayerRegistrations = true
        ) ?~> Msg.Annotation.LayerRegistration.listFailed
      } yield Ok(Json.toJson(annotationInfos.map(annotationService.writeCompactInfo)))
    }

  def getSandbox(datasetId: ObjectId, typ: String, sharingToken: Option[String]): Action[AnyContent] =
    sil.UserAwareAction.fox { implicit request =>
      val ctx = URLSharing.fallbackTokenAccessContext(
        sharingToken
      ) // users with dataset sharing token may also get a sandbox annotation
      for {
        dataset <- datasetDAO.findOne(datasetId)(using ctx) ?~> Msg.Dataset.notFound(datasetId) ~> NOT_FOUND
        tracingType <- TracingType.fromString(typ).toFox
        _ <- Fox.fromBool(tracingType == TracingType.skeleton) ?~> Msg.Annotation.sandboxSkeletonOnly
        annotation = Annotation(
          ObjectId.dummyId,
          dataset._id,
          None,
          ObjectId.dummyId,
          List(
            AnnotationLayer(
              TracingId.dummy,
              AnnotationLayerType.Skeleton,
              AnnotationLayer.defaultSkeletonLayerName,
              AnnotationLayerStatistics.unknown
            )
          )
        )
        json <- annotationService.publicWrites(annotation, request.identity) ?~> Msg.Annotation.publicWritesFailed
      } yield JsonOk(json)
    }

  private def finishAnnotation(typ: String, id: ObjectId, issuingUser: User, timestamp: Instant)(using
      ctx: DBAccessContext
  ): Fox[(Annotation, String)] =
    for {
      annotation <- provider.provideAnnotation(typ, id, issuingUser) ~> NOT_FOUND
      restrictions <- provider.restrictionsFor(typ, id) ?~> Msg.Annotation.Restrictions.notFound ~> NOT_FOUND
      message <- annotationService.finish(annotation, issuingUser, restrictions) ?~> Msg.Annotation.finishFailed
      updated <- provider.provideAnnotation(typ, id, issuingUser)
      _ <- timeSpanService.logUserInteractionIfTheyArePotentialContributor(
        timestamp,
        issuingUser,
        annotation
      ) // log time on tracing end
    } yield (updated, message)

  def finish(typ: String, id: ObjectId, timestamp: Long): Action[AnyContent] = sil.SecuredAction.fox {
    implicit request =>
      log() {
        for {
          (updated, message) <- finishAnnotation(
            typ,
            id,
            request.identity,
            Instant(timestamp)
          ) ?~> Msg.Annotation.finishFailed
          restrictions <- provider.restrictionsFor(typ, id)
          json <- annotationService.publicWrites(updated, Some(request.identity), Some(restrictions))
        } yield JsonOk(json, message)
      }
  }

  def finishAll(typ: String, timestamp: Long): Action[FinishAllParameters] =
    sil.SecuredAction.fox(validateJson[FinishAllParameters]) { implicit request =>
      log() {
        for {
          _ <- Fox.serialCombined(request.body.annotations) { annotationId =>
            finishAnnotation(typ, annotationId, request.identity, Instant(timestamp))
          }
        } yield JsonOk(Msg.Annotation.allFinished)
      }
    }

  def editAnnotation(typ: String, id: ObjectId): Action[EditAnnotationParameters] =
    sil.SecuredAction.fox(validateJson[EditAnnotationParameters]) { implicit request =>
      for {
        annotation <- provider.provideAnnotation(typ, id, request.identity) ~> NOT_FOUND
        restrictions <- provider.restrictionsFor(typ, id) ?~> Msg.Annotation.Restrictions.notFound ~> NOT_FOUND
        _ <- Fox.assertTrue(restrictions.allowUpdate(request.identity)) ?~> Msg.Annotation.Edit.notAllowed ~> FORBIDDEN
        _ <- Fox.runIf(request.body.visibility.contains(AnnotationVisibility.Private)) {
          annotationService.updateTeamsForSharedAnnotation(annotation._id, List.empty)
        }
        _ <- Fox.runOptional(request.body.name)(
          annotationDAO.updateName(annotation._id, _)
        ) ?~> Msg.Annotation.Edit.failed
        _ <- Fox.runOptional(request.body.visibility)(
          annotationDAO.updateVisibility(annotation._id, _)
        ) ?~> Msg.Annotation.Edit.failed
        _ <- Fox.runOptional(request.body.tags)(
          annotationDAO.updateTags(annotation._id, _)
        ) ?~> Msg.Annotation.Edit.failed
        _ <- Fox.runOptional(request.body.viewConfiguration)(vc =>
          annotationDAO.updateViewConfiguration(annotation._id, request.identity._id, vc)
        ) ?~> Msg.Annotation.Edit.failed
      } yield JsonOk(Msg.Annotation.Edit.success)
    }

  def annotationsForTask(taskId: ObjectId): Action[AnyContent] =
    sil.SecuredAction.fox { implicit request =>
      for {
        task <- taskDAO.findOne(taskId) ?~> Msg.Task.notFound(taskId) ~> NOT_FOUND
        project <- projectDAO.findOne(task._project)
        _ <- Fox.assertTrue(userService.isTeamManagerOrAdminOf(request.identity, project._team))
        annotations <- annotationService.annotationsFor(task._id) ?~> Msg.Task.findAnnotationsFailed
        jsons <- Fox.serialCombined(annotations)(a => annotationService.publicWrites(a, Some(request.identity)))
      } yield Ok(JsArray(jsons))
    }

  def cancel(typ: String, id: ObjectId): Action[AnyContent] = sil.SecuredAction.fox { implicit request =>
    def tryToCancel(annotation: Annotation) =
      (annotation._task, annotation.typ) match {
        case (Some(taskId), AnnotationType.Task) =>
          logger.info(
            s"Canceling task annotation $id, new state will be ${AnnotationState.Cancelled}, access context: ${request.identity.toStringAnonymous}"
          )
          for {
            _ <- Fox.runIf(annotation.state == AnnotationState.Finished)(taskService.clearCompoundCache(taskId))
            _ <- annotationDAO.updateState(annotation._id, Cancelled)
          } yield JsonOk(Msg.Task.cancelSuccess)
        case _ =>
          Fox.successful(JsonOk(Msg.Annotation.finished))
      }

    for {
      annotation <- provider.provideAnnotation(typ, id, request.identity) ~> NOT_FOUND
      owner <- userService.findOneCached(annotation._user)(using GlobalAccessContext)
      _ <- Fox.assertTrue(userService.isTeamManagerOrAdminOf(request.identity, owner._organization, annotation._task))
      result <- tryToCancel(annotation)
    } yield result
  }

  def cancelWithoutType(id: ObjectId): Action[AnyContent] = sil.SecuredAction.fox { implicit request =>
    for {
      annotation <- provider.provideAnnotation(id, request.identity) ~> NOT_FOUND
      result <- Fox.fromFuture(cancel(annotation.typ.toString, id)(request))
    } yield result
  }

  def transfer(typ: String, id: ObjectId): Action[TransferAnnotationParameters] =
    sil.SecuredAction.fox(validateJson[TransferAnnotationParameters]) { implicit request =>
      for {
        restrictions <- provider.restrictionsFor(typ, id) ?~> Msg.Annotation.Restrictions.notFound ~> NOT_FOUND
        _ <- Fox.assertTrue(restrictions.allowFinish(request.identity)) ?~> Msg.notAllowed ~> FORBIDDEN
        _ <- userService.findOneCached(request.body.userId) ?~> Msg.User.notFound(request.body.userId)
        updated <- annotationService.transferAnnotationToUser(typ, id, request.body.userId, request.identity)
        _ = accessChangeEmailService.sendAnnotationTransferredEmail(updated, request.identity)
        json <- annotationService.publicWrites(updated, Some(request.identity), Some(restrictions))
      } yield JsonOk(json)
    }

  def duplicate(typ: String, id: ObjectId): Action[AnyContent] = sil.SecuredAction.fox { implicit request =>
    for {
      annotation <- provider.provideAnnotation(typ, id, request.identity) ~> NOT_FOUND
      restrictions <- provider.restrictionsFor(typ, id) ?~> Msg.Annotation.Restrictions.notFound ~> NOT_FOUND
      _ <- Fox.assertTrue(restrictions.allowAccess(request.identity)) ?~> Msg.notAllowed ~> FORBIDDEN
      newAnnotation <- duplicateAnnotation(annotation, request.identity) ?~> Msg.Annotation.duplicateFailed
      json <- annotationService.publicWrites(
        newAnnotation,
        Some(request.identity),
        Some(restrictions)
      ) ?~> Msg.Annotation.publicWritesFailed
    } yield JsonOk(json)
  }

  // Note that this lists both the user’s own explorationals and those shared with the user’s teams

  def listExplorationals(
      isFinished: Option[Boolean],
      limit: Option[Int],
      pageNumber: Option[Int] = None,
      includeTotalCount: Option[Boolean] = None,
      datasetId: Option[ObjectId] = None
  ): Action[AnyContent] =
    sil.SecuredAction.fox { implicit request =>
      for {
        annotationInfos <- annotationDAO.findAllListableExplorationals(
          isFinished,
          None,
          filterOwnedOrShared = true,
          datasetId,
          limit.getOrElse(annotationService.DefaultAnnotationListLimit),
          pageNumber.getOrElse(0)
        )
        annotationCount <- Fox.runIf(includeTotalCount.getOrElse(false))(
          annotationDAO.countAllListableExplorationals(isFinished, datasetId)
        ) ?~> Msg.Annotation.countListableFailed
        annotationInfosJsons = annotationInfos.map(annotationService.writeCompactInfo)
        _ = userDAO.updateLastActivity(request.identity._id)(using GlobalAccessContext)
      } yield {
        val result = Ok(Json.toJson(annotationInfosJsons))
        annotationCount match {
          case Some(count) => result.withHeaders("X-Total-Count" -> count.toString)
          case None        => result
        }
      }

    }

  def getSharedTeams(typ: String, id: ObjectId): Action[AnyContent] = sil.SecuredAction.fox { implicit request =>
    for {
      annotation <- provider.provideAnnotation(typ, id, request.identity)
      _ <- Fox.fromBool(annotation._user == request.identity._id) ?~> Msg.notAllowed ~> FORBIDDEN
      teams <- teamDAO.findSharedTeamsForAnnotation(annotation._id)
      json <- Fox.serialCombined(teams)(teamService.publicWrites(_))
    } yield Ok(Json.toJson(json))
  }

  def updateSharedTeams(typ: String, id: ObjectId): Action[List[String]] =
    sil.SecuredAction.fox(validateJson[List[String]]) { implicit request =>
      for {
        annotation <- provider.provideAnnotation(typ, id, request.identity)
        _ <- Fox.fromBool(
          annotation._user == request.identity._id && annotation.visibility != AnnotationVisibility.Private
        ) ?~> Msg.notAllowed ~> FORBIDDEN
        teamIdsValidated <- Fox.serialCombined(request.body)(ObjectId.fromString)
        _ <- Fox.serialCombined(teamIdsValidated)(teamDAO.findOne(_)) ?~> Msg.Annotation.Edit.accessingTeamFailed
        oldTeams <- teamDAO.findSharedTeamsForAnnotation(annotation._id)
        _ <- accessChangeEmailService.updateAnnotationTeamsAndSendEmails(
          annotation,
          oldTeams.map(_._id),
          teamIdsValidated,
          request.identity
        )(annotationService.updateTeamsForSharedAnnotation(annotation._id, teamIdsValidated))
      } yield Ok(Json.toJson(teamIdsValidated))
    }

  def updateCollaborationMode(typ: String, id: ObjectId, collaborationMode: String): Action[AnyContent] =
    sil.SecuredAction.fox { implicit request =>
      for {
        annotation <- provider.provideAnnotation(typ, id, request.identity)
        _ <- Fox.fromBool(
          annotation.typ == AnnotationType.Explorational || annotation.typ == AnnotationType.Task
        ) ?~> Msg.Annotation.CollaborationMode.onlyExplorationalOrTask
        _ <- Fox.fromBool(annotation._user == request.identity._id) ?~> Msg.notAllowed ~> FORBIDDEN
        collaborationModeValidated <- CollaborationMode.fromString(collaborationMode).toFox
        _ <- annotationDAO.updateCollaborationMode(annotation._id, collaborationModeValidated)
        // Reset the id counters whenever Concurrent mode is entered or left. Resetting when entering is needed,
        // because a reservation request that passed its mode check just before Concurrent mode was left can still
        // create a counter afterwards.
        _ <- Fox.runIf(
          annotation.collaborationMode != collaborationModeValidated &&
            (annotation.collaborationMode == CollaborationMode.Concurrent || collaborationModeValidated == CollaborationMode.Concurrent)
        ) {
          annotationIdReservationService.releaseAllForAnnotation(id)
        }
      } yield Ok
    }

  private def duplicateAnnotation(annotation: Annotation, user: User): Fox[Annotation] =
    for {
      // GlobalAccessContext is allowed here because the user was already allowed to see the annotation
      dataset <- datasetDAO.findOne(annotation._dataset)(using GlobalAccessContext) ?~> Msg.Dataset
        .notFoundForAnnotation(annotation._dataset, annotation._id) ~> NOT_FOUND
      _ <- Fox.fromBool(dataset.isUsable) ?~> Msg.Dataset.notUsable(dataset._id)
      dataSource <-
        if (annotation._task.isDefined)
          datasetService.usableDataSourceFor(dataset).map(Some(_))
        else Fox.successful(None)
      tracingStoreClient <- tracingStoreService.clientFor(dataset)
      newAnnotationId = ObjectId.generate
      newAnnotationProto <- tracingStoreClient.duplicateAnnotation(
        annotation._id,
        newAnnotationId,
        annotation._user,
        user._id,
        version = None,
        isFromTask = annotation._task.isDefined,
        datasetBoundingBox = dataSource.map(_.boundingBox)
      )
      newAnnotationLayers = newAnnotationProto.annotationLayers.map(AnnotationLayer.fromProto)
      // A copy of a layer registration stays a layer registration.
      layerRegistration <- annotationLayerRegistrationDAO.findOneForAnnotation(annotation._id)
      clonedAnnotation = annotationService.createFrom(
        user,
        dataset,
        newAnnotationLayers,
        AnnotationType.Explorational,
        layerRegistration.map(_.defaultAnnotationName(dataset.name)),
        annotation.description,
        newAnnotationId
      )
      _ <- annotationDAO.insertOne(clonedAnnotation, layerRegistration)
    } yield clonedAnnotation

  def tryAcquiringAnnotationMutex(id: ObjectId, sessionId: String): Action[AnyContent] =
    sil.SecuredAction.fox { implicit request =>
      logTime(slackNotificationService.noticeSlowRequest, durationThreshold = 1 second) {
        for {
          annotation <- provider.provideAnnotation(id, request.identity) ~> NOT_FOUND
          _ <- Fox.fromBool(
            annotation.collaborationMode == CollaborationMode.Concurrent || annotation.collaborationMode == CollaborationMode.Exclusive
          ) ?~> Msg.notAllowed ~> FORBIDDEN
          restrictions <- provider.restrictionsFor(
            AnnotationIdentifier(annotation.typ, id)
          ) ?~> Msg.Annotation.Restrictions.notFound ~> NOT_FOUND
          _ <- Fox.assertTrue(restrictions.allowUpdate(request.identity)) ?~> Msg.notAllowed ~> FORBIDDEN
          mutexResult <- annotationMutexService.tryAcquiringAnnotationMutex(
            annotation._id,
            request.identity._id,
            sessionId
          ) ?~> Msg.Annotation.Mutex.acquireFailed
          _ =
            if (mutexResult.canEdit)
              logger.info(
                s"User ${request.identity._id} with session id $sessionId acquired mutex for annotation ${annotation._id}."
              )
            else
              logger.info(
                s"User ${request.identity._id} with session id $sessionId tried to acquire mutex for annotation ${annotation._id} but was rejected. ${mutexResult.blockedByUser
                    .map(_.toString)
                    .getOrElse("")} is currently having the mutex."
              )
          resultJson <- annotationMutexService.publicWrites(mutexResult)
        } yield Ok(resultJson)
      }
    }

  def releaseMutex(id: ObjectId, sessionId: String): Action[AnyContent] = sil.SecuredAction.fox { implicit request =>
    logTime(slackNotificationService.noticeSlowRequest, durationThreshold = 1 second) {
      for {
        _ <- annotationMutexService.release(id, request.identity._id, sessionId) ?~> Msg.Annotation.Mutex.releaseFailed
        _ = logger.info(s"User ${request.identity._id} with session id $sessionId released mutex for $id.")
      } yield Ok
    }
  }

  def reserveIdBlock(id: ObjectId): Action[ReserveIdBlockParameters] =
    sil.SecuredAction.fox(validateJson[ReserveIdBlockParameters]) { implicit request =>
      logTime(slackNotificationService.noticeSlowRequest, durationThreshold = 1 second) {
        for {
          annotation <- provider.provideAnnotation(id, request.identity) ~> NOT_FOUND
          restrictions <- provider.restrictionsFor(
            AnnotationIdentifier(annotation.typ, id)
          ) ?~> Msg.Annotation.Restrictions.notFound ~> NOT_FOUND
          _ <- Fox.assertTrue(restrictions.allowUpdate(request.identity)) ?~> Msg.notAllowed ~> FORBIDDEN
          // In other modes, the frontend creates ids locally. A counter created now would not know about those ids.
          _ <- Fox.fromBool(
            annotation.collaborationMode == CollaborationMode.Concurrent
          ) ?~> Msg.Annotation.reserveIdsOnlyInConcurrentMode ~> CONFLICT
          _ <- Fox.fromBool(request.body.count > 0) ?~> Msg.Annotation.reserveTooFewIds
          _ <- Fox.fromBool(request.body.count <= maxIdBlockSize) ?~> Msg.Annotation.reserveTooManyIds(maxIdBlockSize)
          _ <- annotationIdReservationService.assertTracingIdFitsDomain(request.body.tracingId, request.body.domain)
          block <- annotationIdReservationService.reserveBlock(
            id,
            request.body.tracingId,
            request.body.domain,
            request.body.count
          )
        } yield Ok(Json.toJson(block))
      }
    }

  // Called via navigator.sendBeacon when a client leaves the annotation.
  def releaseUnusedIds(id: ObjectId): Action[ReleaseUnusedIdsParameters] =
    sil.SecuredAction.fox(validateJson[ReleaseUnusedIdsParameters]) { implicit request =>
      logTime(slackNotificationService.noticeSlowRequest, durationThreshold = 1 second) {
        for {
          annotation <- provider.provideAnnotation(id, request.identity) ~> NOT_FOUND
          restrictions <- provider.restrictionsFor(
            AnnotationIdentifier(annotation.typ, id)
          ) ?~> Msg.Annotation.Restrictions.notFound ~> NOT_FOUND
          _ <- Fox.assertTrue(restrictions.allowUpdate(request.identity)) ?~> Msg.notAllowed ~> FORBIDDEN
          _ <- Fox.serialCombined(request.body.ranges) { range =>
            for {
              _ <- annotationIdReservationService.assertTracingIdFitsDomain(range.tracingId, range.domain)
              _ <- annotationIdReservationService.releaseUnusedIds(
                id,
                range.tracingId,
                range.domain,
                range.firstUnusedId,
                range.lastUnusedId,
                range.reservationId
              )
            } yield ()
          }
        } yield Ok
      }
    }

}
