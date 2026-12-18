package backend

import com.scalableminds.util.objectid.ObjectId
import com.scalableminds.util.time.Instant
import org.scalatest.wordspec.AnyWordSpec

import scala.concurrent.duration.*

class ObjectIdTestSuite extends AnyWordSpec {

  "ObjectId.creationTime" should {
    "read the timestamp of an existing id" in
      assert(ObjectId("507f1f77bcf86cd799439011").creationTime == Instant(1350508407000L))

    "handle timestamps that do not fit into a signed 32-bit integer" in
      assert(ObjectId("ffffffff0000000000000000").creationTime == Instant(4294967295000L))

    "match the time at which an id was generated" in {
      val age = Instant.since(ObjectId.generate.creationTime)
      assert(age >= Duration.Zero && age < (10 seconds))
    }
  }
}
