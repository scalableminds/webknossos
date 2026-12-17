package com.scalableminds.webknossos.datastore.datareaders.precomputed.compressedsegmentation

import com.scalableminds.util.geometry.Vec3Int
import com.scalableminds.util.tools.MathUtils.ceilDiv

import java.nio.{ByteBuffer, ByteOrder}

// Implementation of compressed segmentation as specified in:
// https://github.com/google/neuroglancer/tree/master/src/neuroglancer/sliceview/compressed_segmentation
// For a reference implementation, see also:
// https://github.com/janelia-flyem/compressedseg

sealed abstract class CompressedSegmentation(bytesPerValue: Int) {

  val defaultBlockSize: Vec3Int = Vec3Int(8, 8, 8)

  private val blockHeaderWords = 2
  private val tableEntryWords = bytesPerValue / 4
  private val is64Bit = bytesPerValue == 8

  /** @param volumeSize
    *   [x, y, z] or [x, y, z, channels]
    * @return
    *   the decoded values as little-endian bytes, x fastest, channels outermost
    */
  def decompress(encodedBytes: Array[Byte], volumeSize: Array[Int], blockSize: Vec3Int): Array[Byte] = {
    require(
      volumeSize.length == 3 || volumeSize.length == 4,
      s"Compressed segmentation volume size must have 3 or 4 entries, got ${volumeSize.mkString("[", ", ", "]")}"
    )
    val numChannels = if (volumeSize.length == 4) volumeSize(3) else 1
    require(
      volumeSize.forall(_ >= 0),
      s"Compressed segmentation volume size must not be negative, got ${volumeSize.mkString("[", ", ", "]")}"
    )
    require(
      blockSize.x > 0 && blockSize.y > 0 && blockSize.z > 0,
      s"Compressed segmentation block size must be positive, got $blockSize"
    )
    // Bit positions within a block are computed as Int.
    require(
      productAtMost(Int.MaxValue, blockSize.x, blockSize.y, blockSize.z, 32),
      s"Compressed segmentation block size $blockSize is too large"
    )
    require(
      productAtMost(Int.MaxValue - 8, volumeSize(0), volumeSize(1), volumeSize(2), numChannels, bytesPerValue),
      s"Compressed segmentation volume ${volumeSize.mkString("[", ", ", "]")} is too large to decode into one array"
    )
    if (volumeSize.contains(0)) Array.emptyByteArray
    else decompressChannels(encodedBytes, volumeSize, numChannels, blockSize)
  }

  private def decompressChannels(
      encodedBytes: Array[Byte],
      volumeSize: Array[Int],
      numChannels: Int,
      blockSize: Vec3Int
  ): Array[Byte] = {
    if (encodedBytes.length % 4 != 0)
      throw malformed(s"length ${encodedBytes.length} is not a multiple of 4 bytes")
    // Fits into an Int, see the size check in decompress.
    val voxelsPerChannel = volumeSize(0) * volumeSize(1) * volumeSize(2)

    val input = new Array[Int](encodedBytes.length / 4)
    ByteBuffer.wrap(encodedBytes).order(ByteOrder.LITTLE_ENDIAN).asIntBuffer().get(input)
    val output =
      ByteBuffer.wrap(new Array[Byte](voxelsPerChannel * numChannels * bytesPerValue)).order(ByteOrder.LITTLE_ENDIAN)

    if (input.length < numChannels)
      throw malformed(s"${input.length} words of input are too short for the offsets of $numChannels channels")
    var channel = 0
    while (channel < numChannels) {
      decompressChannel(input, input(channel), volumeSize, blockSize, output, channel * voxelsPerChannel)
      channel += 1
    }
    output.array()
  }

  private def decompressChannel(
      input: Array[Int],
      channelStart: Int,
      volumeSize: Array[Int],
      blockSize: Vec3Int,
      output: ByteBuffer,
      outputVoxelOffset: Int
  ): Unit = {
    if (channelStart < 0 || channelStart >= input.length)
      throw malformed(s"channel offset $channelStart is outside of the ${input.length} words of input")
    val sizeX = volumeSize(0)
    val sizeY = volumeSize(1)
    val sizeZ = volumeSize(2)
    val gridX = ceilDiv(sizeX, blockSize.x)
    val gridY = ceilDiv(sizeY, blockSize.y)
    val gridZ = ceilDiv(sizeZ, blockSize.z)

    var blockZ = 0
    while (blockZ < gridZ) {
      val zMin = blockZ * blockSize.z
      val zMax = math.min(zMin + blockSize.z, sizeZ)
      var blockY = 0
      while (blockY < gridY) {
        val yMin = blockY * blockSize.y
        val yMax = math.min(yMin + blockSize.y, sizeY)
        var blockX = 0
        while (blockX < gridX) {
          val xMin = blockX * blockSize.x
          val xMax = math.min(xMin + blockSize.x, sizeX)

          // No overflow: the block count is at most the voxel count, which is below 2^29.
          val headerStart = channelStart + (blockX + gridX * (blockY + gridY * blockZ)) * blockHeaderWords
          if (headerStart + 1 >= input.length)
            throw malformed(s"block header at word $headerStart is outside of the ${input.length} words of input")
          val header = input(headerStart)
          val tableStart = channelStart + (header & 0xffffff)
          // Negative if the table starts past the end of the input, so that every table index is rejected below.
          val tableEntries = (input.length - tableStart) / tableEntryWords
          val encodedBits = header >>> 24
          if (encodedBits > 32 || (encodedBits & (encodedBits - 1)) != 0)
            throw malformed(s"invalid encoded bit width $encodedBits, expected one of 0, 1, 2, 4, 8, 16, 32")
          val encodedValuesOffset = input(headerStart + 1)
          if (encodedValuesOffset < 0 || encodedValuesOffset > input.length - channelStart)
            throw malformed(s"encoded values offset $encodedValuesOffset is outside of the input")
          val encodedValuesStart = channelStart + encodedValuesOffset
          if (encodedBits > 0) {
            // Bit positions only grow while decoding a block, so the last decoded voxel reads the last word.
            val lastBitPos =
              (blockSize.x * ((zMax - 1 - zMin) * blockSize.y + (yMax - 1 - yMin)) + (xMax - 1 - xMin)) * encodedBits
            if (encodedValuesStart + (lastBitPos >>> 5) >= input.length)
              throw malformed(s"encoded values starting at word $encodedValuesStart run past the end of the input")
          }
          val bitMask = if (encodedBits == 32) -1 else (1 << encodedBits) - 1

          var z = zMin
          while (z < zMax) {
            var y = yMin
            while (y < yMax) {
              var outIndex = outputVoxelOffset + (z * sizeY + y) * sizeX + xMin
              var bitPos = blockSize.x * ((z - zMin) * blockSize.y + (y - yMin)) * encodedBits
              var x = xMin
              while (x < xMax) {
                val tableIndex =
                  if (encodedBits == 0) 0
                  else (input(encodedValuesStart + (bitPos >>> 5)) >>> (bitPos & 31)) & bitMask
                // A 32-bit encoded index can be negative as an Int.
                if (tableIndex < 0 || tableIndex >= tableEntries)
                  throw malformed(s"table index ${tableIndex & 0xffffffffL} is outside of the input")
                if (is64Bit) {
                  val tablePos = tableStart + tableIndex * 2
                  output.putLong(outIndex * 8, (input(tablePos) & 0xffffffffL) | (input(tablePos + 1).toLong << 32))
                } else {
                  output.putInt(outIndex * 4, input(tableStart + tableIndex))
                }
                bitPos += encodedBits
                outIndex += 1
                x += 1
              }
              y += 1
            }
            z += 1
          }
          blockX += 1
        }
        blockY += 1
      }
      blockZ += 1
    }
  }

  // Non-negative factors only; never overflows.
  private def productAtMost(limit: Long, factors: Int*): Boolean =
    factors.contains(0) || factors.foldLeft(1L)((product, factor) =>
      if (product > limit / factor) limit + 1 else product * factor
    ) <= limit

  private def malformed(reason: String): IllegalArgumentException =
    new IllegalArgumentException(s"Malformed compressed segmentation data: $reason")
}

object CompressedSegmentation32 extends CompressedSegmentation(bytesPerValue = 4)

object CompressedSegmentation64 extends CompressedSegmentation(bytesPerValue = 8)
