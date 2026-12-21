import { Tabs, type TabsProps } from "antd";
import { useMinScreenWidth } from "libs/react_hooks";
import { createContext, type ReactNode, useContext } from "react";
import { PortalTarget, RenderToPortal } from "viewer/view/layouting/portal_utils";

const toolbarId = "dashboard-TabBarExtraContent";
const IsActiveTab = createContext(false);

export function getActiveDashboardTab(
  items: NonNullable<TabsProps["items"]>,
  { tab, folderIdWithName }: Record<string, string | undefined>,
  lastTab: string | null | undefined,
) {
  const requestedTab = folderIdWithName != null ? "datasets" : tab;
  return (
    [requestedTab, lastTab].find((key) => items.some((item) => item.key === key)) ?? items[0].key
  );
}

// Ant keeps visited tabs mounted. Only the active one should populate the shared toolbar.
export function DashboardToolbar({ children }: { children: ReactNode }) {
  return useContext(IsActiveTab) ? (
    <RenderToPortal portalId={toolbarId}>{children}</RenderToPortal>
  ) : null;
}

function TabBarExtraContent() {
  return (
    <PortalTarget
      portalId={toolbarId}
      style={{
        flex: 1,
        display: "flex",
      }}
    />
  );
}

// The tabs render their toolbar (Refresh, Add Dataset, search, ...) into a portal. On wide screens,
// it sits next to the tabs. On narrow screens, it gets its own row below them: antd subtracts the
// extra content's width when deciding which tabs fit, so sharing the row would hide the tabs
// behind the "..." overflow menu, and the toolbar itself would overflow the page.
export function DashboardTabs({
  items,
  activeKey,
  onChange,
}: {
  items: NonNullable<TabsProps["items"]>;
  activeKey: string;
  onChange: (key: string) => void;
}) {
  const props = {
    activeKey,
    onChange,
    className:
      activeKey === "datasets" || activeKey === "annotations"
        ? "dashboard-tabs-fit-list"
        : undefined,
    items: items.map((item) => ({
      ...item,
      children: (
        <IsActiveTab.Provider value={activeKey === item.key}>{item.children}</IsActiveTab.Provider>
      ),
    })),
  };
  // Must be correct on the first render: switching the layout afterwards would move the toolbar's
  // portal target and blur the autofocused search input.
  const isWideScreen = useMinScreenWidth("lg");
  if (isWideScreen) {
    return <Tabs {...props} tabBarExtraContent={<TabBarExtraContent />} />;
  }
  return (
    <Tabs
      {...props}
      renderTabBar={(tabBarProps, DefaultTabBar) => (
        <>
          <DefaultTabBar {...tabBarProps} />
          <div style={{ marginBottom: 16 }}>
            <TabBarExtraContent />
          </div>
        </>
      )}
    />
  );
}
