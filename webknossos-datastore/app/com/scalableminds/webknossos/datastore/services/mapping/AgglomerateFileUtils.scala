package com.scalableminds.webknossos.datastore.services.mapping

import scala.reflect.ClassTag

trait AgglomerateFileUtils {

  protected val keySegmentToAgglomerate = "segment_to_agglomerate"
  protected val keyAgglomerateToSegmentsOffsets = "agglomerate_to_segments_offsets"
  protected val keyAgglomerateToSegments = "agglomerate_to_segments"
  protected val keyAgglomerateToPositions = "agglomerate_to_positions"
  protected val keyAgglomerateToEdges = "agglomerate_to_edges"
  protected val keyAgglomerateToEdgesOffsets = "agglomerate_to_edges_offsets"
  protected val keyAgglomerateToAffinities = "agglomerate_to_affinities"

  // Like Array.tabulate, but without boxing every index, which matters for agglomerates with millions of segments
  protected inline def tabulateUnboxed[T: ClassTag](length: Int)(inline f: Int => T): Array[T] = {
    val result = new Array[T](length)
    var i = 0
    while (i < length) {
      result(i) = f(i)
      i += 1
    }
    result
  }

}
