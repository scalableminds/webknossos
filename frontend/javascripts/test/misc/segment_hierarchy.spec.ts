import DiffableMap from "libs/diffable_map";
import type { Segment, SegmentGroup } from "viewer/store";
import {
  buildSegmentHierarchy,
  findSegmentToSelectAfterRemoval,
  getGroupUiNodeKey,
  getHiddenSegmentCount,
} from "viewer/view/right_border_tabs/segments_tab/hierarchy";
import {
  DEFAULT_SEGMENT_LIST_FILTER_SORT,
  SEGMENT_LIST_CONFIG,
} from "viewer/view/right_border_tabs/segments_tab/segment_list_filter_sort";
import {
  buildMetadataKeyIndex,
  describeFilterSort,
  type FilterOperator,
  getActiveFilterCount,
  type ListField,
  type ListFilterRow,
  type ListFilterSort,
  type MetadataValueType,
} from "viewer/view/right_border_tabs/shared/filter_sort/list_filter_sort";
import { describe, expect, it } from "vitest";

const makeSegment = (id: number, groupId: number | null = null): Segment => ({
  id: BigInt(id),
  name: null,
  creationTime: 0,
  color: null,
  groupId,
  isVisible: true,
  metadata: [],
});

const makeHierarchy = (segments: Segment[], segmentGroups: SegmentGroup[] = []) =>
  buildSegmentHierarchy(new DiffableMap(segments.map((s) => [s.id, s])), segmentGroups);

const nextIdAfterRemoving = (
  hierarchy: ReturnType<typeof makeHierarchy>,
  removedIds: number[],
): bigint | null =>
  findSegmentToSelectAfterRemoval(hierarchy, removedIds.map(BigInt))?.segment.id ?? null;

describe("findSegmentToSelectAfterRemoval", () => {
  const hierarchy = makeHierarchy([1, 2, 3, 4, 5].map((id) => makeSegment(id)));

  it("selects the segment below the removed one", () => {
    expect(nextIdAfterRemoving(hierarchy, [2])).toBe(3n);
  });

  it("selects the first remaining segment below a multi-selection", () => {
    expect(nextIdAfterRemoving(hierarchy, [2, 3])).toBe(4n);
    expect(nextIdAfterRemoving(hierarchy, [2, 4])).toBe(5n);
  });

  it("falls back to the segment above if the removed ones are at the end", () => {
    expect(nextIdAfterRemoving(hierarchy, [5])).toBe(4n);
    expect(nextIdAfterRemoving(hierarchy, [4, 5])).toBe(3n);
  });

  it("selects a segment between the removed ones if none remains below them", () => {
    expect(nextIdAfterRemoving(hierarchy, [1, 5])).toBe(4n);
    expect(nextIdAfterRemoving(hierarchy, [1, 3, 5])).toBe(4n);
  });

  it("returns null if all segments are removed or none of the removed ones is rendered", () => {
    expect(nextIdAfterRemoving(hierarchy, [1, 2, 3, 4, 5])).toBeNull();
    expect(nextIdAfterRemoving(hierarchy, [42])).toBeNull();
  });

  it("only considers segments of expanded groups", () => {
    const groups: SegmentGroup[] = [
      { name: "collapsed", groupId: 1, children: [], isExpanded: false },
    ];
    const withGroup = makeHierarchy(
      [makeSegment(1), makeSegment(2), makeSegment(3, 1), makeSegment(4, 1)],
      groups,
    );
    // Segment 3 and 4 are not rendered, so removing 2 leaves nothing below it.
    expect(nextIdAfterRemoving(withGroup, [2])).toBe(1n);
    // Removed segments inside a collapsed group are not rendered either.
    expect(nextIdAfterRemoving(withGroup, [3])).toBeNull();
  });

  it("continues into the segments of an expanded group", () => {
    const groups: SegmentGroup[] = [{ name: "open", groupId: 1, children: [], isExpanded: true }];
    const withGroup = makeHierarchy([makeSegment(1, 1), makeSegment(2, 1), makeSegment(3)], groups);
    // Rendered order: segments of the group first, then the ungrouped segment.
    expect(nextIdAfterRemoving(withGroup, [2])).toBe(3n);
  });
});

const makeFilterSort = (overrides: Partial<ListFilterSort>): ListFilterSort => ({
  ...DEFAULT_SEGMENT_LIST_FILTER_SORT,
  ...overrides,
});

const metadataField = (key: string, valueType: MetadataValueType): ListField => ({
  kind: "metadata",
  key,
  valueType,
});

const filterRow = (
  field: ListField | null,
  operator: FilterOperator | null,
  value: string | null = null,
  valueTo: string | null = null,
): ListFilterRow => ({ id: Math.random(), field, operator, value, valueTo });

const withProps = (segment: Segment, props: Partial<Segment>): Segment => ({
  ...segment,
  ...props,
});

// The ids of the segments in rendered order, with "g<id>" for groups (the root group is left out).
const getRenderedOrder = (
  segments: Segment[],
  filterSort: ListFilterSort,
  segmentGroups: SegmentGroup[] = [],
) =>
  buildSegmentHierarchy(new DiffableMap(segments.map((s) => [s.id, s])), segmentGroups, filterSort)
    .flatNodes.slice(1)
    .map((node) => (node.type === "segment" ? Number(node.segment.id) : `g${node.group.groupId}`));

describe("buildSegmentHierarchy with filter and sort settings", () => {
  const groups: SegmentGroup[] = [
    { name: "a", groupId: 1, children: [{ name: "a1", groupId: 3, children: [] }] },
    { name: "b", groupId: 2, children: [] },
  ];
  const named = (id: number, name: string | null, groupId: number | null = null) =>
    withProps(makeSegment(id, groupId), { name });

  it("sorts by id ascending by default", () => {
    expect(
      getRenderedOrder(
        [3, 1, 2].map((id) => makeSegment(id)),
        DEFAULT_SEGMENT_LIST_FILTER_SORT,
      ),
    ).toEqual([1, 2, 3]);
  });

  it("sorts within each group and keeps the order of the groups", () => {
    const segments = [
      named(1, "c", 1),
      named(2, "a", 1),
      named(3, "b", 2),
      named(4, "d", 2),
      named(5, "z"),
      named(6, "y"),
    ];
    const filterSort = makeFilterSort({
      sort: { field: { kind: "builtin", field: "name" }, direction: "desc" },
    });
    expect(getRenderedOrder(segments, filterSort, groups)).toEqual([
      "g1",
      "g3",
      1,
      2,
      "g2",
      4,
      3,
      5,
      6,
    ]);
  });

  it("sorts names naturally and puts unnamed segments last in both directions", () => {
    const segments = [named(1, null), named(2, "Segment 10"), named(3, "Segment 9"), named(4, "")];
    const byName = (direction: "asc" | "desc") =>
      makeFilterSort({ sort: { field: { kind: "builtin", field: "name" }, direction } });
    expect(getRenderedOrder(segments, byName("asc"))).toEqual([3, 2, 1, 4]);
    expect(getRenderedOrder(segments, byName("desc"))).toEqual([2, 3, 1, 4]);
  });

  it("sorts by creation time with missing values last", () => {
    const segments = [
      withProps(makeSegment(1), { creationTime: 200 }),
      withProps(makeSegment(2), { creationTime: null }),
      withProps(makeSegment(3), { creationTime: 100 }),
    ];
    const filterSort = makeFilterSort({
      sort: { field: { kind: "builtin", field: "creationTime" }, direction: "desc" },
    });
    expect(getRenderedOrder(segments, filterSort)).toEqual([1, 3, 2]);
  });

  it("sorts by each sortable metadata value type and ignores entries of another type", () => {
    const segments = [
      withProps(makeSegment(1), { metadata: [{ key: "v", numberValue: 5 }] }),
      withProps(makeSegment(2), { metadata: [{ key: "v", numberValue: -1 }] }),
      withProps(makeSegment(3), { metadata: [{ key: "v", stringValue: "high" }] }),
      withProps(makeSegment(4), { metadata: [] }),
      withProps(makeSegment(5), { metadata: [{ key: "v", numberValue: 12 }] }),
    ];
    const sortBy = (valueType: MetadataValueType, direction: "asc" | "desc") =>
      makeFilterSort({ sort: { field: metadataField("v", valueType), direction } });
    expect(getRenderedOrder(segments, sortBy("number", "asc"))).toEqual([2, 1, 5, 3, 4]);
    expect(getRenderedOrder(segments, sortBy("number", "desc"))).toEqual([5, 1, 2, 3, 4]);
    expect(getRenderedOrder(segments, sortBy("text", "asc"))).toEqual([3, 1, 2, 4, 5]);

    const boolSegments = [
      withProps(makeSegment(1), { metadata: [{ key: "ok", boolValue: true }] }),
      withProps(makeSegment(2), { metadata: [{ key: "ok", boolValue: false }] }),
      withProps(makeSegment(3), { metadata: [] }),
    ];
    expect(
      getRenderedOrder(
        boolSegments,
        makeFilterSort({ sort: { field: metadataField("ok", "bool"), direction: "asc" } }),
      ),
    ).toEqual([2, 1, 3]);
  });

  it("combines filters with AND", () => {
    const segments = [
      withProps(named(1, "axon a"), { isVisible: true }),
      withProps(named(2, "axon b"), { isVisible: false }),
      withProps(named(3, "dendrite"), { isVisible: true }),
    ];
    const filterSort = makeFilterSort({
      quickFilters: ["visible"],
      filters: [filterRow({ kind: "builtin", field: "name" }, "contains", "AXON")],
    });
    expect(getRenderedOrder(segments, filterSort)).toEqual([1]);
  });

  it("ignores incomplete filter rows", () => {
    const segments = [1, 2].map((id) => makeSegment(id));
    const filterSort = makeFilterSort({
      filters: [
        filterRow(null, null),
        filterRow({ kind: "builtin", field: "name" }, "contains", null),
        filterRow({ kind: "builtin", field: "id" }, "eq", "not a number"),
      ],
    });
    const hierarchy = buildSegmentHierarchy(
      new DiffableMap(segments.map((s) => [s.id, s])),
      [],
      filterSort,
    );
    expect(hierarchy.isFiltered).toBe(false);
    expect(getRenderedOrder(segments, filterSort)).toEqual([1, 2]);
  });

  it("hides groups without matches and counts only matching segments", () => {
    const segments = [named(1, "x", 1), named(2, null, 1), named(3, null, 3), named(4, null, 2)];
    const filterSort = makeFilterSort({ quickFilters: ["named"] });
    const hierarchy = buildSegmentHierarchy(
      new DiffableMap(segments.map((s) => [s.id, s])),
      groups,
      filterSort,
    );
    expect(getRenderedOrder(segments, filterSort, groups)).toEqual(["g1", 1]);
    expect(hierarchy.roots[0].segmentCount).toBe(1);
    expect(hierarchy.totalSegmentCount).toBe(4);
    // The expansion state of the hidden groups is kept.
    expect(hierarchy.expandedKeys).toContain(getGroupUiNodeKey(2));
  });

  it("counts the segments of a group and its subgroups that the filter hides", () => {
    const segments = [named(1, "x", 1), named(2, null, 1), named(3, null, 3), named(4, null, 2)];
    const segmentMap = new DiffableMap(segments.map((s) => [s.id, s]));
    const filtered = buildSegmentHierarchy(
      segmentMap,
      groups,
      makeFilterSort({ quickFilters: ["named"] }),
    );
    expect(getHiddenSegmentCount(filtered, 1, 3)).toBe(2);
    expect(getHiddenSegmentCount(filtered, 2, 1)).toBe(1);
    expect(getHiddenSegmentCount(buildSegmentHierarchy(segmentMap, groups), 1, 3)).toBe(0);
  });

  it("filters by id, creation time and group (including subgroups)", () => {
    const segments = [
      withProps(makeSegment(1, 1), { creationTime: 10 }),
      withProps(makeSegment(2, 3), { creationTime: 20 }),
      withProps(makeSegment(3, 2), { creationTime: 30 }),
      withProps(makeSegment(4), { creationTime: 40 }),
    ];
    // The matching ids, regardless of their rendered order.
    const order = (row: ListFilterRow) =>
      getRenderedOrder(segments, makeFilterSort({ filters: [row] }), groups)
        .filter((entry) => typeof entry === "number")
        .sort();
    expect(order(filterRow({ kind: "builtin", field: "id" }, "eq", "3"))).toEqual([3]);
    expect(order(filterRow({ kind: "builtin", field: "id" }, "neq", "3"))).toEqual([1, 2, 4]);
    expect(order(filterRow({ kind: "builtin", field: "id" }, "gt", "2"))).toEqual([3, 4]);
    expect(order(filterRow({ kind: "builtin", field: "id" }, "lt", "2"))).toEqual([1]);
    expect(order(filterRow({ kind: "builtin", field: "id" }, "between", "2", "3"))).toEqual([2, 3]);
    expect(order(filterRow({ kind: "builtin", field: "id" }, "between", null, "2"))).toEqual([
      1, 2,
    ]);
    expect(order(filterRow({ kind: "builtin", field: "creationTime" }, "after", "25"))).toEqual([
      3, 4,
    ]);
    expect(order(filterRow({ kind: "builtin", field: "creationTime" }, "before", "20"))).toEqual([
      1, 2,
    ]);
    expect(order(filterRow({ kind: "builtin", field: "groupId" }, "is", "1"))).toEqual([1, 2]);
    expect(
      getRenderedOrder(segments, makeFilterSort({ quickFilters: ["notInGroup"] }), groups),
    ).toEqual([4]);
  });

  it("filters by each metadata value type and treats type mismatches as non-matching", () => {
    const segments = [
      withProps(makeSegment(1), {
        metadata: [
          { key: "cell_type", stringValue: "Axon" },
          { key: "volume", numberValue: 60 },
          { key: "ok", boolValue: true },
          { key: "tags", stringListValue: ["a", "b"] },
        ],
      }),
      withProps(makeSegment(2), {
        metadata: [
          { key: "cell_type", stringValue: "dendrite" },
          { key: "volume", numberValue: 40 },
          { key: "ok", boolValue: false },
          { key: "tags", stringListValue: ["c"] },
        ],
      }),
      withProps(makeSegment(3), {
        metadata: [
          { key: "cell_type", numberValue: 7 },
          { key: "volume", stringValue: "huge" },
        ],
      }),
    ];
    const order = (field: ListField, operator: FilterOperator, value?: string, to?: string) =>
      getRenderedOrder(
        segments,
        makeFilterSort({ filters: [filterRow(field, operator, value, to)] }),
      );
    const cellType = metadataField("cell_type", "text");
    const volume = metadataField("volume", "number");
    const ok = metadataField("ok", "bool");
    const tags = metadataField("tags", "textList");

    expect(
      getRenderedOrder(
        [...segments, makeSegment(4)],
        makeFilterSort({ quickFilters: ["hasMetadata"] }),
      ),
    ).toEqual([1, 2, 3]);

    expect(order(cellType, "is", "axon")).toEqual([1]);
    expect(order(cellType, "isNot", "axon")).toEqual([2]);
    expect(order(cellType, "contains", "dri")).toEqual([2]);
    expect(order(cellType, "isSet")).toEqual([1, 2]);
    expect(order(volume, "gt", "50")).toEqual([1]);
    expect(order(volume, "lt", "50")).toEqual([2]);
    expect(order(volume, "eq", "40")).toEqual([2]);
    // Segment 3 has no numeric volume, so it isn't compared.
    expect(order(volume, "neq", "40")).toEqual([1]);
    expect(order(volume, "between", "30", "70")).toEqual([1, 2]);
    expect(order(volume, "isSet")).toEqual([1, 2]);
    expect(order(ok, "isYes")).toEqual([1]);
    expect(order(ok, "isNo")).toEqual([2]);
    expect(order(ok, "isSet")).toEqual([1, 2]);
    expect(order(tags, "contains", "B")).toEqual([1]);
    expect(order(tags, "isSet")).toEqual([1, 2]);
  });
});

describe("segment list filter and sort helpers", () => {
  it("counts active chips and effective rows", () => {
    const filterSort = makeFilterSort({
      quickFilters: ["visible"],
      filters: [
        filterRow(metadataField("cell_type", "text"), "is", "axon"),
        filterRow(metadataField("cell_type", "text"), "is", null),
      ],
    });
    expect(getActiveFilterCount(filterSort)).toBe(2);
    expect(getActiveFilterCount(DEFAULT_SEGMENT_LIST_FILTER_SORT)).toBe(0);
  });

  it("describes filters and sort for the tooltip", () => {
    const filterSort = makeFilterSort({
      sort: { field: metadataField("volume_um3", "number"), direction: "desc" },
      filters: [
        filterRow(metadataField("cell_type", "text"), "is", "axon"),
        filterRow(metadataField("volume_um3", "number"), "gt", "50"),
      ],
    });
    expect(describeFilterSort(filterSort, SEGMENT_LIST_CONFIG, [])).toBe(
      "2 filters: cell_type is axon, volume_um3 > 50 · Sorted by volume_um3, descending",
    );
    expect(describeFilterSort(DEFAULT_SEGMENT_LIST_FILTER_SORT, SEGMENT_LIST_CONFIG, [])).toBe(
      "Filter and sort",
    );
  });

  it("indexes metadata keys once per value type with value counts", () => {
    const segments = [
      withProps(makeSegment(1), {
        metadata: [
          { key: "cell_type", stringValue: "axon" },
          { key: "mixed", numberValue: 1 },
        ],
      }),
      withProps(makeSegment(2), {
        metadata: [
          { key: "cell_type", stringValue: "axon" },
          { key: "mixed", stringValue: "one" },
        ],
      }),
      withProps(makeSegment(3), { metadata: [{ key: "cell_type", stringValue: "glia" }] }),
    ];
    const index = buildMetadataKeyIndex(segments, SEGMENT_LIST_CONFIG);
    expect(index.map(({ key, valueType, itemCount }) => [key, valueType, itemCount])).toEqual([
      ["cell_type", "text", 3],
      ["mixed", "number", 1],
      ["mixed", "text", 1],
    ]);
    expect(index[0].valueCounts).toEqual([
      { value: "axon", count: 2 },
      { value: "glia", count: 1 },
    ]);
  });

  it("counts items with an empty value, but doesn't suggest the empty value", () => {
    const segments = [
      withProps(makeSegment(1), {
        metadata: [
          { key: "cell_type", stringValue: "" },
          { key: "tags", stringListValue: ["", "soma"] },
        ],
      }),
      withProps(makeSegment(2), { metadata: [{ key: "cell_type", stringValue: "  " }] }),
      withProps(makeSegment(3), { metadata: [{ key: "cell_type", stringValue: "axon" }] }),
    ];
    const [cellType, tags] = buildMetadataKeyIndex(segments, SEGMENT_LIST_CONFIG);
    expect(cellType.itemCount).toBe(3);
    expect(cellType.valueCounts).toEqual([{ value: "axon", count: 1 }]);
    expect(tags.valueCounts).toEqual([{ value: "soma", count: 1 }]);
  });
});

describe("describeFilterSort for ranges", () => {
  it("only mentions the bounds that the filter applies", () => {
    const filterSort = makeFilterSort({
      filters: [filterRow({ kind: "builtin", field: "id" }, "between", "10", "abc")],
    });
    expect(describeFilterSort(filterSort, SEGMENT_LIST_CONFIG, [])).toBe(
      "1 filter: Segment ID ≥ 10",
    );
  });
});
