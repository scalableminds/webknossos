import type { ColumnFilterItem } from "antd/es/table/interface";
import type { APIProjectWithStatus } from "types/api_types";

export type ProjectInstanceCounts = {
  finished: number;
  active: number;
  pending: number;
  total: number;
};

export function getInstanceCounts(project: APIProjectWithStatus): ProjectInstanceCounts {
  // The fallbacks cover project lists that were cached in the browser before the server sent
  // these counts. They are replaced as soon as the list is refetched.
  const finished = project.finishedInstances ?? 0;
  const active = project.activeInstances ?? 0;
  const pending = project.pendingInstances ?? 0;
  return { finished, active, pending, total: finished + active + pending };
}

// Share of finished task instances in [0, 1], or null for projects without task instances.
export function getProgress(project: APIProjectWithStatus): number | null {
  const { finished, total } = getInstanceCounts(project);
  return total === 0 ? null : finished / total;
}

// Rounds down, so that only completely finished projects show 100 %.
export function formatProgress(progress: number): string {
  return `${Math.floor(progress * 100)} %`;
}

// Sorts by progress. Projects without task instances come before all others (ascending).
export function compareByProgress(a: APIProjectWithStatus, b: APIProjectWithStatus): number {
  return (getProgress(a) ?? -1) - (getProgress(b) ?? -1);
}

type ProgressFilterKey = "pending" | "active" | "finished" | "noTasks";

const progressFilterPredicates: Record<
  ProgressFilterKey,
  (counts: ProjectInstanceCounts) => boolean
> = {
  pending: ({ pending }) => pending > 0,
  active: ({ active }) => active > 0,
  finished: ({ finished, total }) => total > 0 && finished === total,
  noTasks: ({ total }) => total === 0,
};

export const progressFilters: Array<ColumnFilterItem & { value: ProgressFilterKey }> = [
  { text: "Has Pending Instances", value: "pending" },
  { text: "Has Active Instances", value: "active" },
  { text: "All Instances Finished", value: "finished" },
  { text: "No Tasks", value: "noTasks" },
];

export function matchesProgressFilter(
  filterKey: React.Key | boolean,
  project: APIProjectWithStatus,
): boolean {
  const predicate = progressFilterPredicates[filterKey as ProgressFilterKey];
  return predicate != null && predicate(getInstanceCounts(project));
}
