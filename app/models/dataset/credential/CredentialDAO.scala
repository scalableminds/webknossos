package models.dataset.credential

import com.scalableminds.util.tools.{Fox, JsonHelper}
import com.scalableminds.util.tools.Fox.toFox
import com.scalableminds.webknossos.datastore.storage.{
  CredentialType,
  DataVaultCredential,
  GoogleServiceAccountCredential,
  HttpBasicAuthCredential,
  S3AccessKeyCredential,
  XAuthTokenCredential
}
import com.scalableminds.webknossos.schema.Tables.{Credentials, CredentialsRow}
import play.api.libs.json.JsValue
import utils.sql.{SecuredSQLDAO, SqlClient, SqlToken}
import com.scalableminds.util.objectid.ObjectId

import javax.inject.Inject
import scala.concurrent.ExecutionContext

class CredentialDAO @Inject() (sqlClient: SqlClient)(implicit ec: ExecutionContext) extends SecuredSQLDAO(sqlClient) {
  protected val collection = Credentials

  protected def columnsList: List[String] = collection.baseTableRow.create_*.map(_.name).toList
  override protected def collectionName: SqlToken = SqlToken.raw("credentials")
  def columns: SqlToken = SqlToken.raw(columnsList.mkString(", "))

  private def parseAsHttpBasicAuthCredential(r: CredentialsRow): Fox[HttpBasicAuthCredential] =
    for {
      username <- r.identifier.toFox
      password <- r.secret.toFox
    } yield HttpBasicAuthCredential(
      r.name,
      username,
      password,
      Some(r._user),
      Some(r._organization)
    )

  private def parseAsS3AccessKeyCredential(r: CredentialsRow): Fox[S3AccessKeyCredential] =
    for {
      keyId <- r.identifier.toFox
      key <- r.secret.toFox
    } yield S3AccessKeyCredential(
      r.name,
      keyId,
      key,
      Some(r._user),
      Some(r._organization)
    )

  private def parseAsGoogleServiceAccountCredential(r: CredentialsRow): Fox[GoogleServiceAccountCredential] =
    for {
      secret <- r.secret.toFox
      secretJson <- JsonHelper.parseAs[JsValue](secret).toFox
    } yield GoogleServiceAccountCredential(
      r.name,
      secretJson,
      Some(r._user),
      Some(r._organization)
    )

  def insertOne(_id: ObjectId, credential: HttpBasicAuthCredential): Fox[Unit] =
    for {
      _ <- credential.assertScopedToUserAndOrga
      _ <- run(
        q"""INSERT INTO webknossos.credentials(_id, type, name, identifier, secret, _user, _organization)
                   VALUES(${_id}, ${CredentialType.HttpBasicAuth}, ${credential.name}, ${credential.username}, ${credential.password}, ${credential.user}, ${credential.organization})""".asUpdate
      )
    } yield ()

  private def parseAsXAuthTokenCredential(r: CredentialsRow): Fox[XAuthTokenCredential] =
    for {
      tokenValue <- r.secret.toFox
    } yield XAuthTokenCredential(
      r.name,
      tokenValue,
      Some(r._user),
      Some(r._organization)
    )

  def insertOne(_id: ObjectId, credential: S3AccessKeyCredential): Fox[Unit] =
    for {
      _ <- credential.assertScopedToUserAndOrga
      _ <- run(
        q"""INSERT INTO webknossos.credentials(_id, type, name, identifier, secret, _user, _organization)
                   VALUES(${_id}, ${CredentialType.S3AccessKey}, ${credential.name}, ${credential.accessKeyId}, ${credential.secretAccessKey}, ${credential.user}, ${credential.organization})""".asUpdate
      )
    } yield ()

  def insertOne(_id: ObjectId, credential: GoogleServiceAccountCredential): Fox[Unit] =
    for {
      _ <- credential.assertScopedToUserAndOrga
      _ <- run(
        q"""INSERT INTO webknossos.credentials(_id, type, name, secret, _user, _organization)
                   VALUES(${_id}, ${CredentialType.GoogleServiceAccount}, ${credential.name}, ${credential.secretJson.toString}, ${credential.user}, ${credential.organization})""".asUpdate
      )
    } yield ()

  def insertOne(_id: ObjectId, credential: XAuthTokenCredential): Fox[Unit] =
    for {
      _ <- credential.assertScopedToUserAndOrga
      _ <- run(
        q"""INSERT INTO webknossos.credentials(_id, type, name, secret, _user, _organization)
                   VALUES(${_id}, ${CredentialType.HttpToken}, ${credential.name}, ${credential.tokenValue}, ${credential.user}, ${credential.organization})""".asUpdate
      )
    } yield ()

  /** A user's own CAVE token, stored as a token credential with this name. One per user; storing a new one replaces it.
    * Spike limitation: one token for all CAVE servers, which holds as long as they share one auth server.
    */
  def findCaveTokenOf(userId: ObjectId): Fox[XAuthTokenCredential] =
    for {
      rows <- run(q"""SELECT $columns FROM webknossos.credentials_
                    WHERE _user = $userId
                    AND name = ${CredentialDAO.caveTokenName}
                    AND type = ${CredentialType.HttpToken}
                    ORDER BY created DESC LIMIT 1""".as[CredentialsRow])
      row <- rows.headOption.toFox
      parsed <- parseAsXAuthTokenCredential(row)
    } yield parsed

  def deleteCaveTokensOf(userId: ObjectId): Fox[Unit] =
    for {
      _ <- run(q"""UPDATE webknossos.credentials SET isDeleted = TRUE
                 WHERE _user = $userId
                 AND name = ${CredentialDAO.caveTokenName}
                 AND type = ${CredentialType.HttpToken}""".asUpdate)
    } yield ()

  def findOne(id: ObjectId): Fox[DataVaultCredential] =
    for {
      r <- run(q"SELECT $columns FROM webknossos.credentials_ WHERE _id = $id".as[CredentialsRow])
      firstRow <- r.headOption.toFox
      parsed <- parseAnyCredential(firstRow)
    } yield parsed

  private def parseAnyCredential(r: CredentialsRow): Fox[DataVaultCredential] =
    for {
      typeParsed <- CredentialType.fromString(r.`type`).toFox
      parsed <- typeParsed match {
        case CredentialType.HttpBasicAuth        => parseAsHttpBasicAuthCredential(r)
        case CredentialType.S3AccessKey          => parseAsS3AccessKeyCredential(r)
        case CredentialType.GoogleServiceAccount => parseAsGoogleServiceAccountCredential(r)
        case CredentialType.HttpToken            => parseAsXAuthTokenCredential(r)
        // Keep in sync with config reader methods in CredentialConfigReader
        case _ => Fox.failure(s"Unknown credential type: ${r.`type`}")
      }
    } yield parsed
}

object CredentialDAO {
  val caveTokenName = "CAVE token"
}
