import { DownOutlined, FilterOutlined, UpOutlined } from "@ant-design/icons";
import { Badge, Popover, theme } from "antd";
import { useWkSelector } from "libs/react_hooks";
import { useState } from "react";
import { getVisibleSegments } from "viewer/model/accessors/volumetracing_accessor";
import ButtonComponent from "viewer/view/components/button_component";
import type { SegmentsHierarchy } from "../hierarchy";
import type { SegmentListFilterSortState } from "../hooks/use_segment_list_filter_sort";
import {
  describeSegmentListFilterSort,
  getActiveFilterCount,
  isDefaultSort,
} from "../segment_list_filter_sort";
import { FilterSortOverlay } from "./filter_sort_overlay";
import { SortDirectionIcon } from "./sort_direction_icon";

// The overlay spans the panel, minus this margin on each side.
const OVERLAY_SIDE_MARGIN = 8;
const MIN_OVERLAY_WIDTH = 300;

type Props = {
  hierarchy: SegmentsHierarchy;
  filterSortState: SegmentListFilterSortState;
  // The element whose width the overlay spans (the segments tab).
  getPanelElement: () => HTMLElement | null;
};

/*
 * The "Filter and sort" button of the segment list toolbar. Closed, it only hints at what is
 * active: the number of filters and, if the order differs from the default, a sort icon. Its
 * tooltip spells everything out. A click opens the overlay with all settings.
 */
export function FilterSortButton({ hierarchy, filterSortState, getPanelElement }: Props) {
  const { token } = theme.useToken();
  const [isOpen, setIsOpen] = useState(false);
  const [overlayWidth, setOverlayWidth] = useState(MIN_OVERLAY_WIDTH);
  const segmentGroups = useWkSelector((state) => getVisibleSegments(state).segmentGroups);
  const { filterSort } = filterSortState;

  const filterCount = getActiveFilterCount(filterSort);
  const isSorted = !isDefaultSort(filterSort.sort);
  const isActive = filterCount > 0 || isSorted;
  const description = describeSegmentListFilterSort(filterSort, segmentGroups);

  const onOpenChange = (open: boolean) => {
    if (open) {
      const panelWidth = getPanelElement()?.getBoundingClientRect().width ?? 0;
      setOverlayWidth(Math.max(MIN_OVERLAY_WIDTH, panelWidth - 2 * OVERLAY_SIDE_MARGIN));
    }
    setIsOpen(open);
  };

  return (
    <Popover
      open={isOpen}
      onOpenChange={onOpenChange}
      trigger="click"
      placement="bottomRight"
      arrow={false}
      destroyOnHidden
      content={<FilterSortOverlay hierarchy={hierarchy} filterSortState={filterSortState} />}
      styles={{ root: { width: overlayWidth } }}
    >
      <ButtonComponent
        size="small"
        title={description}
        aria-label={isActive ? `Filter and sort: ${description}` : description}
        aria-expanded={isOpen}
        color={isActive || isOpen ? "primary" : "default"}
        variant="outlined"
        style={{
          gap: token.marginXXS,
          background: isOpen ? token.colorPrimaryBg : undefined,
        }}
      >
        <FilterOutlined />
        {filterCount > 0 ? (
          <Badge count={filterCount} size="small" color={token.colorPrimary} />
        ) : null}
        {isSorted ? <SortDirectionIcon direction={filterSort.sort.direction} /> : null}
        {isOpen ? (
          <UpOutlined style={{ fontSize: token.fontSizeIcon }} />
        ) : (
          <DownOutlined style={{ fontSize: token.fontSizeIcon }} />
        )}
      </ButtonComponent>
    </Popover>
  );
}
