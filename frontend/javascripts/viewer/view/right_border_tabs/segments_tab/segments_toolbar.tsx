import {
  FolderAddOutlined,
  LoadingOutlined,
  PlusOutlined,
  SearchOutlined,
  SettingOutlined,
} from "@ant-design/icons";
import { Flex, Popover, Space } from "antd";
import { useWkSelector } from "libs/react_hooks";
import { useState } from "react";
import { getVisibleSegments } from "viewer/model/accessors/volumetracing_accessor";
import ButtonComponent from "viewer/view/components/button_component";
import AdvancedSearchPopover from "../advanced_search_popover";
import { FilterSortButton } from "../shared/filter_sort/filter_sort_button";
import type { FilterSortState } from "../shared/filter_sort/list_filter_sort";
import { MISSING_GROUP_ID } from "../shared/tree_hierarchy_view_helpers";
import {
  formatMatchingSegmentCount,
  getUiNodeName,
  type SegmentsHierarchy,
  type SegmentsUiNode,
} from "./hierarchy";
import type { MeshFiles } from "./hooks/use_mesh_files";
import type { SegmentGroupOperations } from "./hooks/use_segment_group_operations";
import type { SegmentSelection } from "./hooks/use_segment_selection";
import { MeshSettingsPopover } from "./mesh_settings_popover";
import { PrecomputeMeshesPopover } from "./precompute_meshes_popover";
import { SEGMENT_LIST_CONFIG } from "./segment_list_filter_sort";
import { mayEditVisibleSegmentation } from "./segments_view_helper";

export const segmentsTabId = "segment-list";

type Props = {
  hierarchy: SegmentsHierarchy;
  selection: SegmentSelection;
  groupOperations: SegmentGroupOperations;
  meshFiles: MeshFiles;
  filterSortState: FilterSortState;
};

const getSegmentsTabElement = () => document.getElementById(segmentsTabId);

export function SegmentsToolbar({
  hierarchy,
  selection,
  groupOperations,
  meshFiles,
  filterSortState,
}: Props) {
  const allowUpdate = useWkSelector(mayEditVisibleSegmentation);
  const segments = useWkSelector((state) => getVisibleSegments(state).segments);
  const segmentGroups = useWkSelector((state) => getVisibleSegments(state).segmentGroups);
  const [isMeshPrecomputeRunning, setIsMeshPrecomputeRunning] = useState(false);

  const onSearchSelect = (node: SegmentsUiNode) => {
    groupOperations.expandParentsOfNode(node);
    if (node.type === "segment") {
      selection.selectSegmentAndJumpToPosition(node.segment);
    } else {
      selection.focusSelection([], node.group.groupId);
    }
  };

  const onSelectAllMatches = (matchingNodes: SegmentsUiNode[]) => {
    const matchingSegmentIds = matchingNodes.flatMap((node) => {
      if (node.type !== "segment") {
        return [];
      }
      groupOperations.expandParentsOfNode(node);
      return [node.segment.id];
    });
    selection.focusSelection(matchingSegmentIds, null);
  };

  return (
    <Flex justify="space-between" align="center" gap="small">
      <Space>
        <AdvancedSearchPopover
          onSelect={onSearchSelect}
          data={hierarchy.flatNodes}
          searchKey={getUiNodeName}
          provideShortcut
          targetId={segmentsTabId}
          onSelectAllMatches={onSelectAllMatches}
          hint={
            hierarchy.isFiltered
              ? `Only the ${formatMatchingSegmentCount(hierarchy)} that match the filters are searched.`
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
          onClick={() => groupOperations.createGroup(MISSING_GROUP_ID)}
          title={!allowUpdate ? "Cannot create group in read-only mode" : "Create new Group"}
          disabled={!allowUpdate}
          icon={<FolderAddOutlined />}
          variant="text"
          color="default"
        />
        <Popover
          content={<PrecomputeMeshesPopover onActiveJobChange={setIsMeshPrecomputeRunning} />}
          trigger="click"
          placement="bottom"
        >
          <ButtonComponent
            title="Add a precomputed mesh file"
            icon={isMeshPrecomputeRunning ? <LoadingOutlined spin /> : <PlusOutlined />}
            variant="text"
            color="default"
          />
        </Popover>
        <Popover
          content={<MeshSettingsPopover meshFiles={meshFiles} />}
          trigger="click"
          placement="bottom"
        >
          <ButtonComponent
            title="Configure mesh computation"
            icon={<SettingOutlined />}
            variant="text"
            color="default"
          />
        </Popover>
      </Space>
      <FilterSortButton
        config={SEGMENT_LIST_CONFIG}
        items={segments}
        groups={segmentGroups}
        filterSortState={filterSortState}
        matchingCountLabel={formatMatchingSegmentCount(hierarchy)}
        getPanelElement={getSegmentsTabElement}
      />
    </Flex>
  );
}
