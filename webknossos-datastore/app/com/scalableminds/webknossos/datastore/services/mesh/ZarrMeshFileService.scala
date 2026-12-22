package com.scalableminds.webknossos.datastore.services.mesh

import com.scalableminds.util.Msg
import com.scalableminds.util.accesscontext.TokenContext
import com.scalableminds.util.cache.AlfuCache
import com.scalableminds.util.geometry.{Vec3Float, Vec3Int}
import com.scalableminds.util.tools.{Fox, JsonHelper}
import com.scalableminds.util.tools.Fox.toFox
import com.scalableminds.webknossos.datastore.models.datasource.DataSourceId
import com.scalableminds.webknossos.datastore.services.{ArrayArtifactHashing, VoxelyticsZarrArtifactUtils}
import com.scalableminds.webknossos.datastore.storage.DataVaultService
import play.api.libs.json.{JsResult, JsValue, Reads}

import javax.inject.Inject
import scala.concurrent.ExecutionContext

case class MeshFileAttributes(
    formatVersion: Long,
    meshFormat: String, // AKA encoding (e.g. "draco")
    lodScaleMultiplier: Double,
    transform: Array[Array[Double]],
    hashFunction: Option[String], // Only before format version 10
    nBuckets: Option[Long], // Only before format version 10
    mappingName: Option[String],
    mag: Option[Vec3Int], // The mag of the segmentation the meshes were computed from
    nInnerNodeLayers: Option[Int], // Only from format version 10
    mergeTreeOrderMappings: Option[Seq[Int]] // Only from format version 10
) extends ArrayArtifactHashing {
  lazy val applyHashFunction: Option[Long => Long] = hashFunction.map(getHashFunction)
}

object MeshFileAttributes extends MeshFileUtils with VoxelyticsZarrArtifactUtils {
  implicit object MeshFileAttributesZarr3GroupHeaderReads extends Reads[MeshFileAttributes] {
    override def reads(json: JsValue): JsResult[MeshFileAttributes] = {
      val meshFileAttrs = lookUpArtifactAttributes(json)
      for {
        formatVersion <- readArtifactSchemaVersion(json)
        meshFormat <- (meshFileAttrs \ attrKeyMeshFormat).validate[String]
        lodScaleMultiplier <- (meshFileAttrs \ attrKeyLodScaleMultiplier).validate[Double]
        transform <- (meshFileAttrs \ attrKeyTransform).validate[Array[Array[Double]]]
        hashFunction <- (meshFileAttrs \ attrKeyHashFunction).validateOpt[String]
        nBuckets <- (meshFileAttrs \ attrKeyNBuckets).validateOpt[Long]
        mappingName <- (meshFileAttrs \ attrKeyMappingName).validateOpt[String]
        nInnerNodeLayers <- (meshFileAttrs \ attrKeyNInnerNodeLayers).validateOpt[Int]
        mergeTreeOrderMappings <- (meshFileAttrs \ attrKeyMergeTreeOrderMappings).validateOpt[Seq[Int]]
      } yield MeshFileAttributes(
        formatVersion,
        meshFormat,
        lodScaleMultiplier,
        transform,
        hashFunction,
        nBuckets,
        mappingName,
        // A missing or malformed mag must not make the mesh file unusable.
        (meshFileAttrs \ attrKeyMag).asOpt[Vec3Int],
        nInnerNodeLayers,
        mergeTreeOrderMappings
      )
    }
  }
}

// Positions and transforms of the mesh chunks of Zarr mesh files.
trait ZarrMeshFileLodHelper extends NeuroglancerMeshHelper with MeshFileUtils {

  override def computeGlobalPosition(
      segmentInfo: NeuroglancerSegmentManifest,
      lod: Int,
      lodScaleMultiplier: Double,
      currentChunk: Int
  ): Vec3Float =
    segmentInfo.gridOrigin + segmentInfo.chunkPositions(lod)(currentChunk).toVec3Float * segmentInfo.chunkShape * Math
      .pow(2, lod) * segmentInfo.lodScales(lod) * lodScaleMultiplier

  override def getLodTransform(
      segmentInfo: NeuroglancerSegmentManifest,
      lodScaleMultiplier: Double,
      transform: Array[Array[Double]],
      lod: Int
  ): Array[Array[Double]] = transform
}

/** Mesh files in Zarr format. The neuroglancer array holds the mesh data of all segments, and for each segment a
  * manifest lists its mesh chunks per level of detail. How the manifest and mesh data of a segment are found depends on
  * the format version:
  *   - Up to version 9, a hash table maps each segment id to its manifest in the neuroglancer array, which directly
  *     follows the segment's mesh data. See ZarrMeshFileHashTableService.
  *   - From version 10, a static B-tree maps each segment id to a row of segment mesh metadata, which holds the offsets
  *     of the segment's mesh data and of its manifest in the separate manifests array. The rows are sorted so that the
  *     segments of an agglomerate are contiguous, so its meshes are found with a few reads. See
  *     ZarrMeshFileBTreeService.
  */
class ZarrMeshFileService @Inject() (
    arrays: ZarrMeshFileArrays,
    hashTableMeshFileService: ZarrMeshFileHashTableService,
    bTreeMeshFileService: ZarrMeshFileBTreeService,
    dataVaultService: DataVaultService
) extends MeshFileUtils {

  private lazy val attributesCache = AlfuCache[MeshFileKey, MeshFileAttributes]()

  private def readMeshFileAttributesImpl(
      meshFileKey: MeshFileKey
  )(using ec: ExecutionContext, tc: TokenContext): Fox[MeshFileAttributes] =
    for {
      groupVaultPath <- dataVaultService.vaultPathFor(meshFileKey.attachment)
      groupHeaderBytes <- (groupVaultPath / MeshFileAttributes.FILENAME_ZARR_JSON)
        .readBytes() ?~> "Could not read mesh file zarr group file"
      meshFileAttributes <- JsonHelper
        .parseAs[MeshFileAttributes](groupHeaderBytes)
        .toFox ?~> "Could not parse meshFile attributes from zarr group file."
    } yield meshFileAttributes

  private def readMeshFileAttributes(
      meshFileKey: MeshFileKey
  )(using ec: ExecutionContext, tc: TokenContext): Fox[MeshFileAttributes] =
    attributesCache.getOrLoad(meshFileKey, key => readMeshFileAttributesImpl(key))

  def readMeshFileMetadata(
      meshFileKey: MeshFileKey
  )(using ec: ExecutionContext, tc: TokenContext): Fox[(String, Double, Array[Array[Double]])] =
    for {
      meshFileAttributes <- readMeshFileAttributes(meshFileKey)
    } yield (meshFileAttributes.meshFormat, meshFileAttributes.lodScaleMultiplier, meshFileAttributes.transform)

  def versionForMeshFile(meshFileKey: MeshFileKey)(using ec: ExecutionContext, tc: TokenContext): Fox[Long] =
    for {
      meshFileAttributes <- readMeshFileAttributes(meshFileKey)
    } yield meshFileAttributes.formatVersion

  def mappingNameForMeshFile(
      meshFileKey: MeshFileKey
  )(using ec: ExecutionContext, tc: TokenContext): Fox[Option[String]] =
    for {
      meshFileAttributes <- readMeshFileAttributes(meshFileKey)
    } yield meshFileAttributes.mappingName

  def magForMeshFile(meshFileKey: MeshFileKey)(using ec: ExecutionContext, tc: TokenContext): Fox[Option[Vec3Int]] =
    for {
      meshFileAttributes <- readMeshFileAttributes(meshFileKey)
    } yield meshFileAttributes.mag

  def listMeshChunksForMultipleSegments(
      meshFileKey: MeshFileKey,
      segmentIds: Seq[Long],
      segmentIdsAreFromAgglomerate: Boolean,
      failOnZeroChunks: Boolean
  )(using
      ec: ExecutionContext,
      tc: TokenContext
  ): Fox[WebknossosSegmentInfo] =
    for {
      meshFileAttributes <- readMeshFileAttributes(meshFileKey)
      lookups <- lookUpSegments(
        meshFileKey,
        segmentIds,
        meshFileAttributes,
        segmentIdsAreFromAgglomerate
      ) ?~> Msg.Mesh.File.listChunksFailed(segmentIds.mkString(","), meshFileKey.attachment.name)
      _ <- Fox.fromBool(lookups.exists(_.hasEntry) || !failOnZeroChunks) ?~> Msg.Mesh.File
        .zeroChunks(segmentIds.mkString(","), meshFileKey.attachment.name)
      wkChunkInfos <- WebknossosSegmentInfo.fromSegmentLookups(lookups, meshFileAttributes.meshFormat).toFox
    } yield wkChunkInfos

  private def lookUpSegments(
      meshFileKey: MeshFileKey,
      segmentIds: Seq[Long],
      meshFileAttributes: MeshFileAttributes,
      segmentIdsAreFromAgglomerate: Boolean
  )(using ec: ExecutionContext, tc: TokenContext): Fox[List[SegmentMeshLookup]] =
    if (meshFileAttributes.formatVersion >= 10)
      bTreeMeshFileService.lookUpSegments(meshFileKey, segmentIds, meshFileAttributes, segmentIdsAreFromAgglomerate)
    else hashTableMeshFileService.lookUpSegments(meshFileKey, segmentIds, meshFileAttributes)

  def readMeshChunk(meshFileKey: MeshFileKey, meshChunkDataRequests: Seq[MeshChunkDataRequest])(using
      ec: ExecutionContext,
      tc: TokenContext
  ): Fox[(Array[Byte], String)] =
    for {
      meshFileAttributes <- readMeshFileAttributes(meshFileKey)
      neuroglancerArray <- arrays.open(meshFileKey, keyNeuroglancer)
      byteRanges = meshChunkDataRequests.map(request => (request.byteOffset, request.byteOffset + request.byteSize))
      meshChunks <- arrays.readByteRanges(neuroglancerArray, byteRanges)
      meshData = Array.concat(meshChunks*)
    } yield (meshData, meshFileAttributes.meshFormat)

  def clearCache(dataSourceId: DataSourceId, layerNameOpt: Option[String]): Int = {
    attributesCache.clear { meshFileKey =>
      meshFileKey.dataSourceId == dataSourceId && layerNameOpt.forall(meshFileKey.layerName == _)
    }
    bTreeMeshFileService.clearCache(dataSourceId, layerNameOpt)
    arrays.clearCache(dataSourceId, layerNameOpt)
  }
}
