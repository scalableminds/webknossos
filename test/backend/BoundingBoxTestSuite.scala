package backend

import com.scalableminds.util.Msg
import com.scalableminds.util.box.{Failure, Full}
import com.scalableminds.util.geometry.{BoundingBox, Vec3Int}
import org.scalatestplus.play.PlaySpec

class BoundingBoxTestSuite extends PlaySpec {

  "BoundingBox.toMagWithValidation" should {

    "divide the top left and round the size up" in {
      val box = BoundingBox(Vec3Int(10, 20, 30), 5, 6, 7)
      assert(box.toMagWithValidation(Vec3Int(2, 2, 1)) == Full(BoundingBox(Vec3Int(5, 10, 30), 3, 3, 7)))
      assert(box.toMagWithValidation(Vec3Int(1, 1, 1)) == Full(box))
    }

    "round a negative top left down" in {
      // Mag-1 x in [-3, -1) lies in mag-2 voxels -2 and -1.
      val box = BoundingBox(Vec3Int(-3, -4, 0), 2, 2, 1)
      assert(box.toMagWithValidation(Vec3Int(2, 2, 1)) == Full(BoundingBox(Vec3Int(-2, -2, 0), 2, 1, 1)))
    }

    "count every target-mag voxel touched by a box off the mag grid" in {
      // Mag-1 x in [1, 3) touches mag-2 voxels 0 and 1.
      val box = BoundingBox(Vec3Int(1, 2, 0), 2, 2, 1)
      assert(box.toMagWithValidation(Vec3Int(2, 2, 1)) == Full(BoundingBox(Vec3Int(0, 1, 0), 2, 1, 1)))
    }

    "keep a box whose far corner is exactly the largest Int non-empty" in {
      val box = BoundingBox(Vec3Int(0, 0, 0), Int.MaxValue, Int.MaxValue, Int.MaxValue)
      val inMag = box.toMagWithValidation(Vec3Int(2, 2, 1))
      assert(inMag == Full(BoundingBox(Vec3Int(0, 0, 0), 1073741824, 1073741824, Int.MaxValue)))
      assert(inMag.exists(!_.isEmpty))
    }

    "reject boxes whose far corner leaves the Int range" in {
      val box = BoundingBox(Vec3Int(1, 0, 0), Int.MaxValue, 10, 10)
      assert(box.toMagWithValidation(Vec3Int(1, 1, 1)) == Failure(Msg.BoundingBox.exceedsCoordinateRange))
      assert(box.toMagWithValidation(Vec3Int(2, 2, 1)) == Failure(Msg.BoundingBox.exceedsCoordinateRange))
    }

    "reject empty boxes" in {
      val box = BoundingBox(Vec3Int(0, 0, 0), 0, 10, 10)
      assert(box.toMagWithValidation(Vec3Int(1, 1, 1)) == Failure(Msg.BoundingBox.empty))
    }

    "reject non-positive mags" in {
      val box = BoundingBox(Vec3Int(0, 0, 0), 10, 10, 10)
      for (mag <- Seq(Vec3Int(0, 1, 1), Vec3Int(-2, 1, 1)))
        assert(box.toMagWithValidation(mag) == Failure(Msg.BoundingBox.nonPositiveMag(mag)))
    }
  }

  "BoundingBox./" should {
    "keep empty dimensions empty" in {
      val box = BoundingBox(Vec3Int(1, 1, 1), 0, 4, 4)
      assert(box / Vec3Int(2, 2, 2) == BoundingBox(Vec3Int(0, 0, 0), 0, 3, 3))
    }
  }

  "BoundingBox.volume" should {
    "not overflow for the largest boxes" in {
      val box = BoundingBox(Vec3Int(0, 0, 0), Int.MaxValue, Int.MaxValue, Int.MaxValue)
      assert(box.volume == BigInt(Int.MaxValue).pow(3))
      assert(box.volume > BigInt(Long.MaxValue))
    }
  }
}
