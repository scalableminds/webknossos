package backend

import com.scalableminds.util.geometry.Vec3Int
import com.scalableminds.webknossos.datastore.datareaders.precomputed.compressedsegmentation.{
  CompressedSegmentation32,
  CompressedSegmentation64
}
import org.scalatest.wordspec.AnyWordSpec

import java.nio.{ByteBuffer, ByteOrder}
import scala.collection.mutable
import scala.util.Random

class CompressedSegmentationRoundTripTestSuite extends AnyWordSpec {

  private val validBitWidths = Seq(0, 1, 2, 4, 8, 16, 32)

  // Encodes one channel as specified in
  // https://github.com/google/neuroglancer/tree/master/src/neuroglancer/sliceview/compressed_segmentation
  // Returns the channel's words; offsets inside are relative to the channel start.
  // Voxels of partial blocks outside the volume are padded with paddingValue.
  private def encodeChannel(
      values: Array[Long],
      size: Vec3Int,
      blockSize: Vec3Int,
      is64: Boolean,
      minBits: Int,
      paddingValue: Long
  ): mutable.ArrayBuffer[Int] = {
    val grid = Vec3Int(
      (size.x + blockSize.x - 1) / blockSize.x,
      (size.y + blockSize.y - 1) / blockSize.y,
      (size.z + blockSize.z - 1) / blockSize.z
    )
    val words = mutable.ArrayBuffer.fill(grid.x * grid.y * grid.z * 2)(0)
    val blockVoxels = blockSize.x * blockSize.y * blockSize.z
    val blockValues = new Array[Long](blockVoxels)
    for (bz <- 0 until grid.z; by <- 0 until grid.y; bx <- 0 until grid.x) {
      var j = 0
      for (z <- 0 until blockSize.z; y <- 0 until blockSize.y; x <- 0 until blockSize.x) {
        val (gx, gy, gz) = (bx * blockSize.x + x, by * blockSize.y + y, bz * blockSize.z + z)
        blockValues(j) =
          if (gx < size.x && gy < size.y && gz < size.z) values((gz * size.y + gy) * size.x + gx) else paddingValue
        j += 1
      }
      val table = blockValues.distinct.sorted
      val bitsNeeded = if (table.length <= 1) 0 else 32 - Integer.numberOfLeadingZeros(table.length - 1)
      val bits = validBitWidths.find(b => b >= bitsNeeded && b >= minBits).get
      val encodedValuesOffset = words.length
      words ++= Array.fill((blockVoxels * bits + 31) / 32)(0)
      if (bits > 0) for (k <- 0 until blockVoxels) {
        val tableIndex = java.util.Arrays.binarySearch(table, blockValues(k))
        val bitPos = k * bits
        words(encodedValuesOffset + bitPos / 32) |= tableIndex << (bitPos % 32)
      }
      val tableOffset = words.length
      table.foreach { v =>
        words += v.toInt
        if (is64) words += (v >>> 32).toInt
      }
      val blockIndex = bx + grid.x * (by + grid.y * bz)
      words(blockIndex * 2) = tableOffset | (bits << 24)
      words(blockIndex * 2 + 1) = encodedValuesOffset
    }
    words
  }

  private def encode(
      channels: Seq[Array[Long]],
      size: Vec3Int,
      blockSize: Vec3Int,
      is64: Boolean,
      minBits: Int = 0,
      paddingValue: Long = 0xdeadbeefL
  ): Array[Byte] = {
    val words = mutable.ArrayBuffer.fill(channels.length)(0)
    channels.zipWithIndex.foreach { case (values, channel) =>
      words(channel) = words.length
      words ++= encodeChannel(values, size, blockSize, is64, minBits, paddingValue)
    }
    toBytes(words.toArray)
  }

  private def toBytes(words: Array[Int]): Array[Byte] = {
    val buffer = ByteBuffer.allocate(words.length * 4).order(ByteOrder.LITTLE_ENDIAN)
    words.foreach(buffer.putInt)
    buffer.array()
  }

  private def toWords(bytes: Array[Byte]): Array[Int] = {
    val words = new Array[Int](bytes.length / 4)
    ByteBuffer.wrap(bytes).order(ByteOrder.LITTLE_ENDIAN).asIntBuffer().get(words)
    words
  }

  private def expectedBytes(channels: Seq[Array[Long]], is64: Boolean): Array[Byte] = {
    val buffer = ByteBuffer.allocate(channels.map(_.length).sum * (if (is64) 8 else 4)).order(ByteOrder.LITTLE_ENDIAN)
    for (values <- channels; v <- values) if (is64) buffer.putLong(v) else buffer.putInt(v.toInt)
    buffer.array()
  }

  private def decode(is64: Boolean)(encoded: Array[Byte], volumeSize: Array[Int], blockSize: Vec3Int): Array[Byte] =
    if (is64) CompressedSegmentation64.decompress(encoded, volumeSize, blockSize)
    else CompressedSegmentation32.decompress(encoded, volumeSize, blockSize)

  // Values clustered in random boxes, so blocks need anything from 0 to 16 bits.
  private def randomVolume(rnd: Random, size: Vec3Int, is64: Boolean): Array[Long] = {
    val volume = new Array[Long](size.x * size.y * size.z)
    def randomId(): Long =
      rnd.nextInt(4) match {
        case 0 => rnd.nextInt(16).toLong
        case 1 => if (is64) Long.MinValue + rnd.nextInt(1000) else 0x80000000L + rnd.nextInt(1000) // >= 2^63 / 2^31
        case 2 => if (is64) -1L - rnd.nextInt(1000) else 0xffffffffL - rnd.nextInt(1000) // close to the maximum
        case _ => if (is64) rnd.nextLong() else rnd.nextInt().toLong & 0xffffffffL
      }
    java.util.Arrays.fill(volume, randomId())
    for (_ <- 0 until rnd.nextInt(6)) {
      val (x0, y0, z0) = (rnd.nextInt(size.x), rnd.nextInt(size.y), rnd.nextInt(size.z))
      val (x1, y1, z1) =
        (x0 + rnd.nextInt(size.x - x0) + 1, y0 + rnd.nextInt(size.y - y0) + 1, z0 + rnd.nextInt(size.z - z0) + 1)
      val noisy = rnd.nextInt(3) == 0
      val id = randomId()
      for (z <- z0 until z1; y <- y0 until y1; x <- x0 until x1)
        volume((z * size.y + y) * size.x + x) = if (noisy) id + rnd.nextInt(300) else id
    }
    volume
  }

  private def assertRoundTrip(
      channels: Seq[Array[Long]],
      size: Vec3Int,
      blockSize: Vec3Int,
      is64: Boolean,
      minBits: Int = 0
  ): Unit = {
    val encoded = encode(channels, size, blockSize, is64, minBits)
    // Exercise both the 3-entry and the 4-entry volume size for single-channel volumes.
    val volumeSize =
      if (channels.length == 1 && size.x % 2 == 0) Array(size.x, size.y, size.z)
      else Array(size.x, size.y, size.z, channels.length)
    val decoded = decode(is64)(encoded, volumeSize, blockSize)
    val expected = expectedBytes(channels, is64)
    assert(
      java.util.Arrays.equals(decoded, expected),
      s"mismatch for size $size, block size $blockSize, ${channels.length} channels, minBits $minBits"
    )
  }

  private val blockSizes =
    Seq(Vec3Int(8, 8, 8), Vec3Int(4, 4, 4), Vec3Int(2, 3, 5), Vec3Int(1, 1, 1), Vec3Int(16, 4, 2), Vec3Int(64, 64, 64))

  private val malformedMessage = "Malformed compressed segmentation data"

  "Compressed segmentation decoding" when {
    for ((is64, label) <- Seq((true, "uint64"), (false, "uint32"))) {
      label should {
        "round-trip random volumes with several channels, block sizes and partial blocks" in {
          val rnd = new Random(if (is64) 64 else 32)
          for (_ <- 0 until 200) {
            val size = Vec3Int(rnd.nextInt(20) + 1, rnd.nextInt(20) + 1, rnd.nextInt(20) + 1)
            val blockSize = blockSizes(rnd.nextInt(blockSizes.length))
            val channels = Seq.fill(rnd.nextInt(3) + 1)(randomVolume(rnd, size, is64))
            assertRoundTrip(channels, size, blockSize, is64)
          }
        }

        "round-trip a 64³ chunk" in {
          val rnd = new Random(7)
          val size = Vec3Int(64, 64, 64)
          assertRoundTrip(Seq(randomVolume(rnd, size, is64)), size, Vec3Int(8, 8, 8), is64)
        }

        "round-trip every allowed bit width" in {
          val rnd = new Random(1)
          val size = Vec3Int(9, 7, 5)
          val values = randomVolume(rnd, size, is64)
          for (minBits <- validBitWidths)
            assertRoundTrip(Seq(values), size, Vec3Int(4, 4, 4), is64, minBits)
        }

        "decode blocks with a single value (encodedBits 0)" in {
          val size = Vec3Int(10, 9, 17)
          val id = if (is64) -2L else 0xfffffffeL // 2^64 - 2 / 2^32 - 2
          val values = Array.fill(size.x * size.y * size.z)(id)
          val encoded = encode(Seq(values), size, Vec3Int(8, 8, 8), is64, paddingValue = id)
          val words = toWords(encoded)
          for (block <- 0 until 2 * 2 * 3) assert(words(1 + block * 2) >>> 24 == 0)
          val decoded = decode(is64)(encoded, Array(size.x, size.y, size.z), Vec3Int(8, 8, 8))
          assert(java.util.Arrays.equals(decoded, expectedBytes(Seq(values), is64)))
        }

        "decode large ids exactly" in {
          val ids =
            if (is64) Array(Long.MinValue, -1L, Long.MaxValue, 1L << 32, (1L << 63) + 0xffffffffL, 0L, 255L, 256L)
            else Array(0x80000000L, 0xffffffffL, 0x7fffffffL, 0L, 16L, 255L, 256L, 0x12345678L)
          val size = Vec3Int(2, 2, 2)
          assertRoundTrip(Seq(ids), size, Vec3Int(2, 2, 2), is64)
          val decoded = decode(is64)(encode(Seq(ids), size, Vec3Int(2, 2, 2), is64), Array(2, 2, 2), Vec3Int(2, 2, 2))
          val buffer = ByteBuffer.wrap(decoded).order(ByteOrder.LITTLE_ENDIAN)
          val readBack =
            ids.indices.map(i => if (is64) buffer.getLong(i * 8) else buffer.getInt(i * 4).toLong & 0xffffffffL)
          assert(readBack == ids.toSeq)
        }

        "fail on truncated input" in {
          val rnd = new Random(3)
          val size = Vec3Int(16, 8, 8)
          val encoded = encode(Seq(randomVolume(rnd, size, is64)), size, Vec3Int(8, 8, 8), is64)
          // Without partial blocks, every table entry is read, so dropping any whole word must fail.
          for (wordsLeft <- Seq(0, 1, 2, 4, encoded.length / 8, encoded.length / 4 - 1)) {
            val truncated = encoded.take(wordsLeft * 4)
            val e = intercept[IllegalArgumentException](
              decode(is64)(truncated, Array(size.x, size.y, size.z), Vec3Int(8, 8, 8))
            )
            assert(e.getMessage.startsWith(malformedMessage))
          }
          for (bytesDropped <- 1 to 3) {
            val e = intercept[IllegalArgumentException](
              decode(is64)(encoded.dropRight(bytesDropped), Array(size.x, size.y, size.z), Vec3Int(8, 8, 8))
            )
            assert(e.getMessage.startsWith(malformedMessage))
          }
        }

        "fail on offsets out of range and invalid bit widths" in {
          val rnd = new Random(4)
          val size = Vec3Int(8, 8, 8)
          val blockSize = Vec3Int(4, 4, 4)
          val values = randomVolume(rnd, size, is64)
          // 16 bits: the index 0xffff is far past any table. 32 bits: the index 0xffffffff is negative as an Int.
          val words = toWords(encode(Seq(values), size, blockSize, is64, minBits = 16))
          val words32 = toWords(encode(Seq(values), size, blockSize, is64, minBits = 32))
          def corrupt(index: Int, value: Int, source: Array[Int] = words): Array[Byte] =
            toBytes(source.updated(index, value))
          val firstHeader = 1 // after the channel offset
          val corruptedInputs = Seq(
            "channel offset past the end" -> corrupt(0, words.length),
            "negative channel offset" -> corrupt(0, -1),
            "table offset past the end" -> corrupt(firstHeader, 0xffffff | (2 << 24)),
            "encoded values offset past the end" -> corrupt(firstHeader + 1, words.length),
            "negative encoded values offset" -> corrupt(firstHeader + 1, -5),
            "bit width 3" -> corrupt(firstHeader, (words(firstHeader) & 0xffffff) | (3 << 24)),
            "bit width 64" -> corrupt(firstHeader, (words(firstHeader) & 0xffffff) | (64 << 24)),
            "table index past the end" -> corrupt(1 + words(firstHeader + 1), -1),
            "32-bit table index 2^32 - 1" -> corrupt(1 + words32(firstHeader + 1), -1, words32),
            // Twice these indices overflows an Int, which must not wrap around to a valid table position.
            "32-bit table index 2^31 - 1" -> corrupt(1 + words32(firstHeader + 1), Int.MaxValue, words32),
            "32-bit table index 2^30" -> corrupt(1 + words32(firstHeader + 1), 1 << 30, words32)
          )
          for ((name, input) <- corruptedInputs) {
            val e = intercept[IllegalArgumentException](decode(is64)(input, Array(8, 8, 8), blockSize))
            assert(e.getMessage.startsWith(malformedMessage), name)
          }
        }

        "reject invalid volume and block sizes" in {
          val encoded = encode(Seq(Array.fill(8)(1L)), Vec3Int(2, 2, 2), Vec3Int(2, 2, 2), is64)
          intercept[IllegalArgumentException](decode(is64)(encoded, Array(2, 2), Vec3Int(2, 2, 2)))
          intercept[IllegalArgumentException](decode(is64)(encoded, Array(2, -2, 2), Vec3Int(2, 2, 2)))
          intercept[IllegalArgumentException](decode(is64)(encoded, Array(2, 2, 2), Vec3Int(0, 2, 2)))
          intercept[IllegalArgumentException](
            decode(is64)(encoded, Array(2, 2, 2), Vec3Int(1024, 1024, 1024))
          )
          intercept[IllegalArgumentException](
            decode(is64)(encoded, Array(65536, 65536, 65536), Vec3Int(2, 2, 2))
          )
          // Products that overflow a Long
          intercept[IllegalArgumentException](
            decode(is64)(encoded, Array(2, 2, 1), Vec3Int(1 << 28, 1 << 20, 1 << 11))
          )
          intercept[IllegalArgumentException](
            decode(is64)(encoded, Array(1 << 21, 1 << 21, 1 << 21), Vec3Int(2, 2, 2))
          )
          intercept[IllegalArgumentException](
            decode(is64)(encoded, Array(Int.MaxValue, 715827883, 3, 1), Vec3Int(2, 2, 2))
          )
        }

        "decode empty volumes to an empty array" in {
          val channelOffsetOnly = toBytes(Array(1))
          assert(decode(is64)(channelOffsetOnly, Array(0, 8, 8), Vec3Int(8, 8, 8)).isEmpty)
          assert(decode(is64)(channelOffsetOnly, Array(0, 1000000, 1000000), Vec3Int(1, 1, 1)).isEmpty)
          assert(decode(is64)(Array.emptyByteArray, Array(8, 8, 8, 0), Vec3Int(8, 8, 8)).isEmpty)
        }
      }
    }
  }
}
