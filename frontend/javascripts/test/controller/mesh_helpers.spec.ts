import { BufferAttribute, BufferGeometry } from "three";
import {
  type UnmergedBufferGeometryWithInfo,
  VertexSegmentMapping,
} from "viewer/controller/mesh_helpers";
import { describe, expect, it } from "vitest";

function geometryWithVertices(
  unmappedSegmentId: bigint,
  vertexCount: number,
): UnmergedBufferGeometryWithInfo {
  const geometry = new BufferGeometry() as UnmergedBufferGeometryWithInfo;
  geometry.setAttribute("position", new BufferAttribute(new Float32Array(vertexCount * 3), 3));
  geometry.unmappedSegmentId = unmappedSegmentId;
  return geometry;
}

describe("VertexSegmentMapping", () => {
  // Segment 3 has the vertices 0 to 7, segment 5 the vertices 8 to 15, and segment 9 the vertices
  // 16 and 17.
  const mapping = new VertexSegmentMapping([3n, 5n, 9n], [8, 8, 2]);

  it.each([
    [0, 3n],
    [7, 3n],
    // The first vertex of a segment belongs to it, not to the previous segment.
    [8, 5n],
    [15, 5n],
    [16, 9n],
    [17, 9n],
  ])("looks up the unmapped segment of vertex %i", (position, unmappedSegmentId) => {
    expect(mapping.getUnmappedSegmentIdForPosition(position)).toBe(unmappedSegmentId);
  });

  it("looks up the range of the segment of a vertex", () => {
    expect(mapping.getRangeForPosition(0)).toEqual([0, 8]);
    expect(mapping.getRangeForPosition(8)).toEqual([8, 16]);
    expect(mapping.getRangeForPosition(17)).toEqual([16, 18]);
  });

  it("rejects vertices outside of all segments", () => {
    expect(() => mapping.getUnmappedSegmentIdForPosition(18)).toThrow();
    expect(() => mapping.getUnmappedSegmentIdForPosition(-1)).toThrow();
    expect(() => mapping.getRangeForPosition(18)).toThrow();
  });

  it("looks up the range of an unmapped segment", () => {
    expect(mapping.getRangeForUnmappedSegmentId(5n)).toEqual([8, 16]);
    expect(mapping.getRangeForUnmappedSegmentId(4n)).toBeNull();
    expect(mapping.containsSegmentId(9n)).toBe(true);
    expect(mapping.containsSegmentId(4n)).toBe(false);
  });

  it("merges consecutive geometries of the same unmapped segment", () => {
    const fromGeometries = VertexSegmentMapping.fromSortedGeometries([
      geometryWithVertices(3n, 4),
      geometryWithVertices(3n, 4),
      geometryWithVertices(5n, 8),
    ]);
    expect(fromGeometries.unmappedSegmentIds).toEqual([3n, 5n]);
    expect(fromGeometries.getRangeForUnmappedSegmentId(3n)).toEqual([0, 8]);
    expect(fromGeometries.getUnmappedSegmentIdForPosition(8)).toBe(5n);
  });
});
