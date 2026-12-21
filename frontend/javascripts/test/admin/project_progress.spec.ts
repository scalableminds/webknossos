import {
  compareByProgress,
  formatProgress,
  getInstanceCounts,
  getProgress,
  matchesProgressFilter,
  progressFilters,
} from "admin/project/project_progress";
import type { APIProjectWithStatus } from "types/api_types";
import { describe, expect, it } from "vitest";

function createProject(
  finishedInstances: number,
  activeInstances: number,
  pendingInstances: number,
): APIProjectWithStatus {
  return { finishedInstances, activeInstances, pendingInstances } as APIProjectWithStatus;
}

const emptyProject = createProject(0, 0, 0);
const pendingProject = createProject(0, 0, 40);
const partlyDoneProject = createProject(52, 6, 62);
const almostDoneProject = createProject(999, 1, 0);
const finishedProject = createProject(80, 0, 0);

describe("getInstanceCounts", () => {
  it("sums the finished, active and pending instances", () => {
    expect(getInstanceCounts(partlyDoneProject)).toEqual({
      finished: 52,
      active: 6,
      pending: 62,
      total: 120,
    });
  });

  it("treats counts that are missing in a cached project list as zero", () => {
    const cachedProject = { pendingInstances: 7 } as APIProjectWithStatus;
    expect(getInstanceCounts(cachedProject)).toEqual({
      finished: 0,
      active: 0,
      pending: 7,
      total: 7,
    });
  });
});

describe("getProgress", () => {
  it("returns the share of finished instances", () => {
    expect(getProgress(pendingProject)).toBe(0);
    expect(getProgress(partlyDoneProject)).toBeCloseTo(52 / 120);
    expect(getProgress(finishedProject)).toBe(1);
  });

  it("returns null for projects without task instances", () => {
    expect(getProgress(emptyProject)).toBeNull();
  });
});

describe("formatProgress", () => {
  it("only shows 100 % if all instances are finished", () => {
    expect(formatProgress(getProgress(almostDoneProject)!)).toBe("99 %");
    expect(formatProgress(getProgress(finishedProject)!)).toBe("100 %");
    expect(formatProgress(getProgress(pendingProject)!)).toBe("0 %");
  });
});

describe("compareByProgress", () => {
  it("sorts by progress and puts projects without task instances first", () => {
    const projects = [
      finishedProject,
      partlyDoneProject,
      emptyProject,
      almostDoneProject,
      pendingProject,
    ];
    expect(projects.toSorted(compareByProgress)).toEqual([
      emptyProject,
      pendingProject,
      partlyDoneProject,
      almostDoneProject,
      finishedProject,
    ]);
  });
});

describe("matchesProgressFilter", () => {
  const projects = {
    emptyProject,
    pendingProject,
    partlyDoneProject,
    almostDoneProject,
    finishedProject,
  };
  const getMatchingProjects = (filterKey: string) =>
    Object.entries(projects)
      .filter(([_name, project]) => matchesProgressFilter(filterKey, project))
      .map(([name]) => name);

  it("matches the projects of each filter", () => {
    expect(getMatchingProjects("pending")).toEqual(["pendingProject", "partlyDoneProject"]);
    expect(getMatchingProjects("active")).toEqual(["partlyDoneProject", "almostDoneProject"]);
    expect(getMatchingProjects("finished")).toEqual(["finishedProject"]);
    expect(getMatchingProjects("noTasks")).toEqual(["emptyProject"]);
  });

  it("has a predicate for every offered filter", () => {
    for (const { value } of progressFilters) {
      expect(getMatchingProjects(value)).not.toEqual([]);
    }
  });
});
