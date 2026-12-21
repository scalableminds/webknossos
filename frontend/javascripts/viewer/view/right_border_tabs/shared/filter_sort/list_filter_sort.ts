import type { MetadataEntryProto } from "types/api_types";
import {
  getMetadataEntryValueType,
  type MetadataEntryValueType,
} from "viewer/model/helpers/metadata_helpers";
import type { TreeGroup } from "viewer/model/types/tree_types";
import type { MeshInformation } from "viewer/store";
import {
  findGroup,
  getGroupByIdWithSubgroups,
} from "viewer/view/right_border_tabs/shared/tree_hierarchy_view_helpers";

/*
 * The "Filter and sort" settings of the segment list and the tree list: how the items are ordered
 * within their groups and which of them are shown. This module holds the pure logic (matching,
 * comparing, describing). What differs between the lists (the offered fields, how to read them
 * from an item, ...) is described by a FilterSortConfig. The hierarchy of each list applies the
 * settings, the toolbar overlay edits them.
 */

export type MetadataValueType = MetadataEntryValueType;
// All fields and quick filters of both lists. Which of them a list offers is up to its config.
export type BuiltInFieldId = "id" | "name" | "creationTime" | "nodeCount" | "groupId";

export type ListField =
  | { readonly kind: "builtin"; readonly field: BuiltInFieldId }
  // A metadata key is identified together with its value type, so that a key that holds
  // numbers on some items and text on others is offered once per type.
  | { readonly kind: "metadata"; readonly key: string; readonly valueType: MetadataValueType };

export type SortDirection = "asc" | "desc";
export type ListSort = {
  readonly field: ListField;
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

export type ListFilterRow = {
  readonly id: number;
  readonly field: ListField | null;
  readonly operator: FilterOperator | null;
  // Values are kept as entered (ids as decimal strings, times as epoch milliseconds,
  // groups as group ids) and parsed when the filter is compiled. `valueTo` is the upper
  // bound of "between".
  readonly value: string | null;
  readonly valueTo: string | null;
};

export type QuickFilterId =
  | "visible"
  | "meshLoaded"
  | "named"
  | "agglomerate"
  | "hasMetadata"
  | "notInGroup";

export type ListFilterSort = {
  readonly sort: ListSort;
  readonly quickFilters: readonly QuickFilterId[];
  readonly filters: readonly ListFilterRow[];
};

// The settings of a list together with their setter, as provided by the hook of the list.
export type FilterSortState = {
  filterSort: ListFilterSort;
  setFilterSort: (filterSort: ListFilterSort) => void;
};

export type FilterContext = {
  readonly groups: TreeGroup[];
  // The meshes of the layer at the current additional coordinates, keyed by segment id.
  // Only needed for the "Mesh loaded" quick filter of the segment list.
  readonly meshes?: Record<string, MeshInformation> | null;
};

export type SortValue = bigint | number | string | boolean;

export type QuickFilterInfo = {
  readonly id: QuickFilterId;
  readonly label: string;
  readonly tooltip?: string;
};

/*
 * Describes one of the lists. Must be a constant, since it is used as a dependency of memoized
 * values. Code that doesn't pass any items accepts a FilterSortConfig<never>, to which the configs
 * of all lists are assignable.
 */
export type FilterSortConfig<Item> = {
  // How the items are called in labels, e.g., "segment".
  readonly itemNoun: string;
  readonly idLabel: string;
  readonly builtInFields: readonly BuiltInFieldId[];
  readonly quickFilters: readonly QuickFilterInfo[];
  readonly defaultSort: ListSort;
  // Null means that the item has no value, e.g., no name. The group of an item without one is
  // MISSING_GROUP_ID.
  readonly getFieldValue: (item: Item, field: BuiltInFieldId) => SortValue | null;
  readonly getMetadata: (item: Item) => readonly MetadataEntryProto[];
  readonly matchesQuickFilter: (
    item: Item,
    quickFilter: QuickFilterId,
    context: FilterContext,
  ) => boolean;
};

export function getDefaultFilterSort(config: FilterSortConfig<never>): ListFilterSort {
  return { sort: config.defaultSort, quickFilters: [], filters: [] };
}

// Decides which conditions a field offers and how its values are entered and compared.
export type BuiltInFieldType = "integer" | "text" | "time" | "group";

const BUILT_IN_FIELD_INFOS: Record<BuiltInFieldId, { label: string; type: BuiltInFieldType }> = {
  id: { label: "ID", type: "integer" },
  name: { label: "Name", type: "text" },
  creationTime: { label: "Creation time", type: "time" },
  nodeCount: { label: "Number of nodes", type: "integer" },
  groupId: { label: "Group", type: "group" },
};

export function getBuiltInFieldType(field: BuiltInFieldId): BuiltInFieldType {
  return BUILT_IN_FIELD_INFOS[field].type;
}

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

export function getOperatorsForField(field: ListField): OperatorInfo[] {
  const operators: FilterOperator[] = (() => {
    if (field.kind === "builtin") {
      switch (getBuiltInFieldType(field.field)) {
        case "integer":
          return ["eq", "neq", "gt", "lt", "between"];
        case "text":
          return ["contains", "is", "isSet"];
        case "time":
          return ["before", "after", "between"];
        case "group":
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

export function isFieldSortable(field: ListField): boolean {
  return field.kind === "builtin"
    ? getBuiltInFieldType(field.field) !== "group"
    : field.valueType !== "textList";
}

// The direction a field is sorted in when it is picked: that of the default sort for its own field,
// otherwise newest first for times and ascending for everything else.
export function getDefaultSortDirection(
  field: ListField,
  config: FilterSortConfig<never>,
): SortDirection {
  if (areFieldsEqual(field, config.defaultSort.field)) {
    return config.defaultSort.direction;
  }
  return isTimeField(field) ? "desc" : "asc";
}

export function isTimeField(field: ListField): boolean {
  return field.kind === "builtin" && getBuiltInFieldType(field.field) === "time";
}

// A stable string identity of a field, e.g. for the value of a <Select />.
export function getFieldKey(field: ListField): string {
  return field.kind === "builtin"
    ? `builtin:${field.field}`
    : `metadata:${field.valueType}:${field.key}`;
}

export function areFieldsEqual(a: ListField, b: ListField): boolean {
  return getFieldKey(a) === getFieldKey(b);
}

export function getFieldLabel(field: ListField, config: FilterSortConfig<never>): string {
  if (field.kind === "metadata") return field.key;
  return field.field === "id" ? config.idLabel : BUILT_IN_FIELD_INFOS[field.field].label;
}

export function isDefaultSort(sort: ListSort, config: FilterSortConfig<never>): boolean {
  return (
    areFieldsEqual(sort.field, config.defaultSort.field) &&
    sort.direction === config.defaultSort.direction
  );
}

// Whether nothing differs from the default: default sort, no chips and no filter rows
// (not even incomplete ones).
export function isDefaultFilterSort(
  filterSort: ListFilterSort,
  config: FilterSortConfig<never>,
): boolean {
  return (
    isDefaultSort(filterSort.sort, config) &&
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
  metadata: readonly MetadataEntryProto[],
  key: string,
  valueType: MetadataValueType,
): MetadataEntryProto | null {
  const entry = metadata.find((candidate) => candidate.key === key);
  return entry != null && getMetadataEntryValueType(entry) === valueType ? entry : null;
}

export type MetadataKeyInfo = {
  readonly key: string;
  readonly valueType: MetadataValueType;
  // The number of items that carry the key with this value type.
  readonly itemCount: number;
  // For text and text list keys: how often each value occurs, most frequent first.
  readonly valueCounts: ReadonlyArray<{ value: string; count: number }>;
};

/*
 * Collects the metadata keys of all items, once per key and value type, sorted by key.
 */
export function buildMetadataKeyIndex<Item>(
  items: Iterable<Item>,
  config: FilterSortConfig<Item>,
): MetadataKeyInfo[] {
  const infos = new Map<
    string,
    { key: string; valueType: MetadataValueType; itemCount: number; values: Map<string, number> }
  >();
  for (const item of items) {
    for (const entry of config.getMetadata(item)) {
      const valueType = getMetadataEntryValueType(entry);
      const infoKey = getFieldKey({ kind: "metadata", key: entry.key, valueType });
      let info = infos.get(infoKey);
      if (info == null) {
        info = { key: entry.key, valueType, itemCount: 0, values: new Map() };
        infos.set(infoKey, info);
      }
      info.itemCount++;
      const values =
        valueType === "text"
          ? [entry.stringValue ?? ""]
          : valueType === "textList"
            ? new Set(entry.stringListValue ?? [])
            : [];
      for (const value of values) {
        // An empty value (e.g., of a property that was just added) can't be filtered by.
        if (value.trim() === "") continue;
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

type Predicate<Value> = (value: Value) => boolean;

const MATCH_ANY = () => true;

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

// The conditions that integer fields and numeric metadata have in common.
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

// Compiles a condition on a built-in field into a predicate on the (non-null) value of that field.
function compileBuiltInCondition(
  type: BuiltInFieldType,
  { operator, value, valueTo }: ListFilterRow,
  groups: TreeGroup[],
): Predicate<SortValue> | null {
  if (operator == null) return null;
  switch (type) {
    case "integer": {
      const isMatch = compileNumericComparison(operator, parseBigInt(value), parseBigInt(valueTo));
      // Segment ids are bigints, but, e.g., tree ids are numbers.
      return isMatch == null ? null : (fieldValue) => isMatch(BigInt(fieldValue));
    }
    case "text": {
      if (operator === "isSet") return MATCH_ANY;
      const text = parseText(value);
      if (text == null) return null;
      if (operator === "is") return (fieldValue) => String(fieldValue).toLowerCase() === text;
      if (operator === "contains") {
        return (fieldValue) => String(fieldValue).toLowerCase().includes(text);
      }
      return null;
    }
    case "time": {
      const isInRange =
        operator === "before"
          ? compileRange(null, parseNumber(value))
          : operator === "after"
            ? compileRange(parseNumber(value), null)
            : operator === "between"
              ? compileRange(parseNumber(value), parseNumber(valueTo))
              : null;
      return isInRange == null ? null : (fieldValue) => isInRange(Number(fieldValue));
    }
    case "group": {
      const groupId = parseNumber(value);
      if (operator !== "is" || groupId == null) return null;
      // A group includes the items of its subgroups, like the count next to its name.
      const groupIds = new Set(getGroupByIdWithSubgroups(groups, groupId));
      groupIds.add(groupId);
      return (fieldValue) => groupIds.has(Number(fieldValue));
    }
  }
}

// Compiles a condition on a metadata key into a predicate on the entry of that key.
function compileMetadataCondition(
  valueType: MetadataValueType,
  { operator, value, valueTo }: ListFilterRow,
): Predicate<MetadataEntryProto> | null {
  if (operator == null) return null;
  if (operator === "isSet") return MATCH_ANY;
  switch (valueType) {
    case "text": {
      const text = parseText(value);
      if (text == null) return null;
      // Trimmed like the query (see parseText), so that a suggested value with surrounding
      // whitespace still matches itself.
      const getText = (entry: MetadataEntryProto) => (entry.stringValue ?? "").trim().toLowerCase();
      if (operator === "is") return (entry) => getText(entry) === text;
      // Only items that carry the key are compared, like for all other conditions.
      if (operator === "isNot") return (entry) => getText(entry) !== text;
      if (operator === "contains") return (entry) => getText(entry).includes(text);
      return null;
    }
    case "number": {
      const isMatch = compileNumericComparison(operator, parseNumber(value), parseNumber(valueTo));
      return isMatch == null
        ? null
        : (entry) => entry.numberValue != null && isMatch(entry.numberValue);
    }
    case "bool": {
      if (operator === "isYes") return (entry) => entry.boolValue === true;
      if (operator === "isNo") return (entry) => entry.boolValue === false;
      return null;
    }
    case "textList": {
      const text = parseText(value);
      if (operator !== "contains" || text == null) return null;
      return (entry) =>
        entry.stringListValue?.some((item) => item.trim().toLowerCase() === text) ?? false;
    }
  }
}

/*
 * Turns a filter row into a predicate. Returns null while the row is incomplete (no field,
 * no operator, or a missing or unparsable value), so a half-filled row never empties the list.
 */
function compileFilterRow<Item>(
  row: ListFilterRow,
  config: FilterSortConfig<Item>,
  context: FilterContext,
): Predicate<Item> | null {
  const { field } = row;
  if (field == null) return null;
  if (field.kind === "builtin") {
    const isMatch = compileBuiltInCondition(getBuiltInFieldType(field.field), row, context.groups);
    if (isMatch == null) return null;
    return (item) => {
      const value = config.getFieldValue(item, field.field);
      return value != null && isMatch(value);
    };
  }
  const isMatch = compileMetadataCondition(field.valueType, row);
  if (isMatch == null) return null;
  return (item) => {
    const entry = getTypedMetadataEntry(config.getMetadata(item), field.key, field.valueType);
    return entry != null && isMatch(entry);
  };
}

export function isFilterRowEffective(row: ListFilterRow): boolean {
  const { field } = row;
  if (field == null) return false;
  const condition =
    field.kind === "builtin"
      ? compileBuiltInCondition(getBuiltInFieldType(field.field), row, [])
      : compileMetadataCondition(field.valueType, row);
  return condition != null;
}

// The number shown in the badge of the toolbar button: active chips plus effective rows.
export function getActiveFilterCount(filterSort: ListFilterSort): number {
  return filterSort.quickFilters.length + filterSort.filters.filter(isFilterRowEffective).length;
}

/*
 * Returns a predicate that tells whether an item matches all active filters (AND), or null
 * if no filter is active.
 */
export function compileFilter<Item>(
  filterSort: ListFilterSort,
  config: FilterSortConfig<Item>,
  context: FilterContext,
): Predicate<Item> | null {
  const predicates: Predicate<Item>[] = [
    ...filterSort.quickFilters.map(
      (quickFilter) => (item: Item) => config.matchesQuickFilter(item, quickFilter, context),
    ),
    ...filterSort.filters.flatMap((row) => compileFilterRow(row, config, context) ?? []),
  ];
  if (predicates.length === 0) {
    return null;
  }
  return (item) => predicates.every((predicate) => predicate(item));
}

/*
 * Sorting
 */

const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: "base" });

function getSortValue<Item>(
  item: Item,
  field: ListField,
  config: FilterSortConfig<Item>,
): SortValue | null {
  if (field.kind === "builtin") {
    return config.getFieldValue(item, field.field);
  }
  const entry = getTypedMetadataEntry(config.getMetadata(item), field.key, field.valueType);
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

export function compareSortValues(a: SortValue, b: SortValue): number {
  if (typeof a === "string" && typeof b === "string") {
    return collator.compare(a, b);
  }
  // Numbers, bigints and booleans (false before true) compare natively.
  return a < b ? -1 : a > b ? 1 : 0;
}

/*
 * Returns a function that sorts the items of one group. Items without a value go last in both
 * directions. Ties are broken by the id, so the order is always stable. Each item's sort value is
 * looked up once, not on every comparison, since a metadata lookup scans the item's metadata.
 */
export function compileSorter<Item>(
  sort: ListSort,
  config: FilterSortConfig<Item>,
): (items: readonly Item[]) => Item[] {
  const sign = sort.direction === "asc" ? 1 : -1;
  const compareIds = (a: Item, b: Item) =>
    compareSortValues(config.getFieldValue(a, "id") ?? 0, config.getFieldValue(b, "id") ?? 0);
  return (items) =>
    items
      .map((item) => ({ item, value: getSortValue(item, sort.field, config) }))
      .sort((a, b) => {
        if (a.value == null || b.value == null) {
          if (a.value == null && b.value == null) return compareIds(a.item, b.item);
          return a.value == null ? 1 : -1;
        }
        return sign * compareSortValues(a.value, b.value) || compareIds(a.item, b.item);
      })
      .map(({ item }) => item);
}

/*
 * Description (tooltip and aria-label of the toolbar button)
 */

export function getSortDirectionLabel(field: ListField, direction: SortDirection): string {
  if (isTimeField(field)) {
    return direction === "asc" ? "oldest first" : "newest first";
  }
  return direction === "asc" ? "ascending" : "descending";
}

function formatTimestamp(value: string | null): string {
  const timestamp = parseNumber(value);
  return timestamp == null ? "" : new Date(timestamp).toLocaleString();
}

function describeFilterRow(
  row: ListFilterRow,
  config: FilterSortConfig<never>,
  groups: TreeGroup[],
): string {
  if (row.field == null || row.operator == null) return "";
  const { field, operator } = row;
  const builtInType = field.kind === "builtin" ? getBuiltInFieldType(field.field) : null;
  const formatValue = (value: string | null) => {
    if (builtInType === "time") return formatTimestamp(value);
    if (builtInType === "group") {
      const groupId = parseNumber(value);
      const group = groupId != null ? findGroup(groups, groupId) : null;
      return group?.name || `Group ${value}`;
    }
    return value ?? "";
  };
  const label = getFieldLabel(field, config);
  const { label: operatorLabel, arity } = getOperatorInfo(operator);
  if (arity === 0) return `${label} ${operatorLabel}`;
  if (arity === 2) {
    // A bound counts only if the compiled condition can parse it, too.
    const hasBound = (value: string | null) =>
      (builtInType === "integer" ? parseBigInt(value) : parseNumber(value)) != null;
    const from = hasBound(row.value) ? formatValue(row.value) : null;
    const to = hasBound(row.valueTo) ? formatValue(row.valueTo) : null;
    if (from != null && to != null) return `${label} between ${from} and ${to}`;
    return from != null ? `${label} ≥ ${from}` : `${label} ≤ ${to}`;
  }
  return `${label} ${operatorLabel} ${formatValue(row.value)}`;
}

export function describeFilterSort(
  filterSort: ListFilterSort,
  config: FilterSortConfig<never>,
  groups: TreeGroup[],
): string {
  const filterDescriptions = [
    ...filterSort.quickFilters.map(
      (quickFilter) =>
        config.quickFilters.find(({ id }) => id === quickFilter)?.label ?? quickFilter,
    ),
    ...filterSort.filters
      .filter(isFilterRowEffective)
      .map((row) => describeFilterRow(row, config, groups)),
  ];
  const parts: string[] = [];
  if (filterDescriptions.length > 0) {
    parts.push(
      `${filterDescriptions.length} ${filterDescriptions.length === 1 ? "filter" : "filters"}: ${filterDescriptions.join(", ")}`,
    );
  }
  if (!isDefaultSort(filterSort.sort, config)) {
    parts.push(
      `Sorted by ${getFieldLabel(filterSort.sort.field, config)}, ${getSortDirectionLabel(filterSort.sort.field, filterSort.sort.direction)}`,
    );
  }
  return parts.length > 0 ? parts.join(" · ") : "Filter and sort";
}
