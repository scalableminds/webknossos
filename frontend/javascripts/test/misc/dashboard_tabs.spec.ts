// @vitest-environment jsdom
import { DashboardTabs, DashboardToolbar, getActiveDashboardTab } from "dashboard/dashboard_tabs";
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";

vi.unmock("antd");
const isWideScreen = vi.hoisted(() => vi.fn());
vi.mock("libs/react_hooks", () => ({ useMinScreenWidth: isWideScreen }));
vi.hoisted(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
});

const items = ["datasets", "annotations", "tasks"].map((key) => ({
  key,
  label: key,
  children: createElement(DashboardToolbar, null, createElement("input", { defaultValue: key })),
}));

it("prefers explicit dashboard and folder routes over the saved tab", () => {
  expect(getActiveDashboardTab(items, { tab: "tasks" }, "annotations")).toBe("tasks");
  expect(getActiveDashboardTab(items, { folderIdWithName: "folder" }, "tasks")).toBe("datasets");
});

it("falls back to a visible tab for disabled publications and other users' dashboards", () => {
  expect(getActiveDashboardTab(items, { tab: "publications" }, "tasks")).toBe("tasks");
  expect(getActiveDashboardTab(items, { tab: "unknown" }, "publications")).toBe("datasets");
  expect(getActiveDashboardTab(items.slice(1), {}, "datasets")).toBe("annotations");
});

it.each([true, false])(
  "keeps focus and shows only the active toolbar (wide screen %s)",
  async (wide) => {
    isWideScreen.mockReturnValue(wide);
    const container = document.createElement("div");
    document.body.appendChild(container);
    const root = createRoot(container);
    const render = async (activeKey: string) => {
      await act(async () =>
        root.render(createElement(DashboardTabs, { items, activeKey, onChange: vi.fn() })),
      );
    };
    try {
      await render("datasets");
      const input = container.querySelector("input");
      expect(input?.value).toBe("datasets");
      input?.focus();
      const onBlur = vi.fn();
      input?.addEventListener("blur", onBlur);
      await render("datasets");
      expect(onBlur).not.toHaveBeenCalled();
      expect(document.activeElement === input).toBe(true);
      await render("tasks");
      expect(Array.from(container.querySelectorAll("input"), (el) => el.value)).toEqual(["tasks"]);
    } finally {
      await act(async () => root.unmount());
      container.remove();
    }
  },
);
