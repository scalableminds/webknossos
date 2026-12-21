import type { BasicDataNode } from "antd/es/tree";
import type { Tree, TreeGroup, TreeMap } from "viewer/model/types/tree_types";
import {
  createGroupToTreesMap,
  getGroupByIdWithSubgroups,
  MISSING_GROUP_ID,
} from "viewer/view/right_border_tabs/shared/tree_hierarchy_view_helpers";
import {
  compareSortValues,
  compileFilter,
  compileSorter,
  type ListFilterSort,
} from "../shared/filter_sort/list_filter_sort";
import { DEFAULT_TREE_LIST_FILTER_SORT, TREE_LIST_CONFIG } from "./tree_list_filter_sort";

/*
 * The skeleton hierarchy is modeled as a discriminated union that antd's <Tree />
 * can consume directly (via its generic treeData + titleRender). Each node carries
 * its domain object (Tree or TreeGroup), so consumers never need to convert
 * between store data and widget data.
 */
export type TreeUiNode = BasicDataNode & {
  type: "tree";
  key: string;
  tree: Tree;
  isLeaf: true;
  children?: undefined;
  // Rows are rendered via titleRender, but antd's <Tree /> also uses the plain
  // `title` field as the node wrapper's native title attribute, defaulting to the
  // string "---" when it is missing. Always set to "" to suppress that fallback.
  title: string;
};

export type GroupUiNode = BasicDataNode & {
  type: "group";
  key: string;
  group: TreeGroup;
  children: SkeletonUiNode[];
  // Whether any tree exists in this group or one of its descendants.
  containsTrees: boolean;
  // How many trees this group contains, including those of its subgroups. While a filter is
  // active, only the matching trees are counted.
  treeCount: number;
  // See the comment on TreeUiNode.title.
  title: string;
};

export type SkeletonUiNode = TreeUiNode | GroupUiNode;

// Deliberately named differently from getNodeKey/getGroupNodeKey in
// shared/tree_hierarchy_view_helpers.ts, which produce a different key format.
export function getTreeUiNodeKey(treeId: number): string {
  return `tree-${treeId}`;
}

export function getGroupUiNodeKey(groupId: number): string {
  return `group-${groupId}`;
}

export function getNodeName(node: SkeletonUiNode): string {
  return node.type === "tree" ? node.tree.name : node.group.name;
}

export function isRootGroupNode(node: SkeletonUiNode): boolean {
  return node.type === "group" && node.group.groupId === MISSING_GROUP_ID;
}

export type SkeletonHierarchy = {
  // The (virtual) root group node wrapping all top-level groups and trees.
  // This is what should be passed to the antd Tree as treeData.
  roots: [GroupUiNode];
  // All nodes (including the root group) in rendered (DFS) order.
  flatNodes: SkeletonUiNode[];
  // Keys of visible trees and of groups whose descendant trees are all visible.
  checkedKeys: string[];
  // Keys of expanded groups (derived from TreeGroup.isExpanded).
  expandedKeys: string[];
  groupNodesById: Map<number, GroupUiNode>;
  nodesByKey: Map<string, SkeletonUiNode>;
  // Whether a filter of the "Filter and sort" settings is active.
  isFiltered: boolean;
  // The number of trees that match the active filter (all trees without a filter) and the
  // number of all trees.
  matchingTreeCount: number;
  totalTreeCount: number;
};

// E.g., "12 of 340 trees".
export function formatMatchingTreeCount(hierarchy: SkeletonHierarchy): string {
  return `${hierarchy.matchingTreeCount} of ${hierarchy.totalTreeCount} trees`;
}

// All trees of the given group and its subgroups, as built (i.e., only the trees that match
// the active filter).
export function getShownTreesInGroup(groupNode: GroupUiNode): Tree[] {
  return groupNode.children.flatMap((child) =>
    child.type === "tree" ? [child.tree] : getShownTreesInGroup(child),
  );
}

// The number of trees in the group and its subgroups that the active filter hides.
export function getHiddenTreeCount(
  hierarchy: SkeletonHierarchy,
  trees: TreeMap,
  treeGroups: TreeGroup[],
  groupId: number,
): number {
  if (!hierarchy.isFiltered) return 0;
  const groupToTreesMap = createGroupToTreesMap(trees);
  const totalTreeCount = getGroupByIdWithSubgroups(treeGroups, groupId).reduce(
    (sum, id) => sum + (groupToTreesMap[id]?.length ?? 0),
    0,
  );
  return totalTreeCount - (hierarchy.groupNodesById.get(groupId)?.treeCount ?? 0);
}

/*
 * Restricts the selected trees to the ones that the active filter shows, so that actions on the
 * selection (deleting, moving) never affect trees that the user can't see. Returns the given
 * array itself if nothing is hidden.
 */
export function restrictToShownTrees(treeIds: number[], hierarchy: SkeletonHierarchy): number[] {
  if (!hierarchy.isFiltered) return treeIds;
  const shownTreeIds = treeIds.filter((id) => hierarchy.nodesByKey.has(getTreeUiNodeKey(id)));
  return shownTreeIds.length === treeIds.length ? treeIds : shownTreeIds;
}

// Like restrictToShownTrees, but for the active group. Returns null if the filter hides the group.
export function restrictToShownGroup(
  groupId: number | null | undefined,
  hierarchy: SkeletonHierarchy,
): number | null {
  if (groupId == null) return null;
  if (!hierarchy.isFiltered) return groupId;
  return hierarchy.groupNodesById.has(groupId) ? groupId : null;
}

// Groups are kept in their own order, unless the trees are sorted by name.
function sortGroups(groups: readonly TreeGroup[], { sort }: ListFilterSort): readonly TreeGroup[] {
  if (sort.field.kind !== "builtin" || sort.field.field !== "name") return groups;
  const sign = sort.direction === "asc" ? 1 : -1;
  return groups.toSorted((a, b) => sign * compareSortValues(a.name ?? "", b.name ?? ""));
}

/*
 * Builds the hierarchy for the tree list. The given "Filter and sort" settings decide the order of
 * the trees within each group and which trees are shown. While a filter is active, groups without
 * any matching tree are left out. Subgroups always appear before the trees of a group.
 */
export function buildSkeletonHierarchy(
  trees: TreeMap,
  treeGroups: TreeGroup[],
  filterSort: ListFilterSort = DEFAULT_TREE_LIST_FILTER_SORT,
): SkeletonHierarchy {
  const groupToTreesMap = createGroupToTreesMap(trees);
  const matchesFilter = compileFilter(filterSort, TREE_LIST_CONFIG, { groups: treeGroups });
  const sortTrees = compileSorter(filterSort.sort, TREE_LIST_CONFIG);
  const groupNodesById = new Map<number, GroupUiNode>();
  const nodesByKey = new Map<string, SkeletonUiNode>();
  const checkedKeySet = new Set<string>();
  const expandedKeys: string[] = [];

  const buildTreeNode = (tree: Tree): TreeUiNode => {
    const node: TreeUiNode = {
      type: "tree",
      key: getTreeUiNodeKey(tree.treeId),
      tree,
      isLeaf: true,
      title: "",
    };
    nodesByKey.set(node.key, node);
    if (tree.isVisible) {
      checkedKeySet.add(node.key);
    }
    return node;
  };

  // Returns null for a group that is hidden by the active filter.
  const buildGroupNode = (group: TreeGroup): GroupUiNode | null => {
    const childGroupNodes = sortGroups(group.children, filterSort).flatMap(
      (childGroup) => buildGroupNode(childGroup) ?? [],
    );
    const groupTrees = groupToTreesMap[group.groupId] ?? [];
    const treeNodes = sortTrees(
      matchesFilter != null ? groupTrees.filter(matchesFilter) : groupTrees,
    ).map(buildTreeNode);
    const children = [...childGroupNodes, ...treeNodes];
    if (matchesFilter != null && children.length === 0 && group.groupId !== MISSING_GROUP_ID) {
      return null;
    }

    const node: GroupUiNode = {
      type: "group",
      key: getGroupUiNodeKey(group.groupId),
      group,
      children,
      containsTrees:
        treeNodes.length > 0 || childGroupNodes.some((childNode) => childNode.containsTrees),
      treeCount: childGroupNodes.reduce(
        (sum, childGroup) => sum + childGroup.treeCount,
        treeNodes.length,
      ),
      // Groups without any content cannot be toggled.
      disableCheckbox: children.length === 0,
      title: "",
    };
    groupNodesById.set(group.groupId, node);
    nodesByKey.set(node.key, node);

    // A group counts as visible if all its tree-containing children are visible.
    // Empty subgroups do not influence the checked state of their parents.
    const isChecked = children.every((child) =>
      child.type === "tree"
        ? child.tree.isVisible
        : checkedKeySet.has(child.key) || !child.containsTrees,
    );
    if (isChecked) {
      checkedKeySet.add(node.key);
    }
    if (group.isExpanded ?? true) {
      expandedKeys.push(node.key);
    }
    return node;
  };

  const rootGroup: TreeGroup = {
    name: "Root",
    groupId: MISSING_GROUP_ID,
    children: treeGroups,
    isExpanded: true,
  };
  // The root group is never hidden.
  const rootNode = buildGroupNode(rootGroup) as GroupUiNode;

  const flatNodes: SkeletonUiNode[] = [];
  const collectDepthFirst = (node: SkeletonUiNode) => {
    flatNodes.push(node);
    if (node.type === "group") {
      node.children.forEach(collectDepthFirst);
    }
  };
  collectDepthFirst(rootNode);

  return {
    roots: [rootNode],
    flatNodes,
    checkedKeys: Array.from(checkedKeySet),
    expandedKeys,
    groupNodesById,
    nodesByKey,
    isFiltered: matchesFilter != null,
    matchingTreeCount: rootNode.treeCount,
    totalTreeCount: trees.size(),
  };
}
