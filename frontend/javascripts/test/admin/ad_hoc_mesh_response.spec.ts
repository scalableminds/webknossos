import { parseAdHocMeshResponse, type UnmappedSegmentParts } from "admin/api/ad_hoc_mesh_response";
import { describe, expect, it } from "vitest";

// An octahedron around the origin: six vertices, eight outward-facing triangles.
const octahedronVertices = [1, 0, 0, -1, 0, 0, 0, 1, 0, 0, -1, 0, 0, 0, 1, 0, 0, -1];
const octahedronIndices = [0, 2, 4, 2, 1, 4, 1, 3, 4, 3, 0, 4, 2, 0, 5, 1, 2, 5, 3, 1, 5, 0, 3, 5];

function indexedBody(
  vertices: number[],
  indices: number[],
  IndexArray: Uint16ArrayConstructor | Uint32ArrayConstructor,
): ArrayBuffer {
  const vertexBytes = new Uint8Array(new Float32Array(vertices).buffer);
  const indexBytes = new Uint8Array(new IndexArray(indices).buffer);
  const body = new Uint8Array(vertexBytes.length + indexBytes.length);
  body.set(vertexBytes);
  body.set(indexBytes, vertexBytes.length);
  return body.buffer;
}

// Appends unmapped segment parts to a body: the segment ids as 64-bit integers, then the vertex
// counts and the index counts as 32-bit integers.
function withUnmappedSegmentParts(
  body: ArrayBuffer,
  { segmentIds, vertexCounts, indexCounts }: UnmappedSegmentParts,
): ArrayBuffer {
  const parts = [
    new BigUint64Array(segmentIds),
    new Uint32Array(vertexCounts),
    new Uint32Array(indexCounts),
  ].map((array) => new Uint8Array(array.buffer));
  const result = new Uint8Array(body.byteLength + parts.reduce((sum, p) => sum + p.length, 0));
  result.set(new Uint8Array(body));
  let offset = body.byteLength;
  for (const part of parts) {
    result.set(part, offset);
    offset += part.length;
  }
  return result.buffer;
}

// An octahedron (segment 5) followed by a single triangle (a segment with the top bit set), so
// that the parts start at an offset that is not a multiple of 8.
const twoPartsVertices = [...octahedronVertices, 3, 0, 0, 4, 0, 0, 3, 1, 0];
const twoPartsIndices = [...octahedronIndices, 6, 7, 8];
const topBitSegmentId = 2n ** 63n + 1n;

describe("parseAdHocMeshResponse", () => {
  it("parses vertices and 16-bit indices", () => {
    const body = indexedBody(octahedronVertices, octahedronIndices, Uint16Array);
    const { vertices, indices } = parseAdHocMeshResponse(body, "6", undefined);
    expect(Array.from(vertices)).toEqual(octahedronVertices);
    expect(indices).toBeInstanceOf(Uint16Array);
    expect(Array.from(indices)).toEqual(octahedronIndices);
    // Separate buffers, so that both can be transferred to a worker.
    expect(vertices.buffer).not.toBe(indices.buffer);
  });

  it("parses 32-bit indices from 65536 vertices on", () => {
    // 16-bit indices would make vertex 65535 the WebGL 2 primitive restart index.
    const vertexCount = 65536;
    const body = indexedBody(new Array(vertexCount * 3).fill(0), [0, 65535, 3], Uint32Array);
    const { vertices, indices } = parseAdHocMeshResponse(body, String(vertexCount), undefined);
    expect(vertices.length).toBe(vertexCount * 3);
    expect(indices).toBeInstanceOf(Uint32Array);
    expect(Array.from(indices)).toEqual([0, 65535, 3]);
  });

  it("parses an empty mesh", () => {
    const { vertices, indices } = parseAdHocMeshResponse(new ArrayBuffer(0), "0", undefined);
    expect(vertices.length).toBe(0);
    expect(indices.length).toBe(0);
  });

  it("rejects a response without vertex count", () => {
    const body = indexedBody(octahedronVertices, octahedronIndices, Uint16Array);
    expect(() => parseAdHocMeshResponse(body, undefined, undefined)).toThrow();
  });

  it("rejects inconsistent vertex counts", () => {
    const body = indexedBody(octahedronVertices, octahedronIndices, Uint16Array);
    for (const header of ["11", "-1", "abc", "1.5", ""]) {
      expect(() => parseAdHocMeshResponse(body, header, undefined)).toThrow();
    }
    // Indices that don't form whole triangles
    const truncated = body.slice(0, body.byteLength - 2);
    expect(() => parseAdHocMeshResponse(truncated, "6", undefined)).toThrow();
  });

  it("has no unmapped segment parts without the header", () => {
    const body = indexedBody(octahedronVertices, octahedronIndices, Uint16Array);
    expect(parseAdHocMeshResponse(body, "6", undefined).unmappedSegmentParts).toBeNull();
  });

  it("parses the unmapped segment parts after the indices", () => {
    const parts: UnmappedSegmentParts = {
      segmentIds: [5n, topBitSegmentId],
      vertexCounts: [6, 3],
      indexCounts: [24, 3],
    };
    const body = withUnmappedSegmentParts(
      indexedBody(twoPartsVertices, twoPartsIndices, Uint16Array),
      parts,
    );
    const { vertices, indices, unmappedSegmentParts } = parseAdHocMeshResponse(body, "9", "2");
    expect(Array.from(vertices)).toEqual(twoPartsVertices);
    expect(Array.from(indices)).toEqual(twoPartsIndices);
    expect(unmappedSegmentParts).toEqual(parts);
  });

  it("rejects unmapped segment parts that don't match the mesh", () => {
    const indexed = indexedBody(twoPartsVertices, twoPartsIndices, Uint16Array);
    const parse = (vertexCounts: number[], indexCounts: number[], header: string) =>
      parseAdHocMeshResponse(
        withUnmappedSegmentParts(indexed, { segmentIds: [5n, 6n], vertexCounts, indexCounts }),
        "9",
        header,
      );
    // Consistent: the parts cover all 9 vertices and all 27 indices.
    expect(() => parse([6, 3], [24, 3], "2")).not.toThrow();
    // The vertex counts add up to 8, but the mesh has 9 vertices.
    expect(() => parse([6, 2], [24, 3], "2")).toThrow();
    // The index counts add up to 30, but the mesh has 27 indices.
    expect(() => parse([6, 3], [24, 6], "2")).toThrow();
    // The header claims 3 parts, but the body has 2. The parts would then take 16 bytes of the
    // indices, and the rest of the indices don't form whole triangles.
    expect(() => parse([6, 3], [24, 3], "3")).toThrow();
    // A count can't be negative.
    expect(() => parse([6, 3], [24, 3], "-1")).toThrow();
    // Not a number.
    expect(() => parse([6, 3], [24, 3], "x")).toThrow();
    // Number("") would be 0, but an empty header is not a count.
    expect(() => parse([6, 3], [24, 3], "")).toThrow();
  });
});
