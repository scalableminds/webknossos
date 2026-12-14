package backend

import com.scalableminds.webknossos.tracingstore.tracings.editablemapping.NativeAgglomerateGraphMinCut
import org.jgrapht.alg.flow.PushRelabelMFImpl
import org.jgrapht.graph.{DefaultWeightedEdge, SimpleWeightedGraph}
import org.scalatest.wordspec.AnyWordSpec

import scala.jdk.CollectionConverters.*
import scala.util.Random

// Exercises the JNI glue of the native min-cut (symbol name, argument order, result, errors) and compares it with
// JGraphT's push-relabel, which the tracingstore used before. The algorithm itself is covered by the Rust tests in
// webknossos-native/src/min_cut/tests.rs.
class NativeAgglomerateGraphMinCutTestSuite extends AnyWordSpec {

  private val nativeMinCut = new NativeAgglomerateGraphMinCut()

  private case class Graph(segments: Array[Long], edges: Array[(Long, Long)], affinities: Array[Float])

  private def nativeCut(graph: Graph, partition1: Seq[Long], partition2: Seq[Long]): Set[(Long, Long)] =
    nativeMinCut
      .minCut(
        graph.segments,
        graph.edges.map(_._1),
        graph.edges.map(_._2),
        graph.affinities,
        partition1.toArray,
        partition2.toArray
      )
      .grouped(2)
      .map(pair => (pair(0), pair(1)))
      .toSet

  // The former implementation in EditableMappingService.minCut.
  private def jgraphtCut(graph: Graph, partition1: Seq[Long], partition2: Seq[Long]): Set[(Long, Long)] = {
    val g = new SimpleWeightedGraph[Long, DefaultWeightedEdge](classOf[DefaultWeightedEdge])
    graph.segments.foreach(g.addVertex(_))
    graph.edges.zip(graph.affinities).foreach { case ((source, target), affinity) =>
      g.setEdgeWeight(g.addEdge(source, target), affinity)
    }
    val (root1, root2) = (Long.MinValue, Long.MinValue + 1)
    g.addVertex(root1)
    g.addVertex(root2)
    partition1.foreach(segment => g.setEdgeWeight(g.addEdge(root1, segment), Double.MaxValue))
    partition2.foreach(segment => g.setEdgeWeight(g.addEdge(root2, segment), Double.MaxValue))
    val minCut = new PushRelabelMFImpl(g)
    minCut.calculateMinCut(root1, root2)
    val sourcePartition = minCut.getSourcePartition
    minCut.getCutEdges.asScala.map { edge =>
      val (source, target) = (g.getEdgeSource(edge), g.getEdgeTarget(edge))
      if (sourcePartition.contains(source)) (source, target) else (target, source)
    }.toSet
  }

  // A random graph like an agglomerate: a spanning tree plus extra edges, with large segment ids.
  private def randomGraph(random: Random, segmentCount: Int, extraEdges: Int, integerAffinities: Boolean): Graph = {
    val segments = Array.fill(segmentCount)(random.nextLong()).distinct
    val pairs = scala.collection.mutable.LinkedHashSet[(Int, Int)]()
    for (k <- 1 until segments.length) pairs += ((random.nextInt(k), k))
    for (_ <- 0 until extraEdges) {
      val (a, b) = (random.nextInt(segments.length), random.nextInt(segments.length))
      if (a != b && !pairs.contains((a, b)) && !pairs.contains((b, a))) pairs += ((a, b))
    }
    val edges = pairs.toArray.map { case (a, b) => (segments(a), segments(b)) }
    val affinities =
      Array.fill(edges.length)(if (integerAffinities) random.nextInt(8).toFloat else random.nextFloat() * 255)
    Graph(segments, edges, affinities)
  }

  private def randomPartitions(random: Random, graph: Graph, maxSize: Int): (Seq[Long], Seq[Long]) = {
    val shuffled = random.shuffle(graph.segments.toSeq)
    // Both partitions must be non-empty, as EditableMappingService ensures.
    val size1 = 1 + random.nextInt(maxSize.min(shuffled.length - 1))
    val size2 = 1 + random.nextInt(maxSize.min(shuffled.length - size1))
    (shuffled.take(size1), shuffled.slice(size1, size1 + size2))
  }

  "NativeAgglomerateGraphMinCut" should {
    "cut the weakest edge of a path, oriented from the first partition" in {
      val graph = Graph(Array(1L, 2L, 3L, 4L), Array((1L, 2L), (2L, 3L), (3L, 4L)), Array(5f, 1f, 5f))
      assert(nativeCut(graph, Seq(1L), Seq(4L)) == Set((2L, 3L)))
      assert(nativeCut(graph, Seq(4L), Seq(1L)) == Set((3L, 2L)))
    }

    "throw for a duplicate edge" in {
      val graph = Graph(Array(1L, 2L), Array((1L, 2L), (2L, 1L)), Array(1f, 1f))
      val exception = intercept[RuntimeException](nativeCut(graph, Seq(1L), Seq(2L)))
      assert(exception.getMessage.contains("Duplicate edge between segments 1 and 2"))
    }

    "throw for a partition segment that is not in the graph" in {
      val graph = Graph(Array(1L, 2L), Array((1L, 2L)), Array(1f))
      val exception = intercept[RuntimeException](nativeCut(graph, Seq(1L), Seq(3L)))
      assert(exception.getMessage.contains("Partition segment 3"))
    }

    "find the same cut as JGraphT on random graphs with integer affinities" in {
      val random = new Random(42)
      for (_ <- 0 until 300) {
        val graph = randomGraph(random, 2 + random.nextInt(60), random.nextInt(80), integerAffinities = true)
        val (partition1, partition2) = randomPartitions(random, graph, maxSize = 3)
        assert(nativeCut(graph, partition1, partition2) == jgraphtCut(graph, partition1, partition2))
      }
    }

    "find the same cut as JGraphT on larger random graphs with fractional affinities" in {
      val random = new Random(7)
      for (_ <- 0 until 20) {
        val graph = randomGraph(random, 2000, 1000, integerAffinities = false)
        val (partition1, partition2) = randomPartitions(random, graph, maxSize = 5)
        assert(nativeCut(graph, partition1, partition2) == jgraphtCut(graph, partition1, partition2))
      }
    }
  }
}
