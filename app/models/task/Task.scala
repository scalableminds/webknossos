package models.task

import com.scalableminds.util.accesscontext.DBAccessContext
import com.scalableminds.util.geometry.{BoundingBox, Vec3Double, Vec3Int}
import com.scalableminds.util.objectid.ObjectId
import com.scalableminds.util.time.Instant
import com.scalableminds.util.tools.Fox
import com.scalableminds.util.tools.Fox.toFox
import com.scalableminds.webknossos.schema.Tables.{Tasks, TasksRow, GetResultTasksRow}
import com.scalableminds.webknossos.tracingstore.tracings.NamedBoundingBox

import javax.inject.Inject
import models.annotation.*
import models.user.Experience
import slick.jdbc.PostgresProfile.api.*
import slick.jdbc.TransactionIsolation.Serializable
import utils.sql.{SQLDAO, SqlClient, SqlToken}

import scala.concurrent.ExecutionContext
import scala.concurrent.duration.FiniteDuration

case class Task(
    _id: ObjectId,
    _project: ObjectId,
    _script: Option[ObjectId],
    _taskType: ObjectId,
    neededExperience: Option[Experience], // None if any member of the project's team may get the task
    totalInstances: Long,
    pendingInstances: Long,
    tracingTime: Option[Long],
    boundingBox: Option[BoundingBox],
    editPosition: Vec3Int,
    editRotation: Vec3Double,
    creationInfo: Option[String],
    created: Instant = Instant.now,
    isDeleted: Boolean = false
)

case class ProjectTaskStatus(
    pendingInstances: Long,
    activeInstances: Long,
    finishedInstances: Long,
    tracingTime: Long
)

object ProjectTaskStatus {
  val empty: ProjectTaskStatus = ProjectTaskStatus(0L, 0L, 0L, 0L)
}

class TaskDAO @Inject() (sqlClient: SqlClient)(implicit ec: ExecutionContext)
    extends SQLDAO[Task, TasksRow, Tasks](sqlClient) {
  protected val collection = Tasks
  protected def resultConverter = GetResultTasksRow

  protected def parse(r: TasksRow): Fox[Task] =
    for {
      editPosition <- Vec3Int
        .fromList(parseArrayLiteral(r.editposition).map(_.toInt))
        .toFox ?~> "could not parse edit position"
      editRotation <- Vec3Double
        .fromList(parseArrayLiteral(r.editrotation).map(_.toDouble))
        .toFox ?~> "could not parse edit rotation"
    } yield Task(
      ObjectId(r._id),
      ObjectId(r._project),
      r._script.map(ObjectId(_)),
      ObjectId(r._tasktype),
      r.neededexperience_domain.zip(r.neededexperience_value).map(Experience(_, _)),
      r.totalinstances,
      r.pendinginstances,
      r.tracingtime,
      parseBboxOpt(r.boundingbox),
      editPosition,
      editRotation,
      r.creationinfo,
      Instant.fromSql(r.created),
      r.isdeleted
    )

  private def parseBboxOpt(bboxLiteral: Option[String]): Option[BoundingBox] =
    bboxLiteral.map(b => parseArrayLiteral(b).map(_.toInt)).flatMap(BoundingBox.fromSQL)

  override protected def readAccessQ(requestingUserId: ObjectId): SqlToken =
    q"""((SELECT _team FROM webknossos.projects p WHERE _project = p._id) IN (SELECT _team FROM webknossos.user_team_roles WHERE _user = $requestingUserId)
      or ((SELECT _organization FROM webknossos.teams WHERE webknossos.teams._id = (SELECT _team FROM webknossos.projects p WHERE _project = p._id))
        in (SELECT _organization FROM webknossos.users_ WHERE _id = $requestingUserId AND isAdmin)))"""
  override protected def deleteAccessQ(requestingUserId: ObjectId): SqlToken =
    q"""((SELECT _team FROM webknossos.projects p WHERE _project = p._id) IN (SELECT _team FROM webknossos.user_team_roles WHERE isTeamManager AND _user = $requestingUserId)
      or ((SELECT _organization FROM webknossos.teams WHERE webknossos.teams._id = (SELECT _team FROM webknossos.projects p WHERE _project = p._id))
        in (SELECT _organization FROM webknossos.users_ WHERE _id = $requestingUserId AND isAdmin)))"""

  private def listAccessQ(requestingUserId: ObjectId) = deleteAccessQ(requestingUserId)

  override def findAll(using ctx: DBAccessContext): Fox[List[Task]] =
    for {
      accessQuery <- accessQueryFromAccessQ(listAccessQ)
      r <- run(q"SELECT $columns FROM $existingCollectionName WHERE $accessQuery".as[TasksRow])
      parsed <- parseAll(r)
    } yield parsed

  def findAllByTaskType(taskTypeId: ObjectId)(using ctx: DBAccessContext): Fox[List[Task]] =
    findAllByProjectAndTaskTypeAndIdsAndUser(None, Some(taskTypeId), None, None, None)

  def findAllByProject(projectId: ObjectId, limit: Int, pageNumber: Int)(using ctx: DBAccessContext): Fox[List[Task]] =
    for {
      accessQuery <- accessQueryFromAccessQ(listAccessQ)
      r <- run(q"""SELECT $columns
                   FROM $existingCollectionName
                   WHERE _project = $projectId
                   AND $accessQuery
                   ORDER BY _id DESC
                   LIMIT $limit
                   OFFSET ${pageNumber * limit}""".as[TasksRow])
      parsed <- parseAll(r)
    } yield parsed

  def countAllByProject(projectId: ObjectId)(using ctx: DBAccessContext): Fox[Int] =
    for {
      accessQuery <- readAccessQuery
      r <- run(q"""SELECT COUNT(*) FROM $existingCollectionName WHERE _project = $projectId AND $accessQuery""".as[Int])
      parsed <- r.headOption.toFox
    } yield parsed

  private def findNextTaskQ(userId: ObjectId, teamIds: List[ObjectId], isTeamManagerOrAdmin: Boolean) =
    q"""
          SELECT ${columnsWithPrefix("webknossos.tasks_.")}
          FROM webknossos.tasks_
          JOIN webknossos.projects_ ON webknossos.tasks_._project = webknossos.projects_._id
          LEFT JOIN (
            SELECT _task
            FROM webknossos.annotations_
            WHERE _user = $userId
            AND typ = ${AnnotationType.Task}
            AND NOT (
              $isTeamManagerOrAdmin
              AND state = ${AnnotationState.Cancelled}
            )
          ) AS userAnnotations ON webknossos.tasks_._id = userAnnotations._task
          LEFT JOIN webknossos.user_experiences ue
            ON ue._user = $userId
            AND ue.domain = webknossos.tasks_.neededExperience_domain
            AND ue.value >= webknossos.tasks_.neededExperience_value
          WHERE webknossos.tasks_.pendingInstances > 0
          AND (webknossos.tasks_.neededExperience_domain IS NULL OR ue._user IS NOT NULL)
          AND webknossos.projects_._team IN ${SqlToken.tupleFromList(teamIds)}
          AND userAnnotations._task IS NULL
          AND NOT webknossos.projects_.paused
          ORDER BY webknossos.projects_.priority DESC
          LIMIT 1
        """

  private def findNextTaskByIdQ(taskId: ObjectId) =
    q"""SELECT $columns
        FROM $existingCollectionName
        WHERE _id = $taskId
        AND pendingInstances > 0
        LIMIT 1"""

  def assignNext(
      userId: ObjectId,
      teamIds: List[ObjectId],
      isTeamManagerOrAdmin: Boolean = false
  ): Fox[(ObjectId, ObjectId)] = {

    val annotationId = ObjectId.generate
    val now = Instant.now

    val insertAnnotationQ = q"""
           WITH task AS (${findNextTaskQ(userId, teamIds, isTeamManagerOrAdmin)})
           ,dataset AS (SELECT _id FROM webknossos.datasets_ LIMIT 1)
           INSERT INTO webknossos.annotations(_id, _dataset, _task, _user, description, visibility, name, state, tags, tracingTime, typ, created, modified, isDeleted)
           SELECT $annotationId, dataset._id, task._id, $userId, '',
                  ${AnnotationVisibility.Internal}, '', ${AnnotationState.Initializing}, '{}', 0, 'Task', $now, $now, FALSE
           FROM task, dataset""".asUpdate

    for {
      _ <- run(
        insertAnnotationQ.withTransactionIsolation(Serializable),
        retryCount = 50,
        retryIfErrorContains = List(transactionSerializationError, "Negative pendingInstances for Task")
      )
      r <- run(findTaskOfInsertedAnnotationQ(annotationId))
      parsed <- parseFirst(r, "task assignment query")
    } yield (parsed._id, annotationId)
  }

  private def findTaskOfInsertedAnnotationQ(annotationId: ObjectId) =
    q"""SELECT ${columnsWithPrefix("t.")}
        FROM webknossos.annotations_ a
        JOIN webknossos.tasks_ t ON a._task = t._id
        WHERE a._id = $annotationId""".as[TasksRow]

  def assignOneTo(taskId: ObjectId, userId: ObjectId): Fox[(ObjectId, ObjectId)] = {
    val annotationId = ObjectId.generate
    val now = Instant.now

    val insertAnnotationQ = q"""
      WITH task AS (${findNextTaskByIdQ(taskId)})
      ,dataset AS (SELECT _id FROM webknossos.datasets_ LIMIT 1)
      INSERT INTO webknossos.annotations(_id, _dataset, _task, _user, description, visibility, name, state, tags, tracingTime, typ, created, modified, isDeleted)
      SELECT $annotationId, dataset._id, task._id, $userId, '',
             ${AnnotationVisibility.Internal}, '', ${AnnotationState.Initializing}, '{}', 0, 'Task', $now, $now, FALSE
      FROM task, dataset""".asUpdate

    for {
      _ <- run(
        insertAnnotationQ.withTransactionIsolation(Serializable),
        retryCount = 50,
        retryIfErrorContains = List(transactionSerializationError, "Negative pendingInstances for Task")
      )
      r <- run(findTaskOfInsertedAnnotationQ(annotationId))
      parsed <- parseFirst(r, "task assignment query")
    } yield (parsed._id, annotationId)
  }

  def peekNextAssignment(userId: ObjectId, teamIds: List[ObjectId], isTeamManagerOrAdmin: Boolean = false): Fox[Task] =
    for {
      r <- run(findNextTaskQ(userId, teamIds, isTeamManagerOrAdmin).as[TasksRow])
      parsed <- parseFirst(r, "task peek query")
    } yield parsed

  def findAllByProjectAndTaskTypeAndIdsAndUser(
      projectIdOpt: Option[ObjectId],
      taskTypeIdOpt: Option[ObjectId],
      taskIdsOpt: Option[Seq[ObjectId]],
      userIdOpt: Option[ObjectId],
      randomizeOpt: Option[Boolean],
      pageNumber: Int = 0
  )(using ctx: DBAccessContext): Fox[List[Task]] = {

    val orderRandom = randomizeOpt match {
      case Some(true) => q"ORDER BY RANDOM()"
      case _          => q""
    }
    val projectFilter = projectIdOpt.map(pId => q"(t._project = $pId)").getOrElse(q"TRUE")
    val taskTypeFilter = taskTypeIdOpt.map(ttId => q"(t._taskType = $ttId)").getOrElse(q"TRUE")
    val taskIdsFilter = taskIdsOpt
      .map(tIds => if (tIds.isEmpty) q"FALSE" else q"(t._id IN ${SqlToken.tupleFromList(tIds)})")
      .getOrElse(q"TRUE")
    val userJoin = userIdOpt
      .map(_ => q"JOIN webknossos.annotations_ a ON a._task = t._id JOIN webknossos.users_ u ON a._user = u._id")
      .getOrElse(q"")
    val userFilter = userIdOpt
      .map(uId => q"(u._id = $uId AND a.typ = ${AnnotationType.Task} AND a.state != ${AnnotationState.Cancelled})")
      .getOrElse(q"TRUE")

    for {
      accessQuery <- accessQueryFromAccessQ(listAccessQ)
      query = q"""SELECT $columns
                  FROM webknossos.tasks_
                  WHERE _id IN (
                    SELECT DISTINCT t._id
                    FROM webknossos.tasks_ t
                    $userJoin
                    WHERE $projectFilter
                    AND $taskTypeFilter
                    AND $taskIdsFilter
                    AND $userFilter
                    AND $accessQuery
                  )
                  $orderRandom
                  LIMIT 1000
                  OFFSET ${pageNumber * 1000}"""
      r <- run(query.as[TasksRow])
      parsed <- Fox.combined(r.toList.map(parse))
    } yield parsed
  }

  // Aggregates the task instance counts and the tracing time for all passed projects in a single query.
  // An instance is active if it has an active task annotation, and finished if it is neither pending nor active
  // (same definition as in TaskService.statusOf and in the project progress report).
  // Projects without tasks are missing from the result.
  def countInstancesAndTimeByProject(projectIds: List[ObjectId]): Fox[Map[ObjectId, ProjectTaskStatus]] =
    if (projectIds.isEmpty) Fox.successful(Map.empty)
    else
      for {
        rowsRaw <- run(
          q"""WITH taskSums AS (
                SELECT
                  _project,
                  SUM(totalInstances) AS totalInstances,
                  SUM(pendingInstances) AS pendingInstances,
                  SUM(tracingTime) AS tracingTime
                FROM webknossos.tasks_
                WHERE _project IN ${SqlToken.tupleFromList(projectIds)}
                GROUP BY _project
              ),
              activeCounts AS (
                SELECT t._project, COUNT(*) AS activeInstances
                FROM webknossos.annotations_ a
                JOIN webknossos.tasks_ t ON a._task = t._id
                WHERE a.typ = ${AnnotationType.Task}
                AND a.state = ${AnnotationState.Active}
                AND t._project IN ${SqlToken.tupleFromList(projectIds)}
                GROUP BY t._project
              )
              SELECT
                s._project,
                s.totalInstances,
                s.pendingInstances,
                COALESCE(a.activeInstances, 0),
                COALESCE(s.tracingTime, 0)
              FROM taskSums s
              LEFT JOIN activeCounts a ON a._project = s._project""".as[(ObjectId, Long, Long, Long, Long)]
        )
      } yield rowsRaw.map { case (projectId, totalInstances, pendingInstances, activeInstances, tracingTime) =>
        projectId -> ProjectTaskStatus(
          pendingInstances,
          activeInstances,
          finishedInstances = Math.max(0L, totalInstances - pendingInstances - activeInstances),
          tracingTime
        )
      }.toMap

  def listExperienceDomains(organizationId: String): Fox[List[String]] =
    for {
      rowsRaw <- run(
        q"SELECT domain FROM webknossos.experienceDomains WHERE _organization = $organizationId".as[String]
      )
    } yield rowsRaw.toList

  def findTaskBoundingBoxesByAnnotationIds(annotationIds: Seq[ObjectId]): Fox[Seq[NamedBoundingBox]] =
    for {
      rowsRaw <- run(q"""SELECT t.boundingBox, t._id, a._id
                         FROM webknossos.tasks_ t
                         JOIN webknossos.annotations_ a on a._task = t._id
                         WHERE a._id IN ${SqlToken.tupleFromList(annotationIds)}
                         AND t.boundingBox IS NOT NULL
                         ORDER BY t._id
                         """.as[(String, ObjectId, ObjectId)])
      namedBboxes = rowsRaw.flatMap { case (bboxLiteral, taskId, annotationId) =>
        parseBboxOpt(Some(bboxLiteral)).map(bbox =>
          NamedBoundingBox(0, Some(s"Task bounding box of instance $annotationId of task $taskId"), None, None, bbox)
        )
      }
    } yield namedBboxes

  def insertOne(t: Task): Fox[Unit] =
    for {
      _ <- run(q"""INSERT INTO webknossos.tasks(_id, _project, _script, _taskType,
                                         neededExperience_domain, neededExperience_value,
                                         totalInstances, pendingInstances, tracingTime, boundingBox,
                                         editPosition, editRotation, creationInfo,
                                         created, isDeleted)
                   VALUES(${t._id}, ${t._project}, ${t._script}, ${t._taskType},
                          ${t.neededExperience.map(_.domain)}, ${t.neededExperience.map(_.value)},
                          ${t.totalInstances}, ${t.totalInstances}, ${t.tracingTime}, ${t.boundingBox},
                          ${t.editPosition}, ${t.editRotation}, ${t.creationInfo},
                          ${t.created}, ${t.isDeleted})
        """.asUpdate)
    } yield ()

  def updateTotalInstances(id: ObjectId, newTotalInstances: Long)(using ctx: DBAccessContext): Fox[Unit] =
    for {
      _ <- assertUpdateAccess(id)
      query = q"UPDATE $collectionName SET totalInstances = $newTotalInstances WHERE _id = $id".asUpdate
      _ <- runAsSerializableTransaction(query)
    } yield ()

  def incrementTotalInstancesOfAllWithProject(projectId: ObjectId, delta: Long)(using ctx: DBAccessContext): Fox[Unit] =
    for {
      accessQuery <- readAccessQuery
      _ <- runAsSerializableTransaction(
        q"""UPDATE webknossos.tasks
            SET totalInstances = totalInstances + $delta
            WHERE _project = $projectId
            AND $accessQuery""".asUpdate
      )
    } yield ()

  def removeScriptFromAllTasks(scriptId: ObjectId): Fox[Unit] =
    for {
      _ <- run(q"UPDATE webknossos.tasks SET _script = NULL WHERE _script = $scriptId".asUpdate)
    } yield ()

  def logTime(id: ObjectId, time: FiniteDuration)(using ctx: DBAccessContext): Fox[Unit] =
    for {
      _ <- assertUpdateAccess(id)
      _ <- run(q"""UPDATE webknossos.tasks
                   SET tracingTime = COALESCE(tracingTime, 0) + ${time.toMillis}
                   WHERE _id = $id""".asUpdate)
    } yield ()

  def removeOneAndItsAnnotations(id: ObjectId)(using ctx: DBAccessContext): Fox[Unit] = {
    val queries = List(
      q"UPDATE webknossos.tasks SET isDeleted = TRUE WHERE _id = $id".asUpdate,
      q"UPDATE webknossos.annotations SET isDeleted = TRUE WHERE _task = $id".asUpdate
    )
    for {
      _ <- assertUpdateAccess(id)
      _ <- run(DBIO.sequence(queries).transactionally)
    } yield ()
  }

  def removeAllWithTaskTypeAndItsAnnotations(taskTypeId: ObjectId): Fox[Unit] = {
    val queries = List(
      q"UPDATE webknossos.tasks SET isDeleted = TRUE WHERE _taskType = $taskTypeId".asUpdate,
      q"""UPDATE webknossos.annotations
          SET isDeleted = TRUE
          WHERE _task IN (
            SELECT _id FROM webknossos.tasks WHERE _taskType = $taskTypeId
          )""".asUpdate
    )
    for {
      _ <- run(DBIO.sequence(queries).transactionally)
    } yield ()
  }

  def removeAllWithProjectAndItsAnnotations(projectId: ObjectId): Fox[Unit] = {
    val queries = List(
      q"UPDATE webknossos.tasks SET isDeleted = TRUE WHERE _project = $projectId".asUpdate,
      q"""UPDATE webknossos.annotations
          SET isDeleted = true
          WHERE _task in (
            SELECT _id
            FROM webknossos.tasks
            WHERE _project = $projectId
          )""".asUpdate
    )
    for {
      _ <- run(DBIO.sequence(queries).transactionally)
    } yield ()
  }

}
