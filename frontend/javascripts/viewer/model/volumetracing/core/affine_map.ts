import type { Vector3 } from "./volume_annotation_types";

/**
 * Describes the affine map `point ↦ linear · point + offset`, with `linear` as a row-major
 * 3×3 matrix.
 */
export type AffineMap = {
  linear: readonly [number, number, number, number, number, number, number, number, number];
  offset: Vector3;
};

/** Builds the `linear` part of an AffineMap from a function that returns the entry at (row, column). */
export function buildAffineLinear(
  entryAt: (row: number, column: number) => number,
): AffineMap["linear"] {
  return [
    entryAt(0, 0),
    entryAt(0, 1),
    entryAt(0, 2),
    entryAt(1, 0),
    entryAt(1, 1),
    entryAt(1, 2),
    entryAt(2, 0),
    entryAt(2, 1),
    entryAt(2, 2),
  ];
}

/**
 * Returns row `row` of the linear part of the map. Coordinate `row` of a mapped point
 * changes by this vector's entries per step along each input axis.
 */
export function getLinearRow(map: AffineMap, row: 0 | 1 | 2): Vector3 {
  const { linear } = map;
  return [linear[row * 3], linear[row * 3 + 1], linear[row * 3 + 2]];
}

export function applyAffineMap(map: AffineMap, point: Vector3): Vector3 {
  const { linear, offset } = map;
  return [
    linear[0] * point[0] + linear[1] * point[1] + linear[2] * point[2] + offset[0],
    linear[3] * point[0] + linear[4] * point[1] + linear[5] * point[2] + offset[1],
    linear[6] * point[0] + linear[7] * point[1] + linear[8] * point[2] + offset[2],
  ];
}

function getDeterminant(linear: AffineMap["linear"]): number {
  const [a, b, c, d, e, f, g, h, i] = linear;
  return a * (e * i - f * h) - b * (d * i - f * g) + c * (d * h - e * g);
}

/**
 * Returns whether the map has an inverse. It has none if it collapses an axis (e.g., a
 * layer transform that scales an axis to 0). The brush rasterizer needs the inverse (see
 * rasterizeBrush).
 */
export function isAffineMapInvertible(map: AffineMap): boolean {
  return getDeterminant(map.linear) !== 0;
}

export function invertAffineMap(map: AffineMap): AffineMap {
  const [a, b, c, d, e, f, g, h, i] = map.linear;
  const determinant = getDeterminant(map.linear);
  if (determinant === 0) {
    throw new Error("The affine map is not invertible.");
  }
  const linear = [
    (e * i - f * h) / determinant,
    (c * h - b * i) / determinant,
    (b * f - c * e) / determinant,
    (f * g - d * i) / determinant,
    (a * i - c * g) / determinant,
    (c * d - a * f) / determinant,
    (d * h - e * g) / determinant,
    (b * g - a * h) / determinant,
    (a * e - b * d) / determinant,
  ] as const;
  const inverseWithoutOffset: AffineMap = { linear, offset: [0, 0, 0] };
  const [x, y, z] = applyAffineMap(inverseWithoutOffset, map.offset);
  return { linear, offset: [-x, -y, -z] };
}
