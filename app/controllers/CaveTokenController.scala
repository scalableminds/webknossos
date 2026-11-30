package controllers

import com.scalableminds.util.Msg
import com.scalableminds.util.objectid.ObjectId
import com.scalableminds.util.tools.{Fox, JsonAutoFormat}
import com.scalableminds.util.tools.Fox.toFox
import com.scalableminds.webknossos.datastore.storage.{DataVaultCredential, XAuthTokenCredential}
import models.dataset.DataStoreService
import models.dataset.credential.CredentialDAO
import play.api.libs.json.Json
import play.api.mvc.{Action, AnyContent, PlayBodyParsers}
import play.silhouette.api.Silhouette
import security.{WkEnv, WkSilhouetteEnvironment}

import javax.inject.Inject
import scala.concurrent.ExecutionContext

case class CaveTokenParameters(token: String) derives JsonAutoFormat

/** A user's own CAVE token. Edits of a CAVE graph are sent with the token of the person who makes them, because CAVE
  * records who edited. The datastore fetches it for the user behind an edit request. Spike: no UI, only these routes.
  */
class CaveTokenController @Inject() (
    credentialDAO: CredentialDAO,
    dataStoreService: DataStoreService,
    wkSilhouetteEnvironment: WkSilhouetteEnvironment,
    sil: Silhouette[WkEnv]
)(implicit ec: ExecutionContext, bodyParsers: PlayBodyParsers)
    extends Controller {

  private val bearerTokenService = wkSilhouetteEnvironment.combinedAuthenticatorService.tokenAuthenticatorService

  def set: Action[CaveTokenParameters] = sil.SecuredAction.fox(validateJson[CaveTokenParameters]) { implicit request =>
    val user = request.identity
    for {
      _ <- Fox.fromBool(request.body.token.trim.nonEmpty) ?~> "The CAVE token must not be empty."
      _ <- credentialDAO.deleteCaveTokensOf(user._id)
      _ <- credentialDAO.insertOne(
        ObjectId.generate,
        XAuthTokenCredential(
          CredentialDAO.caveTokenName,
          request.body.token.trim,
          Some(user._id.toString),
          Some(user._organization)
        )
      )
    } yield Ok
  }

  def findForDatastore(name: String, key: String, token: Option[String]): Action[AnyContent] = Action.fox { _ =>
    dataStoreService.validateAccess(name, key) { _ =>
      for {
        user <- bearerTokenService.userForTokenOpt(token) ?~> Msg.notAllowed ~> FORBIDDEN
        caveToken <- credentialDAO.findCaveTokenOf(user._id) ?~> "No CAVE token stored for this user." ~> NOT_FOUND
      } yield Ok(Json.toJson(caveToken: DataVaultCredential))
    }
  }
}
