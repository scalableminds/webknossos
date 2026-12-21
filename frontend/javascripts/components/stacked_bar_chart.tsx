import sum from "lodash-es/sum";

// Semantic status colors. Using the antd tokens instead of literals keeps the bars legible in
// the dark theme, where antd darkens/desaturates these hues.
export const colors = {
  finished: "var(--ant-color-success)",
  active: "var(--ant-color-info)",
  open: "var(--ant-color-warning)",
};
const segmentTypes = ["finished", "active", "open"] as const;

type StackedBarChartProps = {
  a: number;
  b: number;
  c: number;
  // Renders a thin bar without the numbers, e.g. for table cells with little space.
  compact?: boolean;
};

export default function StackedBarChart({ a, b, c, compact = false }: StackedBarChartProps) {
  return compact ? (
    <CompactStackedBar values={[a, b, c]} />
  ) : (
    <LabeledStackedBar a={a} b={b} c={c} />
  );
}

const COMPACT_BAR_HEIGHT = 8;
// Keeps small shares visible next to large ones.
const COMPACT_MIN_SEGMENT_WIDTH = 4;

function CompactStackedBar({ values }: { values: number[] }) {
  return (
    <div
      style={{
        display: "flex",
        gap: 1,
        height: COMPACT_BAR_HEIGHT,
        borderRadius: COMPACT_BAR_HEIGHT / 2,
        overflow: "hidden",
        // Only visible if all values are zero.
        background: "var(--ant-color-fill-secondary)",
      }}
    >
      {values.map((value, index) => {
        const type = segmentTypes[index];
        return value > 0 ? (
          <div
            key={type}
            style={{
              flex: `${value} 0 0`,
              minWidth: COMPACT_MIN_SEGMENT_WIDTH,
              background: colors[type],
            }}
          />
        ) : null;
      })}
    </div>
  );
}

function LabeledStackedBar({ a, b, c }: { a: number; b: number; c: number }) {
  const total = a + b + c;
  const percentages = [a, b, c].map((el) => Math.ceil((el / total) * 100));
  const minPercentage = 10;
  const barCount = 3;
  const bufferFactor = 1 - (barCount * minPercentage) / 100;
  let renderedPercentages = percentages.map((p) =>
    p === 0 ? 0 : Math.max(minPercentage, p * bufferFactor),
  );

  const upscaleFactor = 100 / sum(renderedPercentages);

  renderedPercentages = renderedPercentages.map((p) => p * upscaleFactor);
  return (
    <div
      style={{
        fontSize: 13,
        lineHeight: "14px",
        textAlign: "center",
      }}
    >
      {[a, b, c].map((number, index) => {
        const type = segmentTypes[index];
        return (
          <div
            key={type}
            style={{
              background: colors[type],
              minWidth: `${renderedPercentages[index]}%`,
              display: percentages[index] === 0 ? "none" : "inline-block",
              // Text sits on a solid, saturated bar in both themes.
              color: "var(--ant-color-text-light-solid)",
            }}
          >
            {number.toLocaleString()}
          </div>
        );
      })}
    </div>
  );
}
