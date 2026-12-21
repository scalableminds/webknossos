import mean from "lodash-es/mean";
import range from "lodash-es/range";
import type { Vector3 } from "viewer/constants";
import { describe, expect, it } from "vitest";

import "test/mocks/updatable_texture.mock";

import { CuckooTableVec3 } from "libs/cuckoo/cuckoo_table_vec3";
import { generateRandomCuckooEntrySet } from "./cuckoo_table_helpers";

type Entry = [number, Vector3];

function generateRandomEntry(): [number, Vector3] {
  return [
    Math.floor(Math.random() * 2 ** 32),
    [
      Math.floor(Math.random() * 1000),
      Math.floor(Math.random() * 1000),
      Math.floor(Math.random() * 1000),
    ],
  ];
}

function isValueEqual(val1: Vector3, val2: Vector3 | null) {
  // Plain checks instead of expect(), which is slow for the many entries of a full table.
  if (val2 === null) {
    throw new Error(`${val1} !== null`);
  }

  if (!(val1[0] === val2[0] && val1[1] === val2[1] && val1[2] === val2[2])) {
    // Throw an error to avoid continuing the test if values don't match
    throw new Error(`${val1} !== ${val2}`);
  }
}

describe("CuckooTableVec3", () => {
  it("Basic", () => {
    const entries = generateRandomCuckooEntrySet(generateRandomEntry);
    const ct = CuckooTableVec3.fromCapacity(entries.length);

    for (const entry of entries) {
      ct.set(entry[0], entry[1]);
      const readValue = ct.get(entry[0]);

      isValueEqual(entry[1], readValue);
    }

    // Check that all previously set items are still intact
    for (const innerEntry of entries) {
      isValueEqual(innerEntry[1], ct.get(innerEntry[0]));
    }
  });

  it("Speed should be alright", () => {
    const RUNS = 100;
    const hashSets = range(RUNS).map(() => generateRandomCuckooEntrySet(generateRandomEntry));
    const tables = range(RUNS).map(() => CuckooTableVec3.fromCapacity(hashSets[0].length));

    const durations = [];
    for (let idx = 0; idx < RUNS; idx++) {
      const ct = tables[idx];
      const entries = hashSets[idx];
      for (const entry of entries) {
        const then = performance.now();
        ct.set(entry[0], entry[1]);
        const now = performance.now();
        durations.push(now - then);
      }
    }

    expect(mean(durations)).toBeLessThan(0.1);
  });

  it("Repeated sets should work", () => {
    const ct = CuckooTableVec3.fromCapacity(1);

    // This is a regression test for a bug which resulted in the
    // same key being multiple times in the table. Due to the random
    // usage of seeds, the bug did not always occur. Therefore,
    // the following loop iterates 1000 times to be extra thorough.
    for (let n = 0; n < 1000; n++) {
      for (let _idx = 0; _idx < ct.entryCapacity; _idx++) {
        const entry: Entry = [1, [2, 3, n]];
        ct.set(entry[0], entry[1]);
        const readValue = ct.get(entry[0]);
        isValueEqual(entry[1], readValue);
        expect(ct.entryCount).toBe(1);
      }
    }
    ct.unset(1);
    expect(ct.entryCount).toBe(0);
  });

  it("Should throw error when exceeding capacity", () => {
    const ct = CuckooTableVec3.fromCapacity(1);

    expect(() => {
      for (let _idx = 0; _idx < ct.entryCapacity + 1; _idx++) {
        const entry: Entry = [_idx + 1, [2, 3, 4]];
        ct.set(entry[0], entry[1]);
        const readValue = ct.get(entry[0]);
        isValueEqual(entry[1], readValue);
      }
    }).toThrow();
  });

  it("Maxing out capacity", { timeout: 25000 }, () => {
    const textureWidth = 128;
    const attemptCount = 10;
    for (let attempt = 0; attempt < attemptCount; attempt++) {
      let entries;
      let ct;

      ct = new CuckooTableVec3(textureWidth);
      entries = generateRandomCuckooEntrySet(generateRandomEntry, ct.getCriticalCapacity());
      const entryCounts: number[] = [];
      for (const entry of entries) {
        ct.set(entry[0], entry[1]);
        ct.unset(entry[0]);
        ct.set(entry[0], entry[1]);
        entryCounts.push(ct.entryCount);
      }
      // One assertion for all counts, expect() is slow for the many entries of a full table.
      expect(entryCounts).toEqual(entryCounts.map((_, idx) => idx + 1));

      // Check that all previously set items are still intact
      for (const innerEntry of entries) {
        isValueEqual(innerEntry[1], ct.get(innerEntry[0]));
      }
    }
  });
});
