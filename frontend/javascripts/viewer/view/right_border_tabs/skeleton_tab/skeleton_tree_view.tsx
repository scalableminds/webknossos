import type { Tree as AntdTree, GetRef, TreeProps } from "antd";
import { useEffectOnlyOnce, useWkSelector } from "libs/react_hooks";
import { type ReactElement, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useDispatch } from "react-redux";
import AutoSizer from "react-virtualized-auto-sizer";
import { mayEditAnnotation } from "viewer/model/accessors/annotation_accessor";
import { enforceSkeletonTracing } from "viewer/model/accessors/skeletontracing_accessor";
import {
  deselectActiveTreeAction,
  expandParentGroupsOfTreeAction,
  setExpandedTreeGroupsByIdsAction,
  toggleAllTreesAction,
  toggleTreeAction,
  toggleTreeGroupAction,
} from "viewer/model/actions/skeletontracing_actions";
import { useReduxActionListener } from "viewer/model/helpers/listener_helpers";
import {
  getExpandedGroups,
  getGroupByIdWithSubgroups,
  MISSING_GROUP_ID,
} from "viewer/view/right_border_tabs/shared/tree_hierarchy_view_helpers";
import { ResizableSplitPane } from "../resizable_split_pane";
import ScrollableVirtualizedTree from "../scrollable_virtualized_tree";
import { LIST_ROW_HEIGHT } from "../shared/list_row";
import { TreeSwitcherIcon } from "../shared/tree_switcher_icon";
import { useTreeContextMenu } from "../shared/use_tree_context_menu";
import { ContextMenuContainer } from "../sidebar_context_menu";
import {
  batchTreeActions,
  useGroupContextMenuBuilder,
  useTreeContextMenuBuilder,
} from "./context_menus";
import {
  type GroupUiNode,
  getGroupUiNodeKey,
  getShownTreesInGroup,
  getTreeUiNodeKey,
  isRootGroupNode,
  restrictToShownTrees,
  type SkeletonHierarchy,
  type SkeletonUiNode,
  type TreeUiNode,
} from "./hierarchy";
import type { GroupOperations } from "./hooks/use_group_operations";
import type { TreeSelection } from "./hooks/use_tree_selection";
import { GroupNodeTitle, TreeNodeTitle } from "./node_titles";
import { SelectionDetails } from "./selection_details";

const CONTEXT_MENU_CLASS = "tree-list-context-menu-overlay";

type Props = {
  hierarchy: SkeletonHierarchy;
  selection: TreeSelection;
  groupOperations: GroupOperations;
  // Shown instead of the list, e.g., when no tree matches the filters. The details panel stays,
  // so that editing the selected tree doesn't unmount it when the tree stops matching.
  emptyState?: ReactElement;
};

export function SkeletonTreeView({
  hierarchy,
  selection: fullSelection,
  groupOperations,
  emptyState,
}: Props) {
  // Actions on the selection only affect the shown trees. The details panel still shows the full
  // selection, e.g., the active tree even if the filter hides it.
  const { selectedTreeIds: fullSelectedTreeIds } = fullSelection;
  const selection = useMemo(
    () => ({
      ...fullSelection,
      selectedTreeIds: restrictToShownTrees(fullSelectedTreeIds, hierarchy),
    }),
    [fullSelection, fullSelectedTreeIds, hierarchy],
  );
  const dispatch = useDispatch();
  const allowUpdate = useWkSelector(mayEditAnnotation);
  const trees = useWkSelector((state) => enforceSkeletonTracing(state.annotation).trees);
  const treeGroups = useWkSelector((state) => enforceSkeletonTracing(state.annotation).treeGroups);
  const activeTreeId = useWkSelector((state) => state.localSkeletonState.activeTreeId);
  const activeGroupId = useWkSelector((state) => state.localSkeletonState.activeGroupId);

  const treeRef = useRef<GetRef<typeof AntdTree>>(null);
  const { contextMenuPosition, contextMenu, openContextMenu, hideContextMenu } =
    useTreeContextMenu(CONTEXT_MENU_CLASS);

  // At most one row is editable at a time. Owning the key here (instead of letting each
  // row keep its own state) lets the "Rename" context menu entry start an edit, and lets
  // drag & drop be suspended while one is running, so that selecting text in the input
  // doesn't start a drag.
  const [renamingNodeKey, setRenamingNodeKey] = useState<string | null>(null);
  const startRenaming = useCallback((nodeKey: string) => setRenamingNodeKey(nodeKey), []);
  const finishRenaming = useCallback(() => setRenamingNodeKey(null), []);

  const buildTreeContextMenu = useTreeContextMenuBuilder(selection, hideContextMenu, startRenaming);
  const buildGroupContextMenu = useGroupContextMenuBuilder(
    hierarchy,
    selection,
    groupOperations,
    hideContextMenu,
    startRenaming,
  );

  const onTreeNodeContextMenu = useCallback(
    (node: TreeUiNode, event: React.MouseEvent<HTMLElement>) =>
      openContextMenu(buildTreeContextMenu(node), event),
    [openContextMenu, buildTreeContextMenu],
  );

  const onGroupNodeContextMenu = useCallback(
    (node: GroupUiNode, event: React.MouseEvent<HTMLElement>) =>
      openContextMenu(buildGroupContextMenu(node), event),
    [openContextMenu, buildGroupContextMenu],
  );

  const scrollToActiveTree = useCallback(() => {
    if (activeTreeId != null && treeRef.current) {
      treeRef.current.scrollTo({ key: getTreeUiNodeKey(activeTreeId), align: "auto" });
    }
  }, [activeTreeId]);

  // biome-ignore lint/correctness/useExhaustiveDependencies: Only react to active tree changes; the other dependencies change too often.
  useEffect(() => {
    // Scroll to the active tree whenever it changes (it can be changed by
    // actions outside of this component, too). The selection itself follows
    // the active tree inside useTreeSelection.
    if (activeTreeId != null) {
      // The target element might not be rendered yet, which would mess with
      // calculating the offsets for scrolling. Hence, delay this a bit.
      setTimeout(scrollToActiveTree, 50);
      // Ensure the active tree is not hidden inside collapsed parent groups.
      const activeTree = trees.getNullable(activeTreeId);
      if (activeTree?.groupId != null) {
        dispatch(expandParentGroupsOfTreeAction(activeTree));
      }
    }
  }, [activeTreeId]);

  useEffect(() => {
    // Scroll to the active group if it changes.
    if (treeRef.current && activeGroupId != null) {
      treeRef.current.scrollTo({ key: getGroupUiNodeKey(activeGroupId), align: "auto" });
    }
  }, [activeGroupId]);

  // Scroll to the active tree once after mounting. A longer delay is needed here
  // to ensure the tree list has actually been rendered.
  useEffectOnlyOnce(() => {
    setTimeout(scrollToActiveTree, 900);
  });

  // Allow scrolling to the active tree even if it did not change.
  useReduxActionListener("FOCUS_TREE", scrollToActiveTree);

  const onExpand: TreeProps<SkeletonUiNode>["onExpand"] = (expandedKeys, info) => {
    const expandedGroupIds = new Set<number>();
    for (const key of expandedKeys as string[]) {
      const node = hierarchy.nodesByKey.get(key);
      if (node?.type === "group" && node.group.groupId !== MISSING_GROUP_ID) {
        expandedGroupIds.add(node.group.groupId);
      }
    }
    // Groups that are hidden by the filter are unknown to the tree component. Keep their state.
    for (const { groupId } of getExpandedGroups(treeGroups)) {
      if (!hierarchy.groupNodesById.has(groupId)) {
        expandedGroupIds.add(groupId);
      }
    }

    if (info.node.type === "group" && !info.expanded) {
      // When collapsing a group, also collapse all its subgroups.
      const collapsedGroup = info.node.group;
      for (const groupId of getGroupByIdWithSubgroups([collapsedGroup], collapsedGroup.groupId)) {
        expandedGroupIds.delete(groupId);
      }
    }
    dispatch(setExpandedTreeGroupsByIdsAction(expandedGroupIds));
  };

  const onCheck: TreeProps<SkeletonUiNode>["onCheck"] = (_checkedKeys, info) => {
    const { node } = info;
    if (node.type === "tree") {
      dispatch(toggleTreeAction(node.tree.treeId));
    } else if (hierarchy.isFiltered) {
      // While filtered, the checkbox reflects the shown trees only, so it only acts on those.
      const toggleActions = getShownTreesInGroup(node)
        .filter((tree) => tree.isVisible !== info.checked)
        .map((tree) => toggleTreeAction(tree.treeId));
      if (toggleActions.length > 0) {
        dispatch(batchTreeActions(toggleActions, "TOGGLE_TREE"));
      }
    } else if (node.group.groupId === MISSING_GROUP_ID) {
      dispatch(toggleAllTreesAction());
    } else {
      dispatch(toggleTreeGroupAction(node.group.groupId));
    }
  };

  const onSelectTreeNode = (node: TreeUiNode, event: MouseEvent) => {
    const selectedTreeId = node.tree.treeId;

    if (event.ctrlKey || event.metaKey) {
      if (selection.selectedTreeIds.length === fullSelectedTreeIds.length) {
        selection.multiSelectTree(selectedTreeId);
        return;
      }
      // The filter hides some of the selected trees. They are dropped, so that the multi-selection
      // only consists of shown trees.
      const shownSelectedTreeIds = selection.selectedTreeIds;
      const newSelectedTreeIds = shownSelectedTreeIds.includes(selectedTreeId)
        ? shownSelectedTreeIds.filter((treeId) => treeId !== selectedTreeId)
        : [...shownSelectedTreeIds, selectedTreeId];
      if (newSelectedTreeIds.length === 1) {
        // Like a regular click, a single selected tree becomes the active tree.
        selection.selectSingleTree(newSelectedTreeIds[0]);
      } else if (newSelectedTreeIds.length === 0) {
        // Nothing is selected anymore, so no tree may stay active either (the toolbar would
        // otherwise still delete it).
        selection.selectTrees([]);
        dispatch(deselectActiveTreeAction());
      } else {
        selection.selectTrees(newSelectedTreeIds);
      }
    } else if (
      event.shiftKey &&
      activeTreeId != null &&
      hierarchy.nodesByKey.has(getTreeUiNodeKey(activeTreeId))
    ) {
      // SHIFT click selects a whole range of trees. This only works for
      // trees within the same group/hierarchy level. If the filter hides the
      // active tree, there is no start of the range, so this is a regular click.
      const sourceTree = trees.getOrThrow(activeTreeId);
      const parentGroupNode = hierarchy.groupNodesById.get(sourceTree.groupId ?? MISSING_GROUP_ID);
      if (parentGroupNode == null) {
        return;
      }

      const siblings = parentGroupNode.children;
      const sourceIndex = siblings.findIndex(
        (sibling) => sibling.type === "tree" && sibling.tree.treeId === sourceTree.treeId,
      );
      const targetIndex = siblings.findIndex(
        (sibling) => sibling.type === "tree" && sibling.tree.treeId === selectedTreeId,
      );
      if (sourceIndex < 0 || targetIndex < 0) {
        return;
      }

      const [start, end] =
        sourceIndex < targetIndex ? [sourceIndex, targetIndex] : [targetIndex, sourceIndex];
      const treeIdsInRange = siblings
        .slice(start, end + 1)
        .filter((sibling) => sibling.type === "tree")
        .map((sibling) => sibling.tree.treeId);
      selection.selectTrees(treeIdsInRange);
    } else {
      // Regular click on a single tree without any multi-selection stuff.
      selection.selectSingleTree(selectedTreeId);
    }
  };

  const onSelect: TreeProps<SkeletonUiNode>["onSelect"] = (_selectedKeys, info) => {
    if (info.node.type === "tree") {
      onSelectTreeNode(info.node, info.nativeEvent as MouseEvent);
    } else {
      selection.selectGroup(info.node.group.groupId);
    }
  };

  const onDrop: TreeProps<SkeletonUiNode>["onDrop"] = (info) => {
    const { dragNode: draggedNode, node: dropTargetNode } = info;
    const targetGroupId =
      dropTargetNode.type === "group"
        ? dropTargetNode.group.groupId
        : (dropTargetNode.tree.groupId ?? MISSING_GROUP_ID);

    if (draggedNode.type === "tree") {
      // The whole multi-selection is only moved along when the dragged tree is
      // part of it. Dragging a tree outside the selection moves just that tree
      // (and never duplicates the dragged id within the selection).
      const treeIdsToMove =
        selection.selectedTreeIds.length > 1 &&
        selection.selectedTreeIds.includes(draggedNode.tree.treeId)
          ? selection.selectedTreeIds
          : [draggedNode.tree.treeId];
      groupOperations.moveTreesToGroup(treeIdsToMove, targetGroupId);
    } else {
      groupOperations.moveGroupToGroup(draggedNode.group.groupId, targetGroupId);
    }
  };

  const isNodeDraggable = (node: SkeletonUiNode): boolean =>
    allowUpdate && renamingNodeKey == null && !isRootGroupNode(node);

  // selectedKeys is mainly used for highlighting, i.e. blueish background color.
  const selectedKeys =
    activeGroupId != null
      ? [getGroupUiNodeKey(activeGroupId)]
      : selection.selectedTreeIds.map(getTreeUiNodeKey);

  return (
    <>
      <ContextMenuContainer
        hideContextMenu={hideContextMenu}
        contextMenuPosition={contextMenuPosition}
        menu={contextMenu}
        className={CONTEXT_MENU_CLASS}
      />
      <ResizableSplitPane
        firstChild={
          emptyState ?? (
            <AutoSizer>
              {({ height, width }) => (
                <div style={{ height, width }}>
                  <ScrollableVirtualizedTree<SkeletonUiNode>
                    treeData={hierarchy.roots}
                    height={height}
                    itemHeight={LIST_ROW_HEIGHT}
                    ref={treeRef}
                    className="list-tree"
                    titleRender={(node) =>
                      node.type === "tree" ? (
                        <TreeNodeTitle
                          node={node}
                          isActive={activeTreeId === node.tree.treeId}
                          isSelected={selection.selectedTreeIds.includes(node.tree.treeId)}
                          isExpanded={
                            selection.selectedTreeIds.length === 1 &&
                            selection.selectedTreeIds[0] === node.tree.treeId
                          }
                          isRenaming={renamingNodeKey === node.key}
                          onContextMenu={onTreeNodeContextMenu}
                          onStartRenaming={startRenaming}
                          onFinishRenaming={finishRenaming}
                        />
                      ) : (
                        <GroupNodeTitle
                          node={node}
                          isRenaming={renamingNodeKey === node.key}
                          onContextMenu={onGroupNodeContextMenu}
                          onStartRenaming={startRenaming}
                          onFinishRenaming={finishRenaming}
                        />
                      )
                    }
                    switcherIcon={({ expanded }) => <TreeSwitcherIcon expanded={expanded} />}
                    onSelect={onSelect}
                    onDrop={onDrop}
                    onCheck={onCheck}
                    onExpand={onExpand}
                    // @ts-expect-error nodeDraggable is typed with the base type DataNode, but the tree data uses its extension SkeletonUiNode
                    draggable={{ nodeDraggable: isNodeDraggable, icon: false }}
                    checkedKeys={hierarchy.checkedKeys}
                    expandedKeys={hierarchy.expandedKeys}
                    selectedKeys={selectedKeys}
                    style={{ marginLeft: -24 }} // hide switcherIcon for root group
                    autoExpandParent
                    checkable
                    blockNode
                    showLine
                    multiple
                    defaultExpandAll
                  />
                </div>
              )}
            </AutoSizer>
          )
        }
        secondChild={<SelectionDetails selectedTreeIds={fullSelectedTreeIds} />}
      />
    </>
  );
}
