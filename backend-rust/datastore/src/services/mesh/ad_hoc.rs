//! Binary cuboid → mapped segment membership → MarchingCubes, with the Scala actor pool limit.
use crate::{
    datareaders::RequestedAdditionalCoordinate,
    error::{DsError, DsResult, blocking},
    models::{
        DataSourceId, StaticLayer, Vec3Double,
        data_requests::{Cuboid, DataServiceDataRequest, DataServiceRequestSettings},
    },
    services::{
        BinaryDataService,
        agglomerate::mapping::{MappingService, integer_width, narrow_id},
        agglomerate::{AgglomerateDataMapper, AgglomerateService},
        binary_data::AgglomerateMapper,
        mesh::marching_cubes::{AdHocMesh, marching_cubes_indexed},
        mesh::surface::{Interior, SegmentSurface, case_areas, measure_surface},
    },
};
use std::{collections::HashMap, sync::Arc, time::Duration};
use tokio::sync::{OwnedSemaphorePermit, Semaphore};
#[derive(Debug, Clone, Copy, PartialEq, Eq, serde::Serialize)]
pub enum MappingType {
    Json,
    Agglomerate,
}
impl MappingType {
    pub fn from_json(value: &serde_json::Value) -> crate::models::JsResult<Self> {
        use crate::models::json::{JsError, read_string};
        match read_string(value)?.as_str() {
            "JSON" => Ok(Self::Json),
            "AGGLOMERATE" | "HDF5" => Ok(Self::Agglomerate),
            other => Err(JsError::new(format!(
                "Error. Expected a enum valid value but got {other}."
            ))),
        }
    }
}
#[derive(Clone)]
pub struct AdHocMeshRequest {
    pub dataset_id: Option<String>,
    pub data_source_id: Option<DataSourceId>,
    pub layer: Arc<StaticLayer>,
    pub cuboid: Cuboid,
    pub segment_id: u64,
    pub voxel_size_factor: Vec3Double,
    pub mapping: Option<String>,
    pub mapping_type: Option<MappingType>,
    pub additional_coordinates: Option<Vec<RequestedAdditionalCoordinate>>,
    pub annotation_version: Option<i64>,
    pub find_neighbors: bool,
}
pub struct AdHocMeshService {
    binary: Arc<BinaryDataService>,
    agglomerates: Arc<AgglomerateService>,
    mappings: Arc<MappingService>,
    pool: Arc<Semaphore>,
    timeout: Duration,
}
impl AdHocMeshService {
    pub fn new(
        binary: Arc<BinaryDataService>,
        agglomerates: Arc<AgglomerateService>,
        mappings: Arc<MappingService>,
        timeout: Duration,
        pool_size: usize,
    ) -> Self {
        Self {
            binary,
            agglomerates,
            mappings,
            pool: Arc::new(Semaphore::new(pool_size.max(1))),
            timeout,
        }
    }
    pub async fn generate(
        &self,
        request: AdHocMeshRequest,
        token: Option<&str>,
    ) -> DsResult<AdHocMesh> {
        tokio::time::timeout(self.timeout, self.generate_inner(request, token))
            .await
            .map_err(|_| DsError::failure("Ad-hoc mesh request timed out."))?
    }
    /// Scala `measureSurface` (`SegmentSurfaceRequest` on the actor pool): the surface of the
    /// segment in the interior of the request's cuboid, see [`super::surface`].
    pub async fn measure_surface(
        &self,
        request: AdHocMeshRequest,
        interior: Interior,
        token: Option<&str>,
    ) -> DsResult<SegmentSurface> {
        tokio::time::timeout(self.timeout, async {
            let permit = self.acquire().await?;
            let mag = request.cuboid.mag();
            let scale = [
                f64::from(mag.x) * request.voxel_size_factor.x,
                f64::from(mag.y) * request.voxel_size_factor.y,
                f64::from(mag.z) * request.voxel_size_factor.z,
            ];
            let dimensions = cuboid_dimensions(&request);
            let cuboid = self.load_mapped_cuboid(request, token).await?;
            blocking(move || {
                let _permit = permit;
                let membership = cuboid.membership()?;
                measure_surface(&membership, dimensions, interior, &cached_case_areas(scale))
            })
            .await
        })
        .await
        .map_err(|_| DsError::failure("Ad-hoc mesh request timed out."))?
    }
    async fn acquire(&self) -> DsResult<OwnedSemaphorePermit> {
        Arc::clone(&self.pool)
            .acquire_owned()
            .await
            .map_err(DsError::from_exception)
    }
    async fn generate_inner(
        &self,
        request: AdHocMeshRequest,
        token: Option<&str>,
    ) -> DsResult<AdHocMesh> {
        let permit = self.acquire().await?;
        let position = request.cuboid.top_left.in_mag();
        let mag = request.cuboid.mag();
        let scale = [
            mag.x as f32 * request.voxel_size_factor.x as f32,
            mag.y as f32 * request.voxel_size_factor.y as f32,
            mag.z as f32 * request.voxel_size_factor.z as f32,
        ];
        let dimensions = cuboid_dimensions(&request);
        let find_neighbors = request.find_neighbors;
        let cuboid = self.load_mapped_cuboid(request, token).await?;
        blocking(move || {
            // Keep the pool slot until CPU work finishes, including after the waiting caller times out.
            let _permit = permit;
            let membership = cuboid.membership()?;
            marching_cubes_indexed(
                &membership,
                dimensions,
                [position.x as f32, position.y as f32, position.z as f32],
                scale,
                find_neighbors,
            )
        })
        .await
    }
    /// Scala `loadMappedCuboid`: the cuboid of the request with the mapping applied, together
    /// with the segment id to look for in it.
    async fn load_mapped_cuboid(
        &self,
        request: AdHocMeshRequest,
        token: Option<&str>,
    ) -> DsResult<MappedCuboid> {
        if !request.layer.is_segmentation() {
            return Err(DsError::failure("Data layer must be a segmentation layer."));
        }
        let width = integer_width(request.layer.element_class)?;
        let count = request.cuboid.volume()?;
        request.cuboid.bottom_right()?;
        let mut data_request = DataServiceDataRequest {
            dataset_id: request.dataset_id,
            data_source_id: request.data_source_id,
            data_layer: request.layer,
            cuboid: request.cuboid,
            settings: DataServiceRequestSettings {
                version: request.annotation_version,
                additional_coordinates: request.additional_coordinates,
                ..Default::default()
            },
        };
        let mut data = self.binary.read(&data_request, token).await?;
        if request.mapping_type == Some(MappingType::Agglomerate) && request.mapping.is_some() {
            // Explicit meshing mappings also apply above BinaryDataService's automatic mag16 limit.
            data_request.settings.applied_agglomerate = request.mapping.clone();
            data = AgglomerateDataMapper(Arc::clone(&self.agglomerates))
                .apply(&data_request, data, token)
                .await
                .map_err(|e| {
                    DsError::from(e).wrap("failed to apply agglomerate for ad-hoc meshing")
                })?;
        }
        if data.len()
            != count
                .checked_mul(width)
                .ok_or_else(|| DsError::failure("Mesh data size overflow."))?
        {
            return Err(DsError::failure(
                "Mesh data does not match cuboid dimensions.",
            ));
        }
        let mapping = if request.mapping_type == Some(MappingType::Json) {
            if let Some(name) = request.mapping.as_deref() {
                let source = data_request
                    .data_source_id
                    .as_ref()
                    .ok_or_else(DsError::empty)?;
                Some(
                    self.mappings
                        .load(source, &data_request.data_layer.name, name, width)
                        .await?,
                )
            } else {
                None
            }
        } else {
            None
        };
        let segment = narrow_id(request.segment_id, width);
        let segment = mapping
            .as_ref()
            .and_then(|m| m.get(&segment))
            .copied()
            .unwrap_or(segment);
        Ok(MappedCuboid {
            data,
            width,
            count,
            mapping,
            segment,
        })
    }
}
fn cuboid_dimensions(request: &AdHocMeshRequest) -> [usize; 3] {
    [
        request.cuboid.width as usize,
        request.cuboid.height as usize,
        request.cuboid.depth as usize,
    ]
}
/// A loaded cuboid with its JSON mapping (if any) and the (mapped) segment id to look for.
struct MappedCuboid {
    data: Vec<u8>,
    width: usize,
    count: usize,
    mapping: Option<Arc<HashMap<u64, u64>>>,
    segment: u64,
}
impl MappedCuboid {
    /// Whether each voxel (x fastest) belongs to the segment.
    fn membership(&self) -> DsResult<Vec<bool>> {
        let mut membership = Vec::new();
        membership
            .try_reserve_exact(self.count)
            .map_err(DsError::from_exception)?;
        for bytes in self.data.chunks_exact(self.width) {
            let mut word = [0; 8];
            word[..self.width].copy_from_slice(bytes);
            let id = u64::from_le_bytes(word);
            membership.push(
                self.mapping
                    .as_ref()
                    .and_then(|m| m.get(&id))
                    .copied()
                    .unwrap_or(id)
                    == self.segment,
            );
        }
        Ok(membership)
    }
}
thread_local! {
    /// The [`case_areas`] of the last voxel size measured on this thread. All chunks of a segment,
    /// and usually all segments of a dataset, share the voxel size.
    static CACHED_CASE_AREAS: std::cell::Cell<Option<([f64; 3], [f64; 256])>> =
        const { std::cell::Cell::new(None) };
}
fn cached_case_areas(scale: [f64; 3]) -> [f64; 256] {
    CACHED_CASE_AREAS.with(|cache| match cache.get() {
        Some((cached, areas)) if cached == scale => areas,
        _ => {
            let areas = case_areas(scale);
            cache.set(Some((scale, areas)));
            areas
        }
    })
}
#[cfg(test)]
mod services_ad_hoc_tests;
