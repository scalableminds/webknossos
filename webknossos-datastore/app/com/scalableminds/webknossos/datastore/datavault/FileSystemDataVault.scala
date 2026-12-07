package com.scalableminds.webknossos.datastore.datavault

import com.scalableminds.util.accesscontext.TokenContext
import com.scalableminds.util.box.{Box, Full}
import com.scalableminds.util.box.Box.tryo
import com.scalableminds.util.tools.Fox
import com.scalableminds.util.tools.Fox.toFox
import com.scalableminds.webknossos.datastore.helpers.UPath
import org.apache.commons.io.FileUtils
import org.apache.commons.lang3.builder.HashCodeBuilder

import java.nio.ByteBuffer
import java.nio.channels.{AsynchronousFileChannel, CompletionHandler}
import java.nio.file.{Files, Path, StandardOpenOption}
import java.util.stream.Collectors
import scala.concurrent.{ExecutionContext, Promise}
import scala.jdk.CollectionConverters.*
import scala.util.control.NonFatal

class FileSystemDataVault extends DataVault {

  override def readBytesPlusEncodingAndRangeHeader(path: VaultPath, range: ByteRange)(using
      ec: ExecutionContext,
      tc: TokenContext
  ): Fox[(Array[Byte], Encoding.Value, Option[String])] =
    for {
      localPath <- vaultPathToLocalPath(path)
      (bytes, rangeHeader) <- readBytesLocal(localPath, range)
    } yield (bytes, Encoding.identity, rangeHeader)

  private def readBytesLocal(localPath: Path, range: ByteRange)(implicit
      ec: ExecutionContext
  ): Fox[(Array[Byte], Option[String])] =
    if (Files.exists(localPath)) {
      range match {
        case CompleteByteRange() =>
          for {
            bytes <- readAsync(localPath, 0, Math.toIntExact(Files.size(localPath)))
          } yield (bytes, None)
        case r: StartEndExclusiveByteRange =>
          for {
            bytes <- readAsync(localPath, r.start, r.length)
            fileSize = Files.size(localPath)
          } yield (bytes, r.toContentRangeHeaderWithLength(fileSize))
        case r: SuffixLengthByteRange =>
          val fileSize = Files.size(localPath)
          val start = Math.max(0L, fileSize - r.length)
          val length = Math.toIntExact(fileSize - start)
          for {
            bytes <- readAsync(localPath, start, length)
          } yield (bytes, r.toContentRangeHeaderWithLength(fileSize))
      }
    } else {
      Fox.empty
    }

  private def readAsync(path: Path, position: Long, length: Int)(implicit ec: ExecutionContext): Fox[Array[Byte]] = {
    val promise = Promise[Box[Array[Byte]]]()
    val buffer = ByteBuffer.allocateDirect(length)
    var channel: AsynchronousFileChannel = null

    try {
      channel = AsynchronousFileChannel.open(path, StandardOpenOption.READ)

      channel.read(
        buffer,
        position,
        buffer,
        new CompletionHandler[Integer, ByteBuffer] {
          override def completed(result: Integer, buffer: ByteBuffer): Unit = {
            buffer.rewind()
            val arr = new Array[Byte](length)
            buffer.get(arr)
            promise.success(Full(arr))
            channel.close()
          }

          override def failed(exc: Throwable, buffer: ByteBuffer): Unit = {
            promise.failure(exc)
            channel.close()
          }
        }
      )
    } catch {
      case NonFatal(e) =>
        promise.failure(e)
        if (channel != null && channel.isOpen) channel.close()
    }

    for {
      box <- Fox.fromFuture(promise.future)
      result <- box.toFox
    } yield result
  }

  override def listDirectory(path: VaultPath, maxItems: Int)(using
      ec: ExecutionContext,
      tc: TokenContext
  ): Fox[Seq[VaultPath]] =
    for {
      localPath <- vaultPathToLocalPath(path)
      listing =
        if (Files.isDirectory(localPath)) {
          Files
            .list(localPath)
            .filter(file => Files.isDirectory(file))
            .collect(Collectors.toList())
            .asScala
            .toSeq
            .map(dir => new VaultPath(UPath.fromLocalPath(dir), this))
            .take(maxItems)
        } else Seq.empty
    } yield listing

  override def getUsedStorageBytes(path: VaultPath)(using ec: ExecutionContext, tc: TokenContext): Fox[Long] =
    for {
      localPath <- vaultPathToLocalPath(path)
      usedStorageBytes <- tryo(
        FileUtils.sizeOfAsBigInteger(localPath.toFile).longValue
      ).toFox ?~> "Failed to get used storage bytes"
    } yield usedStorageBytes

  private def vaultPathToLocalPath(path: VaultPath)(implicit ec: ExecutionContext): Fox[Path] =
    for {
      localPath <-
        path.toUPath.toLocalPath.toFox ?~> s"trying to read from FileSystemDataVault, but path $path is not local."
      _ <- Fox.fromBool(
        localPath.isAbsolute
      ) ?~> s"trying to read from FileSystemDataVault, but path $path is not absolute."
    } yield localPath

  // There is only one instance of this DataVault, so the hashCode does not depend on any values.
  private lazy val hashCodeCached = new HashCodeBuilder(19, 31).toHashCode

  override def hashCode(): Int = hashCodeCached

  override def equals(obj: Any): Boolean = obj match {
    case _: FileSystemDataVault => true
    case _                      => false
  }

}

object FileSystemDataVault {
  def create: FileSystemDataVault = new FileSystemDataVault
}
