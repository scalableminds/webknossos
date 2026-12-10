package backend

import ch.systemsx.cisd.hdf5.HDF5FactoryProvider
import com.scalableminds.webknossos.datastore.DataStoreConfig
import com.scalableminds.webknossos.datastore.services.{DSChunkCacheService, ManagedS3Service}
import com.scalableminds.webknossos.datastore.services.mapping.{Hdf5AgglomerateService, ZarrAgglomerateService}
import com.scalableminds.webknossos.datastore.storage.DataVaultService
import play.api.{Configuration, Environment}

import java.nio.file.{Files, Path}
import java.nio.{ByteBuffer, ByteOrder}
import scala.concurrent.ExecutionContext

/** Writes agglomerate files (see the AgglomerateAttachment spec in webknossos-libs) for tests and benchmarks. */
object AgglomerateFileFixture {

  /** @param edges
    *   two local segment indices per edge
    * @param positions
    *   x, y, z per segment
    */
  case class FixtureAgglomerate(
      segmentIds: Array[Long],
      edges: Array[Int],
      affinities: Array[Float],
      positions: Array[Int]
  ) {
    def segmentCount: Int = segmentIds.length
    def edgeCount: Int = edges.length / 2
  }

  private lazy val config = new DataStoreConfig(Configuration.load(Environment.simple()))

  // Only local paths are read, so the clients for remote vaults and credentials are not needed.
  def zarrAgglomerateService()(using ec: ExecutionContext): ZarrAgglomerateService = {
    val managedS3Service = new ManagedS3Service(config, null, null)
    val dataVaultService = new DataVaultService(null, config, null, managedS3Service, null)
    new ZarrAgglomerateService(config, dataVaultService, new DSChunkCacheService(config))
  }

  def hdf5AgglomerateService(): Hdf5AgglomerateService = new Hdf5AgglomerateService(config)

  val emptyAgglomerate: FixtureAgglomerate = FixtureAgglomerate(Array.empty, Array.empty, Array.empty, Array.empty)

  /** Data types of the zarr arrays. The spec uses the segmentation data type for segments and edges, int32 for
    * positions. Older files store positions as uint64.
    */
  case class Zarr3Layout(
      segmentDataType: String = "uint64",
      edgeDataType: String = "uint64",
      positionDataType: String = "int32",
      rowsPerChunk: Int = 4
  )

  // Agglomerate 0 is reserved and empty, so the given agglomerates get the ids 1 to n.
  private def withAgglomerateZero(agglomerates: Seq[FixtureAgglomerate]): Seq[FixtureAgglomerate] =
    emptyAgglomerate +: agglomerates

  private def offsets(counts: Seq[Int]): Array[Long] = counts.scanLeft(0L)(_ + _).toArray

  def writeZarr3(directory: Path, agglomerates: Seq[FixtureAgglomerate], layout: Zarr3Layout = Zarr3Layout()): Unit = {
    val all = withAgglomerateZero(agglomerates)
    Files.createDirectories(directory)
    Files.writeString(
      directory.resolve("zarr.json"),
      """{"zarr_format":3,"node_type":"group","attributes":{"voxelytics":{"artifact_schema_version":4,"artifact_class":"AgglomerateViewArtifact"}}}"""
    )
    val segmentOffsets = offsets(all.map(_.segmentCount))
    val edgeOffsets = offsets(all.map(_.edgeCount))
    val segmentCount = segmentOffsets.last
    val edgeCount = edgeOffsets.last
    def write(name: String, dataType: String, shape: Array[Long], bytes: Array[Byte]): Unit =
      writeZarr3Array(directory.resolve(name), dataType, shape, layout.rowsPerChunk, bytes)
    write("agglomerate_to_segments_offsets", "uint64", Array(segmentOffsets.length.toLong), encode(segmentOffsets, 8))
    write("agglomerate_to_edges_offsets", "uint64", Array(edgeOffsets.length.toLong), encode(edgeOffsets, 8))
    write(
      "agglomerate_to_segments",
      layout.segmentDataType,
      Array(segmentCount),
      encode(all.flatMap(_.segmentIds).toArray, bytesPerElement(layout.segmentDataType))
    )
    write(
      "agglomerate_to_edges",
      layout.edgeDataType,
      Array(edgeCount, 2L),
      encode(all.flatMap(_.edges.map(_.toLong)).toArray, bytesPerElement(layout.edgeDataType))
    )
    write(
      "agglomerate_to_positions",
      layout.positionDataType,
      Array(segmentCount, 3L),
      encode(all.flatMap(_.positions.map(_.toLong)).toArray, bytesPerElement(layout.positionDataType))
    )
    val affinityBuffer = ByteBuffer.allocate(edgeCount.toInt * 4).order(ByteOrder.LITTLE_ENDIAN)
    all.foreach(_.affinities.foreach(affinityBuffer.putFloat))
    write("agglomerate_to_affinities", "float32", Array(edgeCount), affinityBuffer.array())
  }

  private def bytesPerElement(dataType: String): Int = dataType match {
    case "uint64" | "int64" => 8
    case "uint32" | "int32" => 4
    case other              => throw new IllegalArgumentException(s"Unsupported data type $other")
  }

  private def encode(values: Array[Long], bytesPerElement: Int): Array[Byte] = {
    val buffer = ByteBuffer.allocate(values.length * bytesPerElement).order(ByteOrder.LITTLE_ENDIAN)
    if (bytesPerElement == 8) values.foreach(buffer.putLong) else values.foreach(v => buffer.putInt(v.toInt))
    buffer.array()
  }

  // Unsharded and uncompressed. Chunks span rowsPerChunk rows and all columns; edge chunks are zero-padded.
  private def writeZarr3Array(
      arrayDirectory: Path,
      dataType: String,
      shape: Array[Long],
      rowsPerChunk: Int,
      bytes: Array[Byte]
  ): Unit = {
    val elementBytes = if (dataType == "float32") 4 else bytesPerElement(dataType)
    val columns = shape.drop(1).product.toInt
    val chunkShape = rowsPerChunk +: shape.drop(1).map(_.toInt)
    val fillValue = if (dataType == "float32") "0.0" else "0"
    Files.createDirectories(arrayDirectory)
    Files.writeString(
      arrayDirectory.resolve("zarr.json"),
      s"""{"zarr_format":3,"node_type":"array","shape":[${shape.mkString(",")}],"data_type":"$dataType",
         |"chunk_grid":{"name":"regular","configuration":{"chunk_shape":[${chunkShape.mkString(",")}]}},
         |"chunk_key_encoding":{"name":"default","configuration":{"separator":"/"}},
         |"fill_value":$fillValue,"codecs":[{"name":"bytes","configuration":{"endian":"little"}}]}""".stripMargin
    )
    val chunkBytes = rowsPerChunk * columns * elementBytes
    val chunkCount = ((shape(0) + rowsPerChunk - 1) / rowsPerChunk).toInt
    (0 until chunkCount).foreach { chunkIndex =>
      val chunk = new Array[Byte](chunkBytes)
      val start = chunkIndex * chunkBytes
      System.arraycopy(bytes, start, chunk, 0, math.min(chunkBytes, bytes.length - start))
      val chunkPath =
        (Seq("c", chunkIndex.toString) ++ shape.drop(1).map(_ => "0")).foldLeft(arrayDirectory)(_.resolve(_))
      Files.createDirectories(chunkPath.getParent)
      Files.write(chunkPath, chunk)
    }
  }

  def writeHdf5(file: Path, agglomerates: Seq[FixtureAgglomerate]): Unit = {
    val all = withAgglomerateZero(agglomerates)
    val writer = HDF5FactoryProvider.get.open(file.toFile)
    try {
      writer.uint64().writeArray("agglomerate_to_segments_offsets", offsets(all.map(_.segmentCount)))
      writer.uint64().writeArray("agglomerate_to_edges_offsets", offsets(all.map(_.edgeCount)))
      writer.uint64().writeArray("agglomerate_to_segments", all.flatMap(_.segmentIds).toArray)
      writer.uint64().writeMatrix("agglomerate_to_edges", all.flatMap(_.edges.map(_.toLong).grouped(2)).toArray)
      writer.uint64().writeMatrix("agglomerate_to_positions", all.flatMap(_.positions.map(_.toLong).grouped(3)).toArray)
      writer.float32().writeArray("agglomerate_to_affinities", all.flatMap(_.affinities).toArray)
    } finally writer.close()
  }
}
