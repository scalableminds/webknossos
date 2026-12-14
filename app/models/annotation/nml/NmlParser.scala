package models.annotation.nml

import com.scalableminds.util.Msg
import com.scalableminds.util.accesscontext.DBAccessContext
import com.scalableminds.util.box.{Box, Empty, Failure, Full}
import com.scalableminds.util.geometry.{BoundingBox, Vec3Double, Vec3Int}
import com.scalableminds.util.objectid.ObjectId
import com.scalableminds.util.tools.StringNumberConversions.{toBooleanOpt, toDoubleOpt, toFloatOpt, toIntOpt, toLongOpt}
import com.scalableminds.util.tools.{Fox, MathUtils}
import com.scalableminds.util.tools.Fox.toFox
import com.scalableminds.webknossos.datastore.AnnotationBookmark.{
  AnnotationBookmarkProto,
  AnnotationBookmarkStateProto,
  BookmarkLayerStateProto,
  BookmarkMappingProto,
  BookmarkMeshProto,
  BookmarkTdCameraProto
}
import com.scalableminds.webknossos.datastore.AnnotationBookmark.AnnotationBookmarkStateProto.{
  MappingTypeProto,
  ViewModeProto
}
import com.scalableminds.webknossos.datastore.SkeletonTracing.*
import com.scalableminds.webknossos.datastore.MetadataEntry.MetadataEntryProto
import com.scalableminds.webknossos.datastore.VolumeTracing.VolumeTracing.ElementClassProto
import com.scalableminds.webknossos.datastore.VolumeTracing.{Segment, SegmentGroup, VolumeTracing}
import com.scalableminds.webknossos.datastore.geometry.{
  AdditionalAxisProto,
  AdditionalCoordinateProto,
  ColorProto,
  NamedBoundingBoxProto,
  Vec2DoubleProto,
  Vec2IntProto,
  Vec3DoubleProto,
  Vec3IntProto
}
import com.scalableminds.webknossos.datastore.helpers.{NodeDefaults, ProtoGeometryConversions, SkeletonTracingDefaults}
import com.scalableminds.webknossos.tracingstore.annotation.BookmarkThumbnailSize
import com.scalableminds.webknossos.tracingstore.tracings.ColorGenerator
import com.scalableminds.webknossos.tracingstore.tracings.skeleton.updating.TreeType
import com.scalableminds.webknossos.tracingstore.tracings.skeleton.{MultiComponentTreeSplitter, TreeValidator}
import com.typesafe.scalalogging.LazyLogging
import models.annotation.{SharedParsingParameters, UploadedVolumeLayer}
import models.dataset.DatasetDAOLike

import java.io.InputStream
import javax.inject.Inject
import scala.collection.{immutable, mutable}
import scala.concurrent.ExecutionContext
import scala.util.Try
import org.xml.sax.Attributes
import scala.xml.{Attribute, NodeSeq, Text, Utility, Node as XMLNode}

class NmlParser @Inject() (datasetDAO: DatasetDAOLike)
    extends LazyLogging
    with ProtoGeometryConversions
    with ColorGenerator {

  private val DEFAULT_TIME = 0L
  private val DEFAULT_VIEWPORT = 0
  private val DEFAULT_MAG = 0
  private val DEFAULT_BITDEPTH = 0
  private val DEFAULT_DESCRIPTION = ""
  private val DEFAULT_INTERPOLATION = false
  private val DEFAULT_TIMESTAMP = 0L

  private val stringListValueRegex = "^stringListValue-(\\d+)".r
  private val additionalCoordinateRegex = "^additionalCoordinate-(\\w)".r
  private val additionalCoordinatePrefix = "additionalCoordinate-"

  def parse(
      name: String,
      nmlInputStream: InputStream,
      sharedParsingParameters: SharedParsingParameters,
      basePath: Option[String] = None
  )(using ec: ExecutionContext, ctx: DBAccessContext): Fox[NmlParseSuccessWithoutFile] =
    for {
      nmlParsedParameters <- getParametersFromNML(nmlInputStream, name, sharedParsingParameters).toFox
      parsedResult <- nmlParametersToResult(nmlParsedParameters, basePath)
    } yield parsedResult

  private def nmlParametersToResult(nmlParams: NmlParsedParameters, basePath: Option[String])(using
      ec: ExecutionContext,
      ctx: DBAccessContext
  ): Fox[NmlParseSuccessWithoutFile] =
    for {
      datasetIdValidatedOpt <- Fox.runOptional(nmlParams.datasetIdOpt)(ObjectId.fromString)
      dataset <- datasetDAO.findOneByIdOrNameAndOrganization(
        datasetIdValidatedOpt,
        nmlParams.datasetName,
        nmlParams.organizationId
      )
      volumeLayers: List[UploadedVolumeLayer] = nmlParams.volumes.toList.map { v =>
        UploadedVolumeLayer(
          VolumeTracing(
            activeSegmentId = None,
            boundingBox = boundingBoxToProto(
              nmlParams.taskBoundingBox.getOrElse(BoundingBox.empty)
            ), // Note: this property may be adapted later in adaptPropertiesToFallbackLayer
            createdTimestamp = nmlParams.timestamp,
            datasetName = dataset.name,
            editPosition = vec3IntToProto(nmlParams.editPosition),
            editRotation = vec3DoubleToProto(nmlParams.editRotation),
            elementClass =
              ElementClassProto.uint32, // Note: this property may be adapted later in adaptPropertiesToFallbackLayer
            fallbackLayer = v.fallbackLayerName,
            largestSegmentId = v.largestSegmentId,
            version = 0,
            zoomLevel = nmlParams.zoomLevel,
            userBoundingBox = None,
            userBoundingBoxes = nmlParams.userBoundingBoxes,
            organizationId = Some(dataset._organization),
            segments = v.segments,
            mappingName = v.mappingName,
            mappingIsLocked = v.mappingIsLocked,
            segmentGroups = v.segmentGroups,
            hasSegmentIndex = None, // Note: this property may be adapted later in adaptPropertiesToFallbackLayer
            editPositionAdditionalCoordinates = nmlParams.editPositionAdditionalCoordinates,
            additionalAxes = nmlParams.additionalAxisProtos,
            hasEditableMapping = if (v.editedMappingEdgesLocation.isDefined) Some(true) else None
          ),
          if (v.dataZipPath.isEmpty) "" else basePath.getOrElse("") + v.dataZipPath,
          v.name,
          v.editedMappingEdgesLocation.map(location => basePath.getOrElse("") + location),
          v.editedMappingBaseMappingName
        )
      }
      skeletonTracing: SkeletonTracing = SkeletonTracing(
        dataset.name,
        nmlParams.treesSplit,
        nmlParams.timestamp,
        boundingBoxOptToProto(nmlParams.taskBoundingBox),
        nmlParams.activeNodeId,
        vec3IntToProto(nmlParams.editPosition),
        vec3DoubleToProto(nmlParams.editRotation),
        nmlParams.zoomLevel,
        version = 0,
        None,
        nmlParams.treeGroupsAfterSplit,
        nmlParams.userBoundingBoxes,
        Some(dataset._organization),
        nmlParams.editPositionAdditionalCoordinates,
        additionalAxes = nmlParams.additionalAxisProtos
      )
      bookmarks = nmlParams.bookmarks.map(parsedBookmark =>
        parsedBookmark.copy(thumbnailLocations =
          parsedBookmark.thumbnailLocations.view.mapValues(basePath.getOrElse("") + _).toMap
        )
      )
    } yield NmlParseSuccessWithoutFile(
      skeletonTracing,
      volumeLayers,
      dataset._id,
      nmlParams.description,
      nmlParams.wkUrl,
      bookmarks
    )

  private def getParametersFromNML(
      nmlInputStream: InputStream,
      name: String,
      sharedParsingParameters: SharedParsingParameters
  ): Box[NmlParsedParameters] =
    try {
      val (nmlData, streamedTrees) = NmlXmlLoader.load(nmlInputStream, parseNode, parseEdge)
      for {
        parameters <- Box.fromOption((nmlData \ "parameters").headOption) ?~> Msg.Nml.parametersNotFound
        timestamp = parseTime(parameters \ "time")
        comments <- parseComments(nmlData \ "comments")
        branchPoints <- parseBranchPoints(nmlData \ "branchpoints", timestamp)
        trees <- parseTrees(
          nmlData \ "thing",
          streamedTrees,
          buildBranchPointMap(branchPoints),
          buildCommentMap(comments)
        )
        treeGroups <- extractTreeGroups(nmlData \ "groups")
        volumes = extractVolumes(nmlData \ "volume")
        _ <- Box.fromBool(volumes.length == volumes.map(_.name).distinct.length) ?~> Msg.Nml.duplicateVolumeLayerNames
        treesAndGroupsAfterSplitting = MultiComponentTreeSplitter.splitMulticomponentTrees(trees, treeGroups)
        treesSplit = treesAndGroupsAfterSplitting._1
        treeGroupsAfterSplit = treesAndGroupsAfterSplitting._2
        _ <- TreeValidator.validateTrees(treesSplit, treeGroupsAfterSplit, branchPoints, comments)
        additionalAxisProtos <- parseAdditionalAxes(parameters \ "additionalAxes")
        datasetName = parseDatasetName(parameters \ "experiment")
        datasetIdOpt =
          if (sharedParsingParameters.overwritingDatasetId.isDefined)
            sharedParsingParameters.overwritingDatasetId
          else parseDatasetId(parameters \ "experiment")
        organizationId = parseOrganizationId(parameters \ "experiment", sharedParsingParameters.userOrganizationId)
        description = parseDescription(parameters \ "experiment")
        wkUrl = parseWkUrl(parameters \ "experiment")
        activeNodeId = parseActiveNode(parameters \ "activeNode")
        (editPosition, editPositionAdditionalCoordinates) = parseEditPosition(parameters \ "editPosition").getOrElse(
          (
            sharedParsingParameters.fallbackEditPosition.getOrElse(SkeletonTracingDefaults.editPosition),
            Seq()
          )
        )
        editRotation = parseEditRotation(parameters \ "editRotation")
          .getOrElse(sharedParsingParameters.fallbackEditRotation.getOrElse(SkeletonTracingDefaults.editRotation))
        zoomLevel = parseZoomLevel(parameters \ "zoomLevel")
          .getOrElse(sharedParsingParameters.fallbackZoomLevel.getOrElse(SkeletonTracingDefaults.zoomLevel))
        taskBoundingBox: Option[BoundingBox] =
          if (sharedParsingParameters.isTaskUpload)
            parseTaskBoundingBox(parameters \ "taskBoundingBox")
          else None
        bookmarks <- parseBookmarks(nmlData \ "bookmarks" \ "bookmark")
      } yield {
        var userBoundingBoxes = parseBoundingBoxes(parameters \ "userBoundingBox")
        if (!sharedParsingParameters.isTaskUpload) {
          parseTaskBoundingBoxAsUserBoundingBox(parameters \ "taskBoundingBox", userBoundingBoxes).foreach(
            asUserBoundingBox => userBoundingBoxes = userBoundingBoxes :+ asUserBoundingBox
          )
        }
        NmlParsedParameters(
          datasetIdOpt,
          datasetName,
          organizationId,
          description,
          wkUrl,
          volumes,
          editPosition,
          editPositionAdditionalCoordinates,
          editRotation,
          additionalAxisProtos,
          taskBoundingBox,
          timestamp,
          zoomLevel,
          userBoundingBoxes,
          treesSplit,
          activeNodeId,
          treeGroupsAfterSplit,
          bookmarks
        )
      }
    } catch {
      case e: org.xml.sax.SAXParseException if e.getMessage.startsWith("Premature end of file") =>
        logger.info(s"Tried  to parse empty NML file $name.")
        Empty
      case e: org.xml.sax.SAXParseException =>
        logger.info(s"Failed to parse NML $name due to " + e)
        Failure(
          s"Failed to parse NML '$name'. Error in Line ${e.getLineNumber} " +
            s"(column ${e.getColumnNumber}): ${e.getMessage}"
        )
      case e: Exception =>
        logger.error(s"Failed to parse NML $name due to " + e)
        Failure(s"Failed to parse NML '$name': " + e.toString)
    }

  private def extractTreeGroups(treeGroupContainerNodes: NodeSeq): Box[Seq[TreeGroup]] = {
    val treeGroupNodes = treeGroupContainerNodes.flatMap(_ \ "group")
    Box.combined(treeGroupNodes)(parseTreeGroup) ?~> Msg.Nml.invalidElements("tree group")
  }

  private def parseTreeGroup(node: XMLNode): Box[TreeGroup] = {
    val idText = getSingleAttribute(node, "id")
    for {
      id <- Box.fromOption(idText.toIntOpt) ?~> Msg.Nml.invalidTreeGroupId(idText)
      children <- Box.combined(node \ "group")(parseTreeGroup)
      name = getSingleAttribute(node, "name")
      isExpanded = getSingleAttribute(node, "isExpanded").toBooleanOpt.getOrElse(true)
    } yield TreeGroup(name, id, children, isExpanded = Some(isExpanded))
  }

  private def extractVolumes(volumeNodes: NodeSeq): immutable.Seq[NmlVolumeTag] =
    volumeNodes.map(node =>
      NmlVolumeTag(
        getSingleAttribute(node, "location"),
        getSingleAttributeOpt(node, "fallbackLayer"),
        getSingleAttributeOpt(node, "mappingName"),
        getSingleAttributeOpt(node, "mappingIsLocked").flatMap(_.toBooleanOpt),
        getSingleAttributeOpt(node, "name"),
        parseVolumeSegmentMetadata(node \ "segments" \ "segment"),
        getSingleAttributeOpt(node, "largestSegmentId").flatMap(_.toLongOpt),
        extractSegmentGroups(node \ "groups").getOrElse(Seq()),
        getSingleAttributeOpt(node, "editedMappingEdgesLocation"),
        getSingleAttributeOpt(node, "editedMappingBaseMappingName")
      )
    )

  private def extractSegmentGroups(segmentGroupContainerNodes: NodeSeq): Box[Seq[SegmentGroup]] = {
    val segmentGroupNodes = segmentGroupContainerNodes.flatMap(_ \ "group")
    Box.combined(segmentGroupNodes)(parseSegmentGroup) ?~> Msg.Nml.invalidElements("segment group")
  }

  private def parseSegmentGroup(node: XMLNode): Box[SegmentGroup] = {
    val idText = getSingleAttribute(node, "id")
    for {
      id <- Box.fromOption(idText.toIntOpt) ?~> Msg.Nml.invalidSegmentGroupId(idText)
      children <- Box.combined(node \ "group")(parseSegmentGroup)
      name = getSingleAttribute(node, "name")
    } yield SegmentGroup(name, id, children)
  }

  private def parseVolumeSegmentMetadata(segmentNodes: NodeSeq): Seq[Segment] =
    segmentNodes.map { node =>
      val anchorPositionX = getSingleAttributeOpt(node, "anchorPositionX")
      val anchorPositionY = getSingleAttributeOpt(node, "anchorPositionY")
      val anchorPositionZ = getSingleAttributeOpt(node, "anchorPositionZ")
      val anchorPosition = (anchorPositionX, anchorPositionY, anchorPositionZ) match {
        case (Some(x), Some(y), Some(z)) => Some(Vec3IntProto(x.toInt, y.toInt, z.toInt))
        case _                           => None
      }
      val anchorPositionAdditionalCoordinates = parseAdditionalCoordinateValues(node)
      val metadata = parseMetadata(node \ "metadata" \ "metadataEntry")
      val color = parseColorOpt(node)
      val isVisible = parseVisibility(node, color)
      Segment(
        segmentId = getSingleAttribute(node, "id").toLong,
        anchorPosition = anchorPosition,
        name = getSingleAttributeOpt(node, "name"),
        creationTime = getSingleAttributeOpt(node, "created").flatMap(_.toLongOpt),
        color = parseColorOpt(node),
        groupId = getSingleAttribute(node, "groupId").toIntOpt,
        anchorPositionAdditionalCoordinates = anchorPositionAdditionalCoordinates,
        metadata = metadata,
        isVisible = isVisible
      )
    }

  private def parseMetadata(metadataEntryNodes: NodeSeq): Seq[MetadataEntryProto] =
    metadataEntryNodes.map(node =>
      MetadataEntryProto(
        getSingleAttribute(node, "key"),
        getSingleAttributeOpt(node, "stringValue"),
        getSingleAttributeOpt(node, "boolValue").flatMap(_.toBooleanOpt),
        getSingleAttributeOpt(node, "numberValue").flatMap(_.toDoubleOpt),
        parseStringListValue(node)
      )
    )

  private def parseStringListValue(node: XMLNode): Seq[String] = {
    val valuesWithIndex: Seq[(Int, String)] = node.attributes.flatMap {
      case attribute: Attribute =>
        attribute.key match {
          case stringListValueRegex(indexStr) =>
            indexStr.toIntOpt.map { index =>
              (index, attribute.value.toString)
            }
          case _ => None
        }
      case _ => None
    }.toSeq
    valuesWithIndex.sortBy(_._1).map(_._2)
  }

  private def parseTrees(
      treeNodes: NodeSeq,
      streamedTrees: Seq[StreamedTreeElements],
      branchPoints: Map[Int, List[BranchPoint]],
      comments: Map[Int, List[Comment]]
  ) = {
    // NmlXmlLoader streams the nodes and edges of exactly the <thing> children of the document element, in order.
    if (treeNodes.length != streamedTrees.length)
      throw new IllegalStateException(s"Streamed ${streamedTrees.length} trees, but found ${treeNodes.length}")
    Box.combined(treeNodes.zip(streamedTrees)) { case (treeNode, streamedTree) =>
      parseTree(treeNode, streamedTree, branchPoints, comments)
    } ?~> Msg.Nml.invalidElements("tree")
  }

  @SuppressWarnings(Array("TraversableHead")) // We check that size == 1 before accessing head
  private def parseBoundingBoxes(boundingBoxNodes: NodeSeq): Seq[NamedBoundingBoxProto] =
    if (boundingBoxNodes.size == 1 && getSingleAttribute(boundingBoxNodes.head, "id").isEmpty) {
      Seq.empty ++ parseBoundingBox(boundingBoxNodes.head)
        .map(boundingBoxToProto)
        .map(NamedBoundingBoxProto(0, None, None, None, _))
    } else {
      boundingBoxNodes.flatMap { node =>
        val idText = getSingleAttribute(node, "id")
        (for {
          id <- Box.fromOption(idText.toIntOpt) ?~> Msg.Nml.invalidUserBboxId(idText)
          name = getSingleAttribute(node, "name")
          isVisible = getSingleAttribute(node, "isVisible").toBooleanOpt
          color = parseColorOpt(node)
          boundingBox <- Box.fromOption(parseBoundingBox(node))
          nameOpt = if (name.isEmpty) None else Some(name)
        } yield NamedBoundingBoxProto(id, nameOpt, isVisible, color, boundingBoxToProto(boundingBox))).toOption
      }
    }

  private def parseTaskBoundingBox(nodes: NodeSeq): Option[BoundingBox] =
    nodes.headOption.flatMap(node => parseBoundingBox(node))

  private def parseTaskBoundingBoxAsUserBoundingBox(
      nodes: NodeSeq,
      userBoundingBoxes: Seq[NamedBoundingBoxProto]
  ): Option[NamedBoundingBoxProto] =
    nodes.headOption.flatMap(node => parseBoundingBox(node)).map { bb =>
      val newId = if (userBoundingBoxes.isEmpty) 0 else userBoundingBoxes.map(_.id).max + 1
      NamedBoundingBoxProto(newId, Some("task bounding box"), None, Some(getRandomColor), boundingBoxToProto(bb))
    }

  private def parseBoundingBox(node: XMLNode) =
    for {
      topLeftX <- getSingleAttribute(node, "topLeftX").toIntOpt
      topLeftY <- getSingleAttribute(node, "topLeftY").toIntOpt
      topLeftZ <- getSingleAttribute(node, "topLeftZ").toIntOpt
      width <- getSingleAttribute(node, "width").toIntOpt
      height <- getSingleAttribute(node, "height").toIntOpt
      depth <- getSingleAttribute(node, "depth").toIntOpt
    } yield BoundingBox(Vec3Int(topLeftX, topLeftY, topLeftZ), width, height, depth)

  private def parseAdditionalAxes(nodes: NodeSeq): Box[Seq[AdditionalAxisProto]] = {
    val additionalAxes: Option[collection.Seq[AdditionalAxisProto]] = nodes.headOption.map(
      _.child.flatMap(additionalAxisNode =>
        for {
          name <- getSingleAttributeOpt(additionalAxisNode, "name")
          indexStr <- getSingleAttributeOpt(additionalAxisNode, "index")
          index <- indexStr.toIntOpt
          startStr <- getSingleAttributeOpt(additionalAxisNode, "start")
          start <- startStr.toIntOpt
          endStr <- getSingleAttributeOpt(additionalAxisNode, "end")
          end <- endStr.toIntOpt
        } yield new AdditionalAxisProto(name, index, Vec2IntProto(start, end))
      )
    )
    additionalAxes match {
      case Some(axes) =>
        if (axes.map(_.name).distinct.size == axes.size)
          Full(axes.toSeq)
        else
          Failure(Msg.Nml.additionalCoordinatesNotUnique)
      case None => Full(Seq())
    }
  }

  private def parseBookmarks(bookmarkNodes: NodeSeq): Box[Seq[NmlParsedAnnotationBookmark]] =
    for {
      bookmarks <- Box.combined(bookmarkNodes)(parseBookmark) ?~> Msg.Nml.invalidElements("bookmark")
      bookmarkIds = bookmarks.map(_.bookmark.id)
      _ <- Box.fromBool(bookmarkIds.distinct.length == bookmarkIds.length) ?~> Msg.Nml.duplicateBookmarkIds
    } yield bookmarks

  // createdAtVersion and thumbnailSavedAtVersion are set when the annotation is created from the NML.
  private def parseBookmark(node: XMLNode): Box[NmlParsedAnnotationBookmark] = {
    val idText = getSingleAttribute(node, "id")
    for {
      id <- Box.fromOption(idText.toIntOpt) ?~> Msg.Nml.invalidBookmarkId(idText)
      created <- requiredBookmarkField(getSingleAttribute(node, "created").toLongOpt, "created", id)
      stateNode <- requiredBookmarkField((node \ "state").headOption, "state", id)
      state <- parseBookmarkState(stateNode) ?~> Msg.Nml.invalidBookmarkField("state", id)
      // Thumbnails are optional, invalid ones are ignored.
      thumbnailLocations = (node \ "thumbnail").flatMap { thumbnailNode =>
        for {
          size <- getSingleAttributeOpt(thumbnailNode, "size").flatMap(BookmarkThumbnailSize.fromString)
          location <- getSingleAttributeOpt(thumbnailNode, "location")
        } yield size -> location
      }.toMap
      // All thumbnails of a bookmark show the same viewport. An unknown or ambiguous one is ignored, too.
      thumbnailViewport = (node \ "thumbnail").flatMap(getSingleAttributeOpt(_, "viewport")).distinct match {
        case Seq(viewportName) => NmlAnnotationBookmarks.thumbnailViewportFromString(viewportName)
        case _                 => None
      }
    } yield NmlParsedAnnotationBookmark(
      AnnotationBookmarkProto(
        id = id,
        created = created,
        name = getSingleAttributeOpt(node, "name"),
        description = getSingleAttributeOpt(node, "description"),
        state = state,
        createdAtVersion = 0L,
        metadata = parseMetadata(node \ "metadata" \ "metadataEntry"),
        thumbnailViewport = thumbnailViewport
      ),
      thumbnailLocations
    )
  }

  private def requiredBookmarkField[T](value: Option[T], fieldName: String, bookmarkId: Int): Box[T] =
    Box.fromOption(value) ?~> Msg.Nml.invalidBookmarkField(fieldName, bookmarkId)

  private def sequenceOption[T](boxOpt: Option[Box[T]]): Box[Option[T]] =
    boxOpt match {
      case Some(box) => box.map(Some(_))
      case None      => Full(None)
    }

  private def requiredField[T](value: Option[T], fieldName: String): Box[T] =
    Box.fromOption(value) ?~> Msg.Nml.missingOrInvalid(fieldName)

  private def parseBookmarkState(node: XMLNode): Box[AnnotationBookmarkStateProto] =
    for {
      mode <- requiredField(getSingleAttributeOpt(node, "mode").flatMap(ViewModeProto.fromName), "mode")
      zoomStep <- requiredField(getSingleAttribute(node, "zoomStep").toDoubleOpt, "zoomStep")
      clippingDistance <- requiredField(getSingleAttribute(node, "clippingDistance").toDoubleOpt, "clippingDistance")
      clipSkeletonToCurrentSection <- requiredField(
        getSingleAttribute(node, "clipSkeletonToCurrentSection").toBooleanOpt,
        "clipSkeletonToCurrentSection"
      )
      positionNode <- requiredField((node \ "position").headOption, "position")
      position <- requiredField(parseVec3Int(positionNode), "position")
      rotationNode <- requiredField((node \ "rotation").headOption, "rotation")
      rotation <- requiredField(parseRotationForParams(rotationNode), "rotation")
      nativelyRenderedLayerName <- sequenceOption(
        (node \ "nativelyRenderedLayer").headOption.map(parseBookmarkLayerRef)
      )
      tdCamera <- sequenceOption((node \ "tdCamera").headOption.map(parseBookmarkTdCamera))
      layers <- Box.combined(node \ "layer")(parseBookmarkLayer)
    } yield AnnotationBookmarkStateProto(
      position = vec3IntToProto(position),
      mode = mode,
      zoomStep = zoomStep,
      rotation = vec3DoubleToProto(rotation),
      activeNodeId = getSingleAttribute(node, "activeNodeId").toIntOpt,
      additionalCoordinates = parseAdditionalCoordinateValues(positionNode),
      nativelyRenderedLayerName = nativelyRenderedLayerName,
      clippingDistance = clippingDistance,
      clipSkeletonToCurrentSection = clipSkeletonToCurrentSection,
      tdCamera = tdCamera,
      showSkeletons = getSingleAttribute(node, "showSkeletons").toBooleanOpt,
      layers = layers
    )

  private def parseBookmarkTdCamera(node: XMLNode): Box[BookmarkTdCameraProto] =
    for {
      left <- requiredField(getSingleAttribute(node, "left").toDoubleOpt, "tdCamera left")
      right <- requiredField(getSingleAttribute(node, "right").toDoubleOpt, "tdCamera right")
      top <- requiredField(getSingleAttribute(node, "top").toDoubleOpt, "tdCamera top")
      bottom <- requiredField(getSingleAttribute(node, "bottom").toDoubleOpt, "tdCamera bottom")
      position <- requiredField((node \ "position").headOption.flatMap(parseVec3Double), "tdCamera position")
      up <- requiredField((node \ "up").headOption.flatMap(parseVec3Double), "tdCamera up")
    } yield BookmarkTdCameraProto(vec3DoubleToProto(position), vec3DoubleToProto(up), left, right, top, bottom)

  private def parseBookmarkLayer(node: XMLNode): Box[BookmarkLayerStateProto] =
    for {
      layerName <- parseBookmarkLayerRef(node)
      intensityRange <- sequenceOption((node \ "intensityRange").headOption.map { rangeNode =>
        requiredField(
          for {
            min <- getSingleAttribute(rangeNode, "min").toDoubleOpt
            max <- getSingleAttribute(rangeNode, "max").toDoubleOpt
          } yield Vec2DoubleProto(min, max),
          "intensityRange"
        )
      })
      color <- sequenceOption((node \ "color").headOption.map { colorNode =>
        requiredField(
          for {
            r <- getSingleAttribute(colorNode, "r").toDoubleOpt
            g <- getSingleAttribute(colorNode, "g").toDoubleOpt
            b <- getSingleAttribute(colorNode, "b").toDoubleOpt
          } yield Vec3DoubleProto(r, g, b),
          "color"
        )
      })
      mapping <- sequenceOption((node \ "mapping").headOption.map { mappingNode =>
        for {
          mappingName <- requiredField(parseBookmarkMappingRef(mappingNode), "mapping name")
          mappingType <- requiredField(parseMappingType(mappingNode), "mappingType")
        } yield BookmarkMappingProto(mappingName, mappingType)
      })
      meshes <- Box.combined(node \ "mesh")(parseBookmarkMesh)
    } yield BookmarkLayerStateProto(
      layerName = layerName,
      isDisabled = getSingleAttribute(node, "isDisabled").toBooleanOpt,
      intensityRange = intensityRange,
      color = color,
      isInverted = getSingleAttribute(node, "isInverted").toBooleanOpt,
      gammaCorrectionValue = getSingleAttribute(node, "gammaCorrectionValue").toDoubleOpt,
      mapping = mapping,
      meshFileName = getSingleAttributeOpt(node, "meshFileName"),
      meshes = meshes
    )

  private def parseBookmarkMesh(node: XMLNode): Box[BookmarkMeshProto] =
    for {
      segmentId <- requiredField(
        Try(java.lang.Long.parseUnsignedLong(getSingleAttribute(node, "segmentId"))).toOption,
        "mesh segmentId"
      )
      isPrecomputed <- requiredField(getSingleAttribute(node, "isPrecomputed").toBooleanOpt, "mesh isPrecomputed")
      seedPosition <- requiredField((node \ "seedPosition").headOption.flatMap(parseVec3Int), "mesh seedPosition")
    } yield BookmarkMeshProto(
      segmentId = segmentId,
      seedPosition = vec3IntToProto(seedPosition),
      isPrecomputed = isPrecomputed,
      meshFileName = getSingleAttributeOpt(node, "meshFileName"),
      mappingName = parseBookmarkMappingRef(node),
      mappingType = parseMappingType(node)
    )

  // Encodes references to annotation layers, see NmlAnnotationLayerRef.
  private def parseBookmarkLayerRef(node: XMLNode): Box[String] =
    (
      getSingleAttributeOpt(node, "volumeLayer"),
      getSingleAttribute(node, "skeletonLayer").toBooleanOpt,
      getSingleAttributeOpt(node, "datasetLayer")
    ) match {
      case (Some(volumeLayerName), _, _)  => Full(NmlAnnotationLayerRef.encode(NmlVolumeLayerRef(volumeLayerName)))
      case (_, Some(true), _)             => Full(NmlAnnotationLayerRef.encode(NmlSkeletonLayerRef))
      case (_, _, Some(datasetLayerName)) => Full(datasetLayerName)
      case _                              => Failure(Msg.Nml.missingOrInvalid("layer reference"))
    }

  private def parseBookmarkMappingRef(node: XMLNode): Option[String] =
    getSingleAttributeOpt(node, "editableMappingOfVolumeLayer")
      .map(volumeLayerName => NmlAnnotationLayerRef.encode(NmlVolumeLayerRef(volumeLayerName)))
      .orElse(getSingleAttributeOpt(node, "mappingName"))

  private def parseMappingType(node: XMLNode): Option[MappingTypeProto] =
    getSingleAttributeOpt(node, "mappingType").flatMap(MappingTypeProto.fromName)

  private def parseVec3Double(node: XMLNode): Option[Vec3Double] =
    for {
      x <- getSingleAttribute(node, "x").toDoubleOpt
      y <- getSingleAttribute(node, "y").toDoubleOpt
      z <- getSingleAttribute(node, "z").toDoubleOpt
    } yield Vec3Double(x, y, z)

  private def parseDatasetName(nodes: NodeSeq): String =
    nodes.headOption.map(node => getSingleAttribute(node, "name")).getOrElse("")

  private def parseDatasetId(nodes: NodeSeq) =
    nodes.headOption.flatMap(node => getSingleAttributeOpt(node, "datasetId"))

  private def parseDescription(nodes: NodeSeq): String =
    nodes.headOption.map(node => getSingleAttribute(node, "description")).getOrElse(DEFAULT_DESCRIPTION)

  private def parseWkUrl(nodes: NodeSeq): Option[String] =
    nodes.headOption.map(node => getSingleAttribute(node, "wkUrl"))

  private def parseOrganizationId(nodes: NodeSeq, fallbackOrganization: String): String =
    nodes.headOption.flatMap(node => getSingleAttributeOpt(node, "organization")).getOrElse(fallbackOrganization)

  private def parseActiveNode(nodes: NodeSeq): Option[Int] =
    nodes.headOption.flatMap(node => getSingleAttribute(node, "id").toIntOpt)

  private def parseTime(nodes: NodeSeq): Long =
    nodes.headOption.flatMap(node => getSingleAttribute(node, "ms").toLongOpt).getOrElse(DEFAULT_TIME)

  private def parseEditPosition(nodes: NodeSeq): Option[(Vec3Int, Seq[AdditionalCoordinateProto])] =
    nodes.headOption.flatMap { n =>
      val xyz = parseVec3Int(n)
      val additionalCoordinates = parseAdditionalCoordinateValues(n)
      xyz.map(value => (value, additionalCoordinates))
    }

  private def parseEditRotation(nodes: NodeSeq): Option[Vec3Double] =
    nodes.headOption.flatMap(parseRotationForParams)

  private def parseZoomLevel(nodes: NodeSeq) =
    nodes.headOption.flatMap(node => getSingleAttribute(node, "zoom").toDoubleOpt)

  private def parseBranchPoints(branchPoints: NodeSeq, defaultTimestamp: Long): Box[Seq[BranchPoint]] =
    Box.combined((branchPoints \ "branchpoint").zipWithIndex) { case (branchPoint, index) =>
      Box.fromOption(getSingleAttribute(branchPoint, "id").toIntOpt).map { nodeId =>
        val parsedTimestamp = getSingleAttribute(branchPoint, "time").toLongOpt
        val timestamp = parsedTimestamp.getOrElse(defaultTimestamp - index)
        BranchPoint(nodeId, timestamp)
      } ?~> Msg.Nml.invalidNodeId(" branchpoint", getSingleAttribute(branchPoint, "id"))
    } ?~> Msg.Nml.invalidElements("branchpoint")

  private def parseVec3Int(node: XMLNode): Option[Vec3Int] =
    parseVec3Int(getSingleAttribute(node, "x"), getSingleAttribute(node, "y"), getSingleAttribute(node, "z"))

  private def parseVec3Int(node: Attributes): Option[Vec3Int] =
    parseVec3Int(getSingleAttribute(node, "x"), getSingleAttribute(node, "y"), getSingleAttribute(node, "z"))

  private def parseVec3Int(xText: String, yText: String, zText: String): Option[Vec3Int] =
    for {
      x <- xText.toIntOpt.orElse(xText.toFloatOpt.map(math.round))
      y <- yText.toIntOpt.orElse(yText.toFloatOpt.map(math.round))
      z <- zText.toIntOpt.orElse(zText.toFloatOpt.map(math.round))
    } yield Vec3Int(x, y, z)

  private def parseRotationForParams(node: XMLNode) =
    for {
      rotX <- getSingleAttribute(node, "xRot").toDoubleOpt
      rotY <- getSingleAttribute(node, "yRot").toDoubleOpt
      rotZ <- getSingleAttribute(node, "zRot").toDoubleOpt
    } yield Vec3Double(rotX, rotY, rotZ)

  private def parseRotationForNode(node: Attributes) =
    for {
      rotX <- getSingleAttribute(node, "rotX").toDoubleOpt
      rotY <- getSingleAttribute(node, "rotY").toDoubleOpt
      rotZ <- getSingleAttribute(node, "rotZ").toDoubleOpt
    } yield Vec3Double(rotX, rotY, rotZ)

  private def parseColorOpt(node: XMLNode) =
    for {
      colorRed <- getSingleAttribute(node, "color.r").toFloatOpt
      colorBlue <- getSingleAttribute(node, "color.g").toFloatOpt
      colorGreen <- getSingleAttribute(node, "color.b").toFloatOpt
      colorAlpha <- getSingleAttribute(node, "color.a").toFloatOpt
    } yield ColorProto(colorRed, colorBlue, colorGreen, colorAlpha)

  private def parseName(node: XMLNode) =
    getSingleAttribute(node, "name")

  private def parseType(node: XMLNode): Option[TreeTypeProto] =
    for {
      asString <- getSingleAttributeOpt(node, "type")
      asScalaEnum <- TreeType.fromString(asString)
      asProtoEnum = TreeType.toProto(asScalaEnum)
    } yield asProtoEnum

  private def parseGroupId(node: XMLNode) =
    getSingleAttribute(node, "groupId").toIntOpt

  private def parseVisibility(node: XMLNode, color: Option[ColorProto]): Option[Boolean] =
    getSingleAttribute(node, "isVisible").toBooleanOpt match {
      case Some(isVisible) => Some(isVisible)
      case None            => color.map(c => !MathUtils.isNearZero(c.a))
    }

  private def parseTree(
      tree: XMLNode,
      streamedTree: StreamedTreeElements,
      branchPoints: Map[Int, List[BranchPoint]],
      comments: Map[Int, List[Comment]]
  ): Box[Tree] = {
    val treeIdText = getSingleAttribute(tree, "id")
    for {
      id <- Box.fromOption(treeIdText.toIntOpt) ?~> Msg.Nml.invalidTreeId(treeIdText)
      color = parseColorOpt(tree)
      name = parseName(tree)
      treeType = parseType(tree)
      groupId = parseGroupId(tree)
      isVisible = parseVisibility(tree, color)
      nodes <- streamedTree.nodes.combined ?~> Msg.Nml.invalidTreeElements("nodes", id)
      edges <- streamedTree.edges.combined ?~> Msg.Nml.invalidTreeElements("edges", id)
      nodeIds = nodes.map(_.id)
      treeBranchPoints = nodeIds.flatMap(nodeId => branchPoints.getOrElse(nodeId, List()))
      treeComments = nodeIds.flatMap(nodeId => comments.getOrElse(nodeId, List()))
      metadata = parseMetadata(tree \ "metadata" \ "metadataEntry")
      createdTimestamp =
        if (nodes.isEmpty) System.currentTimeMillis()
        else nodes.minBy(_.createdTimestamp).createdTimestamp
    } yield Tree(
      id,
      nodes,
      edges,
      color,
      treeBranchPoints,
      treeComments,
      name,
      createdTimestamp,
      groupId,
      isVisible,
      treeType,
      metadata = metadata
    )
  }

  private def parseComments(comments: NodeSeq): Box[Seq[Comment]] =
    Box.combined(comments \ "comment") { commentNode =>
      for {
        nodeId <- Box.fromOption(getSingleAttribute(commentNode, "node").toIntOpt) ?~> Msg.Nml.invalidNodeIdInComment(
          getSingleAttribute(commentNode, "node")
        )
        content = getSingleAttribute(commentNode, "content")
      } yield Comment(nodeId, content)
    } ?~> Msg.Nml.invalidElements("comment")

  private def buildCommentMap(comments: Seq[Comment]): Map[Int, List[Comment]] = {
    val commentMap = new mutable.HashMap[Int, List[Comment]]()
    comments.foreach { c =>
      if (commentMap.contains(c.nodeId)) {
        commentMap(c.nodeId) = c :: commentMap(c.nodeId)
      } else {
        commentMap(c.nodeId) = List(c)
      }
    }
    commentMap.toMap
  }

  private def buildBranchPointMap(branchPoints: Seq[BranchPoint]): Map[Int, List[BranchPoint]] = {
    val branchPointMap = new mutable.HashMap[Int, List[BranchPoint]]()
    branchPoints.foreach { b =>
      if (branchPointMap.contains(b.nodeId)) {
        branchPointMap(b.nodeId) = b :: branchPointMap(b.nodeId)
      } else {
        branchPointMap(b.nodeId) = List(b)
      }
    }
    branchPointMap.toMap
  }

  private def getSingleAttribute(xmlNode: XMLNode, attribute: String): String =
    getSingleAttributeOpt(xmlNode, attribute).getOrElse("")

  private def getSingleAttributeOpt(xmlNode: XMLNode, attribute: String): Option[String] =
    xmlNode.attribute(attribute).flatMap(_.headOption.map(_.text))

  // Nodes and edges are parsed from the SAX attributes while the NML is streamed, see NmlXmlLoader.
  private def getSingleAttribute(attributes: Attributes, attribute: String): String =
    Option(attributes.getValue(attribute)).getOrElse("")

  private def parseEdge(edge: Attributes): Box[Edge] = {
    val sourceStr = getSingleAttribute(edge, "source")
    val targetStr = getSingleAttribute(edge, "target")
    for {
      source <- Box.fromOption(sourceStr.toIntOpt) ?~> Msg.Nml.invalidEdge(sourceStr, targetStr)
      target <- Box.fromOption(targetStr.toIntOpt) ?~> Msg.Nml.invalidEdge(sourceStr, targetStr)
    } yield Edge(source, target)
  }

  private def parseViewport(node: Attributes) =
    getSingleAttribute(node, "inVp").toIntOpt.getOrElse(DEFAULT_VIEWPORT)

  private def parseMag(node: Attributes) =
    getSingleAttribute(node, "inMag").toIntOpt.getOrElse(DEFAULT_MAG)

  private def parseBitDepth(node: Attributes) =
    getSingleAttribute(node, "bitDepth").toIntOpt.getOrElse(DEFAULT_BITDEPTH)

  private def parseInterpolation(node: Attributes) =
    getSingleAttribute(node, "interpolation").toBooleanOpt.getOrElse(DEFAULT_INTERPOLATION)

  private def parseTimestamp(node: Attributes) =
    getSingleAttribute(node, "time").toLongOpt.getOrElse(DEFAULT_TIMESTAMP)

  private def parseNode(node: Attributes): Box[Node] = {
    val nodeIdText = getSingleAttribute(node, "id")
    for {
      id <- Box.fromOption(nodeIdText.toIntOpt) ?~> Msg.Nml.invalidNodeId("", nodeIdText)
      radius = getSingleAttribute(node, "radius").toFloatOpt.getOrElse(NodeDefaults.radius)
      additionalCoordinates = parseAdditionalCoordinateValues(node)
      position <- Box.fromOption(parseVec3Int(node)) ?~> Msg.Nml.invalidNodeAttribute("position", id)
    } yield {
      val viewport = parseViewport(node)
      val mag = parseMag(node)
      val timestamp = parseTimestamp(node)
      val bitDepth = parseBitDepth(node)
      val interpolation = parseInterpolation(node)
      val rotation = parseRotationForNode(node).getOrElse(NodeDefaults.rotation)
      Node(
        id,
        vec3IntToProto(position),
        vec3DoubleToProto(rotation),
        radius,
        viewport,
        mag,
        bitDepth,
        interpolation,
        timestamp,
        additionalCoordinates
      )
    }
  }

  private def parseAdditionalCoordinateValues(node: XMLNode): Seq[AdditionalCoordinateProto] =
    node.attributes.flatMap {
      case attribute: Attribute =>
        attribute.key match {
          case additionalCoordinateRegex(axisName) =>
            Some(new AdditionalCoordinateProto(axisName, attribute.value.toString().toInt))
          case _ => None
        }
      case _ => None
    }.toSeq

  // Matches the XMLNode version above on the attributes scala-xml would build for the element: namespace declarations
  // are no attributes, the key of a prefixed attribute is its local part, and the value is a scala.xml.Text.
  // This runs for every node, so it skips the regex for the other attributes.
  private def parseAdditionalCoordinateValues(node: Attributes): Seq[AdditionalCoordinateProto] = {
    val additionalCoordinates = mutable.ListBuffer[AdditionalCoordinateProto]()
    for (i <- 0 until node.getLength) {
      val qname = node.getQName(i)
      if (qname.contains(additionalCoordinatePrefix)) {
        val (prefix, key) = Utility.splitName(qname)
        key match {
          case additionalCoordinateRegex(axisName) if !prefix.contains("xmlns") =>
            additionalCoordinates += new AdditionalCoordinateProto(axisName, Text(node.getValue(i)).toString().toInt)
          case _ => ()
        }
      }
    }
    additionalCoordinates.toList
  }

}
