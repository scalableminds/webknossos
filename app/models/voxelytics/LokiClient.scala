package models.voxelytics

import com.scalableminds.util.Msg
import com.scalableminds.util.mvc.MimeTypes
import com.scalableminds.util.time.Instant
import com.scalableminds.util.tools.Fox
import com.scalableminds.util.tools.Fox.toFox
import com.scalableminds.webknossos.datastore.rpc.{RPC, RPCRequest}
import com.typesafe.scalalogging.LazyLogging
import models.voxelytics.VoxelyticsLogLevel.VoxelyticsLogLevel
import com.scalableminds.util.box.Box.tryo
import com.scalableminds.util.box.{Failure, Full}
import org.apache.pekko.actor.ActorSystem
import org.apache.pekko.pattern.after
import play.api.http.{HeaderNames, Status}
import play.api.libs.json.{JsArray, JsObject, JsValue, Json}
import utils.WkConf

import javax.inject.Inject
import scala.concurrent.duration.*
import scala.concurrent.{ExecutionContext, Future, TimeoutException}
import scala.math.Ordering.Implicits.infixOrderingOps

object LokiClient {
  private val LOG_TIME_BATCH_INTERVAL = 1 days
  private val LOG_ENTRY_QUERY_BATCH_SIZE = 5000

  // Pages backwards from endTime to startTime. queryFn gets the start time, end time and limit of a batch and must
  // return the latest matching entries in ascending order.
  // Fails if there are still batches left to query at the deadline, so that incomplete logs are not mistaken for
  // complete ones.
  def queryBatched(startTime: Instant, endTime: Instant, limit: Option[Int], deadline: Instant)(
      queryFn: (Instant, Instant, Int) => Fox[List[JsValue]]
  )(implicit ec: ExecutionContext): Fox[List[JsValue]] = {
    val batchStartTime = startTime.max(endTime - LOG_TIME_BATCH_INTERVAL)
    val batchLimit = limit.getOrElse(LOG_ENTRY_QUERY_BATCH_SIZE).min(LOG_ENTRY_QUERY_BATCH_SIZE)

    if (batchLimit > 0) {
      for {
        _ <- Fox.fromBool(!deadline.isPast) ?~> Msg.Voxelytics.logQueryTimedOut ~> Status.GATEWAY_TIMEOUT
        batch <- queryFn(batchStartTime, endTime, batchLimit)
        nextEndTime <- batch.headOption match {
          case Some(oldestEntry) => tryo(Instant((oldestEntry \ "timestamp").as[Long])).toFox
          case None              => Fox.successful(batchStartTime)
        }
        // Loki treats the end time as exclusive, except if it equals the start time. Continuing with an empty time range
        // would thus return an entry that is exactly at startTime over and over again.
        olderEntries <-
          if (nextEndTime > startTime)
            queryBatched(startTime, nextEndTime, limit.map(_ - batch.length), deadline)(queryFn)
          else
            Fox.successful(List())
      } yield olderEntries ++ batch
    } else Fox.successful(List())
  }
}

class LokiClient @Inject() (wkConf: WkConf, rpc: RPC, val actorSystem: ActorSystem)(implicit ec: ExecutionContext)
    extends LazyLogging
    with MimeTypes {

  private lazy val conf = wkConf.Voxelytics.Loki
  private lazy val enabled = wkConf.Features.voxelyticsEnabled && conf.uri.nonEmpty

  private def withAuth(request: RPCRequest): RPCRequest = {
    val withTenant = if (conf.tenant.nonEmpty) request.addHttpHeader("X-Scope-OrgID", conf.tenant) else request
    if (conf.user.nonEmpty || conf.password.nonEmpty) withTenant.withBasicAuth(conf.user, conf.password) else withTenant
  }

  private val POLLING_INTERVAL = 1 second
  private val LOG_ENTRY_INSERT_BATCH_SIZE = 1000

  private lazy val serverStartupFox: Fox[Unit] =
    for {
      _ <- Fox.fromBool(enabled) ?~> "Loki is not enabled."
      _ = logger.info("Waiting for Loki to become available.")
      _ <- pollUntilServerStartedUp(Instant.in(conf.startupTimeout)) ~> 500
    } yield ()

  private def pollUntilServerStartedUp(until: Instant): Fox[Unit] = {
    def waitAndRecurse(until: Instant): Fox[Unit] =
      for {
        _ <- Fox.fromFuture(after(POLLING_INTERVAL, using = actorSystem.scheduler)(Future.successful(())))
        _ <- Fox.fromBool(!until.isPast) ?~> s"Loki did not become ready within ${conf.startupTimeout}."
        _ <- pollUntilServerStartedUp(until)
      } yield ()

    for {
      responseBox <- Fox.fromFuture(withAuth(rpc(s"${conf.uri}/ready")).request.withMethod("GET").execute()).shiftBox
      isServerAvailable <- responseBox match {
        case Full(response) if Status.isSuccessful(response.status) =>
          Fox.successful(true)
        case Full(response) if response.status >= 500 && response.status < 600 =>
          logger.info(s"Loki status: ${response.status}")
          Fox.successful(false)
        case Failure(_, Full(e: java.net.ConnectException), _) =>
          logger.info(s"Loki connection exception: $e")
          Fox.successful(false)
        case Failure(_, Full(e), _) =>
          Fox.failure("Unexpected error while trying to connect to Loki.", Full(e))
        case _ =>
          Fox.failure("Unexpected error while trying to connect to Loki.")
      }
      _ <-
        if (!isServerAvailable) {
          waitAndRecurse(until)
        } else {
          logger.info("Loki is available.")
          Fox.successful(())
        }
    } yield ()
  }

  def queryLogsBatched(
      runName: String,
      organizationId: String,
      taskName: Option[String],
      minLevel: VoxelyticsLogLevel = VoxelyticsLogLevel.INFO,
      startTime: Instant,
      endTime: Instant,
      limit: Option[Int]
  ): Fox[List[JsValue]] =
    LokiClient.queryBatched(startTime, endTime, limit, deadline = Instant.in(conf.batchedQueryTimeout))(
      queryLogs(runName, organizationId, taskName, minLevel, _, _, _)
    )

  private def logQLString(value: String): String =
    "\"" + value
      .replace("\\", "\\\\")
      .replace("\"", "\\\"")
      .replace("\n", "\\n")
      .replace("\r", "\\r")
      .replace("\t", "\\t") + "\""

  // Replaces the failure instead of chaining it, because the original message contains the Loki URL and a stack trace.
  // RPCRequest already logs it.
  private def withQueryTimeoutMessage[T](result: Fox[T]): Fox[T] =
    Fox.fromFutureBox(result.futureBox.map {
      case Failure(_, Full(_: TimeoutException), _) =>
        Failure(Msg.Voxelytics.logQueryTimedOut) ~> Status.GATEWAY_TIMEOUT
      case other => other
    })

  private def queryLogs(
      runName: String,
      organizationId: String,
      taskName: Option[String],
      minLevel: VoxelyticsLogLevel,
      startTime: Instant,
      endTime: Instant,
      limit: Int
  ): Fox[List[JsValue]] =
    if (limit > 0) {
      val levels = VoxelyticsLogLevel.sortedValues.drop(VoxelyticsLogLevel.sortedValues.indexOf(minLevel))

      val logQLFilter = List(
        taskName.map(t => s"vx_task_name=${logQLString(t)}"),
        Some(s"""level=~"(${levels.mkString("|")})"""")
      ).flatten.mkString(" | ")
      val logQL =
        s"{vx_run_name=${logQLString(runName)},wk_org=${logQLString(organizationId)},wk_url=${logQLString(wkConf.Http.uri)}} | json vx_task_name,level | $logQLFilter"

      val queryString =
        List(
          "query" -> logQL,
          "start" -> startTime.toString,
          "end" -> endTime.toString,
          "limit" -> limit.toString,
          "direction" -> "backward"
        ).map(keyValueTuple => s"${keyValueTuple._1}=${java.net.URLEncoder.encode(keyValueTuple._2, "UTF-8")}")
          .mkString("&")
      for {
        _ <- serverStartupFox
        res <- withQueryTimeoutMessage(
          withAuth(rpc(s"${conf.uri}/loki/api/v1/query_range?$queryString"))
            .withTimeout(conf.queryTimeout)
            .silent
            .getWithJsonResponse[JsValue]
        )
        logEntries <- tryo(
          (res \ "data" \ "result")
            .as[List[JsValue]]
            .flatMap(stream =>
              (stream \ "values")
                .as[List[(String, String)]]
                .map(value =>
                  Json.parse(value._2).as[JsObject] ++ (stream \ "stream").as[JsObject] ++ Json
                    .obj("timestamp" -> Instant.fromNanosecondsString(value._1))
                )
            )
            .sortBy(entry => (entry \ "timestamp").as[Long])
        ).toFox
      } yield logEntries
    } else Fox.successful(List())

  def bulkInsertBatched(logEntries: List[JsValue], organizationId: String)(implicit ec: ExecutionContext): Fox[Unit] =
    for {
      _ <- Fox.serialCombined(logEntries.grouped(LOG_ENTRY_INSERT_BATCH_SIZE).toList)(bulkInsert(_, organizationId))
    } yield ()

  private def bulkInsert(logEntries: List[JsValue], organizationId: String)(implicit ec: ExecutionContext): Fox[Unit] =
    if (logEntries.nonEmpty) {
      for {
        _ <- serverStartupFox
        logEntryGroups <- tryo(
          logEntries
            .groupBy(entry =>
              (
                (entry \ "vx" \ "workflow_hash").as[String],
                (entry \ "vx" \ "run_name").as[String],
                (entry \ "pid").as[Long].toString
              )
            )
            .toList
        ).toFox
        streams <- Fox.serialCombined(logEntryGroups)(keyValueTuple =>
          for {
            values <- Fox.serialCombined(keyValueTuple._2)(entry =>
              for {
                timestampString <- tryo((entry \ "@timestamp").as[String]).toFox
                timestamp <-
                  if (timestampString.endsWith("Z"))
                    Instant.fromString(timestampString).toFox
                  else
                    Instant.fromLocalTimeString(timestampString)
                values <- tryo(
                  Json.stringify(
                    Json.obj(
                      "level" -> (entry \ "level").as[String],
                      "pid" -> (entry \ "pid").as[Long].toString,
                      "logger_name" -> (entry \ "vx" \ "logger_name").as[String],
                      "vx_workflow_hash" -> (entry \ "vx" \ "workflow_hash").as[String],
                      "vx_run_name" -> (entry \ "vx" \ "run_name").as[String],
                      "vx_task_name" -> (entry \ "vx" \ "task_name").as[String],
                      "message" -> (entry \ "message").as[String],
                      "host" -> (entry \ "host").as[String],
                      "program" -> (entry \ "program").as[String],
                      "func_name" -> (entry \ "vx" \ "func_name").as[String],
                      "line" -> (entry \ "vx" \ "line").as[Long].toString,
                      "path" -> (entry \ "vx" \ "path").as[String],
                      "process_name" -> (entry \ "vx" \ "process_name").as[String],
                      "thread_name" -> (entry \ "vx" \ "thread_name").as[String],
                      "vx_version" -> (entry \ "vx" \ "version").as[String],
                      "user" -> (entry \ "vx" \ "user").as[String],
                      "pgid" -> (entry \ "vx" \ "process_group_id").as[Long].toString,
                      "log_path" -> (entry \ "vx" \ "log_path").as[String]
                    )
                  )
                ).toFox
              } yield Json.arr(
                timestamp.toNanosecondsString,
                values
              )
            )
          } yield Json.obj(
            "stream" -> Json.obj(
              "vx_workflow_hash" -> keyValueTuple._1._1,
              "vx_run_name" -> keyValueTuple._1._2,
              "pid" -> keyValueTuple._1._3,
              "wk_url" -> wkConf.Http.uri,
              "wk_org" -> organizationId
            ),
            "values" -> JsArray(values)
          )
        )
        _ <- withAuth(rpc(s"${conf.uri}/loki/api/v1/push")).silent
          .addHttpHeader(HeaderNames.CONTENT_TYPE, jsonMimeType)
          .postJson[JsValue](Json.obj("streams" -> streams))
      } yield ()
    } else {
      Fox.successful(())
    }
}
