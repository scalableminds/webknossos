import sum from "lodash-es/sum";

// Where the parts of the unmapped segments (supervoxels) of an agglomerate are in an ad-hoc mesh
// that was split by unmapped segment. The vertices of each part are contiguous, in the order of
// the segment ids, and so are its indices. A surface between two of the segments is part of both.
export type UnmappedSegmentParts = {
  // Ascending as unsigned 64-bit integers.
  segmentIds: bigint[];
  vertexCounts: number[];
  indexCounts: number[];
};

export type AdHocMeshGeometry = {
  // Three floats per vertex
  vertices: Float32Array;
  // Three vertex indices per triangle
  indices: Uint16Array | Uint32Array;
  // Only for meshes that were split by unmapped segment.
  unmappedSegmentParts: UnmappedSegmentParts | null;
};

// Each part has a segment id (64-bit integer, 8 bytes), a vertex count (32-bit integer, 4 bytes)
// and an index count (32-bit integer, 4 bytes).
const BYTES_PER_UNMAPPED_SEGMENT_PART = 8 + 4 + 4;

// Parses a header that must be a non-negative integer. Number() alone is too lenient: it turns
// "" into 0 and also accepts "1e3", "0x10" or "1.5".
function parseCountHeader(header: string, name: string): number {
  if (!/^\d+$/.test(header)) {
    throw new Error(`Invalid ad-hoc mesh response: the ${name} header is "${header}".`);
  }
  return Number(header);
}

// Parses the body of an ad-hoc mesh response. It contains the vertices, followed by the indices,
// which are 16-bit if there are at most 65535 vertices, else 32-bit (WebGL 2 treats the 16-bit
// index 65535 as primitive restart). If the mesh was split by unmapped segment, the parts follow:
// their segment ids as 64-bit integers, then their vertex counts and their index counts as 32-bit
// integers.
// The Vertex-Count header locates the indices. The Unmapped-Segment-Count header gives the number
// of parts.
export function parseAdHocMeshResponse(
  buffer: ArrayBuffer,
  vertexCountHeader: string | undefined,
  unmappedSegmentCountHeader: string | undefined,
): AdHocMeshGeometry {
  if (vertexCountHeader == null) {
    throw new Error("Ad-hoc mesh response is missing the Vertex-Count header");
  }
  const vertexCount = parseCountHeader(vertexCountHeader, "Vertex-Count");
  const partCount =
    unmappedSegmentCountHeader == null
      ? 0
      : parseCountHeader(unmappedSegmentCountHeader, "Unmapped-Segment-Count");
  const indexBytes = vertexCount <= 65535 ? 2 : 4;
  // The indices lie between the vertices and the parts.
  // Each vertex is three 32-bit floats (3 * 4 bytes).
  const indexStart = vertexCount * 12;
  const indexEnd = buffer.byteLength - partCount * BYTES_PER_UNMAPPED_SEGMENT_PART;
  // Also true if the buffer is too small for the parts alone, as indexEnd is negative then.
  const isBufferTooSmall = indexStart > indexEnd;
  const hasIncompleteTriangle = (indexEnd - indexStart) % (3 * indexBytes) !== 0;
  if (isBufferTooSmall || hasIncompleteTriangle) {
    throw new Error(
      `Invalid ad-hoc mesh response: ${buffer.byteLength} bytes don't fit ${vertexCount} vertices, whole triangles and ${partCount} unmapped segment parts.`,
    );
  }
  // Separate buffers, because the BVH worker transfers each attribute's buffer.
  const vertices = new Float32Array(buffer.slice(0, indexStart));
  const indexBuffer = buffer.slice(indexStart, indexEnd);
  const indices = indexBytes === 2 ? new Uint16Array(indexBuffer) : new Uint32Array(indexBuffer);
  const unmappedSegmentParts =
    unmappedSegmentCountHeader == null
      ? null
      : parseUnmappedSegmentParts(buffer.slice(indexEnd), partCount, vertexCount, indices.length);
  return { vertices, indices, unmappedSegmentParts };
}

function parseUnmappedSegmentParts(
  partBuffer: ArrayBuffer,
  partCount: number,
  vertexCount: number,
  indexCount: number,
): UnmappedSegmentParts {
  // The copied buffer starts at offset 0, so the 64-bit segment ids are aligned.
  // Layout: all segment ids (8 bytes each), then all vertex counts (4 bytes each), then all index
  // counts (4 bytes each). So the vertex counts start at partCount * 8 and the index counts at
  // partCount * (8 + 4).
  const segmentIds = Array.from(new BigUint64Array(partBuffer, 0, partCount));
  const vertexCounts = Array.from(new Uint32Array(partBuffer, partCount * 8, partCount));
  const indexCounts = Array.from(new Uint32Array(partBuffer, partCount * 12, partCount));
  if (sum(vertexCounts) !== vertexCount || sum(indexCounts) !== indexCount) {
    throw new Error(
      "Invalid ad-hoc mesh response: the unmapped segment parts don't cover the whole mesh.",
    );
  }
  return { segmentIds, vertexCounts, indexCounts };
}
