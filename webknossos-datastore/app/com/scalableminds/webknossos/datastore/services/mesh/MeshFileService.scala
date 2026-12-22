package com.scalableminds.webknossos.datastore.services.mesh

import com.scalableminds.util.Msg
import com.scalableminds.util.accesscontext.TokenContext
import com.scalableminds.util.box.{Box, Empty}
import com.scalableminds.util.cache.AlfuCache
import com.scalableminds.util.geometry.Vec3Int
import com.scalableminds.util.tools.{JsonAutoFormat, Fox}
import com.scalableminds.util.tools.Fox.toFox
import com.scalableminds.webknossos.datastore.models.datasource.{
  DataLayer,
  DataSourceId,
  LayerAttachment,
  LayerAttachmentDataformat
}
import com.scalableminds.webknossos.datastore.helpers.UnsignedLong
import com.scalableminds.webknossos.datastore.storage.AttachmentKey
import com.typesafe.scalalogging.LazyLogging

import javax.inject.Inject
import scala.concurrent.ExecutionContext

case class ListMeshChunksRequest(
    meshFileName: String,
    segmentId: UnsignedLong,
    annotationVersion: Option[Long]
) derives JsonAutoFormat

case class MeshChunkDataRequest(
    byteOffset: Long,
    byteSize: Int,
    segmentId: Option[UnsignedLong] // Only relevant for neuroglancer precomputed meshes, needed because of sharding
) derives JsonAutoFormat

case class MeshChunkDataRequestList(
    meshFileName: String,
    requests: Seq[MeshChunkDataRequest]
) derives JsonAutoFormat

case class MeshFileKey(dataSourceId: DataSourceId, layerName: String, attachment: LayerAttachment) extends AttachmentKey

// Sent to wk frontend
case class MeshFileInfo(
    name: String,
    mappingName: Option[String],
    mag: Option[Vec3Int], // None if the mesh file does not store it
    formatVersion: Long
) derives JsonAutoFormat

class MeshFileService @Inject() (
    hdf5MeshFileService: Hdf5MeshFileService,
    zarrMeshFileService: ZarrMeshFileService,
    neuroglancerPrecomputedMeshService: NeuroglancerPrecomputedMeshFileService
) extends LazyLogging {

  private val meshFileKeyCache: AlfuCache[(DataSourceId, String, String), MeshFileKey] =
    AlfuCache() // dataSourceId, layerName, meshFileName → MeshFileKey

  def lookUpMeshFileKey(dataSourceId: DataSourceId, dataLayer: DataLayer, meshFileName: String)(implicit
      ec: ExecutionContext
  ): Fox[MeshFileKey] =
    meshFileKeyCache.getOrLoad(
      (dataSourceId, dataLayer.name, meshFileName),
      _ => lookUpMeshFileKeyImpl(dataSourceId, dataLayer, meshFileName).toFox
    )

  private def lookUpMeshFileKeyImpl(
      dataSourceId: DataSourceId,
      dataLayer: DataLayer,
      meshFileName: String
  ): Box[MeshFileKey] =
    for {
      attachment <- dataLayer.attachments match {
        case Some(attachments) => Box.fromOption(attachments.meshes.find(_.name == meshFileName))
        case None              => Empty
      }
      _ <- Box.fromBool(attachment.path.isAbsolute) ?~> Msg.Mesh.File.pathNotAbsolute
    } yield MeshFileKey(
      dataSourceId,
      dataLayer.name,
      attachment
    )

  def listMeshFiles(dataSourceId: DataSourceId, dataLayer: DataLayer)(using
      ec: ExecutionContext,
      tc: TokenContext
  ): Fox[Seq[MeshFileInfo]] = {
    val meshFileNames = dataLayer.attachments.map(_.meshes).getOrElse(Seq.empty).map(_.name)

    Fox.fromFuture(
      Fox
        .serialSequence(meshFileNames) { meshFileName =>
          for {
            meshFileKey <- lookUpMeshFileKey(dataSourceId, dataLayer, meshFileName) ?~> Msg.Mesh.File
              .lookUpFailed(meshFileName)
            formatVersion <- versionForMeshFile(meshFileKey) ?~> Msg.Mesh.File.readVersionFailed(meshFileName)
            mappingName <- mappingNameForMeshFile(meshFileKey) ?~> Msg.Mesh.File.readMappingNameFailed(meshFileName)
            mag <- magForMeshFile(meshFileKey)
          } yield MeshFileInfo(meshFileName, mappingName, mag, formatVersion)
        }
        // Only return successes, we don’t want a malformed file breaking the list request.
        .map { (boxes: Seq[Box[MeshFileInfo]]) =>
          boxes.filter(_.isEmpty).foreach { emptyBox =>
            logger.warn(s"Failed to list a mesh file for $dataSourceId: $emptyBox")
          }
          boxes.flatten
        }
    )
  }

  // Same as above but this variant constructs the meshFilePath itself and converts null to None. Mesh files computed
  // without a mapping may store an empty mapping name, which also becomes None.
  def mappingNameForMeshFile(
      meshFileKey: MeshFileKey
  )(using ec: ExecutionContext, tc: TokenContext): Fox[Option[String]] = {
    val mappingNameFox = meshFileKey.attachment.dataFormat match {
      case LayerAttachmentDataformat.zarr3 =>
        zarrMeshFileService.mappingNameForMeshFile(meshFileKey)
      case LayerAttachmentDataformat.hdf5 =>
        hdf5MeshFileService.mappingNameForMeshFile(meshFileKey).toFox
      case LayerAttachmentDataformat.neuroglancerPrecomputed =>
        Fox.successful(None)
      case _ => unsupportedDataFormat(meshFileKey)
    }
    mappingNameFox.map(_.filter(_.nonEmpty))
  }

  private def magForMeshFile(
      meshFileKey: MeshFileKey
  )(using ec: ExecutionContext, tc: TokenContext): Fox[Option[Vec3Int]] =
    meshFileKey.attachment.dataFormat match {
      case LayerAttachmentDataformat.zarr3 =>
        zarrMeshFileService.magForMeshFile(meshFileKey)
      case LayerAttachmentDataformat.hdf5 =>
        Fox.successful(hdf5MeshFileService.magForMeshFile(meshFileKey))
      case _ => Fox.successful(None)
    }

  private def versionForMeshFile(meshFileKey: MeshFileKey)(using ec: ExecutionContext, tc: TokenContext): Fox[Long] =
    meshFileKey.attachment.dataFormat match {
      case LayerAttachmentDataformat.zarr3 =>
        zarrMeshFileService.versionForMeshFile(meshFileKey)
      case LayerAttachmentDataformat.hdf5 =>
        Fox.successful(hdf5MeshFileService.versionForMeshFile(meshFileKey))
      case LayerAttachmentDataformat.neuroglancerPrecomputed =>
        Fox.successful(NeuroglancerMesh.meshInfoVersion)
      case _ => unsupportedDataFormat(meshFileKey)
    }

  def getVertexQuantizationBits(meshFileKey: MeshFileKey)(using ec: ExecutionContext, tc: TokenContext): Fox[Int] =
    meshFileKey.attachment.dataFormat match {
      case LayerAttachmentDataformat.neuroglancerPrecomputed =>
        neuroglancerPrecomputedMeshService.getVertexQuantizationBits(meshFileKey)
      case _ => Fox.successful(0)
    }

  def listMeshChunksForSegmentsMerged(
      meshFileKey: MeshFileKey,
      segmentIds: Seq[Long],
      segmentIdsAreFromAgglomerate: Boolean, // e.g. of a mapping or an editable mapping
      failOnZeroChunks: Boolean = true
  )(using
      ec: ExecutionContext,
      tc: TokenContext
  ): Fox[WebknossosSegmentInfo] =
    meshFileKey.attachment.dataFormat match {
      case LayerAttachmentDataformat.zarr3 =>
        zarrMeshFileService.listMeshChunksForMultipleSegments(
          meshFileKey,
          segmentIds,
          segmentIdsAreFromAgglomerate,
          failOnZeroChunks
        )
      case LayerAttachmentDataformat.hdf5 =>
        hdf5MeshFileService.listMeshChunksForMultipleSegments(meshFileKey, segmentIds, failOnZeroChunks)
      case LayerAttachmentDataformat.neuroglancerPrecomputed =>
        neuroglancerPrecomputedMeshService.listMeshChunksForMultipleSegments(
          meshFileKey,
          segmentIds,
          failOnZeroChunks
        )
      case _ => unsupportedDataFormat(meshFileKey)
    }

  def readMeshChunk(meshFileKey: MeshFileKey, meshChunkDataRequests: Seq[MeshChunkDataRequest])(using
      ec: ExecutionContext,
      tc: TokenContext
  ): Fox[(Array[Byte], String)] =
    meshFileKey.attachment.dataFormat match {
      case LayerAttachmentDataformat.zarr3 => zarrMeshFileService.readMeshChunk(meshFileKey, meshChunkDataRequests)
      case LayerAttachmentDataformat.hdf5 => hdf5MeshFileService.readMeshChunk(meshFileKey, meshChunkDataRequests).toFox
      case LayerAttachmentDataformat.neuroglancerPrecomputed =>
        neuroglancerPrecomputedMeshService.readMeshChunk(meshFileKey, meshChunkDataRequests)
      case _ => unsupportedDataFormat(meshFileKey)
    }

  def clearCache(dataSourceId: DataSourceId, layerNameOpt: Option[String]): Int = {
    meshFileKeyCache.clear { case (keyDataSourceId, keyLayerName, _) =>
      dataSourceId == keyDataSourceId && layerNameOpt.forall(_ == keyLayerName)
    }

    val clearedHdf5Count = hdf5MeshFileService.clearCache(dataSourceId, layerNameOpt)

    val clearedZarrCount = zarrMeshFileService.clearCache(dataSourceId, layerNameOpt)

    val clearedNeuroglancerCount = neuroglancerPrecomputedMeshService.clearCache(dataSourceId, layerNameOpt)

    clearedHdf5Count + clearedZarrCount + clearedNeuroglancerCount
  }

  private def unsupportedDataFormat(meshFileKey: MeshFileKey)(implicit ec: ExecutionContext) =
    Fox.failure(s"Trying to load mesh file with unsupported data format ${meshFileKey.attachment.dataFormat}")
}
