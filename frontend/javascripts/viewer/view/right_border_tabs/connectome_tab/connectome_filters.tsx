import { FilterOutlined } from "@ant-design/icons";
import { Button, Checkbox, Divider, Flex, Popover, Tooltip, Typography } from "antd";
import mapValues from "lodash-es/mapValues";
import pick from "lodash-es/pick";
import pickBy from "lodash-es/pickBy";
import { useMemo, useState } from "react";
import ButtonComponent from "viewer/view/components/button_component";
import {
  type ConnectomeData,
  directionCaptions,
  directions,
  type SynapseDirection,
} from "./synapse_tree_data";

type ConnectomeFiltersType = {
  synapseTypes: string[];
  synapseDirections: SynapseDirection[];
};

const getFilteredConnectomeData = (
  connectomeData: ConnectomeData | null,
  filters: ConnectomeFiltersType,
  numSynapseTypes: number,
): ConnectomeData | null => {
  if (connectomeData == null) return connectomeData;
  const { synapseTypes, synapseDirections } = filters;

  if (synapseTypes.length === numSynapseTypes && synapseDirections.length === 2) {
    return connectomeData;
  }

  const { agglomerates, synapses, connectomeFile } = connectomeData;

  // Filter by synapse direction by potentially filtering the in/out keys of the agglomerates
  const filteredAgglomerates = mapValues(agglomerates, (agglomerate) =>
    pick(agglomerate, synapseDirections),
  );

  // Filter by synapse type by removing all synapses that are not of the selected type(s)
  const filteredSynapses = pickBy(synapses, (synapse) => synapseTypes.includes(synapse.type));

  return {
    agglomerates: filteredAgglomerates,
    synapses: filteredSynapses,
    connectomeFile,
  };
};

const defaultFilters: ConnectomeFiltersType = {
  synapseTypes: [],
  synapseDirections: directions,
};

export type FilterProps = {
  availableSynapseTypes: string[];
  filters: ConnectomeFiltersType;
  onChangeFilters: (update: Partial<ConnectomeFiltersType>) => void;
};

function FilterSettings({
  filters,
  availableSynapseTypes,
  isAnyFilterActive,
  onChangeFilters,
  onReset,
}: FilterProps & {
  isAnyFilterActive: boolean;
  onReset: () => void;
}) {
  const synapseDirectionOptions = directions.map((value) => ({
    label: directionCaptions[value],
    value,
  }));
  const synapseTypeOptions = availableSynapseTypes.map((synapseType) => ({
    label: synapseType,
    value: synapseType,
  }));
  return (
    <Flex vertical gap="small" style={{ width: 220 }}>
      <Flex justify="space-between" align="center">
        <Typography.Text strong>Filters</Typography.Text>
        <Button
          type="link"
          size="small"
          onClick={onReset}
          disabled={!isAnyFilterActive}
          style={{ padding: 0 }}
        >
          Reset
        </Button>
      </Flex>
      <Divider size="small" style={{ margin: 0 }} />
      <Flex vertical gap={4}>
        <Typography.Text type="secondary">Synapse Direction</Typography.Text>
        <Checkbox.Group
          options={synapseDirectionOptions}
          value={filters.synapseDirections}
          onChange={(synapseDirections: Array<SynapseDirection>) =>
            onChangeFilters({ synapseDirections })
          }
        />
      </Flex>
      <Flex vertical gap={4}>
        <Typography.Text type="secondary">Synapse Type</Typography.Text>
        <Checkbox.Group
          options={synapseTypeOptions}
          value={filters.synapseTypes}
          onChange={(synapseTypes: Array<string>) => onChangeFilters({ synapseTypes })}
          // Stack the (potentially many) type options vertically and let long lists scroll.
          style={{
            display: "flex",
            flexDirection: "column",
            gap: 4,
            maxHeight: 160,
            overflowY: "auto",
          }}
        />
      </Flex>
    </Flex>
  );
}

export function useConnectomeFilters(
  connectomeData: ConnectomeData | null,
  availableSynapseTypes: string[],
) {
  const [filters, setFilters] = useState<ConnectomeFiltersType>(() => ({
    ...defaultFilters,
    synapseTypes: availableSynapseTypes,
  }));

  // Keep the synapse type selection in sync with the available synapse types by
  // adjusting state during render rather than in an effect.
  // See https://react.dev/learn/you-might-not-need-an-effect.
  const [prevAvailableSynapseTypes, setPrevAvailableSynapseTypes] = useState(availableSynapseTypes);
  if (prevAvailableSynapseTypes !== availableSynapseTypes) {
    setPrevAvailableSynapseTypes(availableSynapseTypes);
    setFilters((oldFilters) => ({
      ...oldFilters,
      synapseTypes: [
        // Keep the previously selected types that are still valid ...
        ...oldFilters.synapseTypes.filter((type) => availableSynapseTypes.includes(type)),
        // ... and select any newly added types.
        ...availableSynapseTypes.filter((type) => !prevAvailableSynapseTypes.includes(type)),
      ],
    }));
  }

  const filteredConnectomeData = useMemo(
    () => getFilteredConnectomeData(connectomeData, filters, availableSynapseTypes.length),
    [connectomeData, filters, availableSynapseTypes.length],
  );
  const filterProps: FilterProps = {
    filters,
    availableSynapseTypes,
    onChangeFilters: (update) => setFilters((previous) => ({ ...previous, ...update })),
  };
  return { filteredConnectomeData, filterProps };
}

function ConnectomeFilters({
  filters,
  availableSynapseTypes,
  onChangeFilters,
  disabled,
}: FilterProps & { disabled: boolean }) {
  const resetFilters = () =>
    onChangeFilters({ ...defaultFilters, synapseTypes: availableSynapseTypes });
  const isSynapseTypeFilterAvailable = availableSynapseTypes.length;
  const isSynapseTypeFiltered = filters.synapseTypes.length !== availableSynapseTypes.length;
  const isSynapseDirectionFiltered =
    filters.synapseDirections.length !== defaultFilters.synapseDirections.length;
  const isAnyFilterActive = isSynapseTypeFiltered || isSynapseDirectionFiltered;

  return (
    <Tooltip title="Configure Filters">
      <Popover
        content={() => (
          <FilterSettings
            filters={filters}
            availableSynapseTypes={availableSynapseTypes}
            isAnyFilterActive={isAnyFilterActive}
            onChangeFilters={onChangeFilters}
            onReset={resetFilters}
          />
        )}
        trigger="click"
      >
        <ButtonComponent
          disabled={disabled || !isSynapseTypeFilterAvailable}
          icon={
            <FilterOutlined
              style={
                isAnyFilterActive
                  ? {
                      color: "var(--ant-color-error)",
                    }
                  : {}
              }
            />
          }
          title="Configure Filters"
          variant="text"
          color="default"
        />
      </Popover>
    </Tooltip>
  );
}

export default ConnectomeFilters;
