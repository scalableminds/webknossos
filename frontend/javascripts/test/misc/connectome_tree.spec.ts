// @vitest-environment jsdom
import { act, createElement, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { useConnectomeFilters } from "viewer/view/right_border_tabs/connectome_tab/connectome_filters";
import SynapseTree from "viewer/view/right_border_tabs/connectome_tab/synapse_tree";
import type { ConnectomeData } from "viewer/view/right_border_tabs/connectome_tab/synapse_tree_data";
import { expect, it, vi } from "vitest";

vi.unmock("antd");
vi.mock("react-redux", () => ({ useDispatch: () => vi.fn() }));
vi.mock("viewer/singletons", () => ({ api: {} }));
vi.mock("react-virtualized-auto-sizer", () => ({
  default: ({ children }: { children: (size: { width: number; height: number }) => ReactNode }) =>
    children({ width: 400, height: 500 }),
}));
vi.hoisted(() => {
  globalThis.ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
  vi.stubGlobal("matchMedia", () => ({
    matches: false,
    addEventListener() {},
    removeEventListener() {},
  }));
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
});

const types = ["inhibitory", "excitatory"];
const data: ConnectomeData = {
  connectomeFile: { connectomeFileName: "file", mappingName: "mapping" },
  agglomerates: { 10: { in: [1], out: [2] } },
  synapses: {
    1: { id: 1, src: 20n, position: [0, 0, 0], type: types[0] },
    2: { id: 2, dst: 20n, position: [0, 0, 0], type: types[1] },
  },
};

it("shows cached data immediately and keeps repeated partners checked across filters", async () => {
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  const onCheck = vi.fn();
  let setFilters: ReturnType<typeof useConnectomeFilters>["filterProps"]["onChangeFilters"];
  function View() {
    const { filteredConnectomeData, filterProps } = useConnectomeFilters(data, types);
    setFilters = filterProps.onChangeFilters;
    return (
      filteredConnectomeData &&
      createElement(SynapseTree, {
        connectomeData: filteredConnectomeData,
        checkedIds: [20n],
        onCheck,
        onChangeActiveAgglomerateIds: vi.fn(),
      })
    );
  }
  const checked = () => container.querySelectorAll<HTMLElement>(".ant-tree-checkbox-checked");
  try {
    await act(async () => root.render(createElement(View)));
    expect(checked()).toHaveLength(2);
    await act(async () => setFilters({ synapseTypes: [types[0]] }));
    expect(checked()).toHaveLength(1);
    await act(async () => setFilters({ synapseTypes: types }));
    expect(checked()).toHaveLength(2);
    await act(async () => checked()[1].click());
    expect(onCheck).toHaveBeenCalledWith(20n, false);
  } finally {
    await act(async () => root.unmount());
    container.remove();
  }
});
