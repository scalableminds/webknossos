package com.scalableminds.webknossos.datastore

import com.google.inject.AbstractModule
import com.scalableminds.webknossos.datastore.services.*
import com.scalableminds.webknossos.datastore.services.connectome.{
  ConnectomeFileService,
  Hdf5ConnectomeFileService,
  ZarrConnectomeFileService
}
import com.scalableminds.webknossos.datastore.services.mapping.{
  AgglomerateService,
  Hdf5AgglomerateService,
  MappingService,
  PcgAgglomerateService,
  ZarrAgglomerateService
}
import com.scalableminds.webknossos.datastore.services.mesh.{
  AdHocMeshServiceHolder,
  DSFullMeshService,
  Hdf5MeshFileService,
  MeshFileService,
  NeuroglancerPrecomputedMeshFileService,
  ZarrMeshFileArrays,
  ZarrMeshFileBTreeService,
  ZarrMeshFileHashTableService,
  ZarrMeshFileService
}
import com.scalableminds.webknossos.datastore.services.segmentindex.{
  Hdf5SegmentIndexFileService,
  SegmentIndexFileService,
  ZarrSegmentIndexFileService
}
import com.scalableminds.webknossos.datastore.services.segmentstatistics.SegmentStatisticsFileService
import com.scalableminds.webknossos.datastore.services.uploading.UploadService
import com.scalableminds.webknossos.datastore.storage.{DataVaultService, S3ClientPoolHolder, DataStoreRedisStore}

class DataStoreModule extends AbstractModule {

  override def configure(): Unit = {
    bind(classOf[DataStoreConfig]).asEagerSingleton()
    bind(classOf[DataStoreAccessTokenService]).asEagerSingleton()
    bind(classOf[DSThreadPoolHealthService]).asEagerSingleton()
    bind(classOf[ManagedS3Service]).asEagerSingleton()
    bind(classOf[ManagedS3PathDeletionService]).asEagerSingleton()
    bind(classOf[UploadService]).asEagerSingleton()
    bind(classOf[DataSourceService]).asEagerSingleton()
    bind(classOf[DataVaultService]).asEagerSingleton()
    bind(classOf[DSRemoteWebknossosClient]).asEagerSingleton()
    bind(classOf[BinaryDataServiceHolder]).asEagerSingleton()
    bind(classOf[MappingService]).asEagerSingleton()
    bind(classOf[AdHocMeshServiceHolder]).asEagerSingleton()
    bind(classOf[ApplicationHealthService]).asEagerSingleton()
    bind(classOf[DSDatasetErrorLoggingService]).asEagerSingleton()
    bind(classOf[MeshFileService]).asEagerSingleton()
    bind(classOf[ZarrMeshFileService]).asEagerSingleton()
    bind(classOf[ZarrMeshFileArrays]).asEagerSingleton()
    bind(classOf[ZarrMeshFileHashTableService]).asEagerSingleton()
    bind(classOf[ZarrMeshFileBTreeService]).asEagerSingleton()
    bind(classOf[Hdf5MeshFileService]).asEagerSingleton()
    bind(classOf[AgglomerateService]).asEagerSingleton()
    bind(classOf[ZarrAgglomerateService]).asEagerSingleton()
    bind(classOf[Hdf5AgglomerateService]).asEagerSingleton()
    bind(classOf[PcgAgglomerateService]).asEagerSingleton()
    bind(classOf[SegmentIndexFileService]).asEagerSingleton()
    bind(classOf[SegmentStatisticsFileService]).asEagerSingleton()
    bind(classOf[ZarrSegmentIndexFileService]).asEagerSingleton()
    bind(classOf[Hdf5SegmentIndexFileService]).asEagerSingleton()
    bind(classOf[ConnectomeFileService]).asEagerSingleton()
    bind(classOf[ZarrConnectomeFileService]).asEagerSingleton()
    bind(classOf[Hdf5ConnectomeFileService]).asEagerSingleton()
    bind(classOf[NeuroglancerPrecomputedMeshFileService]).asEagerSingleton()
    bind(classOf[DSChunkCacheService]).asEagerSingleton()
    bind(classOf[DSFullMeshService]).asEagerSingleton()
    bind(classOf[DatasetCache]).asEagerSingleton()
    bind(classOf[S3ClientPoolHolder]).asEagerSingleton()
    bind(classOf[DataStoreRedisStore]).asEagerSingleton()
  }
}
