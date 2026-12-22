import { Empty, Space, Spin } from "antd";
import { useWkSelector } from "libs/react_hooks";
import { useCallback } from "react";
import { getVisibleOrLastSegmentationLayer } from "viewer/model/accessors/dataset_accessor";
import { setActiveConnectomeAgglomerateIdsAction } from "viewer/model/actions/connectome_actions";
import Store from "viewer/store";
import ConnectomeHeader from "viewer/view/right_border_tabs/connectome_tab/connectome_header";
import useConnectomeData from "viewer/view/right_border_tabs/connectome_tab/hooks/use_connectome_data";
import useConnectomeSkeleton from "viewer/view/right_border_tabs/connectome_tab/hooks/use_connectome_skeleton";
import {
  useAgglomerateTreeSync,
  useSynapseTreeSync,
} from "viewer/view/right_border_tabs/connectome_tab/hooks/use_tree_sync";
import { useConnectomeFilters } from "./connectome_filters";
import SynapseTree from "./synapse_tree";

const connectomeTabId = "connectome-view";

function ConnectomeView() {
  // segmentationLayer will be the visible segmentation layer, or if there is none,
  // the segmentation layer that was last visible. This is done to allow toggling
  // the segmentation layer while browsing a connectome.
  const segmentationLayer = useWkSelector(getVisibleOrLastSegmentationLayer);
  const layerName = segmentationLayer?.name;

  const {
    connectomeData,
    availableSynapseTypes,
    checkedIds,
    onCheck,
    selectionKey,
    isLoading,
    currentConnectomeFile,
    activeAgglomerateIds,
  } = useConnectomeData(segmentationLayer);

  const { filteredConnectomeData, filterProps } = useConnectomeFilters(
    connectomeData,
    availableSynapseTypes,
  );
  useConnectomeSkeleton(layerName);
  useSynapseTreeSync(layerName, filteredConnectomeData);
  useAgglomerateTreeSync(layerName, connectomeData, filteredConnectomeData, checkedIds);

  const setActiveConnectomeAgglomerateIds = useCallback(
    (agglomerateIds: Array<bigint>) => {
      if (layerName == null) return;
      Store.dispatch(setActiveConnectomeAgglomerateIdsAction(layerName, agglomerateIds));
    },
    [layerName],
  );

  const renderSynapseTreeContent = () => {
    if (currentConnectomeFile == null) {
      return (
        <Empty
          image={Empty.PRESENTED_IMAGE_SIMPLE}
          description={
            <span>
              No connectome file available for this segmentation layer.{" "}
              <a href="https://docs.webknossos.org/webknossos/connectome_viewer.html">
                Read more about this feature in the documentation.
              </a>
            </span>
          }
        />
      );
    } else if (isLoading) {
      return (
        <Space orientation="vertical" align="center" style={{ width: "100%", marginTop: 24 }}>
          <Spin size="large" />
          <span>Loading synapses…</span>
        </Space>
      );
    } else if (activeAgglomerateIds.length === 0 || filteredConnectomeData == null) {
      return (
        <Empty
          image={Empty.PRESENTED_IMAGE_SIMPLE}
          description="No segment(s) selected. Use the input field above to enter segment IDs or right-click on a segment and select 'Import Agglomerate and Synapses'."
        />
      );
    } else {
      return (
        <SynapseTree
          key={selectionKey}
          checkedIds={checkedIds}
          onCheck={onCheck}
          onChangeActiveAgglomerateIds={setActiveConnectomeAgglomerateIds}
          connectomeData={filteredConnectomeData}
        />
      );
    }
  };

  return (
    <div id={connectomeTabId} className="padded-tab-content">
      {segmentationLayer == null ? (
        <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="No segmentation layer visible." />
      ) : (
        <>
          <ConnectomeHeader
            segmentationLayer={segmentationLayer}
            currentConnectomeFile={currentConnectomeFile}
            activeAgglomerateIds={activeAgglomerateIds}
            filterProps={filterProps}
            onSetActiveAgglomerateIds={setActiveConnectomeAgglomerateIds}
          />
          {renderSynapseTreeContent()}
        </>
      )}
    </div>
  );
}

export default ConnectomeView;
