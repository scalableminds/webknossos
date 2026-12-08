import { entries, getIsInIframe, keys } from "libs/utils";
/*
 * This file defines:
 *  - the main tabs which can be arranged in WK Core
 *  - the different layout types which specify which tabs exist in which layout and what their default arrangement is
 *  - a `determineLayout` function which decides which layout type has to be chosen
 */
import cloneDeep from "lodash-es/cloneDeep";
import memoize from "lodash-es/memoize";
import type { BorderTabType, ControlMode, ViewMode } from "viewer/constants";
import Constants, {
  BorderTabs,
  ControlModeEnum,
  FlightViews,
  FlightViewsToName,
  OrthoViews,
  OrthoViewsToName,
} from "viewer/constants";
import { Store } from "viewer/singletons";
import type {
  Border,
  GlobalConfig,
  ModelConfig,
  RowNode,
  RowOrTabsetNode,
  TabNode,
  TabsetNode,
} from "./flex_layout_types";

// Increment this number to invalidate old layoutConfigs in localStorage
export const currentLayoutVersion = 19;
const layoutHeaderHeight = 20;
const dummyExtent = 500;
export const show3DViewportInFlightMode = false;
const defaultSplitterSize = 1;
export const DEFAULT_LAYOUT_NAME = "Custom Layout";
// The border has two parts: The parts that contains the tabs via a sub-layout and the borderBar.
// The borderBar is (vertical) bar the the borders of the screen that contains a button for each tab of in the border to toggle.
// As we want a flexible layout in the border, we use only on tab containing a sub-layout that is more flexible.
// Additionally, we want to avoid the borderBar. As the borderBars width will be automatically calculated
// when it is set to 0, we use a value near value to make it almost not visible.
const borderBarSize = 1;
export const getGroundTruthLayoutRect = () => {
  const storeState = Store.getState();
  const mainContainer = document.querySelector(".ant-layout .ant-layout-has-sider");
  let width;
  let height;

  if (!mainContainer) {
    if (window.innerWidth) {
      width = window.innerWidth;
      height = window.innerHeight;
      height -= storeState.uiInformation.navbarHeight;
    } else {
      // use fallback values
      height = dummyExtent;
      width = dummyExtent;
    }
  } else {
    // @ts-expect-error
    height = mainContainer.offsetHeight;
    // @ts-expect-error
    width = mainContainer.offsetWidth;
  }

  // The -1s are a workaround, since otherwise scrollbars
  // would appear from time to time
  return {
    width: width - 1,
    height: height - 1,
  };
};

function Tab(
  name: string,
  id: string,
  component: string,
  enableRenderOnDemand: boolean = true,
  enableClose?: boolean,
): TabNode {
  return {
    type: "tab",
    name,
    component,
    id,
    enableRenderOnDemand,
    ...(enableClose != null ? { enableClose } : {}),
  };
}

function Tabset(children: Array<TabNode>, weight?: number): TabsetNode {
  weight = weight != null ? weight : 100;
  return {
    type: "tabset",
    weight,
    selected: 0,
    children,
  };
}

function Row(children: Array<RowOrTabsetNode>, weight?: number): RowNode {
  weight = weight != null ? weight : 100;
  return {
    type: "row",
    weight,
    children,
  };
}

export function getTabDescriptorForBorderTab(borderTab: BorderTabType): TabNode {
  const { name, id, enableRenderOnDemand = true, enableClose } = borderTab;
  return Tab(name, id, "border-tab", enableRenderOnDemand, enableClose);
}
const borderTabs: Record<keyof typeof BorderTabs, TabNode> = {};

entries(BorderTabs).forEach(([tabKey, borderTab]: [string, BorderTabType]) => {
  borderTabs[tabKey] = getTabDescriptorForBorderTab(borderTab);
});
const OrthoViewports = {} as Record<keyof typeof OrthoViews, TabNode>;
keys(OrthoViews).forEach((viewportId) => {
  const name = OrthoViewsToName[viewportId];
  OrthoViewports[viewportId] = Tab(name, viewportId, "viewport");
});
const FlightViewports = {} as Record<keyof typeof FlightViews, TabNode>;
keys(FlightViews).forEach((viewportId) => {
  const name = FlightViewsToName[viewportId];
  FlightViewports[viewportId] = Tab(name, viewportId, "viewport");
});
const globalLayoutSettings: GlobalConfig = {
  splitterSize: defaultSplitterSize,
  tabEnableRename: false,
  tabEnableClose: false,
  tabSetHeaderHeight: layoutHeaderHeight,
  tabSetTabStripHeight: layoutHeaderHeight,
};
const additionalHeaderHeightForBorderTabSets = 6;
const subLayoutGlobalSettings: GlobalConfig = {
  ...globalLayoutSettings,
  tabSetEnableDivide: false,
  tabSetHeaderHeight: layoutHeaderHeight + additionalHeaderHeightForBorderTabSets,
  tabSetTabStripHeight: layoutHeaderHeight + additionalHeaderHeightForBorderTabSets,
};

function buildTabsets(setsOfTabs: Array<Array<TabNode>>): Array<TabsetNode> {
  const tabsetWeight = 100 / setsOfTabs.length;
  const tabsets = setsOfTabs.map((tabs) => Tabset(tabs, tabsetWeight));
  return tabsets;
}

function buildBorder(
  side: "left" | "right",
  tabset: Array<TabNode>,
  width: number,
  isBorderOpen: boolean,
): Border {
  const buildTabset = Tabset(tabset, 100);
  const border: Border = {
    type: "border",
    location: side,
    id: `${side}-border`,
    barSize: borderBarSize,
    size: width,
    enableAutoHide: true,
    children: [
      {
        type: "tab",
        name: "container",
        id: `${side}-border-tab-container`,
        component: "sub",
        // @ts-expect-error ts-migrate(2322) FIXME: Type '{ type: "tab"; name: string; id: string; com... Remove this comment to see the full error message
        config: {
          model: {
            global: subLayoutGlobalSettings,
            layout: Row([buildTabset]),
            borders: [],
          },
        },
      },
    ],
  };

  if (isBorderOpen) {
    border.selected = 0;
  }

  return border;
}

function buildMainLayout(rowsOfSetOfTabs: Array<Array<Array<TabNode>>>): RowNode {
  const rowWeight = 100 / rowsOfSetOfTabs.length;
  const rows = rowsOfSetOfTabs.map((setsOfTabs) => {
    const tabsets = buildTabsets(setsOfTabs);
    return Row(tabsets, rowWeight);
  });
  const mainLayout = Row(rows);
  return mainLayout;
}

// @ts-expect-error ts-migrate(7006) FIXME: Parameter 'settings' implicitly has an 'any' type.
function buildLayout(settings, borders, mainLayout): ModelConfig {
  return {
    global: settings,
    borders,
    layout: mainLayout,
  };
}

// The left border can't be resized by the user (see hide_first_splitter_border). Its content fills
// this width minus the vertical scrollbar, if the OS renders a space-taking one.
// The right border uses the same width for symmetry in the default layout.
const sidebarWidth = 365;

const _getDefaultLayouts = () => {
  const isInIframe = getIsInIframe();
  const rightBorderWidth = isInIframe ? Constants.DEFAULT_BORDER_WIDTH_IN_IFRAME : sidebarWidth;
  const borderIsOpenByDefault = !isInIframe;
  const leftBorder = buildBorder(
    "left",
    [borderTabs.LayerSettingsTab, borderTabs.ControlsAndRenderingSettingsTab],
    sidebarWidth,
    borderIsOpenByDefault,
  );
  const rightBorderWithSkeleton = buildBorder(
    "right",
    [
      borderTabs.DatasetInfoTabView,
      borderTabs.SkeletonTabView,
      borderTabs.CommentTabView,
      borderTabs.SegmentsView,
      borderTabs.BoundingBoxTab,
      borderTabs.BookmarksTab,
      borderTabs.ConnectomeView,
    ],
    rightBorderWidth,
    borderIsOpenByDefault,
  );
  const rightBorderWithoutSkeleton = buildBorder(
    "right",
    [
      borderTabs.DatasetInfoTabView,
      borderTabs.BoundingBoxTab,
      borderTabs.SegmentsView,
      borderTabs.BookmarksTab,
      borderTabs.ConnectomeView,
    ],
    rightBorderWidth,
    borderIsOpenByDefault,
  );
  // Bookmarks belong to annotations, so the bookmarks tab is not shown in view mode.
  const rightBorderForViewMode = buildBorder(
    "right",
    [
      borderTabs.DatasetInfoTabView,
      borderTabs.BoundingBoxTab,
      borderTabs.SegmentsView,
      borderTabs.ConnectomeView,
    ],
    rightBorderWidth,
    borderIsOpenByDefault,
  );
  const OrthoMainLayout = buildMainLayout([
    [[OrthoViewports.PLANE_XY], [OrthoViewports.PLANE_XZ]],
    [[OrthoViewports.PLANE_YZ], [OrthoViewports.TDView]],
  ]);
  const OrthoMainLayout2d = buildMainLayout([
    [
      [
        OrthoViewports.PLANE_XY,
        OrthoViewports.PLANE_YZ,
        OrthoViewports.PLANE_XZ,
        OrthoViewports.TDView,
      ],
    ],
  ]);

  const buildOrthoLayout = (rightBorder: Border, is2D: boolean) =>
    buildLayout(
      globalLayoutSettings,
      [leftBorder, rightBorder],
      is2D ? OrthoMainLayout2d : OrthoMainLayout,
    );

  const OrthoLayout = buildOrthoLayout(rightBorderWithSkeleton, false);
  const OrthoLayoutView = buildOrthoLayout(rightBorderForViewMode, false);
  const VolumeTracingView = buildOrthoLayout(rightBorderWithoutSkeleton, false);
  const OrthoLayout2d = buildOrthoLayout(rightBorderWithSkeleton, true);
  const OrthoLayoutView2d = buildOrthoLayout(rightBorderForViewMode, true);
  const VolumeTracingView2d = buildOrthoLayout(rightBorderWithoutSkeleton, true);
  const eventual3DViewportForFlightMode = show3DViewportInFlightMode
    ? [[[OrthoViewports.TDView]]]
    : [];
  const FlightModeMainLayout = buildMainLayout([
    [[FlightViewports.flightViewport]],
    ...eventual3DViewportForFlightMode,
  ]);

  const buildFlightModeLayout = (rightBorder: Border) =>
    buildLayout(globalLayoutSettings, [leftBorder, rightBorder], FlightModeMainLayout);

  const FlightModeLayoutView = buildFlightModeLayout(rightBorderForViewMode);
  const FlightModeLayout = buildFlightModeLayout(rightBorderWithSkeleton);
  return {
    OrthoLayout,
    OrthoLayoutView,
    FlightModeLayoutView,
    VolumeTracingView,
    FlightModeLayout,
    OrthoLayout2d,
    OrthoLayoutView2d,
    VolumeTracingView2d,
  };
};

const getDefaultLayouts = memoize(_getDefaultLayouts);

// Marks the tabset that contains the given tab as maximized. Mutates the node in place.
function markTabsetAsMaximized(node: RowOrTabsetNode, tabId: string): boolean {
  if (node.type === "tabset") {
    if (node.children.some((tab) => tab.id === tabId)) {
      node.maximized = true;
      return true;
    }
    return false;
  }
  return node.children.some((child) => markTabsetAsMaximized(child, tabId));
}

// The layer registration landmark iframes always start with the default layout, independent of the
// layouts that the user stored, with the XY viewport maximized and both borders closed. Outside
// of an iframe, the default layout opens the borders. The user can restore the other viewports
// and open the left border as usual. The right border can't be opened in landmark iframes (see
// FlexLayoutWrapper.isBorderLocked).
export const getLayerRegistrationLandmarkIframeLayoutConfig = (layoutKey: Layout): ModelConfig => {
  const layout = cloneDeep(getDefaultLayouts()[layoutKey]);
  markTabsetAsMaximized(layout.layout, OrthoViews.PLANE_XY);
  for (const border of layout.borders) {
    border.selected = -1;
  }
  return layout;
};

export const resetDefaultLayouts = () => {
  // @ts-expect-error ts-migrate(2722) FIXME: Cannot invoke an object which is possibly 'undefin... Remove this comment to see the full error message
  getDefaultLayouts.cache.clear();
};
type Layout = keyof ReturnType<typeof _getDefaultLayouts>;
export const getCurrentDefaultLayoutConfig = () => {
  resetDefaultLayouts();
  const defaultLayouts = getDefaultLayouts();
  return {
    OrthoLayoutView: {
      [DEFAULT_LAYOUT_NAME]: defaultLayouts.OrthoLayoutView,
    },
    FlightModeLayoutView: {
      [DEFAULT_LAYOUT_NAME]: defaultLayouts.FlightModeLayoutView,
    },
    VolumeTracingView: {
      [DEFAULT_LAYOUT_NAME]: defaultLayouts.VolumeTracingView,
    },
    FlightModeLayout: {
      [DEFAULT_LAYOUT_NAME]: defaultLayouts.FlightModeLayout,
    },
    OrthoLayout: {
      [DEFAULT_LAYOUT_NAME]: defaultLayouts.OrthoLayout,
    },
    OrthoLayout2d: {
      [DEFAULT_LAYOUT_NAME]: defaultLayouts.OrthoLayout2d,
    },
    OrthoLayoutView2d: {
      [DEFAULT_LAYOUT_NAME]: defaultLayouts.OrthoLayoutView2d,
    },
    VolumeTracingView2d: {
      [DEFAULT_LAYOUT_NAME]: defaultLayouts.VolumeTracingView2d,
    },
    LastActiveLayouts: {
      OrthoLayoutView: DEFAULT_LAYOUT_NAME,
      FlightModeLayoutView: DEFAULT_LAYOUT_NAME,
      VolumeTracingView: DEFAULT_LAYOUT_NAME,
      FlightModeLayout: DEFAULT_LAYOUT_NAME,
      OrthoLayout: DEFAULT_LAYOUT_NAME,
      OrthoLayout2d: DEFAULT_LAYOUT_NAME,
      OrthoLayoutView2d: DEFAULT_LAYOUT_NAME,
      VolumeTracingView2d: DEFAULT_LAYOUT_NAME,
    },
  };
};
export function determineLayout(
  controlMode: ControlMode,
  viewMode: ViewMode,
  is2d: boolean,
): Layout {
  const isFlightMode = viewMode === Constants.MODE_FLIGHT;

  if (controlMode === ControlModeEnum.VIEW) {
    if (isFlightMode) {
      return "FlightModeLayoutView";
    } else {
      return is2d ? "OrthoLayoutView2d" : "OrthoLayoutView";
    }
  }

  if (!Constants.MODES_SKELETON.includes(viewMode)) {
    return is2d ? "VolumeTracingView2d" : "VolumeTracingView";
  }

  if (isFlightMode) {
    return "FlightModeLayout";
  } else {
    return is2d ? "OrthoLayout2d" : "OrthoLayout";
  }
}
export const mapLayoutKeysToLanguage = {
  OrthoLayoutView: "Orthogonal Mode - View Only",
  FlightModeLayoutView: "Flight Mode - View Only",
  VolumeTracingView: "Volume Mode",
  FlightModeLayout: "Flight Mode",
  OrthoLayout: "Orthogonal Mode",
  OrthoLayoutView2d: "Orthogonal Mode 2D - View Only",
  VolumeTracingView2d: "Volume Mode 2D",
  OrthoLayout2d: "Orthogonal Mode 2D",
};
export type LayoutKeys = Layout;
export default getDefaultLayouts;
