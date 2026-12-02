import { parseAdHocMeshResponse } from "admin/api/ad_hoc_mesh_response";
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

describe("parseAdHocMeshResponse", () => {
  it("parses vertices and 16-bit indices", () => {
    const body = indexedBody(octahedronVertices, octahedronIndices, Uint16Array);
    const { vertices, indices } = parseAdHocMeshResponse(body, "6");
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
    const { vertices, indices } = parseAdHocMeshResponse(body, String(vertexCount));
    expect(vertices.length).toBe(vertexCount * 3);
    expect(indices).toBeInstanceOf(Uint32Array);
    expect(Array.from(indices)).toEqual([0, 65535, 3]);
  });

  it("parses an empty mesh", () => {
    const { vertices, indices } = parseAdHocMeshResponse(new ArrayBuffer(0), "0");
    expect(vertices.length).toBe(0);
    expect(indices.length).toBe(0);
  });

  it("rejects a response without vertex count", () => {
    const body = indexedBody(octahedronVertices, octahedronIndices, Uint16Array);
    expect(() => parseAdHocMeshResponse(body, undefined)).toThrow();
  });

  it("rejects inconsistent vertex counts", () => {
    const body = indexedBody(octahedronVertices, octahedronIndices, Uint16Array);
    for (const header of ["11", "-1", "abc", "1.5", ""]) {
      expect(() => parseAdHocMeshResponse(body, header)).toThrow();
    }
    // Indices that don't form whole triangles
    const truncated = body.slice(0, body.byteLength - 2);
    expect(() => parseAdHocMeshResponse(truncated, "6")).toThrow();
  });
});
