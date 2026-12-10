package com.scalableminds.webknossos.tracingstore.tracings.editablemapping

import com.scalableminds.webknossos.datastore.AgglomerateGraph.{AgglomerateEdge, AgglomerateGraph}
import com.scalableminds.webknossos.datastore.geometry.Vec3IntProto

import scala.collection.immutable.ArraySeq

/*
 * Splits an agglomerate graph by removing the edge between two segments (in either direction, all copies of it).
 * The first graph contains the connected component of segmentId1, the second graph everything else (all other
 * components, should the graph already have been disconnected). If the removed edge was not a bridge of a connected
 * graph, the second graph is empty. If the graph has no such edge, it is returned unchanged.
 * Segments, positions, edges and affinities keep their original order. A segment id that is listed twice is one node,
 * so both of its entries end up in the same graph.
 *
 * Otherwise, the graph must be consistent: one position per segment, one affinity per edge, and only edges between
 * listed segments. An inconsistent graph is rejected with an IllegalArgumentException instead of being split.
 *
 * Agglomerates can have millions of segments, so the graph is processed on primitive arrays: segment ids are mapped to
 * dense indices, the remaining edges form an adjacency list in CSR layout, and a BFS finds the component.
 */
object AgglomerateGraphSplitter {

  def split(graph: AgglomerateGraph, segmentId1: Long, segmentId2: Long): (AgglomerateGraph, AgglomerateGraph) = {
    def isRemovedEdge(edge: AgglomerateEdge): Boolean =
      (edge.source == segmentId1 && edge.target == segmentId2) ||
        (edge.source == segmentId2 && edge.target == segmentId1)

    if (!graph.edges.exists(isRemovedEdge)) {
      (graph, emptyAgglomerateGraph)
    } else {
      val segmentCount = graph.segments.length
      val edgeCount = graph.edges.length
      if (graph.positions.length != segmentCount)
        throw new IllegalArgumentException(
          s"Agglomerate graph has ${graph.positions.length} positions for $segmentCount segments"
        )
      if (graph.affinities.length != edgeCount)
        throw new IllegalArgumentException(
          s"Agglomerate graph has ${graph.affinities.length} affinities for $edgeCount edges"
        )

      val indexBySegmentId = new LongToIndexMap(segmentCount)
      // Node index of each segment, in the order of graph.segments. Duplicate segment ids share a node.
      val segmentNodeIndices = new Array[Int](segmentCount)
      val segmentIterator = graph.segments.iterator
      var segmentIndex = 0
      while (segmentIndex < segmentCount) {
        segmentNodeIndices(segmentIndex) = indexBySegmentId.getOrInsert(segmentIterator.next())
        segmentIndex += 1
      }

      def nodeIndex(segmentId: Long): Int = {
        val index = indexBySegmentId.get(segmentId)
        if (index < 0)
          throw new IllegalArgumentException(
            s"Agglomerate graph has an edge to segment $segmentId, which it does not list"
          )
        index
      }

      // Endpoint indices of the remaining edges, -1 for the removed ones
      val sourceIndices = new Array[Int](edgeCount)
      val targetIndices = new Array[Int](edgeCount)
      val edgeIterator = graph.edges.iterator
      var edgeIndex = 0
      while (edgeIndex < edgeCount) {
        val edge = edgeIterator.next()
        if (isRemovedEdge(edge)) {
          sourceIndices(edgeIndex) = -1
          targetIndices(edgeIndex) = -1
        } else {
          sourceIndices(edgeIndex) = nodeIndex(edge.source)
          targetIndices(edgeIndex) = nodeIndex(edge.target)
        }
        edgeIndex += 1
      }
      // segmentId1 is an endpoint of a removed edge, so it is listed if the edge check above did not fail
      val startNodeIndex = nodeIndex(segmentId1)

      val isInComponent1 = connectedComponent(indexBySegmentId.size, sourceIndices, targetIndices, startNodeIndex)

      // Both endpoints of a remaining edge are in the same component, so checking the source suffices
      val graph1 = subgraph(
        graph,
        segmentIndex => isInComponent1(segmentNodeIndices(segmentIndex)),
        edgeIndex => sourceIndices(edgeIndex) >= 0 && isInComponent1(sourceIndices(edgeIndex))
      )
      val graph2 = subgraph(
        graph,
        segmentIndex => !isInComponent1(segmentNodeIndices(segmentIndex)),
        edgeIndex => sourceIndices(edgeIndex) >= 0 && !isInComponent1(sourceIndices(edgeIndex))
      )
      (graph1, graph2)
    }
  }

  private def emptyAgglomerateGraph = AgglomerateGraph(Seq(), Seq(), Seq(), Seq())

  // The selected segments (with their positions) and edges (with their affinities), in their original order. The
  // arrays are sized exactly, so that no growing buffers are needed. The copy loops stop after the last selected
  // element, so nothing is iterated for an empty side.
  private def subgraph(
      graph: AgglomerateGraph,
      isSegmentSelected: Int => Boolean,
      isEdgeSelected: Int => Boolean
  ): AgglomerateGraph = {
    val selectedSegmentCount = countSelected(graph.segments.length, isSegmentSelected)
    val segments = new Array[Long](selectedSegmentCount)
    val positions = new Array[Vec3IntProto](selectedSegmentCount)
    val segmentIterator = graph.segments.iterator
    val positionIterator = graph.positions.iterator
    var selected = 0
    var segmentIndex = 0
    while (selected < selectedSegmentCount) {
      val segmentId = segmentIterator.next()
      val position = positionIterator.next()
      if (isSegmentSelected(segmentIndex)) {
        segments(selected) = segmentId
        positions(selected) = position
        selected += 1
      }
      segmentIndex += 1
    }

    val selectedEdgeCount = countSelected(graph.edges.length, isEdgeSelected)
    val edges = new Array[AgglomerateEdge](selectedEdgeCount)
    val affinities = new Array[Float](selectedEdgeCount)
    val edgeIterator = graph.edges.iterator
    val affinityIterator = graph.affinities.iterator
    selected = 0
    var edgeIndex = 0
    while (selected < selectedEdgeCount) {
      val edge = edgeIterator.next()
      val affinity = affinityIterator.next()
      if (isEdgeSelected(edgeIndex)) {
        edges(selected) = edge
        affinities(selected) = affinity
        selected += 1
      }
      edgeIndex += 1
    }

    AgglomerateGraph(
      segments = ArraySeq.unsafeWrapArray(segments),
      edges = ArraySeq.unsafeWrapArray(edges),
      positions = ArraySeq.unsafeWrapArray(positions),
      affinities = ArraySeq.unsafeWrapArray(affinities)
    )
  }

  private def countSelected(count: Int, isSelected: Int => Boolean): Int = {
    var selectedCount = 0
    var index = 0
    while (index < count) {
      if (isSelected(index)) selectedCount += 1
      index += 1
    }
    selectedCount
  }

  // BFS over the edges with a source index >= 0, returns whether each node is reachable from the start node
  private def connectedComponent(
      nodeCount: Int,
      sourceIndices: Array[Int],
      targetIndices: Array[Int],
      startNodeIndex: Int
  ): Array[Boolean] = {
    // CSR adjacency: the neighbors of node i are adjacentNodes(neighborsStart(i) until neighborsStart(i + 1))
    val neighborsStart = new Array[Int](nodeCount + 1)
    var edgeIndex = 0
    while (edgeIndex < sourceIndices.length) {
      val sourceIndex = sourceIndices(edgeIndex)
      if (sourceIndex >= 0) {
        neighborsStart(sourceIndex + 1) += 1
        neighborsStart(targetIndices(edgeIndex) + 1) += 1
      }
      edgeIndex += 1
    }
    var nodeIndex = 0
    while (nodeIndex < nodeCount) {
      neighborsStart(nodeIndex + 1) += neighborsStart(nodeIndex)
      nodeIndex += 1
    }
    val adjacentNodes = new Array[Int](neighborsStart(nodeCount))
    val nextNeighborSlot = java.util.Arrays.copyOf(neighborsStart, nodeCount)
    edgeIndex = 0
    while (edgeIndex < sourceIndices.length) {
      val sourceIndex = sourceIndices(edgeIndex)
      if (sourceIndex >= 0) {
        val targetIndex = targetIndices(edgeIndex)
        adjacentNodes(nextNeighborSlot(sourceIndex)) = targetIndex
        nextNeighborSlot(sourceIndex) += 1
        adjacentNodes(nextNeighborSlot(targetIndex)) = sourceIndex
        nextNeighborSlot(targetIndex) += 1
      }
      edgeIndex += 1
    }

    val visited = new Array[Boolean](nodeCount)
    val queue = new Array[Int](nodeCount)
    var queueHead = 0
    var queueTail = 0
    visited(startNodeIndex) = true
    queue(queueTail) = startNodeIndex
    queueTail += 1
    while (queueHead < queueTail) {
      val node = queue(queueHead)
      queueHead += 1
      var slot = neighborsStart(node)
      val end = neighborsStart(node + 1)
      while (slot < end) {
        val neighbor = adjacentNodes(slot)
        if (!visited(neighbor)) {
          visited(neighbor) = true
          queue(queueTail) = neighbor
          queueTail += 1
        }
        slot += 1
      }
    }
    visited
  }

  // Maps segment ids to dense indices 0, 1, 2, … in insertion order, without boxing. Open addressing, linear probing.
  private class LongToIndexMap(maxSize: Int) {
    // Power of two with a load factor of at most 0.5
    private val capacityLog2 = 32 - Integer.numberOfLeadingZeros(math.max(2, maxSize) * 2 - 1)
    private val mask = (1 << capacityLog2) - 1
    private val keys = new Array[Long](1 << capacityLog2)
    // Index + 1, so that the zero-initialized array marks empty slots and any key is allowed
    private val indicesPlusOne = new Array[Int](1 << capacityLog2)
    var size = 0

    private def slotOf(key: Long): Int = {
      // Fibonacci hashing, the high bits of the product are well mixed
      var slot = ((key * 0x9e3779b97f4a7c15L) >>> (64 - capacityLog2)).toInt
      while (indicesPlusOne(slot) != 0 && keys(slot) != key) slot = (slot + 1) & mask
      slot
    }

    // -1 if absent
    def get(key: Long): Int = indicesPlusOne(slotOf(key)) - 1

    def getOrInsert(key: Long): Int = {
      val slot = slotOf(key)
      if (indicesPlusOne(slot) == 0) {
        if (size >= maxSize) throw new IllegalStateException(s"LongToIndexMap is full ($maxSize entries)")
        keys(slot) = key
        size += 1
        indicesPlusOne(slot) = size
      }
      indicesPlusOne(slot) - 1
    }
  }
}
