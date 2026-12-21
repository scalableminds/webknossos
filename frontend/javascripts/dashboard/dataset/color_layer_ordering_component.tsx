import { MenuOutlined } from "@ant-design/icons";
import { List } from "antd";
import { ColorLayerSorting, useSortableColorLayer } from "components/color_layer_sorting";

function SortableListItem({ colorLayerName }: { colorLayerName: string }) {
  const { ref, style, handleProps } = useSortableColorLayer(colorLayerName);
  return (
    <List.Item id={colorLayerName} ref={ref} style={style}>
      <MenuOutlined
        style={{ cursor: "grab", color: "var(--ant-color-text-tertiary)" }}
        {...handleProps}
      />{" "}
      {colorLayerName}
    </List.Item>
  );
}

export default function ColorLayerOrderingTable({
  colorLayerNames = [],
  onChange,
}: {
  colorLayerNames?: string[];
  onChange?: (newColorLayerNames: string[]) => void;
}) {
  if (colorLayerNames.length < 2)
    return "The order of layers can only be configured when the dataset has multiple color layers.";
  return (
    <ColorLayerSorting names={colorLayerNames} onChange={onChange} autoScroll={false}>
      {colorLayerNames.map((name) => (
        <SortableListItem key={name} colorLayerName={name} />
      ))}
    </ColorLayerSorting>
  );
}
