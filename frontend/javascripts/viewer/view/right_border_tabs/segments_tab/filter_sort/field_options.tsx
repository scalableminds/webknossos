import { Flex, Typography } from "antd";
import type { DefaultOptionType } from "antd/es/select";
import {
  BUILT_IN_FIELDS,
  getFieldKey,
  getFieldLabel,
  isFieldSortable,
  METADATA_VALUE_TYPE_LABELS,
  type MetadataKeyInfo,
  type SegmentListField,
} from "../segment_list_filter_sort";

const EMPTY_METADATA_HINT_FOR_SORT = "No metadata keys on this layer yet";
const EMPTY_METADATA_HINT_FOR_FILTER = "None yet. Add key-value pairs in a segment's details.";

const BUILT_IN_SORT_HINTS: Partial<Record<string, string>> = {
  "builtin:id": "default",
  "builtin:name": "A → Z",
  "builtin:creationTime": "newest first",
};

export type FieldOption = DefaultOptionType & { field?: SegmentListField };

function OptionLabel({ label, hint }: { label: string; hint?: string }) {
  return (
    <Flex justify="space-between" gap={8}>
      <Typography.Text ellipsis>{label}</Typography.Text>
      {hint != null ? <Typography.Text type="secondary">{hint}</Typography.Text> : null}
    </Flex>
  );
}

/*
 * The options of a field <Select />: the built-in segment fields first, then the metadata keys
 * of the layer with their type and how many segments carry them. The selected field is always
 * offered, even when no segment carries its metadata key anymore.
 */
export function getFieldOptions(
  keyIndex: MetadataKeyInfo[],
  purpose: "sort" | "filter",
  selectedField: SegmentListField | null,
): FieldOption[] {
  const isOffered = (field: SegmentListField) => purpose === "filter" || isFieldSortable(field);
  const keyCountByName = new Map<string, number>();
  for (const info of keyIndex) {
    keyCountByName.set(info.key, (keyCountByName.get(info.key) ?? 0) + 1);
  }

  const builtInOptions: FieldOption[] = BUILT_IN_FIELDS.map(
    ({ field }) => ({ kind: "builtin", field }) as const,
  )
    .filter(isOffered)
    .map((field) => {
      const key = getFieldKey(field);
      return {
        value: key,
        field,
        title: getFieldLabel(field),
        label: (
          <OptionLabel
            label={getFieldLabel(field)}
            hint={purpose === "sort" ? BUILT_IN_SORT_HINTS[key] : undefined}
          />
        ),
      };
    });

  const metadataFields: Array<{ field: SegmentListField; segmentCount: number | null }> =
    keyIndex.map((info) => ({
      field: { kind: "metadata", key: info.key, valueType: info.valueType },
      segmentCount: info.segmentCount,
    }));
  if (
    selectedField?.kind === "metadata" &&
    !metadataFields.some(({ field }) => getFieldKey(field) === getFieldKey(selectedField))
  ) {
    metadataFields.push({ field: selectedField, segmentCount: 0 });
  }
  const metadataOptions: FieldOption[] = metadataFields
    .filter(({ field }) => isOffered(field))
    .map(({ field, segmentCount }) => {
      const typeLabel =
        field.kind === "metadata" ? METADATA_VALUE_TYPE_LABELS[field.valueType] : "";
      // A key that holds values of different types is listed once per type.
      const isAmbiguous = field.kind === "metadata" && (keyCountByName.get(field.key) ?? 0) > 1;
      const label = isAmbiguous ? `${getFieldLabel(field)} (${typeLabel})` : getFieldLabel(field);
      return {
        value: getFieldKey(field),
        field,
        title: label,
        label: <OptionLabel label={label} hint={`${typeLabel} · ${segmentCount}`} />,
      };
    });

  return [
    { label: "Segment fields", title: "Segment fields", options: builtInOptions },
    {
      label: "Metadata",
      title: "Metadata",
      options:
        metadataOptions.length > 0
          ? metadataOptions
          : [
              {
                value: "metadata:none",
                disabled: true,
                label: (
                  <Typography.Text type="secondary" style={{ whiteSpace: "normal" }}>
                    {purpose === "sort"
                      ? EMPTY_METADATA_HINT_FOR_SORT
                      : EMPTY_METADATA_HINT_FOR_FILTER}
                  </Typography.Text>
                ),
              },
            ],
    },
  ];
}

// The field option with the given key (see getFieldKey) among the grouped options.
export function findFieldOption(options: FieldOption[], fieldKey: string): FieldOption | null {
  for (const group of options) {
    for (const option of (group.options ?? []) as FieldOption[]) {
      if (option.value === fieldKey && option.field != null) {
        return option;
      }
    }
  }
  return null;
}
