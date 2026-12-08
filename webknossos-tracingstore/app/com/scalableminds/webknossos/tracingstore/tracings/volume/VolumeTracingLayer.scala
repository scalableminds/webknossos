package com.scalableminds.webknossos.tracingstore.tracings.volume

import com.scalableminds.util.accesscontext.TokenContext
import com.scalableminds.util.box.Box
import com.scalableminds.util.cache.AlfuCache
import com.scalableminds.util.geometry.{BoundingBox, Vec3Int}
import com.scalableminds.util.objectid.ObjectId
import com.scalableminds.util.tools.{Fox, FoxIterator}
import com.scalableminds.util.tools.Fox.toFox
import com.scalableminds.webknossos.datastore.VolumeTracing.VolumeTracing
import com.scalableminds.webknossos.datastore.dataformats.BucketProvider
import com.scalableminds.webknossos.datastore.helpers.ProtoGeometryConversions
import com.scalableminds.webknossos.datastore.models.BucketPosition
import com.scalableminds.webknossos.datastore.models.datasource.LayerViewConfiguration.LayerViewConfiguration
import com.scalableminds.webknossos.datastore.models.datasource.*
import com.scalableminds.webknossos.datastore.models.requests.DataReadInstruction
import com.scalableminds.webknossos.datastore.storage.DataVaultService
import com.scalableminds.webknossos.tracingstore.tracings.{FossilDBClient, TemporaryTracingService}
import ucar.ma2.Array as MultiArray

import scala.concurrent.ExecutionContext

trait AbstractVolumeTracingBucketProvider extends BucketProvider with VolumeTracingBucketHelper {

  def bucketStream(version: Option[Long] = None)(using ec: ExecutionContext): FoxIterator[(BucketPosition, Array[Byte])]
}

class VolumeTracingBucketProvider(layer: VolumeTracingLayer) extends AbstractVolumeTracingBucketProvider {

  val volumeDataStore: FossilDBClient = layer.volumeDataStore
  val temporaryTracingService: TemporaryTracingService = layer.temporaryTracingService

  override def load(
      readInstruction: DataReadInstruction
  )(implicit ec: ExecutionContext, tc: TokenContext): Fox[Array[Byte]] =
    // Don’t use the layer version, because BucketProvider (with layer) may be cached across versions. readInstruction has the current version.
    loadBucket(layer, readInstruction.bucket, readInstruction.version)

  override def loadMultiple(
      readInstructions: Seq[DataReadInstruction]
  )(implicit ec: ExecutionContext, tc: TokenContext): Fox[Seq[Box[Array[Byte]]]] =
    if (readInstructions.isEmpty) Fox.successful(Seq.empty)
    else {
      for {
        // Don’t use the layer version, because BucketProvider (with layer) may be cached across versions. readInstruction has the current version.
        version <- readInstructions.headOption.map(_.version).toFox
        bucketBoxes <- loadBuckets(layer, readInstructions.map(_.bucket), version)
      } yield bucketBoxes
    }

  // Fetches the fallback buckets of a cuboid with one request per maxBucketsPerFallbackRequest buckets, instead of one
  // request per bucket. A request covers a whole surface chunk (at most 4³ buckets), while large cuboids are split so
  // that no response grows too large.
  override def loadForCuboid(
      readInstructions: Seq[DataReadInstruction]
  )(using ec: ExecutionContext, tc: TokenContext): Fox[Seq[Box[Array[Byte]]]] =
    Fox
      .serialCombined(readInstructions.grouped(VolumeTracingBucketProvider.maxBucketsPerFallbackRequest).toList)(
        loadMultiple
      )
      .map(_.flatten)

  override def bucketStream(version: Option[Long] = None)(using
      ec: ExecutionContext
  ): FoxIterator[(BucketPosition, Array[Byte])] =
    decompressedBucketStream(layer, version)
}

object VolumeTracingBucketProvider {
  private val maxBucketsPerFallbackRequest = 64
}

class TemporaryVolumeTracingBucketProvider(layer: VolumeTracingLayer) extends AbstractVolumeTracingBucketProvider {

  val volumeDataStore: FossilDBClient = layer.volumeDataStore
  val temporaryTracingService: TemporaryTracingService = layer.temporaryTracingService

  override def load(
      readInstruction: DataReadInstruction
  )(using ec: ExecutionContext, tc: TokenContext): Fox[Array[Byte]] =
    for {
      _ <- temporaryTracingService.assertTracingStillPresent(layer.name)
      data <- loadBucket(layer, readInstruction.bucket, readInstruction.version)
    } yield data

  override def bucketStream(version: Option[Long] = None)(using
      ec: ExecutionContext
  ): FoxIterator[(BucketPosition, Array[Byte])] =
    bucketStreamFromTemporaryStore(layer)
}

case class VolumeTracingLayer(
    name: String,
    annotationId: ObjectId,
    volumeTracingService: VolumeTracingService,
    temporaryTracingService: TemporaryTracingService,
    isTemporaryTracing: Boolean = false,
    includeFallbackDataIfAvailable: Boolean = false,
    tracing: VolumeTracing,
    additionalAxes: Option[Seq[AdditionalAxis]],
    attachments: Option[DataLayerAttachments] = None,
    volumeDataStore: FossilDBClient
)(implicit val ec: ExecutionContext)
    extends SegmentationLayer
    with ProtoGeometryConversions
    with VolumeBucketCompression {

  override val boundingBox: BoundingBox = boundingBoxFromProto(tracing.boundingBox)
  override val elementClass: ElementClass.Value = elementClassFromProto(tracing.elementClass)
  override val largestSegmentId: Option[Long] = tracing.largestSegmentId
  override val defaultViewConfiguration: Option[LayerViewConfiguration] = None
  override val adminViewConfiguration: Option[LayerViewConfiguration] = None
  override val mappings: Option[Set[String]] = None
  override val coordinateTransformations: Option[Seq[CoordinateTransformation]] = None

  private lazy val volumeMags: Seq[Vec3Int] = tracing.mags.map(vec3IntFromProto)

  lazy val tracingId: String = name

  override def bucketProviderCacheKey: String = s"$name-withFallbackData=$includeFallbackDataIfAvailable"

  lazy val dataFormat: DataFormat.Value = DataFormat.tracing

  lazy val volumeBucketProvider: AbstractVolumeTracingBucketProvider =
    if (isTemporaryTracing)
      new TemporaryVolumeTracingBucketProvider(this)
    else
      new VolumeTracingBucketProvider(this)

  override def bucketProvider(
      dataVaultServiceOpt: Option[DataVaultService],
      dataSourceId: DataSourceId,
      sharedChunkContentsCache: Option[AlfuCache[String, MultiArray]]
  ): BucketProvider =
    volumeBucketProvider

  def bucketProvider: AbstractVolumeTracingBucketProvider = volumeBucketProvider

  override val resolutions: Seq[Vec3Int] =
    if (volumeMags.nonEmpty) volumeMags else Seq(Vec3Int.ones)

  override def containsMag(mag: Vec3Int) =
    true // allow requesting buckets of all mags. database takes care of missing.

  def bucketStream: FoxIterator[(BucketPosition, Array[Byte])] = bucketProvider.bucketStream(Some(tracing.version))

  lazy val expectedUncompressedBucketSize: Int =
    ElementClass.bytesPerElement(elementClass) * scala.math.pow(DataLayer.bucketLength, 3).intValue
}
