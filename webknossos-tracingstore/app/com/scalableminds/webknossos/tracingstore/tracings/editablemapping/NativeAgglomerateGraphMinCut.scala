package com.scalableminds.webknossos.tracingstore.tracings.editablemapping

import com.scalableminds.webknossos.datastore.helpers.NativeLibrary

class NativeAgglomerateGraphMinCut {
  NativeLibrary.ensureLoaded()

  /** The edges of the minimum cut that separates the segments of partition1 from those of partition2, as a flat array
    * of (source, target) pairs, each with the segment on the side of partition1 first. Edge k connects edgeSources(k)
    * and edgeTargets(k), with affinities(k) as its capacity. The partitions must be non-empty and disjoint. Throws for
    * duplicate edges, self-loops and unknown segments. Implemented in webknossos-native/src/min_cut.rs.
    */
  @native def minCut(
      segments: Array[Long],
      edgeSources: Array[Long],
      edgeTargets: Array[Long],
      affinities: Array[Float],
      partition1: Array[Long],
      partition2: Array[Long]
  ): Array[Long]
}
