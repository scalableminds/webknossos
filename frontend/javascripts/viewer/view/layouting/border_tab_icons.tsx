import Icon from "@ant-design/icons";
import AbstractTreeIcon from "@images/icons/icon-abstract-tree.svg?react";
import BarChartIcon from "@images/icons/icon-bar-chart.svg?react";
import BookmarkIcon from "@images/icons/icon-bookmark.svg?react";
import BoundingBoxToolIcon from "@images/icons/icon-bounding-box.svg?react";
import CommentIcon from "@images/icons/icon-comment.svg?react";
import ConnectomeIcon from "@images/icons/icon-connectome.svg?react";
import InfoIcon from "@images/icons/icon-info.svg?react";
import SegmentIcon from "@images/icons/icon-segment.svg?react";
import SkeletonToolIcon from "@images/icons/icon-skeleton.svg?react";
import type React from "react";

// Icons of the border tabs, shown in the tabs of the right sidebar.
// The skeleton and bounding box icons are the ones of the respective tools in the toolbar. The segments icon is
// the one of the "create a new segment id" button (without the plus). The info, comment and bookmark icons are
// taken from lucide.dev (ISC license), the bar chart icon from @ant-design/icons (MIT license).
// The documentation shows the same icons next to the tab names (see docs/ui/ui_elements.yml). Keep both in sync.
const borderTabIcons: Record<string, React.ReactNode> = {
  DatasetInfoTabView: <Icon component={InfoIcon} />,
  CommentTabView: <Icon component={CommentIcon} />,
  SegmentsView: <Icon component={SegmentIcon} />,
  SkeletonTabView: <Icon component={SkeletonToolIcon} />,
  AbstractTreeTab: <Icon component={AbstractTreeIcon} />,
  SegmentStatisticsTab: <Icon component={BarChartIcon} />,
  BoundingBoxTab: <Icon component={BoundingBoxToolIcon} />,
  BookmarksTab: <Icon component={BookmarkIcon} />,
  ConnectomeView: <Icon component={ConnectomeIcon} />,
};

export function getIconForBorderTab(tabId: string): React.ReactNode | undefined {
  return borderTabIcons[tabId];
}
