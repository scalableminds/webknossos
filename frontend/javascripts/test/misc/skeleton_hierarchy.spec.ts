import DiffableMap from "libs/diffable_map";
import { TreeTypeEnum } from "viewer/constants";
import defaultState from "viewer/default_state";
import EdgeCollection from "viewer/model/edge_collection";
import { type Node, type Tree, type TreeGroup, TreeMap } from "viewer/model/types/tree_types";
import {
  describeFilterSort,
  type FilterOperator,
  type ListField,
  type ListFilterRow,
  type ListFilterSort,
  type ListSort,
} from "viewer/view/right_border_tabs/shared/filter_sort/list_filter_sort";
import {
  buildSkeletonHierarchy,
  getHiddenTreeCount,
  getShownTreesInGroup,
  getTreeUiNodeKey,
  restrictToShownGroup,
  restrictToShownTrees,
} from "viewer/view/right_border_tabs/skeleton_tab/hierarchy";
import {
  DEFAULT_TREE_LIST_FILTER_SORT,
  getTreeListFilterSort,
  getUserConfigurationToSave,
  TREE_LIST_CONFIG,
} from "viewer/view/right_border_tabs/skeleton_tab/tree_list_filter_sort";
import { describe, expect, it } from "vitest";

const makeTree = (treeId: number, props: Partial<Tree> = {}): Tree => ({
  treeId,
  groupId: null,
  color: [1, 0, 0],
  name: `tree ${treeId}`,
  timestamp: treeId,
  comments: [],
  branchPoints: [],
  edges: new EdgeCollection(),
  isVisible: true,
  nodes: new DiffableMap(),
  type: TreeTypeEnum.DEFAULT,
  edgesAreVisible: true,
  metadata: [],
  ...props,
});

const makeNodes = (count: number) =>
  new DiffableMap<number, Node>(
    Array.from({ length: count }, (_, index) => [index + 1, { id: index + 1 } as Node]),
  );

const makeTreeMap = (trees: Tree[]) => new TreeMap(trees.map((tree) => [tree.treeId, tree]));

const makeFilterSort = (overrides: Partial<ListFilterSort>): ListFilterSort => ({
  ...DEFAULT_TREE_LIST_FILTER_SORT,
  ...overrides,
});

const filterRow = (
  field: ListField,
  operator: FilterOperator,
  value: string | null = null,
  valueTo: string | null = null,
): ListFilterRow => ({ id: 1, field, operator, value, valueTo });

// The ids of the trees in rendered order, with "g<id>" for groups (the root group is left out).
const getRenderedOrder = (
  trees: Tree[],
  filterSort: ListFilterSort,
  treeGroups: TreeGroup[] = [],
) =>
  buildSkeletonHierarchy(makeTreeMap(trees), treeGroups, filterSort)
    .flatNodes.slice(1)
    .map((node) => (node.type === "tree" ? node.tree.treeId : `g${node.group.groupId}`));

const byName = (direction: "asc" | "desc") =>
  makeFilterSort({ sort: { field: { kind: "builtin", field: "name" }, direction } });

const groups: TreeGroup[] = [
  { name: "b", groupId: 1, children: [{ name: "b1", groupId: 3, children: [] }] },
  { name: "a", groupId: 2, children: [] },
];

describe("buildSkeletonHierarchy with filter and sort settings", () => {
  it("sorts by creation time by default and keeps the order of the groups", () => {
    const trees = [
      makeTree(1, { timestamp: 30, groupId: 2 }),
      makeTree(2, { timestamp: 10, groupId: 2 }),
      makeTree(3, { timestamp: 20 }),
    ];
    expect(getRenderedOrder(trees, DEFAULT_TREE_LIST_FILTER_SORT, groups)).toEqual([
      "g1",
      "g3",
      "g2",
      2,
      1,
      3,
    ]);
  });

  it("sorts trees and groups by name, with groups first", () => {
    const trees = [
      makeTree(1, { name: "tree 10" }),
      makeTree(2, { name: "Tree 9" }),
      makeTree(3, { name: "" }),
    ];
    expect(getRenderedOrder(trees, byName("asc"), groups)).toEqual(["g2", "g1", "g3", 2, 1, 3]);
    expect(getRenderedOrder(trees, byName("desc"), groups)).toEqual(["g1", "g3", "g2", 1, 2, 3]);
  });

  it("sorts and filters by the number of nodes", () => {
    const trees = [3, 1, 2].map((count) => makeTree(count, { nodes: makeNodes(count) }));
    const field: ListField = { kind: "builtin", field: "nodeCount" };
    expect(getRenderedOrder(trees, makeFilterSort({ sort: { field, direction: "desc" } }))).toEqual(
      [3, 2, 1],
    );
    const order = (...args: [FilterOperator, string, string?]) =>
      getRenderedOrder(trees, makeFilterSort({ filters: [filterRow(field, ...args)] }));
    expect(order("gt", "1")).toEqual([2, 3]);
    expect(order("eq", "2")).toEqual([2]);
    expect(order("between", "1", "2")).toEqual([1, 2]);
    expect(order("eq", "1.5")).toEqual([1, 2, 3]);
  });

  it("filters by the numeric tree id and by group (including subgroups)", () => {
    const trees = [makeTree(1, { groupId: 1 }), makeTree(2, { groupId: 3 }), makeTree(3)];
    const order = (row: ListFilterRow) =>
      getRenderedOrder(trees, makeFilterSort({ filters: [row] }), groups);
    expect(order(filterRow({ kind: "builtin", field: "id" }, "eq", "3"))).toEqual([3]);
    expect(order(filterRow({ kind: "builtin", field: "groupId" }, "is", "1"))).toEqual([
      "g1",
      "g3",
      2,
      1,
    ]);
  });

  it("sorts and filters by metadata and tolerates trees without any", () => {
    const trees = [
      makeTree(1, { metadata: [{ key: "confidence", numberValue: 0.9 }] }),
      makeTree(2, { metadata: undefined as unknown as Tree["metadata"] }),
      makeTree(3, { metadata: [{ key: "confidence", numberValue: 0.5 }] }),
    ];
    const field: ListField = { kind: "metadata", key: "confidence", valueType: "number" };
    expect(getRenderedOrder(trees, makeFilterSort({ sort: { field, direction: "asc" } }))).toEqual([
      3, 1, 2,
    ]);
    expect(
      getRenderedOrder(trees, makeFilterSort({ filters: [filterRow(field, "gt", "0.7")] })),
    ).toEqual([1]);
    expect(getRenderedOrder(trees, makeFilterSort({ quickFilters: ["hasMetadata"] }))).toEqual([
      1, 3,
    ]);
  });

  it("applies the quick filters", () => {
    const trees = [
      makeTree(1, { isVisible: false, groupId: 2 }),
      makeTree(2, { type: TreeTypeEnum.AGGLOMERATE }),
      makeTree(3),
    ];
    const order = (...quickFilters: ListFilterSort["quickFilters"][number][]) =>
      getRenderedOrder(trees, makeFilterSort({ quickFilters }), groups);
    expect(order("visible")).toEqual([2, 3]);
    expect(order("agglomerate")).toEqual([2]);
    expect(order("notInGroup")).toEqual([2, 3]);
    expect(order("visible", "agglomerate")).toEqual([2]);
  });

  it("derives groups, counts and the checked state from the shown trees", () => {
    const trees = [
      makeTree(1, { groupId: 1, name: "axon" }),
      makeTree(2, { groupId: 1, name: "dendrite", isVisible: false }),
      makeTree(3, { groupId: 3, name: "dendrite" }),
      makeTree(4, { groupId: 2, name: "dendrite" }),
    ];
    const filterSort = makeFilterSort({
      filters: [filterRow({ kind: "builtin", field: "name" }, "is", "axon")],
    });
    const treeMap = makeTreeMap(trees);
    const hierarchy = buildSkeletonHierarchy(treeMap, groups, filterSort);
    const group = hierarchy.groupNodesById.get(1);
    if (group == null) throw new Error("Group 1 should be shown.");

    expect([...hierarchy.groupNodesById.keys()].sort()).toEqual([-1, 1]);
    expect(hierarchy.isFiltered).toBe(true);
    expect([hierarchy.matchingTreeCount, hierarchy.totalTreeCount]).toEqual([1, 4]);
    expect(getShownTreesInGroup(group).map((tree) => tree.treeId)).toEqual([1]);
    // The invisible tree 2 is hidden by the filter.
    expect(hierarchy.checkedKeys).toContain(group.key);
    expect(hierarchy.nodesByKey.has(getTreeUiNodeKey(2))).toBe(false);

    expect(getHiddenTreeCount(hierarchy, treeMap, groups, 1)).toBe(2);
    expect(getHiddenTreeCount(hierarchy, treeMap, groups, 2)).toBe(1);
    expect(getHiddenTreeCount(buildSkeletonHierarchy(treeMap, groups), treeMap, groups, 1)).toBe(0);
    expect(restrictToShownTrees([1, 2], hierarchy)).toEqual([1]);
    expect(restrictToShownGroup(1, hierarchy)).toBe(1);
    expect(restrictToShownGroup(2, hierarchy)).toBeNull();
    expect(restrictToShownGroup(2, buildSkeletonHierarchy(treeMap, groups))).toBe(2);
  });
});

describe("the settings of the tree list", () => {
  const metadataSort: ListSort = {
    field: { kind: "metadata", key: "confidence", valueType: "number" },
    direction: "desc",
  };
  const getState = (filterSort: ListFilterSort) => {
    const { sort, ...filters } = filterSort;
    return {
      ...defaultState,
      uiInformation: { ...defaultState.uiInformation, treeListFilters: filters },
      userConfiguration: { ...defaultState.userConfiguration, treeListSort: sort },
    };
  };

  it("combine the order from the user settings with the filters", () => {
    for (const filterSort of [
      DEFAULT_TREE_LIST_FILTER_SORT,
      byName("desc"),
      makeFilterSort({ sort: metadataSort, quickFilters: ["visible"] }),
    ]) {
      expect(getTreeListFilterSort(getState(filterSort))).toEqual(filterSort);
    }
  });

  it("fall back to the default order for an order the list doesn't offer", () => {
    for (const sort of [
      null,
      { field: { kind: "builtin", field: "groupId" }, direction: "asc" },
      { field: { kind: "builtin", field: "name" }, direction: "up" },
      { field: { kind: "metadata", key: "tags", valueType: "textList" }, direction: "asc" },
    ]) {
      const state = getState(makeFilterSort({ sort: sort as unknown as ListSort }));
      expect(getTreeListFilterSort(state).sort).toEqual(DEFAULT_TREE_LIST_FILTER_SORT.sort);
    }
  });

  it("only save an order by a built-in field on the server", () => {
    const { userConfiguration } = defaultState;
    const byNodeCount: ListSort = {
      field: { kind: "builtin", field: "nodeCount" },
      direction: "desc",
    };
    expect(getUserConfigurationToSave({ ...userConfiguration, treeListSort: byNodeCount })).toEqual(
      { ...userConfiguration, treeListSort: byNodeCount },
    );
    const withMetadataSort = getUserConfigurationToSave({
      ...userConfiguration,
      treeListSort: metadataSort,
    });
    expect(withMetadataSort).not.toHaveProperty("treeListSort");
    expect(withMetadataSort).toMatchObject({ sortCommentsAsc: userConfiguration.sortCommentsAsc });
  });

  it("return a stable object, since it is used as a selector", () => {
    const state = getState(byName("asc"));
    expect(getTreeListFilterSort(state)).toBe(getTreeListFilterSort({ ...state }));
  });
});

describe("describeFilterSort for the tree list", () => {
  it("uses the labels of the tree list", () => {
    const filterSort = makeFilterSort({
      sort: { field: { kind: "builtin", field: "nodeCount" }, direction: "desc" },
      filters: [filterRow({ kind: "builtin", field: "id" }, "gt", "5")],
    });
    expect(describeFilterSort(filterSort, TREE_LIST_CONFIG, [])).toBe(
      "1 filter: Tree ID > 5 · Sorted by Number of nodes, descending",
    );
  });
});
