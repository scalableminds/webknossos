package com.scalableminds.webknossos.datastore.datareaders

import com.scalableminds.bloscjava.Blosc
import com.scalableminds.util.geometry.Vec3Int
import com.scalableminds.util.io.ZipIO.GZIPOutputStream
import com.scalableminds.webknossos.datastore.compresso.NativeCompressoCompressor
import com.scalableminds.webknossos.datastore.datareaders.ArrayDataType.ArrayDataType
import com.scalableminds.webknossos.datastore.datareaders.precomputed.compressedsegmentation.{
  CompressedSegmentation32,
  CompressedSegmentation64
}
import org.apache.commons.compress.compressors.zstandard.{ZstdCompressorInputStream, ZstdCompressorOutputStream}
import net.jpountz.lz4.{LZ4Exception, LZ4Factory}
import play.api.libs.json.{Format, JsResult, JsValue, Json}

import java.awt.image.{BufferedImage, DataBufferByte}
import java.io.*
import java.nio.ByteBuffer
import java.nio.ByteOrder.LITTLE_ENDIAN
import java.util.zip.*
import javax.imageio.ImageIO
import javax.imageio.ImageIO.createImageInputStream
import javax.imageio.stream.ImageInputStream

sealed trait CompressionSetting
final case class StringCompressionSetting(x: String) extends CompressionSetting
final case class IntCompressionSetting(x: Int) extends CompressionSetting
final case class BoolCompressionSetting(x: Boolean) extends CompressionSetting

object CompressionSetting {
  implicit object CompressionSettingFormat extends Format[CompressionSetting] {

    override def reads(json: JsValue): JsResult[CompressionSetting] =
      json
        .validate[String]
        .map(StringCompressionSetting(_))
        .orElse(json.validate[Int].map(IntCompressionSetting(_)))
        .orElse(json.validate[Boolean].map(BoolCompressionSetting(_)))

    override def writes(compressionSetting: CompressionSetting): JsValue =
      compressionSetting match {
        case StringCompressionSetting(x) => Json.toJson(x)
        case IntCompressionSetting(x)    => Json.toJson(x)
        case BoolCompressionSetting(x)   => Json.toJson(x)
      }
  }
}

object Compressor {
  // Guards against decompression bombs: crafted chunks that expand to a huge output
  val maxDecompressedBytes: Int = 1024 * 1024 * 1024
}

abstract class Compressor {

  def getId: String

  override def toString: String = getId

  @throws[IOException]
  def compress(input: Array[Byte]): Array[Byte]

  @throws[IOException]
  def decompress(input: Array[Byte]): Array[Byte]

  // For encodings that need the (possibly clipped) shape of the chunk to decode it
  @throws[IOException]
  def decompress(input: Array[Byte], chunkShape: Array[Int]): Array[Byte] = decompress(input)

  @throws[IOException]
  protected def passThrough(is: InputStream, os: OutputStream, maxBytes: Long = Long.MaxValue): Unit = {
    val bytes = new Array[Byte](4096)
    var total = 0L
    var read = is.read(bytes)
    while (read >= 0) {
      total += read
      if (total > maxBytes)
        throw new IOException(s"$getId: decompressed size exceeds limit of $maxBytes bytes")
      if (read > 0)
        os.write(bytes, 0, read)
      read = is.read(bytes)
    }
  }

  @throws[IOException]
  protected def assertDecompressedSizeWithinLimit(decompressedSize: Long): Unit =
    if (decompressedSize > Compressor.maxDecompressedBytes)
      throw new IOException(
        s"$getId: decompressed size $decompressedSize exceeds limit of ${Compressor.maxDecompressedBytes} bytes"
      )

}

class NullCompressor extends Compressor {
  override def getId: String = "NullCompressor"

  @throws[IOException]
  override def compress(input: Array[Byte]): Array[Byte] = input

  @throws[IOException]
  override def decompress(input: Array[Byte]): Array[Byte] = input
}

/** Raw LZ4 block (no frame, no size prefix), as stored in WKW chunks. The block does not record its decompressed size,
  * so the reader has to pass it in (for WKW, the chunk size from the header).
  */
class Lz4Compressor(decompressedSize: Long) extends Compressor {
  override def getId: String = "LZ4Compressor"

  override def compress(input: Array[Byte]): Array[Byte] = Lz4Compressor.compressor.compress(input)

  @throws[IOException]
  override def decompress(input: Array[Byte]): Array[Byte] = {
    if (decompressedSize < 0)
      throw new IOException(s"$getId: invalid decompressed size $decompressedSize")
    assertDecompressedSizeWithinLimit(decompressedSize)
    // Each input byte of an LZ4 block yields at most 255 output bytes. Checked before allocating, so that a tiny corrupt
    // chunk cannot make us allocate a buffer of the (up to 1 GiB) size the header claims.
    if (decompressedSize > Lz4Compressor.maxExpansionRatio * input.length)
      throw new IOException(
        s"$getId: ${input.length} input bytes cannot decompress to the expected $decompressedSize bytes"
      )
    val output = new Array[Byte](decompressedSize.toInt)
    // The safe decompressor fails unless the block ends exactly at the end of the input, and never writes past output.
    val bytesWritten =
      try Lz4Compressor.decompressor.decompress(input, 0, input.length, output, 0, output.length)
      catch {
        case e: LZ4Exception => throw new IOException(s"$getId: corrupt input: ${e.getMessage}", e)
      }
    if (bytesWritten != output.length)
      throw new IOException(s"$getId: decompressed $bytesWritten bytes, expected ${output.length}")
    output
  }

}

object Lz4Compressor {
  private val maxExpansionRatio = 255L

  // Native (JNI) implementation if lz4-java is on the system class path (as in production) or its native library is
  // already loaded, pure Java otherwise (e.g. under sbt). Both are thread-safe.
  private lazy val factory = LZ4Factory.fastestInstance()
  private lazy val compressor = factory.fastCompressor()
  private lazy val decompressor = factory.safeDecompressor()
}

class ZlibCompressor(val properties: Map[String, CompressionSetting]) extends Compressor {
  val level: Int = properties.get("level") match {
    case None                                        => 1 // default value
    case Some(IntCompressionSetting(levelInt))       => validateLevel(levelInt)
    case Some(StringCompressionSetting(levelString)) => validateLevel(levelString.toInt)
    case _ => throw new IllegalArgumentException("Invalid compression level: " + level)
  }

  override def toString: String = "compressor=" + getId + "/level=" + level

  private def validateLevel(level: Int): Int = { // see new Deflater().setLevel(level);
    if (level < 0 || level > 9)
      throw new IllegalArgumentException("Invalid compression level: " + level)
    level
  }

  override def getId = "zlib"

  @throws[IOException]
  override def compress(input: Array[Byte]): Array[Byte] = {
    val is = new ByteArrayInputStream(input)
    val os = new ByteArrayOutputStream()
    val dos = new DeflaterOutputStream(os, new Deflater(level))
    try passThrough(is, dos)
    finally if (dos != null) dos.close()
    os.toByteArray
  }

  @throws[IOException]
  override def decompress(input: Array[Byte]): Array[Byte] = {
    val is = new ByteArrayInputStream(input)
    val os = new ByteArrayOutputStream()
    val iis = new InflaterInputStream(is, new Inflater)
    try passThrough(iis, os, Compressor.maxDecompressedBytes)
    finally if (iis != null) iis.close()
    os.toByteArray
  }
}

class GzipCompressor(val properties: Map[String, CompressionSetting]) extends Compressor {
  val level: Int = properties.get("level") match {
    case None                                        => 1 // default value
    case Some(IntCompressionSetting(levelInt))       => validateLevel(levelInt)
    case Some(StringCompressionSetting(levelString)) => validateLevel(levelString.toInt)
    case _ => throw new IllegalArgumentException("Invalid compression level: " + level)
  }

  override def toString: String = "compressor=" + getId + "/level=" + level

  private def validateLevel(level: Int): Int = { // see new Deflater().setLevel(level);
    if (level != -1 && (level < 0 || level > 9))
      throw new IllegalArgumentException("Invalid compression level: " + level)
    level
  }

  override def getId = "gzip"

  @throws[IOException]
  override def compress(input: Array[Byte]): Array[Byte] = {
    val is = new ByteArrayInputStream(input)
    val os = new ByteArrayOutputStream()

    val dos = new GZIPOutputStream(os, level)
    try passThrough(is, dos)
    finally if (dos != null) dos.close()
    os.toByteArray
  }

  @throws[IOException]
  override def decompress(input: Array[Byte]): Array[Byte] = {
    val is = new ByteArrayInputStream(input)
    val os = new ByteArrayOutputStream()
    val iis = new GZIPInputStream(is)
    try passThrough(iis, os, Compressor.maxDecompressedBytes)
    finally if (iis != null) iis.close()
    os.toByteArray
  }
}

object BloscCompressor {
  val keyCname = "cname"
  val defaultCname = Blosc.Compressor.LZ4
  val keyClevel = "clevel"
  val defaultCLevel = 5
  val keyShuffle = "shuffle"
  val defaultShuffle = Blosc.Shuffle.BYTE_SHUFFLE
  val keyBlocksize = "blocksize"
  val defaultBlocksize = 0
  val supportedCnames: List[String] = Blosc.Compressor.values().map(_.getValue).toList
  val keyTypesize = "typesize"
  val defaultTypesize = 1
}

class BloscCompressor(val properties: Map[String, CompressionSetting]) extends Compressor {
  val cname: Blosc.Compressor = properties.get(BloscCompressor.keyCname) match {
    case None                                        => BloscCompressor.defaultCname
    case Some(StringCompressionSetting(cnameString)) => validateCname(cnameString)
    case _                                           => throw new IllegalArgumentException("Blosc cname must be string")
  }

  private def validateCname(cname: String): Blosc.Compressor = {
    val validatedCname = Blosc.Compressor.fromString(cname)
    if (validatedCname == null)
      throw new IllegalArgumentException(
        "blosc: compressor not supported: '" + cname + "'; expected one of " +
          BloscCompressor.supportedCnames.mkString(",")
      )
    validatedCname
  }

  val clevel: Int = properties.get(BloscCompressor.keyClevel) match {
    case None                                         => BloscCompressor.defaultCLevel
    case Some(StringCompressionSetting(clevelString)) => validateClevel(clevelString.toInt)
    case Some(IntCompressionSetting(clevelInt))       => validateClevel(clevelInt)
    case _ => throw new IllegalArgumentException("Blosc clevel must be int or string")
  }

  private def validateClevel(clevel: Int): Int = {
    if (clevel < 0 || clevel > 9)
      throw new IllegalArgumentException("blosc: clevel parameter must be between 0 and 9 but was: " + clevel)
    clevel
  }

  val typesize: Int = properties.get(BloscCompressor.keyTypesize) match {
    case None                                           => BloscCompressor.defaultTypesize
    case Some(StringCompressionSetting(typeSizeString)) => typeSizeString.toInt
    case Some(IntCompressionSetting(typeSizeInt))       => typeSizeInt
    case _ => throw new IllegalArgumentException("Blosc typesize must be int or string")
  }

  val shuffle: Blosc.Shuffle = properties.get(BloscCompressor.keyShuffle) match {
    case None                                          => BloscCompressor.defaultShuffle
    case Some(StringCompressionSetting(shuffleString)) => validateShuffleStr(shuffleString)
    case Some(IntCompressionSetting(shuffleInt))       => validateShuffleInt(shuffleInt)
    case _ => throw new IllegalArgumentException("Blosc shuffle must be int or string")
  }

  private def validateShuffleStr(shuffle: String): Blosc.Shuffle = {
    val supportedShuffleNames =
      List("noshuffle", "shuffle", "bitshuffle")

    val validatedShuffle = Blosc.Shuffle.fromString(shuffle)
    if (validatedShuffle == null)
      throw new IllegalArgumentException(
        f"blosc: shuffle type '$shuffle' not supported. Expected one of ${supportedShuffleNames.mkString(",")}"
      )
    validatedShuffle
  }

  private def validateShuffleInt(shuffle: Int): Blosc.Shuffle = {
    val supportedShuffleNames =
      List("-1 (AUTOSHUFFLE)", " 0 (NOSHUFFLE)", "1 (BYTESHUFFLE)", "2 (BITSHUFFLE)")

    val newShuffle = if (shuffle == -1) {
      if (typesize == 1)
        2
      else
        1
    } else shuffle

    val validatedShuffle = Blosc.Shuffle.fromInt(newShuffle)
    if (validatedShuffle == null)
      throw new IllegalArgumentException(
        f"blosc: shuffle type '$shuffle' not supported. Expected one of ${supportedShuffleNames.mkString(",")}"
      )
    validatedShuffle
  }

  val blocksize: Int = properties.get(BloscCompressor.keyBlocksize) match {
    case None                                            => BloscCompressor.defaultBlocksize
    case Some(StringCompressionSetting(blockSizeString)) => blockSizeString.toInt
    case Some(IntCompressionSetting(blockSizeInt))       => blockSizeInt
    case _ => throw new IllegalArgumentException("Blosc blocksize must be int or string")
  }

  override def getId = "blosc"

  override def toString: String =
    "compressor=" + getId + "/cname=" + cname + "/clevel=" + clevel.toString + "/blocksize=" + blocksize + "/shuffle=" + shuffle + "/typesize=" + typesize

  @throws[IOException]
  override def compress(input: Array[Byte]): Array[Byte] =
    Blosc.compress(input, typesize, cname, clevel, shuffle, blocksize, 1)

  @throws[IOException]
  override def decompress(input: Array[Byte]): Array[Byte] = {
    // Blosc header: version, versionlz, flags, typesize (1 byte each),
    // then nbytes (uncompressed size), blocksize, cbytes (compressed size) as uint32 LE each
    if (input.length < 16)
      throw new IOException(s"blosc: input of ${input.length} bytes is too short for the header")
    val header = ByteBuffer.wrap(input).order(LITTLE_ENDIAN)
    assertDecompressedSizeWithinLimit(Integer.toUnsignedLong(header.getInt(4)))
    // c-blosc trusts cbytes, so a larger value than the actual input would make it read past the buffer
    val compressedSize = Integer.toUnsignedLong(header.getInt(12))
    if (compressedSize > input.length)
      throw new IOException(s"blosc: header claims $compressedSize compressed bytes, but input has ${input.length}")
    Blosc.decompress(input, 1)
  }

}

class JpegCompressor() extends Compressor {

  override def getId = "jpeg"

  override def toString: String = getId

  @throws[IOException]
  override def compress(input: Array[Byte]): Array[Byte] = ???

  // Upper bound for the number of bytes per pixel of a decoded JPEG (CMYK)
  private val maxBytesPerPixel = 4

  @throws[IOException]
  override def decompress(input: Array[Byte]): Array[Byte] = {
    val iis: ImageInputStream = createImageInputStream(new ByteArrayInputStream(input))
    val bi: BufferedImage =
      try {
        val readers = ImageIO.getImageReaders(iis)
        if (!readers.hasNext) throw new IOException("jpeg: no image reader found for input")
        val reader = readers.next()
        try {
          reader.setInput(iis)
          assertDecompressedSizeWithinLimit(reader.getWidth(0).toLong * reader.getHeight(0) * maxBytesPerPixel)
          reader.read(0)
        } finally reader.dispose()
      } finally iis.close()
    val raster = bi.getRaster
    val dbb: DataBufferByte = raster.getDataBuffer.asInstanceOf[DataBufferByte]
    dbb.getData
  }
}

class CompressoCompressor extends Compressor {
  override def getId = "compresso"

  override def toString: String = getId

  @throws[IOException]
  override def compress(input: Array[Byte]): Array[Byte] = ???

  @throws[IOException]
  override def decompress(input: Array[Byte]): Array[Byte] =
    new NativeCompressoCompressor().decompress(input, Compressor.maxDecompressedBytes)

}

class CompressedSegmentationCompressor(dataType: ArrayDataType, blockSize: Vec3Int) extends Compressor {
  override def getId: String = "compressedsegmentation"

  override def toString: String = s"compressor=$getId/dataType=${dataType.toString}"

  override def decompress(input: Array[Byte]): Array[Byte] =
    throw new UnsupportedOperationException(
      "Compressed segmentation can only be decompressed with a known chunk shape."
    )

  override def decompress(input: Array[Byte], chunkShape: Array[Int]): Array[Byte] =
    dataType match {
      case ArrayDataType.u4 =>
        CompressedSegmentation32.decompress(input, chunkShape, blockSize)
      case ArrayDataType.u8 =>
        CompressedSegmentation64.decompress(input, chunkShape, blockSize)
      case _ =>
        throw new UnsupportedOperationException("Can not use compressed segmentation for datatypes other than u4, u8.")
    }

  override def compress(input: Array[Byte]): Array[Byte] = ???
}

class ZstdCompressor(level: Int, checksum: Boolean) extends Compressor {
  override def getId: String = "zstd"

  override def toString: String = s"compressor=$getId/level=$level/checksum=$checksum"

  override def compress(input: Array[Byte]): Array[Byte] = {
    val is = new ByteArrayInputStream(input)
    val os = new ByteArrayOutputStream()
    val zstd = ZstdCompressorOutputStream.builder
      .setOutputStream(os)
      .setLevel(level)
      .setCloseFrameOnFlush(true)
      .setChecksum(checksum)
      .get()
    try passThrough(is, zstd)
    finally if (zstd != null) zstd.close()
    os.toByteArray
  }

  override def decompress(input: Array[Byte]): Array[Byte] = {
    val is = new ByteArrayInputStream(input)
    val os = new ByteArrayOutputStream()
    val zstd = new ZstdCompressorInputStream(is)
    try passThrough(zstd, os, Compressor.maxDecompressedBytes)
    finally if (zstd != null) zstd.close()
    os.toByteArray
  }
}

class ChainedCompressor(compressors: Seq[Compressor]) extends Compressor {
  override def getId: String = "chainedcompressor"

  override def toString: String = s"compressor=$getId${compressors.map(_.toString).mkString("/nextCompressor->")}"

  override def compress(input: Array[Byte]): Array[Byte] =
    compressors.foldLeft(input)((bytes, c) => c.compress(bytes))

  override def decompress(input: Array[Byte]): Array[Byte] =
    compressors.foldRight(input)((c, bytes) => c.decompress(bytes))

  override def decompress(input: Array[Byte], chunkShape: Array[Int]): Array[Byte] =
    compressors.foldRight(input)((c, bytes) => c.decompress(bytes, chunkShape))

}
