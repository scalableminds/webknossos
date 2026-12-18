package backend

import com.google.common.io.LittleEndianDataInputStream
import com.scalableminds.util.tools.Fox
import com.scalableminds.webknossos.datastore.dataformats.wkw.{ChunkType, WKWFile, WKWHeader}
import com.scalableminds.webknossos.datastore.datareaders.{ArrayDataType, Compressor, Lz4Compressor}
import net.jpountz.lz4.LZ4Factory
import org.apache.commons.compress.compressors.lz4.{BlockLZ4CompressorInputStream, BlockLZ4CompressorOutputStream}
import org.apache.commons.io.IOUtils
import org.scalatestplus.play.PlaySpec

import java.io.{ByteArrayInputStream, ByteArrayOutputStream, IOException}
import java.nio.{ByteBuffer, ByteOrder}
import java.util.zip.ZipFile
import scala.concurrent.Await
import scala.concurrent.ExecutionContext.Implicits.global
import scala.concurrent.duration.*
import scala.util.{Random, Using}

class Lz4CompressorTestSuite extends PlaySpec {

  private val chunkVoxels = 32 * 32 * 32

  // Smooth field plus noise, like EM intensities: barely compressible
  private def emLikeChunk(seed: Int): Array[Byte] = {
    val rnd = new Random(seed)
    var v = 128.0
    Array.tabulate(chunkVoxels) { i =>
      v = 0.9 * v + 0.1 * (128 + 60 * math.sin(i / 300.0)) + rnd.nextGaussian() * 6
      math.max(0, math.min(255, v)).toInt.toByte
    }
  }

  // Blocky uint32 labels, like a segmentation: highly compressible
  private def segmentationChunk: Array[Byte] = {
    val buffer = ByteBuffer.allocate(chunkVoxels * 4).order(ByteOrder.LITTLE_ENDIAN)
    for (i <- 0 until chunkVoxels) {
      val (x, y, z) = (i % 32, (i / 32) % 32, i / 1024)
      buffer.putInt(1000 + x / 9 + 5 * (y / 7) + 31 * (z / 6))
    }
    buffer.array()
  }

  private def randomChunk(size: Int): Array[Byte] = {
    val bytes = new Array[Byte](size)
    new Random(7).nextBytes(bytes)
    bytes
  }

  private val chunks: Seq[(String, Array[Byte])] = Seq(
    "EM-like uint8" -> emLikeChunk(5),
    "segmentation uint32" -> segmentationChunk,
    "incompressible" -> randomChunk(chunkVoxels),
    "all zeros" -> new Array[Byte](chunkVoxels * 8),
    "single byte" -> Array[Byte](42)
  )

  // The previous implementation (commons-compress block streams), kept here as the compatibility reference
  private def commonsCompress(input: Array[Byte]): Array[Byte] = {
    val os = new ByteArrayOutputStream()
    Using.resource(new BlockLZ4CompressorOutputStream(os))(_.write(input))
    os.toByteArray
  }

  private def commonsDecompress(input: Array[Byte]): Array[Byte] =
    Using.resource(new BlockLZ4CompressorInputStream(new ByteArrayInputStream(input)))(IOUtils.toByteArray)

  "Lz4Compressor" should {
    "round-trip chunks" in {
      for ((label, raw) <- chunks) {
        val compressor = new Lz4Compressor(raw.length)
        assert(compressor.decompress(compressor.compress(raw)).sameElements(raw), label)
      }
    }

    "decompress blocks written by the previous commons-compress implementation" in {
      for ((label, raw) <- chunks)
        assert(new Lz4Compressor(raw.length).decompress(commonsCompress(raw)).sameElements(raw), label)
    }

    "write blocks the previous commons-compress implementation can read" in {
      for ((label, raw) <- chunks)
        assert(commonsDecompress(new Lz4Compressor(raw.length).compress(raw)).sameElements(raw), label)
    }

    "decompress LZ4HC blocks, as written for WKW block type LZ4HC" in {
      val highCompressor = LZ4Factory.safeInstance().highCompressor()
      for ((label, raw) <- chunks)
        assert(new Lz4Compressor(raw.length).decompress(highCompressor.compress(raw)).sameElements(raw), label)
    }

    "decompress the LZ4 chunks of the WKW test dataset like the previous implementation" in {
      val (header, compressedChunks) = Using.resource(new ZipFile("test/dataset/test-dataset.zip")) { zip =>
        val is = zip.getInputStream(zip.getEntry("test-dataset/segmentation/1/z0/y0/x0.wkw"))
        val fileBytes = IOUtils.toByteArray(is)
        val header =
          WKWHeader(new LittleEndianDataInputStream(new ByteArrayInputStream(fileBytes)), readJumpTable = true)
            .getOrElse(fail("Could not read WKW header"))
        val compressedChunks =
          header.jumpTable.sliding(2).map(offsets => fileBytes.slice(offsets(0).toInt, offsets(1).toInt)).toSeq
        (header, compressedChunks)
      }
      assert(header.blockType == ChunkType.LZ4)
      assert(header.dataType == ArrayDataType.u4)
      assert(compressedChunks.length == header.numChunksPerShard)
      val compressor = header.compressorImpl
      assert(compressor.isInstanceOf[Lz4Compressor])

      var maxSegmentId = 0L
      for (compressed <- compressedChunks) {
        val decompressed = compressor.decompress(compressed, header.chunkShape)
        assert(decompressed.length == header.numBytesPerChunk)
        assert(decompressed.sameElements(commonsDecompress(compressed)))
        val ids = ByteBuffer.wrap(decompressed).order(ByteOrder.LITTLE_ENDIAN).asIntBuffer()
        while (ids.hasRemaining) maxSegmentId = math.max(maxSegmentId, Integer.toUnsignedLong(ids.get()))
      }
      // largestSegmentId from the dataset's datasource-properties.json
      assert(maxSegmentId == 176)
    }

    "fail cleanly on corrupt input" in {
      val raw = emLikeChunk(1)
      val compressor = new Lz4Compressor(raw.length)
      val compressed = compressor.compress(raw)
      def corruptInputMessage(input: Array[Byte], c: Compressor = compressor): String =
        intercept[IOException](c.decompress(input)).getMessage
      assert(corruptInputMessage(compressed.dropRight(1)).contains("corrupt input"))
      assert(corruptInputMessage(compressed.take(compressed.length / 2)).contains("corrupt input"))
      assert(corruptInputMessage(compressed ++ Array[Byte](0, 1, 2)).contains("corrupt input"))
      assert(corruptInputMessage(randomChunk(1000)).contains("corrupt input"))
      // A match whose offset points before the start of the output
      assert(
        corruptInputMessage(Array[Byte](0x1f, 0x41, 0xff.toByte, 0xff.toByte, 0, 0), new Lz4Compressor(100))
          .contains("corrupt input")
      )
    }

    "fail cleanly if the block does not decompress to the expected size" in {
      val raw = segmentationChunk
      val compressed = new Lz4Compressor(raw.length).compress(raw)
      // Too much output for the buffer
      assert(
        intercept[IOException](new Lz4Compressor(raw.length - 1).decompress(compressed)).getMessage
          .contains("corrupt input")
      )
      assert(
        intercept[IOException](new Lz4Compressor(raw.length + 1).decompress(compressed)).getMessage
          .contains(s"decompressed ${raw.length} bytes, expected ${raw.length + 1}")
      )
    }

    "refuse sizes the input cannot expand to before allocating" in {
      val raw = new Array[Byte](chunkVoxels)
      val compressed = new Lz4Compressor(raw.length).compress(raw)
      // All zeros compress about as well as LZ4 can, but 16 MiB from these few hundred bytes is impossible
      val implausibleMessage =
        intercept[IOException](new Lz4Compressor(16L * 1024 * 1024).decompress(compressed)).getMessage
      assert(implausibleMessage.contains("cannot decompress to the expected"))
      assert(
        intercept[IOException](new Lz4Compressor(16).decompress(Array.emptyByteArray)).getMessage
          .contains("cannot decompress to the expected")
      )
    }

    "refuse decompressed sizes beyond the limit or negative" in {
      // Large enough input for the ratio check to pass, so that only the limit can reject it
      val input = new Array[Byte](Compressor.maxDecompressedBytes / 255 + 1)
      def message(size: Long): String = intercept[IOException](new Lz4Compressor(size).decompress(input)).getMessage
      assert(message(Compressor.maxDecompressedBytes.toLong + 1).contains("exceeds limit"))
      assert(message(Long.MaxValue).contains("exceeds limit"))
      assert(message(-1).contains("invalid decompressed size"))
    }

    "compute the WKW chunk size without Int overflow" in {
      // 512³ voxels × 33 bytes: 4.4 GB, which wraps around to 128 MiB in Int arithmetic
      val hugeHeader = WKWHeader(1, 512, ChunkType.LZ4, ArrayDataType.u1, 33)
      assert(hugeHeader.numBytesPerChunk == 128 * 1024 * 1024)
      val input = new Array[Byte](Compressor.maxDecompressedBytes / 255 + 1)
      assert(intercept[IOException](hugeHeader.compressorImpl.decompress(input)).getMessage.contains("exceeds limit"))
    }

    "reject WKW headers whose voxel size does not fit the voxel type" in {
      def headerBytes(voxelType: Int, voxelSize: Int): Array[Byte] =
        "WKW".getBytes ++ Array[Byte](1, 0x15, ChunkType.LZ4.id.toByte, voxelType.toByte, voxelSize.toByte) ++
          new Array[Byte](8 * 2)
      def parse(bytes: Array[Byte]) =
        WKWHeader(new LittleEndianDataInputStream(new ByteArrayInputStream(bytes)), readJumpTable = false)
      // uint16 with 3 bytes per voxel, and 0 bytes per voxel
      assert(parse(headerBytes(voxelType = 2, voxelSize = 3)).isEmpty)
      assert(parse(headerBytes(voxelType = 2, voxelSize = 0)).isEmpty)
      // uint16 with 2 channels
      assert(parse(headerBytes(voxelType = 2, voxelSize = 4)).toOption.map(_.numChannels).contains(2))
    }

    "read WKW files (as in volume annotation uploads) written with LZ4 and LZ4HC" in {
      for (chunkType <- Seq(ChunkType.LZ4, ChunkType.LZ4HC)) {
        val header = WKWHeader(1, 32, chunkType, ArrayDataType.u4, 1)
        val raw = segmentationChunk
        val os = new ByteArrayOutputStream()
        assert(WKWFile.write(os, header, Iterator(raw)).isDefined)
        val chunks = Await.result(
          WKWFile
            .read(new ByteArrayInputStream(os.toByteArray))((_, blocks) => Fox.successful(blocks.toList))
            .futureBox,
          10.seconds
        )
        assert(chunks.toOption.exists(c => c.length == 1 && c.head.sameElements(raw)), chunkType)
        // and other LZ4 block readers can read the written chunk
        // 8 header bytes, then a jump table with numChunksPerShard + 1 entries
        val compressedChunk = os.toByteArray.drop(8 + 8 * (header.numChunksPerShard + 1))
        assert(commonsDecompress(compressedChunk).sameElements(raw), chunkType)
      }
    }
  }
}
