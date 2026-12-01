//! SegmentStatisticsController: index queries, statistics files and bucket-based statistics.
use axum::{
    Json, Router,
    extract::{Path, State, rejection::JsonRejection},
    http::StatusCode,
    response::{IntoResponse, Response},
    routing::{get, post},
};
use serde_json::{Value, json};
use std::sync::Arc;

use crate::{
    AppState,
    access::{AccessResult, TokenContext},
    clients::{tracingstore::TracingstoreClient, wk::WkClient},
    controller,
    datareaders::RequestedAdditionalCoordinate,
    error::{DsError, DsResult},
    models::{
        BUCKET_LENGTH, StaticLayer, UsableDataSource, Vec3Double, Vec3Int,
        datasource::{read_unsigned_long, unsigned_long_envelope},
        json::{
            Fields, JsError, JsResult, play_f32_value, play_f64_value, read_i64, read_list,
            read_string,
        },
    },
    services::segment::index::{
        SegmentIndexService, segment_ids_for_agglomerate_id_if_needed,
        top_lefts_to_target_mag_buckets,
    },
    services::{
        agglomerate::AgglomerateService,
        mesh::{
            ad_hoc::MappingType,
            file::MeshFileService,
            full::{FullMeshRequest, FullMeshService},
            surface::{SegmentSurface, sphericity},
        },
        segment::index_statistics::IndexStatisticsService,
        segment::statistics_file::{
            StatisticsFileService, combined_covariance, rescale_volume, weighted_center,
        },
    },
};

use super::helpers::{DatasetLayers, dataset_id, validated_body};

pub fn router() -> Router<AppState> {
    let routes = Router::new()
        .route(
            "/data/datasets/{datasetId}/layers/{dataLayerName}/hasSegmentIndex",
            get(has_segment_index),
        )
        .route(
            "/data/datasets/{datasetId}/layers/{dataLayerName}/segmentIndex",
            post(query_segment_index),
        )
        .route(
            "/data/datasets/{datasetId}/layers/{dataLayerName}/segmentIndex/{segmentId}",
            post(segment_index),
        )
        .route(
            "/data/datasets/{datasetId}/layers/{dataLayerName}/segmentStatisticsFile",
            get(statistics_file_info),
        )
        .route(
            "/data/datasets/{datasetId}/layers/{dataLayerName}/segmentStatistics/volume",
            post(segment_volume),
        )
        .route(
            "/data/datasets/{datasetId}/layers/{dataLayerName}/segmentStatistics/boundingBox",
            post(segment_bounding_box),
        )
        .route(
            "/data/datasets/{datasetId}/layers/{dataLayerName}/segmentStatistics/covarianceMatrix",
            post(segment_covariance),
        )
        .route(
            "/data/datasets/{datasetId}/layers/{dataLayerName}/segmentStatistics/maxDistance",
            post(segment_max_distance),
        )
        .route(
            "/data/datasets/{datasetId}/layers/{dataLayerName}/segmentStatistics/centerOfMass",
            post(segment_center),
        )
        .route(
            "/data/datasets/{datasetId}/layers/{dataLayerName}/segmentStatistics/sphericity",
            post(segment_sphericity),
        )
        .route(
            "/data/datasets/{datasetId}/layers/{dataLayerName}/segmentStatistics/surfaceArea",
            post(segment_surface_area),
        );
    controller(routes, true)
}

async fn has_segment_index(
    State(layers): State<DatasetLayers>,
    tc: TokenContext,
    Path((id, layer_name)): Path<(String, String)>,
) -> AccessResult<Json<bool>> {
    let (source, layer) = layers.readable(&tc, &id, &layer_name).await?;
    Ok(Json(
        SegmentIndexService::look_up(&source.id, &layer).is_ok(),
    ))
}

/// Scala `GetSegmentIndexParameters` / `GetMultipleSegmentIndexParameters` (fields used here).
struct Parameters {
    segment_ids: Vec<u64>,
    mag: Vec3Int,
    cube_size: Vec3Int,
    mapping_name: Option<String>,
    editable_mapping_tracing_id: Option<String>,
    annotation_version: Option<i64>,
    additional_coordinates: Option<Vec<RequestedAdditionalCoordinate>>,
}

fn read_parameters(json: &Value, multiple: bool) -> JsResult<Parameters> {
    read_parameters_mode(json, multiple, multiple)
}
fn read_parameters_mode(
    json: &Value,
    multiple: bool,
    allow_editable: bool,
) -> JsResult<Parameters> {
    let mut f = Fields::new(json);
    let segment_ids = if multiple {
        f.req("segmentIds", |v| read_list(v, read_unsigned_long))
    } else {
        Ok(Vec::new())
    };
    let positive_vec = |v: &Value| {
        let v = Vec3Int::from_json(v)?;
        if v.x <= 0 || v.y <= 0 || v.z <= 0 {
            return Err(JsError::new("Components must be positive."));
        }
        Ok(v)
    };
    let mag = f.req("mag", positive_vec);
    let cube_size = if multiple {
        Ok(Vec3Int::new(1, 1, 1))
    } else {
        f.req("cubeSize", positive_vec)
    };
    let additional = f.opt("additionalCoordinates", |v| {
        read_list(v, RequestedAdditionalCoordinate::from_json)
    });
    let mapping_name = f.opt("mappingName", read_string);
    let editable = if allow_editable {
        f.opt("editableMappingTracingId", read_string)
    } else {
        Ok(None)
    };
    let annotation_version = f.opt("annotationVersion", read_i64);
    f.finish()?;
    Ok(Parameters {
        segment_ids: segment_ids?,
        mag: mag?,
        cube_size: cube_size?,
        mapping_name: mapping_name?,
        editable_mapping_tracing_id: editable?,
        annotation_version: annotation_version?,
        additional_coordinates: additional?,
    })
}

#[allow(clippy::too_many_arguments)]
async fn bucket_positions(
    segment_index: &SegmentIndexService,
    agglomerates: &Arc<AgglomerateService>,
    wk_client: &WkClient,
    tracingstore: &TracingstoreClient,
    tc: &TokenContext,
    source: &UsableDataSource,
    layer: &StaticLayer,
    params: &Parameters,
    editable: Option<&str>,
    segment_or_agglomerate: i64,
    omit_missing: bool,
) -> DsResult<Vec<Vec3Int>> {
    let key = SegmentIndexService::look_up(&source.id, layer)?;
    let segment_ids = segment_ids_for_agglomerate_id_if_needed(
        agglomerates,
        wk_client,
        tracingstore,
        &source.id,
        layer,
        params.mapping_name.as_deref(),
        editable,
        params.annotation_version,
        segment_or_agglomerate,
        None,
        omit_missing,
        tc,
    )
    .await?;
    let top_lefts = segment_index
        .read_segment_indices(&key, &segment_ids, tc.user_token.as_deref())
        .await?;
    Ok(top_lefts_to_target_mag_buckets(&top_lefts, params.mag))
}

#[allow(clippy::too_many_arguments)]
async fn segment_index(
    State(layers): State<DatasetLayers>,
    State(segment_index): State<Arc<SegmentIndexService>>,
    State(agglomerates): State<Arc<AgglomerateService>>,
    State(wk_client): State<WkClient>,
    State(tracingstore): State<TracingstoreClient>,
    tc: TokenContext,
    Path((id, layer_name, segment)): Path<(String, String, String)>,
    body: Result<Json<Value>, JsonRejection>,
) -> AccessResult<Response> {
    let params = match validated_body(body, |v| read_parameters(v, false)) {
        Ok(params) => params,
        Err(response) => return Ok(*response),
    };
    let (source, layer) = layers.readable(&tc, &id, &layer_name).await?;
    let segment: i64 = segment.parse().map_err(|_| {
        DsError::from_exception(format!(
            "java.lang.NumberFormatException: For input string: \"{segment}\""
        ))
    })?;
    // Key lookup precedes the mapping lookup in Scala.
    SegmentIndexService::look_up(&source.id, &layer)?;
    let buckets = bucket_positions(
        &segment_index,
        &agglomerates,
        &wk_client,
        &tracingstore,
        &tc,
        &source,
        &layer,
        &params,
        None,
        segment,
        false,
    )
    .await?;
    let cube = params.cube_size;
    let mut positions: Vec<Vec3Int> = Vec::new();
    let mut seen = std::collections::HashSet::new();
    for bucket in buckets {
        let scaled = bucket.scale(BUCKET_LENGTH) / cube;
        if seen.insert(scaled) {
            positions.push(scaled);
        }
    }
    let positions: Vec<Vec3Int> = positions.into_iter().map(|p| p * cube).collect();
    Ok(Json(positions).into_response())
}

#[allow(clippy::too_many_arguments)]
async fn query_segment_index(
    State(layers): State<DatasetLayers>,
    State(segment_index): State<Arc<SegmentIndexService>>,
    State(agglomerates): State<Arc<AgglomerateService>>,
    State(wk_client): State<WkClient>,
    State(tracingstore): State<TracingstoreClient>,
    tc: TokenContext,
    Path((id, layer_name)): Path<(String, String)>,
    body: Result<Json<Value>, JsonRejection>,
) -> AccessResult<Response> {
    let params = match validated_body(body, |v| read_parameters(v, true)) {
        Ok(params) => params,
        Err(response) => return Ok(*response),
    };
    let (source, layer) = layers.readable(&tc, &id, &layer_name).await?;
    SegmentIndexService::look_up(&source.id, &layer)?;
    let mut result = Vec::new();
    for segment in &params.segment_ids {
        let positions = bucket_positions(
            &segment_index,
            &agglomerates,
            &wk_client,
            &tracingstore,
            &tc,
            &source,
            &layer,
            &params,
            params.editable_mapping_tracing_id.as_deref(),
            *segment as i64,
            true,
        )
        .await?;
        result.push(json!({"segmentId": unsigned_long_envelope(*segment), "positions": positions}));
    }
    Ok(Json(result).into_response())
}

async fn statistics_file_info(
    State(layers): State<DatasetLayers>,
    State(statistics_file): State<Arc<StatisticsFileService>>,
    tc: TokenContext,
    Path((id, name)): Path<(String, String)>,
) -> AccessResult<Json<Value>> {
    let (source, layer) = layers.readable(&tc, &id, &name).await?;
    if layer
        .attachments
        .as_ref()
        .and_then(|a| a.segment_statistics.as_ref())
        .is_none()
    {
        return Ok(Json(json!([])));
    }
    let key = StatisticsFileService::look_up(&source.id, &layer)?;
    let info = statistics_file
        .infos(&key, &layer, tc.user_token.as_deref())
        .await?;
    Ok(Json(json!([info])))
}

#[derive(Clone, Copy)]
enum Metric {
    Volume,
    BoundingBox,
    Covariance,
    MaxDistance,
    Center,
    Sphericity,
}
impl Metric {
    fn name(self) -> &'static str {
        match self {
            Self::Volume => "volumes",
            Self::Covariance => "covariance_matrix",
            Self::MaxDistance => "max_distances",
            Self::Center => "center_of_mass",
            Self::Sphericity => "sphericities",
            Self::BoundingBox => unreachable!("bounding boxes use the index"),
        }
    }
    fn remaps(self) -> bool {
        matches!(self, Self::Volume | Self::Covariance | Self::Center)
    }
}
/// Scala `Seq[Float]`-based results, written with Play's float rendering.
fn rows_json(metric: Metric, rows: &[Vec<f32>]) -> Value {
    let floats = |row: &[f32]| Value::Array(row.iter().map(|v| play_f32_value(*v)).collect());
    match metric {
        Metric::Center => Value::Array(rows.iter().map(|row| floats(row)).collect()),
        Metric::Covariance => Value::Array(
            rows.iter()
                .map(|row| Value::Array(row.as_chunks::<3>().0.iter().map(|r| floats(r)).collect()))
                .collect(),
        ),
        _ => Value::Array(rows.iter().map(|row| play_f32_value(row[0])).collect()),
    }
}
#[allow(clippy::too_many_arguments)]
async fn from_statistics_file(
    statistics_file: &StatisticsFileService,
    agglomerates: &Arc<AgglomerateService>,
    wk_client: &WkClient,
    tracingstore: &TracingstoreClient,
    tc: &TokenContext,
    source: &UsableDataSource,
    layer: &StaticLayer,
    params: &Parameters,
    metric: Metric,
) -> DsResult<Value> {
    let token = tc.user_token.as_deref();
    let key = StatisticsFileService::look_up(&source.id, layer)?;
    let remap = statistics_file
        .check_compatible(
            &key,
            layer,
            params.mag,
            params.mapping_name.as_deref(),
            metric.remaps(),
            token,
        )
        .await?;
    let ids = params
        .segment_ids
        .iter()
        .map(|id| *id as i64)
        .collect::<Vec<_>>();
    let (file_mag, _) = statistics_file.mag_and_mapping(&key, layer, token).await?;
    if !remap {
        return if matches!(metric, Metric::Volume) {
            let volumes = statistics_file
                .volumes(&key, &ids, token)
                .await?
                .into_iter()
                .map(|v| rescale_volume(v, file_mag, params.mag))
                .collect::<DsResult<Vec<_>>>()?;
            Ok(json!(volumes))
        } else {
            Ok(rows_json(
                metric,
                &statistics_file
                    .float_rows(&key, metric.name(), &ids, token)
                    .await?,
            ))
        };
    }
    let mut values = Vec::new();
    // Each agglomerate read batches its segments; avoid multiplying fan-out here.
    for id in ids {
        let ids = segment_ids_for_agglomerate_id_if_needed(
            agglomerates,
            wk_client,
            tracingstore,
            &source.id,
            layer,
            params.mapping_name.as_deref(),
            None,
            params.annotation_version,
            id,
            None,
            false,
            tc,
        )
        .await?;
        let volumes = statistics_file.volumes(&key, &ids, token).await?;
        if matches!(metric, Metric::Volume) {
            let sum = volumes.iter().fold(0i64, |n, v| n.wrapping_add(*v));
            values.push(json!(rescale_volume(sum, file_mag, params.mag)?));
        } else {
            let volumes = volumes
                .into_iter()
                .map(|v| rescale_volume(v, file_mag, Vec3Int::ones()))
                .collect::<DsResult<Vec<_>>>()?;
            let centers = statistics_file
                .float_rows(&key, "center_of_mass", &ids, token)
                .await?;
            if matches!(metric, Metric::Center) {
                let center = weighted_center(&centers, &volumes)?;
                values.push(Value::Array(
                    center.iter().map(|v| play_f32_value(*v as f32)).collect(),
                ));
            } else {
                let matrices = statistics_file
                    .float_rows(&key, "covariance_matrix", &ids, token)
                    .await?;
                let matrix = combined_covariance(&matrices, &centers, &volumes)?;
                values.push(Value::Array(
                    matrix
                        .iter()
                        .map(|row| Value::Array(row.iter().map(|v| play_f32_value(*v)).collect()))
                        .collect(),
                ));
            }
        }
    }
    Ok(json!(values))
}
#[allow(clippy::too_many_arguments)]
async fn statistics(
    State(layers): State<DatasetLayers>,
    State(statistics_file): State<Arc<StatisticsFileService>>,
    State(agglomerates): State<Arc<AgglomerateService>>,
    State(wk_client): State<WkClient>,
    State(tracingstore): State<TracingstoreClient>,
    State(index_statistics): State<Arc<IndexStatisticsService>>,
    tc: TokenContext,
    Path((id, name)): Path<(String, String)>,
    body: Result<Json<Value>, JsonRejection>,
    metric: Metric,
) -> AccessResult<Response> {
    let params = match validated_body(body, |v| read_parameters_mode(v, true, false)) {
        Ok(p) => p,
        Err(response) => return Ok(*response),
    };
    let (source, layer) = layers.readable(&tc, &id, &name).await?;
    if !matches!(metric, Metric::BoundingBox) {
        let from_file = from_statistics_file(
            &statistics_file,
            &agglomerates,
            &wk_client,
            &tracingstore,
            &tc,
            &source,
            &layer,
            &params,
            metric,
        )
        .await;
        match from_file {
            Ok(values) => return Ok(statistics_json(&values)),
            Err(error) if !matches!(metric, Metric::Volume) => return Err(error.into()),
            // Scala falls back on both absent and incompatible/corrupt statistics files.
            Err(_) => {}
        }
    }
    let key = SegmentIndexService::look_up(&source.id, &layer)?;
    let mapping = params
        .mapping_name
        .as_deref()
        .map(|m| AgglomerateService::look_up(&source.id, &layer, m))
        .transpose()?;
    let mut values = Vec::new();
    for segment in params.segment_ids {
        if matches!(metric, Metric::Volume) {
            values.push(json!(
                index_statistics
                    .volume(
                        &id,
                        &layer,
                        &key,
                        mapping.as_ref(),
                        segment as i64,
                        params.mag,
                        tc.user_token.as_deref()
                    )
                    .await?
            ));
        } else {
            values.push(json!(
                index_statistics
                    .bounding_box(
                        &id,
                        &layer,
                        &key,
                        mapping.as_ref(),
                        segment as i64,
                        params.mag,
                        tc.user_token.as_deref()
                    )
                    .await?
            ));
        }
    }
    Ok(statistics_json(&json!(values)))
}
fn statistics_json(values: &Value) -> Response {
    (
        [(axum::http::header::CONTENT_TYPE, "application/json")],
        crate::models::json::compact(values),
    )
        .into_response()
}
macro_rules! statistics_handler {
    ($handler:ident,$metric:ident) => {
        #[allow(clippy::too_many_arguments)]
        async fn $handler(
            layers: State<DatasetLayers>,
            statistics_file: State<Arc<StatisticsFileService>>,
            agglomerates: State<Arc<AgglomerateService>>,
            wk_client: State<WkClient>,
            tracingstore: State<TracingstoreClient>,
            index_statistics: State<Arc<IndexStatisticsService>>,
            tc: TokenContext,
            path: Path<(String, String)>,
            body: Result<Json<Value>, JsonRejection>,
        ) -> AccessResult<Response> {
            statistics(
                layers,
                statistics_file,
                agglomerates,
                wk_client,
                tracingstore,
                index_statistics,
                tc,
                path,
                body,
                Metric::$metric,
            )
            .await
        }
    };
}
statistics_handler!(segment_volume, Volume);
statistics_handler!(segment_bounding_box, BoundingBox);
statistics_handler!(segment_covariance, Covariance);
statistics_handler!(segment_max_distance, MaxDistance);
statistics_handler!(segment_center, Center);

struct SurfaceParameters {
    mag: Vec3Int,
    ids: Vec<u64>,
    mapping: Option<String>,
    coordinates: Option<Vec<RequestedAdditionalCoordinate>>,
    mesh: Option<String>,
}
fn surface_parameters(value: &Value) -> JsResult<SurfaceParameters> {
    let mut f = Fields::new(value);
    let mag = f.req("mag", Vec3Int::from_json);
    let ids = f.req("segmentIds", |v| read_list(v, read_unsigned_long));
    let mapping = f.opt("mappingName", read_string);
    let coordinates = f.opt("additionalCoordinates", |v| {
        read_list(v, RequestedAdditionalCoordinate::from_json)
    });
    let mesh = f.opt("meshFileName", read_string);
    // Scala parses this field but its surface-area fallback intentionally constructs version=None.
    let _version = f.opt("annotationVersion", read_i64);
    f.finish()?;
    Ok(SurfaceParameters {
        mag: mag?,
        ids: ids?,
        mapping: mapping?,
        coordinates: coordinates?,
        mesh: mesh?,
    })
}
async fn segment_surface_area(
    State(layers): State<DatasetLayers>,
    State(statistics_file): State<Arc<StatisticsFileService>>,
    State(mesh_files): State<Arc<MeshFileService>>,
    State(full_mesh): State<Arc<FullMeshService>>,
    tc: TokenContext,
    Path((id, name)): Path<(String, String)>,
    body: Result<Json<Value>, JsonRejection>,
) -> AccessResult<Response> {
    let p = match validated_body(body, surface_parameters) {
        Ok(p) => p,
        Err(r) => return Ok(*r),
    };
    let (source, layer) = layers.readable(&tc, &id, &name).await?;
    let id = dataset_id(&id)?;
    let token = tc.user_token.as_deref();
    let from_file = async {
        let key = StatisticsFileService::look_up(&source.id, &layer)?;
        statistics_file
            .check_compatible(&key, &layer, p.mag, p.mapping.as_deref(), false, token)
            .await?;
        let ids = p.ids.iter().map(|id| *id as i64).collect::<Vec<_>>();
        let rows = statistics_file
            .float_rows(&key, "surfaces", &ids, token)
            .await?;
        Ok::<_, DsError>(
            rows.into_iter()
                .map(|r| f64::from(r[0]))
                .collect::<Vec<_>>(),
        )
    }
    .await;
    let values = if let Ok(values) = from_file {
        values
    } else {
        let mesh_file_mapping_matches = if let Some(mesh) = p.mesh.as_deref() {
            let key = MeshFileService::look_up(&source.id, &layer, mesh)?;
            mesh_files.mapping_name(&key, token).await? == p.mapping
        } else {
            false
        };
        let mut values = Vec::new();
        for segment in p.ids {
            let request = surface_request(segment, p.mag, p.mapping.clone(), p.coordinates.clone());
            values.push(if mesh_file_mapping_matches {
                let request = FullMeshRequest {
                    mesh_file_name: p.mesh.clone(),
                    ..request
                };
                full_mesh
                    .cached_mesh_file_surface_area(&id, &source, Arc::clone(&layer), &request, &tc)
                    .await?
            } else {
                ad_hoc_surface(&full_mesh, &id, &source, &layer, &request, &tc)
                    .await?
                    .area
            });
        }
        values
    };
    Ok(doubles_json(&values))
}

/// Scala `getSegmentSphericity`: prefer the segment statistics file (if present and compatible
/// with the request); otherwise compute the sphericities from the surface and voxel count of the
/// segment's ad-hoc mesh (needs a segment index).
async fn segment_sphericity(
    State(layers): State<DatasetLayers>,
    State(statistics_file): State<Arc<StatisticsFileService>>,
    State(full_mesh): State<Arc<FullMeshService>>,
    tc: TokenContext,
    Path((id, name)): Path<(String, String)>,
    body: Result<Json<Value>, JsonRejection>,
) -> AccessResult<Response> {
    let params = match validated_body(body, |v| read_parameters_mode(v, true, false)) {
        Ok(p) => p,
        Err(response) => return Ok(*response),
    };
    let (source, layer) = layers.readable(&tc, &id, &name).await?;
    let from_file = async {
        let key = StatisticsFileService::look_up(&source.id, &layer)?;
        let token = tc.user_token.as_deref();
        statistics_file
            .check_compatible(
                &key,
                &layer,
                params.mag,
                params.mapping_name.as_deref(),
                false,
                token,
            )
            .await?;
        let ids = params
            .segment_ids
            .iter()
            .map(|id| *id as i64)
            .collect::<Vec<_>>();
        let rows = statistics_file
            .float_rows(&key, Metric::Sphericity.name(), &ids, token)
            .await?;
        Ok::<_, DsError>(
            rows.into_iter()
                .map(|r| f64::from(r[0]))
                .collect::<Vec<_>>(),
        )
    }
    .await;
    let values = if let Ok(values) = from_file {
        values
    } else {
        let id = dataset_id(&id)?;
        let mag = params.mag;
        let factor = source.scale.factor;
        let voxel_size = Vec3Double::new(
            f64::from(mag.x) * factor.x,
            f64::from(mag.y) * factor.y,
            f64::from(mag.z) * factor.z,
        );
        let mut values = Vec::new();
        for segment in &params.segment_ids {
            let request = surface_request(
                *segment,
                mag,
                params.mapping_name.clone(),
                params.additional_coordinates.clone(),
            );
            let surface = ad_hoc_surface(&full_mesh, &id, &source, &layer, &request, &tc).await?;
            values.push(sphericity(surface.area, surface.voxel_count, voxel_size));
        }
        values
    };
    Ok(doubles_json(&values))
}

/// Scala `adHocSurface`: the surface of the segment's ad-hoc mesh and its voxel count, shared by
/// the surface area and sphericity requests. Only agglomerate mappings can be applied; other
/// mapping names (e.g. JSON mappings, which only the frontend applies) are rejected rather than
/// measuring the unmapped segment.
async fn ad_hoc_surface(
    full_mesh: &FullMeshService,
    dataset: &str,
    source: &UsableDataSource,
    layer: &Arc<StaticLayer>,
    request: &FullMeshRequest,
    tc: &TokenContext,
) -> DsResult<SegmentSurface> {
    if let Some(name) = request.mapping_name.as_deref()
        && !AgglomerateService::list_agglomerate_files(layer)
            .iter()
            .any(|file| file == name)
    {
        return Err(DsError::failure(format!(
            "Measuring the surface of a segment supports only agglomerate mappings, but \
             “{name}” is not an agglomerate file of the layer."
        ))
        .with_param_status(StatusCode::BAD_REQUEST));
    }
    full_mesh
        .cached_surface(dataset, source, Arc::clone(layer), request, tc)
        .await
}

/// Scala `surfaceFullMeshRequest`.
fn surface_request(
    segment_id: u64,
    mag: Vec3Int,
    mapping_name: Option<String>,
    additional_coordinates: Option<Vec<RequestedAdditionalCoordinate>>,
) -> FullMeshRequest {
    FullMeshRequest {
        mesh_file_name: None,
        lod: None,
        segment_id,
        mapping_type: mapping_name.as_ref().map(|_| MappingType::Agglomerate),
        mapping_name,
        editable_mapping_tracing_id: None,
        annotation_version: None,
        mag: Some(mag),
        seed_position: None,
        additional_coordinates,
    }
}

/// Play `Json.toJson(Seq[Double])`.
fn doubles_json(values: &[f64]) -> Response {
    Json(Value::Array(
        values.iter().map(|v| play_f64_value(*v)).collect(),
    ))
    .into_response()
}
