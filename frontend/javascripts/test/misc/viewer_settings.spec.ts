// @vitest-environment jsdom

import { settings } from "messages";
import { act, createElement, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import Constants from "viewer/constants";
import {
  updateDatasetSettingAction,
  updateUserSettingAction,
} from "viewer/model/actions/settings_actions";
import ControlsAndRenderingSettingsTab from "viewer/view/left_border_tabs/controls_and_rendering_settings_tab";
import { expect, it, onTestFinished, vi } from "vitest";

vi.unmock("antd");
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
  vi.stubGlobal("matchMedia", () => ({
    matches: false,
    addListener() {},
    removeListener() {},
    addEventListener() {},
    removeEventListener() {},
  }));
});
const dispatch = vi.fn();
const clearCache = vi.fn();
const reloadBuckets = vi.fn();
const state = {
  activeUser: null as object | null,
  temporaryConfiguration: { viewMode: Constants.MODE_PLANE_TRACING },
  dataset: { dataSource: { scale: { unit: "nanometer" } } },
  datasetConfiguration: {
    layers: { a: {}, b: {} },
    loadingStrategy: "PROGRESSIVE_QUALITY",
    renderMissingDataBlack: false,
  },
  userConfiguration: { moveValue: 20, moveValue3d: 90, gpuMemoryFactor: 6 },
  flycam: { zoomStep: 1 },
};
vi.mock("libs/react_hooks", () => ({
  useWkSelector: (selector: (s: typeof state) => unknown) => selector(state),
}));
vi.mock("react-redux", () => ({ useDispatch: () => dispatch }));
vi.mock("viewer/store", () => ({ default: { getState: () => state } }));
vi.mock("viewer/default_state", () => ({
  default: { userConfiguration: {}, flycam: { zoomStep: 1 } },
}));
vi.mock("viewer/model/accessors/flycam_accessor", () => ({
  getValidZoomRangeForUser: () => [1, 10],
}));
vi.mock("viewer/singletons", () => ({
  api: { data: { reloadBuckets: (layer: string) => reloadBuckets(layer) } },
}));
vi.mock("admin/rest_api", () => ({ clearCache: (...args: unknown[]) => clearCache(...args) }));
vi.mock("libs/toast", () => ({ default: { info: vi.fn(), success: vi.fn(), warning: vi.fn() } }));
vi.mock("components/fast_tooltip", () => ({
  default: ({ children }: { children: ReactNode }) => children,
}));
vi.mock("components/pricing_enforcers", () => ({ PricingEnforcedSwitchSetting: () => null }));
vi.mock("viewer/view/left_border_tabs/components/log_slider_setting", () => ({
  LogSliderSetting: () => null,
}));
vi.mock("viewer/view/left_border_tabs/components/number_slider_setting", () => ({
  default: ({ value, onChange }: { value: number; onChange: (v: number) => void }) =>
    createElement("button", { type: "button", onClick: () => onChange(value + 10) }, value),
}));

const container = document.createElement("div");
function mount(loggedIn = false) {
  state.activeUser = loggedIn ? {} : null;
  state.temporaryConfiguration.viewMode = Constants.MODE_PLANE_TRACING;
  document.body.appendChild(container);
  const root = createRoot(container);
  const render = () => act(() => root.render(createElement(ControlsAndRenderingSettingsTab)));
  onTestFinished(() => {
    act(() => root.unmount());
    container.remove();
    vi.clearAllMocks();
  });
  render();
  return render;
}
function row(label: string | undefined) {
  const el = Array.from(container.querySelectorAll("label")).find((el) => el.textContent === label);
  if (!el?.parentElement?.parentElement) throw new Error(`Missing setting ${label}`);
  return el.parentElement.parentElement;
}

it("routes movement to the current mode after a mode switch", () => {
  const render = mount();
  const click = (n: number) =>
    act(() =>
      Array.from(container.querySelectorAll("button"))
        .find((el) => el.textContent === String(n))!
        .click(),
    );
  click(20);
  expect(dispatch).toHaveBeenCalledWith(updateUserSettingAction("moveValue", 30));
  state.temporaryConfiguration.viewMode = Constants.MODE_FLIGHT;
  render();
  click(90);
  expect(dispatch).toHaveBeenCalledWith(updateUserSettingAction("moveValue3d", 100));
});

it.each([false, true])(
  "reloads both layers and limits cache clearing to signed-in users (logged in %s)",
  async (loggedIn) => {
    mount(loggedIn);
    expect(
      row(settings.gpuMemoryFactor).querySelector("input[role=combobox]")?.hasAttribute("disabled"),
    ).toBe(!loggedIn);
    await act(async () => {
      row(settings.renderMissingDataBlack)
        .querySelector<HTMLButtonElement>("[role=switch]")!
        .click();
    });
    expect(dispatch).toHaveBeenCalledWith(
      updateDatasetSettingAction("renderMissingDataBlack", true),
    );
    expect(clearCache).toHaveBeenCalledTimes(loggedIn ? 2 : 0);
    expect(reloadBuckets.mock.calls).toEqual([["a"], ["b"]]);
  },
);

it("dispatches numeric hardware tiers and string loading strategies", async () => {
  mount(true);
  async function select(label: string | undefined, option: string) {
    const input = row(label).querySelector("input[role=combobox]")!;
    await act(async () => {
      input.dispatchEvent(new MouseEvent("mousedown", { bubbles: true }));
    });
    await act(async () => {
      document.querySelector<HTMLElement>(`[title="${option}"]`)!.click();
    });
  }
  await select(settings.gpuMemoryFactor, "Very High");
  expect(dispatch).toHaveBeenCalledWith(updateUserSettingAction("gpuMemoryFactor", 12));
  await select(settings.loadingStrategy, "Best quality first");
  expect(dispatch).toHaveBeenCalledWith(
    updateDatasetSettingAction("loadingStrategy", "BEST_QUALITY_FIRST"),
  );
});
