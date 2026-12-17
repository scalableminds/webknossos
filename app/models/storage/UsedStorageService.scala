package models.storage

import com.scalableminds.util.Msg
import org.apache.pekko.actor.ActorSystem
import com.scalableminds.util.accesscontext.{DBAccessContext, GlobalAccessContext}
import com.scalableminds.util.box.Full
import com.scalableminds.util.objectid.ObjectId
import com.scalableminds.util.time.Instant
import com.scalableminds.util.tools.Fox
import com.scalableminds.webknossos.datastore.helpers.{IntervalScheduler, UPath}
import com.scalableminds.webknossos.datastore.rpc.RPC
import com.scalableminds.webknossos.datastore.services.{PathStorageReport, PathStorageUsageResponse}
import com.typesafe.scalalogging.LazyLogging
import models.dataset.{
  DataSourceMagRow,
  DataStore,
  DataStoreDAO,
  Dataset,
  DatasetLayerAttachmentDAO,
  DatasetMagDAO,
  StorageRelevantDataLayerAttachment,
  WKRemoteDataStoreClient
}
import models.organization.{DataLayerAttachmentStorageReport, DatasetMagStorageReport, Organization, OrganizationDAO}
import play.api.inject.ApplicationLifecycle
import utils.WkConf
import utils.sql.SqlEscaping

import java.nio.file.Paths
import javax.inject.Inject
import scala.concurrent.ExecutionContext
import scala.concurrent.duration.*

case class StorageReports(
    magReports: Seq[DatasetMagStorageReport],
    attachmentReports: Seq[DataLayerAttachmentStorageReport],
    failedPaths: Seq[String] // could not be measured, see PathStorageUsageResponse
)

class UsedStorageService @Inject() (
    val actorSystem: ActorSystem,
    val lifecycle: ApplicationLifecycle,
    organizationDAO: OrganizationDAO,
    dataStoreDAO: DataStoreDAO,
    datasetMagDAO: DatasetMagDAO,
    datasetLayerAttachmentsDAO: DatasetLayerAttachmentDAO,
    rpc: RPC,
    storageWarningService: StorageWarningService,
    config: WkConf
)(implicit val ec: ExecutionContext)
    extends LazyLogging
    with IntervalScheduler
    with SqlEscaping {

  /* Note that not every tick here will scan something, there is additional logic below:
     Every tick, et most scansPerTick organizations are scanned.
     But only if their last full scan is was sufficiently long ago
     The organizations with the most outdated scan are selected each tick. This is to distribute the load.
   */
  override protected def tickerInterval: FiniteDuration = config.WebKnossos.FetchUsedStorage.tickerInterval
  override protected def tickerInitialDelay: FiniteDuration = 1 minute

  private val pauseAfterEachOrganization = 5 seconds
  private val organizationCountToScanPerTick = config.WebKnossos.FetchUsedStorage.scansPerTick
  private val MaxStoragePathRequestsPerRequest = 200

  implicit private val ctx: DBAccessContext = GlobalAccessContext

  override protected def tick(): Fox[Unit] =
    for {
      organizations <- organizationDAO.findNotRecentlyScanned(
        config.WebKnossos.FetchUsedStorage.rescanInterval,
        organizationCountToScanPerTick
      )
      dataStores <- dataStoreDAO.findAllWithStorageReporting
      _ = logger.info(s"Scanning used storage for ${organizations.length} organizations (${organizations
          .map(_._id)}) in ${dataStores.length} datastores (${dataStores.map(_.name)})...")
      _ <- Fox.serialCombined(organizations)(organization =>
        refreshStorageReports(organization, dataStores).logFailureAndRecover(failure =>
          logger.error(s"Error during storage scan for organization with id ${organization._id}: $failure")
        )
      )
    } yield ()

  // A failed storage warning email must not fail the storage scan or upload it belongs to.
  private def sendStorageWarningEmailIfThresholdCrossed(organization: Organization, isFullScan: Boolean): Fox[Unit] =
    storageWarningService
      .sendWarningEmailIfThresholdCrossed(organization, isFullScan)
      .logFailureAndRecover(failure =>
        logger.warn(s"Could not send storage warning email for organization with id ${organization._id}: $failure")
      )

  // Paths that could not be measured keep their last known used storage only while it is not older than this.
  private def keptPathsMeasuredAfter: Instant =
    Instant.now - config.WebKnossos.FetchUsedStorage.keepUnmeasurablePathsFor

  private def refreshStorageReports(organization: Organization, dataStores: List[DataStore]): Fox[Unit] =
    for {
      storageReportsByDataStore <- Fox.serialCombined(dataStores)(dataStore =>
        getNewestStorageReports(dataStore, organization)
      ) ?~> "Failed to fetch used storage reports"
      _ <- organizationDAO.replaceUsedStorage(
        organization._id,
        datasetIdOpt = None,
        storageReportsByDataStore.flatMap(_.magReports),
        storageReportsByDataStore.flatMap(_.attachmentReports),
        keptPaths = storageReportsByDataStore.flatMap(_.failedPaths),
        keptPathsMeasuredAfter
      ) ?~> "Failed to replace used storage reports in db"
      _ <- organizationDAO.updateLastStorageScanTime(
        organization._id,
        Instant.now
      ) ?~> "Failed to update last storage scan time in db"
      _ <- sendStorageWarningEmailIfThresholdCrossed(organization, isFullScan = true)
      _ = Thread.sleep(pauseAfterEachOrganization.toMillis)
    } yield ()

  private def getNewestStorageReports(
      dataStore: DataStore,
      organization: Organization,
      datasetIdOpt: Option[ObjectId] = None
  ): Fox[StorageReports] =
    for {
      relevantMagsForStorageReporting <- datasetMagDAO.findAllStorageRelevantMags(
        organization._id,
        dataStore.name,
        datasetIdOpt
      )
      relevantMagsWithPaths = relevantMagsForStorageReporting.map(resolveMagRowPath)
      relevantMagPaths = relevantMagsWithPaths.flatMap(_._2)
      relevantAttachments <- datasetLayerAttachmentsDAO.findAllStorageRelevantAttachments(
        organization._id,
        dataStore.name,
        datasetIdOpt
      )
      relevantAttachmentsWithResolvedPaths = relevantAttachments.map(resolveAttachmentPath)
      pathToArtifactLookupMap = buildPathToStorageArtifactMap(
        relevantMagsWithPaths,
        relevantAttachmentsWithResolvedPaths
      )
      relevantAttachmentPaths = relevantAttachmentsWithResolvedPaths.map(_.path)
      relevantPaths = relevantMagPaths ++ relevantAttachmentPaths
      usageResponse <- fetchAllStorageReportsForPaths(organization._id, relevantPaths, dataStore)
      (magReports, attachmentReports) = buildStorageReportsForPathReports(
        organization._id,
        usageResponse.reports,
        pathToArtifactLookupMap
      )
      _ = if (usageResponse.failedPaths.nonEmpty)
        logger.warn(
          s"Datastore ${dataStore.name} could not measure ${usageResponse.failedPaths.length} paths of organization ${organization._id}. Keeping their last known used storage for up to ${config.WebKnossos.FetchUsedStorage.keepUnmeasurablePathsFor}."
        )
    } yield StorageReports(magReports, attachmentReports, usageResponse.failedPaths)

  private def resolveMagRowPath(mag: DataSourceMagRow): (DataSourceMagRow, List[String]) =
    mag.realPath match {
      case Some(realPath) => (mag, List(realPath))
      case None           =>
        mag.path match {
          case Some(path) => (mag, List(path))
          case None       =>
            val layerPath = Paths.get(mag.directoryName).resolve(mag.dataLayerName)
            (
              mag,
              List(
                layerPath.resolve(mag.mag.toMagLiteral(allowScalar = true)).toString,
                layerPath.resolve(mag.mag.toMagLiteral(allowScalar = false)).toString
              ).distinct
            )
        }
    }

  private def resolveAttachmentPath(
      attachment: StorageRelevantDataLayerAttachment
  ): StorageRelevantDataLayerAttachment = {
    val upathBox = UPath.fromString(attachment.path)
    upathBox match {
      case Full(upath) if upath.isLocal && upath.isRelative =>
        val datasetPath = Paths.get(attachment.datasetDirectoryName)
        val attachmentPath = datasetPath.resolve(attachment.path).normalize()
        attachment.copy(path = attachmentPath.toString)
      case _ =>
        attachment
    }
  }

  private def buildPathToStorageArtifactMap(
      magsWithValidPaths: Seq[(DataSourceMagRow, List[String])],
      relevantAttachments: Seq[StorageRelevantDataLayerAttachment]
  ): Map[String, Either[DataSourceMagRow, StorageRelevantDataLayerAttachment]] = {

    val magEntries: Seq[(String, Either[DataSourceMagRow, StorageRelevantDataLayerAttachment])] =
      magsWithValidPaths.flatMap { case (mag, paths) =>
        paths.map(path => path -> Left(mag))
      }

    val attachmentEntries: Seq[(String, Either[DataSourceMagRow, StorageRelevantDataLayerAttachment])] =
      relevantAttachments.map(att => att.path -> Right(att))

    (magEntries ++ attachmentEntries).toMap
  }

  private def fetchAllStorageReportsForPaths(
      organizationId: String,
      relevantPaths: Seq[String],
      dataStore: DataStore
  ): Fox[PathStorageUsageResponse] = {
    val dataStoreClient = new WKRemoteDataStoreClient(dataStore, rpc)
    for {
      storageReportAnswers <- Fox.serialCombined(relevantPaths.grouped(MaxStoragePathRequestsPerRequest).toList)(
        pathsBatch =>
          dataStoreClient.fetchStorageReports(organizationId, pathsBatch) ?~> "Could not fetch storage report"
      )
    } yield PathStorageUsageResponse(
      storageReportAnswers.flatMap(_.reports),
      storageReportAnswers.flatMap(_.failedPaths)
    )
  }

  private def buildStorageReportsForPathReports(
      organizationId: String,
      pathReports: Seq[PathStorageReport],
      pathToArtifactMap: Map[String, Either[DataSourceMagRow, StorageRelevantDataLayerAttachment]]
  ): (Seq[DatasetMagStorageReport], Seq[DataLayerAttachmentStorageReport]) = {
    val reports: Seq[Either[DatasetMagStorageReport, DataLayerAttachmentStorageReport]] =
      pathReports.flatMap { pathReport =>
        pathToArtifactMap.get(pathReport.path).map {
          case Left(mag) =>
            Left(
              DatasetMagStorageReport(
                mag._dataset,
                mag.dataLayerName,
                mag.mag,
                pathReport.path,
                organizationId,
                pathReport.usedStorageBytes
              )
            )
          case Right(attachment) =>
            Right(
              DataLayerAttachmentStorageReport(
                attachment._dataset,
                attachment.layerName,
                attachment.name,
                pathReport.path,
                attachment.`type`,
                organizationId,
                pathReport.usedStorageBytes
              )
            )
        } orElse {
          logger.warn(s"Could not find artifact for path ${pathReport.path} in pathToArtifactMap")
          None
        }
      }
    val magReports = reports.collect { case Left(r) => r }
    val attachmentReports = reports.collect { case Right(r) => r }
    (magReports, attachmentReports)
  }

  def refreshStorageReportForDataset(dataset: Dataset): Fox[Unit] =
    for {
      _ <- Fox.successful(())
      dataStore <- dataStoreDAO.findOneByName(dataset._dataStore.trim) ?~> Msg.DataStore.notFound
      _ <-
        if (dataStore.reportUsedStorageEnabled) {
          for {
            organization <- organizationDAO.findOne(dataset._organization)
            reports <- getNewestStorageReports(dataStore, organization, Some(dataset._id))
            _ <- organizationDAO.replaceUsedStorage(
              organization._id,
              Some(dataset._id),
              reports.magReports,
              reports.attachmentReports,
              keptPaths = reports.failedPaths,
              keptPathsMeasuredAfter
            ) ?~> "Failed to replace used storage reports in db"
            _ <- sendStorageWarningEmailIfThresholdCrossed(organization, isFullScan = false)
          } yield ()
        } else Fox.successful(())
    } yield ()

}
