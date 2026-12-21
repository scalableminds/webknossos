package backend

import com.scalableminds.util.Msg
import com.scalableminds.util.box.{Failure, Full}
import com.scalableminds.util.time.Instant
import com.scalableminds.util.tools.Fox
import models.voxelytics.LokiClient
import org.scalatest.Assertion
import org.scalatest.wordspec.AsyncWordSpec
import play.api.libs.json.{JsValue, Json}

import java.util.concurrent.atomic.AtomicInteger
import scala.concurrent.Future
import scala.concurrent.duration.*

class LokiClientTestSuite extends AsyncWordSpec {

  private val startTime = Instant(1000000000000L)
  private val endTime = startTime + (1 hour)

  // Mimics Loki: start is inclusive, end is exclusive unless it equals start, the latest entries are preferred.
  private class FakeLoki(timestamps: Seq[Instant], maxQueries: Int = 20) {
    private val queryCount = new AtomicInteger(0)

    def query(start: Instant, end: Instant, limit: Int): Fox[List[JsValue]] =
      if (queryCount.incrementAndGet() > maxQueries) Fox.failure("Too many queries, paging does not terminate")
      else
        Fox.successful(
          timestamps
            .filter(t => t >= start && (t < end || (start == end && t == start)))
            .sorted
            .takeRight(limit)
            .map(t => Json.obj("timestamp" -> t))
            .toList
        )
  }

  private def assertResult(
      timestamps: Seq[Instant],
      expected: Seq[Instant],
      limit: Option[Int] = None,
      endTime: Instant = endTime
  ): Future[Assertion] =
    LokiClient
      .queryBatched(startTime, endTime, limit, deadline = Instant.in(1 minute))(new FakeLoki(timestamps).query)
      .futureBox
      .map(result => assert(result.map(_.map(entry => (entry \ "timestamp").as[Instant])) == Full(expected.toList)))

  "LokiClient.queryBatched" should {
    "terminate if an entry is exactly at the start time" in {
      val timestamps = Seq(startTime, startTime + (1 minute))
      assertResult(timestamps, timestamps)
    }

    "not repeat an entry at the start time to fill up the limit" in {
      val timestamps = Seq(startTime, startTime + (1 minute))
      assertResult(timestamps, timestamps, limit = Some(10))
    }

    "return entries after the start time" in {
      val timestamps = Seq(startTime + (1 milli), startTime + (1 minute))
      assertResult(timestamps, timestamps)
    }

    "return an empty list if there are no entries" in
      assertResult(Seq.empty, Seq.empty)

    "return only the latest entries if there are more than the limit" in {
      val timestamps = (0 until 10).map(i => startTime + i.minutes)
      assertResult(timestamps, timestamps.takeRight(3), limit = Some(3))
    }

    "return all entries if there are more than fit in one batch" in {
      val timestamps = (0 until 12000).map(i => startTime + i.millis)
      assertResult(timestamps, timestamps)
    }

    "find entries beyond days without any entries" in {
      val timestamps = Seq(startTime, startTime + (4 days))
      assertResult(timestamps, timestamps, endTime = startTime + (5 days))
    }

    "fail at the deadline if paging makes no progress" in {
      // Returns an entry at the (actually exclusive) end time, so the end time never moves backwards.
      def queryWithInclusiveEnd(start: Instant, end: Instant, limit: Int): Fox[List[JsValue]] =
        Fox.successful(List(Json.obj("timestamp" -> end)))

      LokiClient
        .queryBatched(startTime, endTime, limit = None, deadline = Instant.in(100 millis))(queryWithInclusiveEnd)
        .futureBox
        .map {
          case f: Failure => assert(f.msg == Msg.Voxelytics.logQueryTimedOut)
          case other      => fail(s"Expected a failure, got $other")
        }
    }
  }
}
