import { WarningOutlined } from "@ant-design/icons";
import { Button, Divider, Empty, Modal, Spin, Tooltip, Typography, theme } from "antd";
import { useWkSelector } from "libs/react_hooks";
import messages from "messages";
import { useState } from "react";
import { enforceSkeletonTracing } from "viewer/model/accessors/skeletontracing_accessor";
import DomVisibilityObserver from "viewer/view/components/dom_visibility_observer";
import DeleteGroupModalView from "../delete_group_modal_view";
import { formatMatchingTreeCount, getHiddenTreeCount } from "./hierarchy";
import { useGroupOperations } from "./hooks/use_group_operations";
import { useSkeletonExport } from "./hooks/use_skeleton_export";
import { useSkeletonHierarchy } from "./hooks/use_skeleton_hierarchy";
import { useTreeListFilterSort } from "./hooks/use_tree_list_filter_sort";
import { useTreeSelection } from "./hooks/use_tree_selection";
import { SkeletonToolbar, skeletonTabId } from "./skeleton_toolbar";
import { SkeletonTreeView } from "./skeleton_tree_view";
import { DEFAULT_TREE_LIST_FILTER_SORT, TREE_LIST_CONFIG } from "./tree_list_filter_sort";

function SkeletonsHiddenWarning() {
  const showSkeletons = useWkSelector((state) => state.localSkeletonState.showSkeletons);
  if (showSkeletons) {
    return null;
  }
  return (
    <Tooltip title={messages["tracing.skeletons_are_hidden_warning"]}>
      <Typography.Text type="warning">
        <WarningOutlined />
      </Typography.Text>
    </Tooltip>
  );
}

function ExportProgressModal({ pendingExport }: { pendingExport: "nml" | "csv" | null }) {
  // Remember the last shown title so it doesn't switch to the other export
  // type's title during the fade-out of the modal.
  const [lastExport, setLastExport] = useState<"nml" | "csv">("nml");
  if (pendingExport != null && pendingExport !== lastExport) {
    setLastExport(pendingExport);
  }

  return (
    <Modal
      open={pendingExport != null}
      title={lastExport === "csv" ? "Preparing CSV" : "Preparing NML"}
      closable={false}
      footer={null}
      // The body is a bare Spin, so the dialog stays tight around it instead of opening a
      // mostly-empty 520px box.
      // biome-ignore lint/plugin: deliberately off the ModalWidth scale, see above
      width={200}
      style={{
        textAlign: "center",
      }}
    >
      <Spin />
    </Modal>
  );
}

function SkeletonTabContent() {
  const hierarchy = useSkeletonHierarchy();
  const selection = useTreeSelection();
  const filterSortState = useTreeListFilterSort();
  const groupOperations = useGroupOperations({
    deselectAllTrees: selection.deselectAllTrees,
    isFiltered: hierarchy.isFiltered,
  });
  const skeletonExport = useSkeletonExport();
  const trees = useWkSelector((state) => enforceSkeletonTracing(state.annotation).trees);
  const treeGroups = useWkSelector((state) => enforceSkeletonTracing(state.annotation).treeGroups);
  const isEmpty = trees.size() === 0 && treeGroups.length === 0;
  const { token } = theme.useToken();

  return (
    <>
      <ExportProgressModal pendingExport={skeletonExport.pendingExport} />
      <SkeletonToolbar
        hierarchy={hierarchy}
        selection={selection}
        groupOperations={groupOperations}
        skeletonExport={skeletonExport}
        filterSortState={filterSortState}
      />
      <Divider size="small" />
      <SkeletonsHiddenWarning />
      {hierarchy.isFiltered ? (
        <Typography.Text type="secondary" style={{ fontSize: token.fontSizeSM }}>
          {formatMatchingTreeCount(hierarchy)}
        </Typography.Text>
      ) : null}
      {isEmpty ? (
        <Empty
          image={Empty.PRESENTED_IMAGE_SIMPLE}
          description={
            <span>
              There are no trees in this annotation.
              <br /> A new tree will be created automatically once the first node is placed.
            </span>
          }
        />
      ) : (
        <ul
          style={{
            flex: "1 1 auto",
            overflow: "auto",
            margin: 0,
            padding: 0,
          }}
        >
          <SkeletonTreeView
            hierarchy={hierarchy}
            selection={selection}
            groupOperations={groupOperations}
            emptyState={
              hierarchy.isFiltered && hierarchy.matchingTreeCount === 0 ? (
                <Empty
                  image={Empty.PRESENTED_IMAGE_SIMPLE}
                  description="No trees match the filters."
                >
                  <Button
                    size="small"
                    onClick={() => filterSortState.setFilterSort(DEFAULT_TREE_LIST_FILTER_SORT)}
                  >
                    Reset all
                  </Button>
                </Empty>
              ) : undefined
            }
          />
        </ul>
      )}
      {groupOperations.groupIdPendingDeletion != null ? (
        <DeleteGroupModalView
          itemNoun={TREE_LIST_CONFIG.itemNoun}
          hiddenItemCount={getHiddenTreeCount(
            hierarchy,
            trees,
            treeGroups,
            groupOperations.groupIdPendingDeletion,
          )}
          onCancel={groupOperations.cancelGroupDeletion}
          onJustDeleteGroup={() => groupOperations.confirmGroupDeletion(false)}
          onDeleteGroupAndChildren={() => groupOperations.confirmGroupDeletion(true)}
        />
      ) : null}
    </>
  );
}

export default function SkeletonTabView() {
  const hasSkeletonTracing = useWkSelector((state) => state.annotation.skeleton != null);

  if (!hasSkeletonTracing) {
    return (
      <Empty
        image={Empty.PRESENTED_IMAGE_SIMPLE}
        description={
          "This annotation does not contain a skeleton layer. You can add one in the Layers tab in the left sidebar."
        }
      />
    );
  }

  return (
    <div id={skeletonTabId} className="padded-tab-content" style={{ overflow: "hidden" }}>
      <DomVisibilityObserver targetId={skeletonTabId}>
        {(isVisibleInDom) => (isVisibleInDom ? <SkeletonTabContent /> : null)}
      </DomVisibilityObserver>
    </div>
  );
}
