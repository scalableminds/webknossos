use super::*;
use crate::services::mesh::marching_cubes::marching_cubes_indexed;

/// xorshift64*, so the tests need no dependency.
struct Random(u64);
impl Random {
    fn next(&mut self) -> u64 {
        self.0 ^= self.0 >> 12;
        self.0 ^= self.0 << 25;
        self.0 ^= self.0 >> 27;
        self.0.wrapping_mul(0x2545_f491_4f6c_dd1d)
    }
    fn chance(&mut self, probability: f64) -> bool {
        (self.next() >> 11) as f64 / (1u64 << 53) as f64 <= probability
    }
}

/// The area of the closed mesh the ad-hoc mesher builds for the whole volume (padded with a
/// border of background so that no face is missing), summed in f64.
fn mesh_area(membership: &[bool], dimensions: [usize; 3], scale: [f32; 3]) -> f64 {
    let padded = dimensions.map(|d| d + 2);
    let mut voxels = vec![false; padded.iter().product()];
    for z in 0..dimensions[2] {
        for y in 0..dimensions[1] {
            for x in 0..dimensions[0] {
                voxels[(x + 1) + padded[0] * ((y + 1) + padded[1] * (z + 1))] =
                    membership[x + dimensions[0] * (y + dimensions[1] * z)];
            }
        }
    }
    let mesh = marching_cubes_indexed(&voxels, padded, [0.0; 3], scale, false).unwrap();
    mesh.indices
        .as_chunks::<3>()
        .0
        .iter()
        .map(|face| {
            let v = face.map(|i| {
                let i = 3 * i as usize;
                [0, 1, 2].map(|d| f64::from(mesh.vertices[i + d]))
            });
            triangle_area(v[0], v[1], v[2])
        })
        .sum()
}

fn whole(dimensions: [usize; 3]) -> Interior {
    Interior {
        start: [0; 3],
        end: dimensions,
    }
}

#[test]
fn a_single_voxel_has_eight_corner_triangles() {
    let areas = case_areas([1.0; 3]);
    let surface = measure_surface(&[true], [1, 1, 1], whole([1, 1, 1]), &areas).unwrap();
    // Eight equilateral triangles with sides √0.5.
    let expected = 8.0 * 3f64.sqrt() / 4.0 * 0.5;
    assert!((surface.area - expected).abs() < 1e-12, "{surface:?}");
    assert_eq!(surface.voxel_count, 1);
    assert!((mesh_area(&[true], [1, 1, 1], [1.0; 3]) - expected).abs() < 1e-6);
}

#[test]
fn chunks_sum_to_the_whole_surface() {
    let dimensions = [12, 10, 9];
    let scale = [1.0, 1.5, 2.5];
    let mut random = Random(7);
    let membership: Vec<bool> = (0..dimensions.iter().product::<usize>())
        .map(|_| random.chance(0.4))
        .collect();
    let areas = case_areas(scale.map(f64::from));
    let total = measure_surface(&membership, dimensions, whole(dimensions), &areas).unwrap();
    let expected = mesh_area(&membership, dimensions, scale);
    assert!(
        (total.area - expected).abs() / expected < 1e-5,
        "{} vs {expected}",
        total.area
    );
    assert_eq!(
        total.voxel_count,
        membership.iter().filter(|v| **v).count() as u64
    );

    // Split along every axis into uneven chunks, each with a one-voxel border where available.
    let splits: [[usize; 3]; 3] = [[0, 5, 12], [0, 3, 10], [0, 4, 9]];
    let mut sum = SegmentSurface::default();
    for xi in 0..2 {
        for yi in 0..2 {
            for zi in 0..2 {
                let range = |axis: usize, i: usize| (splits[axis][i], splits[axis][i + 1]);
                let ranges = [range(0, xi), range(1, yi), range(2, zi)];
                let lo = ranges.map(|(s, _)| s.saturating_sub(1));
                let hi = std::array::from_fn::<_, 3, _>(|a| (ranges[a].1 + 1).min(dimensions[a]));
                let dims = std::array::from_fn::<_, 3, _>(|a| hi[a] - lo[a]);
                let mut cuboid = Vec::new();
                for z in lo[2]..hi[2] {
                    for y in lo[1]..hi[1] {
                        for x in lo[0]..hi[0] {
                            cuboid.push(membership[x + dimensions[0] * (y + dimensions[1] * z)]);
                        }
                    }
                }
                let interior = Interior {
                    start: std::array::from_fn(|a| ranges[a].0 - lo[a]),
                    end: std::array::from_fn(|a| ranges[a].1 - lo[a]),
                };
                sum = sum + measure_surface(&cuboid, dims, interior, &areas).unwrap();
            }
        }
    }
    assert!((sum.area - total.area).abs() < 1e-9, "{sum:?} vs {total:?}");
    assert_eq!(sum.voxel_count, total.voxel_count);
}

#[test]
fn invalid_and_empty_interiors() {
    let areas = case_areas([1.0; 3]);
    assert!(
        measure_surface(
            &[true; 8],
            [2, 2, 2],
            Interior {
                start: [0; 3],
                end: [3, 2, 2]
            },
            &areas
        )
        .is_err()
    );
    let empty = Interior {
        start: [1, 0, 0],
        end: [1, 2, 2],
    };
    assert_eq!(
        measure_surface(&[true; 8], [2, 2, 2], empty, &areas).unwrap(),
        SegmentSurface::default()
    );
}

#[test]
fn chunks_group_bulky_buckets_and_clamp_at_zero() {
    let v = Vec3Int::new;
    let chunks = SurfaceChunk::for_segment_buckets(&[
        v(0, 0, 0),
        v(1, 0, 0),
        v(0, 1, 0),
        v(1, 1, 1),
        v(5, 5, 5),
    ])
    .unwrap();
    assert_eq!(
        chunks,
        [
            SurfaceChunk {
                top_left: v(0, 0, 0),
                size: v(65, 65, 65),
                interior: Interior {
                    start: [0; 3],
                    end: [64; 3]
                },
            },
            SurfaceChunk {
                top_left: v(159, 159, 159),
                size: v(34, 34, 34),
                interior: Interior {
                    start: [1; 3],
                    end: [33; 3]
                },
            },
        ]
    );
}

#[test]
fn sphericity_of_a_ball_like_shape() {
    // A ball of radius r: area 4πr², volume 4/3πr³ → sphericity 1.
    let r: f64 = 3.0;
    let volume = 4.0 / 3.0 * std::f64::consts::PI * r.powi(3);
    let area = 4.0 * std::f64::consts::PI * r * r;
    let s = sphericity(area, 1, Vec3Double::new(volume, 1.0, 1.0));
    assert!((s - 1.0).abs() < 1e-12, "{s}");
    assert_eq!(sphericity(0.0, 10, Vec3Double::new(1.0, 1.0, 1.0)), 0.0);
}

#[test]
fn negative_buckets_are_rejected() {
    assert!(SurfaceChunk::for_segment_buckets(&[Vec3Int::new(-1, 0, 0)]).is_err());
}
