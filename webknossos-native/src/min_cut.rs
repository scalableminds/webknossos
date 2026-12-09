//! Native functions of `NativeAgglomerateGraphMinCut`: the minimum cut of an agglomerate graph between two sets of
//! segments, which the proofreading tools use to split an agglomerate.
//!
//! The graph is undirected and each edge's capacity is its affinity. Two artificial roots are attached to the
//! segments of the two partitions, with a capacity that no real cut can reach. Among the minimum cuts between the
//! roots, the one with the smallest side of partition 1 is returned, like JGraphT's push-relabel, which the Scala
//! code used before: there, it is the set of segments reachable from the root of partition 1 in the residual graph of
//! a maximum flow.
//!
//! The same set is computed here with the first phase of a highest-label push-relabel algorithm with global
//! relabeling (as in Cherkassky and Goldberg's HIPR) on a preflow from the root of partition 2 to that of partition
//! 1: afterwards, the segments that can still reach the root of partition 1 in the residual graph are exactly those
//! reachable from it in the residual graph of a maximum flow in the opposite direction. Agglomerates are long and
//! thin, like the neurons they represent, so augmenting-path algorithms such as Dinic's need many phases over the
//! whole graph; push-relabel does not.
//!
//! Everything is stored in flat arrays indexed by segment index rather than by segment id: for a graph of 1M
//! segments and 1.5M edges, this peaks at about 135 MB of native memory, where the JGraphT graph needed 500 MB of Java heap.

use jni::EnvUnowned;
use jni::objects::{JFloatArray, JLongArray, JObject};
use rustc_hash::FxHashMap;

use crate::jni_util::{self, NativeResult, invalid_argument};

/// Residual capacities and excesses up to this value count as zero, as in JGraphT (`DEFAULT_EPSILON`).
const EPSILON: f64 = 1e-9;

/// Marks the end of a bucket's list of nodes.
const NONE: u32 = u32::MAX;

/// A flow network with the arcs of each undirected edge stored as a pair: arc `2k` from one end and arc `2k + 1`
/// from the other, so `arc ^ 1` is the reverse arc.
struct FlowNetwork {
    /// Target node of each arc.
    arc_target: Vec<u32>,
    /// Remaining capacity of each arc. Pushing flow over an arc decreases it and increases that of the reverse arc.
    residual: Vec<f64>,
    /// The arcs leaving each node: `adjacency[first_arc[node]..first_arc[node + 1]]`.
    first_arc: Vec<u32>,
    adjacency: Vec<u32>,
}

impl FlowNetwork {
    /// Builds the network from undirected edges given as node pairs with their capacity.
    fn new(node_count: usize, edges: &[(u32, u32, f64)]) -> FlowNetwork {
        let mut arc_target = Vec::with_capacity(edges.len() * 2);
        let mut residual = Vec::with_capacity(edges.len() * 2);
        let mut out_degree = vec![0u32; node_count + 1];
        for &(a, b, capacity) in edges {
            arc_target.push(b);
            arc_target.push(a);
            // In an undirected edge, flow can go either way up to the capacity.
            residual.push(capacity);
            residual.push(capacity);
            out_degree[a as usize] += 1;
            out_degree[b as usize] += 1;
        }
        // Counting sort of the arcs by their source node.
        let mut first_arc = vec![0u32; node_count + 1];
        for node in 0..node_count {
            first_arc[node + 1] = first_arc[node] + out_degree[node];
        }
        let mut next = first_arc.clone();
        let mut adjacency = vec![0u32; arc_target.len()];
        for arc in 0..arc_target.len() {
            let source = arc_target[arc ^ 1] as usize;
            adjacency[next[source] as usize] = arc as u32;
            next[source] += 1;
        }
        FlowNetwork {
            arc_target,
            residual,
            first_arc,
            adjacency,
        }
    }

    fn node_count(&self) -> usize {
        self.first_arc.len() - 1
    }

    fn arc_range(&self, node: u32) -> std::ops::Range<usize> {
        self.first_arc[node as usize] as usize..self.first_arc[node as usize + 1] as usize
    }

    fn arcs_of(&self, node: u32) -> &[u32] {
        &self.adjacency[self.arc_range(node)]
    }
}

/// The first phase of push-relabel: a maximum preflow from `source` to `sink`.
struct PushRelabel<'a> {
    network: &'a mut FlowNetwork,
    source: u32,
    sink: u32,
    /// Flow into a node minus flow out of it.
    excess: Vec<f64>,
    /// A lower bound of the residual distance to the sink, or the node count if the sink cannot be reached.
    label: Vec<u32>,
    /// Index into `adjacency` of the next arc to try pushing over, per node.
    current_arc: Vec<u32>,
    /// The active nodes (positive excess, label below the node count) by label, as singly linked lists.
    bucket_head: Vec<u32>,
    bucket_next: Vec<u32>,
    /// No bucket above this one has nodes.
    highest: u32,
    queue: Vec<u32>,
}

impl PushRelabel<'_> {
    fn unreachable(&self) -> u32 {
        self.network.node_count() as u32
    }

    fn activate(&mut self, node: u32) {
        let label = self.label[node as usize];
        self.bucket_next[node as usize] = self.bucket_head[label as usize];
        self.bucket_head[label as usize] = node;
        self.highest = self.highest.max(label);
    }

    /// Sets every label to the exact residual distance to the sink, by a breadth-first search backwards from it.
    fn global_relabel(&mut self) {
        let unreachable = self.unreachable();
        self.label.fill(unreachable);
        self.label[self.sink as usize] = 0;
        self.queue.clear();
        self.queue.push(self.sink);
        let mut head = 0;
        while head < self.queue.len() {
            let node = self.queue[head];
            head += 1;
            let next_label = self.label[node as usize] + 1;
            for index in self.network.arc_range(node) {
                let arc = self.network.adjacency[index] as usize;
                let neighbor = self.network.arc_target[arc];
                // The reverse arc leads from the neighbor to this node.
                if self.label[neighbor as usize] == unreachable
                    && neighbor != self.source
                    && self.network.residual[arc ^ 1] > EPSILON
                {
                    self.label[neighbor as usize] = next_label;
                    self.queue.push(neighbor);
                }
            }
        }
        self.current_arc
            .copy_from_slice(&self.network.first_arc[..self.label.len()]);
        self.bucket_head.fill(NONE);
        self.highest = 0;
        for node in 0..self.label.len() as u32 {
            if node != self.source
                && node != self.sink
                && self.excess[node as usize] > EPSILON
                && self.label[node as usize] < unreachable
            {
                self.activate(node);
            }
        }
    }

    /// Pushes the excess of `node` to neighbors closer to the sink, relabeling it when it has none. Returns the work
    /// done by relabeling, which decides when to relabel globally.
    fn discharge(&mut self, node: u32) -> usize {
        let unreachable = self.unreachable();
        let n = node as usize;
        let mut work = 0;
        loop {
            let end = self.network.first_arc[n + 1];
            while self.current_arc[n] < end && self.excess[n] > EPSILON {
                let arc = self.network.adjacency[self.current_arc[n] as usize] as usize;
                let neighbor = self.network.arc_target[arc] as usize;
                if self.network.residual[arc] > EPSILON && self.label[n] == self.label[neighbor] + 1
                {
                    let delta = self.excess[n].min(self.network.residual[arc]);
                    self.network.residual[arc] -= delta;
                    self.network.residual[arc ^ 1] += delta;
                    self.excess[n] -= delta;
                    let was_active = self.excess[neighbor] > EPSILON;
                    self.excess[neighbor] += delta;
                    if !was_active && neighbor as u32 != self.sink && neighbor as u32 != self.source
                    {
                        self.activate(neighbor as u32);
                    }
                    if self.network.residual[arc] > EPSILON {
                        continue; // the excess is used up, the arc stays current
                    }
                }
                self.current_arc[n] += 1;
            }
            if self.excess[n] <= EPSILON {
                return work;
            }
            // Relabel: the node has excess left but no arc to a neighbor one step closer to the sink.
            let mut label = unreachable;
            for index in self.network.arc_range(node) {
                let arc = self.network.adjacency[index] as usize;
                if self.network.residual[arc] > EPSILON {
                    label = label.min(self.label[self.network.arc_target[arc] as usize] + 1);
                }
            }
            work += 12 + self.network.arc_range(node).len();
            self.label[n] = label;
            self.current_arc[n] = self.network.first_arc[n];
            if label >= unreachable {
                return work; // the node cannot reach the sink, its excess stays
            }
        }
    }

    /// Runs the first phase of push-relabel and returns, per node, whether it can reach the sink in the residual
    /// graph of the resulting maximum preflow.
    fn nodes_reaching_sink(network: &mut FlowNetwork, source: u32, sink: u32) -> Vec<bool> {
        let node_count = network.node_count();
        let mut excess = vec![0f64; node_count];
        for index in network.arc_range(source) {
            let arc = network.adjacency[index] as usize;
            let capacity = network.residual[arc];
            if capacity > EPSILON {
                network.residual[arc] = 0.0;
                network.residual[arc ^ 1] += capacity;
                excess[network.arc_target[arc] as usize] += capacity;
            }
        }
        // As in HIPR: relabel globally after relabeling work proportional to the size of the graph.
        let global_relabel_work = 12 * node_count + network.adjacency.len();
        let mut state = PushRelabel {
            network,
            source,
            sink,
            excess,
            label: vec![0; node_count],
            current_arc: vec![0; node_count],
            bucket_head: vec![NONE; node_count],
            bucket_next: vec![NONE; node_count],
            highest: 0,
            queue: Vec::with_capacity(node_count),
        };
        state.global_relabel();
        let mut work = 0;
        loop {
            while state.highest > 0 && state.bucket_head[state.highest as usize] == NONE {
                state.highest -= 1;
            }
            let node = state.bucket_head[state.highest as usize];
            if node == NONE {
                break;
            }
            state.bucket_head[state.highest as usize] = state.bucket_next[node as usize];
            work += state.discharge(node);
            if work > global_relabel_work {
                work = 0;
                state.global_relabel();
            }
        }
        state.global_relabel();
        let unreachable = state.unreachable();
        state
            .label
            .iter()
            .map(|&label| label < unreachable)
            .collect()
    }
}

/// The edges of the minimum cut that separates the segments of `partition1` from those of `partition2`. Edge `k`
/// connects `edge_sources[k]` and `edge_targets[k]` with capacity `affinities[k]`; like the former Scala code, edges
/// without an affinity are ignored, and so are the capacities of edges with a negative or NaN affinity. Each cut
/// edge is returned with the segment on the side of `partition1` first, in the order of the input edges.
///
/// The partitions must be non-empty and disjoint, which the caller checks. Fails for edges between unknown segments,
/// self-loops and duplicate edges (also when given in both directions), or partition segments that are not in the
/// graph.
pub fn min_cut(
    segments: &[i64],
    edge_sources: &[i64],
    edge_targets: &[i64],
    affinities: &[f32],
    partition1: &[i64],
    partition2: &[i64],
) -> NativeResult<Vec<(i64, i64)>> {
    if edge_sources.len() != edge_targets.len() {
        return invalid_argument("edgeSources and edgeTargets must have the same length");
    }
    if segments.len() >= (u32::MAX - 2) as usize {
        return invalid_argument("too many segments");
    }
    let mut index_of: FxHashMap<i64, u32> = FxHashMap::default();
    index_of.reserve(segments.len());
    let mut segment_ids: Vec<i64> = Vec::with_capacity(segments.len());
    for &segment in segments {
        index_of.entry(segment).or_insert_with(|| {
            segment_ids.push(segment);
            (segment_ids.len() - 1) as u32
        });
    }
    let lookup = |segment: i64, role: &str| match index_of.get(&segment) {
        Some(&index) => Ok(index),
        None => invalid_argument(format!(
            "{role} {segment} is not a segment of the agglomerate graph"
        )),
    };

    let segment_count = segment_ids.len() as u32;
    let root1 = segment_count;
    let root2 = segment_count + 1;
    let edge_count = edge_sources.len().min(affinities.len());
    // Each edge, including the root edges, becomes two arcs with u32 ids.
    if edge_count + partition1.len() + partition2.len() > (u32::MAX / 2) as usize {
        return invalid_argument("too many edges");
    }
    let mut edges = Vec::with_capacity(edge_count + partition1.len() + partition2.len());
    let mut total_capacity = 0f64;
    for k in 0..edge_count {
        let a = lookup(edge_sources[k], "Edge source")?;
        let b = lookup(edge_targets[k], "Edge target")?;
        if a == b {
            return invalid_argument(format!(
                "Self-loop edge at segment {} in agglomerate graph. Please check the mapping file.",
                edge_sources[k]
            ));
        }
        // Infinity is capped at the largest f32, so that the sum below stays finite.
        let capacity = if affinities[k] > 0.0 {
            affinities[k].min(f32::MAX) as f64
        } else {
            0.0
        };
        total_capacity += capacity;
        edges.push((a, b, capacity));
    }
    // More than all real edges together, so that no minimum cut contains a root edge. Doubling keeps the margin
    // when the total is so large (from 2^53 on) that adding 1 would be lost to rounding. Edge capacities are at
    // most f32::MAX, so the result stays finite.
    let root_capacity = total_capacity * 2.0 + 1.0;
    let mut partition1_indices = partition1
        .iter()
        .map(|&segment| lookup(segment, "Partition segment"))
        .collect::<NativeResult<Vec<u32>>>()?;
    let mut partition2_indices = partition2
        .iter()
        .map(|&segment| lookup(segment, "Partition segment"))
        .collect::<NativeResult<Vec<u32>>>()?;
    for indices in [&mut partition1_indices, &mut partition2_indices] {
        indices.sort_unstable();
        indices.dedup();
    }
    edges.extend(
        partition1_indices
            .iter()
            .map(|&index| (root1, index, root_capacity)),
    );
    edges.extend(
        partition2_indices
            .iter()
            .map(|&index| (index, root2, root_capacity)),
    );

    // Free what is no longer needed before the largest allocations.
    drop(index_of);
    let mut network = FlowNetwork::new(segment_count as usize + 2, &edges);
    drop(edges);
    reject_duplicate_edges(&network, segment_count, &segment_ids)?;
    let on_side1 = PushRelabel::nodes_reaching_sink(&mut network, root2, root1);

    // Edge k is the arc pair 2k (to its target) and 2k + 1 (to its source).
    Ok((0..edge_count)
        .filter_map(|k| {
            let (a, b) = (network.arc_target[2 * k + 1], network.arc_target[2 * k]);
            match (on_side1[a as usize], on_side1[b as usize]) {
                (true, false) => Some((segment_ids[a as usize], segment_ids[b as usize])),
                (false, true) => Some((segment_ids[b as usize], segment_ids[a as usize])),
                _ => None,
            }
        })
        .collect())
}

/// Fails if two edges between real segments connect the same pair of segments, in either direction.
fn reject_duplicate_edges(
    network: &FlowNetwork,
    segment_count: u32,
    segment_ids: &[i64],
) -> NativeResult<()> {
    let mut neighbors: Vec<u32> = Vec::new();
    for node in 0..segment_count {
        neighbors.clear();
        neighbors.extend(
            network
                .arcs_of(node)
                .iter()
                .map(|&arc| network.arc_target[arc as usize])
                .filter(|&target| target < segment_count),
        );
        neighbors.sort_unstable();
        if let Some(pair) = neighbors.windows(2).find(|pair| pair[0] == pair[1]) {
            return invalid_argument(format!(
                "Duplicate edge between segments {} and {} in agglomerate graph. Please check the mapping file.",
                segment_ids[node as usize], segment_ids[pair[0] as usize]
            ));
        }
    }
    Ok(())
}

#[unsafe(no_mangle)]
pub extern "system" fn Java_com_scalableminds_webknossos_tracingstore_tracings_editablemapping_NativeAgglomerateGraphMinCut_minCut<
    'local,
>(
    env: EnvUnowned<'local>,
    _this: JObject<'local>,
    segments: JLongArray<'local>,
    edge_sources: JLongArray<'local>,
    edge_targets: JLongArray<'local>,
    affinities: JFloatArray<'local>,
    partition1: JLongArray<'local>,
    partition2: JLongArray<'local>,
) -> JLongArray<'local> {
    jni_util::run(env, "AgglomerateGraph minCut", |env| {
        let cut = min_cut(
            &jni_util::read_array(env, &segments)?,
            &jni_util::read_array(env, &edge_sources)?,
            &jni_util::read_array(env, &edge_targets)?,
            &jni_util::read_array(env, &affinities)?,
            &jni_util::read_array(env, &partition1)?,
            &jni_util::read_array(env, &partition2)?,
        )?;
        let flat: Vec<i64> = cut.into_iter().flat_map(|(a, b)| [a, b]).collect();
        jni_util::new_long_array(env, &flat)
    })
}

#[cfg(test)]
mod tests;
