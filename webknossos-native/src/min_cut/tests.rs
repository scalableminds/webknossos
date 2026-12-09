use super::*;

/// Runs [min_cut] on edges given as (source, target, affinity).
fn cut(
    segments: &[i64],
    edges: &[(i64, i64, f32)],
    partition1: &[i64],
    partition2: &[i64],
) -> Vec<(i64, i64)> {
    try_cut(segments, edges, partition1, partition2).unwrap()
}

fn try_cut(
    segments: &[i64],
    edges: &[(i64, i64, f32)],
    partition1: &[i64],
    partition2: &[i64],
) -> NativeResult<Vec<(i64, i64)>> {
    let sources: Vec<i64> = edges.iter().map(|e| e.0).collect();
    let targets: Vec<i64> = edges.iter().map(|e| e.1).collect();
    let affinities: Vec<f32> = edges.iter().map(|e| e.2).collect();
    min_cut(
        segments,
        &sources,
        &targets,
        &affinities,
        partition1,
        partition2,
    )
}

fn error_message(result: NativeResult<Vec<(i64, i64)>>) -> String {
    result.unwrap_err().to_string()
}

#[test]
fn cuts_the_weakest_edge_of_a_path() {
    let edges = [(1, 2, 5.0), (2, 3, 1.0), (3, 4, 5.0)];
    assert_eq!(cut(&[1, 2, 3, 4], &edges, &[1], &[4]), vec![(2, 3)]);
}

#[test]
fn orients_cut_edges_from_the_first_partition() {
    let edges = [(1, 2, 5.0), (2, 3, 1.0), (3, 4, 5.0)];
    assert_eq!(cut(&[1, 2, 3, 4], &edges, &[4], &[1]), vec![(3, 2)]);
}

#[test]
fn cuts_several_edges_of_a_bottleneck() {
    // Two parallel paths from 1 to 6, each with a weak edge, plus a strong cross edge between them.
    let edges = [
        (1, 2, 9.0),
        (2, 3, 2.0),
        (3, 6, 9.0),
        (1, 4, 9.0),
        (4, 5, 3.0),
        (5, 6, 9.0),
        (2, 4, 9.0),
    ];
    assert_eq!(
        cut(&[1, 2, 3, 4, 5, 6], &edges, &[1], &[6]),
        vec![(2, 3), (4, 5)]
    );
}

#[test]
fn keeps_all_segments_of_a_partition_together() {
    // 2 and 3 are only weakly attached to 1, but they are in its partition.
    let edges = [(1, 2, 0.1), (2, 3, 0.1), (3, 4, 5.0), (4, 5, 0.5)];
    assert_eq!(cut(&[1, 2, 3, 4, 5], &edges, &[1, 3], &[5]), vec![(4, 5)]);
}

#[test]
fn takes_the_smallest_source_side_among_equal_cuts() {
    // Both edges are minimum cuts. The source side reachable in the residual graph is the smaller one.
    let edges = [(1, 2, 1.0), (2, 3, 1.0)];
    assert_eq!(cut(&[1, 2, 3], &edges, &[1], &[3]), vec![(1, 2)]);
}

#[test]
fn handles_segment_ids_beyond_the_signed_range() {
    let big = u64::MAX as i64; // -1, the largest unsigned id
    let edges = [(big, 7, 2.0), (7, big - 1, 1.0)];
    assert_eq!(
        cut(&[big, 7, big - 1], &edges, &[big], &[big - 1]),
        vec![(7, big - 1)]
    );
}

#[test]
fn ignores_duplicate_segments_and_partition_entries() {
    let edges = [(1, 2, 5.0), (2, 3, 1.0)];
    assert_eq!(
        cut(&[1, 2, 2, 3, 1], &edges, &[1, 1], &[3, 3]),
        vec![(2, 3)]
    );
}

#[test]
fn ignores_edges_without_affinity() {
    // Like the former zip of edges and affinities in Scala.
    let segments = [1, 2, 3];
    let cut = min_cut(&segments, &[1, 2], &[2, 3], &[1.0], &[1], &[3]).unwrap();
    // 2 and 3 are not connected, so nothing but 1-2 is reachable and no remaining edge crosses.
    assert_eq!(cut, vec![]);
}

#[test]
fn cuts_nothing_when_the_partitions_are_disconnected() {
    let edges = [(1, 2, 1.0), (3, 4, 1.0)];
    assert_eq!(cut(&[1, 2, 3, 4], &edges, &[1], &[4]), vec![]);
}

#[test]
fn rejects_duplicate_edges_in_either_direction() {
    let message = error_message(try_cut(&[1, 2], &[(1, 2, 1.0), (1, 2, 2.0)], &[1], &[2]));
    assert!(message.contains("Duplicate edge"), "{message}");
    let message = error_message(try_cut(&[1, 2], &[(1, 2, 1.0), (2, 1, 2.0)], &[1], &[2]));
    assert!(message.contains("Duplicate edge"), "{message}");
}

#[test]
fn rejects_self_loops() {
    let message = error_message(try_cut(&[1, 2], &[(1, 1, 1.0), (1, 2, 1.0)], &[1], &[2]));
    assert!(message.contains("Self-loop"), "{message}");
}

#[test]
fn rejects_unknown_segments() {
    let message = error_message(try_cut(&[1, 2], &[(1, 3, 1.0)], &[1], &[2]));
    assert!(message.contains("Edge target 3"), "{message}");
    let message = error_message(try_cut(&[1, 2], &[(1, 2, 1.0)], &[1], &[5]));
    assert!(message.contains("Partition segment 5"), "{message}");
}

#[test]
fn rejects_edge_arrays_of_different_lengths() {
    assert!(min_cut(&[1, 2], &[1], &[], &[1.0], &[1], &[2]).is_err());
}

#[test]
fn handles_a_path_longer_than_a_recursive_search_could() {
    let n = 1_000_000i64;
    let segments: Vec<i64> = (0..n).collect();
    let sources: Vec<i64> = (0..n - 1).collect();
    let targets: Vec<i64> = (1..n).collect();
    let affinities: Vec<f32> = (0..n - 1)
        .map(|k| if k == n / 2 { 0.5 } else { 1.0 })
        .collect();
    let cut = min_cut(&segments, &sources, &targets, &affinities, &[0], &[n - 1]).unwrap();
    assert_eq!(cut, vec![(n / 2, n / 2 + 1)]);
}

/// A small deterministic pseudo-random generator (xorshift64*), so the tests need no dependency.
struct Random(u64);

impl Random {
    fn next(&mut self) -> u64 {
        self.0 ^= self.0 >> 12;
        self.0 ^= self.0 << 25;
        self.0 ^= self.0 >> 27;
        self.0.wrapping_mul(0x2545_f491_4f6c_dd1d)
    }

    fn below(&mut self, bound: u64) -> u64 {
        self.next() % bound
    }
}

/// The minimum cut by trying every source side: the smallest weight, and among cuts of that weight the one with the
/// smallest source side, which is unique (the intersection of all minimum source sides is one itself).
fn brute_force_cut(
    n: usize,
    edges: &[(i64, i64, f32)],
    partition1: &[i64],
    partition2: &[i64],
) -> Vec<(i64, i64)> {
    let mut best: Option<(i64, u32, u32)> = None; // (weight, side size, side bitmask)
    for side in 0u32..(1 << n) {
        let contains = |segment: i64| side & (1 << segment) != 0;
        if !partition1.iter().all(|&s| contains(s)) || partition2.iter().any(|&s| contains(s)) {
            continue;
        }
        // Integer weights, so that equal cuts compare equal.
        let weight: i64 = edges
            .iter()
            .filter(|e| contains(e.0) != contains(e.1))
            .map(|e| e.2 as i64)
            .sum();
        let size = side.count_ones();
        if best.is_none_or(|(w, s, _)| (weight, size) < (w, s)) {
            best = Some((weight, size, side));
        }
    }
    let side = best.unwrap().2;
    let contains = |segment: i64| side & (1 << segment) != 0;
    edges
        .iter()
        .filter(|e| contains(e.0) != contains(e.1))
        .map(|e| {
            if contains(e.0) {
                (e.0, e.1)
            } else {
                (e.1, e.0)
            }
        })
        .collect()
}

#[test]
fn matches_a_brute_force_search_on_random_graphs() {
    let mut random = Random(0x9e37_79b9_7f4a_7c15);
    for _ in 0..2000 {
        let n = 2 + random.below(9) as usize;
        let mut edges: Vec<(i64, i64, f32)> = Vec::new();
        for a in 0..n as i64 {
            for b in a + 1..n as i64 {
                if random.below(100) < 45 {
                    // Some edges of weight 0, and in random direction.
                    let weight = random.below(6) as f32;
                    edges.push(if random.below(2) == 0 {
                        (a, b, weight)
                    } else {
                        (b, a, weight)
                    });
                }
            }
        }
        let mut order: Vec<i64> = (0..n as i64).collect();
        for i in (1..n).rev() {
            order.swap(i, random.below(i as u64 + 1) as usize);
        }
        let size1 = 1 + random.below((n - 1) as u64) as usize;
        let size2 = 1 + random.below((n - size1) as u64) as usize;
        let partition1 = &order[..size1];
        let partition2 = &order[size1..size1 + size2];
        let segments: Vec<i64> = (0..n as i64).collect();
        assert_eq!(
            cut(&segments, &edges, partition1, partition2),
            brute_force_cut(n, &edges, partition1, partition2),
            "edges {edges:?}, partitions {partition1:?} and {partition2:?}"
        );
    }
}

#[test]
fn keeps_partition_segments_on_their_side_with_huge_affinities() {
    // The total capacity is far above 2^53 here, where adding 1 to it changes nothing in f64.
    for huge in [1e16_f32, f32::MAX, f32::INFINITY] {
        assert_eq!(
            cut(&[1, 2], &[(1, 2, huge)], &[1], &[2]),
            vec![(1, 2)],
            "affinity {huge}"
        );
        assert_eq!(
            cut(&[1, 2, 3], &[(1, 2, huge), (1, 3, 1.0)], &[1], &[2, 3]),
            vec![(1, 2), (1, 3)],
            "affinity {huge}"
        );
    }
}
