import {
  type BucketAddress,
  countDiffVoxels,
  decodeBucketDiff,
  encodeBucketDiff,
  MagList,
  type SegmentId,
  type Vector3,
} from "viewer/model/volumetracing/core";
import { describe, expect, it } from "vitest";
import {
  createHarness,
  editContext,
  keyOf,
  MAGS,
  magIndicesOf,
  materialize,
  originBuckets,
  paintedVoxels,
  toMagVoxel,
  voxelsInBox,
} from "./volume_test_harness";

const SEGMENT: SegmentId = 7n;

/** An isotropic per-axis radius, for datasets with cubic voxels. */
function iso(radius: number): Vector3 {
  return [radius, radius, radius];
}

/**
 * Reference implementation of the brush region, deliberately written the naive
 * way: no buckets, no masks, no runs. The pipeline under test has to agree with
 * it, which is what makes the bucket-splitting and run-encoding meaningful.
 */
function referenceStroke(path: Vector3[], radius: Vector3, planeAxis: 0 | 1 | 2): Set<string> {
  const slice = Math.floor(path[0][planeAxis]);
  const painted = new Set<string>();
  const axes = [0, 1, 2].filter((axis) => axis !== planeAxis);

  for (const voxel of voxelsInBox([0, 0, 0], [64, 64, 32])) {
    if (voxel[planeAxis] !== slice) continue;
    let inside = false;
    for (let i = 0; i < Math.max(1, path.length - 1); i++) {
      const from = path[i];
      const to = path[Math.min(i + 1, path.length - 1)];
      let dot = 0;
      let lengthSquared = 0;
      for (const axis of axes) {
        const d = (to[axis] - from[axis]) / radius[axis];
        dot += ((voxel[axis] + 0.5 - from[axis]) / radius[axis]) * d;
        lengthSquared += d * d;
      }
      const t = lengthSquared === 0 ? 0 : Math.max(0, Math.min(1, dot / lengthSquared));
      let distanceSquared = 0;
      for (const axis of axes) {
        const closest = from[axis] + t * (to[axis] - from[axis]);
        const delta = (voxel[axis] + 0.5 - closest) / radius[axis];
        distanceSquared += delta * delta;
      }
      if (distanceSquared < 1) inside = true;
    }
    if (inside) painted.add(keyOf(voxel));
  }
  return painted;
}

describe("volume annotation core — brush", () => {
  it("paints the stroke at the source mag and propagates it to every other mag", async () => {
    const { cube, session } = createHarness();
    await materialize(cube, originBuckets(MAGS.length));

    const ctx = editContext({ sourceMagIndex: 0, activeSegmentId: SEGMENT });
    const path: Vector3[] = [
      [10, 16, 5],
      [16, 16, 5],
      [20, 16, 5],
    ];

    session.beginBrushStroke(ctx, path[0], iso(3), 2);
    session.extendBrushStroke(path[1]);
    session.extendBrushStroke(path[2]);
    const diff = session.endBrushStroke();

    // ── source mag matches an independent, bucket-unaware reference ──
    const expected = referenceStroke(path, iso(3), 2);
    const actual = new Set(
      paintedVoxels(cube, [0, 0, 0], [32, 32, 32], SEGMENT).map((voxel) => keyOf(voxel)),
    );
    expect(actual).toEqual(expected);
    expect(expected.size).toBeGreaterThan(50); // guard against a vacuous pass

    // ── every coarser mag carries the same region, downsampled ──
    for (let magIndex = 1; magIndex < MAGS.length; magIndex++) {
      const mag = MAGS.get(magIndex);
      for (const key of expected) {
        const voxel = key.split(",").map(Number) as Vector3;
        expect(cube.peek(toMagVoxel(voxel, mag), magIndex)).toBe(SEGMENT);
      }
    }

    // ── one transaction, covering all three mags ──
    expect(session.emitted).toHaveLength(1);
    expect(diff.toolName).toBe("brush");
    expect(diff.sourceMagIndex).toBe(0);
    expect(diff.sequence).toBe(1);
    expect(magIndicesOf(diff.bucketDiffs.map((d) => d.address))).toEqual([0, 1, 2]);
    for (const bucketDiff of diff.bucketDiffs) {
      for (const run of bucketDiff.runs) expect(run.value).toBe(SEGMENT);
    }

    // The mag-0 diff must describe exactly the painted voxels.
    const mag0Runs = diff.bucketDiffs
      .filter((d) => d.address[3] === 0)
      .flatMap((d) => d.runs)
      .reduce((sum, run) => sum + run.length, 0);
    expect(mag0Runs).toBe(expected.size);
  });

  it("does not streak across rows when a stroke fills entire bucket rows", async () => {
    // Regression: BucketVoxelMask.runs() used to merge set bits across word
    // boundaries. A word is one x-row, so a stroke filling a row edge-to-edge
    // produced a "run" spanning rows, which mag propagation then projected as
    // a long x-extent — visible as horizontal streaks in the coarser mags.
    const { cube, session } = createHarness();
    const buckets: BucketAddress[] = [];
    for (let magIndex = 0; magIndex < MAGS.length; magIndex++) {
      for (let bx = 0; bx < 4; bx++) {
        for (let by = 0; by < 4; by++) buckets.push([bx, by, 0, magIndex, null]);
      }
    }
    await materialize(cube, buckets);

    // Radius 25 at (48,48): bucket (1,1) has rows filled across its full width.
    session.beginBrushStroke(editContext({ activeSegmentId: SEGMENT }), [48, 48, 5], iso(25), 2);
    session.endBrushStroke();

    const scanMin: Vector3 = [0, 0, 0];
    const scanMax: Vector3 = [128, 128, 8];
    const painted = paintedVoxels(cube, scanMin, scanMax, SEGMENT, 0);
    expect(painted.length).toBeGreaterThan(1000);

    for (let magIndex = 1; magIndex < MAGS.length; magIndex++) {
      const mag = MAGS.get(magIndex);
      // A coarse voxel is painted exactly when some mag-0 voxel in its block is.
      const expectedCoarse = new Set(painted.map((voxel) => keyOf(toMagVoxel(voxel, mag))));
      const actualCoarse = new Set(
        paintedVoxels(cube, scanMin, scanMax, SEGMENT, magIndex).map(keyOf),
      );
      // Equality in both directions: no missing voxels, and crucially no extra
      // ones streaking off to the side.
      expect(actualCoarse).toEqual(expectedCoarse);
    }
  });

  it("paints a physical sphere, not a voxel sphere, when voxels are anisotropic", async () => {
    // Voxel size 11x11x28 nm: a physically round brush must reach ~11/28 as far
    // in z as in x/y. A scalar radius would paint a circle in the XY viewport
    // and ellipses in XZ/YZ — the bug this per-axis radius exists to avoid.
    const { cube, session } = createHarness();
    const buckets: BucketAddress[] = [];
    for (let magIndex = 0; magIndex < MAGS.length; magIndex++) {
      for (let bz = 0; bz < 2; bz++) buckets.push([0, 0, bz, magIndex, null]);
    }
    await materialize(cube, buckets);

    const radiusNm = 110;
    const voxelSize: Vector3 = [11, 11, 28];
    const radius = voxelSize.map((nm) => radiusNm / nm) as Vector3; // [10, 10, ~3.93]

    // A 3D brush (planeAxis null) so the z extent is actually exercised.
    const center: Vector3 = [16, 16, 16];
    session.beginBrushStroke(editContext({ activeSegmentId: SEGMENT }), center, radius, null);
    session.endBrushStroke();

    const painted = paintedVoxels(cube, [0, 0, 0], [32, 32, 32], SEGMENT, 0);
    expect(painted.length).toBeGreaterThan(100);

    // Every painted voxel is inside the sphere in *physical* space...
    for (const voxel of painted) {
      const distanceNm = Math.hypot(
        (voxel[0] + 0.5 - center[0]) * voxelSize[0],
        (voxel[1] + 0.5 - center[1]) * voxelSize[1],
        (voxel[2] + 0.5 - center[2]) * voxelSize[2],
      );
      expect(distanceNm).toBeLessThanOrEqual(radiusNm + 1e-9);
    }

    // ...and the extents differ per axis, in proportion to the voxel size.
    const extent = (axis: 0 | 1 | 2) => {
      const values = painted.map((voxel) => voxel[axis]);
      return Math.max(...values) - Math.min(...values) + 1;
    };
    expect(extent(0)).toBe(extent(1)); // x and y share a voxel size
    expect(extent(2)).toBeLessThan(extent(0)); // z is coarser, so fewer voxels
    // ~2*10 in x/y against ~2*3.93 in z.
    expect(extent(0)).toBeGreaterThanOrEqual(19);
    expect(extent(2)).toBeLessThanOrEqual(9);
  });

  it("coalesces overlapping pointer-moves into one transaction", async () => {
    const { cube, session } = createHarness();
    await materialize(cube, originBuckets(MAGS.length));
    const ctx = editContext();

    // Repeatedly re-paint the same spot; the write set should not grow.
    session.beginBrushStroke(ctx, [16, 16, 5], iso(2), 2);
    for (let i = 0; i < 20; i++) session.extendBrushStroke([16, 16, 5]);
    const diff = session.endBrushStroke();

    const single = createHarness();
    await materialize(single.cube, originBuckets(MAGS.length));
    single.session.beginBrushStroke(editContext(), [16, 16, 5], iso(2), 2);
    const singleDiff = single.session.endBrushStroke();

    expect(countDiffVoxels(diff)).toBe(countDiffVoxels(singleDiff));
  });

  it("upsamples to the finest mag when drawing at a coarse mag", async () => {
    const { cube, session } = createHarness();
    await materialize(cube, originBuckets(MAGS.length));

    // Draw a single dab at mag 1 (2-2-1) and check the mag-0 blocks.
    const ctx = editContext({ sourceMagIndex: 1, activeSegmentId: SEGMENT });
    session.beginBrushStroke(ctx, [8, 8, 4], iso(1.2), 2);
    const diff = session.endBrushStroke();

    const mag1Painted = paintedVoxels(cube, [0, 0, 0], [32, 32, 32], SEGMENT, 1);
    expect(mag1Painted.length).toBeGreaterThan(0);

    // Every mag-1 voxel must have become a full 2×2×1 block at mag 0.
    for (const voxel of mag1Painted) {
      for (let dy = 0; dy < 2; dy++) {
        for (let dx = 0; dx < 2; dx++) {
          expect(cube.peek([voxel[0] * 2 + dx, voxel[1] * 2 + dy, voxel[2]], 0)).toBe(SEGMENT);
        }
      }
    }
    // Exactly 2*2*1 finest-mag voxels per source voxel — no more, no less.
    const mag0Painted = paintedVoxels(cube, [0, 0, 0], [64, 64, 32], SEGMENT, 0);
    expect(mag0Painted.length).toBe(mag1Painted.length * 4);

    // Still one transaction, still covering every mag.
    expect(magIndicesOf(diff.bucketDiffs.map((d) => d.address))).toEqual([0, 1, 2]);
    expect(diff.sourceMagIndex).toBe(1);
  });

  it("doesn't upsample below the finest mag of the MagList", async () => {
    // As for a layer that starts at the second mag.
    const { cube, session } = createHarness(new MagList(MAGS.mags, 1));
    await materialize(cube, originBuckets(MAGS.length));

    const ctx = editContext({ sourceMagIndex: 2, activeSegmentId: SEGMENT });
    session.beginBrushStroke(ctx, [4, 4, 2], iso(1.2), 2);
    const diff = session.endBrushStroke();

    expect(magIndicesOf(diff.bucketDiffs.map((d) => d.address))).toEqual([1, 2]);
  });

  it("clips every mag to the editable bounding box when drawing at a coarse mag", async () => {
    const { cube, session } = createHarness();
    await materialize(cube, originBuckets(MAGS.length));
    // A finest-mag bound whose x border is not aligned to mag 1 (2-2-1): mag-1
    // voxel 3 straddles it, covering finest-mag voxels 6 (inside) and 7 (outside).
    const finestMax: Vector3 = [7, 64, 32];
    cube.getEditableBoundingBox = (magIndex) => {
      const mag = MAGS.get(magIndex);
      return {
        min: [0, 0, 0],
        max: [0, 1, 2].map((axis) => Math.ceil(finestMax[axis] / mag[axis])) as Vector3,
      };
    };

    const ctx = editContext({ sourceMagIndex: 1, activeSegmentId: SEGMENT });
    session.beginBrushStroke(ctx, [3, 8, 4], iso(3), 2);
    const diff = session.endBrushStroke();

    expect(cube.peek([3, 8, 4], 1)).toBe(SEGMENT);
    expect(paintedVoxels(cube, [4, 0, 0], [32, 32, 32], SEGMENT, 1)).toEqual([]);
    expect(cube.peek([6, 16, 4], 0)).toBe(SEGMENT);
    expect(paintedVoxels(cube, [7, 0, 0], [64, 64, 32], SEGMENT, 0)).toEqual([]);

    // The diff describes exactly the painted voxels.
    const paintedCount =
      paintedVoxels(cube, [0, 0, 0], [64, 64, 32], SEGMENT, 0).length +
      paintedVoxels(cube, [0, 0, 0], [32, 32, 32], SEGMENT, 1).length +
      paintedVoxels(cube, [0, 0, 0], [16, 16, 16], SEGMENT, 2).length;
    expect(countDiffVoxels(diff)).toBe(paintedCount);
  });

  it("records diffs for buckets that were never loaded, without fetching them", async () => {
    const { cube, session, backend } = createHarness();
    // Deliberately materialize nothing.
    const ctx = editContext({ sourceMagIndex: 0, activeSegmentId: SEGMENT });

    session.beginBrushStroke(ctx, [16, 16, 5], iso(3), 2);
    const diff = session.endBrushStroke();

    expect(backend.fetched).toHaveLength(0);
    expect(cube.fetchCount).toBe(0);
    expect(countDiffVoxels(diff)).toBeGreaterThan(0);
    expect(magIndicesOf(diff.bucketDiffs.map((d) => d.address))).toEqual([0, 1, 2]);

    // Loading afterwards must surface the edit: the journal folds it in.
    const address: BucketAddress = [0, 0, 0, 0, null];
    await cube.materialize(address);
    expect(cube.peek([16, 16, 5], 0)).toBe(SEGMENT);
  });

  it("doesn't touch buckets that the stroke's bounding box reaches but the brush misses", () => {
    const { journal, session } = createHarness();
    const ctx = editContext({ sourceMagIndex: 0, activeSegmentId: SEGMENT });

    // The disk's bounding box spans the buckets 0 to 2 along x and y. Even the voxel of a
    // corner bucket that is closest to the center, e.g. [31, 31, 5], lies about 23 voxels
    // away from it, beyond the radius of 20.
    session.beginBrushStroke(ctx, [48, 48, 5], iso(20), 2);
    session.endBrushStroke();

    expect(journal.hasLog([1, 0, 0, 0, null])).toBe(true);
    for (const [x, y] of [
      [0, 0],
      [2, 0],
      [0, 2],
      [2, 2],
    ]) {
      expect(journal.hasLog([x, y, 0, 0, null])).toBe(false);
    }
  });

  it("honours overwrite-empty-only against loaded data", async () => {
    const { cube, session, backend } = createHarness();
    const address: BucketAddress = [0, 0, 0, 0, null];
    // Pre-existing segment 3 at one voxel the brush will cover.
    backend.seedVoxel(address, [16, 16, 5], 3n);
    await materialize(cube, originBuckets(MAGS.length));
    expect(cube.peek([16, 16, 5], 0)).toBe(3n);

    const ctx = editContext({ overwriteMode: "overwrite-empty-only", activeSegmentId: SEGMENT });
    session.beginBrushStroke(ctx, [16, 16, 5], iso(3), 2);
    session.endBrushStroke();

    // The occupied voxel survives; its neighbours are painted.
    expect(cube.peek([16, 16, 5], 0)).toBe(3n);
    expect(cube.peek([15, 16, 5], 0)).toBe(SEGMENT);
    expect(cube.peek([17, 16, 5], 0)).toBe(SEGMENT);
  });

  it("erases only the overwritable segment under overwrite-empty-only", async () => {
    const { cube, session, backend } = createHarness();
    const address: BucketAddress = [0, 0, 0, 0, null];
    // Two segments side by side under the brush; only segment 3 is erased.
    backend.seedVoxel(address, [16, 16, 5], 3n);
    backend.seedVoxel(address, [17, 16, 5], 4n);
    await materialize(cube, originBuckets(MAGS.length));

    const ctx = editContext({
      overwriteMode: "overwrite-empty-only",
      activeSegmentId: 0n,
      overwritableValue: 3n,
    });
    session.beginBrushStroke(ctx, [16, 16, 5], iso(3), 2);
    session.endBrushStroke();

    expect(cube.peek([16, 16, 5], 0)).toBe(0n);
    expect(cube.peek([17, 16, 5], 0)).toBe(4n);
  });

  it("undoes an earlier stroke while keeping a later, overlapping one", async () => {
    const { cube, session } = createHarness();
    await materialize(cube, originBuckets(MAGS.length));

    // T1 paints segment 5 over a disk; T2 paints segment 9 over part of it.
    session.beginBrushStroke(editContext({ activeSegmentId: 5n }), [16, 16, 5], iso(4), 2);
    const t1 = session.endBrushStroke();
    session.beginBrushStroke(editContext({ activeSegmentId: 9n }), [18, 16, 5], iso(2), 2);
    session.endBrushStroke();

    const onlyT1: Vector3 = [13, 16, 5]; // inside T1's disk, outside T2's
    const overlap: Vector3 = [18, 16, 5]; // painted by both, T2 last
    expect(cube.peek(onlyT1, 0)).toBe(5n);
    expect(cube.peek(overlap, 0)).toBe(9n);

    // Undo T1 specifically. Forward replay means T2 is re-applied on top of a
    // history without T1, so T2's work survives untouched — the property a
    // snapshot restore would destroy.
    session.undoById(t1.id);

    expect(cube.peek(onlyT1, 0)).toBe(0n); // T1's exclusive area reverts
    expect(cube.peek(overlap, 0)).toBe(9n); // T2 survives

    // Coarser mags are folded the same way, not re-derived.
    expect(cube.peek([18 >> 1, 16 >> 1, 5], 1)).toBe(9n);

    session.redoById(t1.id);
    expect(cube.peek(onlyT1, 0)).toBe(5n);
    expect(cube.peek(overlap, 0)).toBe(9n);
  });

  it("round-trips a bucket diff through the binary encoding", async () => {
    const { cube, session } = createHarness();
    await materialize(cube, originBuckets(MAGS.length));
    session.beginBrushStroke(editContext(), [16, 16, 5], iso(3), 2);
    const diff = session.endBrushStroke();

    for (const bucketDiff of diff.bucketDiffs) {
      const decoded = decodeBucketDiff(encodeBucketDiff(bucketDiff));
      expect(decoded).toEqual(bucketDiff.runs);
    }
  });

  it("keeps unsaved transactions apart, so each bucket diff stays single-valued", async () => {
    const { cube, session } = createHarness();
    await materialize(cube, originBuckets(MAGS.length));

    // Two strokes writing different segment ids into the same bucket. Merging
    // them into one BucketDiff would be lossy: encodeBucketDiff hoists a single
    // value into the header.
    session.beginBrushStroke(editContext({ activeSegmentId: 5n }), [16, 16, 5], iso(4), 2);
    const t1 = session.endBrushStroke();
    session.beginBrushStroke(editContext({ activeSegmentId: 9n }), [18, 16, 5], iso(2), 2);
    const t2 = session.endBrushStroke();

    // The emitted transactions stand in for the save queue.
    expect(session.emitted.map((entry) => entry.id)).toEqual([t1.id, t2.id]);

    for (const { bucketDiffs } of session.emitted) {
      for (const bucketDiff of bucketDiffs) {
        const values = new Set(bucketDiff.runs.map((run) => run.value));
        expect(values.size).toBe(1);
        expect(decodeBucketDiff(encodeBucketDiff(bucketDiff))).toEqual(bucketDiff.runs);
      }
    }
  });
});
