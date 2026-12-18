import { Flex, Typography } from "antd";
import type { DefaultOptionType } from "antd/es/select";
import capitalize from "lodash-es/capitalize";
import {
  type FilterSortConfig,
  getDefaultSortDirection,
  getFieldKey,
  getFieldLabel,
  getSortDirectionLabel,
  isDefaultSort,
  isFieldSortable,
  isTimeField,
  type ListField,
  METADATA_VALUE_TYPE_LABELS,
  type MetadataKeyInfo,
} from "./list_filter_sort";

export type FieldOption = DefaultOptionType & { field?: ListField };

function OptionLabel({ label, hint }: { label: string; hint?: string }) {
  return (
    <Flex justify="space-between" gap={8}>
      <Typography.Text ellipsis>{label}</Typography.Text>
      {hint != null ? <Typography.Text type="secondary">{hint}</Typography.Text> : null}
    </Flex>
  );
}

// What picking a field sorts by. Only shown where it isn't obvious.
function getSortHint(field: ListField, config: FilterSortConfig<never>): string | undefined {
  const direction = getDefaultSortDirection(field, config);
  if (isDefaultSort({ field, direction }, config)) return "default";
  if (isTimeField(field)) return getSortDirectionLabel(field, direction);
  return field.kind === "builtin" && field.field === "name" ? "A → Z" : undefined;
}

function getEmptyMetadataHint(purpose: "sort" | "filter", itemNoun: string): string {
  return purpose === "sort"
    ? "No metadata keys in this list yet"
    : `None yet. Add key-value pairs in a ${itemNoun}'s details.`;
}

/*
 * The options of a field <Select />: the built-in fields of the list first, then the metadata keys
 * of its items with their type and how many items carry them. The selected field is always offered,
 * even when no item carries its metadata key anymore.
 */
export function getFieldOptions(
  config: FilterSortConfig<never>,
  keyIndex: MetadataKeyInfo[],
  purpose: "sort" | "filter",
  selectedField: ListField | null,
): FieldOption[] {
  const isOffered = (field: ListField) => purpose === "filter" || isFieldSortable(field);
  const keyCountByName = new Map<string, number>();
  for (const info of keyIndex) {
    keyCountByName.set(info.key, (keyCountByName.get(info.key) ?? 0) + 1);
  }

  const builtInOptions: FieldOption[] = config.builtInFields
    .map((field) => ({ kind: "builtin", field }) as const)
    .filter(isOffered)
    .map((field) => {
      const key = getFieldKey(field);
      return {
        value: key,
        field,
        title: getFieldLabel(field, config),
        label: (
          <OptionLabel
            label={getFieldLabel(field, config)}
            hint={purpose === "sort" ? getSortHint(field, config) : undefined}
          />
        ),
      };
    });

  const metadataFields: Array<{ field: ListField; itemCount: number | null }> = keyIndex.map(
    (info) => ({
      field: { kind: "metadata", key: info.key, valueType: info.valueType },
      itemCount: info.itemCount,
    }),
  );
  if (
    selectedField?.kind === "metadata" &&
    !metadataFields.some(({ field }) => getFieldKey(field) === getFieldKey(selectedField))
  ) {
    metadataFields.push({ field: selectedField, itemCount: 0 });
  }
  const metadataOptions: FieldOption[] = metadataFields
    .filter(({ field }) => isOffered(field))
    .map(({ field, itemCount }) => {
      const typeLabel =
        field.kind === "metadata" ? METADATA_VALUE_TYPE_LABELS[field.valueType] : "";
      // A key that holds values of different types is listed once per type.
      const isAmbiguous = field.kind === "metadata" && (keyCountByName.get(field.key) ?? 0) > 1;
      const label = isAmbiguous
        ? `${getFieldLabel(field, config)} (${typeLabel})`
        : getFieldLabel(field, config);
      return {
        value: getFieldKey(field),
        field,
        title: label,
        label: <OptionLabel label={label} hint={`${typeLabel} · ${itemCount}`} />,
      };
    });

  const fieldsLabel = `${capitalize(config.itemNoun)} fields`;
  return [
    { label: fieldsLabel, title: fieldsLabel, options: builtInOptions },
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
                    {getEmptyMetadataHint(purpose, config.itemNoun)}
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
