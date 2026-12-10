package com.scalableminds.webknossos.datastore.services.mapping

import com.scalableminds.util.accesscontext.TokenContext
import com.scalableminds.util.cache.AlfuCache
import com.scalableminds.util.geometry.Vec3Int
import com.scalableminds.util.box.Box.tryo
import com.scalableminds.util.tools.Fox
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
import com.scalableminds.webknossos.datastore.datareaders.zarr3.Zarr3Array
import com.scalableminds.webknossos.datastore.datareaders.{ArrayDataType, DatasetArray, MultiArrayUtils}
import com.scalableminds.webknossos.datastore.geometry.Vec3IntProto
import com.scalableminds.webknossos.datastore.helpers.{NativeBucketScanner, NodeDefaults, SkeletonTracingDefaults}
import com.scalableminds.webknossos.datastore.models.datasource.ElementClass
import com.scalableminds.webknossos.datastore.services.DSChunkCacheService
import com.scalableminds.webknossos.datastore.storage.{AgglomerateFileKey, DataVaultService}
import com.typesafe.scalalogging.LazyLogging
import ucar.ma2.{Array as MultiArray, DataType as MADataType}

import javax.inject.Inject
import scala.collection.compat.immutable.ArraySeq
import scala.concurrent.ExecutionContext

class ZarrAgglomerateService @Inject() (
    config: DataStoreConfig,
    dataVaultService: DataVaultService,
    chunkCacheService: DSChunkCacheService
) extends AgglomerateFileUtils
    with LazyLogging {

  private lazy val openArraysCache = AlfuCache[(AgglomerateFileKey, String), DatasetArray]()

  def clearCache(predicate: ((AgglomerateFileKey, String)) => Boolean): Int =
    openArraysCache.clear(predicate)

  protected lazy val bucketScanner = new NativeBucketScanner()

  private def mapSingleSegment(segmentToAgglomerate: DatasetArray, segmentId: Long)(using
      ec: ExecutionContext,
      tc: TokenContext
  ): Fox[Long] =
    for {
      asMultiArray <- segmentToAgglomerate.readAsMultiArray(offset = segmentId, shape = 1)
    } yield asMultiArray.getLong(0)

  private def openZarrArrayCached(agglomerateFileKey: AgglomerateFileKey, zarrArrayName: String)(using
      ec: ExecutionContext,
      tc: TokenContext
  ) =
    openArraysCache.getOrLoad(
      (agglomerateFileKey, zarrArrayName),
      _ => openZarrArray(agglomerateFileKey, zarrArrayName)
    )

  private def openZarrArray(agglomerateFileKey: AgglomerateFileKey, zarrArrayName: String)(using
      ec: ExecutionContext,
      tc: TokenContext
  ): Fox[DatasetArray] =
    for {
      groupVaultPath <- dataVaultService.vaultPathFor(agglomerateFileKey.attachment)
      segmentToAgglomeratePath = groupVaultPath / zarrArrayName
      zarrArray <- Zarr3Array.openForAttachment(
        segmentToAgglomeratePath,
        chunkCacheService.sharedChunkContentsCache
      )
    } yield zarrArray

  def applyAgglomerate(agglomerateFileKey: AgglomerateFileKey, elementClass: ElementClass.Value)(
      data: Array[Byte]
  )(using ec: ExecutionContext, tc: TokenContext): Fox[Array[Byte]] = {

    val bytesPerElement = ElementClass.bytesPerElement(elementClass)
    val isSigned = ElementClass.isSigned(elementClass)
    val distinctSegmentIds =
      bucketScanner.collectSegmentIds(data, bytesPerElement, isSigned, skipZeroes = false)

    for {
      segmentToAgglomerate <- openZarrArrayCached(agglomerateFileKey, keySegmentToAgglomerate)
      agglomerateIdForDistinctSegmentIds: Array[Long] <- Fox
        .serialCombined(distinctSegmentIds) { segmentId =>
          mapSingleSegment(segmentToAgglomerate, segmentId)
        }
        .map(_.toArray)
      mappedBytes: Array[Byte] = bucketScanner.applySegmentIdMapping(
        data,
        bytesPerElement,
        isSigned,
        distinctSegmentIds,
        agglomerateIdForDistinctSegmentIds
      )
    } yield mappedBytes
  }

  def generateTree(agglomerateFileKey: AgglomerateFileKey, agglomerateId: Long)(using
      ec: ExecutionContext,
      tc: TokenContext
  ): Fox[SkeletonTracing] =
    for {
      agglomerateToSegmentsOffsets <- openZarrArrayCached(agglomerateFileKey, keyAgglomerateToSegmentsOffsets)
      agglomerateToEdgesOffsets <- openZarrArrayCached(agglomerateFileKey, keyAgglomerateToEdgesOffsets)

      positionsRange: MultiArray <- agglomerateToSegmentsOffsets.readAsMultiArray(offset = agglomerateId, shape = 2)
      nodeCount <- tryo(positionsRange.getLong(1) - positionsRange.getLong(0)).toFox
      edgesRange: MultiArray <- agglomerateToEdgesOffsets.readAsMultiArray(offset = agglomerateId, shape = 2)
      edgesOffset <- tryo(edgesRange.getLong(0)).toFox
      edgeCount <- tryo(edgesRange.getLong(1) - edgesOffset).toFox
      edgeLimit = config.Datastore.AgglomerateTree.maxEdges
      _ <- Fox.fromBool(nodeCount <= edgeLimit) ?~> s"Agglomerate has too many nodes ($nodeCount > $edgeLimit)"
      _ <- Fox.fromBool(edgeCount <= edgeLimit) ?~> s"Agglomerate has too many edges ($edgeCount > $edgeLimit)"
      agglomerateToPositions <- openZarrArrayCached(agglomerateFileKey, keyAgglomerateToPositions)
      positions <- agglomerateToPositions.readAsMultiArray(
        offset = Array(positionsRange.getLong(0), 0),
        shape = Array(nodeCount.toInt, 3)
      )
      agglomerateToEdges <- openZarrArrayCached(agglomerateFileKey, keyAgglomerateToEdges)
      edges: MultiArray <- agglomerateToEdges.readAsMultiArray(
        offset = Array(edgesOffset, 0),
        shape = Array(edgeCount.toInt, 2)
      )
      nodeIdStartAtOneOffset = 1

      nodes <- tryo {
        val flatPositions = asIntArray(positions)
        val defaultNode = NodeDefaults.createInstance
        tabulateUnboxed(nodeCount.toInt) { nodeIdx =>
          defaultNode.copy(
            id = nodeIdx + nodeIdStartAtOneOffset,
            position = Vec3IntProto(
              flatPositions(3 * nodeIdx),
              flatPositions(3 * nodeIdx + 1),
              flatPositions(3 * nodeIdx + 2)
            )
          )
        }
      }.toFox

      treeEdges <- tryo {
        val flatEdges = asIntArray(edges)
        tabulateUnboxed(edgeCount.toInt) { edgeIdx =>
          Edge(
            source = flatEdges(2 * edgeIdx) + nodeIdStartAtOneOffset,
            target = flatEdges(2 * edgeIdx + 1) + nodeIdStartAtOneOffset
          )
        }
      }.toFox

      trees = Seq(
        Tree(
          treeId = math.abs(agglomerateId.toInt), // used only to deterministically select tree color
          createdTimestamp = System.currentTimeMillis(),
          // unsafeWrapArray is fine, because the underlying arrays are never mutated
          nodes = ArraySeq.unsafeWrapArray(nodes),
          edges = ArraySeq.unsafeWrapArray(treeEdges),
          name = s"agglomerate $agglomerateId (${agglomerateFileKey.attachment.name})",
          `type` = Some(TreeTypeProto.AGGLOMERATE),
          agglomerateInfo =
            Some(TreeAgglomerateInfoProto(agglomerateId, None, Some(agglomerateFileKey.attachment.name)))
        )
      )

      skeleton = SkeletonTracingDefaults.createInstance.copy(trees = trees)
    } yield skeleton

  def largestAgglomerateId(
      agglomerateFileKey: AgglomerateFileKey
  )(using ec: ExecutionContext, tc: TokenContext): Fox[Long] =
    for {
      array <- openZarrArrayCached(agglomerateFileKey, keyAgglomerateToSegmentsOffsets)
      shape <- array.datasetShape.toFox ?~> "Could not determine array shape"
      shapeFirstElement <- tryo(shape(0)).toFox
    } yield shapeFirstElement

  def generateAgglomerateGraph(
      agglomerateFileKey: AgglomerateFileKey,
      agglomerateId: Long,
      edgeLimit: Int,
      includeAffinities: Boolean
  )(using
      ec: ExecutionContext,
      tc: TokenContext
  ): Fox[AgglomerateGraph] = {
    // Each read from a remote agglomerate file needs several requests, so independent reads are done in parallel
    val agglomerateToSegmentsOffsetsFox = openZarrArrayCached(agglomerateFileKey, keyAgglomerateToSegmentsOffsets)
    val agglomerateToEdgesOffsetsFox = openZarrArrayCached(agglomerateFileKey, keyAgglomerateToEdgesOffsets)
    val agglomerateToPositionsFox = openZarrArrayCached(agglomerateFileKey, keyAgglomerateToPositions)
    val agglomerateToSegmentsFox = openZarrArrayCached(agglomerateFileKey, keyAgglomerateToSegments)
    val agglomerateToEdgesFox = openZarrArrayCached(agglomerateFileKey, keyAgglomerateToEdges)
    val agglomerateToAffinitiesFox =
      if (includeAffinities) Some(openZarrArrayCached(agglomerateFileKey, keyAgglomerateToAffinities)) else None
    for {
      agglomerateToSegmentsOffsets <- agglomerateToSegmentsOffsetsFox
      agglomerateToEdgesOffsets <- agglomerateToEdgesOffsetsFox
      positionsRangeFox = agglomerateToSegmentsOffsets.readAsMultiArray(offset = agglomerateId, shape = 2)
      edgesRangeFox = agglomerateToEdgesOffsets.readAsMultiArray(offset = agglomerateId, shape = 2)
      positionsRange: MultiArray <- positionsRangeFox
      edgesRange: MultiArray <- edgesRangeFox
      nodeCount <- tryo(positionsRange.getLong(1) - positionsRange.getLong(0)).toFox
      edgesOffset <- tryo(edgesRange.getLong(0)).toFox
      edgeCount <- tryo(edgesRange.getLong(1) - edgesOffset).toFox
      _ <- Fox.fromBool(nodeCount <= edgeLimit) ?~> s"Agglomerate has too many nodes ($nodeCount > $edgeLimit)"
      _ <- Fox.fromBool(edgeCount <= edgeLimit) ?~> s"Agglomerate has too many edges ($edgeCount > $edgeLimit)"
      positionsFox = agglomerateToPositionsFox.flatMap(
        _.readAsMultiArray(offset = Array(positionsRange.getLong(0), 0), shape = Array(nodeCount.toInt, 3))
      )
      segmentIdsFox = agglomerateToSegmentsFox.flatMap(
        _.readAsMultiArray(offset = positionsRange.getLong(0), shape = nodeCount.toInt)
      )
      edgesFox = agglomerateToEdgesFox.flatMap(
        _.readAsMultiArray(offset = Array(edgesOffset, 0), shape = Array(edgeCount.toInt, 2))
      )
      affinitiesFox = agglomerateToAffinitiesFox match {
        case Some(arrayFox) =>
          arrayFox.flatMap(_.readAsMultiArray(offset = edgesOffset, shape = edgeCount.toInt))
        case None => Fox.successful(MultiArrayUtils.createEmpty(ArrayDataType.f4, rank = 1))
      }
      positions: MultiArray <- positionsFox
      segmentIdsMA: MultiArray <- segmentIdsFox
      segmentIds: Array[Long] <- MultiArrayUtils.toLongArray(segmentIdsMA).toFox
      edges: MultiArray <- edgesFox
      affinities: MultiArray <- affinitiesFox
      agglomerateGraph <- tryo {
        // “edges” stores per-agglomerate local indices, which fit into int even for uint64 arrays
        val flatEdges = asIntArray(edges)
        val computedEdges = tabulateUnboxed(edgeCount.toInt) { edgeIdx =>
          AgglomerateEdge(source = segmentIds(flatEdges(2 * edgeIdx)), target = segmentIds(flatEdges(2 * edgeIdx + 1)))
        }
        val flatPositions = asIntArray(positions)
        val computedPositions = tabulateUnboxed(nodeCount.toInt) { nodeIdx =>
          Vec3IntProto(flatPositions(3 * nodeIdx), flatPositions(3 * nodeIdx + 1), flatPositions(3 * nodeIdx + 2))
        }
        AgglomerateGraph(
          // unsafeWrapArray is fine, because the underlying arrays are never mutated
          segments = ArraySeq.unsafeWrapArray(segmentIds),
          edges = ArraySeq.unsafeWrapArray(computedEdges),
          positions = ArraySeq.unsafeWrapArray(computedPositions),
          affinities = ArraySeq.unsafeWrapArray(affinities.get1DJavaArray(MADataType.FLOAT).asInstanceOf[Array[Float]])
        )
      }.toFox
    } yield agglomerateGraph
  }

  // Row-major copy of the values, converted like MultiArray.getInt. Not copied if the array already stores ints.
  private def asIntArray(multiArray: MultiArray): Array[Int] =
    multiArray.get1DJavaArray(MADataType.INT).asInstanceOf[Array[Int]]

  def segmentIdsForAgglomerateId(agglomerateFileKey: AgglomerateFileKey, agglomerateId: Long)(using
      ec: ExecutionContext,
      tc: TokenContext
  ): Fox[Seq[Long]] =
    for {
      agglomerateToSegmentsOffsets <- openZarrArrayCached(agglomerateFileKey, keyAgglomerateToSegmentsOffsets)
      agglomerateToSegments <- openZarrArrayCached(agglomerateFileKey, keyAgglomerateToSegments)
      segmentRange <- agglomerateToSegmentsOffsets.readAsMultiArray(offset = agglomerateId, shape = 2)
      segmentOffset <- tryo(segmentRange.getLong(0)).toFox
      segmentCount <- tryo(segmentRange.getLong(1) - segmentOffset).toFox
      segmentIds <-
        if (segmentCount == 0)
          Fox.successful(Array.empty[Long])
        else
          agglomerateToSegments
            .readAsMultiArray(offset = segmentOffset, shape = segmentCount.toInt)
            .flatMap(MultiArrayUtils.toLongArray(_).toFox)
    } yield segmentIds.toSeq

  def agglomerateIdsForSegmentIds(agglomerateFileKey: AgglomerateFileKey, segmentIds: Seq[Long])(using
      ec: ExecutionContext,
      tc: TokenContext
  ): Fox[Seq[Long]] =
    for {
      segmentToAgglomerate <- openZarrArrayCached(agglomerateFileKey, keySegmentToAgglomerate)
      agglomerateIds <- Fox.batchCombined(segmentIds, parallelity = 30) { segmentId =>
        mapSingleSegment(segmentToAgglomerate, segmentId)
      }
    } yield agglomerateIds

  def positionForSegmentId(agglomerateFileKey: AgglomerateFileKey, segmentId: Long)(using
      ec: ExecutionContext,
      tc: TokenContext
  ): Fox[Vec3Int] =
    for {
      segmentToAgglomerate <- openZarrArrayCached(agglomerateFileKey, keySegmentToAgglomerate)
      agglomerateId <- mapSingleSegment(segmentToAgglomerate, segmentId)
      agglomerateToSegmentsOffsets <- openZarrArrayCached(agglomerateFileKey, keyAgglomerateToSegmentsOffsets)
      segmentsRange: MultiArray <- agglomerateToSegmentsOffsets.readAsMultiArray(offset = agglomerateId, shape = 2)
      agglomerateToSegments <- openZarrArrayCached(agglomerateFileKey, keyAgglomerateToSegments)
      segmentIndex <- binarySearchForSegment(
        segmentsRange.getLong(0),
        segmentsRange.getLong(1),
        segmentId,
        agglomerateToSegments
      )
      agglomerateToPositions <- openZarrArrayCached(agglomerateFileKey, keyAgglomerateToPositions)
      position <- agglomerateToPositions.readAsMultiArray(offset = Array(segmentIndex, 0), shape = Array(1, 3))
    } yield Vec3Int(position.getInt(0), position.getInt(1), position.getInt(2))

  private def binarySearchForSegment(
      rangeStart: Long,
      rangeEnd: Long,
      segmentId: Long,
      agglomerateToSegments: DatasetArray
  )(using ec: ExecutionContext, tc: TokenContext): Fox[Long] =
    if (rangeStart > rangeEnd) Fox.failure("Could not find segmentId in agglomerate file")
    else {
      val middle = rangeStart + (rangeEnd - rangeStart) / 2
      for {
        segmentIdAtMiddleMA <- agglomerateToSegments.readAsMultiArray(offset = middle, shape = 1)
        segmentIdAdMiddleArray: Array[Long] <- MultiArrayUtils.toLongArray(segmentIdAtMiddleMA).toFox
        segmentIdAtMiddle <- tryo(segmentIdAdMiddleArray(0)).toFox
        segmentIndex <-
          if (segmentIdAtMiddle == segmentId)
            Fox.successful(middle)
          else if (java.lang.Long.compareUnsigned(segmentIdAtMiddle, segmentId) < 0) {
            binarySearchForSegment(middle + 1L, rangeEnd, segmentId, agglomerateToSegments)
          } else binarySearchForSegment(rangeStart, middle - 1L, segmentId, agglomerateToSegments)
      } yield segmentIndex
    }
}
