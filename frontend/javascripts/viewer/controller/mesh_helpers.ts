import type { meshApi } from "admin/rest_api";
import { V3 } from "libs/mjs";
import sortBy from "lodash-es/sortBy";
import sortedIndexOf from "lodash-es/sortedIndexOf";
import sortedLastIndex from "lodash-es/sortedLastIndex";
import type { BufferGeometry } from "three";
import type { Vector3 } from "viewer/constants";

export type BufferGeometryWithInfo = BufferGeometry & {
  vertexSegmentMapping?: VertexSegmentMapping;
};

export type UnmergedBufferGeometryWithInfo = BufferGeometry & {
  unmappedSegmentId: bigint;
  vertexSegmentMapping?: VertexSegmentMapping;
};

export class VertexSegmentMapping {
  /*
   * This class creates a mapping between vertices of multiple buffer geometries
   * and the corresponding segment id of each buffer geometry.
   *
   * Each geometry has an unmapped segment id (multiple ones can have
   * the same segment id) and various vertices.
   * All (sorted) geometries are concatenated and then indices are built
   * to allow for fast queries via binary search.
   * E.g., one query allows to go from a vertex index ("position", named
   * like the BufferAttribute "position") to
   * the unmapped segment id of the geometry that belongs to the vertex.
   * Similarly, one can obtain the range that covers all vertices
   * that belong to a certain unmapped segment id.
   * Other queries allow a similar mapping between vertex index ("position")
   * and unmapped segment id.
   */
  cumulativeStartPosition: number[];
  unmappedSegmentIds: bigint[];
  // The vertices of the segments follow each other in the order of unmappedSegmentIds, which
  // must be ascending. Consecutive entries with the same id are merged.
  constructor(unmappedSegmentIds: bigint[], vertexCounts: number[]) {
    let cumsum = 0;
    this.cumulativeStartPosition = [];
    this.unmappedSegmentIds = [];

    for (const [index, unmappedSegmentId] of unmappedSegmentIds.entries()) {
      const isNewSegmentId =
        this.unmappedSegmentIds.length === 0 ||
        unmappedSegmentId !== this.unmappedSegmentIds.at(-1);

      if (isNewSegmentId) {
        this.unmappedSegmentIds.push(unmappedSegmentId);
        this.cumulativeStartPosition.push(cumsum);
      }
      cumsum += vertexCounts[index];
    }
    // Add sentinel value at the end - this implements an offset table pattern
    // where the last entry indicates the total size of all vertices
    this.cumulativeStartPosition.push(cumsum);
  }

  // The geometries must be sorted by unmappedSegmentId and merged in this order.
  static fromSortedGeometries(
    sortedBufferGeometries: UnmergedBufferGeometryWithInfo[],
  ): VertexSegmentMapping {
    return new VertexSegmentMapping(
      sortedBufferGeometries.map((geometry) => geometry.unmappedSegmentId),
      sortedBufferGeometries.map((geometry) => geometry.attributes.position.count),
    );
  }

  // The index of the segment whose vertices contain the position. sortedLastIndex is needed,
  // because the first vertex of a segment equals its start position.
  private getIndexForPosition(position: number): number {
    return sortedLastIndex(this.cumulativeStartPosition, position) - 1;
  }

  getUnmappedSegmentIdForPosition(position: number) {
    const index = this.getIndexForPosition(position);
    if (index < 0 || index >= this.unmappedSegmentIds.length) {
      throw new Error(`Could not look up id for position=${position} in VertexSegmentMapping.`);
    }
    return this.unmappedSegmentIds[index];
  }

  getRangeForPosition(position: number): [number, number] {
    const index = this.getIndexForPosition(position);
    if (index < 0 || index + 1 >= this.cumulativeStartPosition.length) {
      throw new Error(`Could not look up range for position=${position} in VertexSegmentMapping.`);
    }
    return [this.cumulativeStartPosition[index], this.cumulativeStartPosition[index + 1]];
  }

  getRangeForUnmappedSegmentId(segmentId: bigint): [number, number] | null {
    const index = sortedIndexOf(this.unmappedSegmentIds, segmentId);
    if (index === -1) {
      return null;
    }
    return [this.cumulativeStartPosition[index], this.cumulativeStartPosition[index + 1]];
  }

  containsSegmentId(segmentId: bigint): boolean {
    return sortedIndexOf(this.unmappedSegmentIds, segmentId) !== -1;
  }
}

export function sortByDistanceTo(
  availableChunks: Vector3[] | meshApi.MeshChunk[] | null | undefined,
  seedPosition: Vector3,
) {
  return sortBy(availableChunks, (chunk: Vector3 | meshApi.MeshChunk) =>
    V3.length(V3.sub(seedPosition, "position" in chunk ? chunk.position : chunk)),
  ) as Array<Vector3> | Array<meshApi.MeshChunk>;
}
