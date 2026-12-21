import { useWkSelector } from "libs/react_hooks";
import { useCallback } from "react";
import { useDispatch } from "react-redux";
import { updateUserSettingAction } from "viewer/model/actions/settings_actions";
import { setTreeListFiltersAction } from "viewer/model/actions/ui_actions";
import type {
  FilterSortState,
  ListFilterSort,
} from "viewer/view/right_border_tabs/shared/filter_sort/list_filter_sort";
import { getTreeListFilterSort } from "../tree_list_filter_sort";

/*
 * The "Filter and sort" settings of the tree list. The order is a user setting, the filters are
 * kept in the UI state.
 */
export function useTreeListFilterSort(): FilterSortState {
  const dispatch = useDispatch();
  const filterSort = useWkSelector(getTreeListFilterSort);
  const setFilterSort = useCallback(
    ({ sort, ...filters }: ListFilterSort) => {
      if (sort !== filterSort.sort) {
        dispatch(updateUserSettingAction("treeListSort", sort));
      }
      dispatch(setTreeListFiltersAction(filters));
    },
    [dispatch, filterSort.sort],
  );
  return { filterSort, setFilterSort };
}
