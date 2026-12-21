import { MenuOutlined } from "@ant-design/icons";
import type { useSortableColorLayer } from "components/color_layer_sorting";
import FastTooltip from "components/fast_tooltip";

function DragHandleIcon({ isDisabled = false }: { isDisabled?: boolean }) {
  return (
    <div
      style={{
        display: "flex",
        justifyContent: "center",
        cursor: isDisabled ? "default" : "grab",
        alignItems: "center",
        opacity: isDisabled ? 0.3 : 0.6,
      }}
    >
      <MenuOutlined
        style={{
          display: "inline-block",
          marginRight: 8,
        }}
      />
    </div>
  );
}

export function DragHandle({
  handleProps,
}: {
  handleProps: ReturnType<typeof useSortableColorLayer>["handleProps"];
}) {
  return (
    <FastTooltip title="Drag to reorder layers">
      <div {...handleProps}>
        <DragHandleIcon />
      </div>
    </FastTooltip>
  );
}

export function DummyDragHandle({ tooltipTitle }: { tooltipTitle: string }) {
  return (
    <FastTooltip title={tooltipTitle}>
      <DragHandleIcon isDisabled />
    </FastTooltip>
  );
}
