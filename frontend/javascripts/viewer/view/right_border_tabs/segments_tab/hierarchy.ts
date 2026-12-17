import type { BasicDataNode } from "antd/es/tree";
import sortBy from "lodash-es/sortBy";
import { getSegmentName } from "viewer/model/accessors/volumetracing_accessor";
import type { Segment, SegmentGroup, SegmentMap } from "viewer/store";
import {
  createGroupToSegmentsMap,
  getGroupNodeKey,
  getSegmentGroupId,
  MISSING_GROUP_ID,
  UNNAMED_GROUP_LABEL,
} from "viewer/view/right_border_tabs/shared/tree_hierarchy_view_helpers";
import {
  compileFilter,
  compileSorter,
  type FilterContext,
  type ListFilterSort,
} from "../shared/filter_sort/list_filter_sort";
import type { SegmentSelection } from "./hooks/use_segment_selection";
import { DEFAULT_SEGMENT_LIST_FILTER_SORT, SEGMENT_LIST_CONFIG } from "./segment_list_filter_sort";

/*
 * The segment hierarchy is modeled as a discriminated union that antd's <Tree />
 * can consume directly (via its generic treeData + titleRender). Each node carries
 * its domain object (Segment or SegmentGroup), so consumers never need to convert
 * between store data and widget data.
 */
export type SegmentUiNode = BasicDataNode & {
  type: "segment";
  key: string;
  segment: Segment;
  isLeaf: true;
  children?: undefined;
  // Rows are rendered via titleRender, but antd's <Tree /> also uses the plain
  // `title` field as the node wrapper's native title attribute, defaulting to the
  // string "---" when it is missing. Always set to "" to suppress that fallback.
  title: string;
};

export type SegmentGroupUiNode = BasicDataNode & {
  type: "group";
  key: string;
  group: SegmentGroup;
  children: SegmentsUiNode[];
  // Number of segments in this group and all of its subgroups. Rendered as the
  // right-aligned count of a group row. It is accumulated while the hierarchy is
  // built, because deriving it per row would walk the subtree on every render.
  segmentCount: number;
  // See the comment on SegmentUiNode.title.
  title: string;
};

export type SegmentsUiNode = SegmentUiNode | SegmentGroupUiNode;

export function getSegmentUiNodeKey(segmentId: bigint): string {
  return `segment-${segmentId}`;
}

// Group nodes must be keyed with getGroupNodeKey, because the Redux store
// tracks the expansion state of segment groups by exactly these keys
// (see setExpandedSegmentGroupsAction).
export const getGroupUiNodeKey = getGroupNodeKey;

export function getUiNodeName(node: SegmentsUiNode): string {
  return node.type === "segment"
    ? getSegmentName(node.segment)
    : node.group.name || UNNAMED_GROUP_LABEL;
}

export function isRootGroupNode(node: SegmentsUiNode): boolean {
  return node.type === "group" && node.group.groupId === MISSING_GROUP_ID;
}

export type SegmentsHierarchy = {
  // The (virtual) root group node wrapping all top-level groups and segments.
  // This is what should be passed to the antd Tree as treeData.
  roots: [SegmentGroupUiNode];
  // All nodes (including the root group) in rendered (DFS) order.
  flatNodes: SegmentsUiNode[];
  // Keys of the visible segments. The checked state of groups is derived
  // from their children by antd itself.
  checkedKeys: string[];
  // Keys of expanded groups (derived from SegmentGroup.isExpanded).
  expandedKeys: string[];
  nodesByKey: Map<string, SegmentsUiNode>;
  // Whether a filter of the "Filter and sort" settings is active.
  isFiltered: boolean;
  // The number of segments that match the active filter (all segments without a filter) and
  // the number of all segments of the layer.
  matchingSegmentCount: number;
  totalSegmentCount: number;
};

// E.g., "12 of 340 segments".
export function formatMatchingSegmentCount(hierarchy: SegmentsHierarchy): string {
  return `${hierarchy.matchingSegmentCount} of ${hierarchy.totalSegmentCount} segments`;
}

// All nodes that are currently rendered by the tree (i.e., not inside of a collapsed group)
// in their display order, including the root group.
export function getRenderedNodes(hierarchy: SegmentsHierarchy): SegmentsUiNode[] {
  const expandedKeys = new Set(hierarchy.expandedKeys);
  const renderedNodes: SegmentsUiNode[] = [];
  const collect = (node: SegmentsUiNode) => {
    renderedNodes.push(node);
    if (node.type === "group" && expandedKeys.has(node.key)) {
      node.children.forEach(collect);
    }
  };
  hierarchy.roots.forEach(collect);
  return renderedNodes;
}

// All segment nodes of the given group and its subgroups, as built (i.e., only the segments
// that match the active filter).
export function getSegmentNodesInGroup(groupNode: SegmentGroupUiNode): SegmentUiNode[] {
  return groupNode.children.flatMap((child) =>
    child.type === "segment" ? [child] : getSegmentNodesInGroup(child),
  );
}

// The number of segments in the group and its subgroups that the active filter hides. The total
// has to be passed, since the hierarchy only contains the shown segments.
export function getHiddenSegmentCount(
  hierarchy: SegmentsHierarchy,
  groupId: number,
  totalSegmentCountInGroup: number,
): number {
  if (!hierarchy.isFiltered) return 0;
  const groupNode = hierarchy.nodesByKey.get(getGroupUiNodeKey(groupId));
  const shownSegmentCount = groupNode?.type === "group" ? groupNode.segmentCount : 0;
  return totalSegmentCountInGroup - shownSegmentCount;
}

/*
 * Restricts the selected segments to the ones that the active filter shows, so that actions
 * on the selection (removing, moving, the multi-select context menu) never affect segments
 * the user can't see. Returns the given fields themselves if nothing is hidden.
 */
export type SelectedSegmentFields = Pick<
  SegmentSelection,
  "selectedSegmentIds" | "selectedSegments" | "selectedKeys" | "selectedGroupId"
>;
export function restrictSelectionToShownSegments(
  selection: SelectedSegmentFields,
  hierarchy: SegmentsHierarchy,
): SelectedSegmentFields {
  if (!hierarchy.isFiltered) return selection;
  const isShown = (segmentId: bigint) => hierarchy.nodesByKey.has(getSegmentUiNodeKey(segmentId));
  if (selection.selectedSegmentIds.every(isShown)) return selection;
  const selectedSegmentIds = selection.selectedSegmentIds.filter(isShown);
  const selectedKeys = selectedSegmentIds.map(getSegmentUiNodeKey);
  if (selection.selectedGroupId != null) {
    selectedKeys.push(getGroupUiNodeKey(selection.selectedGroupId));
  }
  return {
    selectedSegmentIds,
    selectedSegments: selection.selectedSegments.filter((segment) => isShown(segment.id)),
    selectedKeys,
    selectedGroupId: selection.selectedGroupId,
  };
}

/*
 * Returns the segment that should be selected after the given segments were removed from the
 * list: the first remaining segment below the removed ones, or otherwise the last remaining one
 * above the last removed one (which may lie between removed ones). Only segments that are currently rendered (i.e., not in a collapsed group) are
 * considered. Returns null if there is no such segment.
 */
export function findSegmentToSelectAfterRemoval(
  hierarchy: SegmentsHierarchy,
  removedSegmentIds: bigint[],
): SegmentUiNode | null {
  const removedIds = new Set(removedSegmentIds);
  const renderedSegments = getRenderedNodes(hierarchy).filter(
    (node): node is SegmentUiNode => node.type === "segment",
  );

  const isRemoved = (node: SegmentUiNode) => removedIds.has(node.segment.id);
  const lastRemovedIndex = renderedSegments.findLastIndex(isRemoved);
  if (lastRemovedIndex === -1) {
    return null;
  }
  return (
    renderedSegments.slice(lastRemovedIndex + 1).find((node) => !isRemoved(node)) ??
    renderedSegments.slice(0, lastRemovedIndex).findLast((node) => !isRemoved(node)) ??
    null
  );
}

/*
 * Builds the hierarchy for the segment list. The given "Filter and sort" settings decide the order of the
 * segments within each group (groups keep their own order) and which segments are shown.
 * While a filter is active, groups without any matching segment are left out, and the
 * count of each group only includes its matching segments.
 */
export function buildSegmentHierarchy(
  segments: SegmentMap | null | undefined,
  segmentGroups: SegmentGroup[],
  filterSort: ListFilterSort = DEFAULT_SEGMENT_LIST_FILTER_SORT,
  meshes: FilterContext["meshes"] = null,
): SegmentsHierarchy {
  const groupToSegmentsMap = segments != null ? createGroupToSegmentsMap(segments) : {};
  const matchesFilter = compileFilter(filterSort, SEGMENT_LIST_CONFIG, {
    groups: segmentGroups,
    meshes,
  });
  const sortSegments = compileSorter(filterSort.sort, SEGMENT_LIST_CONFIG);
  const nodesByKey = new Map<string, SegmentsUiNode>();
  const checkedKeys: string[] = [];
  const expandedKeys: string[] = [];

  const buildSegmentNode = (segment: Segment): SegmentUiNode => {
    const node: SegmentUiNode = {
      type: "segment",
      key: getSegmentUiNodeKey(segment.id),
      segment,
      isLeaf: true,
      title: "",
    };
    nodesByKey.set(node.key, node);
    if (segment.isVisible) {
      checkedKeys.push(node.key);
    }
    return node;
  };

  // Returns null for a group that is hidden by the active filter.
  const buildGroupNode = (group: SegmentGroup): SegmentGroupUiNode | null => {
    // The expansion state of hidden groups is kept, too. antd derives the keys it reports
    // via onExpand from this list, so a missing key would collapse the group in the store.
    if (group.isExpanded ?? true) {
      expandedKeys.push(getGroupUiNodeKey(group.groupId));
    }

    // Subgroups are sorted by id and appear before the segments.
    const childGroupNodes = sortBy(group.children, "groupId").flatMap(
      (childGroup) => buildGroupNode(childGroup) ?? [],
    );
    const groupSegments = groupToSegmentsMap[group.groupId] ?? [];
    const segmentNodes = sortSegments(
      matchesFilter != null ? groupSegments.filter(matchesFilter) : groupSegments,
    ).map(buildSegmentNode);

    const segmentCount = childGroupNodes.reduce(
      (sum, childGroup) => sum + childGroup.segmentCount,
      segmentNodes.length,
    );
    if (matchesFilter != null && segmentCount === 0 && group.groupId !== MISSING_GROUP_ID) {
      return null;
    }

    const node: SegmentGroupUiNode = {
      type: "group",
      key: getGroupUiNodeKey(group.groupId),
      group,
      children: [...childGroupNodes, ...segmentNodes],
      segmentCount,
      title: "",
    };
    nodesByKey.set(node.key, node);
    return node;
  };

  const rootGroup: SegmentGroup = {
    name: "Root",
    groupId: MISSING_GROUP_ID,
    children: segmentGroups,
    isExpanded: true,
  };
  // The root group is never hidden.
  const rootNode = buildGroupNode(rootGroup) as SegmentGroupUiNode;

  const flatNodes: SegmentsUiNode[] = [];
  const collectDepthFirst = (node: SegmentsUiNode) => {
    flatNodes.push(node);
    if (node.type === "group") {
      node.children.forEach(collectDepthFirst);
    }
  };
  collectDepthFirst(rootNode);

  return {
    roots: [rootNode],
    flatNodes,
    checkedKeys,
    expandedKeys,
    nodesByKey,
    isFiltered: matchesFilter != null,
    matchingSegmentCount: rootNode.segmentCount,
    totalSegmentCount: segments?.size() ?? 0,
  };
}

/*
 * Returns the ids of all segments between (and including) the two given segments,
 * in rendered order. Like the range selection in the skeleton tab, this only works
 * for segments within the same group. Otherwise, null is returned.
 */
export function getSegmentIdsInRange(
  hierarchy: SegmentsHierarchy,
  anchorSegmentId: bigint,
  targetSegmentId: bigint,
): bigint[] | null {
  const anchorNode = hierarchy.nodesByKey.get(getSegmentUiNodeKey(anchorSegmentId));
  const targetNode = hierarchy.nodesByKey.get(getSegmentUiNodeKey(targetSegmentId));
  if (anchorNode?.type !== "segment" || targetNode?.type !== "segment") {
    return null;
  }
  const groupId = getSegmentGroupId(anchorNode.segment);
  if (getSegmentGroupId(targetNode.segment) !== groupId) {
    return null;
  }
  const parentNode = hierarchy.nodesByKey.get(getGroupUiNodeKey(groupId));
  if (parentNode?.type !== "group") {
    return null;
  }

  const siblings = parentNode.children;
  const anchorIndex = siblings.indexOf(anchorNode);
  const targetIndex = siblings.indexOf(targetNode);
  if (anchorIndex < 0 || targetIndex < 0) {
    return null;
  }
  const [start, end] =
    anchorIndex < targetIndex ? [anchorIndex, targetIndex] : [targetIndex, anchorIndex];
  return siblings
    .slice(start, end + 1)
    .flatMap((sibling) => (sibling.type === "segment" ? [sibling.segment.id] : []));
}
