package com.scalableminds.webknossos.datastore.services

import com.scalableminds.util.Msg
import com.scalableminds.util.accesscontext.TokenContext
import com.scalableminds.util.box.{Box, Empty, Failure, Full}
import com.scalableminds.util.cache.AlfuCache
import com.scalableminds.util.collections.SequenceUtils
import com.scalableminds.util.geometry.Vec3Int
import com.scalableminds.util.tools.Fox
import com.scalableminds.util.tools.Fox.toFox
import com.scalableminds.webknossos.datastore.dataformats.BucketProvider
import com.scalableminds.webknossos.datastore.models.BucketPosition
import com.scalableminds.webknossos.datastore.models.datasource.{DataLayer, DataSourceId, LayerCategory}
import com.scalableminds.webknossos.datastore.models.requests.{Cuboid, DataReadInstruction, DataServiceDataRequest}
import com.typesafe.scalalogging.LazyLogging
import ucar.ma2.Array as MultiArray
import Box.tryo
import com.scalableminds.webknossos.datastore.services.mapping.AgglomerateService
import com.scalableminds.webknossos.datastore.storage.DataVaultService

import scala.concurrent.ExecutionContext
import scala.concurrent.duration.{DurationInt, FiniteDuration}

class BinaryDataService(
    val agglomerateServiceOpt: Option[AgglomerateService],
    dataVaultServiceOpt: Option[DataVaultService],
    sharedChunkContentsCache: Option[AlfuCache[String, MultiArray]],
    datasetErrorLoggingService: DatasetErrorLoggingService,
    bucketProviderCacheTimeToLive: FiniteDuration = 2 hours
)(implicit ec: ExecutionContext)
    extends LazyLogging {

  /* Note that this must stay in sync with the front-end constant MAX_MAG_FOR_AGGLOMERATE_MAPPING
     compare https://github.com/scalableminds/webknossos/issues/5223 */
  private val MaxMagForAgglomerateMapping = 16

  private lazy val bucketProviderCache: AlfuCache[(DataSourceId, String), BucketProvider] =
    AlfuCache(maxCapacity = 5000, timeToLive = bucketProviderCacheTimeToLive)

  def handleDataRequest(request: DataServiceDataRequest)(using tc: TokenContext): Fox[Array[Byte]] = {
    // Only enumerate buckets after validation, as invalid dimensions could produce a huge bucket list
    lazy val bucketQueue = request.cuboid.allBucketsInCuboid

    if (!request.cuboid.hasValidDimensions) {
      Fox.failure(
        s"Invalid cuboid dimensions (each must be > 0 and <= ${Cuboid.maxAxisLength}, volume must be <= 512³)."
      )
    } else if (request.cuboid.isSingleBucket(DataLayer.bucketLength)) {
      bucketQueue.headOption.toFox.flatMap { bucket =>
        handleBucketRequest(request, bucket.copy(additionalCoordinates = request.settings.additionalCoordinates))
      }
    } else {
      val buckets = bucketQueue.toList.map(_.copy(additionalCoordinates = request.settings.additionalCoordinates))
      handleCuboidBucketRequests(request, buckets).map { bucketBoxes =>
        // Missing, empty and failed buckets are cut out as zeros.
        cutOutCuboid(
          request,
          buckets.zip(bucketBoxes).collect { case (bucket, Full(data)) if data.nonEmpty => bucket -> data }
        )
      }
    }
  }

  def handleMultipleBucketRequests(
      requests: Seq[DataServiceDataRequest]
  )(using ec: ExecutionContext, tc: TokenContext): Fox[Seq[Box[Array[Byte]]]] =
    if (requests.isEmpty) Fox.successful(Seq.empty)
    else {
      for {
        _ <- Fox.fromBool(
          requests.forall(_.isSingleBucket)
        ) ?~> "data requests handed to handleMultipleBucketRequests don’t contain bucket requests"
        dataLayer <- SequenceUtils.findUniqueElement(requests.map(_.dataLayer)).toFox
        // dataSource is None and unused for volume tracings. Insert dummy DataSourceId (also unused in that case, except for logging)
        dataSourceId <- SequenceUtils.findUniqueElement(requests.map(_.dataSourceIdOrVolumeDummy)).toFox
        firstRequest <- requests.headOption.toFox
        readInstructions = requests.map(r =>
          DataReadInstruction(
            dataSourceId,
            dataLayer,
            r.cuboid.topLeft.toBucket.copy(additionalCoordinates = r.settings.additionalCoordinates),
            r.settings.version
          )
        )
        bucketBoxes <- loadBuckets(
          firstRequest,
          readInstructions,
          s"Loading ${requests.length} buckets for $dataSourceId layer ${dataLayer.name}, first request: ${firstRequest.cuboid.topLeft.toBucket}"
        )(_.loadMultiple(_))
        bucketBoxesConverted <- Fox.fromFuture(Fox.serialSequence(requests.zip(bucketBoxes)) {
          case (request, Full(bucketBytes)) => convertAccordingToRequest(request, bucketBytes)
          case (_, other)                   => other.toFox
        })
      } yield bucketBoxesConverted
    }

  private def convertIfNecessary(
      isNecessary: Boolean,
      inputArray: Array[Byte],
      conversionFunc: Array[Byte] => Fox[Array[Byte]],
      request: DataServiceDataRequest
  ): Fox[Array[Byte]] =
    if (isNecessary) {
      datasetErrorLoggingService.withErrorLogging(
        request.datasetId,
        request.dataSourceIdOrVolumeDummy,
        "converting bucket data",
        conversionFunc(inputArray)
      )
    } else Fox.successful(inputArray)

  /*
   * Everything outside of the layer bounding box is set to black (zero) so data outside of the specified
   *  bounding box is not exposed to the user
   */
  private def clipToLayerBoundingBox(request: DataServiceDataRequest)(inputArray: Array[Byte]): Box[Array[Byte]] = {
    val bytesPerElement = request.dataLayer.bytesPerElement
    val requestBboxInMag = request.cuboid.toBoundingBoxInMag
    // Note that this div is implemented to round to the bigger bbox so we don’t lose voxels inside.
    val layerBboxInMag = request.dataLayer.boundingBox / request.mag
    val bboxToClipToInMag =
      if (request.isBatchedAdditionalCoordinateRequest)
        // The request uses the output z axis for the batched additional axis.
        // Skip clipping for the dataset’s real z axis.
        layerBboxInMag.copy(
          topLeft = layerBboxInMag.topLeft.copy(z = requestBboxInMag.topLeft.z),
          depth = requestBboxInMag.depth
        )
      else layerBboxInMag
    val intersectionOpt = requestBboxInMag.intersection(bboxToClipToInMag).map(_.move(-requestBboxInMag.topLeft))
    val outputArray = new Array[Byte](inputArray.length)
    intersectionOpt.foreach { intersection =>
      for {
        z <- intersection.topLeft.z until intersection.bottomRight.z
        y <- intersection.topLeft.y until intersection.bottomRight.y
        // We can bulk copy a row of voxels and do not need to iterate in the x dimension
      } {
        val offset =
          (intersection.topLeft.x +
            y * requestBboxInMag.width +
            z * requestBboxInMag.width * requestBboxInMag.height) * bytesPerElement
        System.arraycopy(
          inputArray,
          offset,
          outputArray,
          offset,
          (intersection.bottomRight.x - intersection.topLeft.x) * bytesPerElement
        )
      }
    }
    Full(outputArray)
  }

  private def convertAccordingToRequest(request: DataServiceDataRequest, inputArray: Array[Byte])(using
      tc: TokenContext
  ): Fox[Array[Byte]] =
    for {
      clippedData <- convertIfNecessary(
        !request.cuboid.toMag1BoundingBox.isFullyContainedIn(request.dataLayer.boundingBox),
        inputArray,
        data => clipToLayerBoundingBox(request)(data).toFox,
        request
      )
      mappedDataFox <- agglomerateServiceOpt.map { agglomerateService =>
        convertIfNecessary(
          request.settings.appliedAgglomerate.isDefined && request.dataLayer.category == LayerCategory.segmentation && request.cuboid.mag.maxDim <= MaxMagForAgglomerateMapping,
          clippedData,
          data => agglomerateService.applyAgglomerate(request)(data),
          request
        )
      }.toFox.fillEmpty(Fox.successful(clippedData)) ?~> "Failed to apply agglomerate mapping"
      mappedData <- mappedDataFox
      resultData <- convertIfNecessary(request.settings.halfByte, mappedData, convertToHalfByte, request)
    } yield resultData

  def handleDataRequests(
      requests: List[DataServiceDataRequest]
  )(using tc: TokenContext): Fox[(Array[Byte], Seq[Int], Seq[Int])] = {
    val requestData = requests.map { request =>
      for {
        data <- handleDataRequest(request)
        dataConverted <- convertAccordingToRequest(request, data)
      } yield dataConverted
    }

    Fox.fromFuture {
      Fox.sequence(requestData).map { boxes =>
        val byteArrays = boxes.collect { case Full(byteArray) => byteArray }
        val emptyIndices = boxes.zipWithIndex.collect { case (Empty, i) => i }
        val failureIndices = boxes.zipWithIndex.collect { case (_: Failure, i) => i }
        (SequenceUtils.concatArrays(byteArrays), emptyIndices, failureIndices)
      }
    }
  }

  private def bucketProviderFor(request: DataServiceDataRequest): Fox[BucketProvider] = {
    val dataSourceId = request.dataSourceIdOrVolumeDummy
    bucketProviderCache.getOrLoad(
      (dataSourceId, request.dataLayer.bucketProviderCacheKey),
      _ => Fox.successful(request.dataLayer.bucketProvider(dataVaultServiceOpt, dataSourceId, sharedChunkContentsCache))
    )
  }

  // Loads the buckets of a cuboid with one call to the bucket provider, see BucketProvider.loadForCuboid.
  private def handleCuboidBucketRequests(request: DataServiceDataRequest, buckets: List[BucketPosition])(using
      tc: TokenContext
  ): Fox[Seq[Box[Array[Byte]]]] =
    loadBuckets(
      request,
      buckets.map(
        DataReadInstruction(request.dataSourceIdOrVolumeDummy, request.dataLayer, _, request.settings.version)
      ),
      s"loading ${buckets.length} buckets for ${request.datasetId} (${request.dataSourceId}) layer ${request.dataLayer.name}, cuboid: ${request.cuboid}"
    )(_.loadForCuboid(_))

  /** Loads the buckets with one call to the bucket provider of the request's layer, with error logging. Buckets in mags
    * the layer does not have are answered with Empty without being loaded.
    */
  private def loadBuckets(
      request: DataServiceDataRequest,
      readInstructions: Seq[DataReadInstruction],
      logLabel: String
  )(
      load: (BucketProvider, Seq[DataReadInstruction]) => Fox[Seq[Box[Array[Byte]]]]
  ): Fox[Seq[Box[Array[Byte]]]] = {
    def isInRange(readInstruction: DataReadInstruction) =
      readInstruction.dataLayer.containsMag(readInstruction.bucket.mag)
    val readInstructionsInRange = readInstructions.filter(isInRange)
    if (readInstructionsInRange.isEmpty) Fox.successful(readInstructions.map(_ => Empty))
    else
      for {
        bucketProvider <- bucketProviderFor(request)
        bucketBoxes <- datasetErrorLoggingService.withErrorLoggingMultiple(
          request.datasetId,
          request.dataSourceIdOrVolumeDummy,
          logLabel,
          load(bucketProvider, readInstructionsInRange)
        )
        _ <- Fox.fromBool(bucketBoxes.length == readInstructionsInRange.length) ?~> Msg.Dataset.bucketCountMismatch
        bucketBoxesIterator = bucketBoxes.iterator
      } yield readInstructions
        .map(readInstruction => if (isInRange(readInstruction)) bucketBoxesIterator.next() else Empty)
  }

  private def handleBucketRequest(request: DataServiceDataRequest, bucket: BucketPosition)(using
      tc: TokenContext
  ): Fox[Array[Byte]] =
    if (request.dataLayer.containsMag(bucket.mag)) {
      val readInstruction =
        DataReadInstruction(request.dataSourceIdOrVolumeDummy, request.dataLayer, bucket, request.settings.version)
      val dataSourceId = request.dataSourceIdOrVolumeDummy
      for {
        bucketProvider <- bucketProviderFor(request)
        result <- datasetErrorLoggingService.withErrorLogging(
          request.datasetId,
          dataSourceId,
          s"loading bucket for ${request.datasetId} (${request.dataSourceId}) layer ${request.dataLayer.name} at ${readInstruction.bucket}, cuboid: ${request.cuboid}",
          bucketProvider.load(readInstruction)
        )
      } yield result
    } else Fox.empty

  /** Given a list of loaded buckets, cut out the data of the cuboid
    */
  private def cutOutCuboid(request: DataServiceDataRequest, rs: List[(BucketPosition, Array[Byte])]): Array[Byte] = {
    val bytesPerElement = request.dataLayer.bytesPerElement
    val cuboid = request.cuboid

    val resultShape = Vec3Int(cuboid.width, cuboid.height, cuboid.depth)
    val result = new Array[Byte](Math.toIntExact(cuboid.volume * bytesPerElement))
    val bucketLength = DataLayer.bucketLength

    rs.reverse.foreach { case (bucket, data) =>
      val xMin = math.max(0, math.max(cuboid.topLeft.voxelXInMag, bucket.topLeft.voxelXInMag))
      val yMin = math.max(0, math.max(cuboid.topLeft.voxelYInMag, bucket.topLeft.voxelYInMag))
      val zMin = math.max(0, math.max(cuboid.topLeft.voxelZInMag, bucket.topLeft.voxelZInMag))

      val xMax = math.max(0, math.min(cuboid.bottomRight.voxelXInMag, bucket.topLeft.voxelXInMag + bucketLength))
      val yMax = math.max(0, math.min(cuboid.bottomRight.voxelYInMag, bucket.topLeft.voxelYInMag + bucketLength))
      val zMax = math.max(0, math.min(cuboid.bottomRight.voxelZInMag, bucket.topLeft.voxelZInMag + bucketLength))

      for {
        z <- zMin until zMax
        y <- yMin until yMax
        // We can bulk copy a row of voxels and do not need to iterate in the x dimension
      } {
        val dataOffset =
          (xMin % bucketLength +
            y % bucketLength * bucketLength +
            z % bucketLength * bucketLength * bucketLength) * bytesPerElement

        val rx = xMin - cuboid.topLeft.voxelXInMag
        val ry = y - cuboid.topLeft.voxelYInMag
        val rz = z - cuboid.topLeft.voxelZInMag

        val resultOffset = (rx + ry * resultShape.x + rz * resultShape.x * resultShape.y) * bytesPerElement
        System.arraycopy(data, dataOffset, result, resultOffset, (xMax - xMin) * bytesPerElement)
      }
    }
    result
  }

  private def convertToHalfByte(a: Array[Byte]): Fox[Array[Byte]] =
    tryo {
      val aSize = a.length
      val compressedSize = (aSize + 1) / 2
      val compressed = new Array[Byte](compressedSize)
      var i = 0
      while (i * 2 + 1 < aSize) {
        val first = (a(i * 2) & 0xf0).toByte
        val second = (a(i * 2 + 1) & 0xf0).toByte >> 4 & 0x0f
        val value = (first | second).asInstanceOf[Byte]
        compressed(i) = value
        i += 1
      }
      compressed
    }.toFox

  // Drops the cached bucket providers of all layers of the given data source id. Returns the number of dropped providers.
  def clearBucketProviders(dataSourceId: DataSourceId): Int =
    bucketProviderCache.clear { case (cachedDataSourceId, _) => cachedDataSourceId == dataSourceId }

  def clearCache(organizationId: String, datasetDirectoryName: String, layerName: Option[String]): (Int, Int, Int) = {
    val dataSourceId = DataSourceId(datasetDirectoryName, organizationId)

    def bucketProviderPredicate(key: (DataSourceId, String)): Boolean =
      key._1 == DataSourceId(datasetDirectoryName, organizationId) && layerName.forall(_ == key._2)

    val closedAgglomerateFileHandleCount =
      agglomerateServiceOpt.map(_.clearCaches(dataSourceId, layerName)).getOrElse(0)

    val clearedBucketProviderCount = bucketProviderCache.clear(bucketProviderPredicate)

    def chunkContentsPredicate(key: String): Boolean =
      key.startsWith(s"${dataSourceId.toString}") && layerName.forall(l =>
        key.startsWith(s"${dataSourceId.toString}__$l")
      )

    val removedChunksCount = sharedChunkContentsCache.map(_.clear(chunkContentsPredicate)).getOrElse(0)

    (closedAgglomerateFileHandleCount, clearedBucketProviderCount, removedChunksCount)
  }

}
