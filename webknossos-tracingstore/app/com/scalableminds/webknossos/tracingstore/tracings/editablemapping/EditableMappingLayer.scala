package com.scalableminds.webknossos.tracingstore.tracings.editablemapping

import com.scalableminds.util.accesscontext.TokenContext
import com.scalableminds.util.cache.AlfuCache
import com.scalableminds.util.geometry.{BoundingBox, Vec3Int}
import com.scalableminds.util.objectid.ObjectId
import com.scalableminds.util.tools.Fox
import com.scalableminds.util.tools.Fox.toFox
import com.scalableminds.webknossos.datastore.VolumeTracing.VolumeTracing
import com.scalableminds.webknossos.datastore.dataformats.BucketProvider
import com.scalableminds.webknossos.datastore.helpers.ProtoGeometryConversions
import com.scalableminds.webknossos.datastore.models.{BucketPosition, WebknossosDataRequest}
import com.scalableminds.webknossos.datastore.models.datasource.LayerViewConfiguration.LayerViewConfiguration
import com.scalableminds.webknossos.datastore.models.datasource.{
  AdditionalAxis,
  CoordinateTransformation,
  DataLayer,
  DataLayerAttachments,
  DataSourceId,
  ElementClass,
  SegmentationLayer
}
import ucar.ma2.Array as MultiArray
import com.scalableminds.webknossos.datastore.models.requests.DataReadInstruction
import com.scalableminds.webknossos.datastore.storage.DataVaultService
import com.scalableminds.webknossos.tracingstore.annotation.TSAnnotationService
import com.scalableminds.webknossos.tracingstore.tracings.RemoteFallbackLayer
import com.typesafe.scalalogging.LazyLogging

import scala.concurrent.ExecutionContext

class EditableMappingBucketProvider(layer: EditableMappingLayer)
    extends BucketProvider
    with ProtoGeometryConversions
    with LazyLogging {

  override def load(
      readInstruction: DataReadInstruction
  )(implicit ec: ExecutionContext, tc: TokenContext): Fox[Array[Byte]] = {
    val bucket: BucketPosition = readInstruction.bucket
    val editableMappingService = layer.editableMappingService
    for {
      _ <- Fox.fromBool(layer.doesContainBucket(bucket))
      remoteFallbackLayer <- editableMappingService.remoteFallbackLayerForVolumeTracing(
        layer.tracing,
        layer.annotationId
      )
      dataRequest: WebknossosDataRequest = WebknossosDataRequest(
        position = Vec3Int(bucket.topLeft.mag1X, bucket.topLeft.mag1Y, bucket.topLeft.mag1Z),
        mag = bucket.mag,
        cubeSize = DataLayer.bucketLength,
        fourBit = None,
        applyAgglomerate = None,
        version = None,
        additionalCoordinates = readInstruction.bucket.additionalCoordinates
      )
      unmappedData <- editableMappingService.getFallbackBucketFromDataStore(remoteFallbackLayer, dataRequest)(using
        ec,
        tc
      )
      data <-
        if (layer.applyMapping) applyEditableMapping(unmappedData, remoteFallbackLayer)
        else Fox.successful(unmappedData)
    } yield data
  }

  private def applyEditableMapping(unmappedData: Array[Byte], remoteFallbackLayer: RemoteFallbackLayer)(implicit
      ec: ExecutionContext,
      tc: TokenContext
  ): Fox[Array[Byte]] = {
    val editableMappingService = layer.editableMappingService
    for {
      segmentIds <- editableMappingService.collectSegmentIds(unmappedData, layer.elementClass).toFox
      relevantMapping <- layer.agglomerateIdsForSegmentIds(segmentIds, remoteFallbackLayer)
      mappedData <- editableMappingService.mapData(unmappedData, relevantMapping, layer.elementClass).toFox
    } yield mappedData
  }
}

case class EditableMappingLayer(
    name: String, // set to tracing id
    boundingBox: BoundingBox,
    resolutions: List[Vec3Int],
    largestSegmentId: Option[Long],
    elementClass: ElementClass.Value,
    tracing: VolumeTracing,
    annotationId: ObjectId,
    annotationService: TSAnnotationService,
    editableMappingService: EditableMappingService,
    // If false, the layer delivers the unmapped data of the fallback layer.
    applyMapping: Boolean = true
) extends SegmentationLayer {

  override def coordinateTransformations: Option[List[CoordinateTransformation]] = None

  override def bucketProvider(
      dataVaultServiceOpt: Option[DataVaultService],
      dataSourceId: DataSourceId,
      sharedChunkContentsCache: Option[AlfuCache[String, MultiArray]]
  ): BucketProvider =
    new EditableMappingBucketProvider(layer = this)

  // Do not cache EditableMappingBucketProviders across versions. This way, load can use the passed layer’s version.
  // Providers of unmapped data are cached separately, as they deliver different data for the same buckets.
  override def bucketProviderCacheKey: String =
    if (applyMapping) s"${this.name}-v${this.version}" else s"${this.name}-v${this.version}-unmapped"

  override def mappings: Option[Set[String]] = None

  override def defaultViewConfiguration: Option[LayerViewConfiguration] = None

  override def adminViewConfiguration: Option[LayerViewConfiguration] = None

  override def additionalAxes: Option[Seq[AdditionalAxis]] = None

  override def attachments: Option[DataLayerAttachments] = None

  def version: Long = tracing.version

  def tracingId: String = name

  // Looks up the agglomerate ids of the given unmapped segment ids in the editable mapping at the layer's version.
  // The layer version is always current because EditableMappingBucketProvider is not cached across versions.
  // This is different from volumeTracingVersion, because we need a non-optional version here so the caching
  // in editableMappingService works properly.
  def agglomerateIdsForSegmentIds(segmentIds: Set[Long], remoteFallbackLayer: RemoteFallbackLayer)(using
      ec: ExecutionContext,
      tc: TokenContext
  ): Fox[Map[Long, Long]] =
    for {
      // called here to ensure updates are applied
      editableMappingInfo <- annotationService.findEditableMappingInfo(annotationId, tracingId, Some(version))
      agglomerateIds <- editableMappingService.generateCombinedMappingForSegmentIds(
        segmentIds,
        editableMappingInfo,
        version,
        tracingId,
        remoteFallbackLayer
      )
    } yield agglomerateIds
}
