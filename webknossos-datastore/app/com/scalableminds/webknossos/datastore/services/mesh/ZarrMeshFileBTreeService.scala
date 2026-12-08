package com.scalableminds.webknossos.datastore.services.mesh

import com.scalableminds.util.accesscontext.TokenContext
import com.scalableminds.util.box.Box.tryo
import com.scalableminds.util.cache.AlfuCache
import com.scalableminds.util.tools.Fox
import com.scalableminds.util.tools.Fox.toFox
import com.scalableminds.webknossos.datastore.datareaders.DatasetArray
import com.scalableminds.webknossos.datastore.models.datasource.DataSourceId
import ZarrMeshFileBTreeService.*

import javax.inject.Inject
import scala.concurrent.ExecutionContext

/** Looks up segments in Zarr mesh files from format version 10. A static B-tree maps each segment id to its row of the
  * segment mesh metadata: the leaves hold the segment ids in sorted order with their rows, and the inner node layers
  * the first segment id of each chunk of the layer below, down to the leaves. A row holds the offsets of the segment's
  * mesh data in the neuroglancer array and of its manifest in the manifests array.
  *
  * The rows are in merge-tree order: the segments of each agglomerate of the mesh file's merge-tree order mappings form
  * a run of contiguous rows, and the runs of coarser mappings contain those of finer ones. Each row holds the level of
  * the finest mapping whose run it starts. So the segments of an agglomerate are found as a few runs around some of its
  * segments, with their manifests and mesh data in a few contiguous byte ranges.
  */
class ZarrMeshFileBTreeService @Inject() (arrays: ZarrMeshFileArrays) extends ZarrMeshFileLodHelper {

  private lazy val maxSegmentLevelPerChunkCache = AlfuCache[MeshFileKey, Array[Byte]]()

  /* Segments that the B-tree has no entry for, or whose segment mesh metadata is empty, have no mesh. Segments whose
   * manifest cannot be read or parsed are left out, like failed lookups. Errors reading the B-tree fail the lookup of
   * all segments. Segments with a mesh come first.
   */
  def lookUpSegments(
      meshFileKey: MeshFileKey,
      segmentIds: Seq[Long],
      meshFileAttributes: MeshFileAttributes,
      segmentIdsAreFromAgglomerate: Boolean
  )(using ec: ExecutionContext, tc: TokenContext): Fox[List[SegmentMeshLookup]] = {
    val distinctSegmentIds = segmentIds.distinct
    val nLevels = meshFileAttributes.mergeTreeOrderMappings.map(_.length).getOrElse(0)
    val lookUpAsRuns = segmentIdsAreFromAgglomerate && nLevels > 0 && distinctSegmentIds.length > 1
    for {
      _ <- prepareArrays(meshFileKey, meshFileAttributes)
      allMeshMetadata <-
        if (lookUpAsRuns)
          lookUpSegmentMeshMetadataByAgglomerateRuns(meshFileKey, meshFileAttributes, distinctSegmentIds, nLevels)
        else lookUpSegmentMeshMetadataBySegmentIds(meshFileKey, meshFileAttributes, distinctSegmentIds)
      // Segments without a mesh have empty segment mesh metadata.
      meshMetadata = allMeshMetadata.filter(_.manifestLength > 0)
      manifests <- readManifests(meshFileKey, meshMetadata)
      lookupsWithMesh = meshMetadata.zip(manifests).collect { case (segmentMeshMetadata, Some(manifest)) =>
        val lods = enrichSegmentInfoWithMeshStart(
          manifest,
          meshFileAttributes.lodScaleMultiplier,
          meshFileAttributes.transform,
          segmentMeshMetadata.meshOffset,
          segmentMeshMetadata.segmentId
        )
        SegmentMeshLookup(segmentMeshMetadata.segmentId, Some(lods))
      }
      segmentIdsWithMeshOrFailed = meshMetadata.map(_.segmentId).toSet
      lookupsWithoutMesh = distinctSegmentIds
        .filterNot(segmentIdsWithMeshOrFailed.contains)
        .map(SegmentMeshLookup(_, None))
      lookups = (lookupsWithMesh ++ lookupsWithoutMesh).toList
    } yield lookups
  }

  /* Opens the arrays and reads max_segment_level_per_chunk in parallel, so that the first lookup in a mesh file does not
   * open them one after the other. Failures only show up later, where the data is needed.
   */
  private def prepareArrays(meshFileKey: MeshFileKey, meshFileAttributes: MeshFileAttributes)(using
      ec: ExecutionContext,
      tc: TokenContext
  ): Fox[Unit] = {
    val innerNodeArrayNames =
      meshFileAttributes.nInnerNodeLayers.map(layers => (0 until layers).map(keyInnerNodes)).getOrElse(Seq.empty)
    val arrayNames =
      Seq(keyLeaves, keySegmentMeshMetadata, keyMaxSegmentLevelPerChunk, keyManifests, keyNeuroglancer) ++
        innerNodeArrayNames
    val openArrays = arrayNames.map(arrayName => arrays.open(meshFileKey, arrayName).shiftBox.map(_ => ()))
    val readMaxLevels = maxSegmentLevelPerChunk(meshFileKey).shiftBox.map(_ => ())
    for {
      _ <- Fox.combined(openArrays :+ readMaxLevels)
    } yield ()
  }

  // The manifest of each segment, None if it cannot be read or parsed.
  private def readManifests(meshFileKey: MeshFileKey, meshMetadata: Seq[SegmentMeshMetadata])(using
      ec: ExecutionContext,
      tc: TokenContext
  ): Fox[Seq[Option[NeuroglancerSegmentManifest]]] =
    for {
      manifestsArray <- arrays.open(meshFileKey, keyManifests)
      byteRanges = meshMetadata.map(metadata =>
        (metadata.manifestOffset, metadata.manifestOffset + metadata.manifestLength)
      )
      manifestBytes <- arrays.readByteRangeBoxes(manifestsArray, byteRanges) ?~> "Could not read mesh file manifests"
      manifests = manifestBytes.map(_.flatMap(bytes => tryo(NeuroglancerSegmentManifest.fromBytes(bytes))).toOption)
    } yield manifests

  /* The segments of an agglomerate of a merge-tree order mapping form one run. Runs are found from a few seed segments
   * and only the segment mesh metadata of the requested segments is kept, so that agglomerates of editable mappings,
   * which are unions of parts of such agglomerates, and of other mappings are found as well. Segments that no read run
   * covers are looked up individually.
   */
  private def lookUpSegmentMeshMetadataByAgglomerateRuns(
      meshFileKey: MeshFileKey,
      meshFileAttributes: MeshFileAttributes,
      segmentIds: Seq[Long],
      nLevels: Int
  )(using ec: ExecutionContext, tc: TokenContext): Fox[Seq[SegmentMeshMetadata]] = {
    val requestedCount = segmentIds.length
    def lookUpRounds(
        seedCounts: List[Int],
        remaining: Set[Long],
        found: Seq[SegmentMeshMetadata]
    ): Fox[Seq[SegmentMeshMetadata]] =
      seedCounts match {
        case seedCount :: laterSeedCounts if remaining.nonEmpty =>
          val seeds = evenlySpaced(remaining, seedCount)
          for {
            seedIndices <- lookUpSegmentMeshMetadataIndices(meshFileKey, meshFileAttributes, seeds)
            runMeshMetadata <- readAgglomerateRuns(
              meshFileKey,
              seedIndices.values.toSeq.distinct,
              nLevels,
              requestedCount
            )
            newMeshMetadata = runMeshMetadata.filter(meshMetadata => remaining.contains(meshMetadata.segmentId))
            // Seeds without a mesh are not looked up again.
            seedsWithoutMesh = seeds.filterNot(seedIndices.contains)
            stillRemaining = remaining -- newMeshMetadata.map(_.segmentId) -- seedsWithoutMesh
            allMeshMetadata <- lookUpRounds(laterSeedCounts, stillRemaining, found ++ newMeshMetadata)
          } yield allMeshMetadata
        case _ =>
          for {
            remainingMeshMetadata <- lookUpSegmentMeshMetadataBySegmentIds(
              meshFileKey,
              meshFileAttributes,
              remaining.toSeq
            )
            allMeshMetadata = found ++ remainingMeshMetadata
          } yield allMeshMetadata
      }
    lookUpRounds(seedCountsPerRound, segmentIds.toSet, Seq.empty)
  }

  private def lookUpSegmentMeshMetadataBySegmentIds(
      meshFileKey: MeshFileKey,
      meshFileAttributes: MeshFileAttributes,
      segmentIds: Seq[Long]
  )(using ec: ExecutionContext, tc: TokenContext): Fox[Seq[SegmentMeshMetadata]] =
    for {
      indicesBySegmentId <- lookUpSegmentMeshMetadataIndices(meshFileKey, meshFileAttributes, segmentIds)
      meshMetadataArray <- openSegmentMeshMetadata(meshFileKey)
      segmentsPerChunk = meshMetadataArray.chunkShape(0).toLong
      width = meshMetadataArray.chunkShape(1)
      sortedIndices = indicesBySegmentId.values.toSeq.sorted
      chunkNumbers = sortedIndices.map(_ / segmentsPerChunk).distinct
      chunks <- arrays.readChunks[Long](meshMetadataArray, chunkNumbers, rank = 2)
      meshMetadata = sortedIndices.map(index => segmentMeshMetadataAt(chunks, segmentsPerChunk, width, index))
    } yield meshMetadata

  // The index into the segment mesh metadata of each segment id that has a mesh, looked up in the leaves.
  private def lookUpSegmentMeshMetadataIndices(
      meshFileKey: MeshFileKey,
      meshFileAttributes: MeshFileAttributes,
      segmentIds: Seq[Long]
  )(using ec: ExecutionContext, tc: TokenContext): Fox[Map[Long, Long]] = {
    val sortedSegmentIds = segmentIds.distinct.sorted(using unsignedOrdering).toArray
    for {
      nInnerNodeLayers <- meshFileAttributes.nInnerNodeLayers.toFox ?~> "Mesh file has no inner node layers"
      leavesArray <- arrays.openTable(meshFileKey, keyLeaves, leafColumns)
      nLeaves <- arrays.length(leavesArray)
      leafChunkNumbers <-
        if (nLeaves == 0 || sortedSegmentIds.isEmpty) Fox.successful(sortedSegmentIds.map(_ => -1L))
        else locateLeafChunks(meshFileKey, nInnerNodeLayers, sortedSegmentIds)
      leavesPerChunk = leavesArray.chunkShape(0).toLong
      width = leavesArray.chunkShape(1)
      segmentIdsInLeafChunks = sortedSegmentIds.zip(leafChunkNumbers).filter { case (_, chunkNumber) =>
        chunkNumber >= 0
      }
      leafChunks <- arrays.readChunks[Long](leavesArray, segmentIdsInLeafChunks.map(_._2).distinct.toSeq, rank = 2)
      indicesBySegmentId = segmentIdsInLeafChunks.flatMap { case (segmentId, chunkNumber) =>
        val validLeaves = Math.toIntExact(Math.min(leavesPerChunk, nLeaves - chunkNumber * leavesPerChunk))
        segmentMeshMetadataIndexInLeaves(leafChunks(chunkNumber), width, validLeaves, segmentId).map(segmentId -> _)
      }.toMap
    } yield indicesBySegmentId
  }

  /* Reads a run around each seed index, of the coarsest of the nLevels merge-tree order mappings whose run fits the
   * number of requested segments. The chunk of the seed and its neighbors are read first. They show where the seed's
   * runs of all levels end, unless a run continues past them over whole chunks.
   */
  private def readAgglomerateRuns(
      meshFileKey: MeshFileKey,
      seedIndices: Seq[Long],
      nLevels: Int,
      requestedCount: Int
  )(using ec: ExecutionContext, tc: TokenContext): Fox[Seq[SegmentMeshMetadata]] =
    for {
      meshMetadataArray <- openSegmentMeshMetadata(meshFileKey)
      nSegments <- arrays.length(meshMetadataArray)
      maxLevels <- maxSegmentLevelPerChunk(meshFileKey)
      layout = MeshMetadataLayout(
        maxLevels,
        meshMetadataArray.chunkShape(0).toLong,
        meshMetadataArray.chunkShape(1),
        nSegments
      )
      maxChunks = maxRunChunks(requestedCount, layout.segmentsPerChunk)
      spansAroundSeeds = seedIndices.map(layout.chunksAround)
      chunkNumbersAroundSeeds = spansAroundSeeds.flatMap(_.chunkNumbers).distinct.sorted
      chunksAroundSeeds <- arrays.readChunks[Long](meshMetadataArray, chunkNumbersAroundSeeds, rank = 2)
      seedRuns = seedIndices.zip(spansAroundSeeds).flatMap { case (seedIndex, spanAroundSeed) =>
        chooseRunLevel(layout, chunksAroundSeeds, spanAroundSeed, seedIndex, nLevels, maxChunks).map {
          case (level, runOrSpan) => (seedIndex, level, runOrSpan)
        }
      }
      runsAroundSeeds = seedRuns.collect { case (_, _, Right(run)) => run }
      pendingRuns = seedRuns.collect { case (seedIndex, level, Left(span)) => PendingRun(seedIndex, level, span) }
      (chunks, runs) <- readPendingRuns(
        meshMetadataArray,
        layout,
        maxChunks,
        pendingRuns,
        chunksAroundSeeds,
        runsAroundSeeds
      )
      // Runs of different levels may overlap.
      indices = runs.flatMap(_.indices).distinct
      meshMetadata = indices.map(index => segmentMeshMetadataAt(chunks, layout.segmentsPerChunk, layout.width, index))
    } yield meshMetadata

  /* Reads the chunks of each pending run and finds the run in them. A run that continues past these chunks is read
   * further in another round, unless it spans more than maxChunks chunks. Returns all chunks read and all runs found.
   */
  private def readPendingRuns(
      meshMetadataArray: DatasetArray,
      layout: MeshMetadataLayout,
      maxChunks: Long,
      pendingRuns: Seq[PendingRun],
      chunks: Map[Long, Array[Long]],
      runs: Seq[Run]
  )(using ec: ExecutionContext, tc: TokenContext): Fox[(Map[Long, Array[Long]], Seq[Run])] = {
    val readablePendingRuns = pendingRuns.filter(_.span.length <= maxChunks)
    if (readablePendingRuns.isEmpty) Fox.successful((chunks, runs))
    else {
      val chunkNumbersToRead =
        readablePendingRuns.flatMap(_.span.chunkNumbers).distinct.filterNot(chunks.contains).sorted
      for {
        newChunks <- arrays.readChunks[Long](meshMetadataArray, chunkNumbersToRead, rank = 2)
        allChunks = chunks ++ newChunks
        runsOrSpans = readablePendingRuns.map(pendingRun =>
          pendingRun -> runAround(layout, allChunks, pendingRun.span, pendingRun.seedIndex, pendingRun.level)
        )
        newRuns = runsOrSpans.collect { case (_, Right(run)) => run }
        stillPendingRuns = runsOrSpans.collect { case (pendingRun, Left(span)) => pendingRun.copy(span = span) }
        allChunksAndRuns <- readPendingRuns(
          meshMetadataArray,
          layout,
          maxChunks,
          stillPendingRuns,
          allChunks,
          runs ++ newRuns
        )
      } yield allChunksAndRuns
    }
  }

  private def openSegmentMeshMetadata(meshFileKey: MeshFileKey)(using
      ec: ExecutionContext,
      tc: TokenContext
  ): Fox[DatasetArray] =
    arrays.openTable(meshFileKey, keySegmentMeshMetadata, meshMetadataColumns)

  private def maxSegmentLevelPerChunk(meshFileKey: MeshFileKey)(using
      ec: ExecutionContext,
      tc: TokenContext
  ): Fox[Array[Byte]] =
    maxSegmentLevelPerChunkCache.getOrLoad(meshFileKey, readMaxSegmentLevelPerChunk)

  private def readMaxSegmentLevelPerChunk(
      meshFileKey: MeshFileKey
  )(using ec: ExecutionContext, tc: TokenContext): Fox[Array[Byte]] =
    for {
      maxLevelsArray <- arrays.open(meshFileKey, keyMaxSegmentLevelPerChunk)
      maxLevelsLength <- arrays.length(maxLevelsArray)
      maxLevelsMultiArray <- maxLevelsArray.readAsMultiArray(offset = 0L, shape = Math.toIntExact(maxLevelsLength))
      maxLevels = maxLevelsMultiArray.get1DJavaArray(ucar.ma2.DataType.BYTE).asInstanceOf[Array[Byte]]
    } yield maxLevels

  /* For each sorted segment id, the chunk of the leaves it falls into, or -1 if it is smaller than all segment ids.
   * inner_nodes_0 is the root, which fits into one chunk. With n inner node layers, inner_nodes_{n-1}[c] is the first
   * segment id of chunk c of the leaves and inner_nodes_l[d] the first entry of chunk d of inner_nodes_{l+1}.
   */
  private def locateLeafChunks(meshFileKey: MeshFileKey, nInnerNodeLayers: Int, sortedSegmentIds: Array[Long])(using
      ec: ExecutionContext,
      tc: TokenContext
  ): Fox[Array[Long]] =
    Fox.foldLeft((0 until nInnerNodeLayers).iterator, sortedSegmentIds.map(_ => 0L)) { (upperLayerPositions, layer) =>
      descendInnerNodeLayer(meshFileKey, layer, upperLayerPositions, sortedSegmentIds)
    }

  // Positions in inner node layer l-1 are chunk numbers of inner node layer l; the root is chunk 0 of layer 0.
  private def descendInnerNodeLayer(
      meshFileKey: MeshFileKey,
      layer: Int,
      upperLayerPositions: Array[Long],
      sortedSegmentIds: Array[Long]
  )(using ec: ExecutionContext, tc: TokenContext): Fox[Array[Long]] =
    for {
      innerNodesArray <- arrays.open(meshFileKey, keyInnerNodes(layer))
      layerLength <- arrays.length(innerNodesArray)
      entriesPerChunk = innerNodesArray.chunkShape(0).toLong
      chunkNumbers = upperLayerPositions.filter(_ >= 0).distinct.sorted.toSeq
      entriesByChunk <- arrays.readChunks[Long](innerNodesArray, chunkNumbers)
      positions = positionsInInnerNodeLayer(
        entriesByChunk,
        entriesPerChunk,
        layerLength,
        upperLayerPositions,
        sortedSegmentIds
      )
    } yield positions

  def clearCache(dataSourceId: DataSourceId, layerNameOpt: Option[String]): Int =
    maxSegmentLevelPerChunkCache.clear { meshFileKey =>
      meshFileKey.dataSourceId == dataSourceId && layerNameOpt.forall(meshFileKey.layerName == _)
    }
}

object ZarrMeshFileBTreeService {

  case class SegmentMeshMetadata(segmentId: Long, meshOffset: Long, manifestOffset: Long, manifestLength: Long)

  /* segment_mesh_metadata and the leaves are 2-d arrays with one row per segment, chunked along the rows only, so that
   * each chunk holds whole rows. A chunk is read as a flat array of its values in C order, in which column c of row r
   * of the chunk is at r * width + c.
   */
  // Columns of segment_mesh_metadata.
  private val meshMetadataSegmentId = 0
  private val meshMetadataMeshOffset = 1
  private val meshMetadataManifestOffset = 2
  private val meshMetadataManifestLength = 3
  private val meshMetadataLevel = 4
  private val meshMetadataColumns = 5
  // Columns of the leaves; leafSegmentId is the first, as lastIndexLessOrEqual expects.
  private val leafSegmentMeshMetadataIndex = 1
  private val leafColumns = 2

  // Seeds per round when looking up an agglomerate as runs: an unedited agglomerate is one run, the second
  // round finds the parts of agglomerates of editable mappings.
  private val seedCountsPerRound: List[Int] = List(1, 8)

  private val unsignedOrdering: Ordering[Long] =
    Ordering.fromLessThan((a, b) => java.lang.Long.compareUnsigned(a, b) < 0)

  // Chunks [first, last] of the segment mesh metadata.
  case class ChunkSpan(first: Long, last: Long) {
    def length: Long = last - first + 1
    def chunkNumbers: Seq[Long] = first to last
  }

  // Indices [start, end) of the segment mesh metadata.
  case class Run(start: Long, end: Long) {
    def indices: Seq[Long] = start until end
  }

  // A run of a seed at a level that continues into chunks of the span that have not been read yet.
  private case class PendingRun(seedIndex: Long, level: Int, span: ChunkSpan)

  /* The most chunks of segment mesh metadata a run may span to be read: as many as a run of the requested segments can
   * span, or the chunk of the seed and its neighbors, which are read anyway.
   */
  private def maxRunChunks(requestedCount: Int, segmentsPerChunk: Long): Long =
    Math.max(3L, (requestedCount + segmentsPerChunk - 1) / segmentsPerChunk + 1)

  // At most count segment ids, evenly spaced in unsigned order.
  def evenlySpaced(segmentIds: Set[Long], count: Int): Seq[Long] = {
    val sorted = segmentIds.toArray.sorted(using unsignedOrdering)
    if (sorted.length <= count) sorted.toSeq
    else (0 until count).map(i => sorted((i.toLong * sorted.length / count).toInt))
  }

  private def segmentMeshMetadataAt(
      chunks: Map[Long, Array[Long]],
      segmentsPerChunk: Long,
      width: Int,
      index: Long
  ): SegmentMeshMetadata = {
    val chunk = chunks(index / segmentsPerChunk)
    val rowStart = Math.toIntExact(index % segmentsPerChunk) * width
    SegmentMeshMetadata(
      chunk(rowStart + meshMetadataSegmentId),
      chunk(rowStart + meshMetadataMeshOffset),
      chunk(rowStart + meshMetadataManifestOffset),
      chunk(rowStart + meshMetadataManifestLength)
    )
  }

  /* The segment mesh metadata: chunks of segmentsPerChunk rows of width columns, nSegments rows in all, and the maximum
   * segment level of each chunk. A segment whose level is greater than a mapping's level starts a run of that mapping,
   * so a chunk whose maximum segment level is at most the mapping's level lies within one run.
   */
  case class MeshMetadataLayout(
      maxSegmentLevelPerChunk: Array[Byte],
      segmentsPerChunk: Long,
      width: Int,
      nSegments: Long
  ) {
    private def lastChunk: Long = maxSegmentLevelPerChunk.length - 1L

    private def hasRunStart(chunk: Long, level: Int): Boolean =
      (maxSegmentLevelPerChunk(Math.toIntExact(chunk)) & 0xff) > level

    def levelAt(chunks: Map[Long, Array[Long]], index: Long): Long =
      chunks(index / segmentsPerChunk)(Math.toIntExact(index % segmentsPerChunk) * width + meshMetadataLevel)

    // The chunk of index and its neighbors.
    def chunksAround(index: Long): ChunkSpan = {
      val chunk = index / segmentsPerChunk
      ChunkSpan(Math.max(chunk - 1, 0), Math.min(chunk + 1, lastChunk))
    }

    // The nearest chunk before chunk that contains a run start at level, or 0.
    def runStartChunkBefore(chunk: Long, level: Int): Long = {
      var c = Math.max(chunk - 1, 0)
      while (c > 0 && !hasRunStart(c, level)) c -= 1
      c
    }

    // The nearest chunk after chunk that contains a run start at level, or the last chunk.
    def runStartChunkAfter(chunk: Long, level: Int): Long = {
      var c = Math.min(chunk + 1, lastChunk)
      while (c < lastChunk && !hasRunStart(c, level)) c += 1
      c
    }
  }

  /** The run around seedIndex of the mapping at level as Right if the loaded chunks contain all of it. Otherwise the
    * chunks the run spans as Left: where it continues past the loaded chunks, it does so up to the nearest chunk with a
    * run start.
    */
  def runAround(
      layout: MeshMetadataLayout,
      chunks: Map[Long, Array[Long]],
      loaded: ChunkSpan,
      seedIndex: Long,
      level: Int
  ): Either[ChunkSpan, Run] = {
    val segmentsPerChunk = layout.segmentsPerChunk
    def levelAt(index: Long): Long = layout.levelAt(chunks, index)
    var start = seedIndex
    while (start > loaded.first * segmentsPerChunk && levelAt(start) <= level) start -= 1
    var end = seedIndex + 1
    val upperBound = Math.min((loaded.last + 1) * segmentsPerChunk, layout.nSegments)
    while (end < upperBound && levelAt(end) <= level) end += 1
    val startFound = start == 0 || levelAt(start) > level
    val endFound = end < upperBound || end == layout.nSegments
    if (startFound && endFound) Right(Run(start, end))
    else {
      val firstChunk = if (startFound) start / segmentsPerChunk else layout.runStartChunkBefore(loaded.first, level)
      val lastChunk = if (endFound) (end - 1) / segmentsPerChunk else layout.runStartChunkAfter(loaded.last, level)
      Left(ChunkSpan(firstChunk, lastChunk))
    }
  }

  /** The coarsest of the nLevels merge-tree order mappings whose run around seedIndex spans at most maxChunks chunks,
    * with runAround of it in the loaded chunks. The runs of coarser mappings contain those of finer ones. So the run of
    * the mapping the requested segments are an agglomerate of fits, and a coarser one only adds segments that are
    * dropped later. Parts of agglomerates of other mappings are found in finer runs.
    */
  def chooseRunLevel(
      layout: MeshMetadataLayout,
      chunks: Map[Long, Array[Long]],
      loaded: ChunkSpan,
      seedIndex: Long,
      nLevels: Int,
      maxChunks: Long
  ): Option[(Int, Either[ChunkSpan, Run])] =
    (nLevels - 1 to 0 by -1).iterator.map(level => level -> runAround(layout, chunks, loaded, seedIndex, level)).find {
      case (_, Right(_))   => true
      case (_, Left(span)) => span.length <= maxChunks
    }

  /* Index of the last of the first `length` sorted values at most segmentId (unsigned), -1 if there is none. Value i is
   * at sortedValues(i * stride), e.g. the first column of a C-ordered table with stride columns.
   */
  def lastIndexLessOrEqual(sortedValues: Array[Long], stride: Int, length: Int, segmentId: Long): Int = {
    var low = 0
    var high = length
    while (low < high) {
      val middle = (low + high) >>> 1
      if (java.lang.Long.compareUnsigned(sortedValues(middle * stride), segmentId) <= 0) low = middle + 1
      else high = middle
    }
    low - 1
  }

  /* For each sorted segment id, its position in an inner node layer, i.e. the index of the last entry at most the
   * segment id, given the chunk of the layer it falls into. -1 if the chunk is -1 or the segment id is smaller than
   * all entries.
   */
  def positionsInInnerNodeLayer(
      entriesByChunk: Map[Long, Array[Long]],
      entriesPerChunk: Long,
      layerLength: Long,
      chunkNumbers: Array[Long],
      sortedSegmentIds: Array[Long]
  ): Array[Long] =
    chunkNumbers.zip(sortedSegmentIds).map { case (chunkNumber, segmentId) =>
      if (chunkNumber < 0) -1L
      else {
        val chunkStart = chunkNumber * entriesPerChunk
        val validEntries = Math.toIntExact(Math.min(entriesPerChunk, layerLength - chunkStart))
        val indexInChunk = lastIndexLessOrEqual(entriesByChunk(chunkNumber), 1, validEntries, segmentId)
        if (indexInChunk < 0) -1L else chunkStart + indexInChunk
      }
    }

  // Index of segmentId among the first validLeaves leaves of a chunk, which are sorted by segment id, -1 if absent.
  def indexOfLeaf(leaves: Array[Long], leafWidth: Int, validLeaves: Int, segmentId: Long): Int = {
    val index = lastIndexLessOrEqual(leaves, leafWidth, validLeaves, segmentId)
    if (index >= 0 && leaves(index * leafWidth) == segmentId) index else -1
  }

  // The segment mesh metadata index of segmentId in a chunk of the leaves, None if it is absent.
  private def segmentMeshMetadataIndexInLeaves(
      leaves: Array[Long],
      leafWidth: Int,
      validLeaves: Int,
      segmentId: Long
  ): Option[Long] = {
    val leafIndex = indexOfLeaf(leaves, leafWidth, validLeaves, segmentId)
    Option.when(leafIndex >= 0)(leaves(leafIndex * leafWidth + leafSegmentMeshMetadataIndex))
  }
}
