package models.annotation

import com.scalableminds.util.objectid.ObjectId
import com.scalableminds.util.tools.Fox
import com.scalableminds.util.tools.Fox.toFox
import com.scalableminds.util.Msg
import com.scalableminds.webknossos.datastore.models.annotation.AnnotationIdDomain
import com.scalableminds.webknossos.datastore.models.annotation.AnnotationIdDomain.AnnotationIdDomain
import com.scalableminds.util.tools.JsonAutoFormat
import com.typesafe.scalalogging.LazyLogging
import utils.sql.{SimpleSQLDAO, SqlClient}

import java.util.UUID
import javax.inject.Inject
import scala.concurrent.ExecutionContext

// A contiguous range of ids (both ends inclusive) that was handed out to one client. The random reservationId
// identifies this reservation. The client needs it to give back the unused ids of the block later. It is not a
// security token: permissions are checked separately, it only makes sure that a release belongs to the most
// recent reservation and is applied at most once.
case class IdBlock(firstId: Long, lastId: Long, reservationId: String) derives JsonAutoFormat

/*
 * Hands out blocks of ids for live collaboration, so that concurrent clients never create entities with the same id.
 * Per (annotation, tracingId, domain), only the largest id handed out so far is stored. A new block always starts
 * after it. It only goes down when the unused ids of the most recent block are given back, so ids that were used or
 * are still held by a client are never handed out again. Blocks themselves are not stored: clients don't pick them up again
 * after a reload but request a fresh one.
 */
class AnnotationReservedIdsService @Inject() (
    annotationIdCounterDAO: AnnotationIdCounterDAO,
    tracingStoreService: TracingStoreService
) extends LazyLogging {

  // Bookmarks belong to the annotation rather than a tracing, so their counter is stored with an empty tracingId.
  def assertTracingIdFitsDomain(tracingId: String, domain: AnnotationIdDomain)(implicit
      ec: ExecutionContext
  ): Fox[Unit] =
    Fox.fromBool(tracingId.isEmpty == (domain == AnnotationIdDomain.Bookmark)) ?~> Msg.Annotation
      .reservedIdsTracingIdMismatch(domain.toString)

  // Called when the collaboration mode changes from or to Concurrent. Outside of Concurrent mode, ids are created
  // locally in the frontend, so a counter from an earlier Concurrent phase doesn't know about them anymore.
  def releaseAllForAnnotation(annotationId: ObjectId): Fox[Unit] =
    annotationIdCounterDAO.deleteAllForAnnotation(annotationId)

  def reserveBlock(annotationId: ObjectId, tracingId: String, domain: AnnotationIdDomain, count: Int)(implicit
      ec: ExecutionContext
  ): Fox[IdBlock] =
    for {
      _ <- Fox.fromBool(count > 0) ?~> Msg.Annotation.reserveTooFewIds
      reservationId = UUID.randomUUID().toString
      // If the counter exists, it is at least as large as every id created in live collaboration, so it is raised
      // directly. This is a single statement, so a concurrent reset of the counters can't interfere.
      lastIdOfExistingCounter <- annotationIdCounterDAO.raiseExistingCounter(
        annotationId,
        tracingId,
        domain,
        count,
        reservationId
      )
      lastId <- lastIdOfExistingCounter match {
        case Some(lastId) => Fox.successful(lastId)
        case None         =>
          // Without a counter, the ids in the tracing are the starting point.
          for {
            tracingStoreClient <- tracingStoreService.client
            largestIdInTracing <- tracingStoreClient.getLargestIdOfDomainOrZero(annotationId, tracingId, domain)
            lastId <- annotationIdCounterDAO.reserveNextIds(
              annotationId,
              tracingId,
              domain,
              largestIdInTracing,
              count,
              reservationId
            )
          } yield lastId
      }
      // The ids of all reservable domains are int32 in the protos. Practically unreachable, but fail clearly instead of
      // handing out ids that can't be saved.
      _ <- Fox.fromBool(lastId <= Int.MaxValue) ?~> Msg.Annotation.reservedIdsExhausted
    } yield IdBlock(lastId - count + 1, lastId, reservationId)

  // Gives back the ids firstUnusedId..lastUnusedId, which the client never used. lastUnusedId is the last id of the
  // block. This only has an effect if the reservationId belongs to the most recent block, i.e. no other block was
  // handed out in the meantime. Each reservationId can only be used once, because giving back the ids clears it.
  def releaseUnusedIds(
      annotationId: ObjectId,
      tracingId: String,
      domain: AnnotationIdDomain,
      firstUnusedId: Long,
      lastUnusedId: Long,
      reservationId: String
  )(implicit ec: ExecutionContext): Fox[Unit] =
    for {
      _ <- Fox.fromBool(firstUnusedId >= 1 && firstUnusedId <= lastUnusedId) ?~> Msg.Annotation.invalidUnusedIdRange
      _ <- annotationIdCounterDAO.releaseUnusedIds(
        annotationId,
        tracingId,
        domain,
        firstUnusedId,
        lastUnusedId,
        reservationId
      )
    } yield ()

}

class AnnotationIdCounterDAO @Inject() (sqlClient: SqlClient)(implicit ec: ExecutionContext)
    extends SimpleSQLDAO(sqlClient) {

  // Raises an existing counter by count, stores the reservationId and returns the new counter value. Returns None if
  // there is no counter.
  def raiseExistingCounter(
      annotationId: ObjectId,
      tracingId: String,
      domain: AnnotationIdDomain,
      count: Int,
      reservationId: String
  ): Fox[Option[Long]] =
    for {
      rows <- run(q"""UPDATE webknossos.annotation_id_counters
                      SET largestReservedId = largestReservedId + $count, lastReservationId = $reservationId
                      WHERE _annotation = $annotationId
                      AND tracingId = $tracingId
                      AND domain = $domain
                      RETURNING largestReservedId""".as[Long])
    } yield rows.headOption

  // Atomically creates or raises the counter by count, stores the reservationId and returns the new counter value. If two requests create the counter
  // concurrently, GREATEST makes sure that the second one still starts after the ids in the tracing. Only used when
  // there was no counter, so largestIdInTracing is always the real largest id in the tracing.
  def reserveNextIds(
      annotationId: ObjectId,
      tracingId: String,
      domain: AnnotationIdDomain,
      largestIdInTracing: Long,
      count: Int,
      reservationId: String
  ): Fox[Long] =
    for {
      rows <- run(
        q"""INSERT INTO webknossos.annotation_id_counters(_annotation, tracingId, domain, largestReservedId, lastReservationId)
                      VALUES ($annotationId, $tracingId, $domain, ${largestIdInTracing + count}, $reservationId)
                      ON CONFLICT (_annotation, tracingId, domain) DO UPDATE
                      SET largestReservedId = GREATEST(webknossos.annotation_id_counters.largestReservedId, $largestIdInTracing) + $count,
                          lastReservationId = $reservationId
                      RETURNING largestReservedId""".as[Long]
      )
      first <- rows.headOption.toFox
    } yield first

  // Lowers the counter to before firstUnusedId, but only if no other block was reserved since (see the service).
  def releaseUnusedIds(
      annotationId: ObjectId,
      tracingId: String,
      domain: AnnotationIdDomain,
      firstUnusedId: Long,
      lastUnusedId: Long,
      reservationId: String
  ): Fox[Unit] =
    for {
      _ <- run(q"""UPDATE webknossos.annotation_id_counters
                   SET largestReservedId = ${firstUnusedId - 1}, lastReservationId = NULL
                   WHERE _annotation = $annotationId
                   AND tracingId = $tracingId
                   AND domain = $domain
                   AND largestReservedId = $lastUnusedId
                   AND lastReservationId = $reservationId""".asUpdate)
    } yield ()

  def deleteAllForAnnotation(annotationId: ObjectId): Fox[Unit] =
    for {
      _ <- run(q"DELETE FROM webknossos.annotation_id_counters WHERE _annotation = $annotationId".asUpdate)
    } yield ()

}
