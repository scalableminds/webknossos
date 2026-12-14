package com.scalableminds.webknossos.tracingstore.tracings.volume

import com.scalableminds.util.Msg
import com.scalableminds.util.accesscontext.TokenContext
import com.scalableminds.util.box.{Box, Empty, Failure, Full}
import com.scalableminds.util.geometry.Vec3Int
import com.scalableminds.util.tools.{Fox, FoxIterator, SyncFoxIterator}
import com.scalableminds.util.tools.Fox.toFox
import com.scalableminds.webknossos.datastore.dataformats.wkw.WKWDataFormatHelper
import com.scalableminds.webknossos.datastore.models.datasource.{AdditionalAxis, DataLayer}
import com.scalableminds.webknossos.datastore.models.{AdditionalCoordinate, BucketPosition, WebknossosDataRequest}
import com.scalableminds.webknossos.tracingstore.tracings.*
import com.typesafe.scalalogging.LazyLogging
import net.jpountz.lz4.{LZ4Compressor, LZ4Factory, LZ4FastDecompressor}
import com.scalableminds.util.box.Box.tryo

import scala.collection.mutable.ListBuffer
import scala.concurrent.ExecutionContext

trait ReversionHelper {
  val revertedValue: Array[Byte] = Array[Byte](0)

  protected def isRevertedElement(data: Array[Byte]): Boolean = data.sameElements(revertedValue)

  protected def isRevertedElement(bucket: VersionedKeyValuePair[Array[Byte]]): Boolean = isRevertedElement(bucket.value)
}

trait VolumeBucketCompression extends LazyLogging {

  private lazy val lz4factory = LZ4Factory.fastestInstance
  private lazy val compressor: LZ4Compressor = lz4factory.fastCompressor
  private lazy val decompressor: LZ4FastDecompressor = lz4factory.fastDecompressor

  protected def compressVolumeBucket(data: Array[Byte], expectedUncompressedBucketSize: Int): Array[Byte] =
    if (data.length == expectedUncompressedBucketSize) {
      val compressedData = compressor.compress(data)
      if (compressedData.length < data.length) {
        compressedData
      } else data
    } else {
      // assume already compressed
      data
    }

  protected def decompressIfNeeded(
      data: Array[Byte],
      expectedUncompressedBucketSize: Int,
      debugInfo: String
  ): Array[Byte] = {
    val isAlreadyDecompressed = data.length == expectedUncompressedBucketSize
    if (isAlreadyDecompressed) {
      data
    } else {
      try
        decompressor.decompress(data, expectedUncompressedBucketSize)
      catch {
        case e: Exception =>
          logger.error(
            s"Failed to LZ4-decompress volume bucket ($debugInfo, compressed size: ${data.length}, expected uncompressed size $expectedUncompressedBucketSize): $e"
          )
          throw e
      }
    }
  }

}

trait AdditionalCoordinateKey {
  protected def additionalCoordinatesKeyPart(
      additionalCoordinates: Seq[AdditionalCoordinate],
      additionalAxes: Seq[AdditionalAxis],
      prefix: String = ""
  ): String = {
    // Bucket key additional coordinates need to be ordered to be found later.
    val valueMap = additionalCoordinates.map(a => a.name -> a.value).toMap
    val sortedValues = additionalAxes.sortBy(_.index).map(a => valueMap(a.name))
    if (sortedValues.nonEmpty) {
      f"$prefix${sortedValues.map(_.toString).mkString(",")}"
    } else {
      ""
    }
  }
}

trait BucketKeys extends WKWDataFormatHelper with AdditionalCoordinateKey {
  protected def buildBucketKey(
      volumeTracingId: String,
      bucket: BucketPosition,
      additionalAxes: Option[Seq[AdditionalAxis]]
  ): String =
    (bucket.additionalCoordinates, additionalAxes, bucket.hasAdditionalCoordinates) match {
      case (Some(additionalCoordinates), Some(axes), true) =>
        s"$volumeTracingId/${bucket.mag.toMagLiteral(allowScalar = true)}/[${additionalCoordinatesKeyPart(additionalCoordinates, axes)}][${bucket.bucketX},${bucket.bucketY},${bucket.bucketZ}]"
      case _ =>
        s"$volumeTracingId/${bucket.mag.toMagLiteral(allowScalar = true)}/[${bucket.bucketX},${bucket.bucketY},${bucket.bucketZ}]"
    }

  protected def buildKeyPrefix(volumeTracingId: String): String =
    s"$volumeTracingId/"

  protected def parseBucketKey(
      key: String,
      additionalAxes: Option[Seq[AdditionalAxis]]
  ): Option[(String, BucketPosition)] =
    additionalAxes match {
      case Some(value) if value.nonEmpty => parseBucketKeyWithAdditionalAxes(key, value)
      case _                             => parseBucketKeyXYZ(key)
    }

  private def parseBucketKeyXYZ(key: String) = {
    val keyRx = "([0-9a-z-]+)/(\\d+|\\d+-\\d+-\\d+)/\\[(\\d+),(\\d+),(\\d+)]".r
    key match {
      case keyRx(name, magStr, xStr, yStr, zStr) =>
        getBucketPosition(xStr, yStr, zStr, magStr, None).map(bucketPosition => (name, bucketPosition))
      case _ =>
        None
    }
  }

  private def parseBucketKeyWithAdditionalAxes(
      key: String,
      additionalAxes: Seq[AdditionalAxis]
  ): Option[(String, BucketPosition)] = {
    val additionalCoordinateCapture = Array.fill(additionalAxes.length)("(\\d+)").mkString(",")
    val keyRx = s"([0-9a-z-]+)/(\\d+|\\d+-\\d+-\\d+)/\\[$additionalCoordinateCapture]\\[(\\d+),(\\d+),(\\d+)]".r
    val matchOpt = keyRx.findFirstMatchIn(key)
    matchOpt match {
      case Some(aMatch) =>
        val name = aMatch.group(1)
        val magStr = aMatch.group(2)
        val xStr = aMatch.group(additionalAxes.length + 3)
        val yStr = aMatch.group(additionalAxes.length + 4)
        val zStr = aMatch.group(additionalAxes.length + 5)

        val additionalAxesIndexSorted = additionalAxes.sortBy(_.index)
        val additionalCoordinates: Seq[AdditionalCoordinate] =
          (3 until additionalAxes.length + 3).zipWithIndex.map(groupIndexAndAxisIndex =>
            AdditionalCoordinate(
              additionalAxesIndexSorted(groupIndexAndAxisIndex._2).name,
              aMatch.group(groupIndexAndAxisIndex._1).toInt
            )
          )

        getBucketPosition(xStr, yStr, zStr, magStr, Some(additionalCoordinates)).map(bucketPosition =>
          (name, bucketPosition)
        )

      case _ =>
        None
    }
  }

  private def getBucketPosition(
      xStr: String,
      yStr: String,
      zStr: String,
      magStr: String,
      additionalCoordinates: Option[Seq[AdditionalCoordinate]]
  ): Option[BucketPosition] = {
    val magnOpt = Vec3Int.fromMagLiteral(magStr, allowScalar = true)
    magnOpt.map { mag =>
      val x = xStr.toInt
      val y = yStr.toInt
      val z = zStr.toInt
      BucketPosition(
        x * mag.x * DataLayer.bucketLength,
        y * mag.y * DataLayer.bucketLength,
        z * mag.z * DataLayer.bucketLength,
        mag,
        additionalCoordinates
      )
    }
  }

}

object VolumeTracingBucketHelper extends ReversionHelper {

  // Maps reverted markers to Empty, so that they are treated like buckets that were never written.
  def revertedAsEmpty(bucketBoxes: Seq[Box[Array[Byte]]]): Seq[Box[Array[Byte]]] =
    bucketBoxes.map(_.flatMap(bytes => if (isRevertedElement(bytes)) Empty else Full(bytes)))

  // Buckets per fallback data request to the datastore (64 MiB for uint64 buckets of 256 KiB). Bounds the memory
  // that a request's flat response and its split copy need, the datastore loads the buckets of one request in parallel.
  val fallbackRequestChunkSize = 256

  // Replaces the Empty boxes, in order, by the fallback boxes. Expects one fallback box per Empty box.
  def fillEmptyWithFallback(
      bucketBoxes: Seq[Box[Array[Byte]]],
      fallbackBoxes: Seq[Box[Array[Byte]]]
  ): Seq[Box[Array[Byte]]] = {
    val fallbackIterator = fallbackBoxes.iterator
    bucketBoxes.map {
      case Empty => fallbackIterator.next()
      case other => other
    }
  }
}

trait VolumeTracingBucketHelper
    extends KeyValueStoreConversions
    with VolumeBucketCompression
    with BucketKeys
    with ReversionHelper {

  def volumeDataStore: FossilDBClient
  def temporaryTracingService: TemporaryTracingService

  def loadBuckets(
      volumeLayer: VolumeTracingLayer,
      bucketPositions: Seq[BucketPosition],
      version: Option[Long]
  )(using ec: ExecutionContext, tc: TokenContext): Fox[Seq[Box[Array[Byte]]]] = {
    val bucketKeys = bucketPositions.map(buildBucketKey(volumeLayer.name, _, volumeLayer.additionalAxes))

    for {
      bucketKeyValueBoxesFromFossil <-
        if (volumeLayer.isTemporaryTracing) {
          Fox.successful(temporaryTracingService.getVolumeBuckets(bucketKeys).map(Box.fromOption))
        } else {
          volumeDataStore.getMultipleKeysByList(bucketKeys, version)(wrapInBox).map(_.map(_.map(_.value)))
        }
      bucketBoxesUnpacked <- withFallbackDecompressed(volumeLayer, bucketPositions, bucketKeyValueBoxesFromFossil)
    } yield bucketBoxesUnpacked
  }

  /*
   * Like loadBuckets at the given version, but also returns the version of each bucket's newest stored entry at or
   * before it. None if there is none, in which case the data is fallback data or empty.
   */
  def loadBucketsWithVersions(
      volumeLayer: VolumeTracingLayer,
      bucketPositions: Seq[BucketPosition],
      version: Long
  )(using ec: ExecutionContext, tc: TokenContext): Fox[Seq[(Option[Long], Box[Array[Byte]])]] = {
    val bucketKeys = bucketPositions.map(buildBucketKey(volumeLayer.name, _, volumeLayer.additionalAxes))
    for {
      _ <- Fox.fromBool(!volumeLayer.isTemporaryTracing) ?~> "Temporary tracings have no bucket versions"
      versionedBoxes <- volumeDataStore.getMultipleKeysByList(bucketKeys, Some(version))(wrapInBox)
      _ <- Fox.fromBool(versionedBoxes.length == bucketPositions.length) ?~> "Got wrong number of buckets"
      _ <- Fox.assertNoFailure(versionedBoxes)
      bucketBoxesUnpacked <- withFallbackDecompressed(volumeLayer, bucketPositions, versionedBoxes.map(_.map(_.value)))
      _ <- Fox.fromBool(bucketBoxesUnpacked.length == bucketPositions.length) ?~> "Got wrong number of buckets"
    } yield versionedBoxes.map(_.toOption.map(_.version)).zip(bucketBoxesUnpacked)
  }

  private def withFallbackDecompressed(
      volumeLayer: VolumeTracingLayer,
      bucketPositions: Seq[BucketPosition],
      bucketBoxesFromFossil: Seq[Box[Array[Byte]]]
  )(using ec: ExecutionContext, tc: TokenContext): Fox[Seq[Box[Array[Byte]]]] = {
    // Reverted markers must become Empty before the fallback lookup, so that they are filled with fallback data
    // like missing buckets are (compare loadBucket).
    val bucketBoxesWithoutReverted = VolumeTracingBucketHelper.revertedAsEmpty(bucketBoxesFromFossil)
    for {
      bucketBoxesWithFallback <- addFallbackBucketData(volumeLayer, bucketPositions, bucketBoxesWithoutReverted)
    } yield bucketBoxesWithFallback.map { bucketBox =>
      bucketBox.flatMap { (volumeBucket: Array[Byte]) =>
        tryo(decompressIfNeeded(volumeBucket, volumeLayer.expectedUncompressedBucketSize, ""))
      }
    }
  }

  private def addFallbackBucketData(
      volumeLayer: VolumeTracingLayer,
      bucketPositions: Seq[BucketPosition],
      bucketBoxesFromFossil: Seq[Box[Array[Byte]]]
  )(using ec: ExecutionContext, tc: TokenContext): Fox[Seq[Box[Array[Byte]]]] =
    if (!volumeLayer.includeFallbackDataIfAvailable || volumeLayer.tracing.fallbackLayer.isEmpty) {
      Fox.successful(bucketBoxesFromFossil)
    } else {
      for {
        remoteFallbackLayer <- volumeLayer.volumeTracingService
          .remoteFallbackLayerForVolumeTracing(volumeLayer.tracing, volumeLayer.annotationId)
        _ <- Fox.assertNoFailure(bucketBoxesFromFossil)
        indicesWhereEmpty = bucketBoxesFromFossil.zipWithIndex.collect { case (dataBox, idx) if dataBox.isEmpty => idx }
        dataRequests = indicesWhereEmpty.map { idx =>
          val bucketPosition = bucketPositions(idx)
          WebknossosDataRequest(
            position =
              Vec3Int(bucketPosition.topLeft.mag1X, bucketPosition.topLeft.mag1Y, bucketPosition.topLeft.mag1Z),
            mag = bucketPosition.mag,
            cubeSize = DataLayer.bucketLength,
            fourBit = None,
            applyAgglomerate = volumeLayer.tracing.mappingName,
            version = None,
            additionalCoordinates = bucketPosition.additionalCoordinates
          )
        }
        // Requested in chunks, so that only one chunk's flat response and its split copy are in memory at a time.
        bucketBoxesFromDataStore <- Fox.serialCombined(
          dataRequests.grouped(VolumeTracingBucketHelper.fallbackRequestChunkSize)
        )(dataRequestsChunk => getFallbackBucketsChunk(volumeLayer, remoteFallbackLayer, dataRequestsChunk))
        bucketBoxesFromDataStoreFlat = bucketBoxesFromDataStore.flatten
        _ <- Fox.fromBool(
          bucketBoxesFromDataStoreFlat.length == indicesWhereEmpty.length
        ) ?~> Msg.Annotation.Volume.fallbackDataLengthMismatch
      } yield VolumeTracingBucketHelper.fillEmptyWithFallback(bucketBoxesFromFossil, bucketBoxesFromDataStoreFlat)
    }

  private def getFallbackBucketsChunk(
      volumeLayer: VolumeTracingLayer,
      remoteFallbackLayer: RemoteFallbackLayer,
      dataRequests: Seq[WebknossosDataRequest]
  )(using ec: ExecutionContext, tc: TokenContext): Fox[Seq[Box[Array[Byte]]]] =
    for {
      (fallbackDataFlat, fallbackEmptyBucketIndices, fallbackFailureBucketIndices) <- volumeLayer.volumeTracingService
        .getFallbackBucketsFromDataStore(remoteFallbackLayer, dataRequests)
      _ <- Fox.fromBool(fallbackFailureBucketIndices.isEmpty) ?~> Msg.Annotation.Volume.fallbackDataLoadingFailed
      bucketBoxes <- splitIntoBuckets(
        dataRequests.length,
        fallbackDataFlat,
        fallbackEmptyBucketIndices.toSet,
        volumeLayer.expectedUncompressedBucketSize
      ).toFox ?~> Msg.Annotation.Volume.fallbackDataSplitFailed
      _ <- Fox.fromBool(bucketBoxes.length == dataRequests.length) ?~> Msg.Annotation.Volume.fallbackDataLengthMismatch
    } yield bucketBoxes

  private def splitIntoBuckets(
      expectedBucketCount: Int,
      flatDataFromDataStore: Array[Byte],
      datastoreEmptyBucketIndices: Set[Int],
      bytesPerBucket: Int
  ): Box[Seq[Box[Array[Byte]]]] = tryo {
    if ((expectedBucketCount - datastoreEmptyBucketIndices.size) * bytesPerBucket != flatDataFromDataStore.length) {
      throw new IllegalStateException(
        s"bucket data array from datastore does not have expected length to be split into ${expectedBucketCount - datastoreEmptyBucketIndices.size} buckets."
      )
    }
    var currentPosition = 0
    val bucketsMutable = ListBuffer[Box[Array[Byte]]]()
    for (currentBucketIdx <- 0 until expectedBucketCount)
      if (datastoreEmptyBucketIndices.contains(currentBucketIdx)) {
        bucketsMutable.append(Empty)
      } else {
        bucketsMutable.append(Full(flatDataFromDataStore.slice(currentPosition, currentPosition + bytesPerBucket)))
        currentPosition += bytesPerBucket
      }
    bucketsMutable.toList
  }

  def loadBucket(
      volumeLayer: VolumeTracingLayer,
      bucket: BucketPosition,
      version: Option[Long] = None
  )(using ec: ExecutionContext, tc: TokenContext): Fox[Array[Byte]] = {
    val bucketKey = buildBucketKey(volumeLayer.name, bucket, volumeLayer.additionalAxes)

    val dataFox =
      if (volumeLayer.isTemporaryTracing)
        temporaryTracingService.getVolumeBucket(bucketKey).map(VersionedKeyValuePair(VersionedKey(bucketKey, 0), _))
      else
        volumeDataStore.get(bucketKey, version, mayBeEmpty = Some(true))(wrapInBox)

    val unpackedDataFox: Fox[Array[Byte]] = dataFox.flatMap { versionedVolumeBucket =>
      if (isRevertedElement(versionedVolumeBucket)) Fox.empty
      else {
        val debugInfo =
          s"key: $bucketKey, ${versionedVolumeBucket.value.length} bytes, version ${versionedVolumeBucket.version}"
        Fox.successful(
          decompressIfNeeded(versionedVolumeBucket.value, volumeLayer.expectedUncompressedBucketSize, debugInfo)
        )
      }
    }
    unpackedDataFox.shiftBox.flatMap {
      case Full(unpackedData) =>
        Fox.successful(unpackedData)
      case Empty =>
        if (volumeLayer.includeFallbackDataIfAvailable && volumeLayer.tracing.fallbackLayer.nonEmpty) {
          loadFallbackBucket(volumeLayer, bucket)
        } else Fox.empty
      case f: Failure =>
        f.toFox
    }
  }

  protected def loadFallbackBucket(layer: VolumeTracingLayer, bucket: BucketPosition)(using
      ec: ExecutionContext,
      tc: TokenContext
  ): Fox[Array[Byte]] = {
    val dataRequest: WebknossosDataRequest = WebknossosDataRequest(
      position = Vec3Int(bucket.topLeft.mag1X, bucket.topLeft.mag1Y, bucket.topLeft.mag1Z),
      mag = bucket.mag,
      cubeSize = DataLayer.bucketLength,
      fourBit = None,
      applyAgglomerate = layer.tracing.mappingName,
      version = None,
      additionalCoordinates = bucket.additionalCoordinates
    )
    for {
      remoteFallbackLayer <- layer.volumeTracingService
        .remoteFallbackLayerForVolumeTracing(layer.tracing, layer.annotationId)
      bucketData <- layer.volumeTracingService.getFallbackBucketFromDataStore(remoteFallbackLayer, dataRequest)
    } yield bucketData

  }

  protected def saveBucket(
      volumeLayer: VolumeTracingLayer,
      bucket: BucketPosition,
      data: Array[Byte],
      version: Long,
      toTemporaryStore: Boolean = false,
      fossilPutBuffer: Option[FossilDBPutBuffer] = None
  )(using ec: ExecutionContext): Fox[Unit] =
    saveBucket(
      volumeLayer.tracingId,
      volumeLayer.expectedUncompressedBucketSize,
      bucket,
      data,
      version,
      toTemporaryStore,
      volumeLayer.additionalAxes,
      fossilPutBuffer
    )

  protected def saveBucket(
      tracingId: String,
      expectedUncompressedBucketSize: Int,
      bucket: BucketPosition,
      data: Array[Byte],
      version: Long,
      toTemporaryStore: Boolean,
      additionalAxes: Option[Seq[AdditionalAxis]],
      fossilPutBuffer: Option[FossilDBPutBuffer]
  )(using ec: ExecutionContext): Fox[Unit] = {
    val bucketKey = buildBucketKey(tracingId, bucket, additionalAxes)
    val compressedBucket = compressVolumeBucket(data, expectedUncompressedBucketSize)
    if (toTemporaryStore) {
      temporaryTracingService.saveVolumeBucket(bucketKey, compressedBucket)
    } else {
      fossilPutBuffer match {
        case Some(buffer) => buffer.put(bucketKey, version, compressedBucket)
        case None         => volumeDataStore.put(bucketKey, version, compressedBucket)
      }
    }
  }

  protected def saveBuckets(
      volumeLayer: VolumeTracingLayer,
      bucketPositions: Seq[BucketPosition],
      bucketBytes: Seq[Array[Byte]],
      version: Long,
      toTemporaryStore: Boolean = false
  ): Fox[Unit] = {
    val bucketKeys =
      bucketPositions.map(buildBucketKey(volumeLayer.tracingId, _, volumeLayer.additionalAxes))
    val compressedBuckets =
      bucketBytes.map(singleBucketBytes =>
        compressVolumeBucket(singleBucketBytes, volumeLayer.expectedUncompressedBucketSize)
      )
    if (toTemporaryStore) {
      temporaryTracingService.saveVolumeBuckets(bucketKeys.zip(compressedBuckets))
    } else {
      volumeDataStore.putMultiple(bucketKeys.zip(compressedBuckets), version)
    }
  }

  // Bucket streams over the volume data of a tracing in FossilDB. Naming scheme:
  // - compressed*: yields the bucket bytes as stored (LZ4-compressed, unless they were incompressible).
  //   Use only if the voxel data is not inspected, e.g. when copying buckets as-is.
  // - decompressed*: yields the uncompressed bucket bytes.
  // - Reverted elements are skipped, unless the name says IncludingReverted (then they are yielded with data None).

  // yields (bucketPosition, stored bytes (reverted elements become None), version)
  private def storedBucketStreamWithVersionIncludingReverted(
      volumeLayer: VolumeTracingLayer,
      version: Option[Long]
  )(using ec: ExecutionContext): FoxIterator[(BucketPosition, Option[Array[Byte]], Long)] =
    new VersionedFossilDbIterator(buildKeyPrefix(volumeLayer.name), volumeDataStore, version).flatMap { keyValuePair =>
      parseBucketKey(keyValuePair.key, volumeLayer.additionalAxes).map { case (_, bucketPosition) =>
        val dataOpt = if (isRevertedElement(keyValuePair)) None else Some(keyValuePair.value)
        (bucketPosition, dataOpt, keyValuePair.version)
      }
    }

  private def skipReverted[T](
      stream: FoxIterator[(BucketPosition, Option[T], Long)]
  )(using ec: ExecutionContext): FoxIterator[(BucketPosition, T)] =
    stream.flatMap {
      case (bucketPosition, Some(data), _) => Some((bucketPosition, data))
      case _                               => None
    }

  def compressedBucketStream(
      volumeLayer: VolumeTracingLayer,
      version: Option[Long]
  )(using ec: ExecutionContext): FoxIterator[(BucketPosition, Array[Byte])] =
    skipReverted(storedBucketStreamWithVersionIncludingReverted(volumeLayer, version))

  // yields (bucketPosition, decompressed bytes (reverted elements become None), version)
  def decompressedBucketStreamWithVersionIncludingReverted(
      volumeLayer: VolumeTracingLayer,
      version: Option[Long]
  )(using ec: ExecutionContext): FoxIterator[(BucketPosition, Option[Array[Byte]], Long)] =
    storedBucketStreamWithVersionIncludingReverted(volumeLayer, version).map {
      case (bucketPosition, dataOpt, bucketVersion) =>
        val decompressedOpt = dataOpt.map { data =>
          val debugInfo =
            s"tracing ${volumeLayer.name}, bucket $bucketPosition, ${data.length} bytes, version $bucketVersion"
          decompressIfNeeded(data, volumeLayer.expectedUncompressedBucketSize, debugInfo)
        }
        (bucketPosition, decompressedOpt, bucketVersion)
    }

  def decompressedBucketStream(
      volumeLayer: VolumeTracingLayer,
      version: Option[Long]
  )(using ec: ExecutionContext): FoxIterator[(BucketPosition, Array[Byte])] =
    skipReverted(decompressedBucketStreamWithVersionIncludingReverted(volumeLayer, version))

  def bucketStreamFromTemporaryStore(
      volumeLayer: VolumeTracingLayer
  )(implicit ec: ExecutionContext): FoxIterator[(BucketPosition, Array[Byte])] = {
    val keyPrefix = buildKeyPrefix(volumeLayer.name)
    val keyValuePairs = temporaryTracingService.getAllVolumeBucketsWithPrefix(keyPrefix)
    new SyncFoxIterator(keyValuePairs.flatMap { case (bucketKey, data) =>
      parseBucketKey(bucketKey, volumeLayer.additionalAxes).map(tuple => (tuple._2, data))
    }.iterator)
  }
}
