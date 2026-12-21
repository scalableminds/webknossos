import Icon, {
  ApartmentOutlined,
  ArrowLeftOutlined,
  ArrowRightOutlined,
  ArrowsAltOutlined,
  DeleteOutlined,
  DownloadOutlined,
  FolderAddOutlined,
  MenuOutlined,
  PlusOutlined,
  SearchOutlined,
  SwapOutlined,
  UploadOutlined,
  WarningOutlined,
} from "@ant-design/icons";
import ToggleOffIcon from "@images/icons/icon-toggle-off.svg?react";
import ToggleOnIcon from "@images/icons/icon-toggle-on.svg?react";
import { App, Divider, Dropdown, Flex, type MenuProps, Space } from "antd";
import { useWkSelector } from "libs/react_hooks";
import type { ModalApi } from "libs/with_modal_hoc";
import messages from "messages";
import { useDispatch } from "react-redux";
import {
  isAgglomerateTree,
  isAnnotationOwner,
  isConcurrentCollaborationMode,
  mayEditAnnotation,
} from "viewer/model/accessors/annotation_accessor";
import {
  areGeometriesTransformed,
  enforceSkeletonTracing,
} from "viewer/model/accessors/skeletontracing_accessor";
import {
  createTreeAction,
  deleteTreesAction,
  expandParentGroupsOfTreeAction,
  selectNextTreeAction,
  setActiveTreeAction,
  setActiveTreeGroupAction,
  setExpandedTreeGroupsByIdsAction,
  shuffleAllTreeColorsAction,
  toggleAllTreesAction,
  toggleInactiveTreesAction,
} from "viewer/model/actions/skeletontracing_actions";
import { handleDeleteTreeByUser } from "viewer/model/actions/skeletontracing_actions_with_effects";
import { setDropzoneModalVisibilityAction } from "viewer/model/actions/ui_actions";
import ButtonComponent from "viewer/view/components/button_component";
import { LayoutEvents, layoutEmitter } from "viewer/view/layouting/layout_persistence";
import {
  additionallyExpandGroup,
  createGroupToParentMap,
  MISSING_GROUP_ID,
} from "viewer/view/right_border_tabs/shared/tree_hierarchy_view_helpers";
import AdvancedSearchPopover from "../advanced_search_popover";
import { FilterSortButton } from "../shared/filter_sort/filter_sort_button";
import type { FilterSortState } from "../shared/filter_sort/list_filter_sort";
import {
  formatMatchingTreeCount,
  getNodeName,
  restrictToShownGroup,
  restrictToShownTrees,
  type SkeletonHierarchy,
  type SkeletonUiNode,
} from "./hierarchy";
import {
  checkAndConfirmDeletingInitialNode,
  type GroupOperations,
} from "./hooks/use_group_operations";
import type { SkeletonExport } from "./hooks/use_skeleton_export";
import type { TreeSelection } from "./hooks/use_tree_selection";
import { showAllSkeletonsLengthNotification } from "./measurements";
import { TREE_LIST_CONFIG } from "./tree_list_filter_sort";

export const skeletonTabId = "tree-list";

const getSkeletonTabElement = () => document.getElementById(skeletonTabId);

function showConfirmWarningModal(
  modal: ModalApi,
  title: string,
  content: string,
  onConfirm: () => void,
) {
  modal.confirm({
    title,
    content,
    okText: "Delete",
    okType: "danger",
    // Deliberate: the only caller is a bulk tree deletion, so focus the safe choice.
    autoFocusButton: "cancel",
    icon: <WarningOutlined />,
    onOk: onConfirm,
  });
}

type Props = {
  hierarchy: SkeletonHierarchy;
  selection: TreeSelection;
  groupOperations: GroupOperations;
  skeletonExport: SkeletonExport;
  filterSortState: FilterSortState;
};

export function SkeletonToolbar({
  hierarchy,
  selection,
  groupOperations,
  skeletonExport,
  filterSortState,
}: Props) {
  const dispatch = useDispatch();
  const { modal } = App.useApp();
  const allowUpdate = useWkSelector(mayEditAnnotation);
  const isConcurrentCollabMode = useWkSelector(isConcurrentCollaborationMode);
  const trees = useWkSelector((state) => enforceSkeletonTracing(state.annotation).trees);
  const treeGroups = useWkSelector((state) => enforceSkeletonTracing(state.annotation).treeGroups);
  const activeTreeId = useWkSelector((state) => state.localSkeletonState.activeTreeId);
  const activeGroupId = useWkSelector((state) => state.localSkeletonState.activeGroupId);
  const isSkeletonLayerTransformed = useWkSelector(areGeometriesTransformed);
  const isAnnotationLockedByUser = useWkSelector((state) => state.annotation.isLockedByOwner);
  const isOwner = useWkSelector(isAnnotationOwner);

  const isEditingDisabled = !allowUpdate || isConcurrentCollabMode;
  const isEditingDisabledMessage = isConcurrentCollabMode
    ? messages["tracing.skeleton_editing_disabled_in_live_collab"]
    : messages["tracing.read_only_mode_notification"](isAnnotationLockedByUser, isOwner);

  // Without a selection, the active tree is deleted.
  const treeIdsToDelete =
    selection.selectedTreeIds.length === 0 && activeTreeId != null
      ? [activeTreeId]
      : selection.selectedTreeIds;
  // Trees and groups that are hidden by the active filter are never deleted.
  const shownTreeIdsToDelete = restrictToShownTrees(treeIdsToDelete, hierarchy);
  const shownActiveGroupId = restrictToShownGroup(activeGroupId, hierarchy);
  const isSelectionHidden =
    (treeIdsToDelete.length > 0 || activeGroupId != null) &&
    shownTreeIdsToDelete.length === 0 &&
    shownActiveGroupId == null;

  // Used to keep the delete button enabled in concurrent collaboration
  // mode when the deletion is actually permitted (only agglomerate trees, i.e. proofreading).
  const isDeleteOnlyAffectingAgglomerateTrees = () => {
    return (
      shownTreeIdsToDelete.length > 0 &&
      shownTreeIdsToDelete.every((treeId) => isAgglomerateTree(trees.getNullable(treeId)))
    );
  };
  const isDeleteForbidden =
    !allowUpdate || (isConcurrentCollabMode && !isDeleteOnlyAffectingAgglomerateTrees());

  const expandParentGroupsOf = (node: SkeletonUiNode) => {
    if (node.type === "tree") {
      dispatch(expandParentGroupsOfTreeAction(node.tree));
    } else {
      const parentGroupId = createGroupToParentMap(treeGroups)[node.group.groupId];
      const expandedGroupIds = additionallyExpandGroup(treeGroups, parentGroupId, (id) => id);
      if (expandedGroupIds != null) {
        dispatch(setExpandedTreeGroupsByIdsAction(expandedGroupIds));
      }
    }
  };

  const onSearchSelect = (node: SkeletonUiNode) => {
    expandParentGroupsOf(node);
    if (node.type === "tree") {
      dispatch(setActiveTreeAction(node.tree.treeId));
    } else {
      dispatch(setActiveTreeGroupAction(node.group.groupId));
    }
  };

  const onSelectAllMatchingTrees = (matchingNodes: SkeletonUiNode[]) => {
    const treeIds = matchingNodes.flatMap((node) => {
      if (node.type !== "tree") {
        return [];
      }
      expandParentGroupsOf(node);
      return [node.tree.treeId];
    });
    // selectTrees also deselects the active group.
    selection.selectTrees(treeIds);
  };

  const onDeleteSelection = () => {
    if (shownTreeIdsToDelete.length > 1) {
      showConfirmWarningModal(
        modal,
        "Delete all selected trees?",
        messages["tracing.delete_multiple_trees"]({
          countOfTrees: shownTreeIdsToDelete.length,
        }),
        () => {
          checkAndConfirmDeletingInitialNode(modal, shownTreeIdsToDelete).then((isConfirmed) => {
            if (!isConfirmed) return;
            dispatch(deleteTreesAction(shownTreeIdsToDelete));
            selection.deselectAllTrees();
          });
        },
      );
    } else if (shownTreeIdsToDelete.length === 1) {
      handleDeleteTreeByUser(modal, shownTreeIdsToDelete[0]);
    }

    // If there is an active group, ask the user whether to delete it or not.
    if (shownActiveGroupId != null) {
      groupOperations.requestGroupDeletion(shownActiveGroupId);
    }
  };

  const actionsMenu: MenuProps = {
    items: [
      {
        key: "shuffleAllTreeColors",
        onClick: () => dispatch(shuffleAllTreeColorsAction()),
        title: "Shuffle All Tree Colors",
        disabled: isEditingDisabled,
        icon: <SwapOutlined />,
        label: "Shuffle All Tree Colors",
      },
      {
        key: "handleNmlDownload",
        onClick: () => skeletonExport.downloadNml(false),
        icon: <DownloadOutlined />,
        label: "Download Visible Trees NML",
        title: "Download Visible Trees as NML",
      },
      isSkeletonLayerTransformed
        ? {
            key: "handleNmlDownloadTransformed",
            onClick: () => skeletonExport.downloadNml(true),
            icon: <DownloadOutlined />,
            label: "Download Visible Trees NML (Transformed)",
            title: "The currently active transformation will be applied to each node.",
          }
        : null,
      {
        key: "handleCSVDownload",
        onClick: () => skeletonExport.downloadCsv(false),
        icon: <DownloadOutlined />,
        label: "Download Visible Trees CSV",
        title: "Download Visible Trees as CSV",
      },
      isSkeletonLayerTransformed
        ? {
            key: "handleCSVDownloadTransformed",
            onClick: () => skeletonExport.downloadCsv(true),
            icon: <DownloadOutlined />,
            label: "Download Visible Trees (Transformed) CSV",
            title: "The currently active transformation will be applied to each node.",
          }
        : null,
      {
        key: "importNml",
        onClick: () => dispatch(setDropzoneModalVisibilityAction(true)),
        title: "Import NML files",
        disabled: isEditingDisabled,
        icon: <UploadOutlined />,
        label: "Import NML",
      },
      {
        key: "measureAllSkeletons",
        onClick: showAllSkeletonsLengthNotification,
        title: "Measure Length of All Skeletons",
        icon: <ArrowsAltOutlined />,
        label: "Measure Length of All Skeletons",
      },
      { type: "divider" },
      {
        key: "showAbstractTree",
        onClick: () => layoutEmitter.emit(LayoutEvents.showAbstractTreeTab),
        title: "Show an abstract version of the active tree in a separate tab",
        icon: <ApartmentOutlined />,
        label: "Show Abstract Tree",
      },
    ],
  };

  // The buttons are grouped by what they do: creating and removing items, toggling
  // visibility, and stepping through the list. A narrow panel breaks the toolbar between
  // the groups first; each divider is glued to the last button of its group, so that a
  // group which has to wrap internally can never leave a divider alone on a line.
  const groupDivider = <Divider type="vertical" style={{ height: 20, marginInline: 2 }} />;

  return (
    // "Filter and sort" and the "more actions" dropdown are pinned to the end of the toolbar and
    // stay on its first line, so they keep their place no matter how often the groups in front of it wrap.
    <Flex className="skeleton-toolbar" align="flex-start" gap={4}>
      <Flex
        className="skeleton-toolbar-buttons"
        wrap
        align="center"
        gap={4}
        style={{ flex: "auto", minWidth: 0 }}
      >
        <Space wrap size={4} align="center">
          <AdvancedSearchPopover
            onSelect={onSearchSelect}
            data={hierarchy.flatNodes}
            getSearchText={getNodeName}
            targetId={skeletonTabId}
            onSelectAllMatches={onSelectAllMatchingTrees}
            hint={
              hierarchy.isFiltered
                ? `Only the ${formatMatchingTreeCount(hierarchy)} that match the filters are searched.`
                : undefined
            }
          >
            <ButtonComponent
              title="Open search via CTRL + Shift + F"
              icon={<SearchOutlined />}
              variant="text"
              color="default"
            />
          </AdvancedSearchPopover>
          <ButtonComponent
            onClick={() => dispatch(createTreeAction())}
            title={isEditingDisabled ? isEditingDisabledMessage : "Create new Tree (C)"}
            disabled={isEditingDisabled}
            icon={<PlusOutlined />}
            variant="text"
            color="default"
          />
          <ButtonComponent
            onClick={() => groupOperations.createGroup(MISSING_GROUP_ID)}
            title={isEditingDisabled ? isEditingDisabledMessage : "Create new Group"}
            disabled={isEditingDisabled}
            icon={<FolderAddOutlined />}
            variant="text"
            color="default"
          />
          <Space size={4} align="center">
            <ButtonComponent
              onClick={onDeleteSelection}
              title={
                isDeleteForbidden
                  ? isEditingDisabledMessage
                  : isSelectionHidden
                    ? "The selected trees or groups are hidden by the active filter."
                    : "Delete Selected Trees"
              }
              disabled={isDeleteForbidden || isSelectionHidden}
              icon={<DeleteOutlined />}
              variant="text"
              color="default"
            />
            {groupDivider}
          </Space>
        </Space>
        <Space wrap size={4} align="center">
          <ButtonComponent
            onClick={() => dispatch(toggleAllTreesAction())}
            title="Toggle Visibility of All Trees (1)"
            disabled={isEditingDisabled}
            icon={<Icon component={ToggleOnIcon} />}
            variant="text"
            color="default"
          />
          <Space size={4} align="center">
            <ButtonComponent
              onClick={() => dispatch(toggleInactiveTreesAction())}
              title="Toggle Visibility of Inactive Trees (2)"
              disabled={isEditingDisabled}
              icon={<Icon component={ToggleOffIcon} />}
              variant="text"
              color="default"
            />
            {groupDivider}
          </Space>
        </Space>
        <Space wrap size={4} align="center">
          <ButtonComponent
            onClick={() => dispatch(selectNextTreeAction(false))}
            title="Select previous tree"
            icon={<ArrowLeftOutlined />}
            variant="text"
            color="default"
          />
          <ButtonComponent
            onClick={() => dispatch(selectNextTreeAction(true))}
            title="Select next tree"
            icon={<ArrowRightOutlined />}
            variant="text"
            color="default"
          />
        </Space>
      </Flex>
      <FilterSortButton
        config={TREE_LIST_CONFIG}
        items={trees}
        groups={treeGroups}
        filterSortState={filterSortState}
        matchingCountLabel={formatMatchingTreeCount(hierarchy)}
        getPanelElement={getSkeletonTabElement}
      />
      <Dropdown menu={actionsMenu} trigger={["click"]}>
        <ButtonComponent
          icon={<MenuOutlined />}
          variant="text"
          color="default"
          title="More actions"
        />
      </Dropdown>
    </Flex>
  );
}
