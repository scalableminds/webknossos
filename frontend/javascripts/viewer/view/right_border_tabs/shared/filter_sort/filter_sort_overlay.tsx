import { CheckOutlined, CloseOutlined, PlusOutlined } from "@ant-design/icons";
import {
  Button,
  Divider,
  Flex,
  Radio,
  Select,
  type SelectProps,
  Tooltip,
  Typography,
  theme,
} from "antd";
import { useMemo, useState } from "react";
import type { TreeGroup } from "viewer/model/types/tree_types";
import { type FieldOption, findFieldOption, getFieldOptions } from "./field_options";
import { FilterValueInput } from "./filter_value_input";
import {
  areFieldsEqual,
  buildMetadataKeyIndex,
  type FilterSortConfig,
  type FilterSortState,
  getDefaultFilterSort,
  getDefaultSortDirection,
  getFieldKey,
  getOperatorInfo,
  getOperatorsForField,
  getSortDirectionLabel,
  isDefaultFilterSort,
  type ListFilterRow,
  type ListFilterSort,
  type MetadataKeyInfo,
  type QuickFilterId,
  type SortDirection,
} from "./list_filter_sort";
import { SortDirectionIcon } from "./sort_direction_icon";

const FIELD_SELECT_WIDTH = 104;
const OPERATOR_SELECT_WIDTH = 72;
const FIELD_POPUP_WIDTH = 240;

// Shows the plain field name in the select box (the options also carry a hint on the right).
const renderSelectedFieldLabel =
  (options: FieldOption[]): SelectProps["labelRender"] =>
  ({ value }) =>
    findFieldOption(options, String(value))?.title ?? null;

function SortSection({
  config,
  filterSort,
  keyIndex,
  onChange,
}: {
  config: FilterSortConfig<never>;
  filterSort: ListFilterSort;
  keyIndex: MetadataKeyInfo[];
  onChange: (filterSort: ListFilterSort) => void;
}) {
  const { sort } = filterSort;
  const options = useMemo(
    () => getFieldOptions(config, keyIndex, "sort", sort.field),
    [config, keyIndex, sort],
  );
  const directions: SortDirection[] = ["asc", "desc"];

  return (
    <Flex vertical gap="small">
      <Typography.Text strong>Sort by</Typography.Text>
      <Flex gap="small">
        <Select
          size="small"
          style={{ flex: 1, minWidth: 0 }}
          aria-label="Sort by"
          value={getFieldKey(sort.field)}
          options={options}
          labelRender={renderSelectedFieldLabel(options)}
          onChange={(fieldKey: string) => {
            const field = findFieldOption(options, fieldKey)?.field;
            if (field != null && !areFieldsEqual(field, sort.field)) {
              onChange({
                ...filterSort,
                sort: { field, direction: getDefaultSortDirection(field, config) },
              });
            }
          }}
        />
        <Radio.Group
          size="small"
          optionType="button"
          buttonStyle="solid"
          value={sort.direction}
          onChange={(event) =>
            onChange({ ...filterSort, sort: { ...sort, direction: event.target.value } })
          }
          options={directions.map((direction) => {
            const label = getSortDirectionLabel(sort.field, direction);
            return {
              value: direction,
              title: label[0].toUpperCase() + label.slice(1),
              "aria-label": label,
              label: <SortDirectionIcon direction={direction} />,
            };
          })}
        />
      </Flex>
    </Flex>
  );
}

function QuickFilterChips({
  config,
  filterSort,
  onChange,
}: {
  config: FilterSortConfig<never>;
  filterSort: ListFilterSort;
  onChange: (filterSort: ListFilterSort) => void;
}) {
  const toggle = (id: QuickFilterId) =>
    onChange({
      ...filterSort,
      quickFilters: filterSort.quickFilters.includes(id)
        ? filterSort.quickFilters.filter((activeId) => activeId !== id)
        : [...filterSort.quickFilters, id],
    });

  return (
    <Flex wrap gap="small">
      {config.quickFilters.map(({ id, label, tooltip }) => {
        const isActive = filterSort.quickFilters.includes(id);
        return (
          <Tooltip key={id} title={tooltip}>
            <Button
              size="small"
              shape="round"
              color={isActive ? "primary" : "default"}
              variant="outlined"
              icon={isActive ? <CheckOutlined /> : undefined}
              aria-pressed={isActive}
              onClick={() => toggle(id)}
            >
              {label}
            </Button>
          </Tooltip>
        );
      })}
    </Flex>
  );
}

function FilterRowEditor({
  config,
  row,
  keyIndex,
  groups,
  autoOpenField,
  onChange,
  onRemove,
}: {
  config: FilterSortConfig<never>;
  row: ListFilterRow;
  keyIndex: MetadataKeyInfo[];
  groups: TreeGroup[];
  autoOpenField: boolean;
  onChange: (row: ListFilterRow) => void;
  onRemove: () => void;
}) {
  const fieldOptions = useMemo(
    () => getFieldOptions(config, keyIndex, "filter", row.field),
    [config, keyIndex, row.field],
  );
  const keyInfo =
    row.field?.kind === "metadata"
      ? keyIndex.find(
          (info) =>
            row.field?.kind === "metadata" &&
            info.key === row.field.key &&
            info.valueType === row.field.valueType,
        )
      : undefined;
  const operatorOptions = row.field != null ? getOperatorsForField(row.field) : [];
  const { token } = theme.useToken();

  return (
    <Flex align="center" gap={token.sizeXXS}>
      <Select
        size="small"
        style={{ width: FIELD_SELECT_WIDTH, flexShrink: 0 }}
        aria-label="Filter field"
        placeholder="Field…"
        value={row.field != null ? getFieldKey(row.field) : undefined}
        options={fieldOptions}
        labelRender={renderSelectedFieldLabel(fieldOptions)}
        popupMatchSelectWidth={FIELD_POPUP_WIDTH}
        defaultOpen={autoOpenField}
        autoFocus={autoOpenField}
        onChange={(fieldKey: string) => {
          const field = findFieldOption(fieldOptions, fieldKey)?.field;
          if (field != null && (row.field == null || !areFieldsEqual(field, row.field))) {
            onChange({
              ...row,
              field,
              operator: getOperatorsForField(field)[0].operator,
              value: null,
              valueTo: null,
            });
          }
        }}
      />
      <Select
        size="small"
        style={{ width: OPERATOR_SELECT_WIDTH, flexShrink: 0 }}
        aria-label="Filter condition"
        disabled={row.field == null}
        value={row.operator ?? undefined}
        options={operatorOptions.map(({ operator, label }) => ({ value: operator, label }))}
        popupMatchSelectWidth={false}
        onChange={(operator) => {
          const { arity } = getOperatorInfo(operator);
          // Values are only kept when they mean the same for the new operator. E.g., the
          // bound of "before" would otherwise become the lower bound of "between", and a
          // time of day would linger invisibly behind the date-only range picker.
          const keepsValues = row.operator != null && getOperatorInfo(row.operator).arity === arity;
          onChange({
            ...row,
            operator,
            value: keepsValues ? row.value : null,
            valueTo: keepsValues ? row.valueTo : null,
          });
        }}
      />
      <div style={{ flex: 1, minWidth: 0 }}>
        <FilterValueInput
          row={row}
          keyInfo={keyInfo}
          groups={groups}
          onChange={(change) => onChange({ ...row, ...change })}
        />
      </div>
      <Button
        size="small"
        type="text"
        aria-label="Remove filter"
        title="Remove filter"
        icon={<CloseOutlined />}
        onClick={onRemove}
      />
    </Flex>
  );
}

function FilterRows({
  config,
  filterSort,
  keyIndex,
  groups,
  onChange,
}: {
  config: FilterSortConfig<never>;
  filterSort: ListFilterSort;
  keyIndex: MetadataKeyInfo[];
  groups: TreeGroup[];
  onChange: (filterSort: ListFilterSort) => void;
}) {
  // The row that was just added opens its field select right away.
  const [addedRowId, setAddedRowId] = useState<number | null>(null);

  const updateRow = (newRow: ListFilterRow) =>
    onChange({
      ...filterSort,
      filters: filterSort.filters.map((row) => (row.id === newRow.id ? newRow : row)),
    });
  const removeRow = (rowId: number) =>
    onChange({ ...filterSort, filters: filterSort.filters.filter((row) => row.id !== rowId) });
  const addRow = () => {
    const id = Math.max(0, ...filterSort.filters.map((row) => row.id)) + 1;
    setAddedRowId(id);
    onChange({
      ...filterSort,
      filters: [
        ...filterSort.filters,
        { id, field: null, operator: null, value: null, valueTo: null },
      ],
    });
  };

  return (
    <>
      {filterSort.filters.map((row) => (
        <FilterRowEditor
          key={row.id}
          config={config}
          row={row}
          keyIndex={keyIndex}
          groups={groups}
          autoOpenField={row.id === addedRowId}
          onChange={updateRow}
          onRemove={() => removeRow(row.id)}
        />
      ))}
      <Button
        size="small"
        type="dashed"
        icon={<PlusOutlined />}
        style={{ alignSelf: "flex-start" }}
        onClick={addRow}
      >
        Add filter
      </Button>
    </>
  );
}

export type FilterSortOverlayProps<Item> = {
  config: FilterSortConfig<Item>;
  // All items of the list (i.e., also the ones that the filter hides). Their metadata keys are
  // offered as fields.
  items: { values: () => Iterable<Item> } | null | undefined;
  groups: TreeGroup[];
  filterSortState: FilterSortState;
  // E.g., "12 of 340 segments".
  matchingCountLabel: string;
};

/*
 * The content of the "Filter and sort" overlay of a list: the sort field and direction, the
 * quick-filter chips, the filter rows (which must all match) and a footer with the number of
 * matching items.
 */
export function FilterSortOverlay<Item>({
  config,
  items,
  groups,
  filterSortState,
  matchingCountLabel,
}: FilterSortOverlayProps<Item>) {
  const { filterSort, setFilterSort } = filterSortState;
  const keyIndex = useMemo(
    () => buildMetadataKeyIndex(items?.values() ?? [], config),
    [items, config],
  );
  const { token } = theme.useToken();
  const smallText = { fontSize: token.fontSizeSM };

  return (
    <Flex vertical gap="small">
      <SortSection
        config={config}
        filterSort={filterSort}
        keyIndex={keyIndex}
        onChange={setFilterSort}
      />
      <Divider size="small" style={{ margin: 0 }} />
      <Flex justify="space-between" align="center">
        <Typography.Text strong>Show only</Typography.Text>
        <Typography.Text type="secondary" style={smallText}>
          Match all
        </Typography.Text>
      </Flex>
      <QuickFilterChips config={config} filterSort={filterSort} onChange={setFilterSort} />
      <FilterRows
        config={config}
        filterSort={filterSort}
        keyIndex={keyIndex}
        groups={groups}
        onChange={setFilterSort}
      />
      <Divider size="small" style={{ margin: 0 }} />
      <Flex justify="space-between" align="center" gap="small">
        <Typography.Text type="secondary" style={smallText}>
          {matchingCountLabel} match
        </Typography.Text>
        <Typography.Link
          style={smallText}
          disabled={isDefaultFilterSort(filterSort, config)}
          onClick={() => setFilterSort(getDefaultFilterSort(config))}
        >
          Reset all
        </Typography.Link>
      </Flex>
    </Flex>
  );
}
