package models.organization

import com.scalableminds.util.accesscontext.DBAccessContext
import com.scalableminds.util.geometry.Vec3Int
import com.scalableminds.util.time.Instant
import com.scalableminds.util.tools.Fox
import com.scalableminds.util.tools.Fox.toFox
import com.scalableminds.webknossos.schema.Tables.{
  OrganizationPlanUpdatesRow,
  Organizations,
  OrganizationsRow,
  GetResultOrganizationsRow
}
import PricingPlan.PricingPlan
import com.scalableminds.util.objectid.ObjectId
import com.scalableminds.webknossos.datastore.models.datasource.LayerAttachmentType
import models.organization.AiPlan.AiPlan
import models.organization.EmailThresholdType.EmailThresholdType
import slick.dbio.DBIO
import slick.jdbc.GetResult
import slick.jdbc.PostgresProfile.api.*
import utils.sql.{SQLDAO, SqlClient, SqlToken}

import javax.inject.Inject
import scala.annotation.nowarn
import scala.concurrent.ExecutionContext
import scala.concurrent.duration.FiniteDuration

case class Organization(
    _id: String,
    additionalInformation: String,
    logoUrl: String,
    name: String,
    pricingPlan: PricingPlan,
    aiPlan: Option[AiPlan],
    paidUntil: Option[Instant],
    includedUsers: Option[Int], // None means unlimited
    includedStorageBytes: Option[Long], // None means unlimited
    _rootFolder: ObjectId,
    newUserMailingList: String = "",
    enableAutoVerify: Boolean = false,
    lastTermsOfServiceAcceptanceTime: Option[Instant] = None,
    lastTermsOfServiceAcceptanceVersion: Int = 0,
    created: Instant = Instant.now,
    isDeleted: Boolean = false,
    _partner: Option[ObjectId] = None
)

case class DatasetMagStorageReport(
    _dataset: ObjectId,
    layerName: String,
    mag: Vec3Int,
    path: String,
    _organization: String,
    usedStorageBytes: Long,
    lastUpdated: Instant = Instant.now
)

case class DataLayerAttachmentStorageReport(
    _dataset: ObjectId,
    layerName: String,
    name: String,
    path: String,
    `type`: LayerAttachmentType.LayerAttachmentType,
    _organization: String,
    usedStorageBytes: Long,
    lastUpdated: Instant = Instant.now
)

class OrganizationDAO @Inject() (sqlClient: SqlClient)(implicit ec: ExecutionContext)
    extends SQLDAO[Organization, OrganizationsRow, Organizations](sqlClient) {
  protected val collection = Organizations
  protected def resultConverter = GetResultOrganizationsRow

  protected def parse(r: OrganizationsRow): Fox[Organization] =
    for {
      pricingPlan <- PricingPlan.fromString(r.pricingplan).toFox
      aiPlan <- Fox.runOptional(r.aiplan)(aiPlanLiteral => AiPlan.fromString(aiPlanLiteral).toFox)
    } yield Organization(
      r._id,
      r.additionalinformation,
      r.logourl,
      r.name,
      pricingPlan,
      aiPlan,
      r.paiduntil.map(Instant.fromSql),
      r.includedusers,
      r.includedstorage,
      ObjectId(r._rootfolder),
      r.newusermailinglist,
      r.enableautoverify,
      r.lasttermsofserviceacceptancetime.map(Instant.fromSql),
      r.lasttermsofserviceacceptanceversion,
      Instant.fromSql(r.created),
      r.isdeleted,
      r._partner.map(ObjectId(_))
    )

  override protected def readAccessQ(requestingUserId: ObjectId): SqlToken =
    q"""(_id IN (SELECT _organization FROM webknossos.users_ WHERE _multiUser = (SELECT _multiUser FROM webknossos.users_ WHERE _id = $requestingUserId)))
      OR TRUE in (SELECT isSuperUser FROM webknossos.multiUsers_ WHERE _id IN (SELECT _multiUser FROM webknossos.users_ WHERE _id = $requestingUserId))"""

  override protected def anonymousReadAccessQ(sharingToken: Option[String]): SqlToken = sharingToken match {
    case Some(_) => q"TRUE"
    case _       => q"FALSE"
  }

  def isEmpty: Fox[Boolean] =
    for {
      rows <- run(q"SELECT COUNT(*) FROM $existingCollectionName".as[Int])
      value <- rows.headOption.toFox
    } yield value == 0

  @deprecated("use findOne with string type instead")
  @nowarn("msg=overrides concrete, non-deprecated")
  override def findOne(id: ObjectId)(using ctx: DBAccessContext): Fox[Organization] =
    Fox.failure("Cannot find organization by ObjectId. Use findOne with string type instead")

  def findOne(organizationId: String)(using ctx: DBAccessContext): Fox[Organization] =
    for {
      accessQuery <- readAccessQuery
      r <- run(
        q"SELECT $columns FROM $existingCollectionName WHERE _id = $organizationId AND $accessQuery"
          .as[OrganizationsRow]
      )
      parsed <- parseFirst(r, organizationId)
    } yield parsed

  def insertOne(o: Organization): Fox[Unit] =
    for {
      _ <- run(q"""INSERT INTO webknossos.organizations
                   (_id, additionalInformation, logoUrl, name, _rootFolder,
                   newUserMailingList, enableAutoVerify,
                   pricingplan, aiPlan, paidUntil, includedusers, includedstorage, lastTermsOfServiceAcceptanceTime, lastTermsOfServiceAcceptanceVersion, created, isDeleted, _partner)
                   VALUES
                   (${o._id}, ${o.additionalInformation}, ${o.logoUrl}, ${o.name}, ${o._rootFolder},
                   ${o.newUserMailingList}, ${o.enableAutoVerify},
                   ${o.pricingPlan}, ${o.aiPlan}, ${o.paidUntil}, ${o.includedUsers}, ${o.includedStorageBytes}, ${o.lastTermsOfServiceAcceptanceTime},
                   ${o.lastTermsOfServiceAcceptanceVersion}, ${o.created}, ${o.isDeleted}, ${o._partner})
            """.asUpdate)
    } yield ()

  def deleteOne(organizationId: String): Fox[Unit] =
    for {
      _ <- run(q"""UPDATE webknossos.organizations SET isDeleted = TRUE WHERE _id = $organizationId""".asUpdate)
    } yield ()

  def findOrganizationTeamId(organizationId: String): Fox[ObjectId] =
    for {
      rList <- run(q"SELECT _id FROM webknossos.organizationTeams WHERE _organization = $organizationId".as[String])
      r <- rList.headOption.toFox
      parsed <- ObjectId.fromString(r)
    } yield parsed

  def findOrganizationIdForAnnotation(annotationId: ObjectId): Fox[String] =
    for {
      rList <- run(q"""SELECT o._id
                       FROM webknossos.annotations_ a
                       JOIN webknossos.datasets_ d ON a._dataset = d._id
                       JOIN webknossos.organizations_ o ON d._organization = o._id
                       WHERE a._id = $annotationId""".as[String])
      r <- rList.headOption.toFox
    } yield r

  def findOrganizationIdForDataset(datasetId: ObjectId)(using ctx: DBAccessContext): Fox[String] =
    for {
      accessQuery <- readAccessQuery
      rList <- run(q"""SELECT o._id FROM webknossos.organizations_ o
                       JOIN webknossos.datasets_ d ON o._id = d._organization
                       WHERE d._id = $datasetId  WHERE $accessQuery""".as[String])
      r <- rList.headOption.toFox
    } yield r

  def updateFields(organizationId: String, name: String, newUserMailingList: String)(using
      ctx: DBAccessContext
  ): Fox[Unit] =
    for {
      _ <- assertUpdateAccess(organizationId)
      _ <- run(q"""UPDATE webknossos.organizations
                   SET
                     name = $name,
                     newUserMailingList = $newUserMailingList
                   WHERE _id = $organizationId""".asUpdate)
    } yield ()

  // Only super users may assign partners, so callers must check that before calling this.
  def updatePartner(organizationId: String, partnerId: Option[ObjectId]): Fox[Unit] =
    for {
      _ <- run(q"UPDATE webknossos.organizations SET _partner = $partnerId WHERE _id = $organizationId".asUpdate)
    } yield ()

  /* Replaces the used storage reports of an organization (or of one of its datasets, if datasetIdOpt is set) by new ones.
     Note that storage reports are separated into two tables; one for dataset mags and one for attachments.
     Reports of keptPaths are not deleted, so that paths that could not be measured this time keep their last
     known usage instead of temporarily counting as empty. This only applies while their last successful measurement
     is more recent than keptPathsMeasuredAfter, so that paths that can never be measured again (e.g. because their
     data is gone) do not count towards the used storage forever.
     Deleting and inserting in one transaction ensures that concurrent readers (e.g. the storage warning check)
     never see the reports half-replaced. */
  def replaceUsedStorage(
      organizationId: String,
      datasetIdOpt: Option[ObjectId],
      datasetMagReports: Seq[DatasetMagStorageReport],
      dataLayerAttachmentReports: Seq[DataLayerAttachmentStorageReport],
      keptPaths: Seq[String],
      keptPathsMeasuredAfter: Instant
  ): Fox[Unit] = {
    val scopePredicate = datasetIdOpt match {
      case Some(datasetId) => q"_dataset = $datasetId"
      case None            => q"_organization = $organizationId"
    }
    val keptPathsPredicate =
      if (keptPaths.isEmpty) q""
      else // one array parameter, as there may be many paths
        q"AND NOT (path = ANY(${keptPaths.distinct.toList}::TEXT[]) AND lastUpdated > $keptPathsMeasuredAfter)"
    val deleteQueries = Seq(
      q"""DELETE FROM webknossos.organization_usedStorage_mags
          WHERE $scopePredicate $keptPathsPredicate""".asUpdate,
      q"""DELETE FROM webknossos.organization_usedStorage_attachments
          WHERE $scopePredicate $keptPathsPredicate""".asUpdate
    )
    val datasetMagReportsQueries = datasetMagReports.map(r =>
      q"""
          INSERT INTO webknossos.organization_usedStorage_mags (
            _dataset, layerName, mag, path, _organization, usedStorageBytes, lastUpdated
          )
          VALUES (${r._dataset}, ${r.layerName}, ${r.mag}, ${r.path}, ${r._organization}, ${r.usedStorageBytes}, ${r.lastUpdated})
          ON CONFLICT (_dataset, layerName, mag)
          DO UPDATE SET
            path = EXCLUDED.path,
            _organization = EXCLUDED._organization,
            usedStorageBytes = EXCLUDED.usedStorageBytes,
            lastUpdated = EXCLUDED.lastUpdated;
          """.asUpdate
    )
    val dataLayerAttachmentReportsQueries = dataLayerAttachmentReports.map(r =>
      q"""
          INSERT INTO webknossos.organization_usedStorage_attachments (
            _dataset, layerName, name, path, type, _organization, usedStorageBytes, lastUpdated
          )
          VALUES (${r._dataset}, ${r.layerName}, ${r.name}, ${r.path}, ${r.`type`}, ${r._organization}, ${r.usedStorageBytes}, ${r.lastUpdated})
          ON CONFLICT  (_dataset, layerName, name, type)
          DO UPDATE SET
            path = EXCLUDED.path,
            _organization = EXCLUDED._organization,
            usedStorageBytes = EXCLUDED.usedStorageBytes,
            lastUpdated = EXCLUDED.lastUpdated;
          """.asUpdate
    )

    for {
      _ <- run(
        DBIO.sequence(deleteQueries ++ datasetMagReportsQueries ++ dataLayerAttachmentReportsQueries).transactionally
      )
    } yield ()
  }

  def updateLastStorageScanTime(organizationId: String, time: Instant): Fox[Unit] =
    for {
      _ <- run(q"UPDATE webknossos.organizations SET lastStorageScanTime = $time WHERE _id = $organizationId".asUpdate)
    } yield ()

  def getUsedStorage(organizationId: String): Fox[Long] =
    for {
      rows <- run(q"""SELECT COALESCE(SUM(usedStorageBytes), 0) AS totalStorage
              FROM (
                SELECT usedStorageBytes
                  FROM webknossos.organization_usedStorage_mags
                WHERE _organization = $organizationId

                UNION ALL

                SELECT usedStorageBytes
                FROM webknossos.organization_usedStorage_attachments
                WHERE _organization = $organizationId
              ) AS combined;
      """.as[Long])
      firstRow <- rows.headOption.toFox
    } yield firstRow

  def getUsedStorageForDataset(datasetId: ObjectId): Fox[Long] =
    for {
      rows <- run(q"""SELECT COALESCE(SUM(usedStorageBytes), 0) AS totalStorage
              FROM (
                SELECT usedStorageBytes
                  FROM webknossos.organization_usedStorage_mags
                WHERE _dataset = $datasetId

                UNION ALL

                SELECT usedStorageBytes
                FROM webknossos.organization_usedStorage_attachments
                WHERE _dataset = $datasetId
              ) AS combined;
      """.as[Long])
      firstRow <- rows.headOption.toFox
    } yield firstRow

  def findNotRecentlyScanned(rescanInterval: FiniteDuration, limit: Int): Fox[List[Organization]] =
    for {
      rows <- run(q"""
                  SELECT $columns
                  FROM $existingCollectionName
                  WHERE lastStorageScanTime < ${Instant.now - rescanInterval}
                  ORDER BY lastStorageScanTime
                  LIMIT $limit
                  """.as[OrganizationsRow])
      parsed <- parseAll(rows)
    } yield parsed

  def acceptTermsOfService(organizationId: String, version: Int, timestamp: Instant)(using
      ctx: DBAccessContext
  ): Fox[Unit] =
    for {
      _ <- assertUpdateAccess(organizationId)
      _ <- run(q"""UPDATE webknossos.organizations
                   SET
                     lastTermsOfServiceAcceptanceTime = $timestamp,
                     lastTermsOfServiceAcceptanceVersion = $version
                   WHERE _id = $organizationId""".asUpdate)
    } yield ()

  def getUsedStorageMagDetailsForDataset(datasetId: ObjectId): Fox[List[(String, String, Long, Instant)]] = {
    implicit val gr: GetResult[(String, String, Long, Instant)] =
      r => (r.nextString(), r.nextString(), r.nextLong(), GetInstant(r))
    for {
      rows <- run(q"""SELECT layerName,
                   CONCAT((mag).x::INT, '-', (mag).y::INT, '-', (mag).z::INT),
                   usedStorageBytes,
                   lastUpdated
            FROM webknossos.organization_usedStorage_mags
            WHERE _dataset = $datasetId""".as[(String, String, Long, Instant)])
    } yield rows.toList
  }

  def getUsedStorageAttachmentDetailsForDataset(
      datasetId: ObjectId
  ): Fox[List[(String, String, String, Long, Instant)]] = {
    implicit val gr: GetResult[(String, String, String, Long, Instant)] =
      r => (r.nextString(), r.nextString(), r.nextString(), r.nextLong(), GetInstant(r))
    for {
      rows <- run(q"""SELECT layerName, name, type, usedStorageBytes, lastUpdated
            FROM webknossos.organization_usedStorage_attachments
            WHERE _dataset = $datasetId""".as[(String, String, String, Long, Instant)])
    } yield rows.toList
  }

  // While organizationId is not a valid ObjectId, we wrap it here to pass it to the generic assertUpdateAccess.
  // There, no properties of the ObjectId are used other than its string content.
  private def assertUpdateAccess(organizationId: String)(using ctx: DBAccessContext): Fox[Unit] =
    assertUpdateAccess(ObjectId(organizationId))

  def updatePlan(organizationId: String, planUpdate: OrganizationPlanUpdate): Fox[Unit] =
    for {
      _ <- Fox.runOptional(planUpdate.pricingPlan)(newPricingPlan =>
        run(q"UPDATE webknossos.organizations SET pricingPlan = $newPricingPlan WHERE _id = $organizationId".asUpdate)
      )
      _ <- Fox.runIf(planUpdate.paidUntilChanged)(
        run(
          q"""UPDATE webknossos.organizations SET paidUntil = ${planUpdate.paidUntilFlat} WHERE _id = $organizationId""".asUpdate
        )
      )
      _ <- Fox.runIf(planUpdate.includedUsersChanged)(
        run(
          q"""UPDATE webknossos.organizations SET includedUsers = ${planUpdate.includedUsersFlat} WHERE _id = $organizationId""".asUpdate
        )
      )
      _ <- Fox.runIf(planUpdate.includedStorageChanged)(
        run(
          q"""UPDATE webknossos.organizations SET includedStorage = ${planUpdate.includedStorageFlat} WHERE _id = $organizationId""".asUpdate
        )
      )
      _ <- Fox.runIf(planUpdate.aiPlanChanged)(
        run(
          q"""UPDATE webknossos.organizations SET aiPlan = ${planUpdate.aiPlanFlat} WHERE _id = $organizationId""".asUpdate
        )
      )
    } yield ()

  def insertPlanUpdate(organizationId: String, planUpdate: OrganizationPlanUpdate): Fox[Unit] =
    for {
      _ <- run(q"""INSERT INTO webknossos.organization_plan_updates(
                     _organization, description, pricingPlan,
                     aiPlan, aiPlanChanged,
                     paidUntil, paidUntilChanged,
                     includedUsers, includedUsersChanged,
                     includedStorage, includedStorageChanged,
                     created
                   )
                   VALUES(
                     $organizationId, ${planUpdate.description}, ${planUpdate.pricingPlan},
                     ${planUpdate.aiPlanFlat}, ${planUpdate.aiPlanChanged},
                     ${planUpdate.paidUntilFlat}, ${planUpdate.paidUntilChanged},
                     ${planUpdate.includedUsersFlat}, ${planUpdate.includedUsersChanged},
                     ${planUpdate.includedStorageFlat}, ${planUpdate.includedStorageChanged},
                     ${planUpdate.created}
                   )
          """.asUpdate)
    } yield ()

  private def parsePlanUpdate(row: OrganizationPlanUpdatesRow): Fox[OrganizationPlanUpdate] =
    for {
      pricingPlan: Option[PricingPlan] <- Fox.runOptional(row.pricingplan)(pricingPlanStr =>
        PricingPlan.fromString(pricingPlanStr).toFox
      )
      aiPlanParsed: Option[AiPlan] <- Fox.runOptional(row.aiplan)(aiPlanStr => AiPlan.fromString(aiPlanStr).toFox)
      aiPlan = if (row.aiplanchanged) Some(aiPlanParsed) else None
      paidUntil = if (row.paiduntilchanged) Some(row.paiduntil.map(Instant.fromSql)) else None
      includedStorageBytes = if (row.includedstoragechanged) Some(row.includedstorage.map(ByteCount(_))) else None
      includedUsers = if (row.includeduserschanged) Some(row.includedusers) else None
    } yield OrganizationPlanUpdate(
      row._organization,
      row.description,
      pricingPlan,
      aiPlan,
      paidUntil,
      includedUsers,
      includedStorageBytes,
      Instant.fromSql(row.created)
    )

  def findPlanUpdates(organizationId: String): Fox[Seq[OrganizationPlanUpdate]] =
    for {
      rows <- run(
        q"""SELECT _organization, description, pricingPlan, aiPlan, aiPlanChanged, paidUntil, paidUntilChanged,
                              includedUsers, includedUsersChanged, includedStorage, includedStorageChanged, created
                      FROM webknossos.organization_plan_updates
                      WHERE _organization = $organizationId
                      ORDER BY created
         """.as[OrganizationPlanUpdatesRow]
      )
      parsed <- Fox.serialCombined(rows)(parsePlanUpdate)
    } yield parsed

  def findAllWithPlanExpiringBefore(expiryThreshold: Instant): Fox[List[Organization]] =
    for {
      rows <- run(q"""SELECT $columns
                      FROM $existingCollectionName
                      WHERE paidUntil IS NOT NULL
                      AND paidUntil > NOW()
                      AND paidUntil <= $expiryThreshold
                      AND pricingPlan NOT IN (${PricingPlan.Personal}, ${PricingPlan.Open_Source})
                      ORDER BY paidUntil""".as[OrganizationsRow])
      parsed <- parseAll(rows)
    } yield parsed

  /* Records that the organization was notified by email about the given thresholds of the given type.
     Rows that are already present are skipped, so the returned count is the number of thresholds that
     were not recorded before. Callers use it to decide whether the email still needs to be sent. */
  def insertNotifiedEmailThresholds(
      organizationId: String,
      emailThresholdType: EmailThresholdType,
      thresholds: Seq[Int]
  ): Fox[Int] =
    if (thresholds.isEmpty) Fox.successful(0)
    else {
      val values = SqlToken.joinBySeparator(
        thresholds.map(threshold => q"($organizationId, $emailThresholdType, $threshold)"),
        ", "
      )
      run(q"""INSERT INTO webknossos.organization_notifiedEmailThresholds(_organization, emailThresholdType, threshold)
              VALUES $values
              ON CONFLICT DO NOTHING""".asUpdate)
    }

  /* Counts one more consecutive storage scan in which the usage was clearly below the given thresholds and re-arms
     those that were below for rearmAfterScans scans in a row, so that crossing them again sends a new email. */
  def countScanBelowRearmLevel(
      organizationId: String,
      emailThresholdType: EmailThresholdType,
      thresholds: Seq[Int],
      rearmAfterScans: Int
  ): Fox[Unit] =
    if (thresholds.isEmpty) Fox.successful(())
    else
      for {
        _ <- run(
          DBIO
            .sequence(
              Seq(
                q"""UPDATE webknossos.organization_notifiedEmailThresholds
                    SET scansBelowRearmLevel = scansBelowRearmLevel + 1
                    WHERE _organization = $organizationId
                    AND emailThresholdType = $emailThresholdType
                    AND threshold IN ${SqlToken.tupleFromList(thresholds.toList)}""".asUpdate,
                q"""DELETE FROM webknossos.organization_notifiedEmailThresholds
                    WHERE _organization = $organizationId
                    AND emailThresholdType = $emailThresholdType
                    AND threshold IN ${SqlToken.tupleFromList(thresholds.toList)}
                    AND scansBelowRearmLevel >= $rearmAfterScans""".asUpdate
              )
            )
            .transactionally
        )
      } yield ()

  // Restarts counting the scans below the re-arm level of the given thresholds, see countScanBelowRearmLevel.
  def resetScansBelowRearmLevel(
      organizationId: String,
      emailThresholdType: EmailThresholdType,
      thresholds: Seq[Int]
  ): Fox[Unit] =
    if (thresholds.isEmpty) Fox.successful(())
    else
      for {
        _ <- run(q"""UPDATE webknossos.organization_notifiedEmailThresholds
                     SET scansBelowRearmLevel = 0
                     WHERE _organization = $organizationId
                     AND emailThresholdType = $emailThresholdType
                     AND threshold IN ${SqlToken.tupleFromList(thresholds.toList)}
                     AND scansBelowRearmLevel > 0""".asUpdate)
      } yield ()

  /* Re-arms the plan expiry reminders of all organizations whose expiry date is further away again than the
     reminder's lead time, e.g. because the plan was extended or made unlimited. This is the complement of
     PricingPlanExpiryReminderService.crossedLeadTimesDays: ceil(daysRemaining) > leadTime ⇔ paidUntil > now + leadTime.
     Checking the current expiry date (instead of hooking into plan updates) also covers unchanged dates being
     sent again and dates changed by other means. */
  def deleteNotifiedPlanExpiryThresholdsNotCrossedAnyMore(now: Instant): Fox[Unit] =
    for {
      _ <- run(q"""DELETE FROM webknossos.organization_notifiedEmailThresholds t
                   USING webknossos.organizations o
                   WHERE t._organization = o._id
                   AND t.emailThresholdType = ${EmailThresholdType.PlanExpiry}
                   AND (o.paidUntil IS NULL OR o.paidUntil > $now + t.threshold * INTERVAL '1 day')""".asUpdate)
    } yield ()

}
