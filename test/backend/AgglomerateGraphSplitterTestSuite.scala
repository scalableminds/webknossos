package backend

import com.scalableminds.webknossos.datastore.AgglomerateGraph.{AgglomerateEdge, AgglomerateGraph}
import com.scalableminds.webknossos.datastore.geometry.Vec3IntProto
import com.scalableminds.webknossos.tracingstore.tracings.editablemapping.AgglomerateGraphSplitter
import org.scalatest.wordspec.AnyWordSpec

import scala.collection.mutable
import scala.util.Random

class AgglomerateGraphSplitterTestSuite extends AnyWordSpec {

  private val emptyGraph = AgglomerateGraph(Seq(), Seq(), Seq(), Seq())

  private def position(segmentId: Long) = Vec3IntProto(segmentId.toInt, 2 * segmentId.toInt, 3 * segmentId.toInt)

  private def graph(segments: Seq[Long], edges: Seq[(Long, Long)]): AgglomerateGraph =
    AgglomerateGraph(
      segments = segments,
      edges = edges.map { case (source, target) => AgglomerateEdge(source, target) },
      positions = segments.map(position),
      affinities = edges.indices.map(_.toFloat)
    )

  private def split(g: AgglomerateGraph, segmentId1: Long, segmentId2: Long): (AgglomerateGraph, AgglomerateGraph) =
    AgglomerateGraphSplitter.split(g, segmentId1, segmentId2)

  private def edgePairs(g: AgglomerateGraph): Seq[(Long, Long)] = g.edges.map(e => (e.source, e.target))

  // A path 1 - 2 - … - n, optionally closed to a cycle
  private def path(n: Int, closed: Boolean = false): AgglomerateGraph = {
    val segments = (1 to n).map(_.toLong)
    val edges = (1 until n).map(i => (i.toLong, i.toLong + 1)) ++ (if (closed) Seq((n.toLong, 1L)) else Seq.empty)
    graph(segments, edges)
  }

  "AgglomerateGraphSplitter" should {
    "split at a bridge, keeping the order of segments, positions, edges and affinities" in {
      val g = path(6)
      val (graph1, graph2) = split(g, 4, 3)
      assert(graph1.segments == Seq(4L, 5L, 6L))
      assert(graph1.positions == graph1.segments.map(position))
      assert(edgePairs(graph1) == Seq((4L, 5L), (5L, 6L)))
      assert(graph1.affinities == Seq(3f, 4f))
      assert(graph2.segments == Seq(1L, 2L, 3L))
      assert(graph2.positions == graph2.segments.map(position))
      assert(edgePairs(graph2) == Seq((1L, 2L), (2L, 3L)))
      assert(graph2.affinities == Seq(0f, 1f))
    }

    "put the component of the first segment into the first graph" in {
      val g = path(6)
      assert(split(g, 3, 4)._1.segments == Seq(1L, 2L, 3L))
      assert(split(g, 4, 3)._1.segments == Seq(4L, 5L, 6L))
    }

    "not split when removing an edge of a cycle, but remove the edge" in {
      val g = path(6, closed = true)
      val (graph1, graph2) = split(g, 3, 4)
      assert(graph1.segments == g.segments)
      assert(graph1.positions == g.positions)
      assert(edgePairs(graph1) == edgePairs(g).filterNot(_ == (3L, 4L)))
      assert(graph1.affinities == g.affinities.filterNot(_ == 2f))
      assert(graph2 == emptyGraph)
    }

    "split off a single segment on either side" in {
      val g = path(6)
      val (leaf1, rest2) = split(g, 6, 5)
      assert(leaf1 == AgglomerateGraph(Seq(6L), Seq(), Seq(position(6)), Seq()))
      assert(rest2.segments == (1 to 5).map(_.toLong))
      val (rest1, leaf2) = split(g, 2, 1)
      assert(rest1.segments == (2 to 6).map(_.toLong))
      assert(leaf2 == AgglomerateGraph(Seq(1L), Seq(), Seq(position(1)), Seq()))
    }

    "split a graph that consists of a single edge" in {
      val (graph1, graph2) = split(graph(Seq(5, 9), Seq((5, 9))), 9, 5)
      assert(graph1 == AgglomerateGraph(Seq(9L), Seq(), Seq(position(9)), Seq()))
      assert(graph2 == AgglomerateGraph(Seq(5L), Seq(), Seq(position(5)), Seq()))
    }

    "keep other components that were already disconnected in the second graph" in {
      val g = graph(Seq(1, 2, 3, 4, 5), Seq((1, 2), (2, 3), (4, 5)))
      val (graph1, graph2) = split(g, 1, 2)
      assert(graph1.segments == Seq(1L))
      assert(graph2.segments == Seq(2L, 3L, 4L, 5L))
      assert(edgePairs(graph2) == Seq((2L, 3L), (4L, 5L)))
    }

    "return the graph unchanged if the edge does not exist" in {
      val g = path(6)
      val (graph1, graph2) = split(g, 1, 3)
      assert(graph1 eq g)
      assert(graph2 == emptyGraph)
      assert(split(g, 1000, 1001)._1 eq g)
      assert(split(g, 2, 2)._1 eq g)
    }

    "remove all copies of the edge, in both directions" in {
      val g = graph(Seq(1, 2, 3), Seq((1, 2), (2, 1), (2, 3), (1, 2)))
      val (graph1, graph2) = split(g, 1, 2)
      assert(graph1.segments == Seq(1L) && graph1.edges.isEmpty)
      assert(graph2.segments == Seq(2L, 3L) && edgePairs(graph2) == Seq((2L, 3L)))
    }

    "keep both entries of a segment that is listed twice on the same side" in {
      val g = graph(Seq(1, 2, 3, 2), Seq((1, 2), (2, 3)))
      val (graph1, graph2) = split(g, 3, 2)
      assert(graph1.segments == Seq(3L))
      assert(graph2.segments == Seq(1L, 2L, 2L))
    }

    "handle segment id 0 and ids beyond the int range" in {
      val ids = Seq(0L, Long.MaxValue, -1L, 1L << 40, Int.MaxValue.toLong + 1)
      val g = graph(ids, ids.zip(ids.tail))
      val (graph1, graph2) = split(g, -1L, 1L << 40)
      assert(graph1.segments == Seq(0L, Long.MaxValue, -1L))
      assert(graph2.segments == Seq(1L << 40, Int.MaxValue.toLong + 1))
    }

    "reject an inconsistent graph instead of splitting it" in {
      val g = path(6)
      val edgeToUnlistedSegment = g.copy(edges = g.edges :+ AgglomerateEdge(6, 99), affinities = g.affinities :+ 1f)
      val edgeFromUnlistedSegment = g.copy(edges = AgglomerateEdge(99, 1) +: g.edges, affinities = 1f +: g.affinities)
      val missingPosition = g.copy(positions = g.positions.tail)
      val missingAffinity = g.copy(affinities = g.affinities.tail)
      for (corrupt <- Seq(edgeToUnlistedSegment, edgeFromUnlistedSegment, missingPosition, missingAffinity)) {
        assertThrows[IllegalArgumentException](split(corrupt, 3, 4))
        assertThrows[IllegalArgumentException](split(corrupt, 4, 3))
      }
    }

    "return an inconsistent graph unchanged if the edge does not exist" in {
      val g = path(6)
      val corrupt = g.copy(edges = g.edges :+ AgglomerateEdge(6, 99), affinities = g.affinities)
      assert(split(corrupt, 1, 3)._1 eq corrupt)
    }

    "split random graphs into the component of the first segment and the rest" in {
      val rnd = new Random(1)
      var actualSplitCount = 0
      var cycleEdgeCount = 0
      for (iteration <- 0 until 3000) {
        val segmentCount = 1 + rnd.nextInt(if (iteration % 10 == 0) 400 else 40)
        val segments = Seq.fill(segmentCount)(rnd.nextLong()).distinct
        def randomSegment() = segments(rnd.nextInt(segments.length))
        val edges =
          if (rnd.nextBoolean()) {
            // A spanning tree with some extra edges, so that many edges are bridges
            val treeEdges = (1 until segments.length).map(i => (segments(i), segments(rnd.nextInt(i))))
            rnd.shuffle(treeEdges ++ Seq.fill(rnd.nextInt(1 + segments.length / 4))((randomSegment(), randomSegment())))
          } else Seq.fill(rnd.nextInt(3 * segments.length))((randomSegment(), randomSegment()))
        val (segmentId1, segmentId2) =
          if (edges.nonEmpty && rnd.nextInt(10) != 0) {
            val (source, target) = edges(rnd.nextInt(edges.length))
            if (rnd.nextBoolean()) (source, target) else (target, source)
          } else (randomSegment(), randomSegment())
        val g0 = graph(segments, edges)
        // Some inputs are given as List, as in other code paths
        val g = if (rnd.nextBoolean()) g0 else g0.copy(segments = g0.segments.toList, edges = g0.edges.toList)
        val context = s"iteration $iteration, split($segmentId1, $segmentId2)"

        val (graph1, graph2) = split(g, segmentId1, segmentId2)
        assertValidSplit(g, segmentId1, segmentId2, graph1, graph2, context)
        if (graph2.segments.nonEmpty) actualSplitCount += 1
        else if (graph1.edges.length < g.edges.length) cycleEdgeCount += 1
      }
      // Make sure that the random graphs cover both actual splits and removed cycle edges
      assert(actualSplitCount > 500, s"only $actualSplitCount actual splits")
      assert(cycleEdgeCount > 500, s"only $cycleEdgeCount removed cycle edges")
    }
  }

  // The properties that define a correct split, checked without computing the expected result independently
  private def assertValidSplit(
      g: AgglomerateGraph,
      segmentId1: Long,
      segmentId2: Long,
      graph1: AgglomerateGraph,
      graph2: AgglomerateGraph,
      context: String
  ): Unit = {
    def isRemovedEdge(e: AgglomerateEdge) =
      (e.source == segmentId1 && e.target == segmentId2) || (e.source == segmentId2 && e.target == segmentId1)
    val segmentsWithPositions = g.segments.zip(g.positions)
    val edgesWithAffinities = g.edges.zip(g.affinities)

    if (!g.edges.exists(isRemovedEdge)) {
      assert(graph1 eq g, context)
      assert(graph2 == emptyGraph, context)
    } else {
      val segments1 = graph1.segments.toSet
      val segments2 = graph2.segments.toSet
      // The segments are partitioned, keeping their order and positions
      assert(segments1.intersect(segments2).isEmpty, context)
      assert(
        graph1.segments.zip(graph1.positions) == segmentsWithPositions.filter { case (s, _) => segments1.contains(s) },
        context
      )
      assert(
        graph2.segments.zip(graph2.positions) == segmentsWithPositions.filter { case (s, _) => !segments1.contains(s) },
        context
      )
      // The removed edges are gone, every other edge stays on the side of its endpoints, in order with its affinity
      val remainingEdges = edgesWithAffinities.filterNot { case (e, _) => isRemovedEdge(e) }
      assert(
        remainingEdges.forall { case (e, _) => segments1.contains(e.source) == segments1.contains(e.target) },
        context
      )
      assert(
        graph1.edges.zip(graph1.affinities) == remainingEdges.filter { case (e, _) => segments1.contains(e.source) },
        context
      )
      assert(
        graph2.edges.zip(graph2.affinities) == remainingEdges.filter { case (e, _) => !segments1.contains(e.source) },
        context
      )
      // graph1 is the connected component of segmentId1 (no remaining edge leaves it, see above)
      assert(segments1.contains(segmentId1), context)
      assert(reachableSegments(graph1, segmentId1) == segments1, context)
      // graph2 is empty exactly if all segments are still connected to segmentId1
      assert(graph2.segments.isEmpty == (segments1 == g.segments.toSet), context)
      assert(graph2.segments.isEmpty == (graph2 == emptyGraph), context)
      // The results must survive a protobuf round trip unchanged
      assert(AgglomerateGraph.parseFrom(graph1.toByteArray) == graph1, context)
      assert(AgglomerateGraph.parseFrom(graph2.toByteArray) == graph2, context)
    }
  }

  private def reachableSegments(g: AgglomerateGraph, start: Long): Set[Long] = {
    val neighbors = mutable.HashMap[Long, List[Long]]().withDefaultValue(Nil)
    g.edges.foreach { e =>
      neighbors(e.source) = e.target :: neighbors(e.source)
      neighbors(e.target) = e.source :: neighbors(e.target)
    }
    val visited = mutable.HashSet(start)
    val queue = mutable.Queue(start)
    while (queue.nonEmpty) neighbors(queue.dequeue()).foreach(n => if (visited.add(n)) queue.enqueue(n))
    visited.toSet
  }
}
