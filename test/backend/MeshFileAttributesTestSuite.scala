package backend

import com.scalableminds.util.geometry.Vec3Int
import com.scalableminds.webknossos.datastore.services.mesh.MeshFileAttributes
import org.scalatest.wordspec.AnyWordSpec
import play.api.libs.json.{JsObject, Json}

class MeshFileAttributesTestSuite extends AnyWordSpec {

  private def parseWith(extraAttributes: JsObject): MeshFileAttributes =
    Json
      .obj(
        "attributes" -> Json.obj(
          "voxelytics" -> Json.obj(
            "artifact_schema_version" -> 10,
            "artifact_attributes" -> (Json.obj(
              "mesh_format" -> "draco",
              "lod_scale_multiplier" -> 1.0,
              "transform" -> Json.arr(Json.arr(1.0, 0.0, 0.0, 0.0)),
              "mapping_name" -> "agglomerate_view_30"
            ) ++ extraAttributes)
          )
        )
      )
      .as[MeshFileAttributes]

  "MeshFileAttributes" should {
    "read the mag" in
      assert(parseWith(Json.obj("mag" -> Json.arr(2, 2, 1))).mag.contains(Vec3Int(2, 2, 1)))

    "still be readable if the mag is missing or malformed" in {
      assert(parseWith(Json.obj()).mag.isEmpty)
      assert(parseWith(Json.obj("mag" -> "2-2-1")).mag.isEmpty)
      assert(parseWith(Json.obj("mag" -> Json.arr(2, 2))).mag.isEmpty)
    }
  }
}
