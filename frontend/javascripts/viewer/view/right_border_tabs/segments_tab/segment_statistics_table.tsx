import { FolderOutlined, SwapOutlined } from "@ant-design/icons";
import {
  Button,
  Flex,
  Progress,
  Spin,
  Table,
  type TableColumnType,
  Tooltip,
  Typography,
  theme,
} from "antd";
import { V4 } from "libs/mjs";
import { useWkSelector } from "libs/react_hooks";
import max from "lodash-es/max";
import min from "lodash-es/min";
import { type ReactNode, useMemo, useState } from "react";
import type { Vector3, Vector4 } from "viewer/constants";
import { getSegmentColorAsRGBA } from "viewer/model/accessors/volumetracing_accessor";
import { ColorDot } from "../shared/list_row";
import { useJumpToPosition } from "./hooks/use_jump_to_position";
import { useSegmentSelection } from "./hooks/use_segment_selection";
import { useTableBodyHeight } from "./hooks/use_table_body_height";
import type { SegmentStatisticsRow } from "./segment_statistics_helpers";
import {
  type GroupTableRow,
  getAllGroupRows,
  type StatisticsTableRow,
} from "./segment_statistics_tree";
import {
  type ColumnSpec,
  formatStatisticNumber,
  MAX_COMPARED_COUNT,
  type ResolvedUnit,
  SEGMENT_COLUMN_KEY,
  type SortOrder,
  type StatisticsSort,
} from "./segment_statistics_view";

const SEGMENT_COLUMN_WIDTH = 220;
const NUMBER_COLUMN_WIDTH = 130;
const VECTOR_COLUMN_WIDTH = 180;
const COMPARE_COLUMN_WIDTH = 40;
// Even the smallest value should get a visible bar.
const MIN_BAR_PERCENT = 2;
// Larger values are abbreviated (e.g. "123.4K") to fit into the column. This mostly affects the
// totals of groups, as the unit of a column is chosen to fit its segments.
const MIN_ABBREVIATED_VALUE = 1e5;
const compactNumberFormat = new Intl.NumberFormat("en-US", {
  notation: "compact",
  maximumFractionDigits: 1,
});

function formatCellNumber(numberInUnit: number, fullText: string): string {
  return Math.abs(numberInUnit) >= MIN_ABBREVIATED_VALUE
    ? compactNumberFormat.format(numberInUnit)
    : fullText;
}

const AGGREGATION_LABELS = { sum: "total", mean: "avg", max: "max" } as const;

// Missing values are sorted as the smallest ones. Groups are sorted by their aggregated values.
function getSortKey(spec: ColumnSpec, tableRow: StatisticsTableRow): number[] {
  if (tableRow.kind === "group") {
    return [tableRow.aggregates[spec.key] ?? Number.NEGATIVE_INFINITY];
  }
  const { value } = spec;
  const rowValue = value.get(tableRow.row);
  if (rowValue == null) return [Number.NEGATIVE_INFINITY];
  if (typeof rowValue === "number") return [rowValue];
  return value.kind === "vector" && value.sortBy === "product"
    ? [rowValue[0] * rowValue[1] * rowValue[2]]
    : rowValue;
}

// Wraps a comparison so that groups stay above the segments of the same level in both directions.
function createSorter(compare: (a: StatisticsTableRow, b: StatisticsTableRow) => number) {
  return (a: StatisticsTableRow, b: StatisticsTableRow, sortOrder?: SortOrder | null) => {
    if (a.kind !== b.kind) {
      const groupFirst = a.kind === "group" ? -1 : 1;
      return sortOrder === "descend" ? -groupFirst : groupFirst;
    }
    return compare(a, b);
  };
}

function compareSortKeys(a: number[], b: number[]): number {
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    const difference = (a[i] ?? 0) - (b[i] ?? 0);
    if (difference !== 0 && !Number.isNaN(difference)) return difference;
  }
  return 0;
}

function ColumnTitle({
  title,
  unit,
  align,
}: {
  title: string;
  unit: string;
  align: "start" | "end";
}) {
  return (
    <Flex vertical align={align}>
      <span>{title}</span>
      <Typography.Text type="secondary" style={{ fontSize: 11, fontWeight: 400 }}>
        {unit}
      </Typography.Text>
    </Flex>
  );
}

function SegmentCell({
  row,
  layerName,
  isSelected,
}: {
  row: SegmentStatisticsRow;
  layerName: string;
  // Whether this is the segment that is selected in the segments tab.
  isSelected: boolean;
}) {
  const segmentColorRGBA = useWkSelector(
    (state) => getSegmentColorAsRGBA(state, row.segmentId, layerName),
    (a: Vector4, b: Vector4) => V4.isEqual(a, b),
  );
  return (
    <Flex align="center" gap="small" style={{ minWidth: 0 }}>
      <ColorDot colorRGBA={segmentColorRGBA} />
      <Typography.Text
        strong={isSelected}
        ellipsis={{ tooltip: row.segmentName }}
        style={{ minWidth: 0 }}
      >
        {row.segmentName}
      </Typography.Text>
      {row.segment.name != null ? (
        <Typography.Text type="secondary" style={{ flex: "none" }}>
          {row.segmentId.toString()}
        </Typography.Text>
      ) : null}
    </Flex>
  );
}

function GroupCell({ group }: { group: GroupTableRow }) {
  return (
    <Flex align="center" gap="small" style={{ minWidth: 0 }}>
      <FolderOutlined />
      <Typography.Text strong ellipsis={{ tooltip: group.name }} style={{ minWidth: 0 }}>
        {group.name}
      </Typography.Text>
      <Typography.Text type="secondary" style={{ flex: "none" }}>
        {group.segmentCount}
      </Typography.Text>
    </Flex>
  );
}

function NumberCell({
  numberInUnit,
  fullText,
  barPercent,
  aggregationLabel,
}: {
  // Already converted to the unit of the column.
  numberInUnit: number;
  // Full formatted value shown in the tooltip and when not abbreviated.
  fullText: string;
  // Only segments get a bar. Groups don't, as it is not settled yet what their bars should relate
  // to (e.g. the other groups, their siblings or their parent).
  barPercent?: number;
  // Set for the aggregated value of a group.
  aggregationLabel?: string;
}) {
  const { token } = theme.useToken();
  const isGroup = aggregationLabel != null;
  return (
    <Flex vertical align="stretch">
      <span
        title={fullText}
        style={{
          textAlign: "right",
          fontVariantNumeric: "tabular-nums",
          fontWeight: isGroup ? token.fontWeightStrong : undefined,
        }}
      >
        {formatCellNumber(numberInUnit, fullText)}
        {isGroup ? (
          <Typography.Text type="secondary" style={{ fontSize: 11, fontWeight: 400 }}>
            {` ${aggregationLabel}`}
          </Typography.Text>
        ) : null}
      </span>
      {barPercent != null ? (
        <Progress
          percent={barPercent}
          showInfo={false}
          size={{ height: 2 }}
          strokeLinecap="butt"
          // Has to stay visible on selected rows, whose background equals colorPrimaryBorder.
          strokeColor={token.colorPrimaryHover}
          style={{ lineHeight: 0, margin: 0 }}
        />
      ) : null}
    </Flex>
  );
}

function PositionCell({ position, layerName }: { position: Vector3; layerName: string }) {
  const jumpToPosition = useJumpToPosition();
  return (
    <Button
      type="link"
      size="small"
      style={{ padding: 0, fontVariantNumeric: "tabular-nums" }}
      title="Jump to this position"
      onClick={(event) => {
        // Don't select the segment of the row, which would jump to the segment's anchor position.
        event.stopPropagation();
        jumpToPosition(position, layerName);
      }}
    >
      {position.join(", ")}
    </Button>
  );
}

function getStatisticColumn(
  spec: ColumnSpec,
  unit: ResolvedUnit,
  rows: SegmentStatisticsRow[],
  layerName: string,
): TableColumnType<StatisticsTableRow> {
  const { value } = spec;
  const renderPending = (render: () => ReactNode) => {
    if (spec.isLoading) return <Spin size="small" />;
    if (spec.isError) return "n/a";
    return render();
  };
  const sorter = createSorter((a, b) => compareSortKeys(getSortKey(spec, a), getSortKey(spec, b)));

  if (value.kind === "number") {
    const numbers = rows.flatMap((row) => value.get(row) ?? []);
    // Spreading many values into Math.min/max would exceed the maximum number of arguments.
    const minOfSegments = min(numbers) ?? 0;
    const maxOfSegments = max(numbers) ?? 0;
    const aggregationLabel = AGGREGATION_LABELS[value.aggregation ?? "sum"];
    return {
      key: spec.key,
      title: <ColumnTitle title={spec.title} unit={unit.label} align="end" />,
      width: NUMBER_COLUMN_WIDTH,
      align: "right",
      sorter,
      render: (_, tableRow) =>
        renderPending(() => {
          if (tableRow.kind === "group") {
            const aggregate = tableRow.aggregates[spec.key];
            if (aggregate == null) return null;
            return (
              <NumberCell
                numberInUnit={aggregate / unit.factor}
                fullText={formatStatisticNumber(aggregate, value, unit)}
                aggregationLabel={aggregationLabel}
              />
            );
          }
          const number = value.get(tableRow.row);
          if (number == null) return null;
          const barPercent =
            maxOfSegments > minOfSegments
              ? ((number - minOfSegments) / (maxOfSegments - minOfSegments)) * 100
              : 100;
          return (
            <NumberCell
              numberInUnit={number / unit.factor}
              fullText={formatStatisticNumber(number, value, unit)}
              barPercent={Math.max(MIN_BAR_PERCENT, barPercent)}
            />
          );
        }),
    };
  }

  const { getPosition } = value;
  const unitLabel = `x, y, z in ${unit.label}`;
  return {
    key: spec.key,
    title: (
      <ColumnTitle
        title={spec.title}
        unit={getPosition != null ? `position · size, ${unitLabel}` : unitLabel}
        align="start"
      />
    ),
    width: VECTOR_COLUMN_WIDTH,
    sorter: value.sortBy != null ? sorter : undefined,
    render: (_, tableRow) =>
      renderPending(() => {
        if (tableRow.kind === "group") {
          return <Typography.Text type="secondary">–</Typography.Text>;
        }
        const vector = value.get(tableRow.row);
        const position = getPosition?.(tableRow.row);
        if (vector == null && position == null) return null;
        if (value.isPosition && vector != null) {
          return <PositionCell position={vector} layerName={layerName} />;
        }
        const vectorText =
          vector != null ? (
            <Typography.Text type="secondary" style={{ fontVariantNumeric: "tabular-nums" }}>
              {vector.map((component) => formatStatisticNumber(component, value, unit)).join(", ")}
            </Typography.Text>
          ) : null;
        if (getPosition == null) return vectorText;
        return (
          <Flex vertical align="start">
            {position != null ? <PositionCell position={position} layerName={layerName} /> : null}
            {vectorText}
          </Flex>
        );
      }),
  };
}

type Props = {
  // All segments that are shown, used to relate the values of a column to each other.
  rows: SegmentStatisticsRow[];
  // The rows as they are arranged in the table: either flat or nested in groups.
  tableRows: StatisticsTableRow[];
  // The statistics that are shown as columns, with the unit of each one by its key.
  columnSpecs: ColumnSpec[];
  units: Record<string, ResolvedUnit>;
  sort: StatisticsSort;
  onSortChange: (sort: StatisticsSort) => void;
  // The rows that are picked for the comparison.
  comparedKeys: string[];
  onComparedKeysChange: (keys: string[]) => void;
  layerName: string;
};

/*
 * The table of the segment statistics tab. Each statistic is a sortable column in one common unit.
 * Clicking a segment selects it (which is shared with the segments tab) and jumps to it. Clicking
 * a group collapses or expands it.
 */
export function SegmentStatisticsTable({
  rows,
  tableRows,
  columnSpecs,
  units,
  sort,
  onSortChange,
  comparedKeys,
  onComparedKeysChange,
  layerName,
}: Props) {
  const { selectedSegmentIds, selectSegmentAndJumpToPosition } = useSegmentSelection();
  const selectedKeys = useMemo(
    () => new Set(selectedSegmentIds.map((segmentId) => segmentId.toString())),
    [selectedSegmentIds],
  );
  const { containerRef, bodyHeight } = useTableBodyHeight();

  const groupRows = useMemo(() => getAllGroupRows(tableRows), [tableRows]);
  // Groups are expanded unless the user collapsed them, so that new groups show their segments.
  const [collapsedKeys, setCollapsedKeys] = useState<ReadonlySet<string>>(new Set());
  const expandedRowKeys = useMemo(
    () => groupRows.map((group) => group.key).filter((key) => !collapsedKeys.has(key)),
    [groupRows, collapsedKeys],
  );

  // Memoized separately from the segment column, so that selecting a segment (which makes its
  // name bold) doesn't rescan all rows for the min/max bars.
  const statisticColumns = useMemo(
    () => columnSpecs.map((spec) => getStatisticColumn(spec, units[spec.key], rows, layerName)),
    [columnSpecs, units, rows, layerName],
  );
  const segmentColumn = useMemo(
    (): TableColumnType<StatisticsTableRow> => ({
      key: SEGMENT_COLUMN_KEY,
      title: <ColumnTitle title="Segment" unit="name · ID" align="start" />,
      width: SEGMENT_COLUMN_WIDTH,
      fixed: "left",
      sorter: createSorter((a, b) => {
        if (a.kind === "group" && b.kind === "group") return a.name.localeCompare(b.name);
        if (a.kind === "segment" && b.kind === "segment") {
          return a.row.segmentId < b.row.segmentId ? -1 : a.row.segmentId > b.row.segmentId ? 1 : 0;
        }
        return 0;
      }),
      render: (_, tableRow) =>
        tableRow.kind === "group" ? (
          <GroupCell group={tableRow} />
        ) : (
          <SegmentCell
            row={tableRow.row}
            layerName={layerName}
            isSelected={selectedKeys.has(tableRow.key)}
          />
        ),
    }),
    [layerName, selectedKeys],
  );
  const baseColumns = useMemo(
    () => [segmentColumn, ...statisticColumns],
    [segmentColumn, statisticColumns],
  );

  // The sorting is controlled, so that it can also be changed from outside of the table.
  // Applied separately from baseColumns so sort clicks don't rescan all rows for min/max bars.
  const columns = useMemo(
    () =>
      baseColumns.map((column) =>
        column.sorter != null
          ? {
              ...column,
              sortOrder: sort != null && sort.key === column.key ? sort.order : null,
            }
          : column,
      ),
    [baseColumns, sort],
  );
  const totalColumnWidth =
    COMPARE_COLUMN_WIDTH + columns.reduce((sum, column) => sum + Number(column.width), 0);

  return (
    <div ref={containerRef} style={{ flex: 1, minHeight: 0, overflow: "hidden" }}>
      <Table
        dataSource={tableRows}
        columns={columns}
        size="small"
        virtual
        pagination={false}
        showSorterTooltip={false}
        onChange={(_pagination, _filters, sorter) => {
          const { columnKey, order } = Array.isArray(sorter) ? sorter[0] : sorter;
          onSortChange(
            columnKey != null && order != null ? { key: String(columnKey), order } : null,
          );
        }}
        scroll={{ x: totalColumnWidth, y: bodyHeight }}
        expandable={{
          expandedRowKeys,
          expandRowByClick: true,
          onExpand: (isExpanded, tableRow) =>
            setCollapsedKeys((previousKeys) => {
              const keys = new Set(previousKeys);
              if (isExpanded) keys.delete(tableRow.key);
              else keys.add(tableRow.key);
              return keys;
            }),
        }}
        rowSelection={{
          selectedRowKeys: comparedKeys,
          // Otherwise, antd drops the compared keys that are not part of the table, e.g. the
          // compared groups while the table is not grouped.
          preserveSelectedRowKeys: true,
          // Groups and their segments are picked independently of each other.
          checkStrictly: true,
          hideSelectAll: true,
          columnWidth: COMPARE_COLUMN_WIDTH,
          columnTitle: (
            <Tooltip title="Tick segments or groups to compare them">
              <SwapOutlined />
            </Tooltip>
          ),
          getCheckboxProps: (tableRow) => ({
            disabled:
              comparedKeys.length >= MAX_COMPARED_COUNT && !comparedKeys.includes(tableRow.key),
          }),
          onChange: (keys) => onComparedKeysChange(keys.map(String)),
        }}
        onRow={(tableRow) => ({
          style: { cursor: "pointer" },
          onClick:
            tableRow.kind === "segment"
              ? () => selectSegmentAndJumpToPosition(tableRow.row.segment)
              : undefined,
        })}
      />
    </div>
  );
}
