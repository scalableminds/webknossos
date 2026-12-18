import { CloseOutlined } from "@ant-design/icons";
import { Card, Table, Typography, theme } from "antd";
import type { ColumnsType } from "antd/es/table";
import { useEffect, useState } from "react";
import { Model } from "viewer/singletons";
import ButtonComponent from "viewer/view/components/button_component";

const POLL_INTERVAL_MS = 2000;

type LayerBucketStats = {
  layerName: string;
  ramBucketCount: number;
  ramBucketLimit: number;
  gpuBucketCount: number;
  gpuBucketCapacity: number;
};

// Per layer: buckets in RAM (DataCube) and on the GPU (TextureBucketManager),
// each with its limit.
function collectLayerBucketStats(): LayerBucketStats[] {
  return Model.getAllLayers().map((dataLayer) => {
    // Created lazily, so it doesn't exist yet for layers that were never rendered.
    const textureBucketManager = dataLayer.layerRenderingManager.textureBucketManager;
    return {
      layerName: dataLayer.name,
      ramBucketCount: dataLayer.cube.buckets.length,
      ramBucketLimit: dataLayer.cube.BUCKET_COUNT_SOFT_LIMIT,
      gpuBucketCount: textureBucketManager?.activeBucketToIndexMap.size ?? 0,
      gpuBucketCapacity: textureBucketManager?.maximumCapacity ?? 0,
    };
  });
}

const columns: ColumnsType<LayerBucketStats> = [
  {
    title: "Layer",
    dataIndex: "layerName",
    key: "layerName",
  },
  {
    title: "RAM buckets",
    key: "ram",
    render: (_, record) => `${record.ramBucketCount} / ${record.ramBucketLimit}`,
  },
  {
    title: "GPU buckets",
    key: "gpu",
    render: (_, record) => `${record.gpuBucketCount} / ${record.gpuBucketCapacity}`,
  },
];

// A floating panel instead of a modal, so that the viewer stays usable while
// watching the numbers.
export default function LayerBucketInspector({ onClose }: { onClose: () => void }) {
  const { cssVar } = theme.useToken();
  const [stats, setStats] = useState<LayerBucketStats[]>(collectLayerBucketStats);

  useEffect(() => {
    const intervalId = setInterval(() => {
      setStats(collectLayerBucketStats());
    }, POLL_INTERVAL_MS);
    return () => clearInterval(intervalId);
  }, []);

  return (
    <Card
      size="small"
      title="Layer Bucket Usage"
      extra={
        <ButtonComponent
          variant="text"
          color="default"
          size="small"
          icon={<CloseOutlined />}
          title="Close"
          onClick={onClose}
        />
      }
      style={{
        position: "fixed",
        right: 10,
        bottom: "calc(var(--footer-height) + 10px)",
        width: 400,
        maxWidth: "calc(100vw - 20px)",
        // Above the tabs of the layout (200), but below dropdowns and modals (1000 and higher).
        zIndex: 250,
        boxShadow: cssVar.boxShadowSecondary,
      }}
      styles={{ body: { maxHeight: "50vh", overflow: "auto" } }}
    >
      <Table
        size="small"
        pagination={false}
        rowKey="layerName"
        dataSource={stats}
        columns={columns}
      />
      <Typography.Text type="secondary" style={{ fontSize: 12 }}>
        Refreshes every {POLL_INTERVAL_MS / 1000}s while open. RAM = buckets held in CPU memory; GPU
        = buckets committed into a texture pool slot for this layer.
      </Typography.Text>
    </Card>
  );
}
