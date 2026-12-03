package com.scalableminds.util.geometry

import com.scalableminds.util.Msg
import com.scalableminds.util.box.Box
import com.scalableminds.util.tools.JsonAutoFormat
import play.api.libs.json.{JsObject, Json}

case class BoundingBox(topLeft: Vec3Int, width: Int, height: Int, depth: Int) derives JsonAutoFormat {

  lazy val bottomRight: Vec3Int = topLeft.move(width, height, depth)

  def intersects(other: BoundingBox): Boolean =
    math.max(topLeft.x, other.topLeft.x) < math.min(bottomRight.x, other.bottomRight.x) &&
      math.max(topLeft.y, other.topLeft.y) < math.min(bottomRight.y, other.bottomRight.y) &&
      math.max(topLeft.z, other.topLeft.z) < math.min(bottomRight.z, other.bottomRight.z)

  def intersection(other: BoundingBox): Option[BoundingBox] = {
    val newTopLeft = Vec3Int(
      math.max(topLeft.x, other.topLeft.x),
      math.max(topLeft.y, other.topLeft.y),
      math.max(topLeft.z, other.topLeft.z)
    )
    val newBottomRight = Vec3Int(
      math.min(bottomRight.x, other.bottomRight.x),
      math.min(bottomRight.y, other.bottomRight.y),
      math.min(bottomRight.z, other.bottomRight.z)
    )
    if (newTopLeft.x < newBottomRight.x && newTopLeft.y < newBottomRight.y && newTopLeft.z < newBottomRight.z) {
      Some(
        BoundingBox(
          newTopLeft,
          newBottomRight.x - newTopLeft.x,
          newBottomRight.y - newTopLeft.y,
          newBottomRight.z - newTopLeft.z
        )
      )
    } else None
  }

  def union(other: BoundingBox): BoundingBox = {
    val x = math.min(other.topLeft.x, topLeft.x)
    val y = math.min(other.topLeft.y, topLeft.y)
    val z = math.min(other.topLeft.z, topLeft.z)

    val w = math.max(other.bottomRight.x, bottomRight.x) - x
    val h = math.max(other.bottomRight.y, bottomRight.y) - y
    val d = math.max(other.bottomRight.z, bottomRight.z) - z

    BoundingBox(Vec3Int(x, y, z), w, h, d)
  }

  def isFullyContainedIn(other: BoundingBox): Boolean =
    this.intersection(other).contains(this)

  def isEmpty: Boolean =
    width <= 0 || height <= 0 || depth <= 0

  def center: Vec3Int =
    topLeft.move(bottomRight).scale(0.5f)

  def scale(s: Float): BoundingBox =
    BoundingBox(topLeft.scale(s), (width * s).toInt, (height * s).toInt, (depth * s).toInt)

  def *(that: Vec3Int): BoundingBox =
    BoundingBox(topLeft * that, width * that.x, height * that.y, depth * that.z)

  // Converts this mag-1 box to the smallest box in the given mag that covers all of its voxels:
  // the top left is rounded down and the far corner is rounded up (also for negative coordinates).
  // Empty dimensions stay empty.
  def /(mag: Vec3Int): BoundingBox = {
    def startAndLengthInMag(start: Int, length: Int, magFactor: Int): (Int, Int) = {
      val startInMag = Math.floorDiv(start, magFactor)
      if (length <= 0) (startInMag, 0)
      else {
        val endInMag = -Math.floorDiv(-(start.toLong + length.toLong), magFactor.toLong)
        (startInMag, (endInMag - startInMag).toInt)
      }
    }
    val (x, w) = startAndLengthInMag(topLeft.x, width, mag.x)
    val (y, h) = startAndLengthInMag(topLeft.y, height, mag.y)
    val (z, d) = startAndLengthInMag(topLeft.z, depth, mag.z)
    BoundingBox(Vec3Int(x, y, z), w, h, d)
  }

  def move(delta: Vec3Int): BoundingBox =
    this.copy(topLeft = this.topLeft + delta)

  def toSql: List[Int] =
    List(topLeft.x, topLeft.y, topLeft.z, width, height, depth)

  // Voxel count without overflow, also for boxes whose volume does not fit into a Long.
  def volume: BigInt =
    BigInt(width) * BigInt(height) * BigInt(depth)

  // Converts this mag-1 box to the given mag like /, but fails for empty boxes,
  // non-positive mags and boxes whose far corner leaves the Int range,
  // so that a non-empty box never becomes an empty (and, for jobs, free) box in the target mag.
  def toMagWithValidation(mag: Vec3Int): Box[BoundingBox] = {
    def farCornerFitsInInt(start: Int, length: Int): Boolean = start.toLong + length.toLong <= Int.MaxValue
    for {
      _ <- Box.fromBool(!isEmpty) ?~> Msg.BoundingBox.empty
      _ <- Box.fromBool(!mag.hasNonPositiveComponent) ?~> Msg.BoundingBox.nonPositiveMag(mag)
      _ <- Box.fromBool(
        farCornerFitsInInt(topLeft.x, width) &&
          farCornerFitsInInt(topLeft.y, height) &&
          farCornerFitsInInt(topLeft.z, depth)
      ) ?~> Msg.BoundingBox.exceedsCoordinateRange
    } yield this / mag
  }

  def size: Vec3Int =
    Vec3Int(width, height, depth)

  def toLiteral: String = f"${topLeft.x},${topLeft.y},${topLeft.z},$width,$height,$depth"

  def toWkLibsJson: JsObject =
    Json.obj("topLeft" -> topLeft, "width" -> width, "height" -> height, "depth" -> depth)
}

object BoundingBox {

  import play.api.libs.json.*

  private val literalPattern =
    "\\s*((?:\\-)?[0-9]+),\\s*((?:\\-)?[0-9]+),\\s*((?:\\-)?[0-9]+)\\s*,\\s*([0-9]+),\\s*([0-9]+),\\s*([0-9]+)\\s*".r

  def empty: BoundingBox =
    BoundingBox(Vec3Int.zeros, 0, 0, 0)

  def fromLiteral(s: String): Option[BoundingBox] =
    s match {
      case literalPattern(minX, minY, minZ, width, height, depth) =>
        try
          Some(
            BoundingBox(
              Vec3Int(Integer.parseInt(minX), Integer.parseInt(minY), Integer.parseInt(minZ)),
              Integer.parseInt(width),
              Integer.parseInt(height),
              Integer.parseInt(depth)
            )
          )
        catch {
          case _: NumberFormatException => None
        }
      case _ =>
        None
    }

  def fromSQL(ints: List[Int]): Option[BoundingBox] =
    if (ints.length == 6)
      Some(BoundingBox(Vec3Int(ints(0), ints(1), ints(2)), ints(3), ints(4), ints(5)))
    else
      None

  def union(bbs: List[BoundingBox]): BoundingBox =
    bbs match {
      case head :: tail =>
        tail.foldLeft(head)(_ `union` _)
      case _ =>
        BoundingBox.empty
    }

  def intersection(bbs: List[BoundingBox]): Option[BoundingBox] =
    bbs match {
      case head :: tail =>
        tail.foldLeft[Option[BoundingBox]](Some(head)) { (aOpt, b) =>
          aOpt.flatMap(_ `intersection` b)
        }
      case _ =>
        None
    }

  def fromTopLeftAndSize(topLeft: Array[Int], size: Array[Int]): Option[BoundingBox] =
    (size.length, Vec3Int.fromArray(topLeft)) match {
      case (3, Some(t)) => Some(BoundingBox(t, size(0), size(1), size(2)))
      case _            => None
    }
}
