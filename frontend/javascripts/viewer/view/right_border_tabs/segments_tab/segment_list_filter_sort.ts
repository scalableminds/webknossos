import type { MetadataEntryProto } from "types/api_types";
import {
  getMetadataEntryValueType,
  type MetadataEntryValueType,
} from "viewer/model/helpers/metadata_helpers";
import type { MeshInformation, Segment, SegmentGroup, SegmentMap } from "viewer/store";
import {
  findGroup,
  getGroupByIdWithSubgroups,
  getSegmentGroupId,
  MISSING_GROUP_ID,
} from "viewer/view/right_border_tabs/shared/tree_hierarchy_view_helpers";

/*
 * The "Filter and sort" settings of the segment list: how the segments are ordered within
 * their groups and which of them are shown. This module holds the pure logic (matching,
 * comparing, describing); the hierarchy applies it, the toolbar overlay edits it.
 */

export type MetadataValueType = MetadataEntryValueType;
export type BuiltInFieldId = "id" | "name" | "creationTime" | "groupId";

export type SegmentListField =
  | { readonly kind: "builtin"; readonly field: BuiltInFieldId }
  // A metadata key is identified together with its value type, so that a key that holds
  // numbers on some segments and text on others is offered once per type.
  | { readonly kind: "metadata"; readonly key: string; readonly valueType: MetadataValueType };

export type SortDirection = "asc" | "desc";
export type SegmentListSort = {
  readonly field: SegmentListField;
  readonly direction: SortDirection;
};

export type FilterOperator =
  | "is"
  | "isNot"
  | "contains"
  | "isSet"
  | "between"
  | "before"
  | "after"
  | "eq"
  | "neq"
  | "gt"
  | "lt"
  | "isYes"
  | "isNo";

export type SegmentListFilterRow = {
  readonly id: number;
  readonly field: SegmentListField | null;
  readonly operator: FilterOperator | null;
  // Values are kept as entered (ids as decimal strings, times as epoch milliseconds,
  // groups as group ids) and parsed when the filter is compiled. `valueTo` is the upper
  // bound of "between".
  readonly value: string | null;
  readonly valueTo: string | null;
};

export type QuickFilterId = "visible" | "meshLoaded" | "named" | "hasMetadata" | "notInGroup";

export type SegmentListFilterSort = {
  readonly sort: SegmentListSort;
  readonly quickFilters: readonly QuickFilterId[];
  readonly filters: readonly SegmentListFilterRow[];
};

export const DEFAULT_SEGMENT_LIST_SORT: SegmentListSort = {
  field: { kind: "builtin", field: "id" },
  direction: "asc",
};

export const DEFAULT_SEGMENT_LIST_FILTER_SORT: SegmentListFilterSort = {
  sort: DEFAULT_SEGMENT_LIST_SORT,
  quickFilters: [],
  filters: [],
};

export const QUICK_FILTERS: ReadonlyArray<{
  id: QuickFilterId;
  label: string;
  tooltip?: string;
}> = [
  {
    id: "visible",
    label: "Visible",
    // "Visible" could also be read as "shown in this list".
    tooltip: "Only list segments whose checkbox is checked, i.e., that are shown in the viewports.",
  },
  { id: "meshLoaded", label: "Mesh loaded" },
  { id: "named", label: "Named" },
  { id: "hasMetadata", label: "Has metadata" },
  { id: "notInGroup", label: "Not in a group" },
];

export const BUILT_IN_FIELDS: ReadonlyArray<{
  field: BuiltInFieldId;
  label: string;
  isSortable: boolean;
}> = [
  { field: "id", label: "Segment ID", isSortable: true },
  { field: "name", label: "Name", isSortable: true },
  { field: "creationTime", label: "Creation time", isSortable: true },
  { field: "groupId", label: "Group", isSortable: false },
];

export const METADATA_VALUE_TYPE_LABELS: Record<MetadataValueType, string> = {
  text: "text",
  number: "number",
  bool: "yes/no",
  textList: "text list",
};

// How many values an operator needs: none (e.g. "is set"), one, or two ("between").
export type OperatorArity = 0 | 1 | 2;
export type OperatorInfo = {
  readonly operator: FilterOperator;
  readonly label: string;
  readonly arity: OperatorArity;
};

const OPERATOR_INFOS: Record<FilterOperator, OperatorInfo> = {
  is: { operator: "is", label: "is", arity: 1 },
  isNot: { operator: "isNot", label: "is not", arity: 1 },
  contains: { operator: "contains", label: "contains", arity: 1 },
  isSet: { operator: "isSet", label: "is set", arity: 0 },
  between: { operator: "between", label: "between", arity: 2 },
  before: { operator: "before", label: "before", arity: 1 },
  after: { operator: "after", label: "after", arity: 1 },
  eq: { operator: "eq", label: "=", arity: 1 },
  neq: { operator: "neq", label: "≠", arity: 1 },
  gt: { operator: "gt", label: ">", arity: 1 },
  lt: { operator: "lt", label: "<", arity: 1 },
  isYes: { operator: "isYes", label: "is yes", arity: 0 },
  isNo: { operator: "isNo", label: "is no", arity: 0 },
};

export function getOperatorInfo(operator: FilterOperator): OperatorInfo {
  return OPERATOR_INFOS[operator];
}

export function getOperatorsForField(field: SegmentListField): OperatorInfo[] {
  const operators: FilterOperator[] = (() => {
    if (field.kind === "builtin") {
      switch (field.field) {
        case "id":
          return ["eq", "neq", "gt", "lt", "between"];
        case "name":
          return ["contains", "is", "isSet"];
        case "creationTime":
          return ["before", "after", "between"];
        case "groupId":
          return ["is"];
      }
    }
    switch (field.valueType) {
      case "text":
        return ["is", "isNot", "contains", "isSet"];
      case "number":
        return ["eq", "neq", "gt", "lt", "between", "isSet"];
      case "bool":
        return ["isYes", "isNo", "isSet"];
      case "textList":
        return ["contains", "isSet"];
    }
  })();
  return operators.map(getOperatorInfo);
}

export function isFieldSortable(field: SegmentListField): boolean {
  if (field.kind === "builtin") {
    return BUILT_IN_FIELDS.find((info) => info.field === field.field)?.isSortable ?? false;
  }
  return field.valueType !== "textList";
}

// The direction a field is sorted in when it is picked: newest first for the creation
// time, ascending otherwise.
export function getDefaultSortDirection(field: SegmentListField): SortDirection {
  return field.kind === "builtin" && field.field === "creationTime" ? "desc" : "asc";
}

// A stable string identity of a field, e.g. for the value of a <Select />.
export function getFieldKey(field: SegmentListField): string {
  return field.kind === "builtin"
    ? `builtin:${field.field}`
    : `metadata:${field.valueType}:${field.key}`;
}

export function areFieldsEqual(a: SegmentListField, b: SegmentListField): boolean {
  return getFieldKey(a) === getFieldKey(b);
}

export function getFieldLabel(field: SegmentListField): string {
  if (field.kind === "builtin") {
    return BUILT_IN_FIELDS.find((info) => info.field === field.field)?.label ?? field.field;
  }
  return field.key;
}

export function isDefaultSort(sort: SegmentListSort): boolean {
  return (
    areFieldsEqual(sort.field, DEFAULT_SEGMENT_LIST_SORT.field) &&
    sort.direction === DEFAULT_SEGMENT_LIST_SORT.direction
  );
}

// Whether nothing differs from the default: default sort, no chips and no filter rows
// (not even incomplete ones).
export function isDefaultSegmentListFilterSort(filterSort: SegmentListFilterSort): boolean {
  return (
    isDefaultSort(filterSort.sort) &&
    filterSort.quickFilters.length === 0 &&
    filterSort.filters.length === 0
  );
}

/*
 * Metadata
 */

// The entry of the given key, but only if it holds a value of the given type. An entry of a
// different type counts as missing, so it neither matches a filter nor gets sorted by.
function getTypedMetadataEntry(
  segment: Segment,
  key: string,
  valueType: MetadataValueType,
): MetadataEntryProto | null {
  const entry = segment.metadata.find((candidate) => candidate.key === key);
  return entry != null && getMetadataEntryValueType(entry) === valueType ? entry : null;
}

export type MetadataKeyInfo = {
  readonly key: string;
  readonly valueType: MetadataValueType;
  // The number of segments that carry the key with this value type.
  readonly segmentCount: number;
  // For text and text list keys: how often each value occurs, most frequent first.
  readonly valueCounts: ReadonlyArray<{ value: string; count: number }>;
};

/*
 * Collects the metadata keys of all segments, once per key and value type, sorted by key.
 */
export function buildMetadataKeyIndex(segments: SegmentMap | null | undefined): MetadataKeyInfo[] {
  if (segments == null) {
    return [];
  }
  const infos = new Map<
    string,
    { key: string; valueType: MetadataValueType; segmentCount: number; values: Map<string, number> }
  >();
  for (const segment of segments.values()) {
    for (const entry of segment.metadata) {
      const valueType = getMetadataEntryValueType(entry);
      const infoKey = getFieldKey({ kind: "metadata", key: entry.key, valueType });
      let info = infos.get(infoKey);
      if (info == null) {
        info = { key: entry.key, valueType, segmentCount: 0, values: new Map() };
        infos.set(infoKey, info);
      }
      info.segmentCount++;
      const values =
        valueType === "text"
          ? [entry.stringValue ?? ""]
          : valueType === "textList"
            ? new Set(entry.stringListValue ?? [])
            : [];
      for (const value of values) {
        info.values.set(value, (info.values.get(value) ?? 0) + 1);
      }
    }
  }
  return [...infos.values()]
    .map(({ values, ...info }) => ({
      ...info,
      valueCounts: [...values.entries()]
        .map(([value, count]) => ({ value, count }))
        .sort((a, b) => b.count - a.count || a.value.localeCompare(b.value)),
    }))
    .sort((a, b) => a.key.localeCompare(b.key) || a.valueType.localeCompare(b.valueType));
}

/*
 * Filtering
 */

export type SegmentFilterContext = {
  readonly segmentGroups: SegmentGroup[];
  // The meshes of the layer at the current additional coordinates, keyed by segment id.
  // Only needed for the "Mesh loaded" quick filter.
  readonly meshes: Record<string, MeshInformation> | null | undefined;
};

type SegmentPredicate = (segment: Segment) => boolean;

const EMPTY_FILTER_CONTEXT: SegmentFilterContext = { segmentGroups: [], meshes: null };

function parseBigInt(value: string | null): bigint | null {
  if (value == null || value.trim() === "") return null;
  try {
    return BigInt(value.trim());
  } catch {
    return null;
  }
}

function parseNumber(value: string | null): number | null {
  if (value == null || value.trim() === "") return null;
  const number = Number(value);
  return Number.isFinite(number) ? number : null;
}

function parseText(value: string | null): string | null {
  const text = value?.trim().toLowerCase();
  return text == null || text === "" ? null : text;
}

// Compiles a "between" with optional bounds, so that either bound alone already narrows the list.
function compileRange<T extends number | bigint>(
  from: T | null,
  to: T | null,
): ((value: T) => boolean) | null {
  if (from == null && to == null) return null;
  return (value) => (from == null || value >= from) && (to == null || value <= to);
}

// The conditions that segment ids and numeric metadata have in common.
function compileNumericComparison<T extends number | bigint>(
  operator: FilterOperator,
  operand: T | null,
  operandTo: T | null,
): ((value: T) => boolean) | null {
  if (operator === "between") return compileRange(operand, operandTo);
  if (operand == null) return null;
  switch (operator) {
    case "eq":
      return (value) => value === operand;
    case "neq":
      return (value) => value !== operand;
    case "gt":
      return (value) => value > operand;
    case "lt":
      return (value) => value < operand;
    default:
      return null;
  }
}

function getSegmentName(segment: Segment): string | null {
  const name = segment.name?.trim();
  return name == null || name === "" ? null : name;
}

/*
 * Turns a filter row into a predicate. Returns null while the row is incomplete (no field,
 * no operator, or a missing or unparsable value), so a half-filled row never empties the list.
 */
function compileFilterRow(
  row: SegmentListFilterRow,
  context: SegmentFilterContext,
): SegmentPredicate | null {
  const { field, operator } = row;
  if (field == null || operator == null) {
    return null;
  }

  if (field.kind === "builtin") {
    switch (field.field) {
      case "id": {
        const isMatch = compileNumericComparison(
          operator,
          parseBigInt(row.value),
          parseBigInt(row.valueTo),
        );
        return isMatch == null ? null : (segment) => isMatch(segment.id);
      }
      case "name": {
        if (operator === "isSet") {
          return (segment) => getSegmentName(segment) != null;
        }
        const text = parseText(row.value);
        if (text == null) return null;
        if (operator === "is") {
          return (segment) => getSegmentName(segment)?.toLowerCase() === text;
        }
        if (operator === "contains") {
          return (segment) => getSegmentName(segment)?.toLowerCase().includes(text) ?? false;
        }
        return null;
      }
      case "creationTime": {
        const isInRange =
          operator === "before"
            ? compileRange(null, parseNumber(row.value))
            : operator === "after"
              ? compileRange(parseNumber(row.value), null)
              : operator === "between"
                ? compileRange(parseNumber(row.value), parseNumber(row.valueTo))
                : null;
        return isInRange == null
          ? null
          : (segment) => segment.creationTime != null && isInRange(segment.creationTime);
      }
      case "groupId": {
        const groupId = parseNumber(row.value);
        if (operator !== "is" || groupId == null) return null;
        // A group includes the segments of its subgroups, like the count next to its name.
        const groupIds = new Set(getGroupByIdWithSubgroups(context.segmentGroups, groupId));
        groupIds.add(groupId);
        return (segment) => groupIds.has(getSegmentGroupId(segment));
      }
    }
  }

  const { key, valueType } = field;
  const withEntry =
    (test: (entry: MetadataEntryProto) => boolean): SegmentPredicate =>
    (segment) => {
      const entry = getTypedMetadataEntry(segment, key, valueType);
      return entry != null && test(entry);
    };

  if (operator === "isSet") {
    return withEntry(() => true);
  }
  switch (valueType) {
    case "text": {
      const text = parseText(row.value);
      if (text == null) return null;
      // Trimmed like the query (see parseText), so that a suggested value with surrounding
      // whitespace still matches itself.
      const getText = (entry: MetadataEntryProto) => (entry.stringValue ?? "").trim().toLowerCase();
      if (operator === "is") return withEntry((entry) => getText(entry) === text);
      // Only segments that carry the key are compared, like for all other conditions.
      if (operator === "isNot") return withEntry((entry) => getText(entry) !== text);
      if (operator === "contains") return withEntry((entry) => getText(entry).includes(text));
      return null;
    }
    case "number": {
      const isMatch = compileNumericComparison(
        operator,
        parseNumber(row.value),
        parseNumber(row.valueTo),
      );
      return isMatch == null
        ? null
        : withEntry((entry) => entry.numberValue != null && isMatch(entry.numberValue));
    }
    case "bool": {
      if (operator === "isYes") return withEntry((entry) => entry.boolValue === true);
      if (operator === "isNo") return withEntry((entry) => entry.boolValue === false);
      return null;
    }
    case "textList": {
      const text = parseText(row.value);
      if (operator !== "contains" || text == null) return null;
      return withEntry(
        (entry) =>
          entry.stringListValue?.some((item) => item.trim().toLowerCase() === text) ?? false,
      );
    }
  }
}

function compileQuickFilter(
  quickFilter: QuickFilterId,
  context: SegmentFilterContext,
): SegmentPredicate {
  switch (quickFilter) {
    case "visible":
      return (segment) => segment.isVisible;
    case "meshLoaded":
      return (segment) => {
        const mesh = context.meshes?.[segment.id.toString()];
        return mesh != null && !mesh.isLoading;
      };
    case "named":
      return (segment) => getSegmentName(segment) != null;
    case "hasMetadata":
      return (segment) => segment.metadata.length > 0;
    case "notInGroup":
      return (segment) => getSegmentGroupId(segment) === MISSING_GROUP_ID;
  }
}

export function isFilterRowEffective(row: SegmentListFilterRow): boolean {
  return compileFilterRow(row, EMPTY_FILTER_CONTEXT) != null;
}

// The number shown in the badge of the toolbar button: active chips plus effective rows.
export function getActiveFilterCount(filterSort: SegmentListFilterSort): number {
  return filterSort.quickFilters.length + filterSort.filters.filter(isFilterRowEffective).length;
}

/*
 * Returns a predicate that tells whether a segment matches all active filters (AND), or null
 * if no filter is active.
 */
export function compileSegmentFilter(
  filterSort: SegmentListFilterSort,
  context: SegmentFilterContext,
): SegmentPredicate | null {
  const predicates = [
    ...filterSort.quickFilters.map((quickFilter) => compileQuickFilter(quickFilter, context)),
    ...filterSort.filters.flatMap((row) => compileFilterRow(row, context) ?? []),
  ];
  if (predicates.length === 0) {
    return null;
  }
  return (segment) => predicates.every((predicate) => predicate(segment));
}

/*
 * Sorting
 */

const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: "base" });

type SortValue = bigint | number | string | boolean;

function getSortValue(segment: Segment, field: SegmentListField): SortValue | null {
  if (field.kind === "builtin") {
    switch (field.field) {
      case "id":
        return segment.id;
      case "name":
        return getSegmentName(segment);
      case "creationTime":
        return segment.creationTime ?? null;
      case "groupId":
        return null;
    }
  }
  const entry = getTypedMetadataEntry(segment, field.key, field.valueType);
  switch (field.valueType) {
    case "text":
      return entry?.stringValue ?? null;
    case "number":
      return entry?.numberValue ?? null;
    case "bool":
      return entry?.boolValue ?? null;
    case "textList":
      return null;
  }
}

function compareSortValues(a: SortValue, b: SortValue): number {
  if (typeof a === "string" && typeof b === "string") {
    return collator.compare(a, b);
  }
  // Numbers, bigints and booleans (false before true) compare natively.
  return a < b ? -1 : a > b ? 1 : 0;
}

/*
 * Returns a function that sorts the segments of one group (in place). Segments without a value
 * go last in both directions. Ties are broken by the segment id, so the order is always stable.
 * Each segment's sort value is looked up once, not on every comparison, since a metadata lookup
 * scans the segment's metadata entries.
 */
export function compileSegmentSorter(sort: SegmentListSort): (segments: Segment[]) => Segment[] {
  const sign = sort.direction === "asc" ? 1 : -1;
  const byId = (a: Segment, b: Segment) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
  if (sort.field.kind === "builtin" && sort.field.field === "id") {
    return (segments) => segments.sort((a, b) => sign * byId(a, b));
  }
  const { field } = sort;
  return (segments) =>
    segments
      .map((segment) => ({ segment, value: getSortValue(segment, field) }))
      .sort((a, b) => {
        if (a.value == null || b.value == null) {
          if (a.value == null && b.value == null) return byId(a.segment, b.segment);
          return a.value == null ? 1 : -1;
        }
        return sign * compareSortValues(a.value, b.value) || byId(a.segment, b.segment);
      })
      .map(({ segment }) => segment);
}

/*
 * Description (tooltip and aria-label of the toolbar button)
 */

export function getSortDirectionLabel(field: SegmentListField, direction: SortDirection): string {
  if (field.kind === "builtin" && field.field === "creationTime") {
    return direction === "asc" ? "oldest first" : "newest first";
  }
  return direction === "asc" ? "ascending" : "descending";
}

function formatTimestamp(value: string | null): string {
  const timestamp = parseNumber(value);
  return timestamp == null ? "" : new Date(timestamp).toLocaleString();
}

function describeFilterRow(row: SegmentListFilterRow, segmentGroups: SegmentGroup[]): string {
  if (row.field == null || row.operator == null) return "";
  const { field, operator } = row;
  const isTime = field.kind === "builtin" && field.field === "creationTime";
  const formatValue = (value: string | null) => {
    if (isTime) return formatTimestamp(value);
    if (field.kind === "builtin" && field.field === "groupId") {
      const groupId = parseNumber(value);
      const group = groupId != null ? findGroup(segmentGroups, groupId) : null;
      return group?.name || `Group ${value}`;
    }
    return value ?? "";
  };
  const label = getFieldLabel(field);
  const { label: operatorLabel, arity } = getOperatorInfo(operator);
  if (arity === 0) return `${label} ${operatorLabel}`;
  if (arity === 2) {
    // A bound counts only if compileFilterRow can parse it, too.
    const isId = field.kind === "builtin" && field.field === "id";
    const hasBound = (value: string | null) =>
      (isId ? parseBigInt(value) : parseNumber(value)) != null;
    const from = hasBound(row.value) ? formatValue(row.value) : null;
    const to = hasBound(row.valueTo) ? formatValue(row.valueTo) : null;
    if (from != null && to != null) return `${label} between ${from} and ${to}`;
    return from != null ? `${label} ≥ ${from}` : `${label} ≤ ${to}`;
  }
  return `${label} ${operatorLabel} ${formatValue(row.value)}`;
}

export function describeSegmentListFilterSort(
  filterSort: SegmentListFilterSort,
  segmentGroups: SegmentGroup[],
): string {
  const filterDescriptions = [
    ...filterSort.quickFilters.map(
      (quickFilter) => QUICK_FILTERS.find(({ id }) => id === quickFilter)?.label ?? quickFilter,
    ),
    ...filterSort.filters
      .filter(isFilterRowEffective)
      .map((row) => describeFilterRow(row, segmentGroups)),
  ];
  const parts: string[] = [];
  if (filterDescriptions.length > 0) {
    parts.push(
      `${filterDescriptions.length} ${filterDescriptions.length === 1 ? "filter" : "filters"}: ${filterDescriptions.join(", ")}`,
    );
  }
  if (!isDefaultSort(filterSort.sort)) {
    parts.push(
      `Sorted by ${getFieldLabel(filterSort.sort.field)}, ${getSortDirectionLabel(filterSort.sort.field, filterSort.sort.direction)}`,
    );
  }
  return parts.length > 0 ? parts.join(" · ") : "Filter and sort";
}
