package com.scalableminds.webknossos.datastore.services

import com.scalableminds.util.accesscontext.TokenContext
import com.scalableminds.util.box.Full
import com.scalableminds.util.tools.{JsonAutoFormat, Fox}
import com.scalableminds.util.tools.Fox.toFox
import com.scalableminds.webknossos.datastore.helpers.UPath
import com.typesafe.scalalogging.LazyLogging
import com.scalableminds.webknossos.datastore.storage.DataVaultService

import javax.inject.Inject
import scala.concurrent.ExecutionContext

case class PathStorageUsageRequest(paths: Seq[String]) derives JsonAutoFormat

case class PathStorageReport(
    path: String,
    usedStorageBytes: Long
) derives JsonAutoFormat

// failedPaths: requested paths that should have been measured, but could not be (e.g. due to a transient storage error).
case class PathStorageUsageResponse(reports: Seq[PathStorageReport], failedPaths: Seq[String]) derives JsonAutoFormat

case class PathPair(original: String, upath: UPath)

class DSUsedStorageService @Inject() (
    dataVaultService: DataVaultService,
    managedS3Service: ManagedS3Service
) extends LazyLogging {

  def measureStorageForPaths(paths: Seq[String])(implicit
      ec: ExecutionContext,
      tc: TokenContext
  ): Fox[PathStorageUsageResponse] =
    for {
      // Keep track of original path as its UPath might be normalized and turned into an absolute path.
      // The original path is needed in the returned storage reports to enable the core backend matching with the
      // requested paths and their mags / attachments.
      pathPairs <- Fox.serialCombined(paths) { path =>
        UPath.fromString(path).toFox.map(upath => PathPair(path, upath))
      }
      // Skip remote paths not in our managed S3 and local non-absolute paths (those should never occur)
      pathPairsToMeasure = pathPairs.filter(pair =>
        (pair.upath.isLocal && pair.upath.isAbsolute) || managedS3Service.pathIsInManagedS3(pair.upath)
      )
      vaultPathsForPathPairsToMeasure <- Fox.serialCombined(pathPairsToMeasure)(pathPair =>
        dataVaultService.vaultPathFor(pathPair.upath)
      )
      usedBytes <- Fox.fromFuture(
        Fox.serialSequence(vaultPathsForPathPairsToMeasure)(vaultPath => vaultPath.getUsedStorageBytes)
      )
      pathPairsWithStorageUsedBox = pathPairsToMeasure.zip(usedBytes)
      successfulStorageUsedBoxes = pathPairsWithStorageUsedBox.collect { case (pathPair, Full(usedStorageBytes)) =>
        // Use original path to create the storage report to enable matching in core backend. See comment above.
        PathStorageReport(pathPair.original, usedStorageBytes)
      }
      failedPaths = pathPairsWithStorageUsedBox.collect {
        case (pair, box) if box.isEmpty => pair.original
      }
      _ <- Fox.runIfSeqNonEmpty(failedPaths)(
        logger.error(
          s"Failed to measure storage for ${failedPaths.length} paths: ${failedPaths.take(5).mkString(", ")}${
              if (failedPaths.length > 5) "..."
              else "."
            }"
        )
      )
    } yield PathStorageUsageResponse(successfulStorageUsedBoxes, failedPaths)
}
