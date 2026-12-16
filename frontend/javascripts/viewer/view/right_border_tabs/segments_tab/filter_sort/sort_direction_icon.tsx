import Icon from "@ant-design/icons";
import type { SortDirection } from "../segment_list_filter_sort";

// Three bars of different length. Descending puts the long bar on top, ascending at the bottom.
function makeBarsSvg(path: string) {
  return () => (
    <svg
      aria-hidden="true"
      width="1em"
      height="1em"
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.5}
      strokeLinecap="round"
    >
      <path d={path} />
    </svg>
  );
}

const AscendingSvg = makeBarsSvg("M2 4h4M2 8h8M2 12h12");
const DescendingSvg = makeBarsSvg("M2 4h12M2 8h8M2 12h4");

export function SortDirectionIcon({ direction }: { direction: SortDirection }) {
  return <Icon component={direction === "desc" ? DescendingSvg : AscendingSvg} />;
}
