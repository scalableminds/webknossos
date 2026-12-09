package com.scalableminds.webknossos.datastore.controllers

import com.google.inject.Inject
import com.scalableminds.util.Msg
import com.scalableminds.util.objectid.ObjectId
import com.scalableminds.webknossos.datastore.ListOfLong.ListOfLong
import com.scalableminds.webknossos.datastore.services.*
import com.scalableminds.webknossos.datastore.services.mesh.{
  DSFullMeshService,
  FullMeshRequest,
  ListMeshChunksRequest,
  MeshChunkDataRequestList,
  MeshFileService,
  MeshMappingHelper
}
import play.api.libs.json.Json
import play.api.mvc.{Action, AnyContent, PlayBodyParsers}

import scala.concurrent.ExecutionContext

class DSMeshController @Inject() (
    accessTokenService: DataStoreAccessTokenService,
    meshFileService: MeshFileService,
    fullMeshService: DSFullMeshService,
    datasetCache: DatasetCache,
    val dsRemoteWebknossosClient: DSRemoteWebknossosClient,
    val dsRemoteTracingstoreClient: DSRemoteTracingstoreClient,
    val binaryDataServiceHolder: BinaryDataServiceHolder
)(implicit bodyParsers: PlayBodyParsers, ec: ExecutionContext)
    extends Controller
    with MeshMappingHelper {

  override def allowRemoteOrigin: Boolean = true

  def listMeshFiles(datasetId: ObjectId, dataLayerName: String): Action[AnyContent] =
    Action.fox { implicit request =>
      accessTokenService.validateAccessFromTokenContext(UserAccessRequest.readDataset(datasetId)) {
        for {
          (dataSource, dataLayer) <- datasetCache.getWithLayer(datasetId, dataLayerName) ~> NOT_FOUND
          meshFileInfos <- meshFileService.listMeshFiles(dataSource.id, dataLayer)
        } yield Ok(Json.toJson(meshFileInfos))
      }
    }

  def listMeshChunksForSegment(
      datasetId: ObjectId,
      dataLayerName: String,
      /* If targetMappingName is set, assume that meshFile contains meshes for
                                            the oversegmentation. Collect mesh chunks of all *unmapped* segment ids
                                            belonging to the supplied agglomerate id.
                                            If it is not set, use meshFile as is, assume passed id is present in meshFile
                                   Note: in case of an editable mapping, targetMappingName is its baseMapping name.
       */
      targetMappingName: Option[String],
      editableMappingTracingId: Option[String]
  ): Action[ListMeshChunksRequest] =
    Action.fox(validateJson[ListMeshChunksRequest]) { implicit request =>
      accessTokenService.validateAccessFromTokenContext(UserAccessRequest.readDataset(datasetId)) {
        for {
          (dataSource, dataLayer) <- datasetCache.getWithLayer(datasetId, dataLayerName) ~> NOT_FOUND
          meshFileKey <- meshFileService.lookUpMeshFileKey(dataSource.id, dataLayer, request.body.meshFileName)
          mappingNameForMeshFile <- meshFileService.mappingNameForMeshFile(meshFileKey)
          segmentIds: Seq[Long] <- segmentIdsForAgglomerateIdIfNeeded(
            dataSource.id,
            dataLayer,
            targetMappingName,
            editableMappingTracingId,
            request.body.annotationVersion,
            request.body.segmentId.toLong,
            mappingNameForMeshFile,
            omitMissing = false
          )
          chunkInfos <- meshFileService.listMeshChunksForSegmentsMerged(
            meshFileKey,
            segmentIds,
            segmentIdsAreFromAgglomerate = targetMappingName.isDefined
          )
          // Clients only use segmentIdsWithoutMesh to cache the chunk lists of unmapped segments while proofreading.
          isProofreadingWithUnmappedMeshFile = editableMappingTracingId.isDefined && mappingNameForMeshFile.isEmpty
        } yield Ok(
          Json.toJson(
            if (isProofreadingWithUnmappedMeshFile) chunkInfos else chunkInfos.copy(segmentIdsWithoutMesh = None)
          )
        )
      }
    }

  /** Lists the mesh chunks of several unmapped segment ids at once. Unlike listMeshChunksForSegment, segments without a
    * mesh don't make the request fail. They are listed in segmentIdsWithoutMesh instead. Segments whose lookup failed,
    * e.g. because of a read error, are neither listed with chunks nor in segmentIdsWithoutMesh. In mesh files with a
    * B-tree, an error reading the B-tree fails the request. Clients request segments of one agglomerate, e.g. those of
    * an agglomerate of an editable mapping whose chunk lists they haven't cached yet.
    */
  def listMeshChunksForSegments(
      datasetId: ObjectId,
      dataLayerName: String,
      meshFileName: String
  ): Action[ListOfLong] =
    Action.fox(validateProto[ListOfLong]) { implicit request =>
      accessTokenService.validateAccessFromTokenContext(UserAccessRequest.readDataset(datasetId)) {
        for {
          (dataSource, dataLayer) <- datasetCache.getWithLayer(datasetId, dataLayerName) ~> NOT_FOUND
          meshFileKey <- meshFileService.lookUpMeshFileKey(dataSource.id, dataLayer, meshFileName)
          segmentIds = request.body.items
          chunkInfos <- meshFileService.listMeshChunksForSegmentsMerged(
            meshFileKey,
            segmentIds,
            segmentIdsAreFromAgglomerate = true,
            failOnZeroChunks = false
          )
        } yield Ok(Json.toJson(chunkInfos))
      }
    }

  def readMeshChunk(datasetId: ObjectId, dataLayerName: String): Action[MeshChunkDataRequestList] =
    Action.fox(validateJson[MeshChunkDataRequestList]) { implicit request =>
      accessTokenService.validateAccessFromTokenContext(UserAccessRequest.readDataset(datasetId)) {
        for {
          (dataSource, dataLayer) <- datasetCache.getWithLayer(datasetId, dataLayerName) ~> NOT_FOUND
          meshFileKey <- meshFileService.lookUpMeshFileKey(dataSource.id, dataLayer, request.body.meshFileName)
          (data, encoding) <- meshFileService.readMeshChunk(
            meshFileKey,
            request.body.requests
          ) ?~> Msg.Mesh.File.loadChunkFailed
        } yield
          if (encoding.contains("gzip")) {
            Ok(data).withHeaders("Content-Encoding" -> "gzip")
          } else Ok(data)
      }
    }

  def loadFullMeshStl(datasetId: ObjectId, dataLayerName: String): Action[FullMeshRequest] =
    Action.fox(validateJson[FullMeshRequest]) { implicit request =>
      accessTokenService.validateAccessFromTokenContext(UserAccessRequest.readDataset(datasetId)) {
        for {
          (dataSource, dataLayer) <- datasetCache.getWithLayer(datasetId, dataLayerName) ~> NOT_FOUND
          data: Array[Byte] <- fullMeshService.loadFor(
            datasetId,
            dataSource,
            dataLayer,
            request.body
          ) ?~> Msg.Mesh.File.loadChunkFailed

        } yield Ok(data)
      }
    }
}
