package com.scalableminds.webknossos.datastore.services.mesh

import com.scalableminds.util.accesscontext.TokenContext
import com.scalableminds.util.box.Box.tryo
import com.scalableminds.util.tools.Fox
import com.scalableminds.util.tools.Fox.toFox
import ucar.ma2.Array as MultiArray

import javax.inject.Inject
import scala.concurrent.ExecutionContext

/** Looks up segments in Zarr mesh files up to format version 9. A hash table maps each segment id to the manifest of
  * its mesh: the bucket of a segment id spans the rows [bucket_offsets[b], bucket_offsets[b + 1]) of buckets, whose
  * columns are the segment id and the start and end of its manifest in the neuroglancer array. The mesh data of a
  * segment directly precedes its manifest.
  */
class ZarrMeshFileHashTableService @Inject() (arrays: ZarrMeshFileArrays) extends ZarrMeshFileLodHelper {

  // Leaves out the segments whose lookup failed, e.g. because of a read error.
  def lookUpSegments(
      meshFileKey: MeshFileKey,
      segmentIds: Seq[Long],
      meshFileAttributes: MeshFileAttributes
  )(using ec: ExecutionContext, tc: TokenContext): Fox[List[SegmentMeshLookup]] = {
    def lookupOne(segmentId: Long): Fox[Option[SegmentMeshLookup]] =
      listMeshChunksForSegment(meshFileKey, segmentId, meshFileAttributes).shiftBox
        .map(SegmentMeshLookup.fromBox(segmentId, _))
    if (meshFileKey.attachment.path.isRemote)
      Fox.batchCombined(segmentIds, parallelity = 32)(lookupOne).map(_.flatten)
    else
      Fox.serialCombined(segmentIds)(lookupOne).map(_.flatten)
  }

  // Empty if the mesh file has no entry for the segment.
  private def listMeshChunksForSegment(
      meshFileKey: MeshFileKey,
      segmentId: Long,
      meshFileAttributes: MeshFileAttributes
  )(using ec: ExecutionContext, tc: TokenContext): Fox[List[MeshLodInfo]] =
    for {
      (manifestStart, manifestEnd) <- getNeuroglancerSegmentManifestOffsets(meshFileKey, meshFileAttributes, segmentId)
      segmentManifest <- readSegmentManifest(meshFileKey, manifestStart, manifestEnd)
      lods = enrichSegmentInfo(
        segmentManifest,
        meshFileAttributes.lodScaleMultiplier,
        meshFileAttributes.transform,
        manifestStart,
        segmentId
      )
    } yield lods

  private def readSegmentManifest(meshFileKey: MeshFileKey, manifestStart: Long, manifestEnd: Long)(using
      ec: ExecutionContext,
      tc: TokenContext
  ): Fox[NeuroglancerSegmentManifest] =
    for {
      neuroglancerArray <- arrays.open(meshFileKey, keyNeuroglancer)
      manifestBytes <- neuroglancerArray.readAsMultiArray(
        offset = manifestStart,
        shape = (manifestEnd - manifestStart).toInt
      )
      segmentManifest <- tryo(
        NeuroglancerSegmentManifest.fromBytes(manifestBytes.getStorage.asInstanceOf[Array[Byte]])
      ).toFox
    } yield segmentManifest

  // Empty if the mesh file has no entry for the segment.
  private def getNeuroglancerSegmentManifestOffsets(
      meshFileKey: MeshFileKey,
      meshFileAttributes: MeshFileAttributes,
      segmentId: Long
  )(using ec: ExecutionContext, tc: TokenContext): Fox[(Long, Long)] =
    for {
      applyHashFunction <- meshFileAttributes.applyHashFunction.toFox ?~> "Mesh file has no hash function"
      nBuckets <- meshFileAttributes.nBuckets.toFox ?~> "Mesh file has no bucket count"
      bucketIndex = java.lang.Long.remainderUnsigned(applyHashFunction(segmentId), nBuckets)
      bucketOffsetsArray <- arrays.open(meshFileKey, keyBucketOffsets)
      bucketRange <- bucketOffsetsArray.readAsMultiArray(offset = bucketIndex, shape = 2)
      bucketStart <- tryo(bucketRange.getLong(0)).toFox
      bucketEnd <- tryo(bucketRange.getLong(1)).toFox
      bucketSize = (bucketEnd - bucketStart).toInt
      manifestOffsets <-
        if (bucketSize > 0) findManifestOffsetsInBucket(meshFileKey, bucketStart, bucketSize, segmentId)
        else Fox.empty
    } yield manifestOffsets

  // Empty if the bucket has no entry for the segment.
  private def findManifestOffsetsInBucket(
      meshFileKey: MeshFileKey,
      bucketStart: Long,
      bucketSize: Int,
      segmentId: Long
  )(using
      ec: ExecutionContext,
      tc: TokenContext
  ): Fox[(Long, Long)] =
    for {
      bucketsArray <- arrays.open(meshFileKey, keyBuckets)
      bucket <- bucketsArray.readAsMultiArray(offset = Array(bucketStart, 0), shape = Array(bucketSize + 1, 3))
      bucketLocalOffset <- findLocalOffsetInBucket(bucket, segmentId).toFox
      neuroglancerStart = bucket.getLong(bucket.getIndex.set(Array(bucketLocalOffset, 1)))
      neuroglancerEnd = bucket.getLong(bucket.getIndex.set(Array(bucketLocalOffset, 2)))
    } yield (neuroglancerStart, neuroglancerEnd)

  private def findLocalOffsetInBucket(bucket: MultiArray, segmentId: Long): Option[Int] =
    (0 until bucket.getShape()(0)).find(idx => bucket.getLong(bucket.getIndex.set(Array(idx, 0))) == segmentId)
}
