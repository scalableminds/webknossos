import { useWkSelector } from "libs/react_hooks";
import { useCallback } from "react";
import { useDispatch } from "react-redux";
import { getVisibleSegmentationLayer } from "viewer/model/accessors/dataset_accessor";
import { setSegmentListFilterSortAction } from "viewer/model/actions/ui_actions";
import type {
  FilterSortState,
  ListFilterSort,
} from "viewer/view/right_border_tabs/shared/filter_sort/list_filter_sort";
import { DEFAULT_SEGMENT_LIST_FILTER_SORT } from "../segment_list_filter_sort";

/*
 * The "Filter and sort" settings of the segment list for the visible segmentation layer.
 */
export function useSegmentListFilterSort(): FilterSortState {
  const dispatch = useDispatch();
  const layerName = useWkSelector((state) => getVisibleSegmentationLayer(state)?.name);
  const filterSort = useWkSelector((state) =>
    layerName != null
      ? (state.uiInformation.segmentListFilterSortByLayer[layerName] ??
        DEFAULT_SEGMENT_LIST_FILTER_SORT)
      : DEFAULT_SEGMENT_LIST_FILTER_SORT,
  );
  const setFilterSort = useCallback(
    (newFilterSort: ListFilterSort) => {
      if (layerName != null) {
        dispatch(setSegmentListFilterSortAction(layerName, newFilterSort));
      }
    },
    [dispatch, layerName],
  );
  return { filterSort, setFilterSort };
}
