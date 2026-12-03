package com.scalableminds.webknossos.datastore.services.mesh

import com.scalableminds.util.Msg
import com.scalableminds.util.accesscontext.TokenContext
import com.scalableminds.util.box.Box.tryo
import com.scalableminds.util.box.{Box, Empty, Failure, Full}
import com.scalableminds.util.cache.AlfuCache
import com.scalableminds.util.geometry.Vec3Float
import com.scalableminds.util.time.Instant
import com.scalableminds.util.tools.Fox
import com.scalableminds.util.tools.Fox.toFox
import com.scalableminds.webknossos.datastore.datavault.{ByteRange, VaultPath}
import com.scalableminds.webknossos.datastore.helpers.{UPath, UnsignedLong}
import com.scalableminds.webknossos.datastore.models.datasource.DataSourceId
import com.scalableminds.webknossos.datastore.services.mapping.{PcgClient, PcgMeshInfo}
import com.scalableminds.webknossos.datastore.storage.DataVaultService

import java.nio.ByteBuffer
import java.nio.charset.StandardCharsets
import java.security.MessageDigest
import javax.inject.Inject
import scala.concurrent.ExecutionContext
import scala.concurrent.duration.*

/** One fragment of a CAVE mesh. CAVE has no mesh per supervoxel. It stores one mesh per graph node of a chunk, and the
  * mesh of an agglomerate is the set of node meshes its meshing service lists for it. `id` names the fragment in mesh
  * chunk requests, see `fragmentId`.
  */
private case class PcgMeshFragment(id: Long, nodeId: Long, location: PcgMeshFragmentLocation, byteSize: Int)

sealed private trait PcgMeshFragmentLocation

// A byte range in a shard file below `initial`, as the meshing service resolved it.
private case class ShardedPcgMeshFragment(shardPath: VaultPath, byteOffset: Long) extends PcgMeshFragmentLocation

// A whole file in the unsharded mesh directory. Its size is only known after reading it.
private case class UnshardedPcgMeshFragment(path: VaultPath) extends PcgMeshFragmentLocation

/** Serves the precomputed meshes of a CAVE graph for the agglomerates of the PCG mapping with the same name. The mesh
  * attachment has data format pcg and the same path (the PCG API url) and credential as the agglomerate attachment.
  *
  * The fragments are draco meshes in absolute nanometer coordinates, so every chunk is placed at the origin with the
  * identity transform. The mesh chunk requests of the frontend only carry the agglomerate id, a byte offset and a byte
  * size. So the "byte offset" of a chunk is an id derived from the fragment's name. It stays the same when the list
  * changes, so chunks can be cached by it.
  *
  * The list of an agglomerate id changes only while CAVE still builds meshes for its new graph nodes, which it does in
  * the background after the edit that created the agglomerate. CAVE doesn't announce when it is done, so the list of an
  * agglomerate younger than `youngAgglomerateAge` is listed again at most every `youngListingInterval`. Older lists are
  * cached until evicted.
  */
class PcgMeshFileService @Inject() (pcgClient: PcgClient, dataVaultService: DataVaultService)(implicit
    ec: ExecutionContext
) {

  private val youngAgglomerateAge = 10.minutes
  private val youngListingInterval = 10.seconds

  private lazy val meshDirectoryCache = AlfuCache[MeshFileKey, (VaultPath, PcgMeshInfo)](maxCapacity = 100)

  // Key: mesh file, agglomerate id, listing slot (see listingSlot). Weighed by fragment count.
  private lazy val fragmentListCache = AlfuCache[(MeshFileKey, Long, Long), Seq[PcgMeshFragment]](
    maxCapacity = 1000 * 1000,
    weighFn = Some((_, fragmentsBox) => 1 + fragmentsBox.toOption.map(_.length).getOrElse(0))
  )

  // Every fragment ever listed for an agglomerate, by its id, so that chunk requests made from an older list of a
  // young agglomerate still find their fragment after the list changed.
  private lazy val fragmentByIdCache = AlfuCache[(MeshFileKey, Long, Long), PcgMeshFragment](maxCapacity = 500 * 1000)

  // The bytes of unsharded fragments, by file. After an edit, the new agglomerate shares most fragments with the old
  // ones, so its listing reads only the new fragments. Weighed in KiB.
  private lazy val unshardedBytesCache = AlfuCache[(MeshFileKey, String), Array[Byte]](
    maxCapacity = 256 * 1024,
    weighFn = Some((_, bytesBox) => 1 + bytesBox.toOption.map(_.length).getOrElse(0) / 1024)
  )

  // When CAVE created an agglomerate id, in unix millis. Never changes.
  private lazy val agglomerateCreationCache = AlfuCache[(MeshFileKey, Long), Long](maxCapacity = 100 * 1000)

  private val identityTransform: Array[Array[Double]] =
    Array(Array(1.0, 0.0, 0.0, 0.0), Array(0.0, 1.0, 0.0, 0.0), Array(0.0, 0.0, 1.0, 0.0))

  def mappingNameForMeshFile(meshFileKey: MeshFileKey): Option[String] = Some(meshFileKey.attachment.name)

  private def meshDirectory(meshFileKey: MeshFileKey)(using ec: ExecutionContext): Fox[(VaultPath, PcgMeshInfo)] =
    meshDirectoryCache.getOrLoad(
      meshFileKey,
      key =>
        for {
          meshInfo <- pcgClient.getMeshInfo(key.attachment)
          meshDirectoryPath <- UPath
            .fromString(s"${meshInfo.dataDirectory.stripSuffix("/")}/${meshInfo.meshDirectory}")
            .toFox
          vaultPath <- dataVaultService.vaultPathFor(meshDirectoryPath)
        } yield (vaultPath, meshInfo)
    )

  /** A young agglomerate's list is cached per interval of `youngListingInterval`, so it is listed again in the next
    * interval. An old agglomerate's list is cached in slot -1, i.e. until evicted.
    */
  private def listingSlot(meshFileKey: MeshFileKey, agglomerateId: Long): Fox[Long] =
    for {
      createdMillis <- agglomerateCreationCache.getOrLoad(
        (meshFileKey, agglomerateId),
        _ =>
          pcgClient
            .getRootTimestamps(meshFileKey.attachment, Seq(agglomerateId))
            .map(timestamps => (timestamps.head * 1000).toLong)
      )
      now = Instant.now
    } yield
      if (now - Instant(createdMillis) < youngAgglomerateAge) now.epochMillis / youngListingInterval.toMillis
      else -1L

  private def fragments(meshFileKey: MeshFileKey, agglomerateId: Long)(using
      tc: TokenContext
  ): Fox[Seq[PcgMeshFragment]] =
    for {
      slot <- listingSlot(meshFileKey, agglomerateId)
      fragments <- fragmentListCache.getOrLoad(
        (meshFileKey, agglomerateId, slot),
        _ => listFragments(meshFileKey, agglomerateId)
      )
    } yield fragments

  // Unsharded fragments are read while listing. Reading them in batches keeps a mesh of hundreds of fragments from
  // opening hundreds of connections at once.
  private val unshardedReadBatchSize = 64

  private def listFragments(meshFileKey: MeshFileKey, agglomerateId: Long)(using
      tc: TokenContext
  ): Fox[Seq[PcgMeshFragment]] =
    for {
      (directory, meshInfo) <- meshDirectory(meshFileKey)
      fragmentNames <- pcgClient.getMeshManifest(meshFileKey.attachment, agglomerateId)
      batches <- Fox.serialCombined(fragmentNames.sorted.grouped(unshardedReadBatchSize).toList)(batch =>
        Fox.combined(batch.map(loadFragment(meshFileKey, directory, meshInfo, agglomerateId, _)))
      )
      fragments = batches.flatten
      _ = fragments.foreach(fragment => fragmentByIdCache.put((meshFileKey, agglomerateId, fragment.id), fragment))
    } yield fragments

  /** Parses a fragment as the meshing service lists it. Newer meshing services prefix it with `~<node id>:`, older ones
    * (e.g. FlyWire's) ignore `prepend_seg_ids`. The rest is either `~<layer>/<shard file>:<byte offset>:<byte size>`
    * below `initial`, or the name of an unsharded file, which starts with the node id (`<node id>:0:<bounding box>`). A
    * sharded fragment without the prefix names no node, so it is attributed to the agglomerate.
    */
  private def loadFragment(
      meshFileKey: MeshFileKey,
      directory: VaultPath,
      meshInfo: PcgMeshInfo,
      agglomerateId: Long,
      fragment: String
  )(using tc: TokenContext): Fox[PcgMeshFragment] = {
    val (nodeIdLiteral, location) = splitNodeId(fragment)
    for {
      nodeId <- nodeIdLiteral match {
        case Some(literal) =>
          tryo(java.lang.Long.parseUnsignedLong(literal)).toFox ?~> Msg.Mesh.File.Pcg.invalidFragment(fragment)
        case None => Fox.successful(agglomerateId)
      }
      (fragmentLocation, byteSize) <-
        if (location.startsWith("~"))
          parseShardedLocation(directory, location.drop(1)).toFox
        else {
          val unshardedDirectory = meshInfo.unshardedMeshDirectory.map(directory / _).getOrElse(directory)
          val unsharded = UnshardedPcgMeshFragment(unshardedDirectory / location)
          unshardedBytes(meshFileKey, unsharded).map(bytes => (unsharded, bytes.length))
        }
    } yield PcgMeshFragment(fragmentId(fragment), nodeId, fragmentLocation, byteSize)
  }

  private def unshardedBytes(meshFileKey: MeshFileKey, fragment: UnshardedPcgMeshFragment)(using
      tc: TokenContext
  ): Fox[Array[Byte]] =
    unshardedBytesCache.getOrLoad((meshFileKey, fragment.path.toString), _ => fragment.path.readBytes())

  /** The id of a fragment in mesh chunk requests: the first 53 bits of the SHA-256 of its name. The frontend reads the
    * "byte offset" of a chunk as a JavaScript number, which is exact up to 2^53. A collision among the few thousand
    * fragments of an agglomerate is very unlikely.
    */
  private def fragmentId(fragment: String): Long = {
    val digest = MessageDigest.getInstance("SHA-256").digest(fragment.getBytes(StandardCharsets.UTF_8))
    ByteBuffer.wrap(digest).getLong & ((1L << 53) - 1)
  }

  private val prefixedFragment = """~(\d+):(.+)""".r
  private val unshardedFragment = """(\d+):.+""".r

  // Returns the node id, if the fragment names one, and the fragment without the `~<node id>:` prefix.
  private def splitNodeId(fragment: String): (Option[String], String) =
    fragment match {
      case prefixedFragment(nodeId, location) => (Some(nodeId), location)
      case unshardedFragment(nodeId)          => (Some(nodeId), fragment)
      case _                                  => (None, fragment)
    }

  private def parseShardedLocation(directory: VaultPath, location: String): Box[(ShardedPcgMeshFragment, Int)] =
    location.split(":") match {
      case Array(shardFile, byteOffset, byteSize) =>
        for {
          offset <- tryo(byteOffset.toLong)
          size <- tryo(byteSize.toInt)
        } yield (ShardedPcgMeshFragment(directory / "initial" / shardFile, offset), size)
      case _ => Failure(Msg.Mesh.File.Pcg.invalidFragment(location))
    }

  def listMeshChunksForMultipleSegments(meshFileKey: MeshFileKey, agglomerateIds: Seq[Long], failOnZeroChunks: Boolean)(
      using tc: TokenContext
  ): Fox[WebknossosSegmentInfo] =
    for {
      lookups <- Fox.serialCombined(agglomerateIds)(agglomerateId =>
        fragments(meshFileKey, agglomerateId).shiftBox.map(fragmentsBox =>
          SegmentMeshLookup.fromBox(agglomerateId, fragmentsBox.flatMap(lodsForFragments))
        )
      )
      foundLookups = lookups.flatten
      _ <- Fox.fromBool(foundLookups.exists(_.hasEntry) || !failOnZeroChunks) ?~>
        Msg.Mesh.File.zeroChunks(agglomerateIds.mkString(","), meshFileKey.attachment.name)
      segmentInfo <- WebknossosSegmentInfo.fromSegmentLookups(foundLookups, NeuroglancerMesh.meshEncoding).toFox
    } yield segmentInfo

  // Empty if the agglomerate has no mesh fragments, which SegmentMeshLookup reads as "no mesh".
  private def lodsForFragments(fragments: Seq[PcgMeshFragment]): Box[List[MeshLodInfo]] =
    if (fragments.isEmpty) Empty
    else {
      val chunks = fragments.map { fragment =>
        MeshChunk(Vec3Float(0, 0, 0), fragment.id, fragment.byteSize, UnsignedLong(fragment.nodeId))
      }
      Full(List(MeshLodInfo(chunks.toList, identityTransform)))
    }

  def readMeshChunk(meshFileKey: MeshFileKey, meshChunkDataRequests: Seq[MeshChunkDataRequest])(using
      tc: TokenContext
  ): Fox[(Array[Byte], String)] =
    for {
      agglomerateIds <- Fox.successful(meshChunkDataRequests.flatMap(_.segmentId).distinct)
      agglomerateId <- agglomerateIds match {
        case Seq(id) => Fox.successful(id.toLong)
        case _       => Fox.failure(Msg.Mesh.File.Pcg.oneAgglomeratePerChunkRequest)
      }
      chunks <- Fox.combined(meshChunkDataRequests.map(readFragment(meshFileKey, agglomerateId, _)))
    } yield (chunks.flatten.toArray, NeuroglancerMesh.meshEncoding)

  private def readFragment(meshFileKey: MeshFileKey, agglomerateId: Long, request: MeshChunkDataRequest)(using
      tc: TokenContext
  ): Fox[Array[Byte]] =
    for {
      fragment <- findFragment(meshFileKey, agglomerateId, request.byteOffset)
      _ <- Fox.fromBool(fragment.byteSize == request.byteSize) ?~> Msg.Mesh.File.Pcg.unknownChunk(request.byteOffset)
      bytes <- fragment.location match {
        case ShardedPcgMeshFragment(shardPath, byteOffset) =>
          shardPath.readBytes(ByteRange.startEndExclusive(byteOffset, byteOffset + fragment.byteSize))
        case unsharded: UnshardedPcgMeshFragment => unshardedBytes(meshFileKey, unsharded)
      }
    } yield bytes

  // A fragment from any list of the agglomerate; lists it again if the fragment was evicted or never listed here.
  private def findFragment(meshFileKey: MeshFileKey, agglomerateId: Long, id: Long)(using
      tc: TokenContext
  ): Fox[PcgMeshFragment] =
    fragmentByIdCache.get((meshFileKey, agglomerateId, id)) match {
      case Some(fragment) => Fox.successful(fragment)
      case None           =>
        for {
          fragments <- fragments(meshFileKey, agglomerateId)
          fragment <- fragments.find(_.id == id).toFox ?~> Msg.Mesh.File.Pcg.unknownChunk(id)
        } yield fragment
    }

  def clearCache(dataSourceId: DataSourceId, layerNameOpt: Option[String]): Int = {
    def matches(meshFileKey: MeshFileKey) =
      meshFileKey.dataSourceId == dataSourceId && layerNameOpt.forall(meshFileKey.layerName == _)
    meshDirectoryCache.clear(matches) +
      fragmentListCache.clear { case (meshFileKey, _, _) => matches(meshFileKey) } +
      fragmentByIdCache.clear { case (meshFileKey, _, _) => matches(meshFileKey) } +
      unshardedBytesCache.clear { case (meshFileKey, _) => matches(meshFileKey) } +
      agglomerateCreationCache.clear { case (meshFileKey, _) => matches(meshFileKey) }
  }
}
