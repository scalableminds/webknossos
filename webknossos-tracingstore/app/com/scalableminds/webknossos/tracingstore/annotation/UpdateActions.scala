package com.scalableminds.webknossos.tracingstore.annotation

import com.scalableminds.util.objectid.ObjectId
import com.scalableminds.util.tools.JsonAutoFormat
import com.scalableminds.webknossos.tracingstore.tracings.IdWithBoolUtils
import com.scalableminds.webknossos.tracingstore.tracings.editablemapping.{
  MergeAgglomerateUpdateAction,
  SplitAgglomerateUpdateAction
}
import com.scalableminds.webknossos.tracingstore.tracings.skeleton.updating.*
import com.scalableminds.webknossos.tracingstore.tracings.volume.*
import play.api.libs.json.*

trait UpdateAction {
  def actionTimestamp: Option[Long]

  def withTimestamp(timestamp: Long): UpdateAction

  def withInfo(info: Option[String]): UpdateAction

  def withAuthorId(authorId: Option[ObjectId]): UpdateAction

  def truncated: UpdateAction = withInfo(None)

  def isViewOnlyChange: Boolean = false
}

trait ApplyImmediatelyUpdateAction extends UpdateAction

trait UserStateUpdateAction extends UpdateAction with IdWithBoolUtils

trait LayerUpdateAction extends UpdateAction {
  def actionTracingId: String
  def withActionTracingId(newTracingId: String): LayerUpdateAction
}

object UpdateAction {

  implicit object updateActionFormat extends Format[UpdateAction] {
    override def reads(json: JsValue): JsResult[UpdateAction] =
      if ((json \ "isCompacted").asOpt[Boolean].getOrElse(false)) {
        deserialize[CompactVolumeUpdateAction](json)
      } else {
        for {
          jsonValue <- (json \ "value").validate[JsObject]
          name <- (json \ "name").validate[String]
          action <- deserializeByName(name, jsonValue)
        } yield action
      }

    private def deserializeByName(name: String, jsonValue: JsObject): JsResult[UpdateAction] =
      name match {
        // Skeleton
        case "createTree"        => deserialize[CreateTreeSkeletonAction](jsonValue)
        case "deleteTree"        => deserialize[DeleteTreeSkeletonAction](jsonValue)
        case "updateTree"        => deserialize[UpdateTreeSkeletonAction](jsonValue)
        case "mergeTree"         => deserialize[MergeTreeSkeletonAction](jsonValue)
        case "moveTreeComponent" => deserialize[MoveTreeComponentSkeletonAction](jsonValue)
        case "createNode"        => deserialize[CreateNodeSkeletonAction](jsonValue, shouldTransformPositions = true)
        case "deleteNode"        => deserialize[DeleteNodeSkeletonAction](jsonValue)
        case "updateNode"        => deserialize[UpdateNodeSkeletonAction](jsonValue, shouldTransformPositions = true)
        case "createEdge"        => deserialize[CreateEdgeSkeletonAction](jsonValue)
        case "deleteEdge"        => deserialize[DeleteEdgeSkeletonAction](jsonValue)
        case "updateTreeGroups"  => deserialize[UpdateTreeGroupsSkeletonAction](jsonValue)
        case "updateTreeGroupsExpandedState" => deserialize[UpdateTreeGroupsExpandedStateSkeletonAction](jsonValue)
        case "updateSkeletonTracing"         => deserialize[UpdateTracingSkeletonAction](jsonValue)
        case "updateTreeVisibility"          => deserialize[UpdateTreeVisibilitySkeletonAction](jsonValue)
        case "updateTreeGroupVisibility"     => deserialize[UpdateTreeGroupVisibilitySkeletonAction](jsonValue)
        case "updateTreeEdgesVisibility"     => deserialize[UpdateTreeEdgesVisibilitySkeletonAction](jsonValue)
        case "updateUserBoundingBoxesInSkeletonTracing" =>
          deserialize[UpdateUserBoundingBoxesSkeletonAction](jsonValue)
        case "addUserBoundingBoxInSkeletonTracing"    => deserialize[AddUserBoundingBoxSkeletonAction](jsonValue)
        case "deleteUserBoundingBoxInSkeletonTracing" => deserialize[DeleteUserBoundingBoxSkeletonAction](jsonValue)
        case "updateUserBoundingBoxInSkeletonTracing" =>
          deserialize[UpdateUserBoundingBoxSkeletonAction](jsonValue)
        case "updateUserBoundingBoxVisibilityInSkeletonTracing" =>
          deserialize[UpdateUserBoundingBoxVisibilitySkeletonAction](jsonValue)
        case "updateActiveNode" => deserialize[UpdateActiveNodeSkeletonAction](jsonValue)

        // Volume
        case "updateBucket"                       => deserialize[EagerUpdateBucketVolumeAction](jsonValue)
        case "updateBucketPartial"                => deserialize[UpdateBucketPartialVolumeAction](jsonValue)
        case "invalidateUpdateActionsFromVersion" =>
          deserialize[InvalidateUpdateActionsFromVersionVolumeAction](jsonValue)
        case "revalidateUpdateActionsFromVersion" =>
          deserialize[RevalidateUpdateActionsFromVersionVolumeAction](jsonValue)
        case "updateVolumeTracing"              => deserialize[UpdateTracingVolumeAction](jsonValue)
        case "updateLargestSegmentId"           => deserialize[UpdateLargestSegmentIdVolumeAction](jsonValue)
        case "updateVolumeBucketDataHasChanged" =>
          deserialize[UpdateVolumeBucketDataHasChangedVolumeAction](jsonValue)
        case "updateUserBoundingBoxesInVolumeTracing" =>
          deserialize[UpdateUserBoundingBoxesVolumeAction](jsonValue)
        case "addUserBoundingBoxInVolumeTracing"    => deserialize[AddUserBoundingBoxVolumeAction](jsonValue)
        case "deleteUserBoundingBoxInVolumeTracing" => deserialize[DeleteUserBoundingBoxVolumeAction](jsonValue)
        case "updateUserBoundingBoxInVolumeTracing" =>
          deserialize[UpdateUserBoundingBoxVolumeAction](jsonValue)
        case "updateUserBoundingBoxVisibilityInVolumeTracing" =>
          deserialize[UpdateUserBoundingBoxVisibilityVolumeAction](jsonValue)
        case "removeFallbackLayer"              => deserialize[RemoveFallbackLayerVolumeAction](jsonValue)
        case "importVolumeTracing"              => deserialize[ImportVolumeDataVolumeAction](jsonValue)
        case "createSegment"                    => deserialize[CreateSegmentVolumeAction](jsonValue)
        case "updateSegment"                    => deserialize[LegacyUpdateSegmentVolumeAction](jsonValue)
        case "updateSegmentPartial"             => deserialize[UpdateSegmentPartialVolumeAction](jsonValue)
        case "updateMetadataOfSegment"          => deserialize[UpdateMetadataOfSegmentVolumeAction](jsonValue)
        case "updateSegmentGroups"              => deserialize[LegacyUpdateSegmentGroupsVolumeAction](jsonValue)
        case "upsertSegmentGroup"               => deserialize[UpsertSegmentGroupVolumeAction](jsonValue)
        case "deleteSegmentGroup"               => deserialize[DeleteSegmentGroupVolumeAction](jsonValue)
        case "updateSegmentGroupVisibility"     => deserialize[UpdateSegmentGroupVisibilityVolumeAction](jsonValue)
        case "updateSegmentVisibility"          => deserialize[UpdateSegmentVisibilityVolumeAction](jsonValue)
        case "updateSegmentGroupsExpandedState" =>
          deserialize[UpdateSegmentGroupsExpandedStateVolumeAction](jsonValue)
        case "mergeSegmentItems"     => deserialize[MergeSegmentItemsVolumeAction](jsonValue)
        case "deleteSegment"         => deserialize[DeleteSegmentVolumeAction](jsonValue)
        case "deleteSegmentData"     => deserialize[DeleteSegmentDataVolumeAction](jsonValue)
        case "updateMappingName"     => deserialize[UpdateMappingNameVolumeAction](jsonValue)
        case "addSegmentIndex"       => deserialize[AddSegmentIndexVolumeAction](jsonValue)
        case "updateActiveSegmentId" => deserialize[UpdateActiveSegmentIdVolumeAction](jsonValue)

        // Editable Mapping
        case "mergeAgglomerate" => deserialize[MergeAgglomerateUpdateAction](jsonValue)
        case "splitAgglomerate" => deserialize[SplitAgglomerateUpdateAction](jsonValue)

        // Annotation
        case "addLayerToAnnotation"       => deserialize[AddLayerAnnotationAction](jsonValue)
        case "deleteLayerFromAnnotation"  => deserialize[DeleteLayerAnnotationAction](jsonValue)
        case "updateLayerMetadata"        => deserialize[UpdateLayerMetadataAnnotationAction](jsonValue)
        case "updateMetadataOfAnnotation" => deserialize[UpdateMetadataAnnotationAction](jsonValue)
        case "revertToVersion"            => deserialize[RevertToVersionAnnotationAction](jsonValue)
        case "resetToBase"                => deserialize[ResetToBaseAnnotationAction](jsonValue)
        case "updateTdCamera"             => deserialize[UpdateTdCameraAnnotationAction](jsonValue)
        case "updateCamera"               => deserialize[UpdateCameraAnnotationAction](jsonValue)
        case "addBookmark"                => deserialize[AddBookmarkAnnotationAction](jsonValue)
        case "updateBookmark"             => deserialize[UpdateBookmarkAnnotationAction](jsonValue)
        case "deleteBookmark"             => deserialize[DeleteBookmarkAnnotationAction](jsonValue)
        case "updateMetadataOfBookmark"   => deserialize[UpdateMetadataOfBookmarkAnnotationAction](jsonValue)
        case "updateBookmarkState"        => deserialize[UpdateBookmarkStateAnnotationAction](jsonValue)
        case "updateBookmarkThumbnail"    => deserialize[UpdateBookmarkThumbnailAnnotationAction](jsonValue)

        case unknownAction: String => JsError(s"Invalid update action '$unknownAction'")
      }

    private def deserialize[T](json: JsValue, shouldTransformPositions: Boolean = false)(implicit
        tjs: Reads[T]
    ): JsResult[T] =
      if (shouldTransformPositions)
        json.transform(positionTransform).flatMap(_.validate[T])
      else
        json.validate[T]

    private val positionTransform =
      (JsPath \ "position").json.update(JsPath.read[List[Float]].map(position => Json.toJson(position.map(_.toInt))))

    override def writes(a: UpdateAction): JsValue = a match {
      // Skeleton
      case s: CreateTreeSkeletonAction =>
        Json.obj("name" -> "createTree", "value" -> Json.toJson(s))
      case s: DeleteTreeSkeletonAction =>
        Json.obj("name" -> "deleteTree", "value" -> Json.toJson(s))
      case s: UpdateTreeSkeletonAction =>
        Json.obj("name" -> "updateTree", "value" -> Json.toJson(s))
      case s: MergeTreeSkeletonAction =>
        Json.obj("name" -> "mergeTree", "value" -> Json.toJson(s))
      case s: MoveTreeComponentSkeletonAction =>
        Json.obj(
          "name" -> "moveTreeComponent",
          "value" -> Json.toJson(s)
        )
      case s: CreateNodeSkeletonAction =>
        Json.obj("name" -> "createNode", "value" -> Json.toJson(s))
      case s: DeleteNodeSkeletonAction =>
        Json.obj("name" -> "deleteNode", "value" -> Json.toJson(s))
      case s: UpdateNodeSkeletonAction =>
        Json.obj("name" -> "updateNode", "value" -> Json.toJson(s))
      case s: CreateEdgeSkeletonAction =>
        Json.obj("name" -> "createEdge", "value" -> Json.toJson(s))
      case s: DeleteEdgeSkeletonAction =>
        Json.obj("name" -> "deleteEdge", "value" -> Json.toJson(s))
      case s: UpdateTreeGroupsSkeletonAction =>
        Json.obj(
          "name" -> "updateTreeGroups",
          "value" -> Json.toJson(s)
        )
      case s: UpdateTreeGroupsExpandedStateSkeletonAction =>
        Json.obj(
          "name" -> "updateTreeGroupsExpandedState",
          "value" -> Json.toJson(s)
        )
      case s: UpdateTracingSkeletonAction =>
        Json.obj(
          "name" -> "updateSkeletonTracing",
          "value" -> Json.toJson(s)
        )
      case s: UpdateActiveNodeSkeletonAction =>
        Json.obj(
          "name" -> "updateActiveNode",
          "value" -> Json.toJson(s)
        )
      case s: UpdateTreeVisibilitySkeletonAction =>
        Json.obj(
          "name" -> "updateTreeVisibility",
          "value" -> Json.toJson(s)
        )
      case s: UpdateTreeGroupVisibilitySkeletonAction =>
        Json.obj(
          "name" -> "updateTreeGroupVisibility",
          "value" -> Json.toJson(s)
        )
      case s: UpdateTreeEdgesVisibilitySkeletonAction =>
        Json.obj(
          "name" -> "updateTreeEdgesVisibility",
          "value" -> Json.toJson(s)
        )
      case s: UpdateUserBoundingBoxesSkeletonAction =>
        Json.obj(
          "name" -> "updateUserBoundingBoxesInSkeletonTracing",
          "value" -> Json.toJson(s)
        )
      case s: AddUserBoundingBoxSkeletonAction =>
        Json.obj(
          "name" -> "addUserBoundingBoxInSkeletonTracing",
          "value" -> Json.toJson(s)
        )
      case s: DeleteUserBoundingBoxSkeletonAction =>
        Json.obj(
          "name" -> "deleteUserBoundingBoxInSkeletonTracing",
          "value" -> Json.toJson(s)
        )
      case s: UpdateUserBoundingBoxSkeletonAction =>
        Json.obj(
          "name" -> "updateUserBoundingBoxInSkeletonTracing",
          "value" -> Json.toJson(s)(using UpdateUserBoundingBoxSkeletonAction.jsonFormat)
        )
      case s: UpdateUserBoundingBoxVisibilitySkeletonAction =>
        Json.obj(
          "name" -> "updateUserBoundingBoxVisibilityInSkeletonTracing",
          "value" -> Json.toJson(s)
        )

      // Volume
      case s: EagerUpdateBucketVolumeAction =>
        Json.obj("name" -> "updateBucket", "value" -> Json.toJson(s))
      case s: UpdateBucketPartialVolumeAction =>
        Json.obj("name" -> "updateBucketPartial", "value" -> Json.toJson(s))
      case s: InvalidateUpdateActionsFromVersionVolumeAction =>
        Json.obj("name" -> "invalidateUpdateActionsFromVersion", "value" -> Json.toJson(s))
      case s: RevalidateUpdateActionsFromVersionVolumeAction =>
        Json.obj("name" -> "revalidateUpdateActionsFromVersion", "value" -> Json.toJson(s))
      case s: UpdateTracingVolumeAction =>
        Json.obj("name" -> "updateVolumeTracing", "value" -> Json.toJson(s))
      case s: UpdateLargestSegmentIdVolumeAction =>
        Json.obj(
          "name" -> "updateLargestSegmentId",
          "value" -> Json.toJson(s)
        )
      case s: UpdateVolumeBucketDataHasChangedVolumeAction =>
        Json.obj(
          "name" -> "updateVolumeBucketDataHasChanged",
          "value" -> Json.toJson(s)
        )
      case s: UpdateActiveSegmentIdVolumeAction =>
        Json.obj(
          "name" -> "updateActiveSegmentId",
          "value" -> Json.toJson(s)
        )
      case s: UpdateUserBoundingBoxesVolumeAction =>
        Json.obj(
          "name" -> "updateUserBoundingBoxesInVolumeTracing",
          "value" -> Json.toJson(s)
        )
      case s: AddUserBoundingBoxVolumeAction =>
        Json.obj(
          "name" -> "addUserBoundingBoxInVolumeTracing",
          "value" -> Json.toJson(s)
        )
      case s: DeleteUserBoundingBoxVolumeAction =>
        Json.obj(
          "name" -> "deleteUserBoundingBoxInVolumeTracing",
          "value" -> Json.toJson(s)
        )
      case s: UpdateUserBoundingBoxVolumeAction =>
        Json.obj(
          "name" -> "updateUserBoundingBoxInVolumeTracing",
          "value" -> Json.toJson(s)(using UpdateUserBoundingBoxVolumeAction.jsonFormat)
        )
      case s: UpdateUserBoundingBoxVisibilityVolumeAction =>
        Json.obj(
          "name" -> "updateUserBoundingBoxVisibilityInVolumeTracing",
          "value" -> Json.toJson(s)
        )
      case s: RemoveFallbackLayerVolumeAction =>
        Json.obj(
          "name" -> "removeFallbackLayer",
          "value" -> Json.toJson(s)
        )
      case s: ImportVolumeDataVolumeAction =>
        Json.obj(
          "name" -> "importVolumeTracing",
          "value" -> Json.toJson(s)
        )
      case s: CreateSegmentVolumeAction =>
        Json.obj("name" -> "createSegment", "value" -> Json.toJson(s))
      case s: LegacyUpdateSegmentVolumeAction =>
        Json.obj("name" -> "updateSegment", "value" -> Json.toJson(s))
      case s: UpdateSegmentPartialVolumeAction =>
        Json.obj(
          "name" -> "updateSegmentPartial",
          "value" -> Json.toJson(s)(using UpdateSegmentPartialVolumeAction.jsonFormat)
        )
      case s: UpdateMetadataOfSegmentVolumeAction =>
        Json.obj(
          "name" -> "updateMetadataOfSegment",
          "value" -> Json.toJson(s)
        )
      case s: MergeSegmentItemsVolumeAction =>
        Json.obj(
          "name" -> "mergeSegmentItems",
          "value" -> Json.toJson(s)
        )
      case s: DeleteSegmentVolumeAction =>
        Json.obj("name" -> "deleteSegment", "value" -> Json.toJson(s))
      case s: DeleteSegmentDataVolumeAction =>
        Json.obj(
          "name" -> "deleteSegmentData",
          "value" -> Json.toJson(s)
        )
      case s: LegacyUpdateSegmentGroupsVolumeAction =>
        Json.obj(
          "name" -> "updateSegmentGroups",
          "value" -> Json.toJson(s)
        )
      case s: UpsertSegmentGroupVolumeAction =>
        Json.obj(
          "name" -> "upsertSegmentGroup",
          "value" -> Json.toJson(s)
        )
      case s: DeleteSegmentGroupVolumeAction =>
        Json.obj(
          "name" -> "deleteSegmentGroup",
          "value" -> Json.toJson(s)
        )
      case s: UpdateSegmentGroupsExpandedStateVolumeAction =>
        Json.obj(
          "name" -> "updateSegmentGroupsExpandedState",
          "value" -> Json.toJson(s)
        )
      case s: UpdateSegmentVisibilityVolumeAction =>
        Json.obj(
          "name" -> "updateSegmentVisibility",
          "value" -> Json.toJson(s)
        )
      case s: UpdateSegmentGroupVisibilityVolumeAction =>
        Json.obj(
          "name" -> "updateSegmentGroupVisibility",
          "value" -> Json.toJson(s)
        )
      case s: UpdateMappingNameVolumeAction =>
        Json.obj(
          "name" -> "updateMappingName",
          "value" -> Json.toJson(s)
        )
      case s: AddSegmentIndexVolumeAction =>
        Json.obj("name" -> "addSegmentIndex", "value" -> Json.toJson(s))
      case s: CompactVolumeUpdateAction =>
        Json.toJson(s)

      // Editable Mapping
      case s: SplitAgglomerateUpdateAction =>
        Json.obj("name" -> "splitAgglomerate", "value" -> Json.toJson(s))
      case s: MergeAgglomerateUpdateAction =>
        Json.obj("name" -> "mergeAgglomerate", "value" -> Json.toJson(s))

      // Annotation
      case s: AddLayerAnnotationAction =>
        Json.obj("name" -> "addLayerToAnnotation", "value" -> Json.toJson(s))
      case s: DeleteLayerAnnotationAction =>
        Json.obj(
          "name" -> "deleteLayerFromAnnotation",
          "value" -> Json.toJson(s)
        )
      case s: UpdateLayerMetadataAnnotationAction =>
        Json.obj(
          "name" -> "updateLayerMetadata",
          "value" -> Json.toJson(s)
        )
      case s: UpdateMetadataAnnotationAction =>
        Json.obj(
          "name" -> "updateMetadataOfAnnotation",
          "value" -> Json.toJson(s)
        )
      case s: RevertToVersionAnnotationAction =>
        Json.obj(
          "name" -> "revertToVersion",
          "value" -> Json.toJson(s)
        )
      case s: ResetToBaseAnnotationAction =>
        Json.obj("name" -> "resetToBase", "value" -> Json.toJson(s))
      case s: UpdateTdCameraAnnotationAction =>
        Json.obj("name" -> "updateTdCamera", "value" -> Json.toJson(s))
      case s: UpdateCameraAnnotationAction =>
        Json.obj("name" -> "updateCamera", "value" -> Json.toJson(s))
      case s: AddBookmarkAnnotationAction =>
        Json.obj("name" -> "addBookmark", "value" -> Json.toJson(s))
      case s: UpdateBookmarkAnnotationAction =>
        Json.obj("name" -> "updateBookmark", "value" -> Json.toJson(s)(using UpdateBookmarkAnnotationAction.jsonFormat))
      case s: DeleteBookmarkAnnotationAction =>
        Json.obj("name" -> "deleteBookmark", "value" -> Json.toJson(s))
      case s: UpdateMetadataOfBookmarkAnnotationAction =>
        Json.obj("name" -> "updateMetadataOfBookmark", "value" -> Json.toJson(s))
      case s: UpdateBookmarkStateAnnotationAction =>
        Json.obj("name" -> "updateBookmarkState", "value" -> Json.toJson(s))
      case s: UpdateBookmarkThumbnailAnnotationAction =>
        Json.obj("name" -> "updateBookmarkThumbnail", "value" -> Json.toJson(s))
    }
  }
}

case class UpdateActionGroup(
    version: Long,
    timestamp: Long,
    authorId: Option[ObjectId],
    actions: List[UpdateAction],
    stats: Option[JsObject],
    info: Option[String],
    transactionId: String,
    transactionGroupCount: Int,
    transactionGroupIndex: Int
) derives JsonAutoFormat {

  def significantChangesCount: Int = actions.count(!_.isViewOnlyChange)
  def viewChangesCount: Int = actions.count(_.isViewOnlyChange)
}
