import memoizeOne from "memoize-one";
import { TreeTypeEnum } from "viewer/constants";
import defaultState from "viewer/default_state";
import type { Tree, TreeGroup, TreeMap } from "viewer/model/types/tree_types";
import type { UserConfiguration, WebknossosState } from "viewer/store";
import {
  compileFilter,
  compileSorter,
  type FilterSortConfig,
  getDefaultFilterSort,
  isFieldSortable,
  type ListFilterSort,
  type ListSort,
  METADATA_VALUE_TYPE_LABELS,
} from "viewer/view/right_border_tabs/shared/filter_sort/list_filter_sort";
import { MISSING_GROUP_ID } from "viewer/view/right_border_tabs/shared/tree_hierarchy_view_helpers";

// The type claims metadata is always set, but e.g. proto-imported trees can lack it at runtime.
const getTreeMetadata = (tree: Tree) => tree.metadata ?? [];

// The "Filter and sort" settings that the tree list offers.
export const TREE_LIST_CONFIG: FilterSortConfig<Tree> = {
  itemNoun: "tree",
  idLabel: "Tree ID",
  builtInFields: ["id", "name", "creationTime", "nodeCount", "groupId"],
  quickFilters: [
    {
      id: "visible",
      label: "Visible",
      // "Visible" could also be read as "shown in this list".
      tooltip: "Only list trees whose checkbox is checked, i.e., that are shown in the viewports.",
    },
    {
      id: "agglomerate",
      label: "Agglomerate skeleton",
      tooltip: "Only list trees that were loaded from an agglomerate, e.g., while proofreading.",
    },
    { id: "hasMetadata", label: "Has metadata" },
    { id: "notInGroup", label: "Not in a group" },
  ],
  defaultSort: defaultState.userConfiguration.treeListSort,
  getFieldValue: (tree, field) => {
    switch (field) {
      case "id":
        return tree.treeId;
      case "name":
        return tree.name?.trim() || null;
      case "creationTime":
        return tree.timestamp;
      case "nodeCount":
        return tree.nodes.size();
      case "groupId":
        return tree.groupId ?? MISSING_GROUP_ID;
    }
  },
  getMetadata: getTreeMetadata,
  matchesQuickFilter: (tree, quickFilter) => {
    switch (quickFilter) {
      case "visible":
        return tree.isVisible;
      case "agglomerate":
        return tree.type === TreeTypeEnum.AGGLOMERATE;
      case "hasMetadata":
        return getTreeMetadata(tree).length > 0;
      case "notInGroup":
        return (tree.groupId ?? MISSING_GROUP_ID) === MISSING_GROUP_ID;
      case "named":
      case "meshLoaded":
        return false;
    }
  },
};

export const DEFAULT_TREE_LIST_FILTER_SORT = getDefaultFilterSort(TREE_LIST_CONFIG);

/*
 * The order of the tree list is the user setting `treeListSort`, its filters are kept in the UI
 * state. Only an order by a built-in field is saved on the server (see
 * getUserConfigurationToSave): a metadata key only exists in some annotations, so an order by
 * one lasts until the page is left, like the filters.
 */
export type TreeListFilters = Omit<ListFilterSort, "sort">;

const SORT_DIRECTIONS: ReadonlyArray<unknown> = ["asc", "desc"];
const METADATA_VALUE_TYPES: ReadonlyArray<unknown> = Object.keys(METADATA_VALUE_TYPE_LABELS);

// Whether the order is one the tree list offers. A setting from the server or the frontend API
// may hold anything.
function isValidTreeListSort(sort: unknown): sort is ListSort {
  if (sort == null || typeof sort !== "object") return false;
  const { field, direction } = sort as Partial<ListSort>;
  if (!SORT_DIRECTIONS.includes(direction) || field == null) return false;
  const isKnownField =
    field.kind === "builtin"
      ? TREE_LIST_CONFIG.builtInFields.includes(field.field)
      : field.kind === "metadata" &&
        typeof field.key === "string" &&
        METADATA_VALUE_TYPES.includes(field.valueType);
  return isKnownField && isFieldSortable(field);
}

export function isSavableTreeListSort(sort: unknown): sort is ListSort {
  return isValidTreeListSort(sort) && sort.field.kind === "builtin";
}

// The user settings as they are sent to the server, i.e., without an order of the tree list that
// isn't saved. After a reload, the list then uses the default order.
export function getUserConfigurationToSave(
  userConfiguration: UserConfiguration,
): Partial<UserConfiguration> {
  if (isSavableTreeListSort(userConfiguration.treeListSort)) return userConfiguration;
  const { treeListSort: _unsavedSort, ...rest } = userConfiguration;
  return rest;
}

const combineFiltersAndSort = memoizeOne(
  (filters: TreeListFilters, sort: ListSort): ListFilterSort => ({
    ...filters,
    sort: isValidTreeListSort(sort) ? sort : TREE_LIST_CONFIG.defaultSort,
  }),
);

export function getTreeListFilterSort(state: WebknossosState): ListFilterSort {
  return combineFiltersAndSort(
    state.uiInformation.treeListFilters,
    state.userConfiguration.treeListSort,
  );
}

// All trees that the active filter shows, in the selected order and regardless of their groups.
export function getShownTreesInOrder(
  trees: TreeMap,
  treeGroups: TreeGroup[],
  filterSort: ListFilterSort,
): Tree[] {
  const matchesFilter = compileFilter(filterSort, TREE_LIST_CONFIG, { groups: treeGroups });
  const allTrees = trees.values().toArray();
  return compileSorter(
    filterSort.sort,
    TREE_LIST_CONFIG,
  )(matchesFilter != null ? allTrees.filter(matchesFilter) : allTrees);
}
