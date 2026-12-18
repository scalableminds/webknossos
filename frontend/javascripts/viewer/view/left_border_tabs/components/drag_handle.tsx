import { MenuOutlined } from "@ant-design/icons";
import { useSortable } from "@dnd-kit/sortable";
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

export function DragHandle({ id }: { id: string }) {
  const { attributes, listeners } = useSortable({
    id,
  });

  return (
    <FastTooltip title="Drag to reorder layers">
      {/* biome-ignore lint/a11y/useAriaPropsSupportedByRole: the attributes of useSortable set role="button" */}
      <div {...attributes} {...listeners} aria-label={`Reorder layer ${id}`}>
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
