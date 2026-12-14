package com.scalableminds.webknossos.datastore.services.mesh

import com.scalableminds.util.accesscontext.TokenContext
import com.scalableminds.util.box.{Box, EmptyBox, Failure, Full}
import com.scalableminds.util.box.Box.tryo
import com.scalableminds.util.cache.AlfuCache
import com.scalableminds.util.tools.Fox
import com.scalableminds.util.tools.Fox.toFox
import com.scalableminds.webknossos.datastore.datareaders.DatasetArray
import com.scalableminds.webknossos.datastore.datareaders.zarr3.Zarr3Array
import com.scalableminds.webknossos.datastore.models.datasource.DataSourceId
import com.scalableminds.webknossos.datastore.services.DSChunkCacheService
import com.scalableminds.webknossos.datastore.storage.DataVaultService

import javax.inject.Inject
import scala.concurrent.ExecutionContext
import scala.reflect.ClassTag

/** Opens the arrays of Zarr mesh files and reads whole chunks and byte ranges of them through the shared chunk cache.
  */
class ZarrMeshFileArrays @Inject() (chunkCacheService: DSChunkCacheService, dataVaultService: DataVaultService) {

  private lazy val openArraysCache = AlfuCache[(MeshFileKey, String), DatasetArray]()

  def open(meshFileKey: MeshFileKey, arrayName: String)(using
      ec: ExecutionContext,
      tc: TokenContext
  ): Fox[DatasetArray] =
    openArraysCache.getOrLoad((meshFileKey, arrayName), _ => openImpl(meshFileKey, arrayName))

  private def openImpl(meshFileKey: MeshFileKey, arrayName: String)(using
      ec: ExecutionContext,
      tc: TokenContext
  ): Fox[DatasetArray] =
    for {
      groupVaultPath <- dataVaultService.vaultPathFor(meshFileKey.attachment)
      zarrArray <- Zarr3Array.openForAttachment(groupVaultPath / arrayName, chunkCacheService.sharedChunkContentsCache)
    } yield zarrArray

  /* Opens a 2-d array of at least minColumns columns whose rows are read from whole chunks, so each chunk must hold all
   * columns.
   */
  def openTable(meshFileKey: MeshFileKey, arrayName: String, minColumns: Int)(using
      ec: ExecutionContext,
      tc: TokenContext
  ): Fox[DatasetArray] =
    for {
      array <- open(meshFileKey, arrayName)
      shape <- array.datasetShape.toFox ?~> s"Could not read the shape of mesh file array $arrayName"
      isTable = array.rank == 2 && shape(1) >= minColumns && array.chunkShape(1) == shape(1)
      _ <- Fox.fromBool(isTable) ?~> (s"Mesh file array $arrayName must be 2-d with at least $minColumns columns, " +
        "each chunk spanning all columns")
    } yield array

  def length(array: DatasetArray)(using ec: ExecutionContext): Fox[Long] =
    array.datasetShape.flatMap(_.headOption).toFox ?~> "Could not read array length"

  /* Chunks of a uint64 (T = Long) or uint8 (T = Byte) array of rank 1 or 2 by their number along the first axis, each
   * as its values in C order. Whole chunks are read as typed values, which reading a range that is exactly one chunk
   * would not give. Chunks are read in ascending order, which suits local disks. A chunk that cannot be read is a
   * failure and does not fail the others.
   */
  def readChunkBoxes[T](array: DatasetArray, chunkNumbers: Seq[Long], rank: Int = 1)(using
      ec: ExecutionContext,
      tc: TokenContext,
      elementType: ClassTag[T]
  ): Fox[Map[Long, Box[Array[T]]]] = {
    val dataType = if (elementType == ClassTag.Byte) ucar.ma2.DataType.BYTE else ucar.ma2.DataType.LONG
    val sortedChunkNumbers = chunkNumbers.distinct.sorted
    val chunkIndices = sortedChunkNumbers.map(chunkNumber => chunkNumber +: Array.fill(rank - 1)(0L))
    for {
      chunks <- array.readChunks(chunkIndices, ZarrMeshFileArrays.maxParallelChunkReads)
      chunkValues = chunks.map(_.map(_.get1DJavaArray(dataType).asInstanceOf[Array[T]]))
      chunkValuesByNumber = sortedChunkNumbers.zip(chunkValues).toMap
    } yield chunkValuesByNumber
  }

  // Like readChunkBoxes, but fails if any chunk cannot be read.
  def readChunks[T](array: DatasetArray, chunkNumbers: Seq[Long], rank: Int = 1)(using
      ec: ExecutionContext,
      tc: TokenContext,
      elementType: ClassTag[T]
  ): Fox[Map[Long, Array[T]]] =
    for {
      chunkBoxes <- readChunkBoxes[T](array, chunkNumbers, rank)
      chunks <- Box.combined(chunkBoxes.toSeq.map { case (chunkNumber, chunk) => chunk.map(chunkNumber -> _) }).toFox
    } yield chunks.toMap

  /* Reads byte ranges [start, end) of a 1-d uint8 array from the chunks they cover. A range is a failure if it lies
   * outside the array or a chunk it covers cannot be read, which does not fail the other ranges.
   */
  def readByteRangeBoxes(array: DatasetArray, ranges: Seq[(Long, Long)])(using
      ec: ExecutionContext,
      tc: TokenContext
  ): Fox[Seq[Box[Array[Byte]]]] = {
    val chunkSize = array.chunkShape(0).toLong
    for {
      arrayLength <- length(array)
      rangesInArray = ranges.filter { case (start, end) => ZarrMeshFileArrays.isRangeInArray(start, end, arrayLength) }
      chunkNumbers = rangesInArray.flatMap { case (start, end) =>
        ZarrMeshFileArrays.chunkNumbersOf(chunkSize, start, end)
      }
      chunkBoxes <- readChunkBoxes[Byte](array, chunkNumbers)
      rangeBoxes = ZarrMeshFileArrays.copyRanges(chunkBoxes, chunkSize, arrayLength, ranges)
    } yield rangeBoxes
  }

  // Like readByteRangeBoxes, but fails if any range cannot be read.
  def readByteRanges(array: DatasetArray, ranges: Seq[(Long, Long)])(using
      ec: ExecutionContext,
      tc: TokenContext
  ): Fox[Seq[Array[Byte]]] =
    for {
      rangeBoxes <- readByteRangeBoxes(array, ranges)
      rangeBytes <- Box.combined(rangeBoxes).toFox
    } yield rangeBytes

  def clearCache(dataSourceId: DataSourceId, layerNameOpt: Option[String]): Int =
    openArraysCache.clear { case (meshFileKey, _) =>
      meshFileKey.dataSourceId == dataSourceId && layerNameOpt.forall(meshFileKey.layerName == _)
    }
}

object ZarrMeshFileArrays {

  private val maxParallelChunkReads = 32

  // Numbers of the chunks of a 1-d array that the bytes [start, end) lie in.
  private def chunkNumbersOf(chunkSize: Long, start: Long, end: Long): Seq[Long] =
    (start / chunkSize) until ((end + chunkSize - 1) / chunkSize)

  // Whether [start, end) is a valid byte range of an array of arrayLength bytes, e.g. not overflowed or negative.
  private def isRangeInArray(start: Long, end: Long, arrayLength: Long): Boolean =
    start >= 0 && start <= end && end <= arrayLength

  /* The bytes of each range [start, end) of an array of arrayLength bytes, or a failure if the range lies outside the
   * array or a chunk it covers could not be read.
   */
  def copyRanges(
      chunkBoxes: Map[Long, Box[Array[Byte]]],
      chunkSize: Long,
      arrayLength: Long,
      ranges: Seq[(Long, Long)]
  ): Seq[Box[Array[Byte]]] = {
    val bytesByChunk = chunkBoxes.collect { case (chunkNumber, Full(bytes)) => chunkNumber -> bytes }
    ranges.map { case (start, end) =>
      if (!isRangeInArray(start, end, arrayLength))
        Failure(s"Byte range [$start, $end) lies outside the array of $arrayLength bytes")
      else
        chunkNumbersOf(chunkSize, start, end).iterator
          .map(chunkBoxes)
          .collectFirst { case failed: EmptyBox => failed }
          .getOrElse[Box[Array[Byte]]](tryo(copyRange(bytesByChunk, chunkSize, start, end)))
    }
  }

  // Assembles the bytes [start, end) from the chunks of a 1-d array.
  def copyRange(bytesByChunk: Map[Long, Array[Byte]], chunkSize: Long, start: Long, end: Long): Array[Byte] = {
    val result = new Array[Byte](Math.toIntExact(end - start))
    var position = start
    while (position < end) {
      val chunkNumber = position / chunkSize
      val offsetInChunk = Math.toIntExact(position - chunkNumber * chunkSize)
      val chunkBytes = bytesByChunk(chunkNumber)
      val length = Math.toIntExact(Math.min(end - position, chunkBytes.length - offsetInChunk))
      if (length <= 0) throw new IllegalArgumentException(s"Byte $position is beyond chunk $chunkNumber")
      System.arraycopy(chunkBytes, offsetInChunk, result, Math.toIntExact(position - start), length)
      position += length
    }
    result
  }
}
