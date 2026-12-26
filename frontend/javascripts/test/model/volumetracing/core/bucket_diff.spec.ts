import {
  type OrthoView,
  OrthoViews,
  OrthoViewValuesWithoutTDView,
  type Vector3,
} from "viewer/constants";
import Dimensions from "viewer/model/dimensions";
import {
  BUCKET_DIFF_FORMAT_VERSION,
  type BucketDiff,
  BucketVoxelMask,
  decodeBucketDiff,
  encodeBucketDiff,
  type RunAxis,
  runAxisForPlane,
  runAxisForPlaneNormal,
  type VoxelRun,
  voxelIndexOf,
} from "viewer/model/volumetracing/core";
import { encodeBucketDiffBase64 } from "viewer/model/volumetracing/core/bucket_diff";
import { describe, expect, it } from "vitest";

const ADDRESS = [0, 0, 0, 0, null] as unknown as BucketDiff["address"];

// Builds a diff that writes `value` to the given voxels. Its runs follow x and end at
// each row's end, as the diffs of a transaction do.
function diffOf(indices: Iterable<number>, value = 7n): BucketDiff {
  const mask = new BucketVoxelMask();
  for (const index of indices) mask.mark(index);
  const runs: VoxelRun[] = [...mask.runs()].map(({ start, length }) => ({ start, length, value }));
  return { address: ADDRESS, runs };
}

// A disk of radius 10 around the bucket center in the given viewport's plane,
// one voxel thick, as a brush dab in that viewport.
function diskIndices(plane: OrthoView): number[] {
  const indices: number[] = [];
  for (let a = 0; a < 32; a++) {
    for (let b = 0; b < 32; b++) {
      if ((a - 16) ** 2 + (b - 16) ** 2 > 100) continue;
      const [x, y, z] = Dimensions.transDim([a, b, 16], plane);
      indices.push(voxelIndexOf(x, y, z));
    }
  }
  return indices;
}

/**
 * Returns the indices of the voxels within a ball of radius 12 around the bucket center
 * that the plane through that center with the given normal cuts through. A brush dab in an
 * obliquely transformed layer paints such a disk.
 */
function obliqueDiskIndices(normal: Vector3): number[] {
  const halfThickness = 0.5 * normal.reduce((sum, component) => sum + Math.abs(component), 0);
  const indices: number[] = [];
  for (let z = 0; z < 32; z++) {
    for (let y = 0; y < 32; y++) {
      for (let x = 0; x < 32; x++) {
        const offset = [x + 0.5 - 16, y + 0.5 - 16, z + 0.5 - 16];
        if (offset.reduce((sum, value) => sum + value ** 2, 0) >= 144) continue;
        const distance = offset.reduce((sum, value, axis) => sum + value * normal[axis], 0);
        if (distance <= -halfThickness || distance > halfThickness) continue;
        indices.push(voxelIndexOf(x, y, z));
      }
    }
  }
  return indices;
}

describe("volume annotation core — bucket diff encoding", () => {
  it("picks the run order whose two fastest axes span the viewport", () => {
    expect(runAxisForPlane(OrthoViews.PLANE_XY)).toBe(0); // x, y, z
    expect(runAxisForPlane(OrthoViews.PLANE_YZ)).toBe(1); // y, z, x
    expect(runAxisForPlane(OrthoViews.PLANE_XZ)).toBe(2); // z, x, y
  });

  it("picks the viewport's run order for the normal of an axis-aligned plane", () => {
    for (const plane of OrthoViewValuesWithoutTDView) {
      for (const sign of [1, -1]) {
        const normal: Vector3 = [0, 0, 0];
        normal[Dimensions.getIndices(plane)[2]] = sign;
        expect(runAxisForPlaneNormal(normal)).toBe(runAxisForPlane(plane));
      }
    }
  });

  it("picks the most compact run order for an oblique plane", () => {
    // Is the normal of a plane that is rotated by 30° around x and then by 40° around y.
    const normal: Vector3 = [-0.643, 0.383, 0.663];
    const diff = diffOf(obliqueDiskIndices(normal));
    const sizes = ([0, 1, 2] as RunAxis[]).map((runAxis) => encodeBucketDiff(diff, runAxis).length);
    expect(runAxisForPlaneNormal(normal)).toBe(1);
    expect(sizes[1]).toBe(Math.min(...sizes));
  });

  it("round-trips in every run order", () => {
    for (const plane of OrthoViewValuesWithoutTDView) {
      const diff = diffOf(diskIndices(plane), 2n ** 64n - 1n);
      for (const runAxis of [0, 1, 2] as const) {
        expect(decodeBucketDiff(encodeBucketDiff(diff, runAxis))).toEqual(diff.runs);
      }
    }
  });

  it("encodes a stroke as compactly in YZ and XZ as in XY, given the viewport's order", () => {
    const sizes = OrthoViewValuesWithoutTDView.map(
      (plane) => encodeBucketDiff(diffOf(diskIndices(plane)), runAxisForPlane(plane)).length,
    );
    expect(new Set(sizes).size).toBe(1);
    // In x order, the YZ disk is one run per voxel instead of one per row.
    expect(encodeBucketDiff(diffOf(diskIndices(OrthoViews.PLANE_YZ)), 0).length).toBeGreaterThan(
      sizes[0] * 10,
    );
  });

  it("writes the header and varints as specified", () => {
    // A full bucket is one run: gap 0, length 32768 (varint 0x80 0x80 0x02).
    const full = diffOf(
      Array.from({ length: 32768 }, (_, i) => i),
      0x0102n,
    );
    expect([...encodeBucketDiff(full, 1)]).toEqual([
      BUCKET_DIFF_FORMAT_VERSION,
      1,
      ...[0x02, 0x01, 0, 0, 0, 0, 0, 0],
      1,
      0,
      0x80,
      0x80,
      0x02,
    ]);
    // The empty diff is the header plus a zero run count.
    expect(encodeBucketDiff({ address: ADDRESS, runs: [] })).toHaveLength(11);
  });

  it("rejects runs with mixed values", () => {
    const diff: BucketDiff = {
      address: ADDRESS,
      runs: [
        { start: 0, length: 1, value: 1n },
        { start: 5, length: 1, value: 2n },
      ],
    };
    expect(() => encodeBucketDiff(diff)).toThrow(/mixed values/);
  });

  it("rejects malformed buffers when decoding", () => {
    const valid = encodeBucketDiff(diffOf([1, 2, 40]));
    const withVersion = Uint8Array.from(valid);
    withVersion[0] = BUCKET_DIFF_FORMAT_VERSION + 1;
    expect(() => decodeBucketDiff(withVersion)).toThrow(/version/);
    expect(() => decodeBucketDiff(valid.subarray(0, valid.length - 1))).toThrow(/Truncated/);
    expect(() => decodeBucketDiff(Uint8Array.from([...valid, 0]))).toThrow(/Trailing/);
  });

  it("produces the same bytes in base64", () => {
    const diff = diffOf(diskIndices(OrthoViews.PLANE_XZ));
    const bytes = encodeBucketDiff(diff, 2);
    expect(Uint8Array.from(atob(encodeBucketDiffBase64(diff, 2)), (c) => c.charCodeAt(0))).toEqual(
      bytes,
    );
  });
});
