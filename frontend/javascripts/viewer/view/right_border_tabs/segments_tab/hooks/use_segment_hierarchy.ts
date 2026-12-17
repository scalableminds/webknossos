import { useWkSelector } from "libs/react_hooks";
import { useMemo } from "react";
import { getVisibleSegmentationLayer } from "viewer/model/accessors/dataset_accessor";
import {
  getMeshesForCurrentAdditionalCoordinates,
  getVisibleSegments,
} from "viewer/model/accessors/volumetracing_accessor";
import { buildSegmentHierarchy, type SegmentsHierarchy } from "../hierarchy";
import { useSegmentListFilterSort } from "./use_segment_list_filter_sort";

/*
 * Derives the antd-consumable segment hierarchy (plus all key sets derived from it)
 * for the visible segmentation layer from the Redux store in a single memoized pass.
 * The "Filter and sort" settings of the layer decide the order and the shown segments.
 */
export function useSegmentHierarchy(): SegmentsHierarchy {
  const segments = useWkSelector((state) => getVisibleSegments(state).segments);
  const segmentGroups = useWkSelector((state) => getVisibleSegments(state).segmentGroups);
  const { filterSort } = useSegmentListFilterSort();
  const isFilteringByMesh = filterSort.quickFilters.includes("meshLoaded");
  // Only subscribed to while the "Mesh loaded" filter is active, so that loading meshes
  // doesn't rebuild the hierarchy otherwise.
  const meshes = useWkSelector((state) => {
    if (!isFilteringByMesh) return null;
    const layer = getVisibleSegmentationLayer(state);
    return layer != null ? getMeshesForCurrentAdditionalCoordinates(state, layer.name) : null;
  });

  return useMemo(
    () => buildSegmentHierarchy(segments, segmentGroups, filterSort, meshes),
    [segments, segmentGroups, filterSort, meshes],
  );
}
