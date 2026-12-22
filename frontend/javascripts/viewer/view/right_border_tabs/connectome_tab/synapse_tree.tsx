import { Dropdown, Tag, Tree } from "antd";
import { stringToAntdColorPreset } from "libs/colors";
import { useMemo, useState } from "react";
import { useDispatch } from "react-redux";
import AutoSizer from "react-virtualized-auto-sizer";
import { updateTemporarySettingAction } from "viewer/model/actions/settings_actions";
import { api } from "viewer/singletons";
import { buildSynapseTree, type ConnectomeData, type TreeNode } from "./synapse_tree_data";

type Props = {
  checkedIds: bigint[];
  onCheck: (id: bigint, checked: boolean) => void;
  onChangeActiveAgglomerateIds: (ids: bigint[]) => void;
  connectomeData: ConnectomeData;
};

export default function SynapseTree({
  checkedIds,
  onCheck,
  onChangeActiveAgglomerateIds,
  connectomeData,
}: Props) {
  const dispatch = useDispatch();
  const tree = useMemo(() => buildSynapseTree(connectomeData), [connectomeData]);
  const checkedKeys = useMemo(() => tree.checkedKeysFor(checkedIds), [tree, checkedIds]);
  // New branches start expanded. Remember collapsed branches across filter changes.
  const [collapsed, setCollapsed] = useState(() => new Set<string>());
  const expandedKeys = useMemo(
    () => tree.expandableKeys.filter((key) => !collapsed.has(key)),
    [tree, collapsed],
  );
  const [openMenu, setOpenMenu] = useState<string | null>(null);

  function renderNode({ data, key, title }: TreeNode) {
    if (data.type === "direction") return title;
    if (data.type === "synapse") {
      return (
        <>
          {title}
          <Tag
            style={{ marginLeft: 10, marginBottom: 0 }}
            color={stringToAntdColorPreset(data.synapse.type)}
          >
            {data.synapse.type}
          </Tag>
        </>
      );
    }
    const { id } = data;
    return (
      <span
        onMouseEnter={() => dispatch(updateTemporarySettingAction("hoveredSegmentId", id))}
        onMouseLeave={() => dispatch(updateTemporarySettingAction("hoveredSegmentId", null))}
      >
        {data.isPartner ? (
          <Dropdown
            menu={{
              items: [
                {
                  key: "setActiveAgglomerateId",
                  label: "Show All Synapses of This Segment",
                  onClick: () => {
                    setOpenMenu(null);
                    onChangeActiveAgglomerateIds([id]);
                  },
                },
              ],
            }}
            destroyOnHidden
            placement="bottom"
            open={openMenu === key}
            onOpenChange={(open) =>
              setOpenMenu((current) => (open ? key : current === key ? null : current))
            }
            trigger={["contextMenu"]}
          >
            <span>{title}</span>
          </Dropdown>
        ) : (
          title
        )}
      </span>
    );
  }

  return (
    <div style={{ flex: "1 1 auto" }}>
      {/* A zero initial height disables virtualization on the first render. */}
      <AutoSizer defaultHeight={500}>
        {({ height, width }) => (
          <div style={{ height, width }}>
            <Tree<TreeNode>
              checkable
              checkStrictly
              height={height}
              showLine={{ showLeafIcon: false }}
              treeData={tree.nodes}
              titleRender={renderNode}
              // Keep the selection empty so repeated clicks jump to the same synapse.
              selectedKeys={[]}
              onSelect={(_, { node: { data }, selected }) => {
                if (selected && data.type === "synapse")
                  api.tracing.setCameraPosition(data.synapse.position);
              }}
              checkedKeys={checkedKeys}
              onCheck={(_, { node: { data }, checked }) => {
                if (data.type === "segment") onCheck(data.id, checked);
              }}
              expandedKeys={expandedKeys}
              onExpand={(_, { node, expanded }) =>
                setCollapsed((previous) => {
                  const next = new Set(previous);
                  if (expanded) next.delete(node.key);
                  else next.add(node.key);
                  return next;
                })
              }
            />
          </div>
        )}
      </AutoSizer>
    </div>
  );
}
