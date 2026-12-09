import { V2 } from "libs/mjs";
import type { NdArray } from "ndarray";
import type { Vector2 } from "viewer/constants";

/* This module provides a function to find a 2D axis-aligned bounding box
 * around data within a binary mask (NdArray).
 *
 * estimateBBoxInMask is an approximative and fast algorithm that takes an initial
 * bounding box and grows that box until the borders of it don't contain
 * 1s in the mask. The bounding box is grown by ${maxError} pixels in each
 * iteration. In comparison to the precise algorithm, it is multiple orders of
 * magnitude faster (for a 1024x1024x5 mask with a max error of 100, it is 100 to 200 times
 * faster).
 *
 * findNearestTrueInMask is meant as a fallback for when the initial bounding box
 * doesn't touch the masked data (e.g., a click right next to a segment). It returns
 * the closest 1 within a small radius, which can then seed estimateBBoxInMask.
 */

export type BoundingBox2D = {
  min: Vector2;
  max: Vector2; // exclusive
};

export function estimateBBoxInMask(mask: NdArray, initialBBox: BoundingBox2D, maxError: number) {
  let currentBBox = { min: V2.clone(initialBBox.min), max: V2.clone(initialBBox.max) };
  while (true) {
    const [top, right, bottom, left] = hasTrueOnBorder(mask, currentBBox);
    let changed = false;
    if (left && currentBBox.min[0] > 0) {
      currentBBox.min[0] = Math.max(0, currentBBox.min[0] - maxError);
      changed = true;
    }
    if (top && currentBBox.min[1] > 0) {
      currentBBox.min[1] = Math.max(0, currentBBox.min[1] - maxError);
      changed = true;
    }
    if (right && currentBBox.max[0] < mask.shape[0]) {
      currentBBox.max[0] = Math.min(mask.shape[0], currentBBox.max[0] + maxError);
      changed = true;
    }
    if (bottom && currentBBox.max[1] < mask.shape[1]) {
      currentBBox.max[1] = Math.min(mask.shape[1], currentBBox.max[1] + maxError);
      changed = true;
    }

    if (!changed) {
      return currentBBox;
    }
  }
}

// Returns the position of the 1 in the first w-slice of the mask that is closest
// to the given point and at most maxDistance away, or null if there is none.
export function findNearestTrueInMask(
  mask: NdArray,
  point: Vector2,
  maxDistance: number,
): Vector2 | null {
  const [sizeU, sizeV] = mask.shape;
  const maxDistanceSquared = maxDistance ** 2;
  let nearest: Vector2 | null = null;
  let nearestDistanceSquared = Number.POSITIVE_INFINITY;
  const minU = Math.max(0, point[0] - maxDistance);
  const maxU = Math.min(sizeU - 1, point[0] + maxDistance);
  const minV = Math.max(0, point[1] - maxDistance);
  const maxV = Math.min(sizeV - 1, point[1] + maxDistance);
  for (let u = minU; u <= maxU; u++) {
    for (let v = minV; v <= maxV; v++) {
      const distanceSquared = (u - point[0]) ** 2 + (v - point[1]) ** 2;
      if (
        distanceSquared <= maxDistanceSquared &&
        distanceSquared < nearestDistanceSquared &&
        mask.get(u, v, 0) > 0
      ) {
        nearest = [u, v];
        nearestDistanceSquared = distanceSquared;
      }
    }
  }
  return nearest;
}

export function hasTrueInBBox(mask: NdArray, bbox: BoundingBox2D): boolean {
  for (let u = bbox.min[0]; u < bbox.max[0]; u++) {
    for (let v = bbox.min[1]; v < bbox.max[1]; v++) {
      if (mask.get(u, v, 0) > 0) {
        return true;
      }
    }
  }
  return false;
}

function hasTrueOnBorder(mask: NdArray, initialBBox: BoundingBox2D) {
  let u, v;
  let top = false;
  let right = false;
  let bottom = false;
  let left = false;

  // top
  for (u = initialBBox.min[0]; u < initialBBox.max[0]; u++) {
    if (mask.get(u, initialBBox.min[1], 0) > 0) {
      top = true;
      break;
    }
  }
  // bottom
  for (u = initialBBox.min[0]; u < initialBBox.max[0]; u++) {
    if (mask.get(u, initialBBox.max[1], 0) > 0) {
      bottom = true;
      break;
    }
  }
  // right
  for (v = initialBBox.min[1]; v < initialBBox.max[1]; v++) {
    if (mask.get(initialBBox.max[0], v, 0) > 0) {
      right = true;
      break;
    }
  }
  // left
  for (v = initialBBox.min[1]; v < initialBBox.max[1]; v++) {
    if (mask.get(initialBBox.min[0], v, 0) > 0) {
      left = true;
      break;
    }
  }

  return [top, right, bottom, left];
}
