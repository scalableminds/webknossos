// @vitest-environment jsdom
import {
  ColorLayerSorting,
  reorderColorLayers,
  useSortableColorLayer,
} from "components/color_layer_sorting";
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, onTestFinished, vi } from "vitest";

const names = ["red", "green", "blue"];

it("moves color layers in both directions without mutating the current order", () => {
  expect(reorderColorLayers(names, "red", "blue")).toEqual(["green", "blue", "red"]);
  expect(reorderColorLayers(names, "blue", "red")).toEqual(["blue", "red", "green"]);
  expect(names).toEqual(["red", "green", "blue"]);
});

it("ignores unchanged drops and layers removed during a drag", () => {
  expect(reorderColorLayers(names, "green", "green")).toBe(names);
  expect(reorderColorLayers(names, "missing", "red")).toBe(names);
  expect(reorderColorLayers(names, "red", "missing")).toBe(names);
});

function Layer({ name }: { name: string }) {
  const { ref, handleProps } = useSortableColorLayer(name);
  return createElement(
    "div",
    { ref },
    createElement("button", { type: "button", ...handleProps }, name),
  );
}

it("restores the cursor on Escape without applying the drag", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  const onChange = vi.fn();
  onTestFinished(() => {
    act(() => root.unmount());
    container.remove();
    vi.unstubAllGlobals();
  });
  act(() =>
    root.render(
      createElement(
        ColorLayerSorting,
        {
          names,
          onChange,
        },
        names.map((name) => createElement(Layer, { name, key: name })),
      ),
    ),
  );
  const handle = container.querySelector("button")!;
  handle.focus();
  await act(async () => {
    handle.dispatchEvent(new KeyboardEvent("keydown", { code: "Space", bubbles: true }));
  });
  expect(document.body.classList.contains("is-dragging")).toBe(true);
  // dnd-kit attaches the document keyboard listener on the next tick.
  await new Promise((resolve) => setTimeout(resolve, 0));
  await act(async () => {
    handle.dispatchEvent(new KeyboardEvent("keydown", { code: "Escape", bubbles: true }));
  });
  expect(document.body.classList.contains("is-dragging")).toBe(false);
  expect(onChange).not.toHaveBeenCalled();
});
