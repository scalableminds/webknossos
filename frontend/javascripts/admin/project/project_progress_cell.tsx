import { PauseCircleOutlined } from "@ant-design/icons";
import {
  formatProgress,
  getInstanceCounts,
  type ProjectInstanceCounts,
} from "admin/project/project_progress";
import { Flex, Tooltip, Typography } from "antd";
import StackedBarChart, { colors } from "components/stacked_bar_chart";
import type { APIProjectWithStatus } from "types/api_types";

const PAUSED_OPACITY = 0.45;

function ProgressLegend({
  counts,
  isPaused,
}: {
  counts: ProjectInstanceCounts;
  isPaused: boolean;
}) {
  const rows = [
    { label: "Finished", count: counts.finished, color: colors.finished },
    { label: "Active", count: counts.active, color: colors.active },
    { label: "Pending", count: counts.pending, color: colors.open },
  ];
  return (
    <div style={{ minWidth: 150 }}>
      {rows.map(({ label, count, color }) => (
        <Flex key={label} align="center" gap="small">
          <span style={{ width: 8, height: 8, borderRadius: "50%", background: color }} />
          <span style={{ flex: 1 }}>{label}</span>
          <span>{count.toLocaleString()}</span>
        </Flex>
      ))}
      <Flex
        justify="space-between"
        style={{ marginTop: 4, paddingTop: 4, borderTop: "1px solid rgba(255, 255, 255, 0.3)" }}
      >
        <span>Task Instances</span>
        <span>{counts.total.toLocaleString()}</span>
      </Flex>
      {isPaused ? (
        <div style={{ marginTop: 4 }}>Paused: Pending instances are not assigned to users.</div>
      ) : null}
    </div>
  );
}

// Shows the finished, active and pending task instances of a project as a compact stacked bar
// with the share of finished instances next to it. The exact numbers are in the tooltip.
export default function ProjectProgressCell({ project }: { project: APIProjectWithStatus }) {
  const counts = getInstanceCounts(project);
  if (counts.total === 0) {
    return <Typography.Text type="secondary">No tasks</Typography.Text>;
  }

  const isFinished = counts.finished === counts.total;
  return (
    <Tooltip title={<ProgressLegend counts={counts} isPaused={project.paused} />}>
      <Flex
        align="center"
        gap="small"
        role="img"
        aria-label={`${counts.finished} finished, ${counts.active} active and ${counts.pending} pending task instances${project.paused ? " (paused)" : ""}`}
      >
        <div style={{ flex: 1, opacity: project.paused ? PAUSED_OPACITY : 1 }}>
          <StackedBarChart compact a={counts.finished} b={counts.active} c={counts.pending} />
        </div>
        <Typography.Text
          type={isFinished ? "success" : undefined}
          className="nowrap"
          style={{ width: 40, textAlign: "right", fontVariantNumeric: "tabular-nums" }}
        >
          {formatProgress(counts.finished / counts.total)}
        </Typography.Text>
        {/* The icon slot is always reserved, so that the bars of all rows have the same width. */}
        <span style={{ width: 14 }}>{project.paused ? <PauseCircleOutlined /> : null}</span>
      </Flex>
    </Tooltip>
  );
}
