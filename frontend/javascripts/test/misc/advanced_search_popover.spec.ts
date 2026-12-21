// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import AdvancedSearchPopover from "viewer/view/right_border_tabs/advanced_search_popover";
import { expect, it, vi } from "vitest";

vi.unmock("antd");
vi.mock("libs/shortcut_component", () => ({ default: () => null }));

it("cycles through matching items and excludes groups from bulk selection", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
  const container = document.createElement("div");
  container.id = "search-tab";
  document.body.appendChild(container);
  const root = createRoot(container);
  const onSelect = vi.fn();
  const onSelectAllMatches = vi.fn();
  const data = [
    { name: "Alpha" },
    { name: "AL", type: "Group" },
    { name: "alpine" },
    { name: "other" },
  ];
  const children = createElement("button", { type: "button" });
  const render = (items: typeof data) =>
    act(() => {
      root.render(
        createElement(AdvancedSearchPopover<(typeof data)[number]>, {
          targetId: container.id,
          data: items,
          getSearchText: (item) => item.name,
          onSelect,
          onSelectAllMatches,
          children,
        }),
      );
    });
  try {
    await render(data);
    await act(() => container.querySelector("button")!.click());
    const input = document.querySelector("input")!;
    await act(() => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, "al");
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    const enter = (shiftKey = false) =>
      act(() => {
        for (const event of ["keydown", "keyup"]) {
          input.dispatchEvent(new KeyboardEvent(event, { key: "Enter", bubbles: true, shiftKey }));
        }
      });
    await enter(true);
    expect(onSelect).toHaveBeenLastCalledWith(data[2]);
    await enter();
    expect(onSelect).toHaveBeenLastCalledWith(data[0]);
    await act(() => document.querySelector<HTMLElement>(".anticon-check-square")!.click());
    expect(onSelectAllMatches).toHaveBeenCalledWith([data[0], data[2]]);
    await enter(true);
    await render(data.slice(0, 2));
    await enter();
    expect(onSelect).toHaveBeenLastCalledWith(data[0]);
  } finally {
    await act(() => root.unmount());
    container.remove();
    vi.unstubAllGlobals();
  }
});
