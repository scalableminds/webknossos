import Icon, { BarChartOutlined } from "@ant-design/icons";
import BoundingBoxToolIcon from "@images/icons/icon-bounding-box.svg?react";
import SegmentIcon from "@images/icons/icon-segment.svg?react";
import SkeletonToolIcon from "@images/icons/icon-skeleton.svg?react";
import type React from "react";

// Icons of the border tabs, shown in the tabs of the right sidebar.
// The skeleton and bounding box icons are the ones of the respective tools in the toolbar. The segments icon is
// the one of the "create a new segment id" button (without the plus). The other icons are taken from lucide.dev
// (ISC license).
function OutlineIcon({ children }: { children: React.ReactNode }) {
  return (
    <svg
      width="1em"
      height="1em"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.75"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      {children}
    </svg>
  );
}

const InfoIcon = () => (
  <OutlineIcon>
    <circle cx="12" cy="12" r="10" />
    <path d="M12 16v-4" />
    <path d="M12 8h.01" />
  </OutlineIcon>
);

const CommentIcon = () => (
  <OutlineIcon>
    <path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z" />
  </OutlineIcon>
);

const BookmarkIcon = () => (
  <OutlineIcon>
    <path d="m19 21-7-4-7 4V5a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2v16z" />
  </OutlineIcon>
);

// A tree with filled nodes (the abstract tree tab).
const AbstractTreeIcon = () => (
  <OutlineIcon>
    <path d="M12 6v5" />
    <path d="M5 11h14" />
    <path d="M5 11v6" />
    <path d="M12 11v6" />
    <path d="M19 11v6" />
    <rect x="9.5" y="2" width="5" height="5" rx="1" fill="currentColor" stroke="none" />
    <rect x="2.5" y="16.5" width="5" height="5" rx="1" fill="currentColor" stroke="none" />
    <rect x="9.5" y="16.5" width="5" height="5" rx="1" fill="currentColor" stroke="none" />
    <rect x="16.5" y="16.5" width="5" height="5" rx="1" fill="currentColor" stroke="none" />
  </OutlineIcon>
);

// An irregular graph with cycles (the connectome tab), so that it is clearly distinct from the trees.
const CONNECTOME_NODES: Array<[number, number]> = [
  [4, 4],
  [14, 3],
  [21, 9],
  [9, 11],
  [3, 17],
  [12, 20],
  [20, 18],
];
const CONNECTOME_EDGES: Array<[number, number]> = [
  [3, 0],
  [3, 1],
  [3, 4],
  [3, 5],
  [0, 1],
  [1, 2],
  [2, 6],
  [5, 6],
];
const ConnectomeIcon = () => (
  <OutlineIcon>
    {CONNECTOME_EDGES.map(([from, to]) => (
      <path
        key={`${from}-${to}`}
        d={`M${CONNECTOME_NODES[from].join(" ")}L${CONNECTOME_NODES[to].join(" ")}`}
      />
    ))}
    {CONNECTOME_NODES.map(([x, y]) => (
      <circle key={`${x}-${y}`} cx={x} cy={y} r="2.25" fill="currentColor" stroke="none" />
    ))}
  </OutlineIcon>
);

const borderTabIcons: Record<string, React.ReactNode> = {
  DatasetInfoTabView: <InfoIcon />,
  CommentTabView: <CommentIcon />,
  SegmentsView: <Icon component={SegmentIcon} />,
  SkeletonTabView: <Icon component={SkeletonToolIcon} />,
  AbstractTreeTab: <AbstractTreeIcon />,
  SegmentStatisticsTab: <BarChartOutlined />,
  BoundingBoxTab: <Icon component={BoundingBoxToolIcon} />,
  BookmarksTab: <BookmarkIcon />,
  ConnectomeView: <ConnectomeIcon />,
};

export function getIconForBorderTab(tabId: string): React.ReactNode | undefined {
  return borderTabIcons[tabId];
}
