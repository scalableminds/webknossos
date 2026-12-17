package backend

import backend.AgglomerateFileFixture.{FixtureAgglomerate, Zarr3Layout, emptyAgglomerate}
import com.scalableminds.util.accesscontext.TokenContext
import com.scalableminds.util.box.{Box, Full}
import com.scalableminds.util.cache.AlfuCache
import com.scalableminds.util.tools.Fox
import com.scalableminds.util.tools.Fox.toFox
import com.scalableminds.webknossos.datastore.AgglomerateGraph.{AgglomerateEdge, AgglomerateGraph}
import com.scalableminds.webknossos.datastore.SkeletonTracing.Edge
import com.scalableminds.webknossos.datastore.datareaders.MultiArrayUtils
import com.scalableminds.webknossos.datastore.datareaders.zarr3.Zarr3Array
import com.scalableminds.webknossos.datastore.datavault.{FileSystemDataVault, VaultPath}
import com.scalableminds.webknossos.datastore.geometry.Vec3IntProto
import com.scalableminds.webknossos.datastore.helpers.UPath
import com.scalableminds.webknossos.datastore.models.datasource.{
  DataSourceId,
  LayerAttachment,
  LayerAttachmentDataformat
}
import com.scalableminds.webknossos.datastore.storage.AgglomerateFileKey
import com.scalableminds.util.io.PathUtils
import org.scalatest.{Assertion, BeforeAndAfterAll}
import org.scalatest.wordspec.AsyncWordSpec
import ucar.ma2.Array as MultiArray

import java.nio.file.{Files, Path}
import scala.collection.immutable.ArraySeq
import scala.concurrent.Future
import scala.util.Random

class AgglomerateGraphGenerationTestSuite extends AsyncWordSpec with BeforeAndAfterAll {

  // All files of this suite live in one directory, which is deleted afterwards
  private lazy val tempRoot: Path = Files.createTempDirectory("agglomerate-graph-test")

  override def afterAll(): Unit = { PathUtils.deleteDirectoryRecursively(tempRoot); () }

  private def tempHdf5File(): Path = Files.createTempFile(tempRoot, "agglomerate", ".hdf5")

  private given TokenContext = TokenContext(None)

  private val above2To31 = 3000000000L
  private val above2To63 = Long.MinValue + 42L // stored as uint64

  private def agglomerate(segmentIds: Seq[Long], edges: Seq[(Int, Int)], positionBase: Int = 0) =
    FixtureAgglomerate(
      segmentIds = segmentIds.toArray,
      edges = edges.flatMap { case (source, target) => Seq(source, target) }.toArray,
      affinities = edges.indices.map(i => i * 0.5f + 0.25f).toArray,
      positions = segmentIds.indices.flatMap(i => Seq(positionBase + i, positionBase + 2 * i + 1, -i)).toArray
    )

  private def randomAgglomerate(rnd: Random, segmentCount: Int, edgeCount: Int, firstId: Long) =
    agglomerate(
      (0 until segmentCount).map(i => firstId + 3L * i),
      Seq.fill(edgeCount)((rnd.nextInt(segmentCount), rnd.nextInt(segmentCount))),
      positionBase = rnd.nextInt(100000)
    )

  // With 4 rows per chunk: agglomerate 1 fills chunks 0 and 1, agglomerate 3 exactly fills chunk 2 of every array,
  // agglomerate 4 spans parts of several chunks.
  private val agglomerates: Seq[FixtureAgglomerate] = {
    val rnd = new Random(7)
    Seq(
      agglomerate(
        Seq(1L, 2L, above2To31, above2To31 + 1, above2To31 + 9, 4294967295L, 4294967296L, above2To63),
        Seq((0, 1), (0, 4), (1, 2), (2, 3), (3, 7), (4, 5), (5, 6), (6, 7))
      ),
      emptyAgglomerate,
      agglomerate(Seq(20L, 21L, 22L, 23L), Seq((0, 1), (1, 2), (2, 3), (0, 3)), positionBase = 500),
      randomAgglomerate(rnd, segmentCount = 37, edgeCount = 61, firstId = 5000000000L),
      agglomerate(Seq(above2To31 + 100), Seq.empty)
    )
  }
  private val agglomerateIds: Seq[Long] = 0L to agglomerates.length.toLong

  // Agglomerate 0 is the reserved empty one
  private def fixtureAgglomerate(agglomerateId: Long): FixtureAgglomerate =
    if (agglomerateId == 0) emptyAgglomerate else agglomerates((agglomerateId - 1).toInt)

  private def expectedGraph(agglomerateId: Long, includeAffinities: Boolean): AgglomerateGraph = {
    val a = fixtureAgglomerate(agglomerateId)
    AgglomerateGraph(
      segments = a.segmentIds.toSeq,
      edges = a.edges.grouped(2).map(e => AgglomerateEdge(a.segmentIds(e(0)), a.segmentIds(e(1)))).toSeq,
      positions = a.positions.grouped(3).map(p => Vec3IntProto(p(0), p(1), p(2))).toSeq,
      affinities = if (includeAffinities) a.affinities.toSeq else Seq.empty
    )
  }

  private def writeZarr3(layout: Zarr3Layout, data: Seq[FixtureAgglomerate] = agglomerates): Path = {
    val directory = Files.createTempDirectory(tempRoot, "zarr3")
    AgglomerateFileFixture.writeZarr3(directory, data, layout)
    directory
  }

  private def fileKey(path: Path, dataFormat: LayerAttachmentDataformat.Value) =
    AgglomerateFileKey(
      DataSourceId("test-dataset", "test-organization"),
      "segmentation",
      LayerAttachment("agglomerate_view", UPath.fromLocalPath(path), dataFormat)
    )

  private def await[T](fox: Fox[T]): Future[T] = fox.futureBox.map {
    case Full(value) => value
    case other       => fail(s"Expected Full, got $other")
  }

  // The loops of ZarrAgglomerateService.generateAgglomerateGraph before it read whole primitive arrays
  private def generateAgglomerateGraphLikeBefore(
      directory: Path,
      agglomerateId: Long,
      includeAffinities: Boolean
  ): Fox[AgglomerateGraph] = {
    val cache = AlfuCache[String, MultiArray]()
    def open(name: String) =
      Zarr3Array.openForAttachment(
        new VaultPath(UPath.fromLocalPath(directory.resolve(name)), FileSystemDataVault.create),
        cache
      )
    for {
      segmentsOffsets <- open("agglomerate_to_segments_offsets")
      edgesOffsets <- open("agglomerate_to_edges_offsets")
      positionsRange <- segmentsOffsets.readAsMultiArray(offset = agglomerateId, shape = 2)
      edgesRange <- edgesOffsets.readAsMultiArray(offset = agglomerateId, shape = 2)
      nodeCount = positionsRange.getLong(1) - positionsRange.getLong(0)
      edgesOffset = edgesRange.getLong(0)
      edgeCount = edgesRange.getLong(1) - edgesOffset
      positions <- open("agglomerate_to_positions").flatMap(
        _.readAsMultiArray(offset = Array(positionsRange.getLong(0), 0), shape = Array(nodeCount.toInt, 3))
      )
      segmentIdsMA <- open("agglomerate_to_segments").flatMap(
        _.readAsMultiArray(offset = positionsRange.getLong(0), shape = nodeCount.toInt)
      )
      segmentIds <- MultiArrayUtils.toLongArray(segmentIdsMA).toFox
      edges <- open("agglomerate_to_edges").flatMap(
        _.readAsMultiArray(offset = Array(edgesOffset, 0), shape = Array(edgeCount.toInt, 2))
      )
      affinities <-
        if (includeAffinities)
          open("agglomerate_to_affinities")
            .flatMap(_.readAsMultiArray(offset = edgesOffset, shape = edgeCount.toInt))
            .map(a => ArraySeq.unsafeWrapArray(a.getStorage.asInstanceOf[Array[Float]]))
        else Fox.successful(ArraySeq.empty[Float])
    } yield AgglomerateGraph(
      segments = ArraySeq.unsafeWrapArray(segmentIds),
      edges = (0 until edges.getShape()(0)).map { edgeIdx =>
        AgglomerateEdge(
          source = segmentIds(edges.getInt(edges.getIndex.set(Array(edgeIdx, 0)))),
          target = segmentIds(edges.getInt(edges.getIndex.set(Array(edgeIdx, 1))))
        )
      },
      positions = (0 until nodeCount.toInt).map { nodeIdx =>
        Vec3IntProto(
          positions.getInt(positions.getIndex.set(Array(nodeIdx, 0))),
          positions.getInt(positions.getIndex.set(Array(nodeIdx, 1))),
          positions.getInt(positions.getIndex.set(Array(nodeIdx, 2)))
        )
      },
      affinities = affinities
    )
  }

  private def assertAll(assertions: Seq[Future[Assertion]]): Future[Assertion] =
    Future.sequence(assertions).map(results => assert(results.forall(_ == succeed)))

  private val zarr3Layouts = Seq(
    "uint64 segments and edges, int32 positions" -> Zarr3Layout(),
    "uint64 positions" -> Zarr3Layout(positionDataType = "uint64"),
    "uint32 edges" -> Zarr3Layout(edgeDataType = "uint32"),
    "one chunk per array" -> Zarr3Layout(rowsPerChunk = 1024)
  )

  "ZarrAgglomerateService.generateAgglomerateGraph" when {
    zarr3Layouts.foreach { case (layoutName, layout) =>
      s"reading a zarr3 agglomerate file with $layoutName" should {
        "return the segments, edges, positions and affinities of every agglomerate" in {
          val directory = writeZarr3(layout)
          val service = AgglomerateFileFixture.zarrAgglomerateService()
          assertAll(
            for {
              agglomerateId <- agglomerateIds
              includeAffinities <- Seq(true, false)
            } yield await(
              service.generateAgglomerateGraph(
                fileKey(directory, LayerAttachmentDataformat.zarr3),
                agglomerateId,
                100,
                includeAffinities
              )
            ).map(graph =>
              assert(graph == expectedGraph(agglomerateId, includeAffinities), s"agglomerate $agglomerateId")
            )
          )
        }

        "match the previous implementation" in {
          val directory = writeZarr3(layout)
          val service = AgglomerateFileFixture.zarrAgglomerateService()
          assertAll(agglomerateIds.map { agglomerateId =>
            for {
              graph <- await(
                service.generateAgglomerateGraph(
                  fileKey(directory, LayerAttachmentDataformat.zarr3),
                  agglomerateId,
                  100,
                  includeAffinities = true
                )
              )
              graphBefore <- await(
                generateAgglomerateGraphLikeBefore(directory, agglomerateId, includeAffinities = true)
              )
            } yield assert(graph == graphBefore, s"agglomerate $agglomerateId")
          })
        }
      }
    }

    "reading uint32 segment ids" should {
      "return them unchanged" in {
        val small = agglomerates.map(a => a.copy(segmentIds = a.segmentIds.map(_ & 0x7fffffffL)))
        val directory = writeZarr3(Zarr3Layout(segmentDataType = "uint32", edgeDataType = "uint32"), small)
        val service = AgglomerateFileFixture.zarrAgglomerateService()
        await(
          service.generateAgglomerateGraph(
            fileKey(directory, LayerAttachmentDataformat.zarr3),
            1,
            100,
            includeAffinities = true
          )
        ).map(graph => assert(graph.segments == small.head.segmentIds.toSeq))
      }
    }

    "the agglomerate exceeds the edge limit" should {
      "fail" in {
        val directory = writeZarr3(Zarr3Layout())
        val service = AgglomerateFileFixture.zarrAgglomerateService()
        service
          .generateAgglomerateGraph(
            fileKey(directory, LayerAttachmentDataformat.zarr3),
            4,
            60,
            includeAffinities = true
          )
          .futureBox
          .map(box => assert(box.isInstanceOf[com.scalableminds.util.box.Failure]))
      }
    }
  }

  "ZarrAgglomerateService.generateTree" should {
    "return one node per segment and the edges between them" in {
      val directory = writeZarr3(Zarr3Layout())
      val service = AgglomerateFileFixture.zarrAgglomerateService()
      assertAll(agglomerateIds.map { agglomerateId =>
        val a = fixtureAgglomerate(agglomerateId)
        await(service.generateTree(fileKey(directory, LayerAttachmentDataformat.zarr3), agglomerateId)).map {
          skeleton =>
            val tree = skeleton.trees.head
            assert(tree.nodes.map(_.id) == (1 to a.segmentCount))
            assert(tree.nodes.map(_.position) == a.positions.grouped(3).map(p => Vec3IntProto(p(0), p(1), p(2))).toSeq)
            assert(tree.edges == a.edges.grouped(2).map(e => Edge(e(0) + 1, e(1) + 1)).toSeq)
        }
      })
    }
  }

  private lazy val hdf5Available: Boolean = Box.tryo {
    val file = tempHdf5File()
    AgglomerateFileFixture.writeHdf5(file, Seq(agglomerate(Seq(1L), Seq((0, 0)))))
  }.isDefined

  "Hdf5AgglomerateService" should {
    "return the same agglomerate graphs" in {
      assume(hdf5Available, "the HDF5 native library could not be loaded")
      val file = tempHdf5File()
      AgglomerateFileFixture.writeHdf5(file, agglomerates)
      val service = AgglomerateFileFixture.hdf5AgglomerateService()
      val key = fileKey(file, LayerAttachmentDataformat.hdf5)
      for {
        agglomerateId <- agglomerateIds
        includeAffinities <- Seq(true, false)
      } assert(
        service.generateAgglomerateGraph(key, agglomerateId, 100, includeAffinities) == Full(
          expectedGraph(agglomerateId, includeAffinities)
        ),
        s"agglomerate $agglomerateId"
      )
      succeed
    }

    "return the same trees" in {
      assume(hdf5Available, "the HDF5 native library could not be loaded")
      val file = tempHdf5File()
      AgglomerateFileFixture.writeHdf5(file, agglomerates)
      val service = AgglomerateFileFixture.hdf5AgglomerateService()
      agglomerateIds.foreach { agglomerateId =>
        val a = fixtureAgglomerate(agglomerateId)
        val tree =
          service.generateTree(fileKey(file, LayerAttachmentDataformat.hdf5), agglomerateId).toOption.get.trees.head
        assert(tree.nodes.map(_.position) == a.positions.grouped(3).map(p => Vec3IntProto(p(0), p(1), p(2))).toSeq)
        assert(tree.edges == a.edges.grouped(2).map(e => Edge(e(0) + 1, e(1) + 1)).toSeq)
      }
      succeed
    }
  }
}
