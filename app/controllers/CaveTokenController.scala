package controllers

import com.scalableminds.util.Msg
import com.scalableminds.util.objectid.ObjectId
import com.scalableminds.util.tools.{Fox, JsonAutoFormat}
import com.scalableminds.util.tools.Fox.toFox
import com.scalableminds.webknossos.datastore.storage.{DataVaultCredential, XAuthTokenCredential}
import com.scalableminds.util.accesscontext.AuthorizedAccessContext
import models.dataset.{DataStoreService, DatasetDAO}
import models.dataset.credential.CredentialDAO
import play.api.libs.json.{JsArray, Json}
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
    datasetDAO: DatasetDAO,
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

  /** The CAVE token of the user behind an edit of the dataset's CAVE graph. Only handed out if the dataset allows
    * editing its CAVE graph from WEBKNOSSOS (off by default, see CaveTokenController.isCaveEditingAllowed).
    */
  def findForDatastore(name: String, key: String, token: Option[String], datasetId: ObjectId): Action[AnyContent] =
    Action.fox { _ =>
      dataStoreService.validateAccess(name, key) { _ =>
        for {
          user <- bearerTokenService.userForTokenOpt(token) ?~> Msg.notAllowed ~> FORBIDDEN
          dataset <- datasetDAO.findOne(datasetId)(using AuthorizedAccessContext(user)) ?~>
            Msg.Dataset.notFound(datasetId) ~> NOT_FOUND
          _ <- Fox.fromBool(CaveTokenController.isCaveEditingAllowed(dataset.metadata)) ?~>
            CaveTokenController.caveEditingSwitchedOff ~> FORBIDDEN
          caveToken <- credentialDAO.findCaveTokenOf(user._id) ?~> "No CAVE token stored for this user." ~> NOT_FOUND
        } yield Ok(Json.toJson(caveToken: DataVaultCredential))
      }
    }
}

object CaveTokenController {

  /* Editing a CAVE graph from WEBKNOSSOS changes a graph that many people use, so it is off unless someone who may edit
     the dataset switches it on. Spike: the switch is a dataset metadata entry, which needs no schema change. */
  private val allowCaveEditingKey = "allowCaveEditing"

  val caveEditingSwitchedOff: String =
    "Editing the CAVE graph from WEBKNOSSOS is switched off for this dataset. Someone who may edit the dataset can " +
      s"switch it on: add the metadata entry “$allowCaveEditingKey” with the value “true” in the dataset settings."

  def isCaveEditingAllowed(metadata: JsArray): Boolean =
    metadata.value.exists(entry =>
      (entry \ "key").asOpt[String].contains(allowCaveEditingKey) &&
        (entry \ "value").asOpt[String].exists(_.trim.equalsIgnoreCase("true"))
    )
}
