//! Scala `NativeSegmentSurface` (webknossos-native `segment_surface.rs`): the surface area and
//! voxel count of one segment in one chunk of a segmentation, for the segment statistics.
//!
//! The surface is the one ad-hoc meshing ([`super::marching_cubes`]) builds, but its triangles
//! are never built. Every vertex lies at the midpoint of a cube edge, so the area of a cube's
//! triangles depends only on the cube's configuration (one of 256) and the voxel size: the area
//! is a sum of table lookups ([`case_areas`]), computed in f64.
//!
//! A segment is measured chunk by chunk ([`SurfaceChunk::for_segment_buckets`]) and the results
//! are summed. A chunk owns the voxels of its *interior*; the interiors never overlap and cover
//! every voxel of the segment (they are buckets of the segment index, which lists every bucket
//! with a voxel of the segment). The cuboid of a chunk is its interior plus one voxel on each
//! side where the dataset has one; voxels outside of the cuboid do not belong to the segment.
//!
//! Every cube touching the interior is evaluated. A cube with voxels of the segment adds its area
//! times the fraction of these voxels that the chunk owns. The fractions sum to one over the
//! chunks owning a voxel of the segment in the cube, and each of those is measured, so summing
//! the chunks counts every cube exactly once, including cubes straddling chunk borders.
use std::collections::BTreeMap;

use crate::{
    error::{DsError, DsResult},
    models::{BUCKET_LENGTH, Vec3Double, Vec3Int},
    services::mesh::marching_cubes_table::{EDGES, TRIANGLES},
};

/// Scala `SegmentSurfaceWithVolume`: the area of the segment's marching-cubes surface (in the
/// unit of the voxel size, squared) and its voxel count in the measured mag.
#[derive(Debug, Clone, Copy, Default, PartialEq)]
pub struct SegmentSurface {
    pub area: f64,
    pub voxel_count: u64,
}

impl std::ops::Add for SegmentSurface {
    type Output = Self;
    fn add(self, other: Self) -> Self {
        Self {
            area: self.area + other.area,
            voxel_count: self.voxel_count + other.voxel_count,
        }
    }
}

/// The voxels a chunk owns: `start[axis] <= coordinate < end[axis]`, in voxels of its cuboid.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Interior {
    pub start: [usize; 3],
    pub end: [usize; 3],
}

/// Scala `SurfaceChunk`: the cuboid at `top_left` (in voxels of the mag) of `size`, owning the
/// voxels of `interior`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct SurfaceChunk {
    pub top_left: Vec3Int,
    pub size: Vec3Int,
    pub interior: Interior,
}

/// Buckets per axis of a group of buckets that may be measured as one chunk.
const GROUP_LENGTH: i32 = 2;
/// A group with at least this many buckets of the segment is measured as one chunk.
const MIN_SEGMENT_BUCKETS_PER_GROUP: usize = 4;

impl SurfaceChunk {
    /// Scala `SurfaceChunk.forSegmentBuckets`: the chunks to measure a segment in, given its
    /// buckets from the segment index (in buckets of the mag). A 2×2×2 group with at least
    /// [`MIN_SEGMENT_BUCKETS_PER_GROUP`] buckets of the segment becomes one chunk (fewer bucket
    /// loads in bulky parts); all other buckets stay single chunks.
    pub fn for_segment_buckets(segment_buckets: &[Vec3Int]) -> DsResult<Vec<Self>> {
        let mut groups: BTreeMap<(i32, i32, i32), Vec<Vec3Int>> = BTreeMap::new();
        for bucket in segment_buckets {
            let g = |v: i32| v.div_euclid(GROUP_LENGTH);
            groups
                .entry((g(bucket.x), g(bucket.y), g(bucket.z)))
                .or_default()
                .push(*bucket);
        }
        let mut chunks = Vec::new();
        for ((x, y, z), buckets) in groups {
            if buckets.len() >= MIN_SEGMENT_BUCKETS_PER_GROUP {
                let first = Vec3Int::new(x * GROUP_LENGTH, y * GROUP_LENGTH, z * GROUP_LENGTH);
                chunks.push(Self::for_buckets(first, GROUP_LENGTH)?);
            } else {
                for bucket in buckets {
                    chunks.push(Self::for_buckets(bucket, 1)?);
                }
            }
        }
        Ok(chunks)
    }

    /// The chunk whose interior is the cube of `buckets_per_axis`³ buckets at `first_bucket`. Its
    /// cuboid adds one voxel on each side, except below 0, where the dataset has no voxels.
    fn for_buckets(first_bucket: Vec3Int, buckets_per_axis: i32) -> DsResult<Self> {
        let overflow = || DsError::failure("Invalid surface chunk bucket position.");
        let length = BUCKET_LENGTH * buckets_per_axis;
        let axis = |bucket: i32| -> DsResult<(i32, usize)> {
            let interior_top_left = bucket
                .checked_mul(BUCKET_LENGTH)
                .filter(|p| *p >= 0)
                .ok_or_else(overflow)?;
            let top_left = (interior_top_left - 1).max(0);
            Ok((top_left, (interior_top_left - top_left) as usize))
        };
        let (x, sx) = axis(first_bucket.x)?;
        let (y, sy) = axis(first_bucket.y)?;
        let (z, sz) = axis(first_bucket.z)?;
        let start = [sx, sy, sz];
        let end = start.map(|s| s + length as usize);
        let size = end.map(|e| e as i32 + 1);
        Ok(Self {
            top_left: Vec3Int::new(x, y, z),
            size: Vec3Int::new(size[0], size[1], size[2]),
            interior: Interior { start, end },
        })
    }
}

/// The area of the triangle with the given corners.
pub fn triangle_area(a: [f64; 3], b: [f64; 3], c: [f64; 3]) -> f64 {
    let u = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
    let v = [c[0] - a[0], c[1] - a[1], c[2] - a[2]];
    let cross = [
        u[1] * v[2] - u[2] * v[1],
        u[2] * v[0] - u[0] * v[2],
        u[0] * v[1] - u[1] * v[0],
    ];
    (cross[0] * cross[0] + cross[1] * cross[1] + cross[2] * cross[2]).sqrt() / 2.0
}

/// For each cube configuration (the index of [`TRIANGLES`]), the total area of its triangles for
/// voxels of the given size.
pub fn case_areas(scale: [f64; 3]) -> [f64; 256] {
    let vertex = |edge: i8| {
        let midpoint = EDGES[edge as usize];
        [0, 1, 2].map(|axis| f64::from(midpoint[axis]) * scale[axis])
    };
    std::array::from_fn(|case| {
        let edges = &TRIANGLES[case];
        let count = edges.iter().position(|e| *e < 0).unwrap_or(edges.len());
        edges[..count]
            .as_chunks::<3>()
            .0
            .iter()
            .map(|&[a, b, c]| triangle_area(vertex(a), vertex(b), vertex(c)))
            .sum()
    })
}

/// The corners of a cube in the bit order of [`TRIANGLES`] (see `marching_cubes`).
const CORNERS: [[usize; 3]; 8] = [
    [0, 0, 0],
    [1, 0, 0],
    [1, 1, 0],
    [0, 1, 0],
    [0, 0, 1],
    [1, 0, 1],
    [1, 1, 1],
    [0, 1, 1],
];

/// Measures the segment (`membership`, x fastest) in the interior of a chunk, see the module
/// documentation. `areas` are the [`case_areas`] of the voxel size.
pub fn measure_surface(
    membership: &[bool],
    dimensions: [usize; 3],
    interior: Interior,
    areas: &[f64; 256],
) -> DsResult<SegmentSurface> {
    let Interior { start, end } = interior;
    if dimensions.iter().product::<usize>() != membership.len()
        || (0..3).any(|a| start[a] > end[a] || end[a] > dimensions[a])
    {
        return Err(DsError::failure(
            "The interior must satisfy 0 <= interiorStart <= interiorEnd <= dimensions.",
        ));
    }
    if (0..3).any(|axis| start[axis] == end[axis]) {
        return Ok(SegmentSurface::default());
    }
    // A 0/1 mask with a border of 0 voxels, so the cubes around the outermost voxels of the
    // cuboid are looked up like all others.
    let padded = dimensions.map(|d| d + 2);
    let mut mask = vec![0u8; padded.iter().product()];
    let mut row_any = vec![false; padded[1] * padded[2]];
    let index = |x: usize, y: usize, z: usize| x + padded[0] * (y + padded[1] * z);
    for z in 0..dimensions[2] {
        for y in 0..dimensions[1] {
            let row = &membership[dimensions[0] * (y + dimensions[1] * z)..][..dimensions[0]];
            let target = index(1, y + 1, z + 1);
            for (m, &member) in mask[target..target + dimensions[0]].iter_mut().zip(row) {
                *m = u8::from(member);
            }
            row_any[(y + 1) + padded[1] * (z + 1)] = row.contains(&true);
        }
    }

    let mut voxel_count = 0u64;
    for z in start[2] + 1..=end[2] {
        for y in start[1] + 1..=end[1] {
            let from = index(start[0] + 1, y, z);
            voxel_count += mask[from..from + (end[0] - start[0])]
                .iter()
                .map(|v| u64::from(*v))
                .sum::<u64>();
        }
    }

    // In padded coordinates, the interior is [start + 1, end + 1) and the cubes touching it have
    // their origin in [start, end].
    let inside = |axis: usize, padded: usize| padded > start[axis] && padded <= end[axis];
    let mut whole_cubes = [0u64; 256];
    let mut cube_fractions = [0f64; 256];
    for z in start[2]..=end[2] {
        for y in start[1]..=end[1] {
            let rows_any = [(y, z), (y + 1, z), (y, z + 1), (y + 1, z + 1)]
                .iter()
                .any(|&(y, z)| row_any[y + padded[1] * z]);
            if !rows_any {
                continue;
            }
            for x in start[0]..=end[0] {
                let mut cube = 0u8;
                let mut owned = 0u8;
                for (bit, [cx, cy, cz]) in CORNERS.iter().enumerate() {
                    let (px, py, pz) = (x + cx, y + cy, z + cz);
                    if mask[index(px, py, pz)] != 0 {
                        cube |= 1 << bit;
                        if inside(0, px) && inside(1, py) && inside(2, pz) {
                            owned |= 1 << bit;
                        }
                    }
                }
                if cube == 0 || cube == 0xff || owned == 0 {
                    continue;
                }
                if owned == cube {
                    whole_cubes[cube as usize] += 1;
                } else {
                    cube_fractions[cube as usize] +=
                        f64::from(owned.count_ones()) / f64::from(cube.count_ones());
                }
            }
        }
    }
    let area = (0..256)
        .map(|case| areas[case] * (whole_cubes[case] as f64 + cube_fractions[case]))
        .sum();
    Ok(SegmentSurface { area, voxel_count })
}

/// Scala `SegmentStatisticsMath.sphericity` (as in voxelytics statistics files):
/// `π^(1/3) · (6 · volume)^(2/3) / area`, 1 for a ball. `voxel_size` is the size of a voxel in
/// the mag the voxels were counted in. 0 for a segment without surface.
pub fn sphericity(area: f64, voxel_count: u64, voxel_size: Vec3Double) -> f64 {
    if area <= 0.0 {
        return 0.0;
    }
    let volume = voxel_count as f64 * voxel_size.x * voxel_size.y * voxel_size.z;
    std::f64::consts::PI.cbrt() * (6.0 * volume).powf(2.0 / 3.0) / area
}

#[cfg(test)]
mod services_surface_tests;
