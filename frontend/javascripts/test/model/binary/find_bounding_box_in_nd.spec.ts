import {
  type BoundingBox2D,
  estimateBBoxInMask,
  findNearestTrueInMask,
  hasTrueInBBox,
} from "libs/find_bounding_box_in_nd";
import { V3 } from "libs/mjs";
import ndarray from "ndarray";
import type { Vector2, Vector3 } from "viewer/constants";
import { describe, expect, it } from "vitest";

function prepareMask(size: Vector3, trueBBox: BoundingBox2D) {
  const maskData = new Uint8Array(V3.prod(size));
  // Row-major (C-order) strides for the given shape.
  const stride = [size[1] * size[2], size[2], 1];
  const mask = ndarray(maskData, size, stride);

  for (let x = trueBBox.min[0]; x < trueBBox.max[0]; x += 1) {
    for (let y = trueBBox.min[1]; y < trueBBox.max[1]; y += 1) {
      mask.set(x, y, 0, 1);
    }
  }
  return mask;
}

function isWithinError(a: number, b: number, error: number) {
  return Math.abs(a - b) <= error;
}

function isVec2WithinError(a: Vector2, b: Vector2, error: number) {
  return isWithinError(a[0], b[0], error) && isWithinError(a[1], b[1], error);
}

function isBBox2DWithinError(a: BoundingBox2D, b: BoundingBox2D, error: number) {
  return isVec2WithinError(a.min, b.min, error) && isVec2WithinError(a.max, b.max, error);
}

describe("estimateBBoxInMask", () => {
  it("should correctly estimate bounding box", () => {
    const size = [1024, 1024, 5] as Vector3;
    const trueBBox = {
      min: [500, 400] as Vector2,
      max: [600, 550] as Vector2,
    };
    const mask = prepareMask(size, trueBBox);

    const initialBBox = {
      min: [Math.floor(size[0] / 2), Math.floor(size[1] / 2)] as Vector2,
      max: [Math.floor(size[0] / 2) + 10, Math.floor(size[1] / 2) + 10] as Vector2,
    };

    for (const error of [1, 50, 100]) {
      const estimatedBBox = estimateBBoxInMask(mask, initialBBox, error);
      expect(isBBox2DWithinError(estimatedBBox, trueBBox, error)).toBe(true);
    }
  });

  it("should handle true bounding box touching border", () => {
    const size = [1024, 1024, 5] as Vector3;
    const trueBBox = {
      min: [0, 400] as Vector2,
      max: [600, 550] as Vector2,
    };
    const mask = prepareMask(size, trueBBox);

    const initialBBox = {
      min: [Math.floor(size[0] / 2), Math.floor(size[1] / 2)] as Vector2,
      max: [Math.floor(size[0] / 2) + 10, Math.floor(size[1] / 2) + 10] as Vector2,
    };

    for (const error of [1, 50, 100]) {
      const estimatedBBox = estimateBBoxInMask(mask, initialBBox, error);
      expect(isBBox2DWithinError(estimatedBBox, trueBBox, error)).toBe(true);
    }
  });

  it("should handle case where everything is true", () => {
    const size = [1024, 1024, 5] as Vector3;
    const trueBBox = {
      min: [0, 0] as Vector2,
      max: [1024, 1024] as Vector2,
    };
    const mask = prepareMask(size, trueBBox);

    const initialBBox = {
      min: [Math.floor(size[0] / 2), Math.floor(size[1] / 2)] as Vector2,
      max: [Math.floor(size[0] / 2) + 10, Math.floor(size[1] / 2) + 10] as Vector2,
    };

    for (const error of [1, 50, 100]) {
      const estimatedBBox = estimateBBoxInMask(mask, initialBBox, error);
      expect(isBBox2DWithinError(estimatedBBox, trueBBox, error)).toBe(true);
    }
  });
});

describe("findNearestTrueInMask", () => {
  const size = [1024, 1024, 5] as Vector3;
  const mask = prepareMask(size, { min: [500, 400], max: [600, 550] });

  it("should return the point itself if it is inside of the segment", () => {
    expect(findNearestTrueInMask(mask, [550, 450], 16)).toEqual([550, 450]);
  });

  it("should find the closest voxel of a segment next to the point", () => {
    expect(findNearestTrueInMask(mask, [490, 450], 16)).toEqual([500, 450]);
    expect(findNearestTrueInMask(mask, [610, 560], 16)).toEqual([599, 549]);
  });

  it("should ignore segments that are further away than the maximum distance", () => {
    expect(findNearestTrueInMask(mask, [480, 450], 16)).toBeNull();
    // Within 16 voxels on both axes, but not within a radius of 16.
    expect(findNearestTrueInMask(mask, [488, 388], 16)).toBeNull();
  });

  it("should return null for an empty mask", () => {
    const emptyMask = prepareMask([64, 64, 1], { min: [0, 0], max: [0, 0] });
    expect(findNearestTrueInMask(emptyMask, [32, 32], 16)).toBeNull();
  });
});

describe("hasTrueInBBox", () => {
  it("should only report data inside of the bounding box", () => {
    const size = [1024, 1024, 5] as Vector3;
    const mask = prepareMask(size, { min: [500, 400], max: [600, 550] });
    // A click right next to the predicted segment.
    expect(hasTrueInBBox(mask, { min: [490, 400], max: [491, 401] })).toBe(false);
    expect(hasTrueInBBox(mask, { min: [490, 400], max: [501, 401] })).toBe(true);
    expect(hasTrueInBBox(mask, { min: [599, 549], max: [600, 550] })).toBe(true);
    expect(hasTrueInBBox(mask, { min: [600, 550], max: [610, 560] })).toBe(false);
  });
});
