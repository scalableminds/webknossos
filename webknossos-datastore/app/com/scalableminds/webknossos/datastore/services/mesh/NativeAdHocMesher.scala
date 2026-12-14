package com.scalableminds.webknossos.datastore.services.mesh

import com.scalableminds.util.geometry.{Vec3Float, Vec3Int}
import com.scalableminds.webknossos.datastore.helpers.NativeLibrary

import java.nio.{ByteBuffer, ByteOrder}

/** Where the parts of an [[AdHocMesh]] that belong to the unmapped segments (supervoxels) of an agglomerate are. The
  * vertices of each part are contiguous in the mesh, in the order of the segment ids, and so are its indices.
  *
  * @param segmentIds
  *   the unmapped segments that have a part, ascending as unsigned 64-bit integers
  * @param vertexCounts
  *   the number of vertices of each part
  * @param indexCounts
  *   the number of indices of each part
  */
case class UnmappedSegmentParts(segmentIds: Array[Long], vertexCounts: Array[Int], indexCounts: Array[Int])

object UnmappedSegmentParts {

  /** The bytes of one part in the response body (see [[AdHocMesh.toBytes]]): its segment id as a 64-bit integer, and
    * its vertex count and index count as 32-bit integers.
    */
  val bytesPerPart: Int = 8 + 4 + 4
}

/** An indexed triangle mesh of one segment in a cuboid.
  *
  * @param vertices
  *   three floats per vertex, each vertex once
  * @param indices
  *   three vertex indices per triangle
  * @param neighbors
  *   the faces of the cuboid that contain the segment: front xy (z = 0), front xz (y = 0), front yz (x = 0), back xy,
  *   back xz, back yz
  * @param unmappedSegmentParts
  *   only if the segment is an agglomerate that was meshed per unmapped segment: where the parts of these segments are.
  *   A surface between two of them is part of both.
  */
case class AdHocMesh(
    vertices: Array[Float],
    indices: Array[Int],
    neighbors: List[Int],
    unmappedSegmentParts: Option[UnmappedSegmentParts] = None
) {
  def vertexCount: Int = vertices.length / 3

  /** Three floats per vertex and three vertices per triangle, without shared vertices. */
  def triangleSoup: Array[Float] = {
    val soup = new Array[Float](indices.length * 3)
    indices.indices.foreach { i =>
      System.arraycopy(vertices, indices(i) * 3, soup, i * 3, 3)
    }
    soup
  }

  /** The response body of an ad-hoc mesh request, little-endian: the vertices as floats, followed by the indices as
    * unsigned 16-bit integers if there are at most 65535 vertices, else as 32-bit integers. Not 65536, because WebGL 2
    * treats the 16-bit index 65535 as primitive restart. If there are [[unmappedSegmentParts]], they follow: their
    * segment ids as 64-bit integers, then their vertex counts and their index counts as 32-bit integers.
    */
  def toBytes: Array[Byte] = {
    val indexBytes = if (vertexCount <= AdHocMesh.maxVertexCountForShortIndices) 2 else 4
    val partBytes = unmappedSegmentParts.fold(0)(_.segmentIds.length * UnmappedSegmentParts.bytesPerPart)
    val buffer =
      ByteBuffer.allocate(vertices.length * 4 + indices.length * indexBytes + partBytes).order(ByteOrder.LITTLE_ENDIAN)
    buffer.asFloatBuffer().put(vertices)
    buffer.position(vertices.length * 4)
    if (indexBytes == 2) indices.foreach(index => buffer.putShort(index.toShort))
    else {
      buffer.asIntBuffer().put(indices)
      buffer.position(buffer.position() + indices.length * 4)
    }
    unmappedSegmentParts.foreach { parts =>
      parts.segmentIds.foreach(buffer.putLong)
      parts.vertexCounts.foreach(buffer.putInt)
      parts.indexCounts.foreach(buffer.putInt)
    }
    buffer.array()
  }

  /** The headers of a response with the body [[toBytes]]: the neighbors (see [[neighbors]]) and the vertex count, which
    * locates the indices. If there are [[unmappedSegmentParts]], also their number, which locates their counts.
    */
  def responseHeaders: List[(String, String)] = {
    val headers = List(
      "NEIGHBORS" -> neighbors.mkString("[", ", ", "]"),
      "Vertex-Count" -> vertexCount.toString
    ) ++ unmappedSegmentParts.map(parts => "Unmapped-Segment-Count" -> parts.segmentIds.length.toString)
    headers :+ ("Access-Control-Expose-Headers" -> headers.map(_._1).mkString(", "))
  }
}

object AdHocMesh {
  val maxVertexCountForShortIndices: Int = 65535
}

class NativeAdHocMesher {
  NativeLibrary.ensureLoaded()

  /** Meshes the voxels of one segment in a cuboid with marching cubes (webknossos-native/src/ad_hoc_mesh.rs).
    *
    * @param data
    *   the cuboid as little-endian elements, x fastest
    * @param segmentId
    *   compared with the raw bits of each element, so only its low bytesPerElement bytes matter
    * @param neighborsOut
    *   receives in its only element the faces of the cuboid that contain the segment, as a bit mask (see
    *   [[neighborFaces]])
    * @param indicesOut
    *   receives in its only element the vertex indices, three per triangle
    * @return
    *   three floats per vertex, each vertex once: (voxel + edge midpoint + offset) * scale
    */
  @native def adHocMesh(
      data: Array[Byte],
      bytesPerElement: Int,
      dimensions: Array[Int],
      segmentId: Long,
      offset: Array[Float],
      scale: Array[Float],
      neighborsOut: Array[Int],
      indicesOut: Array[Array[Int]]
  ): Array[Float]

  def mesh(
      data: Array[Byte],
      bytesPerElement: Int,
      dimensions: Vec3Int,
      segmentId: Long,
      offset: Vec3Float,
      scale: Vec3Float
  ): AdHocMesh = {
    val neighborsOut = new Array[Int](1)
    val indicesOut = new Array[Array[Int]](1)
    val vertices = adHocMesh(
      data,
      bytesPerElement,
      Array(dimensions.x, dimensions.y, dimensions.z),
      segmentId,
      Array(offset.x, offset.y, offset.z),
      Array(scale.x, scale.y, scale.z),
      neighborsOut,
      indicesOut
    )
    AdHocMesh(vertices, indicesOut(0), neighborFaces(neighborsOut(0)))
  }

  /** Meshes the voxels of several segments in a cuboid, each as if it were the only one, see [[adHocMesh]]. The meshes
    * are concatenated in ascending order of the segment ids as unsigned 64-bit integers. Segments without triangles are
    * left out.
    *
    * @param segmentIds
    *   must differ in their low bytesPerElement bytes
    * @param neighborsOut
    *   receives in its only element the faces of the cuboid that contain any of the segments, as a bit mask
    * @param indicesOut
    *   receives in its only element the vertex indices of all meshes, three per triangle, into the returned vertices
    * @param segmentIdsOut
    *   receives in its only element the segments that have a mesh
    * @param vertexCountsOut
    *   receives in its only element the number of vertices of each of these segments
    * @param indexCountsOut
    *   receives in its only element the number of indices of each of these segments
    * @return
    *   the vertices of all meshes, as in [[adHocMesh]]
    */
  @native def adHocMeshSegments(
      data: Array[Byte],
      bytesPerElement: Int,
      dimensions: Array[Int],
      segmentIds: Array[Long],
      offset: Array[Float],
      scale: Array[Float],
      neighborsOut: Array[Int],
      indicesOut: Array[Array[Int]],
      segmentIdsOut: Array[Array[Long]],
      vertexCountsOut: Array[Array[Int]],
      indexCountsOut: Array[Array[Int]]
  ): Array[Float]

  /** Meshes the unmapped segments of an agglomerate in a cuboid separately, see [[adHocMeshSegments]]. */
  def meshSegments(
      data: Array[Byte],
      bytesPerElement: Int,
      dimensions: Vec3Int,
      unmappedSegmentIds: Seq[Long],
      offset: Vec3Float,
      scale: Vec3Float
  ): AdHocMesh = {
    val neighborsOut = new Array[Int](1)
    val indicesOut = new Array[Array[Int]](1)
    val segmentIdsOut = new Array[Array[Long]](1)
    val vertexCountsOut = new Array[Array[Int]](1)
    val indexCountsOut = new Array[Array[Int]](1)
    val vertices = adHocMeshSegments(
      data,
      bytesPerElement,
      Array(dimensions.x, dimensions.y, dimensions.z),
      unmappedSegmentIds.toArray,
      Array(offset.x, offset.y, offset.z),
      Array(scale.x, scale.y, scale.z),
      neighborsOut,
      indicesOut,
      segmentIdsOut,
      vertexCountsOut,
      indexCountsOut
    )
    val parts = UnmappedSegmentParts(segmentIdsOut(0), vertexCountsOut(0), indexCountsOut(0))
    AdHocMesh(vertices, indicesOut(0), neighborFaces(neighborsOut(0)), Some(parts))
  }

  private def neighborFaces(neighborMask: Int): List[Int] =
    (0 until 6).filter(face => (neighborMask & (1 << face)) != 0).toList
}
