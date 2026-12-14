package com.scalableminds.webknossos.tracingstore.tracings.volume

import com.scalableminds.util.Msg
import com.google.inject.Inject
import com.scalableminds.util.accesscontext.TokenContext
import com.scalableminds.util.box.Box
import com.scalableminds.util.geometry.Vec3Int
import com.scalableminds.util.tools.Fox
import com.scalableminds.util.tools.Fox.toFox
import com.scalableminds.webknossos.datastore.VolumeTracing.VolumeTracing
import com.scalableminds.webknossos.datastore.models.datasource.{AdditionalAxis, DataLayer, ElementClass}
import com.scalableminds.webknossos.datastore.geometry.Vec3IntProto
import com.scalableminds.webknossos.datastore.helpers.{NativeBucketScanner, ProtoGeometryConversions}
import com.scalableminds.webknossos.datastore.models.BucketPosition
import com.scalableminds.webknossos.tracingstore.TSRemoteDatastoreClient
import com.scalableminds.webknossos.datastore.models.AdditionalCoordinate
import com.scalableminds.webknossos.tracingstore.annotation.UpdateTimingStats
import com.scalableminds.webknossos.tracingstore.tracings.{
  FossilDBClient,
  FossilDBPutBuffer,
  KeyValueStoreConversions,
  RemoteFallbackLayer,
  TemporaryTracingService,
  TracingDataStore,
  VersionedFossilDbIterator
}
import com.typesafe.scalalogging.LazyLogging
import Box.tryo

import scala.concurrent.ExecutionContext

object VolumeSegmentIndexService {
  def canHaveSegmentIndex(
      remoteDatastoreClient: TSRemoteDatastoreClient,
      fallbackLayer: Option[RemoteFallbackLayer]
  )(implicit ec: ExecutionContext, tc: TokenContext): Fox[Boolean] =
    fallbackLayer match {
      case Some(layer) => remoteDatastoreClient.hasSegmentIndexFile(layer)
      case None        => Fox.successful(true)
    }
}

// Segment-to-Bucket index for volume tracings in FossilDB
// key: tracing id, segment id, mag – value: list of buckets
// used for calculating segment statistics
class VolumeSegmentIndexService @Inject() (
    val tracingDataStore: TracingDataStore,
    remoteDatastoreClient: TSRemoteDatastoreClient,
    temporaryTracingService: TemporaryTracingService
) extends KeyValueStoreConversions
    with ProtoGeometryConversions
    with VolumeBucketCompression
    with SegmentIndexKeyHelper
    with ReversionHelper
    with LazyLogging {

  private val volumeSegmentIndexClient: FossilDBClient = tracingDataStore.volumeSegmentIndex

  // Add segment index to merged tracing if all source tracings have a segment index
  def shouldCreateSegmentIndexForMerged(tracings: Seq[VolumeTracing]): Boolean =
    tracings.forall(_.getHasSegmentIndex)

  // Copies the segment index entries of a persisted tracing to a new tracing id by rewriting the key prefix,
  // instead of recomputing the index bucket by bucket. Only entries for mags in magsToKeep are copied.
  def duplicateSegmentIndex(
      sourceTracingId: String,
      newTracingId: String,
      sourceVersion: Long,
      newVersion: Long,
      magsToKeep: Set[Vec3Int]
  )(implicit ec: ExecutionContext): Fox[Unit] = {
    val putBuffer = new FossilDBPutBuffer(volumeSegmentIndexClient, version = Some(newVersion))
    val sourceIterator =
      new VersionedFossilDbIterator(
        segmentIndexKeyPrefix(sourceTracingId),
        volumeSegmentIndexClient,
        Some(sourceVersion)
      )
    for {
      _ <- Fox.serialCombined(sourceIterator) { keyValuePair =>
        for {
          mag <- magFromSegmentIndexKey(keyValuePair.key).toFox ?~> s"Malformed segment index key ${keyValuePair.key}"
          newKey <- segmentIndexKeyWithTracingId(keyValuePair.key, sourceTracingId, newTracingId).toFox ?~>
            s"Unexpected segment index key ${keyValuePair.key}"
          _ <- Fox.runIf(magsToKeep.contains(mag))(putBuffer.put(newKey, keyValuePair.value))
        } yield ()
      }
      _ <- putBuffer.flush()
    } yield ()
  }

  def updateFromBucket(
      volumeLayer: VolumeTracingLayer,
      segmentIndexBuffer: VolumeSegmentIndexBuffer,
      bucketPosition: BucketPosition,
      bucketBytes: Array[Byte],
      previousBucketBytesBox: Box[Array[Byte]],
      editableMappingTracingId: Option[String]
  )(implicit ec: ExecutionContext, stats: UpdateTimingStats): Fox[Unit] =
    for {
      bucketBytesDecompressed <- stats.time("segmentIndex.decompress")(
        if (isRevertedElement(bucketBytes)) {
          Fox.successful(segmentIndexBuffer.emptySingleElementBucketArrayForElementClass)
        } else {
          tryo(
            decompressIfNeeded(
              bucketBytes,
              volumeLayer.expectedUncompressedBucketSize,
              "updating segment index, new bucket data"
            )
          ).toFox
        }
      )
      previousBucketBytesWithEmptyFallback <- segmentIndexBuffer
        .bytesWithEmptyFallback(previousBucketBytesBox)
        .toFox ?~> Msg.Annotation.Volume.SegmentIndex.updateGetPreviousBucketFailed
      segmentIds: Set[Long] <- stats.time("segmentIndex.collectSegmentIds")(
        collectSegmentIds(bucketBytesDecompressed, volumeLayer.elementClass).toFox
      )
      previousSegmentIds: Set[Long] <- stats.time("segmentIndex.collectSegmentIds")(
        collectSegmentIds(
          previousBucketBytesWithEmptyFallback,
          volumeLayer.elementClass
        ).toFox
      ) ?~> Msg.Annotation.Volume.SegmentIndex.updateCollectSegmentIdsFailed
      additions = segmentIds.diff(previousSegmentIds)
      removals = previousSegmentIds.diff(segmentIds)
      _ = stats.count("segmentIndex.additions", additions.size)
      _ = stats.count("segmentIndex.removals", removals.size)
      // When fallback layer is used we also need to include relevant segments here into the fossildb since otherwise the fallback layer would be used with invalid data
      _ <- stats.time("segmentIndex.removeBucket")(
        Fox.runIf(removals.nonEmpty)(
          removeBucketFromSegmentIndex(segmentIndexBuffer, removals.toList, bucketPosition, editableMappingTracingId)
        )
      ) ?~> Msg.Annotation.Volume.SegmentIndex.updateRemoveBucketFailed
      // When fallback layer is used, copy the entire bucketlist for this segment instead of one bucket
      _ <- stats.time("segmentIndex.addBucket")(
        Fox.runIf(additions.nonEmpty)(
          addBucketToSegmentIndex(segmentIndexBuffer, additions.toList, bucketPosition, editableMappingTracingId)
        )
      ) ?~> Msg.Annotation.Volume.SegmentIndex.updateAddBucketFailed
    } yield ()

  def updateFromBucketRemovalsAndAdditions(
      tracingId: String,
      tracing: VolumeTracing,
      fallbackLayer: Option[RemoteFallbackLayer],
      version: Long,
      additions: Map[BucketPosition, Set[Long]],
      removals: Map[BucketPosition, Set[Long]]
  )(implicit ec: ExecutionContext, tc: TokenContext): Fox[Unit] =
    for {
      segmentIndexBuffer = new VolumeSegmentIndexBuffer(
        tracingId,
        elementClassFromProto(tracing.elementClass),
        tracing.mappingName,
        volumeSegmentIndexClient,
        version,
        remoteDatastoreClient,
        fallbackLayer,
        AdditionalAxis.fromProtosAsOpt(tracing.additionalAxes),
        temporaryTracingService,
        tc
      )
      _ <- Fox.serialCombined(removals.toList) { case (bucketPosition, segmentIds) =>
        Fox.runIf(segmentIds.nonEmpty)(
          removeBucketFromSegmentIndex(
            segmentIndexBuffer,
            segmentIds.toList,
            bucketPosition,
            editableMappingTracingId = None
          )
        )
      }
      _ <- Fox.serialCombined(additions.toList) { case (bucketPosition, segmentIds) =>
        Fox.runIf(segmentIds.nonEmpty)(
          addBucketToSegmentIndex(
            segmentIndexBuffer,
            segmentIds.toList,
            bucketPosition,
            editableMappingTracingId = None
          )
        )
      }
      _ <- segmentIndexBuffer.flush()
    } yield ()

  private def removeBucketFromSegmentIndex(
      segmentIndexBuffer: VolumeSegmentIndexBuffer,
      segmentIds: List[Long],
      bucketPosition: BucketPosition,
      editableMappingTracingId: Option[String]
  )(implicit ec: ExecutionContext): Fox[Unit] =
    for {
      previousBucketPositionsBySegment: Seq[(Long, Set[Vec3IntProto])] <- segmentIndexBuffer.getMultiple(
        segmentIds,
        bucketPosition.mag,
        editableMappingTracingId,
        None, // use newest version
        bucketPosition.additionalCoordinates
      )
      bucketPositionProto = bucketPosition.toVec3IntProto
      _ = previousBucketPositionsBySegment.foreach { case (segmentId, previousBucketPositions) =>
        val newBucketPositions = previousBucketPositions - bucketPositionProto
        segmentIndexBuffer.put(
          segmentId,
          bucketPosition.mag,
          bucketPosition.additionalCoordinates,
          newBucketPositions,
          markAsChanged = true
        )
      }
    } yield ()

  private def addBucketToSegmentIndex(
      segmentIndexBuffer: VolumeSegmentIndexBuffer,
      segmentIds: List[Long],
      bucketPosition: BucketPosition,
      editableMappingTracingId: Option[String]
  )(implicit ec: ExecutionContext): Fox[Unit] =
    for {
      previousBucketPositionsBySegment: Seq[(Long, Set[Vec3IntProto])] <- segmentIndexBuffer.getMultiple(
        segmentIds,
        bucketPosition.mag,
        editableMappingTracingId,
        None, // use newest version
        bucketPosition.additionalCoordinates
      )
      _ = previousBucketPositionsBySegment.foreach { case (segmentId, previousBucketPositions) =>
        val newBucketPositions = previousBucketPositions + bucketPosition.toVec3IntProto
        segmentIndexBuffer.put(
          segmentId,
          bucketPosition.mag,
          bucketPosition.additionalCoordinates,
          newBucketPositions,
          markAsChanged = true
        )
      }
    } yield ()

  private lazy val nativeBucketScanner = new NativeBucketScanner()

  private def collectSegmentIds(bytes: Array[Byte], elementClass: ElementClass.Value): Box[Set[Long]] =
    tryo(
      nativeBucketScanner
        .collectSegmentIds(
          bytes,
          ElementClass.bytesPerElement(elementClass),
          ElementClass.isSigned(elementClass),
          skipZeroes = true
        )
        .toSet
    )

  def getSegmentToBucketIndex(
      tracing: VolumeTracing,
      fallbackLayer: Option[RemoteFallbackLayer],
      tracingId: String,
      segmentId: Long,
      mag: Vec3Int,
      mappingName: Option[String],
      editableMappingTracingId: Option[String],
      annotationVersion: Long,
      additionalCoordinates: Option[Seq[AdditionalCoordinate]]
  )(implicit ec: ExecutionContext, tc: TokenContext): Fox[Set[Vec3IntProto]] =
    for {
      isTemporaryTracing <- temporaryTracingService.isTemporaryTracing(tracingId)
      segmentIndexReader = new VolumeSegmentIndexBuffer(
        tracingId = tracingId,
        elementClass = elementClassFromProto(tracing.elementClass),
        mappingName = mappingName,
        volumeSegmentIndexClient = volumeSegmentIndexClient,
        version = annotationVersion,
        remoteDatastoreClient = remoteDatastoreClient,
        fallbackLayer = fallbackLayer,
        additionalAxes = AdditionalAxis.fromProtosAsOpt(tracing.additionalAxes),
        temporaryTracingService = temporaryTracingService,
        tc = tc,
        isReadOnly = true,
        toTemporaryStore = isTemporaryTracing
      )
      bucketPositions <- segmentIndexReader.getOne(segmentId, mag, editableMappingTracingId, additionalCoordinates)
    } yield bucketPositions

  // The action deleting a segment's data carries no mag, so it always spans every mag (and, if the
  // volume has additional axes, every point in their coordinate space) of the tracing.
  def getAllBucketPositionsForSegment(
      tracing: VolumeTracing,
      fallbackLayer: Option[RemoteFallbackLayer],
      tracingId: String,
      segmentId: Long,
      mappingName: Option[String],
      editableMappingTracingId: Option[String],
      annotationVersion: Long
  )(implicit ec: ExecutionContext, tc: TokenContext): Fox[List[BucketPosition]] = {
    val possibleAdditionalCoordinates =
      AdditionalAxis.coordinateSpace(AdditionalAxis.fromProtosAsOpt(tracing.additionalAxes)).map(Some(_))
    val additionalCoordinateList =
      if (possibleAdditionalCoordinates.isEmpty) List(None) else possibleAdditionalCoordinates.toList
    for {
      bucketPositionsPerMag <- Fox.serialCombined(tracing.mags.toList) { magProto =>
        val mag = vec3IntFromProto(magProto)
        for {
          bucketPositionsPerCoordinates <- Fox.serialCombined(additionalCoordinateList) { additionalCoordinates =>
            for {
              bucketPositionsRaw <- getSegmentToBucketIndex(
                tracing,
                fallbackLayer,
                tracingId,
                segmentId,
                mag,
                mappingName,
                editableMappingTracingId,
                annotationVersion,
                additionalCoordinates
              )
            } yield bucketPositionsRaw.toList
              .map(vec3IntFromProto)
              .map(_ * mag * DataLayer.bucketLength)
              .map(bp => BucketPosition(bp.x, bp.y, bp.z, mag, additionalCoordinates))
          }
        } yield bucketPositionsPerCoordinates.flatten
      }
    } yield bucketPositionsPerMag.flatten
  }

}
