package com.scalableminds.webknossos.datastore.services.mapping

import com.scalableminds.util.Msg
import com.scalableminds.util.box.Box.tryo
import com.scalableminds.util.box.{Failure, Full}
import com.scalableminds.util.geometry.{Vec3Double, Vec3Int}
import com.scalableminds.util.tools.Fox
import com.scalableminds.util.tools.Fox.toFox
import com.scalableminds.util.tools.{JsonAutoFormat, JsonHelper}
import com.scalableminds.webknossos.datastore.models.datasource.LayerAttachment
import com.scalableminds.webknossos.datastore.rpc.{RPC, RPCRequest}
import com.scalableminds.webknossos.datastore.services.DSRemoteWebknossosClient
import com.scalableminds.webknossos.datastore.storage.{AgglomerateFileKey, XAuthTokenCredential}
import com.typesafe.scalalogging.LazyLogging
import play.api.libs.json.{JsError, JsObject, JsSuccess, JsValue, Json, Reads}

import java.nio.{ByteBuffer, ByteOrder}
import javax.inject.Inject
import scala.collection.mutable
import scala.concurrent.ExecutionContext

/** One PCG chunk's supervoxel -> root mapping, as two arrays ordered by supervoxel id for binary search optimization.
  */
case class PcgChunkMapping(supervoxelIds: Array[Long], rootIds: Array[Long]) {
  def size: Int = supervoxelIds.length

  def rootOf(supervoxelId: Long): Option[Long] = {
    val index = java.util.Arrays.binarySearch(supervoxelIds, supervoxelId)
    if (index >= 0) Some(rootIds(index)) else None
  }
}

object PcgChunkMapping {

  /** From PCG's `[supervoxel, root, supervoxel, root, ...]` reply. Sorts by supervoxel ids if needed.
    */
  def fromInterleaved(pairs: Array[Long]): PcgChunkMapping = {
    val count = pairs.length / 2
    val supervoxelIds = Array.tabulate(count)(i => pairs(2 * i))
    val rootIds = Array.tabulate(count)(i => pairs(2 * i + 1))
    val isSorted = (1 until count).forall(i => supervoxelIds(i - 1) <= supervoxelIds(i))
    if (isSorted) PcgChunkMapping(supervoxelIds, rootIds)
    else {
      val order = Array.range(0, count).sortBy(supervoxelIds(_))
      PcgChunkMapping(order.map(supervoxelIds(_)), order.map(rootIds(_)))
    }
  }
}

/** The part of PCG's `info` that describes how a node id encodes a position: how many bits name the layer, how many
  * name each axis at that layer, and what voxel box a chunk covers.
  */
case class PcgGraphInfo(
    layerIdBits: Int,
    bitsPerDim: Map[Int, Int],
    chunkSize: Vec3Int,
    chunkGridOrigin: Vec3Int
)

object PcgGraphInfo {
  implicit val reads: Reads[PcgGraphInfo] = Reads(json =>
    for {
      layerIdBits <- (json \ "graph" \ "n_bits_for_layer_id").validate[Int]
      // Keyed by layer, as strings in JSON ("1" -> 10). Layer 1 is the supervoxel
      // layer; coarser layers get fewer bits as the octree contracts.
      bitMasks <- (json \ "graph" \ "spatial_bit_masks").validate[Map[String, Int]]
      bitsPerDim <- tryo(bitMasks.map { case (layer, bits) => layer.toInt -> bits }) match {
        case Full(parsed) => JsSuccess(parsed)
        case _            => JsError(s"spatial_bit_masks is not keyed by layer number: ${bitMasks.keys}")
      }
      chunkSize <- (json \ "graph" \ "chunk_size").validate[Vec3Int]
      // A chunk's voxel box is chunk * chunkSize, offset by the volume's own
      // voxel_offset when PCG says the chunk grid starts there.
      chunksStartAtVoxelOffset <- (json \ "chunks_start_at_voxel_offset").validateOpt[Boolean]
      voxelOffsetRaw <- (json \ "scales" \ 0 \ "voxel_offset").validateOpt[Vec3Int]
      voxelOffset = voxelOffsetRaw.getOrElse(Vec3Int.zeros)
    } yield PcgGraphInfo(
      layerIdBits,
      bitsPerDim,
      chunkSize,
      if (chunksStartAtVoxelOffset.getOrElse(false)) voxelOffset else Vec3Int.zeros
    )
  )
}

// Field named after PCG's wire key so that the format can be derived.
case class PcgLeaves(leaf_ids: Seq[Long]) derives JsonAutoFormat

/** The part of PCG's `info` that says where the graph's precomputed meshes are stored: the directory `mesh` below
  * `data_dir`. Unsharded meshes (on newer graphs those of nodes that edits created) are stored in
  * `unshardedMeshDirectory` below it, or in the mesh directory itself if the info names none (older graphs, e.g.
  * FlyWire's, store all meshes unsharded there).
  */
case class PcgMeshInfo(dataDirectory: String, meshDirectory: String, unshardedMeshDirectory: Option[String])

object PcgMeshInfo {
  implicit val reads: Reads[PcgMeshInfo] = Reads(json =>
    for {
      dataDirectory <- (json \ "data_dir").validate[String]
      meshDirectory <- (json \ "mesh").validate[String]
      unshardedMeshDirectory <- (json \ "mesh_metadata" \ "unsharded_mesh_dir").validateOpt[String]
    } yield PcgMeshInfo(dataDirectory, meshDirectory, unshardedMeshDirectory)
  )
}

// Field named after the wire key of the meshing service so that the format can be derived.
case class PcgMeshManifest(fragments: Seq[String]) derives JsonAutoFormat

// Field named after PCG's wire key so that the format can be derived.
case class PcgRootTimestamps(timestamp: Seq[Double]) derives JsonAutoFormat

// Fields named after CAVE's wire keys so that the formats can be derived.
case class PcgLevel2Graph(edge_graph: Seq[Seq[Long]]) derives JsonAutoFormat
case class PcgLevel2Attributes(rep_coord_nm: Option[Seq[Double]]) derives JsonAutoFormat

/** Root ids that edits retired (`old_roots`) or created (`new_roots`) in a time range, as PCG's `delta_roots` lists
  * them.
  */
case class PcgDeltaRoots(oldRoots: Seq[Long], newRoots: Seq[Long])

object PcgDeltaRoots {
  implicit val reads: Reads[PcgDeltaRoots] = Reads(json =>
    for {
      oldRoots <- (json \ "old_roots").validate[Seq[Long]]
      newRoots <- (json \ "new_roots").validate[Seq[Long]]
    } yield PcgDeltaRoots(oldRoots, newRoots)
  )
}

/** What a merge or split did, as PCG reports it: the operation id (CAVE's change log and undo use it) and the root ids
  * that now exist. The root ids the edit retired are not part of PCG's answer; the caller reads them before the edit.
  */
case class PcgEditResponse(operationId: Long, newRootIds: Seq[Long])

object PcgEditResponse {
  implicit val reads: Reads[PcgEditResponse] = Reads(json =>
    for {
      operationId <- (json \ "operation_id").validate[Long]
      newRootIds <- (json \ "new_root_ids").validate[Seq[Long]]
    } yield PcgEditResponse(operationId, newRootIds)
  )
}

case class PcgSubgraph(edges: Seq[Seq[Long]], affinities: Seq[Float])

object PcgSubgraph {
  /*
   * PCG names the edge list "nodes" -- it is a list of supervoxel id pairs. Hand-written rather than
   * derived, because a derived format would key on the field name and so force the field to be called
   * "nodes" too, carrying that misnomer to every call site.
   *
   * Known limitation needing future consideration: PCG writes the affinity of an artificially added edge
   * as float("inf"), which Python emits as a bare `Infinity`. That is not valid JSON, and
   * Jackson rejects the response while tokenizing, before any Reads runs. Not an issue today since
   * nothing here creates such edges, but it will block PCG-backed editing: proofreading merges
   * routinely add an infinite-affinity edge. Fix then by fetching the raw bytes and parsing them
   * with a Jackson ObjectMapper that has JsonParser.Feature.ALLOW_NON_NUMERIC_NUMBERS enabled,
   * converting the result to a JsValue, and only then running this Reads.
   */
  implicit val reads: Reads[PcgSubgraph] = Reads(json =>
    for {
      edges <- (json \ "nodes").validate[Seq[Seq[Long]]]
      affinities <- (json \ "affinities").validate[Seq[Float]]
    } yield PcgSubgraph(edges, affinities)
  )
}

class PcgClient @Inject() (rpc: RPC, remoteWebknossosClient: DSRemoteWebknossosClient) extends LazyLogging {

  /** A request to the attachment's PCG. A CAVE instance answers only requests that carry a CAVE token, which the
    * attachment references as a token credential and which is sent as a bearer token.
    */
  private def request(attachment: LayerAttachment, url: String)(using ec: ExecutionContext): Fox[RPCRequest] =
    attachment.credentialId match {
      case None               => Fox.successful(rpc(url))
      case Some(credentialId) =>
        remoteWebknossosClient.getCredential(credentialId).flatMap {
          case token: XAuthTokenCredential =>
            Fox.successful(rpc(url).addHttpHeader("Authorization", s"Bearer ${token.tokenValue}"))
          case _ => Fox.failure(Msg.AgglomerateFile.Pcg.credentialNotAToken)
        }
    }

  private def request(agglomerateFileKey: AgglomerateFileKey, url: String)(using
      ec: ExecutionContext
  ): Fox[RPCRequest] = request(agglomerateFileKey.attachment, url)

  private def baseUrl(attachment: LayerAttachment): String = attachment.path.toString.stripSuffix("/")

  private def baseUrl(agglomerateFileKey: AgglomerateFileKey): String = baseUrl(agglomerateFileKey.attachment)

  // PCGs info url is not versioned, thus removing this part from the URL here.
  private def infoUrl(attachment: LayerAttachment): String =
    s"${baseUrl(attachment).replace("/api/v1/table/", "/table/")}/info"

  /** The meshing service of a CAVE instance runs next to its PCG, under `/meshing` instead of `/segmentation`. */
  private def meshingUrl(attachment: LayerAttachment): String =
    baseUrl(attachment).replace("/segmentation/api/v1/table/", "/meshing/api/v1/table/")

  // CAVE's L2 cache (features of level-2 nodes) runs next to its PCG, under `/l2cache` instead of `/segmentation`.
  private def l2CacheUrl(attachment: LayerAttachment): String =
    baseUrl(attachment).replace("/segmentation/api/v1/table/", "/l2cache/api/v1/table/")

  /** Which level-2 nodes of an agglomerate touch each other. A level-2 node is the part of an agglomerate within one
    * chunk, so an agglomerate has far fewer of them than supervoxels (fly_v26: 3,627 for 147,860 supervoxels).
    */
  def getLevel2Graph(agglomerateFileKey: AgglomerateFileKey, agglomerateId: Long)(using
      ec: ExecutionContext
  ): Fox[Seq[(Long, Long)]] = {
    val agglomerate = java.lang.Long.toUnsignedString(agglomerateId)
    for {
      graphRequest <- request(agglomerateFileKey, s"${baseUrl(agglomerateFileKey)}/node/$agglomerate/lvl2_graph")
      graph <- graphRequest.silent.getWithJsonResponse[PcgLevel2Graph]
      edges <- tryo(graph.edge_graph.map(edge => (edge(0), edge(1)))).toFox
    } yield edges
  }

  /** A position inside each level-2 node, in nanometres, from CAVE's L2 cache (`rep_coord_nm`). Not every deployment
    * has an L2 cache (e.g. FlyWire's sandbox has none), and new nodes are added to it in the background, so nodes may
    * be missing from the answer.
    */
  def getLevel2Positions(attachment: LayerAttachment, level2Ids: Seq[Long])(using
      ec: ExecutionContext
  ): Fox[Map[Long, Vec3Double]] =
    for {
      batches <- Fox.serialCombined(level2Ids.grouped(level2PositionsBatchSize).toList) { batch =>
        for {
          positionsRequest <- request(attachment, s"${l2CacheUrl(attachment)}/attributes")
          answer <- positionsRequest.silent
            .addQueryParam("attribute_names", "rep_coord_nm")
            .postJsonWithJsonResponse[JsObject, Map[String, PcgLevel2Attributes]](Json.obj("l2_ids" -> batch))
        } yield answer.flatMap { case (id, attributes) =>
          for {
            level2Id <- id.toLongOption
            position <- attributes.rep_coord_nm
          } yield level2Id -> Vec3Double(position(0), position(1), position(2))
        }
      }
    } yield batches.flatten.toMap

  private val level2PositionsBatchSize = 2000

  /** Whether the PCG serves our added `node_positions` route (stored supervoxel positions). Asked with no ids. */
  def servesNodePositions(agglomerateFileKey: AgglomerateFileKey)(using ec: ExecutionContext): Fox[Boolean] =
    for {
      positionsRequest <- request(agglomerateFileKey, s"${baseUrl(agglomerateFileKey)}/node_positions")
      responseBox <- positionsRequest.silentEvenOnFailure
        .postJsonWithJsonResponse[JsObject, JsObject](Json.obj("node_ids" -> Json.arr()))
        .shiftBox
      serves <- responseBox match {
        case Full(_)                                            => Fox.successful(true)
        case failure: Failure if looksLikeMissingRoute(failure) => Fox.successful(false)
        case failure: Failure                                   => failure.toFox
        case _                                                  => Fox.empty
      }
    } yield serves

  /** A merge or split, `operation` being PCG's route name. Sent with the token of the person who makes the edit, not
    * with the attachment's credential, because CAVE records who edited.
    */
  def postEdit(
      agglomerateFileKey: AgglomerateFileKey,
      operation: String,
      body: JsValue,
      editorToken: String
  ): Fox[PcgEditResponse] =
    rpc(s"${baseUrl(agglomerateFileKey)}/$operation")
      .addHttpHeader("Authorization", s"Bearer $editorToken")
      .silentEvenOnFailure
      .postJsonWithJsonResponse[JsValue, PcgEditResponse](body)

  /** The supervoxels CAVE made an edit at, from its change log: for a merge the two ends of the added edge (source,
    * sink), for a split the sources followed by the sinks. For a point given as a coarser graph node (a mesh piece),
    * CAVE picked the node's supervoxel closest to the point's position.
    */
  def getEditSupervoxels(agglomerateFileKey: AgglomerateFileKey, operationId: Long)(using
      ec: ExecutionContext
  ): Fox[Seq[Long]] =
    for {
      detailsRequest <- request(agglomerateFileKey, s"${baseUrl(agglomerateFileKey)}/operation_details")
      details <- detailsRequest.silent.addQueryParam("operation_ids", s"[$operationId]").getWithJsonResponse[JsObject]
      operation = details \ operationId.toString
      supervoxelIds <- (operation \ "added_edges").asOpt[Seq[Seq[Long]]] match {
        case Some(Seq(edge)) => Fox.successful(edge)
        case _               =>
          (for {
            sources <- (operation \ "source_ids").asOpt[Seq[Long]]
            sinks <- (operation \ "sink_ids").asOpt[Seq[Long]]
          } yield sources ++ sinks).toFox ?~> Msg.AgglomerateFile.Pcg.noEditSupervoxels(operationId)
      }
    } yield supervoxelIds

  // Edits of the whole graph since `sinceSeconds` (unix time), by anyone. Read with the attachment's credential.
  def getDeltaRoots(agglomerateFileKey: AgglomerateFileKey, sinceSeconds: Double)(using
      ec: ExecutionContext
  ): Fox[PcgDeltaRoots] =
    for {
      deltaRequest <- request(agglomerateFileKey, s"${baseUrl(agglomerateFileKey)}/delta_roots")
      delta <- deltaRequest.silent.addQueryParam("timestamp_past", sinceSeconds).getWithJsonResponse[PcgDeltaRoots]
    } yield delta

  def getGraphInfo(agglomerateFileKey: AgglomerateFileKey)(using ec: ExecutionContext): Fox[PcgGraphInfo] =
    request(agglomerateFileKey, infoUrl(agglomerateFileKey.attachment))
      .flatMap(_.silent.getWithJsonResponse[PcgGraphInfo])

  def getMeshInfo(attachment: LayerAttachment)(using ec: ExecutionContext): Fox[PcgMeshInfo] =
    request(attachment, infoUrl(attachment)).flatMap(_.silent.getWithJsonResponse[PcgMeshInfo])

  /** The mesh fragments that together form the mesh of an agglomerate. `verify=1` makes the meshing service list only
    * fragments that exist and resolve each sharded one to its shard file and byte range. `prepend_seg_ids=1` prefixes
    * each fragment with the id of the graph node it belongs to.
    */
  def getMeshManifest(attachment: LayerAttachment, agglomerateId: Long)(using
      ec: ExecutionContext
  ): Fox[Seq[String]] = {
    val agglomerate = java.lang.Long.toUnsignedString(agglomerateId)
    for {
      manifestRequest <- request(attachment, s"${meshingUrl(attachment)}/manifest/$agglomerate:0")
      manifest <- manifestRequest.silent
        .addQueryParam("verify", "1")
        .addQueryParam("prepend_seg_ids", "1")
        .getWithJsonResponse[PcgMeshManifest]
    } yield manifest.fragments
  }

  def postRootsBinary(agglomerateFileKey: AgglomerateFileKey, supervoxelIds: Array[Long])(using
      ec: ExecutionContext
  ): Fox[Array[Long]] = {
    val body = ByteBuffer.allocate(supervoxelIds.length * 8).order(ByteOrder.LITTLE_ENDIAN)
    supervoxelIds.foreach(body.putLong)
    for {
      rootsRequest <- request(agglomerateFileKey, s"${baseUrl(agglomerateFileKey)}/roots_binary")
      responseBytes <- rootsRequest.silent
        .addHttpHeader("Content-Type", "application/octet-stream")
        .postBytesWithBytesResponse(body.array)
      roots <- tryo(PcgClient.decodeUint64Array(responseBytes)).toFox
      _ <- Fox.fromBool(roots.length == supervoxelIds.length) ?~>
        Msg.AgglomerateFile.Pcg.rootCountMismatch(roots.length, supervoxelIds.length)
    } yield roots
  }

  /** When CAVE created each root id, in unix seconds. The ids are sent as binary uint64, like for `roots_binary`. */
  def getRootTimestamps(attachment: LayerAttachment, rootIds: Seq[Long])(using
      ec: ExecutionContext
  ): Fox[Seq[Double]] = {
    val body = ByteBuffer.allocate(rootIds.length * 8).order(ByteOrder.LITTLE_ENDIAN)
    rootIds.foreach(body.putLong)
    for {
      timestampsRequest <- request(attachment, s"${baseUrl(attachment)}/root_timestamps")
      responseBytes <- timestampsRequest.silent
        .addQueryParam("is_binary", "true")
        .addHttpHeader("Content-Type", "application/octet-stream")
        .postBytesWithBytesResponse(body.array)
      timestamps <- JsonHelper.parseAs[PcgRootTimestamps](responseBytes).toFox
      _ <- Fox.fromBool(timestamps.timestamp.length == rootIds.length) ?~>
        Msg.AgglomerateFile.Pcg.rootCountMismatch(timestamps.timestamp.length, rootIds.length)
    } yield timestamps.timestamp
  }

  /** The optimized route replying with all supervoxel -> root / agglomerate id mappings of a chunk.
    */
  def getChunkRootMapping(agglomerateFileKey: AgglomerateFileKey, chunkId: Long)(using
      ec: ExecutionContext
  ): Fox[PcgChunkMapping] = {
    val chunk = java.lang.Long.toUnsignedString(chunkId)
    for {
      chunkRequest <- request(agglomerateFileKey, s"${baseUrl(agglomerateFileKey)}/chunk_root_mapping_binary/$chunk")
      responseBytes <- chunkRequest.silentEvenOnFailure.getWithBytesResponse
      pairs <- tryo(PcgClient.decodeUint64Array(responseBytes)).toFox
      _ <- Fox.fromBool(pairs.length % 2 == 0) ?~>
        Msg.AgglomerateFile.Pcg.chunkMappingNotPaired(pairs.length, chunk)
      mapping <- tryo(PcgChunkMapping.fromInterleaved(pairs)).toFox
    } yield mapping
  }

  def getLeaves(agglomerateFileKey: AgglomerateFileKey, agglomerateId: Long)(using
      ec: ExecutionContext
  ): Fox[Seq[Long]] =
    for {
      leavesRequest <- request(agglomerateFileKey, s"${baseUrl(agglomerateFileKey)}/node/$agglomerateId/leaves")
      leaves <- leavesRequest.silent.getWithJsonResponse[PcgLeaves]
    } yield leaves.leaf_ids

  def getSubgraph(agglomerateFileKey: AgglomerateFileKey, agglomerateId: Long)(using
      ec: ExecutionContext
  ): Fox[PcgSubgraph] =
    for {
      subgraphRequest <- request(agglomerateFileKey, s"${baseUrl(agglomerateFileKey)}/node/$agglomerateId/subgraph")
      response <- subgraphRequest.silent.getWithJsonResponse[PcgSubgraph]
      _ <- Fox.fromBool(response.edges.length == response.affinities.length) ?~>
        Msg.AgglomerateFile.Pcg.subgraphAffinityCountMismatch(response.edges.length, response.affinities.length)
      folded <- tryo(foldEdgeDirections(response)).toFox
    } yield folded

  /** PCG stores a cross-chunk edge in both chunks it touches, so `subgraph` returns it twice, once as (a, b) and once
    * as (b, a). Here we deduplicate this.
    */
  private def foldEdgeDirections(response: PcgSubgraph): PcgSubgraph = {
    val seen = mutable.HashSet[(Long, Long)]()
    val kept = response.edges.zip(response.affinities).filter { case (edge, _) =>
      seen.add((math.min(edge(0), edge(1)), math.max(edge(0), edge(1))))
    }
    PcgSubgraph(kept.map(_._1), kept.map(_._2))
  }

  /** Voxel coordinates PCG recorded at ingest, for whichever of these ids have one. None for segment ids which don't
    * have this info.
    *
    * An empty answer means the graph stores no positions at all: it was ingested without `store_positions` (PCG answers
    * `{}`) or its PCG has no such route (404). Every other failure is a real one and is passed on, so that a PCG that
    * is merely unreachable cannot read as "this graph has no positions".
    */
  def postNodePositions(agglomerateFileKey: AgglomerateFileKey, segmentIds: Seq[Long])(using
      ec: ExecutionContext
  ): Fox[Map[Long, Vec3Int]] =
    if (segmentIds.isEmpty) Fox.successful(Map.empty)
    else
      for {
        positionsRequest <- request(agglomerateFileKey, s"${baseUrl(agglomerateFileKey)}/node_positions")
        responseBox <- positionsRequest.silentEvenOnFailure
          .postJsonWithJsonResponse[JsObject, Map[String, Seq[Int]]](Json.obj("node_ids" -> segmentIds))
          .shiftBox
        positions <- responseBox match {
          case Full(raw) =>
            Fox.successful(raw.flatMap {
              case (id, Seq(x, y, z)) => id.toLongOption.map(_ -> Vec3Int(x, y, z))
              case _                  => None
            })
          case failure: Failure if looksLikeMissingRoute(failure) => Fox.successful(Map.empty[Long, Vec3Int])
          case failure: Failure                                   => failure.toFox
          case _                                                  => Fox.empty
        }
      } yield positions

  /** 404 where the route would be, or 405 where an older PCG has the path but not the method. */
  def looksLikeMissingRoute(failure: Failure): Boolean =
    failure.msg.contains("Response: 404") || failure.msg.contains("Response: 405")
}

object PcgClient {

  /** PCG's binary routes all reply with little-endian uint64. The bucket data the position scan reads is in the same
    * layout, which is why this is not private to the client.
    */
  def decodeUint64Array(bytes: Array[Byte]): Array[Long] = {
    val buffer = ByteBuffer.wrap(bytes).order(ByteOrder.LITTLE_ENDIAN).asLongBuffer()
    val result = new Array[Long](buffer.remaining())
    buffer.get(result)
    result
  }
}
