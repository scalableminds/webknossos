package com.scalableminds.webknossos.datastore.services.mapping

import com.scalableminds.util.Msg
import com.scalableminds.util.box.Box
import com.scalableminds.util.box.Box.tryo
import com.scalableminds.util.cache.AlfuCache
import com.scalableminds.util.accesscontext.TokenContext
import com.scalableminds.util.geometry.{BoundingBox, Vec3Int}
import com.scalableminds.util.tools.{Fox, JsonAutoFormat}
import com.scalableminds.util.tools.Fox.toFox
import com.scalableminds.webknossos.datastore.AgglomerateGraph.{AgglomerateEdge, AgglomerateGraph}
import com.scalableminds.webknossos.datastore.DataStoreConfig
import com.scalableminds.webknossos.datastore.SkeletonTracing.{
  Edge,
  SkeletonTracing,
  Tree,
  TreeAgglomerateInfoProto,
  TreeTypeProto
}
import com.scalableminds.webknossos.datastore.geometry.Vec3IntProto
import com.scalableminds.webknossos.datastore.helpers.{
  IntervalScheduler,
  NativeBucketScanner,
  NodeDefaults,
  SkeletonTracingDefaults,
  UnsignedLong
}
import com.scalableminds.webknossos.datastore.models.{VoxelPosition, VoxelSize}
import com.scalableminds.webknossos.datastore.models.datasource.{DataLayer, ElementClass}
import com.scalableminds.webknossos.datastore.models.requests.{
  Cuboid,
  DataServiceDataRequest,
  DataServiceRequestSettings
}
import com.scalableminds.webknossos.datastore.storage.AgglomerateFileKey
import com.typesafe.scalalogging.LazyLogging
import org.apache.pekko.actor.ActorSystem
import play.api.inject.ApplicationLifecycle
import play.api.libs.json.{JsArray, JsValue, Json}
import com.scalableminds.util.box.{Failure, Full}

import com.scalableminds.util.objectid.ObjectId
import com.scalableminds.util.time.Instant

import java.util.concurrent.ConcurrentHashMap
import javax.inject.Inject
import scala.collection.compat.immutable.ArraySeq
import scala.concurrent.ExecutionContext
import scala.concurrent.duration.{DurationInt, FiniteDuration}
import scala.jdk.CollectionConverters.*

/** Serves agglomerate mappings from a PyChunkedGraph (PCG) instance over HTTP, as a third `LayerAttachmentDataformat`
  * next to hdf5 and zarr3. A PCG instance works as a tree hierarchy. Supervoxels are leafs and roots are agglomerate
  * ids.
  *
  * The attachment `path` is the base URL of a PCG table, e.g. `http://localhost:4000/segmentation/api/v1/table/big`;
  * endpoints are appended to it.
  *
  * Positions are the awkward part: PCG stores topology over an immutable volume and keeps no coordinates for its own
  * sake. There are two ways to get one, and this service uses both:
  *
  *   - If the graph was ingested with `store_positions`, PCG has a representative voxel per supervoxel and
  *     `POST /node_positions` returns it. One point read.
  *   - Otherwise, decode the chunk out of the supervoxel id and read that chunk of the volume until the id turns up.
  *     Exact, but a production chunk is hundreds of buckets. See `positionForSegmentId`.
  *
  * `generateAgglomerateGraph` and `generateTree` only take the first route: the scan reads a chunk per supervoxel,
  * which for a whole agglomerate would be a read per node. On a pcg that stored no positions they fail rather than
  * return an agglomerate whose nodes all sit at the origin. The alternative to scan all the volume for positions is not
  * viable.
  *
  * Root lookups have the same two-route shape: `POST /table/<id>/chunk_root_mapping_binary/<chunk id>` answers a whole
  * PCG chunk's supervoxel -> root mapping in one request, which is the difference between one request and one per
  * supervoxel while browsing. Both `store_positions` and chunk-root-mapping are our own additions, not upstream PCG
  * routes, so a stock PCG instance still works through this service -- just one supervoxel at a time. See
  * `rootsForSupervoxels`.
  *
  * PCG has no largest agglomerate id -- ids are chunk-encoded and sparse, so there is nothing to allocate from and
  * `largestAgglomerateId` fails.
  */
class PcgAgglomerateService @Inject() (
    config: DataStoreConfig,
    pcgClient: PcgClient,
    val lifecycle: ApplicationLifecycle,
    val actorSystem: ActorSystem
)(implicit val ec: ExecutionContext)
    extends IntervalScheduler
    with LazyLogging {

  private lazy val bucketScanner = new NativeBucketScanner()
  private lazy val chunkCacheSizeMultiplier: Int = 8

  // supervoxel -> root (agglomerate id) for fallback /roots_binary route results.
  private lazy val supervoxelToAgglomerateFallbackCache: AlfuCache[(AgglomerateFileKey, Long), Long] =
    AlfuCache(maxCapacity = config.Datastore.Cache.AgglomerateFile.maxSegmentIdEntries)

  // supervoxel -> root (agglomerate id) for wk optimized /chunk_root_mapping_binary route results. Weighed by the
  // supervoxels a chunk holds, since a sparse chunk holds a handful and a dense one thousands.
  private lazy val chunkToAgglomerateMappingsCache: AlfuCache[(AgglomerateFileKey, Long), PcgChunkMapping] =
    AlfuCache(
      maxCapacity = config.Datastore.Cache.AgglomerateFile.maxSegmentIdEntries * chunkCacheSizeMultiplier,
      weighFn = Some((_, mappingBox) => mappingBox.toOption.map(_.size).getOrElse(0))
    )

  // Limit at which amount of chunks per request to stop the chunk based mapping optimization. Happens when the user zooms out very far.
  private val chunkPrefetchLimit = 32

  // Graphs whose PCG does not support our added chunk-mapping route. -> chunkToAgglomerateMappingsCache cant be used.
  private lazy val graphsWithoutChunkMapping: java.util.Set[AgglomerateFileKey] =
    java.util.concurrent.ConcurrentHashMap.newKeySet[AgglomerateFileKey]()

  // root -> supervoxels cache. Weighed by the supervoxels an agglomerate holds, since a small agglomerate holds a
  // handful and a large one millions -- counting every entry as one would bound the cache at 1000 whole agglomerates.
  private lazy val leavesCache: AlfuCache[(AgglomerateFileKey, Long), Seq[Long]] =
    AlfuCache(
      maxCapacity = config.Datastore.Cache.AgglomerateFile.maxSegmentIdEntries,
      weighFn = Some((_, leavesBox) => leavesBox.toOption.map(_.size).getOrElse(0))
    )

  private val bucketLength = DataLayer.bucketLength

  private val scanBatchSize = 8

  /** Ceiling on buckets read for one position lookup. 512 covers a 512x512x64 chunk, the largest a production CAVE
    * graph is likely to use. 512 is the relation of such a 512x512x64 bucket compared to WK Buckets. A 512x512x64
    * volume contains 512 32x32x32 sized buckets.
    */
  private val scanBucketLimit = 512

  // Node-id layout and voxel grid of the graph. Immutable for a graph's lifetime.
  private lazy val graphInfoCache: AlfuCache[AgglomerateFileKey, PcgGraphInfo] = AlfuCache(maxCapacity = 100)

  private def graphInfo(agglomerateFileKey: AgglomerateFileKey)(using ec: ExecutionContext): Fox[PcgGraphInfo] =
    graphInfoCache.getOrLoad(agglomerateFileKey, pcgClient.getGraphInfo)

  private def agglomerateIdsForSupervoxels(agglomerateFileKey: AgglomerateFileKey, supervoxelIds: Seq[Long])(using
      ec: ExecutionContext
  ): Fox[Seq[Long]] = {
    watchGraph(agglomerateFileKey)
    val distinctSupervoxelIds = supervoxelIds.iterator.distinct.filter(_ != 0L).toSeq
    for {
      viaChunks <- agglomerateIdsForSupervoxelsViaChunks(agglomerateFileKey, distinctSupervoxelIds)
      lookup <- viaChunks match {
        case Some(fromChunks) =>
          // A supervoxel its own chunk does not account for should not happen, but asking for it by id is cheap and
          // keeps a surprise from turning into a black voxel.
          val unaccounted = distinctSupervoxelIds.filterNot(fromChunks.contains)
          if (unaccounted.isEmpty) Fox.successful(fromChunks)
          else agglomerateIdsForSupervoxelsViaFallback(agglomerateFileKey, unaccounted).map(fromChunks ++ _)
        case None => agglomerateIdsForSupervoxelsViaFallback(agglomerateFileKey, distinctSupervoxelIds)
      }
    } yield supervoxelIds.map(id => if (id == 0L) 0L else lookup.getOrElse(id, 0L))
  }

  private def agglomerateIdsForSupervoxelsViaFallback(agglomerateFileKey: AgglomerateFileKey, distinct: Seq[Long])(using
      ec: ExecutionContext
  ): Fox[Map[Long, Long]] = {
    val cached: Map[Long, Long] =
      distinct.iterator
        .flatMap(id => supervoxelToAgglomerateFallbackCache.get((agglomerateFileKey, id)).map(id -> _))
        .toMap
    val missing: Array[Long] = distinct.iterator.filterNot(cached.contains).toArray
    for {
      fetched <-
        if (missing.isEmpty) Fox.successful(Array.empty[Long])
        else pcgClient.postRootsBinary(agglomerateFileKey, missing)
      _ = missing.indices.foreach(i =>
        supervoxelToAgglomerateFallbackCache.put((agglomerateFileKey, missing(i)), fetched(i))
      )
      // Resolve from a local map, not from the cache: one request larger than maxEntries would
      // otherwise evict its own results before they are used.
    } yield cached ++ missing.indices.iterator.map(i => missing(i) -> fetched(i))
  }

  /** The chunk path: fetch each chunk these ids fall into, once, and answer all of them from it.
    *
    * `None` means "not this way, ask per supervoxel": the graph's PCG has no chunk-mapping route, the id layout is not
    * known, or the request spans more chunks than prefetching them is worth. Callers must be able to take that answer,
    * which is why this is never the only path.
    */
  private def agglomerateIdsForSupervoxelsViaChunks(
      agglomerateFileKey: AgglomerateFileKey,
      distinctSupervoxelIds: Seq[Long]
  )(using
      ec: ExecutionContext
  ): Fox[Option[Map[Long, Long]]] =
    if (distinctSupervoxelIds.isEmpty || graphsWithoutChunkMapping.contains(agglomerateFileKey)) Fox.successful(None)
    else
      for {
        infoBox <- graphInfo(agglomerateFileKey).shiftBox
        chunkIdsOpt = infoBox.toOption
          .flatMap(info => tryo(distinctSupervoxelIds.iterator.map(chunkIdOf(info, _)).distinct.toSeq).toOption)
        result <- chunkIdsOpt match {
          case Some(chunkIds) if chunkIds.length <= chunkPrefetchLimit =>
            for {
              chunkMappingsBox <- Fox.combined(chunkIds.map(mappingForWholeChunk(agglomerateFileKey, _))).shiftBox
              supervoxelIdToAgglomerateIdMapOpt = chunkMappingsBox match {
                case Full(mappings) =>
                  Some(
                    distinctSupervoxelIds.iterator.flatMap(id => rootOfIn(mappings, id).map(root => id -> root)).toMap
                  )
                case _ => None
              }
            } yield supervoxelIdToAgglomerateIdMapOpt
          // Don't answer when a single user request would cause a prefetch of more than chunkPrefetchLimit chunks.
          // In this case the user has zoomed out far and only a few of the actually fetched mapping info will be actually used.
          // This prevents blowing up the chunkToAgglomerateMappingsCache.
          case _ => Fox.successful(None)
        }
      } yield result

  private def rootOfIn(mappings: Seq[PcgChunkMapping], supervoxelId: Long): Option[Long] =
    mappings.iterator.flatMap(_.rootOf(supervoxelId)).nextOption()

  private def mappingForWholeChunk(agglomerateFileKey: AgglomerateFileKey, chunkId: Long)(using
      ec: ExecutionContext
  ): Fox[PcgChunkMapping] =
    chunkToAgglomerateMappingsCache.get((agglomerateFileKey, chunkId)) match {
      case Some(mapping) => Fox.successful(mapping)
      case None          =>
        for {
          mappingBox <- pcgClient.getChunkRootMapping(agglomerateFileKey, chunkId).shiftBox
          mapping <- mappingBox match {
            case Full(mapping) =>
              chunkToAgglomerateMappingsCache.put((agglomerateFileKey, chunkId), mapping)
              Fox.successful(mapping)
            case failure: Failure =>
              if (pcgClient.looksLikeMissingRoute(failure)) {
                if (graphsWithoutChunkMapping.add(agglomerateFileKey))
                  logger.info(
                    s"${agglomerateFileKey.attachment.path} serves no chunk mappings; reading it one supervoxel at a time"
                  )
              }
              failure.toFox
            case _ => Fox.empty
          }
        } yield mapping
    }

  /** The chunk a supervoxel belongs to, which is its own id with the counter bits cleared -- PCG's `get_chunk_id`. The
    * layout is `[layer | x | y | z | counter]`, so everything above the counter names the chunk.
    */
  private def chunkIdOf(graphInfo: PcgGraphInfo, supervoxelId: Long): Long = {
    val layer = supervoxelId >>> (64 - graphInfo.layerIdBits)
    val bitsPerDim = graphInfo.bitsPerDim.getOrElse(
      layer.toInt,
      throw new Exception(Msg.AgglomerateFile.Pcg.noChunkBitWidth(layer, supervoxelId))
    )
    val counterBits = 64 - graphInfo.layerIdBits - 3 * bitsPerDim
    (supervoxelId >>> counterBits) << counterBits
  }

  def applyAgglomerate(agglomerateFileKey: AgglomerateFileKey, elementClass: ElementClass.Value)(
      data: Array[Byte]
  )(using ec: ExecutionContext): Fox[Array[Byte]] = {
    val bytesPerElement = ElementClass.bytesPerElement(elementClass)
    val isSigned = ElementClass.isSigned(elementClass)
    val distinctSegmentIds = bucketScanner.collectSegmentIds(data, bytesPerElement, isSigned, skipZeroes = false)
    for {
      agglomerateIds <- agglomerateIdsForSupervoxels(agglomerateFileKey, ArraySeq.unsafeWrapArray(distinctSegmentIds))
      mappedBytes = bucketScanner.applySegmentIdMapping(
        data,
        bytesPerElement,
        isSigned,
        distinctSegmentIds,
        agglomerateIds.toArray
      )
    } yield mappedBytes
  }

  def agglomerateIdsForSegmentIds(agglomerateFileKey: AgglomerateFileKey, segmentIds: Seq[Long])(using
      ec: ExecutionContext
  ): Fox[Seq[Long]] = agglomerateIdsForSupervoxels(agglomerateFileKey, segmentIds)

  def segmentIdsForAgglomerateId(agglomerateFileKey: AgglomerateFileKey, agglomerateId: Long)(using
      ec: ExecutionContext
  ): Fox[Seq[Long]] =
    leavesCache.getOrLoad(
      (agglomerateFileKey, agglomerateId),
      _ => pcgClient.getLeaves(agglomerateFileKey, agglomerateId)
    )

  private def subgraphForAgglomerateId(agglomerateFileKey: AgglomerateFileKey, agglomerateId: Long, edgeLimit: Int)(
      using ec: ExecutionContext
  ): Fox[PcgSubgraph] =
    for {
      subgraph <- pcgClient.getSubgraph(agglomerateFileKey, agglomerateId)
      _ <- Fox.fromBool(subgraph.edges.length <= edgeLimit) ?~>
        Msg.AgglomerateGraph.tooManyEdges(subgraph.edges.length, edgeLimit)
    } yield subgraph

  def generateAgglomerateGraph(
      agglomerateFileKey: AgglomerateFileKey,
      agglomerateId: Long,
      edgeLimit: Int,
      includeAffinities: Boolean
  )(using
      ec: ExecutionContext
  ): Fox[AgglomerateGraph] =
    for {
      segmentIds <- segmentIdsForAgglomerateId(agglomerateFileKey, agglomerateId)
      _ <- Fox.fromBool(segmentIds.length <= edgeLimit) ?~>
        Msg.AgglomerateGraph.tooManyNodes(segmentIds.length, edgeLimit)
      response <- subgraphForAgglomerateId(agglomerateFileKey, agglomerateId, edgeLimit)
      edges <- tryo(response.edges.map(e => AgglomerateEdge(source = e(0), target = e(1)))).toFox
      // One request for the whole agglomerate. There is no volume-scan fallback here: that scan reads a chunk per
      // supervoxel, which for a whole agglomerate would be a read per node. A graph whose nodes all sit at the
      // origin is useless and reads as a WEBKNOSSOS bug, so say so instead of returning one.
      positions <- pcgClient.postNodePositions(agglomerateFileKey, segmentIds)
      _ <- Fox.fromBool(segmentIds.isEmpty || positions.nonEmpty) ?~> Msg.AgglomerateFile.Pcg.positionsNotStored
    } yield AgglomerateGraph(
      segments = segmentIds,
      edges = edges,
      positions = segmentIds.map(positionProtoFromMap(positions, _)),
      affinities = if (includeAffinities) response.affinities else Seq.empty
    )

  /** The agglomerate as a skeleton tree. A PCG that stores supervoxel positions (our `node_positions` route) gets one
    * node per supervoxel. A CAVE deployment stores none; it gets one node per level-2 node instead, placed by CAVE's L2
    * cache. That also keeps large agglomerates small enough for a tree (fly_v26: 3,627 level-2 nodes for 147,860
    * supervoxels). Edits made in such a tree address the supervoxel at a node's position.
    */
  def generateTree(agglomerateFileKey: AgglomerateFileKey, agglomerateId: Long, voxelSize: VoxelSize)(using
      ec: ExecutionContext
  ): Fox[SkeletonTracing] =
    for {
      servesNodePositions <- nodePositionsServedCache.getOrLoad(agglomerateFileKey, pcgClient.servesNodePositions)
      tree <-
        if (servesNodePositions) generateSupervoxelTree(agglomerateFileKey, agglomerateId)
        else generateLevel2Tree(agglomerateFileKey, agglomerateId, voxelSize)
    } yield tree

  private lazy val nodePositionsServedCache: AlfuCache[AgglomerateFileKey, Boolean] = AlfuCache(maxCapacity = 100)

  private def generateSupervoxelTree(agglomerateFileKey: AgglomerateFileKey, agglomerateId: Long)(using
      ec: ExecutionContext
  ): Fox[SkeletonTracing] =
    for {
      segmentIds <- segmentIdsForAgglomerateId(agglomerateFileKey, agglomerateId)
      edgeLimit = config.Datastore.AgglomerateTree.maxEdges
      _ <- Fox.fromBool(segmentIds.length <= edgeLimit) ?~>
        Msg.AgglomerateGraph.tooManyNodes(segmentIds.length, edgeLimit)
      response <- subgraphForAgglomerateId(agglomerateFileKey, agglomerateId, edgeLimit)
      // No volume-scan fallback, for the same reason as in generateAgglomerateGraph.
      positions <- pcgClient.postNodePositions(agglomerateFileKey, segmentIds)
      _ <- Fox.fromBool(segmentIds.isEmpty || positions.nonEmpty) ?~> Msg.AgglomerateFile.Pcg.positionsNotStored
      edges <- tryo(response.edges.map(edge => (edge(0), edge(1)))).toFox
    } yield agglomerateSkeleton(agglomerateFileKey, agglomerateId, segmentIds, positions, edges)

  private def generateLevel2Tree(agglomerateFileKey: AgglomerateFileKey, agglomerateId: Long, voxelSize: VoxelSize)(
      using ec: ExecutionContext
  ): Fox[SkeletonTracing] =
    for {
      edges <- pcgClient.getLevel2Graph(agglomerateFileKey, agglomerateId)
      level2Ids = edges.flatMap { case (a, b) => Seq(a, b) }.distinct
      // An agglomerate within one chunk has a single level-2 node and therefore no edges to list.
      _ <- Fox.fromBool(level2Ids.nonEmpty) ?~> Msg.AgglomerateFile.Pcg.singleLevel2Node(agglomerateId)
      edgeLimit = config.Datastore.AgglomerateTree.maxEdges
      _ <- Fox.fromBool(level2Ids.length <= edgeLimit) ?~>
        Msg.AgglomerateGraph.tooManyNodes(level2Ids.length, edgeLimit)
      positionsInNanometres <- pcgClient.getLevel2Positions(agglomerateFileKey.attachment, level2Ids) ?~>
        Msg.AgglomerateFile.Pcg.noLevel2Positions
      nanometres = voxelSize.toNanometer
      positions = positionsInNanometres.view.mapValues { position =>
        Vec3Int(
          (position.x / nanometres.x).round.toInt,
          (position.y / nanometres.y).round.toInt,
          (position.z / nanometres.z).round.toInt
        )
      }.toMap
      // Nodes the L2 cache doesn't know yet (it adds new ones in the background) are left out.
      placedIds = level2Ids.filter(positions.contains)
      placedEdges = edges.filter { case (a, b) => positions.contains(a) && positions.contains(b) }
    } yield agglomerateSkeleton(agglomerateFileKey, agglomerateId, placedIds, positions, placedEdges)

  private def agglomerateSkeleton(
      agglomerateFileKey: AgglomerateFileKey,
      agglomerateId: Long,
      nodeIds: Seq[Long],
      positions: Map[Long, Vec3Int],
      edges: Seq[(Long, Long)]
  ): SkeletonTracing = {
    val nodeIdStartAtOneOffset = 1
    // PCG's edges name graph nodes; skeleton edges name node indices.
    val indexByNodeId = nodeIds.iterator.zipWithIndex.map { case (id, idx) =>
      id -> (idx + nodeIdStartAtOneOffset)
    }.toMap
    val nodes = nodeIds.indices.map { idx =>
      NodeDefaults.createInstance.copy(
        id = idx + nodeIdStartAtOneOffset,
        position = positionProtoFromMap(positions, nodeIds(idx))
      )
    }
    val treeEdges = edges.flatMap { case (a, b) =>
      for {
        source <- indexByNodeId.get(a)
        target <- indexByNodeId.get(b)
      } yield Edge(source = source, target = target)
    }
    SkeletonTracingDefaults.createInstance.copy(trees =
      Seq(
        Tree(
          treeId = math.abs(agglomerateId.toInt), // used only to deterministically select tree color
          createdTimestamp = System.currentTimeMillis(),
          nodes = nodes,
          edges = treeEdges,
          name = s"agglomerate $agglomerateId (${agglomerateFileKey.attachment.name})",
          `type` = Some(TreeTypeProto.AGGLOMERATE),
          agglomerateInfo =
            Some(TreeAgglomerateInfoProto(agglomerateId, None, Some(agglomerateFileKey.attachment.name)))
        )
      )
    )
  }

  private def positionProtoFromMap(positions: Map[Long, Vec3Int], segmentId: Long): Vec3IntProto =
    positions.get(segmentId) match {
      case Some(p) => Vec3IntProto(p.x, p.y, p.z)
      case None    => Vec3IntProto(0, 0, 0)
    }

  /** A representative voxel of a supervoxel: PCG's own, if it stored one, else found by reading the volume.
    *
    * `loadBucket` reads one bucket of the layer. It is passed in rather than injected because BinaryDataServiceHolder
    * needs AgglomerateService to apply mappings while reading, and this service is one of its branches -- taking the
    * reader as a parameter keeps that from becoming a dependency cycle.
    */
  def positionForSegmentId(
      agglomerateFileKey: AgglomerateFileKey,
      segmentId: Long,
      datasetId: Option[ObjectId],
      dataLayer: DataLayer,
      loadBucket: DataServiceDataRequest => Fox[Array[Byte]]
  )(using ec: ExecutionContext, tc: TokenContext): Fox[Vec3Int] =
    for {
      storedPositions <- pcgClient.postNodePositions(agglomerateFileKey, Seq(segmentId))
      position <- storedPositions.get(segmentId) match {
        case Some(position) => Fox.successful(position)
        case None           => scanPositionForSegmentId(agglomerateFileKey, segmentId, datasetId, dataLayer, loadBucket)
      }
    } yield position

  /** Find a voxel of the supervoxel by reading the volume, for graphs where PCG stored no position.
    */
  private def scanPositionForSegmentId(
      agglomerateFileKey: AgglomerateFileKey,
      segmentId: Long,
      datasetId: Option[ObjectId],
      dataLayer: DataLayer,
      loadBucket: DataServiceDataRequest => Fox[Array[Byte]]
  )(using ec: ExecutionContext, tc: TokenContext): Fox[Vec3Int] =
    for {
      graphInfo <- graphInfo(agglomerateFileKey)
      chunkBox <- chunkBoundingBoxForSegmentId(graphInfo, segmentId).toFox
      searchBox <- chunkBox.intersection(dataLayer.boundingBox).toFox ?~>
        Msg.AgglomerateFile.Pcg.chunkOutsideLayerBoundingBox(
          segmentId,
          chunkBox.toString,
          dataLayer.boundingBox.toString
        )
      buckets = bucketTopLeftsIn(searchBox)
      _ <- Fox.fromBool(buckets.length <= scanBucketLimit) ?~>
        Msg.AgglomerateFile.Pcg.chunkTooLargeToScan(segmentId, buckets.length, scanBucketLimit)
      position <- scanForSegmentId(
        datasetId,
        agglomerateFileKey,
        dataLayer,
        segmentId,
        buckets.toList,
        loadBucket
      ) ?~> Msg.AgglomerateFile.Pcg.segmentNotFoundInChunk(segmentId, chunkBox.toString)
    } yield position

  private def chunkBoundingBoxForSegmentId(graphInfo: PcgGraphInfo, segmentId: Long): Box[BoundingBox] =
    tryo {
      val layer = segmentId >>> (64 - graphInfo.layerIdBits)
      val bitsPerDim = graphInfo.bitsPerDim.getOrElse(
        layer.toInt,
        throw new Exception(Msg.AgglomerateFile.Pcg.noChunkBitWidth(layer, segmentId))
      )
      val mask = (1L << bitsPerDim) - 1L
      val xOffset = 64 - graphInfo.layerIdBits - bitsPerDim
      val chunk = Vec3Int(
        ((segmentId >>> xOffset) & mask).toInt,
        ((segmentId >>> (xOffset - bitsPerDim)) & mask).toInt,
        ((segmentId >>> (xOffset - 2 * bitsPerDim)) & mask).toInt
      )
      BoundingBox(
        Vec3Int(
          chunk.x * graphInfo.chunkSize.x + graphInfo.chunkGridOrigin.x,
          chunk.y * graphInfo.chunkSize.y + graphInfo.chunkGridOrigin.y,
          chunk.z * graphInfo.chunkSize.z + graphInfo.chunkGridOrigin.z
        ),
        graphInfo.chunkSize.x,
        graphInfo.chunkSize.y,
        graphInfo.chunkSize.z
      )
    }

  private def bucketTopLeftsIn(box: BoundingBox): Seq[Vec3Int] = {
    def aligned(v: Int): Int = Math.floorDiv(v, bucketLength) * bucketLength
    for {
      z <- aligned(box.topLeft.z) until box.bottomRight.z by bucketLength
      y <- aligned(box.topLeft.y) until box.bottomRight.y by bucketLength
      x <- aligned(box.topLeft.x) until box.bottomRight.x by bucketLength
    } yield Vec3Int(x, y, z)
  }

  private def scanForSegmentId(
      datasetId: Option[ObjectId],
      agglomerateFileKey: AgglomerateFileKey,
      dataLayer: DataLayer,
      segmentId: Long,
      buckets: List[Vec3Int],
      loadBucket: DataServiceDataRequest => Fox[Array[Byte]]
  )(using ec: ExecutionContext, tc: TokenContext): Fox[Vec3Int] =
    buckets match {
      case Nil => Fox.empty
      case _   =>
        val (batch, rest) = buckets.splitAt(scanBatchSize)
        for {
          hits <- Fox.serialCombined(batch)(topLeft =>
            findSegmentIdInBucket(datasetId, agglomerateFileKey, dataLayer, segmentId, topLeft, loadBucket)
          )
          position <- hits.flatten.headOption match {
            case Some(found) => Fox.successful(found)
            case None        =>
              scanForSegmentId(datasetId, agglomerateFileKey, dataLayer, segmentId, rest, loadBucket)
          }
        } yield position
    }

  private def findSegmentIdInBucket(
      datasetId: Option[ObjectId],
      agglomerateFileKey: AgglomerateFileKey,
      dataLayer: DataLayer,
      segmentId: Long,
      topLeft: Vec3Int,
      loadBucket: DataServiceDataRequest => Fox[Array[Byte]]
  )(using ec: ExecutionContext): Fox[Option[Vec3Int]] = {
    // The request is built here, not by the caller, so that the empty settings cannot be lost =>
    // The scan explicitly requests unmapped / supervoxel-based data.
    val request = DataServiceDataRequest(
      datasetId = datasetId,
      dataSourceId = Some(agglomerateFileKey.dataSourceId),
      dataLayer = dataLayer,
      cuboid = Cuboid(
        VoxelPosition(topLeft.x, topLeft.y, topLeft.z, Vec3Int.ones),
        bucketLength,
        bucketLength,
        bucketLength
      ),
      settings = DataServiceRequestSettings()
    )
    for {
      data <- loadBucket(request)
      positionInBucket <- tryo(
        bucketScanner.findSegmentIdPosition(
          data,
          ElementClass.bytesPerElement(dataLayer.elementClass),
          ElementClass.isSigned(dataLayer.elementClass),
          bucketLength,
          segmentId
        )
      ).toFox
    } yield
      if (positionInBucket.isEmpty) None
      else
        Some(
          Vec3Int(
            topLeft.x + positionInBucket(0),
            topLeft.y + positionInBucket(1),
            topLeft.z + positionInBucket(2)
          )
        )
  }

  /** The two write operations. They change the graph for everyone who reads it, which in CAVE also means people outside
    * WEBKNOSSOS. PCG addresses what to edit by a node id plus a point in nanometres, from which it re-derives the
    * supervoxel, so each supervoxel needs a position it occupies. Positions are in mag-1 voxels of the dataset and are
    * converted with the dataset's voxel size, so the dataset's mag 1 may be finer than PCG's supervoxel volume.
    *
    * Neither input root id survives an edit: a merge of A and B yields a new C, a split of A yields two new ids. The
    * cached supervoxel -> root lookups of the graph are dropped. Leaves and meshes are cached per root id and stay
    * valid, because what a root id names never changes.
    */
  def mergeSupervoxels(
      agglomerateFileKey: AgglomerateFileKey,
      edit: PcgEdit,
      voxelSize: VoxelSize,
      editorToken: String
  )(using ec: ExecutionContext): Fox[PcgEditResult] =
    edit match {
      case PcgEdit(Seq(source), Seq(sink)) =>
        val body = Json.arr(editNode(voxelSize, source), editNode(voxelSize, sink))
        postEdit(
          agglomerateFileKey,
          "merge",
          body,
          edit.points.map(_.segmentId.toLong),
          editorToken,
          isUndoOrRedo = false
        )
      case _ => Fox.failure(Msg.AgglomerateFile.Pcg.mergeNeedsTwoPoints)
    }

  /** PCG cuts the graph between all sources and all sinks (min cut), in a box around all their positions. */
  def splitSupervoxels(
      agglomerateFileKey: AgglomerateFileKey,
      edit: PcgEdit,
      voxelSize: VoxelSize,
      editorToken: String
  )(using ec: ExecutionContext): Fox[PcgEditResult] =
    if (edit.sources.isEmpty || edit.sinks.isEmpty) Fox.failure(Msg.AgglomerateFile.Pcg.splitNeedsBothSides)
    else {
      val body = Json.obj(
        "sources" -> JsArray(edit.sources.map(editNode(voxelSize, _))),
        "sinks" -> JsArray(edit.sinks.map(editNode(voxelSize, _)))
      )
      postEdit(
        agglomerateFileKey,
        "split",
        body,
        edit.points.map(_.segmentId.toLong),
        editorToken,
        isUndoOrRedo = false
      )
    }

  /** Undoes or redoes an earlier edit by its operation id. CAVE reverts exactly the edges of that operation (or applies
    * them again) and resolves chains of undos and redos itself. `segmentIds` must be supervoxels the edit was made at
    * (`PcgEditResult.supervoxelIds` of the edit), not coarser graph nodes: an edit retires the coarser nodes it
    * touches, and the root of a retired node is the root it had back then, not one the undo or redo changes.
    */
  def undoOrRedoEdit(
      agglomerateFileKey: AgglomerateFileKey,
      operationId: Long,
      segmentIds: Seq[Long],
      redo: Boolean,
      editorToken: String
  )(using ec: ExecutionContext): Fox[PcgEditResult] =
    postEdit(
      agglomerateFileKey,
      if (redo) "redo" else "undo",
      Json.obj("operation_id" -> operationId),
      segmentIds,
      editorToken,
      isUndoOrRedo = true
    )

  // `[node id, x, y, z]` with the position in nanometres. Numbers, not strings: PCG divides them by its resolution.
  private def editNode(voxelSize: VoxelSize, point: PcgEditPoint): JsArray = {
    val nanometres = voxelSize.toNanometer
    val position = point.position
    Json.arr(point.segmentId.toLong, position.x * nanometres.x, position.y * nanometres.y, position.z * nanometres.z)
  }

  private def postEdit(
      agglomerateFileKey: AgglomerateFileKey,
      operation: String,
      body: JsValue,
      segmentIds: Seq[Long],
      editorToken: String,
      isUndoOrRedo: Boolean
  )(using ec: ExecutionContext): Fox[PcgEditResult] =
    for {
      // Asked right before the edit, past the cache, so that they are the ids the edit retires.
      distinctSegmentIds = segmentIds.distinct
      rootsOfDistinct <- pcgClient.postRootsBinary(agglomerateFileKey, distinctSegmentIds.toArray)
      oldRootIds = segmentIds.map(distinctSegmentIds.zip(rootsOfDistinct).toMap)
      response <- pcgClient.postEdit(agglomerateFileKey, operation, body, editorToken) ?~>
        Msg.AgglomerateFile.Pcg.editFailed(operation)
      _ = forgetRootsOf(agglomerateFileKey)
      supervoxelIds <-
        if (isUndoOrRedo) Fox.successful(segmentIds)
        else editSupervoxels(agglomerateFileKey, response.operationId, segmentIds)
    } yield PcgEditResult(
      response.operationId,
      oldRootIds.map(UnsignedLong(_)),
      response.newRootIds.map(UnsignedLong(_)),
      supervoxelIds.map(UnsignedLong(_))
    )

  /** The supervoxels an edit was made at, in the order of `segmentIds`. Points in the 3D viewport are mesh pieces, i.e.
    * coarser graph nodes; for those, CAVE's change log tells which supervoxel CAVE took. The edit is done at this
    * point, so if the log can't be read, the given ids are returned (undo and redo of this edit may then miss
    * agglomerates).
    */
  private def editSupervoxels(agglomerateFileKey: AgglomerateFileKey, operationId: Long, segmentIds: Seq[Long])(using
      ec: ExecutionContext
  ): Fox[Seq[Long]] =
    for {
      info <- graphInfo(agglomerateFileKey)
      isSupervoxel = (id: Long) => (id >>> (64 - info.layerIdBits)) == 1L
      supervoxelIds <-
        if (segmentIds.forall(isSupervoxel)) Fox.successful(segmentIds)
        else
          pcgClient.getEditSupervoxels(agglomerateFileKey, operationId).shiftBox.map {
            case Full(fromLog) if fromLog.length == segmentIds.length => fromLog
            case other                                                =>
              logger.warn(s"Supervoxels of CAVE operation $operationId unknown, keeping the given ids: $other")
              segmentIds
          }
    } yield supervoxelIds

  /** The root ids that edits retired or created since `sinceMillis`, by anyone, including people outside WEBKNOSSOS.
    * Viewers poll this to find agglomerates they show that no longer exist. CAVE is asked at most once per graph and
    * 10-second slot of `since` every 10 seconds, so many open viewers cost it few requests; answers may overlap the
    * previous one. Looking back is capped at an hour, so a viewer that was away longer has to reload.
    *
    * Any retired root drops the graph's cached supervoxel -> root lookups. That is blunt (spike): a busy graph would
    * need a reverse index from root to cached supervoxels instead.
    */
  def rootChangesSince(agglomerateFileKey: AgglomerateFileKey, sinceMillis: Long)(using
      ec: ExecutionContext
  ): Fox[PcgRootChanges] = {
    val now = Instant.now.epochMillis
    val clampedSince = Math.max(sinceMillis, now - rootChangesMaxLookBack.toMillis)
    val slot = clampedSince - clampedSince % rootChangesSlot.toMillis
    rootChangesCache.getOrLoad(
      (agglomerateFileKey, slot),
      _ =>
        for {
          until <- Fox.successful(Instant.now.epochMillis)
          delta <- pcgClient.getDeltaRoots(agglomerateFileKey, slot / 1000.0)
          _ = if (delta.oldRoots.nonEmpty) forgetRootsOf(agglomerateFileKey)
        } yield PcgRootChanges(delta.oldRoots.map(UnsignedLong(_)), delta.newRoots.map(UnsignedLong(_)), until)
    )
  }

  private val rootChangesSlot = 10.seconds
  private val rootChangesMaxLookBack = 1.hour

  private lazy val rootChangesCache: AlfuCache[(AgglomerateFileKey, Long), PcgRootChanges] =
    AlfuCache(maxCapacity = 1000, timeToLive = rootChangesSlot)

  /** Edits by anyone, also outside WEBKNOSSOS, retire root ids, which makes cached supervoxel -> root lookups wrong. So
    * every CAVE graph whose roots were looked up in the last `graphWatchTime` is asked every `tickerInterval` which
    * roots were retired since the last check (`delta_roots`), and its cached lookups are dropped if any were. This also
    * covers viewers that don't poll `rootChangesSince`, e.g. the dataset view. A graph that is no longer watched loses
    * its cached lookups, because edits made while it is not watched would go unnoticed. After a failed check, the graph
    * is not asked again for `failedCheckPause`: a frozen public version of a graph (e.g. minnie65_public) refuses
    * `delta_roots` for times after its own.
    */
  private case class GraphWatch(lastUsed: Instant, checkedUntil: Instant, pausedUntil: Option[Instant] = None)

  private val watchedGraphs = new ConcurrentHashMap[AgglomerateFileKey, GraphWatch]()
  private val graphWatchTime = 10.minutes
  private val failedCheckPause = 5.minutes

  override protected def tickerInterval: FiniteDuration = 10.seconds

  private def watchGraph(agglomerateFileKey: AgglomerateFileKey): Unit = {
    val now = Instant.now
    watchedGraphs.compute(
      agglomerateFileKey,
      (_, watch) => if (watch == null) GraphWatch(now, now) else watch.copy(lastUsed = now)
    )
  }

  override protected def tick(): Fox[Unit] = {
    val now = Instant.now
    val (unused, inUse) = watchedGraphs.asScala.toList.partition { case (_, watch) =>
      watch.lastUsed + graphWatchTime < now
    }
    val due = inUse.filter { case (_, watch) => watch.pausedUntil.forall(_ < now) }
    unused.foreach { case (agglomerateFileKey, _) =>
      watchedGraphs.remove(agglomerateFileKey)
      forgetRootsOf(agglomerateFileKey)
    }
    Fox
      .serialCombined(due) { case (agglomerateFileKey, watch) =>
        pcgClient.getDeltaRoots(agglomerateFileKey, watch.checkedUntil.epochMillis / 1000.0).shiftBox.map {
          case Full(delta) =>
            if (delta.oldRoots.nonEmpty) forgetRootsOf(agglomerateFileKey)
            watchedGraphs.computeIfPresent(agglomerateFileKey, (_, current) => current.copy(checkedUntil = now))
            ()
          case failure =>
            logger.warn(
              s"Could not check CAVE graph ${agglomerateFileKey.attachment.name} for edits, " +
                s"pausing for $failedCheckPause: $failure"
            )
            watchedGraphs.computeIfPresent(
              agglomerateFileKey,
              (_, current) => current.copy(pausedUntil = Some(now + failedCheckPause))
            )
            ()
        }
      }
      .map(_ => ())
  }

  def forgetRootsOf(agglomerateFileKey: AgglomerateFileKey): Unit = {
    supervoxelToAgglomerateFallbackCache.clear { case (key, _) => key == agglomerateFileKey }
    chunkToAgglomerateMappingsCache.clear { case (key, _) => key == agglomerateFileKey }
  }

  def largestAgglomerateId(agglomerateFileKey: AgglomerateFileKey)(using ec: ExecutionContext): Fox[Long] =
    Fox.failure(Msg.AgglomerateFile.Pcg.largestIdUnavailable(agglomerateFileKey.attachment.name))

  def clearCache(predicate: AgglomerateFileKey => Boolean): Int = {
    val clearedRoots = supervoxelToAgglomerateFallbackCache.clear { case (key, _) => predicate(key) }
    val clearedChunks = chunkToAgglomerateMappingsCache.clear { case (key, _) => predicate(key) }
    val clearedLeaves = leavesCache.clear { case (key, _) => predicate(key) }
    graphInfoCache.clear(predicate)
    clearedRoots + clearedChunks + clearedLeaves
  }
}

/** A supervoxel and a mag-1 position it occupies. PCG re-derives the supervoxel from the position. */
case class PcgEditPoint(segmentId: UnsignedLong, position: Vec3Int) derives JsonAutoFormat

/** A merge joins one source with one sink. A split cuts between all sources and all sinks. */
case class PcgEdit(sources: Seq[PcgEditPoint], sinks: Seq[PcgEditPoint]) derives JsonAutoFormat {
  def points: Seq[PcgEditPoint] = sources ++ sinks
}

/** Root ids retired and created since a time, and the time the answer covers up to (unix millis), which is the `since`
  * of the next poll.
  */
case class PcgRootChanges(expiredAgglomerateIds: Seq[UnsignedLong], newAgglomerateIds: Seq[UnsignedLong], until: Long)
    derives JsonAutoFormat

/** What a merge or split did. Per point of the edit (sources, then sinks): `oldRootIds` are the agglomerates the points
  * belonged to right before the edit, which no longer exist after it, and `supervoxelIds` the supervoxels the edit was
  * made at, to undo or redo it by. `newRootIds` are the agglomerates the edit created.
  */
case class PcgEditResult(
    operationId: Long,
    oldRootIds: Seq[UnsignedLong],
    newRootIds: Seq[UnsignedLong],
    supervoxelIds: Seq[UnsignedLong]
) derives JsonAutoFormat
