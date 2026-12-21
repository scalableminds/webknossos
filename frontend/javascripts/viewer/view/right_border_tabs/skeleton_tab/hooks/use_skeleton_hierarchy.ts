import { useWkSelector } from "libs/react_hooks";
import { useMemo } from "react";
import { enforceSkeletonTracing } from "viewer/model/accessors/skeletontracing_accessor";
import { buildSkeletonHierarchy, type SkeletonHierarchy } from "../hierarchy";
import { getTreeListFilterSort } from "../tree_list_filter_sort";

/*
 * Derives the antd-consumable skeleton hierarchy (plus all key sets derived from it)
 * from the Redux store in a single memoized pass.
 * The "Filter and sort" settings decide the order and the shown trees.
 * Must only be used in components that are rendered when a skeleton tracing exists.
 */
export function useSkeletonHierarchy(): SkeletonHierarchy {
  const trees = useWkSelector((state) => enforceSkeletonTracing(state.annotation).trees);
  const treeGroups = useWkSelector((state) => enforceSkeletonTracing(state.annotation).treeGroups);
  const filterSort = useWkSelector(getTreeListFilterSort);

  return useMemo(
    () => buildSkeletonHierarchy(trees, treeGroups, filterSort),
    [trees, treeGroups, filterSort],
  );
}
