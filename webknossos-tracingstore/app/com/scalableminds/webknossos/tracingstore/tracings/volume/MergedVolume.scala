package com.scalableminds.webknossos.tracingstore.tracings.volume

import java.io.File
import com.scalableminds.util.geometry.Vec3Int
import com.scalableminds.util.tools.{ByteUtils, Fox, FoxIterator, MathUtils}
import com.scalableminds.webknossos.datastore.models.BucketPosition
import com.scalableminds.webknossos.datastore.VolumeTracing.VolumeTracing.ElementClassProto
import com.scalableminds.webknossos.datastore.geometry.Vec3IntProto
import com.scalableminds.webknossos.datastore.helpers.{NativeBucketScanner, ProtoGeometryConversions}
import com.scalableminds.webknossos.datastore.models.datasource.{DataLayer, ElementClass}

import scala.collection.mutable
import scala.concurrent.ExecutionContext

case class MergedVolumeStats(
    largestSegmentId: Option[Long],
    seenMags: Set[Vec3Int],
    idMaps: Seq[Map[Long, Long]],
    createdSegmentIndex: Boolean
) extends ProtoGeometryConversions {
  def magsMergedWith(other: Seq[Vec3IntProto]): Seq[Vec3IntProto] =
    (seenMags ++ other.map(vec3IntFromProto).toSet).toSeq.sortBy(_.maxDim).map(vec3IntToProto)
}

// Result of importing a data zip into an existing volume tracing: the imported segment items with their ids adapted
// to the imported volume data (see ImportedSegmentItems.remapSegmentIds), and the new largest segment id, which also
// covers the segment items.
case class VolumeDataImportResult(
    remappedSegmentItems: Option[ImportedSegmentItems],
    largestSegmentId: Long
)

object MergedVolumeStats {
  def empty(createdSegmentIndex: Boolean): MergedVolumeStats =
    MergedVolumeStats(None, Set.empty, List.empty, createdSegmentIndex)
}

class MergedVolume(elementClass: ElementClassProto, remapSegmentIds: Boolean, initialLargestSegmentId: Long = 0)
    extends ByteUtils
    with VolumeDataZipHelper
    with VolumeBucketCompression
    with ProtoGeometryConversions {
  private val mergedVolume = mutable.HashMap.empty[BucketPosition, Array[Byte]]
  private val idSets = mutable.ListBuffer[mutable.Set[Long]]()
  private var idMaps = Seq[(Array[Long], Array[Long])]()
  private var largestCollectedSegmentId: Long = 0
  private var largestRemappedSegmentId: Long = 0
  private val bytesPerElement = ElementClass.bytesPerElement(ElementClass.fromProto(elementClass))
  private val elementsAreSigned = ElementClass.isSigned(ElementClass.fromProto(elementClass))
  private lazy val expectedUncompressedBucketSize: Int =
    ElementClass
      .bytesPerElement(ElementClass.fromProto(elementClass)) * scala.math.pow(DataLayer.bucketLength, 3).intValue
  private lazy val bucketScanner = new NativeBucketScanner()

  // Unlike addIdSetFromBucketStream, this also collects the ids if remapSegmentIds is false, so that
  // largestSegmentId accounts for the imported ids in that case, too (they are not remapped then).
  def addIdSetFromDataZip(zipFile: File)(implicit ec: ExecutionContext): Fox[Unit] = {
    val importIdSet: mutable.Set[Long] = scala.collection.mutable.Set()
    val unzipResult = withBucketsFromZip(zipFile) { (_, bucketBytes) =>
      val bucketSegmentIds =
        bucketScanner.collectSegmentIds(bucketBytes, bytesPerElement, elementsAreSigned, skipZeroes = true)
      Fox.successful(importIdSet ++= bucketSegmentIds)
    }
    for {
      _ <- unzipResult
      _ = addIdSet(importIdSet)
    } yield ()
  }

  def addIdSetFromBucketStream(
      bucketStream: FoxIterator[(BucketPosition, Array[Byte])],
      allowedMags: Set[Vec3Int]
  )(implicit ec: ExecutionContext): Fox[Unit] =
    if (remapSegmentIds) {
      val idSet: mutable.Set[Long] = scala.collection.mutable.Set()
      for {
        _ <- bucketStream.foreach { case (bucketPosition, data) =>
          if (allowedMags.contains(bucketPosition.mag)) {
            val bucketSegmentIds =
              bucketScanner.collectSegmentIds(data, bytesPerElement, elementsAreSigned, skipZeroes = true)
            idSet ++= bucketSegmentIds
          }
        }
        _ = addIdSet(idSet)
      } yield ()
    } else Fox.successful(())

  private def addIdSet(idSet: mutable.Set[Long]): Unit = {
    idSets += idSet
    largestCollectedSegmentId = idSet.foldLeft(largestCollectedSegmentId)(MathUtils.maxUnsigned)
  }

  // None if no ids were collected (remapping disabled), as the merged data then keeps the source ids
  def largestSegmentId: Option[Long] =
    if (idMaps.nonEmpty) Some(largestRemappedSegmentId)
    else if (idSets.nonEmpty) Some(MathUtils.maxUnsigned(initialLargestSegmentId, largestCollectedSegmentId))
    else None

  private def prepareIdMaps(): Unit =
    if (idSets.isEmpty || (idSets.length == 1 && initialLargestSegmentId == 0) || idMaps.nonEmpty || !remapSegmentIds) {
      ()
    } else {
      val idMapsBuffer = mutable.ListBuffer[mutable.HashMap[Long, Long]]()
      var currentSegmentId: Long = 0
      // Deliberately != rather than >: initialLargestSegmentId can be a uint64 id >= 2^63, which
      // is negative as a signed Long, so > 0 would wrongly treat a real, large id as "unset".
      if (initialLargestSegmentId != 0) {
        idMapsBuffer += mutable.HashMap.empty[Long, Long]
        currentSegmentId = initialLargestSegmentId
      }
      idSets.foreach { idSet =>
        val idMap = mutable.HashMap.empty[Long, Long]
        idSet.foreach { segmentId =>
          currentSegmentId = currentSegmentId + 1
          idMap += ((segmentId, currentSegmentId))
        }
        idMapsBuffer += idMap
      }
      largestRemappedSegmentId = currentSegmentId
      idMaps = idMapsBuffer.toSeq.map(_.toArray.unzip)
    }

  def addFromBucketStream(
      sourceVolumeIndex: Int,
      bucketStream: FoxIterator[(BucketPosition, Array[Byte])],
      allowedMags: Option[Set[Vec3Int]] = None
  )(implicit ec: ExecutionContext): Fox[Unit] =
    bucketStream.foreach { case (bucketPosition, bytes) =>
      if (!isAllZero(bytes) && allowedMags.forall(_.contains(bucketPosition.mag))) {
        add(sourceVolumeIndex, bucketPosition, bytes)
      }
    }

  def addFromDataZip(sourceVolumeIndex: Int, zipFile: File)(implicit ec: ExecutionContext): Fox[Unit] =
    withBucketsFromZip(zipFile) { (bucketPosition, bytes) =>
      Fox.successful(add(sourceVolumeIndex, bucketPosition, bytes))
    }

  def add(sourceVolumeIndex: Int, bucketPosition: BucketPosition, data: Array[Byte]): Unit = {
    prepareIdMaps()
    // Deliberately != rather than >, see the comment on the analogous check in prepareIdMaps above.
    val skipMapping = idMaps.isEmpty || (initialLargestSegmentId != 0 && sourceVolumeIndex == 0)
    if (mergedVolume.contains(bucketPosition)) {
      val previousBucketData = mergedVolume(bucketPosition)
      val idMap = if (skipMapping) (Array.empty[Long], Array.empty[Long]) else idMaps(sourceVolumeIndex)
      val decompressed = decompressIfNeeded(previousBucketData, expectedUncompressedBucketSize, "")
      bucketScanner.mergeVolumeBucketInPlace(
        decompressed,
        data,
        skipMapping,
        idMap._1,
        idMap._2,
        bytesPerElement,
        elementsAreSigned
      )
      val compressed = compressVolumeBucket(decompressed, expectedUncompressedBucketSize)
      mergedVolume.update(bucketPosition, compressed)
    } else {
      if (skipMapping) {
        mergedVolume += ((bucketPosition, compressVolumeBucket(data, expectedUncompressedBucketSize)))
      } else {
        val idMap = idMaps(sourceVolumeIndex)
        val dataMapped =
          bucketScanner.applySegmentIdMapping(data, bytesPerElement, elementsAreSigned, idMap._1, idMap._2)
        mergedVolume += ((bucketPosition, compressVolumeBucket(dataMapped, expectedUncompressedBucketSize)))
      }
    }
  }

  def withMergedBuckets(block: (BucketPosition, Array[Byte]) => Fox[Unit])(implicit ec: ExecutionContext): Fox[Unit] =
    for {
      _ <- Fox.serialCombined(mergedVolume.keysIterator) { bucketPosition =>
        block(bucketPosition, mergedVolume(bucketPosition))
      }
    } yield ()

  private def presentMags: Set[Vec3Int] =
    mergedVolume.map { case (bucketPosition: BucketPosition, _) =>
      bucketPosition.mag
    }.toSet

  // The id map (old id -> new id) of one source volume. Empty if its ids were not remapped.
  def idMapOfSource(sourceVolumeIndex: Int): Map[Long, Long] =
    idMaps.lift(sourceVolumeIndex).map(idMap => idMap._1.zip(idMap._2).toMap).getOrElse(Map.empty)

  def stats(createdSegmentIndex: Boolean): MergedVolumeStats =
    MergedVolumeStats(
      largestSegmentId,
      presentMags,
      idMaps.map(idMap => idMap._1.zip(idMap._2).toMap),
      createdSegmentIndex
    )

}
