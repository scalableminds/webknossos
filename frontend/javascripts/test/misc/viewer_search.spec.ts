// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import AdvancedSearchPopover from "viewer/view/right_border_tabs/advanced_search_popover";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

vi.unmock("antd");
vi.mock("libs/shortcut_component", () => ({ default: () => null }));
vi.hoisted(() => {
  globalThis.ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
});

const data = [{ name: "Match 1" }, { name: "Match 2", type: "group" }, { name: "Match 3" }];
let container: HTMLDivElement;
let root: Root;
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});
afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

async function search(onSelectAllMatches?: (items: typeof data) => void) {
  const onSelect = vi.fn();
  const render = async (items: typeof data) =>
    act(async () =>
      root.render(
        createElement(AdvancedSearchPopover<(typeof data)[number]>, {
          data: items,
          getSearchText: (item) => item.name,
          onSelect,
          onSelectAllMatches,
        }),
      ),
    );
  await render(data);
  await act(async () => container.querySelector("button")?.click());
  const input = document.querySelector("input");
  if (!input) throw new Error("Missing search input");
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(input, "MATCH");
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
  const enter = async (shiftKey: boolean) =>
    act(async () => {
      for (const type of ["keydown", "keyup"])
        input.dispatchEvent(new KeyboardEvent(type, { bubbles: true, key: "Enter", shiftKey }));
    });
  return { enter, onSelect, render };
}

it("starts reverse navigation at the last match and wraps both ways", async () => {
  const { enter, onSelect } = await search();
  expect(document.querySelector('[aria-label="Select all matches"]')).toBeNull();
  await enter(true);
  expect(onSelect).toHaveBeenLastCalledWith(data[2]);
  await enter(false);
  expect(onSelect).toHaveBeenLastCalledWith(data[0]);
  await enter(true);
  expect(onSelect).toHaveBeenLastCalledWith(data[2]);
});

it("visits groups individually but excludes them from Select All", async () => {
  const selectAll = vi.fn();
  const { enter, onSelect } = await search(selectAll);
  await enter(false);
  await enter(false);
  expect(onSelect).toHaveBeenLastCalledWith(data[1]);
  await act(async () =>
    document.querySelector<HTMLButtonElement>('[aria-label="Select all matches"]')?.click(),
  );
  expect(selectAll).toHaveBeenCalledWith([data[0], data[2]]);
});

it("keeps navigating when matches disappear while the search is open", async () => {
  const { enter, onSelect, render } = await search();
  await enter(true);
  expect(onSelect).toHaveBeenLastCalledWith(data[2]);
  await render(data.slice(0, 2));
  await enter(false);
  expect(onSelect).toHaveBeenLastCalledWith(data[0]);
});
