import {
  AutoComplete,
  DatePicker,
  Flex,
  Input,
  InputNumber,
  TreeSelect,
  Typography,
  theme,
} from "antd";
import type { DefaultOptionType } from "antd/es/select";
import dayjs, { type Dayjs } from "dayjs";
import { useMemo } from "react";
import type { SegmentGroup } from "viewer/store";
import { toGroupTreeSelectData } from "../../shared/tree_hierarchy_view_helpers";
import {
  getOperatorInfo,
  type MetadataKeyInfo,
  type SegmentListField,
  type SegmentListFilterRow,
} from "../segment_list_filter_sort";

type ValueChange = Pick<SegmentListFilterRow, "value" | "valueTo">;

type Props = {
  row: SegmentListFilterRow;
  keyInfo: MetadataKeyInfo | undefined;
  segmentGroups: SegmentGroup[];
  onChange: (change: ValueChange) => void;
};

// Values are kept as strings in the filter row (see SegmentListFilterRow).
type ValueInputProps = {
  value: string | null;
  onChange: (value: string | null) => void;
  placeholder: string;
};

const fullWidth = { width: "100%" };
const POPUP_WIDTH = 200;

function toTimestamp(date: Dayjs | null | undefined): string | null {
  return date != null ? String(date.valueOf()) : null;
}

function toDayjs(value: string | null): Dayjs | null {
  return value != null && value !== "" ? dayjs(Number(value)) : null;
}

function NumberValueInput({ value, onChange, placeholder }: ValueInputProps) {
  return (
    <InputNumber
      size="small"
      style={fullWidth}
      placeholder={placeholder}
      value={value != null ? Number(value) : null}
      onChange={(newValue) => onChange(newValue == null ? null : String(newValue))}
    />
  );
}

function TextValueInput({ value, onChange, placeholder }: ValueInputProps) {
  return (
    <Input
      size="small"
      placeholder={placeholder}
      value={value ?? ""}
      onChange={(event) => onChange(event.target.value === "" ? null : event.target.value)}
      allowClear
    />
  );
}

/*
 * A text input that suggests the values that occur on the layer, with their counts.
 */
function SuggestingTextInput({
  value,
  keyInfo,
  onChange,
}: {
  value: string | null;
  keyInfo: MetadataKeyInfo | undefined;
  onChange: (value: string | null) => void;
}) {
  const options: DefaultOptionType[] = useMemo(
    () =>
      (keyInfo?.valueCounts ?? []).map(({ value, count }) => ({
        value,
        label: (
          <Flex justify="space-between" gap="small">
            <Typography.Text ellipsis>{value}</Typography.Text>
            <Typography.Text type="secondary">{count}</Typography.Text>
          </Flex>
        ),
      })),
    [keyInfo],
  );
  return (
    <AutoComplete
      size="small"
      style={fullWidth}
      placeholder="Value"
      value={value ?? ""}
      options={options}
      popupMatchSelectWidth={POPUP_WIDTH}
      filterOption={(input, option) =>
        String(option?.value ?? "")
          .toLowerCase()
          .includes(input.toLowerCase())
      }
      onChange={(newValue: string) => onChange(newValue === "" ? null : newValue)}
      allowClear
    />
  );
}

function SingleValueInput({
  field,
  value,
  keyInfo,
  segmentGroups,
  onChange,
}: {
  field: SegmentListField;
  value: string | null;
  keyInfo: MetadataKeyInfo | undefined;
  segmentGroups: SegmentGroup[];
  onChange: (value: string | null) => void;
}) {
  if (field.kind === "metadata") {
    if (field.valueType === "number") {
      return <NumberValueInput value={value} onChange={onChange} placeholder="Value" />;
    }
    return <SuggestingTextInput value={value} keyInfo={keyInfo} onChange={onChange} />;
  }
  switch (field.field) {
    case "creationTime":
      return (
        <DatePicker
          size="small"
          style={fullWidth}
          showTime={{ format: "HH:mm" }}
          format="YYYY-MM-DD HH:mm"
          value={toDayjs(value)}
          onChange={(date) => onChange(toTimestamp(date))}
        />
      );
    case "groupId":
      return (
        <TreeSelect
          size="small"
          style={fullWidth}
          placeholder="Group"
          value={value != null ? Number(value) : undefined}
          treeData={toGroupTreeSelectData(segmentGroups)}
          treeDefaultExpandAll
          popupMatchSelectWidth={POPUP_WIDTH}
          notFoundContent="This layer has no groups."
          onChange={(groupId: number | undefined) =>
            onChange(groupId != null ? String(groupId) : null)
          }
        />
      );
    default:
      return (
        <TextValueInput
          value={value}
          onChange={onChange}
          placeholder={field.field === "id" ? "ID" : "Value"}
        />
      );
  }
}

function RangeValueInput({
  field,
  value,
  valueTo,
  onChange,
}: {
  field: SegmentListField;
  value: string | null;
  valueTo: string | null;
  onChange: (change: ValueChange) => void;
}) {
  const { token } = theme.useToken();
  if (field.kind === "builtin" && field.field === "creationTime") {
    return (
      <DatePicker.RangePicker
        size="small"
        style={fullWidth}
        format="YYYY-MM-DD"
        allowEmpty={[true, true]}
        value={[toDayjs(value), toDayjs(valueTo)]}
        onChange={(dates) =>
          onChange({
            value: toTimestamp(dates?.[0]?.startOf("day")),
            valueTo: toTimestamp(dates?.[1]?.endOf("day")),
          })
        }
      />
    );
  }
  // Segment ids may exceed the safe integer range, so they are entered as text.
  const BoundInput = field.kind === "metadata" ? NumberValueInput : TextValueInput;
  return (
    <Flex gap={token.sizeXXS}>
      <BoundInput
        placeholder="From"
        value={value}
        onChange={(newValue) => onChange({ value: newValue, valueTo })}
      />
      <BoundInput
        placeholder="To"
        value={valueTo}
        onChange={(newValue) => onChange({ value, valueTo: newValue })}
      />
    </Flex>
  );
}

/*
 * The value part of a filter row. Its kind depends on the field and the condition: nothing
 * for conditions like "is set", a range for "between", and otherwise one value.
 */
export function FilterValueInput({ row, keyInfo, segmentGroups, onChange }: Props) {
  const { field, operator } = row;
  if (field == null || operator == null) {
    return <Input size="small" disabled />;
  }
  switch (getOperatorInfo(operator).arity) {
    case 0:
      return null;
    case 2:
      return (
        <RangeValueInput
          field={field}
          value={row.value}
          valueTo={row.valueTo}
          onChange={onChange}
        />
      );
    default:
      return (
        <SingleValueInput
          field={field}
          value={row.value}
          keyInfo={keyInfo}
          segmentGroups={segmentGroups}
          onChange={(value) => onChange({ value, valueTo: null })}
        />
      );
  }
}
