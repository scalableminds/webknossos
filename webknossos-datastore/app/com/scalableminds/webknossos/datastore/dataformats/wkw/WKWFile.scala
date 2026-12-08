package com.scalableminds.webknossos.datastore.dataformats.wkw

import java.io.*
import org.apache.commons.io.IOUtils
import com.google.common.io.LittleEndianDataInputStream
import com.scalableminds.util.box.{Box, Failure, Full}
import com.scalableminds.util.tools.Fox
import com.scalableminds.util.tools.Fox.toFox
import net.jpountz.lz4.LZ4Factory
import Box.tryo

import scala.concurrent.ExecutionContext

trait WKWCompressionHelper {

  protected def error(msg: String): String =
    s"""Error processing WKW file: $msg."""

  protected def error(msg: String, expected: Any, actual: Any): String =
    s"""Error processing WKW file: $msg [expected: $expected, actual: $actual]."""

  private lazy val lz4FastCompressor = LZ4Factory.fastestInstance().fastCompressor()

  private lazy val lz4HighCompressor = LZ4Factory.fastestInstance().highCompressor()

  protected def compressChunk(targetChunkType: ChunkType.Value)(rawChunk: Array[Byte]): Box[Array[Byte]] = {
    val result = targetChunkType match {
      case ChunkType.LZ4 | ChunkType.LZ4HC =>
        val compressor = if (targetChunkType == ChunkType.LZ4) lz4FastCompressor else lz4HighCompressor
        val maxCompressedLength = compressor.maxCompressedLength(rawChunk.length)
        val compressedChunk = Array.ofDim[Byte](maxCompressedLength)
        tryo(compressor.compress(rawChunk, compressedChunk)).map { compressedLength =>
          compressedChunk.slice(0, compressedLength)
        }
      case ChunkType.Raw =>
        Full(rawChunk)
      case _ =>
        Failure(error("Invalid targetChunkType for compression"))
    }
    result
  }
}

object WKWFile extends WKWCompressionHelper {

  def read[T](
      is: InputStream
  )(f: (WKWHeader, Iterator[Array[Byte]]) => Fox[T])(implicit ec: ExecutionContext): Fox[T] = {
    val dataStream = new LittleEndianDataInputStream(is)
    for {
      header <- WKWHeader(dataStream, readJumpTable = true).toFox
      blockIterator = header.blockLengths.flatMap { blockLength =>
        val data: Array[Byte] = IOUtils.toByteArray(dataStream, blockLength)
        // Same decompressor (and size checks) as for reading WKW datasets
        if (header.isCompressed) tryo(header.compressorImpl.decompress(data)) ?~> error("Could not decompress chunk")
        else Full(data)
      }
      result <- f(header, blockIterator)
    } yield result
  }

  def write(os: OutputStream, header: WKWHeader, blocks: Iterator[Array[Byte]]): Box[Unit] = {
    val dataBuffer = new ByteArrayOutputStream()
    (0 until header.numChunksPerShard)
      .foldLeft[Box[Array[Int]]](Full(Array.emptyIntArray)) {
        case (Full(chunkLengths), _) =>
          if (blocks.hasNext) {
            val data = blocks.next()
            for {
              _ <- Box.fromBool(data.length == header.numBytesPerChunk) ?~> error(
                "Unexpected chunk size",
                header.numBytesPerChunk,
                data.length
              )
              compressedChunk <- if (header.isCompressed) compressChunk(header.blockType)(data) else Full(data)
              _ <- tryo(dataBuffer.write(compressedChunk))
            } yield chunkLengths :+ compressedChunk.length
          } else {
            Failure("No more chunks in iterator.")
          }
        case (f, _) =>
          f
      }
      .map { chunkLengths =>
        val jumpTable =
          if (header.isCompressed) chunkLengths.map(_.toLong).scan(header.dataOffset)(_ + _)
          else Array(header.dataOffset)
        header.copy(jumpTable = jumpTable).writeTo(new DataOutputStream(os))
        dataBuffer.flush()
        dataBuffer.writeTo(os)
        dataBuffer.close()
      }
  }
}
