import { keepPreviousData } from "@tanstack/react-query";
import { useQueryWithErrorHandling, useWkSelector } from "libs/react_hooks";
import { useState } from "react";
import type { APISegmentationLayer } from "types/api_types";
import { getConnectomeDataForLayer } from "viewer/model/accessors/connectome_accessor";
import { fetchConnectomeData } from "viewer/view/right_border_tabs/connectome_tab/connectome_data_utils";

const NO_ACTIVE_AGGLOMERATE_IDS: Array<bigint> = [];
const NO_SYNAPSE_TYPES: Array<string> = [];

// Fetches the synapses of the active agglomerates from the current connectome file
// and holds the resulting connectome data as well as the checked/expanded state
// of the synapse tree.
export default function useConnectomeData(
  segmentationLayer: APISegmentationLayer | null | undefined,
) {
  const layerName = segmentationLayer?.name;
  const dataset = useWkSelector((state) => state.dataset);
  const currentConnectomeFile = useWkSelector((state) =>
    layerName != null ? getConnectomeDataForLayer(state, layerName).currentConnectomeFile : null,
  );
  const activeAgglomerateIds =
    useWkSelector((state) =>
      layerName != null ? getConnectomeDataForLayer(state, layerName).activeAgglomerateIds : null,
    ) ?? NO_ACTIVE_AGGLOMERATE_IDS;

  const enabled =
    segmentationLayer != null && currentConnectomeFile != null && activeAgglomerateIds.length > 0;

  const { data, isPlaceholderData, isError } = useQueryWithErrorHandling(
    {
      queryKey: [
        "synapsesOfAgglomerates",
        dataset.id,
        layerName,
        currentConnectomeFile?.connectomeFileName,
        activeAgglomerateIds,
      ],
      queryFn: () => {
        if (segmentationLayer == null || currentConnectomeFile == null) {
          // Guaranteed by the enabled flag, but TS cannot infer this in the closure
          throw new Error("Cannot fetch connectome data without a layer and connectome file.");
        }
        return fetchConnectomeData(
          dataset,
          segmentationLayer,
          currentConnectomeFile,
          activeAgglomerateIds,
        );
      },
      enabled,
      // Keep showing the previous synapses while a new selection is loading so that
      // the tree sync only needs to apply a minimal diff once the new data arrives.
      // Another layer's synapses and agglomerates don't belong in this layer's skeleton.
      placeholderData: (previousData, previousQuery) =>
        previousQuery?.queryKey[2] === layerName ? keepPreviousData(previousData) : undefined,
      refetchOnWindowFocus: false,
      // The synapse data of a selection can be large. Override the app-wide
      // gcTime of Infinity so that inactive selections are evicted from memory.
      gcTime: 5 * 60 * 1000,
      // Don't persist the potentially large synapse data to localStorage
      meta: { persist: false },
    },
    "Failed to load the synapses of the selected segment(s).",
  );

  // Keep the old selection with the placeholder data until the new query resolves.
  const selectionKey = enabled
    ? JSON.stringify([
        dataset.id,
        layerName,
        currentConnectomeFile.connectomeFileName,
        activeAgglomerateIds.join(","),
      ])
    : null;
  const [initializedKey, setInitializedKey] = useState<string | null>(null);
  const [checkedIds, setCheckedIds] = useState<bigint[]>([]);
  if (selectionKey !== initializedKey && (!enabled || (data && !isPlaceholderData))) {
    setInitializedKey(selectionKey);
    setCheckedIds(enabled ? [...new Set(activeAgglomerateIds)] : []);
  }

  function onCheck(id: bigint, checked: boolean) {
    setCheckedIds((previous) =>
      checked ? [...previous, id] : previous.filter((other) => other !== id),
    );
  }

  // While a new selection is loading, data still holds the previous selection's
  // synapses (see placeholderData above). When no selection is active, derive null
  // so that the tree sync hooks remove the loaded trees.
  const connectomeData = enabled && data != null ? data.connectomeData : null;
  const availableSynapseTypes = data?.availableSynapseTypes ?? NO_SYNAPSE_TYPES;
  const isLoading = enabled && !isError && (data == null || isPlaceholderData);

  return {
    connectomeData,
    availableSynapseTypes,
    checkedIds,
    onCheck,
    selectionKey,
    isLoading,
    currentConnectomeFile,
    activeAgglomerateIds,
  };
}
