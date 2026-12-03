package backend

import com.scalableminds.util.box.{Box, Failure, Full}
import com.scalableminds.webknossos.datastore.services.mesh.{ZarrMeshFileArrays, ZarrMeshFileBTreeService}
import com.scalableminds.webknossos.datastore.services.mesh.ZarrMeshFileBTreeService.{ChunkSpan, Run}
import org.scalatest.wordspec.AsyncWordSpec

class MeshFileSegmentIndexTestSuite extends AsyncWordSpec {

  "ZarrMeshFileBTreeService.lastIndexLessOrEqual" should {
    "find the inner node entry a segment id falls into" in {
      val innerNodes = Array(3L, 10L, 25L, 0L) // the last entry is beyond the valid length
      assert(ZarrMeshFileBTreeService.lastIndexLessOrEqual(innerNodes, 1, 3, 2L) == -1)
      assert(ZarrMeshFileBTreeService.lastIndexLessOrEqual(innerNodes, 1, 3, 3L) == 0)
      assert(ZarrMeshFileBTreeService.lastIndexLessOrEqual(innerNodes, 1, 3, 24L) == 1)
      assert(ZarrMeshFileBTreeService.lastIndexLessOrEqual(innerNodes, 1, 3, 1000L) == 2)
    }

    "compare segment ids as unsigned" in {
      val innerNodes = Array(1L, Long.MaxValue, -2L) // -2L is 2^64 - 2
      assert(ZarrMeshFileBTreeService.lastIndexLessOrEqual(innerNodes, 1, 3, -1L) == 2)
      assert(ZarrMeshFileBTreeService.lastIndexLessOrEqual(innerNodes, 1, 3, Long.MinValue) == 1)
    }
  }

  "ZarrMeshFileBTreeService.positionsInInnerNodeLayer" should {
    "descend through several inner node layers to the leaf chunk of each segment id" in {
      val entriesPerChunk = 4
      val leafSegmentIds = (1L to 100L).map(_ * 10).toArray
      def firstEntriesOfChunks(values: Array[Long]) = values.grouped(entriesPerChunk).map(_.head).toArray
      def chunked(values: Array[Long]): Map[Long, Array[Long]] =
        values
          .grouped(entriesPerChunk)
          .zipWithIndex
          .map { case (chunk, i) => i.toLong -> chunk.padTo(entriesPerChunk, 0L) }
          .toMap
      // Inner node layers, root first; each entry is the first segment id of a chunk of the layer below.
      var innerNodeLayers = List(firstEntriesOfChunks(leafSegmentIds))
      while (innerNodeLayers.head.length > entriesPerChunk)
        innerNodeLayers = firstEntriesOfChunks(innerNodeLayers.head) :: innerNodeLayers
      assert(innerNodeLayers.map(_.length) == List(2, 7, 25))

      val segmentIds = (0L to 1010L).toArray
      val leafChunks = innerNodeLayers.foldLeft(segmentIds.map(_ => 0L)) { (upperLayerPositions, layer) =>
        ZarrMeshFileBTreeService.positionsInInnerNodeLayer(
          chunked(layer),
          entriesPerChunk,
          layer.length,
          upperLayerPositions,
          segmentIds
        )
      }
      val expected = segmentIds.map { segmentId =>
        val index = leafSegmentIds.lastIndexWhere(_ <= segmentId)
        if (index < 0) -1L else (index / entriesPerChunk).toLong
      }
      assert(leafChunks.toSeq == expected.toSeq)
    }
  }

  "ZarrMeshFileBTreeService.indexOfLeaf" should {
    "find leaves in a C-ordered chunk" in {
      val leaves = Array(2L, 0L, 5L, 9L, 7L, 9L, 12L, 20L, 0L, 0L, 0L, 0L)
      assert(ZarrMeshFileBTreeService.indexOfLeaf(leaves, 4, 2, 7L) == 1)
      assert(ZarrMeshFileBTreeService.indexOfLeaf(leaves, 4, 2, 2L) == 0)
      assert(ZarrMeshFileBTreeService.indexOfLeaf(leaves, 4, 2, 3L) == -1)
      assert(ZarrMeshFileBTreeService.indexOfLeaf(leaves, 4, 2, 0L) == -1) // only padding contains 0
    }
  }

  "ZarrMeshFileArrays.copyRange" should {
    "assemble a range across chunks" in {
      val bytesByChunk =
        Map(0L -> Array[Byte](0, 1, 2, 3), 1L -> Array[Byte](4, 5, 6, 7), 2L -> Array[Byte](8, 9, 0, 0))
      assert(ZarrMeshFileArrays.copyRange(bytesByChunk, 4, 2, 10).toSeq == Seq[Byte](2, 3, 4, 5, 6, 7, 8, 9))
      assert(ZarrMeshFileArrays.copyRange(bytesByChunk, 4, 5, 5).isEmpty)
    }
  }

  "ZarrMeshFileArrays.copyRanges" should {
    "fail only the ranges that cover a chunk that could not be read" in {
      val chunkBoxes: Map[Long, Box[Array[Byte]]] =
        Map(0L -> Full(Array[Byte](0, 1, 2, 3)), 1L -> Failure("read error"), 2L -> Full(Array[Byte](8, 9, 0, 0)))
      val ranges = ZarrMeshFileArrays.copyRanges(chunkBoxes, 4, 10, Seq((0L, 2L), (2L, 6L), (6L, 9L), (8L, 10L)))
      assert(
        ranges.map(_.map(_.toSeq)) == Seq(
          Full(Seq[Byte](0, 1)),
          Failure("read error"),
          Failure("read error"),
          Full(Seq[Byte](8, 9))
        )
      )
    }

    "fail ranges outside the array without failing the others" in {
      val chunkBoxes: Map[Long, Box[Array[Byte]]] = Map(0L -> Full(Array[Byte](0, 1, 2, 3)))
      val offset = Long.MaxValue - 1
      val ranges = ZarrMeshFileArrays.copyRanges(
        chunkBoxes,
        4,
        4,
        Seq((0L, 2L), (-1L, 2L), (3L, 1L), (2L, 5L), (offset, offset + 8)) // the last one overflows
      )
      assert(ranges.map(_.isDefined) == Seq(true, false, false, false, false))
    }
  }

  // Segment mesh metadata with the given levels in chunks of 4 segments, of width 5 whose last column is the level.
  private def meshMetadata(
      levels: Array[Long]
  ): (ZarrMeshFileBTreeService.MeshMetadataLayout, Map[Long, Array[Long]]) = {
    val chunks = levels
      .grouped(4)
      .zipWithIndex
      .map { case (chunkLevels, chunk) =>
        chunk.toLong -> chunkLevels.flatMap(level => Array(0L, 0L, 0L, 0L, level)).padTo(20, 0L)
      }
      .toMap
    val maxSegmentLevelPerChunk = levels.grouped(4).map(_.max.toByte).toArray
    (ZarrMeshFileBTreeService.MeshMetadataLayout(maxSegmentLevelPerChunk, 4, 5, levels.length), chunks)
  }

  /* The run of a mapping level around index and the chunk spans read for it, starting with the chunk of index and its
   * neighbors like readAgglomerateRuns.
   */
  private def findRun(levels: Array[Long], index: Long, level: Int): (Run, List[ChunkSpan]) = {
    val (layout, chunks) = meshMetadata(levels)
    def readSpans(span: ChunkSpan, spansRead: List[ChunkSpan]): (Run, List[ChunkSpan]) =
      ZarrMeshFileBTreeService.runAround(layout, chunks, span, index, level) match {
        case Right(run)     => (run, (span :: spansRead).reverse)
        case Left(nextSpan) => readSpans(nextSpan, span :: spansRead)
      }
    readSpans(layout.chunksAround(index), Nil)
  }

  "ZarrMeshFileBTreeService.runAround" should {
    "find the run of a mapping level around an index" in {
      // Runs start at indices 0, 3 and 7 at level 0, at 0 and 7 at level 1 and at 0 at level 2.
      val levels = Array(255L, 0, 0, 1, 0, 0, 0, 2, 0, 0)
      assert(findRun(levels, 1, 0)._1 == Run(0, 3))
      assert(findRun(levels, 5, 0)._1 == Run(3, 7))
      assert(findRun(levels, 8, 0)._1 == Run(7, 10))
      assert(findRun(levels, 5, 1)._1 == Run(0, 7))
      assert(findRun(levels, 9, 2)._1 == Run(0, 10))
    }

    // Runs start at indices 0, 13 and 15, so chunk 3 holds a run of two segments between runs over several chunks.
    val levelsWithLongNeighbors = Array.tabulate(28)(i => if (i == 0) 255L else if (i == 13 || i == 15) 1L else 0L)

    "find a short run between long ones in the chunks around its seed" in
      assert(findRun(levelsWithLongNeighbors, 14, 0) == (Run(13, 15), List(ChunkSpan(2, 4))))

    "read further chunks only once the run continues into them" in {
      assert(findRun(levelsWithLongNeighbors, 12, 0) == (Run(0, 13), List(ChunkSpan(2, 4), ChunkSpan(0, 3))))
      assert(findRun(levelsWithLongNeighbors, 15, 0) == (Run(15, 28), List(ChunkSpan(2, 4), ChunkSpan(3, 6))))
      assert(findRun(levelsWithLongNeighbors, 6, 0) == (Run(0, 13), List(ChunkSpan(0, 2), ChunkSpan(0, 3))))
    }
  }

  "ZarrMeshFileBTreeService.chooseRunLevel" should {
    // Agglomerates [0, 20) and [20, 32) at level 2, which level 1 splits at 6, 14 and 27 and level 0 further at 3, 9,
    // 11, 17, 24 and 30.
    val levels = Array.fill(32)(0L)
    Seq(0, 20).foreach(levels(_) = 255L)
    Seq(6, 14, 27).foreach(levels(_) = 2L)
    Seq(3, 9, 11, 17, 24, 30).foreach(levels(_) = 1L)
    val (layout, chunks) = meshMetadata(levels)
    def choose(seedIndex: Long, maxChunks: Long) =
      ZarrMeshFileBTreeService.chooseRunLevel(
        layout,
        chunks,
        layout.chunksAround(seedIndex),
        seedIndex,
        nLevels = 3,
        maxChunks
      )

    "choose the coarsest level whose run fits" in {
      assert(choose(9, maxChunks = 3).contains((1, Right(Run(6, 14)))))
      assert(choose(9, maxChunks = 6).contains((2, Left(ChunkSpan(0, 5)))))
    }

    "find parts of a coarser agglomerate in finer runs" in
      assert(choose(4, maxChunks = 3).contains((1, Right(Run(0, 6)))))

    "count only the chunks of the run, not those read around its seed" in
      // The run [6, 14) spans chunks 1 to 3, while chunks 0 to 2 were read around index 7.
      assert(choose(7, maxChunks = 3).contains((1, Left(ChunkSpan(1, 3)))))

    "find no run if the finest one is too long" in {
      val (oneRunLayout, oneRunChunks) = meshMetadata(Array.tabulate(32)(i => if (i == 0) 255L else 0L))
      assert(
        ZarrMeshFileBTreeService
          .chooseRunLevel(oneRunLayout, oneRunChunks, ChunkSpan(3, 5), 17, nLevels = 1, maxChunks = 3)
          .isEmpty
      )
    }
  }

  "ZarrMeshFileBTreeService.evenlySpaced" should {
    "pick seeds spread over the segment ids" in {
      assert(ZarrMeshFileBTreeService.evenlySpaced(Set(3L, 1L, 2L), 8) == Seq(1L, 2L, 3L))
      assert(ZarrMeshFileBTreeService.evenlySpaced((0L until 100L).toSet, 4) == Seq(0L, 25L, 50L, 75L))
    }

    "order segment ids as unsigned" in
      assert(ZarrMeshFileBTreeService.evenlySpaced(Set(-1L, 1L), 8) == Seq(1L, -1L))
  }
}
