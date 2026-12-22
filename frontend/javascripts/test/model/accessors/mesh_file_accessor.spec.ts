import type { APIMeshFileInfo } from "types/api_types";
import {
  getMatchingMeshFile,
  sortMeshFilesByPreference,
} from "viewer/model/accessors/mesh_file_accessor";
import { describe, expect, it } from "vitest";

const legacyFile: APIMeshFileInfo = { name: "legacy", formatVersion: 2 };
const fileForMappingA: APIMeshFileInfo = { name: "a", mappingName: "A", formatVersion: 3 };
const fileForMappingB: APIMeshFileInfo = { name: "b", mappingName: "B", formatVersion: 3 };
const fileWithoutMapping: APIMeshFileInfo = { name: "unmapped", formatVersion: 3 };
const meshFiles = [legacyFile, fileForMappingA, fileForMappingB, fileWithoutMapping];

const getNames = (files: APIMeshFileInfo[]) => files.map((file) => file.name);

describe("sortMeshFilesByPreference", () => {
  it("prefers the mesh file without a mapping if no mapping is active", () => {
    expect(getNames(sortMeshFilesByPreference(meshFiles, null, false))).toEqual([
      "unmapped",
      "a",
      "b",
      "legacy",
    ]);
  });

  it("prefers the mesh file of the active mapping, then the one without a mapping", () => {
    expect(getNames(sortMeshFilesByPreference(meshFiles, "B", false))).toEqual([
      "b",
      "unmapped",
      "a",
      "legacy",
    ]);
  });

  it("prefers the mesh file without a mapping during proofreading", () => {
    // Even if a mesh file was computed for a mapping with the active mapping name.
    expect(getNames(sortMeshFilesByPreference(meshFiles, "A", true))).toEqual([
      "unmapped",
      "a",
      "b",
      "legacy",
    ]);
  });
});

describe("getMatchingMeshFile", () => {
  const unmappedMag1: APIMeshFileInfo = { name: "unmapped-1", mag: [1, 1, 1], formatVersion: 10 };
  const unmappedMag2: APIMeshFileInfo = { ...unmappedMag1, name: "unmapped-2", mag: [2, 2, 1] };
  const mappedMag1: APIMeshFileInfo = { ...unmappedMag1, name: "a-1", mappingName: "A" };

  it("finds the mesh file with the same mapping and mag", () => {
    const files = [unmappedMag1, unmappedMag2, mappedMag1];
    expect(getMatchingMeshFile(files, null, [2, 2, 1])).toBe(unmappedMag2);
    expect(getMatchingMeshFile(files, "A", [1, 1, 1])).toBe(mappedMag1);
  });

  it("treats a null mapping name like a missing one", () => {
    const file = { ...unmappedMag1, mappingName: null };
    expect(getMatchingMeshFile([file], null, [1, 1, 1])).toBe(file);
  });

  it("ignores mesh files with another mapping or another known mag", () => {
    const files = [unmappedMag1, mappedMag1];
    expect(getMatchingMeshFile(files, "B", [1, 1, 1])).toBeUndefined();
    expect(getMatchingMeshFile(files, null, [2, 2, 1])).toBeUndefined();
    expect(getMatchingMeshFile([], null, [1, 1, 1])).toBeUndefined();
  });

  it("falls back to a mesh file with an unknown mag, but prefers a known one", () => {
    expect(getMatchingMeshFile([fileWithoutMapping, unmappedMag1], null, [2, 2, 1])).toBe(
      fileWithoutMapping,
    );
    expect(getMatchingMeshFile([fileWithoutMapping, unmappedMag1], null, [1, 1, 1])).toBe(
      unmappedMag1,
    );
  });

  it("ignores unsupported mesh files, since their mapping is not known", () => {
    expect(getMatchingMeshFile([legacyFile], null, [1, 1, 1])).toBeUndefined();
  });
});
