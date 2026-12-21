import { App } from "antd";
import { useWkSelector } from "libs/react_hooks";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useDispatch } from "react-redux";
import { enforceSkeletonTracing } from "viewer/model/accessors/skeletontracing_accessor";
import {
  deselectActiveTreeGroupAction,
  setActiveTreeAction,
  setActiveTreeGroupAction,
} from "viewer/model/actions/skeletontracing_actions";
import { getMultiSelectTreeUpdate } from "../tree_selection";

export type TreeSelection = {
  selectedTreeIds: number[];
  selectSingleTree: (treeId: number) => void;
  multiSelectTree: (treeId: number) => void;
  selectTrees: (treeIds: number[]) => void;
  selectGroup: (groupId: number) => void;
  deselectAllTrees: () => void;
};

/*
 * Manages which trees are selected in the tab. The selection follows the active tree
 * (which can change through actions outside of this tab), but supports transient
 * multi- and range-selections on top of it.
 */
export function useTreeSelection(): TreeSelection {
  const dispatch = useDispatch();
  const { modal } = App.useApp();
  const activeTreeId = useWkSelector((state) => state.localSkeletonState.activeTreeId);
  const trees = useWkSelector((state) => enforceSkeletonTracing(state.annotation).trees);
  const [storedSelectedTreeIds, setSelectedTreeIds] = useState<number[]>(
    activeTreeId != null ? [activeTreeId] : [],
  );
  // Deleted trees drop out of the selection, no matter how they were deleted (e.g., in the
  // toolbar, via undo or by a collaborator).
  const selectedTreeIds = useMemo(() => {
    const existingTreeIds = storedSelectedTreeIds.filter((treeId) => trees.has(treeId));
    return existingTreeIds.length === storedSelectedTreeIds.length
      ? storedSelectedTreeIds
      : existingTreeIds;
  }, [storedSelectedTreeIds, trees]);
  // Multi-selecting dispatches deselectActiveTreeAction (the active tree becomes part
  // of the multi selection instead). That store change must not clear the selection
  // it just created, so the next active-tree sync is suppressed.
  const suppressNextActiveTreeSync = useRef(false);
  useEffect(() => {
    if (suppressNextActiveTreeSync.current) {
      suppressNextActiveTreeSync.current = false;
      return;
    }
    setSelectedTreeIds(activeTreeId != null ? [activeTreeId] : []);
  }, [activeTreeId]);

  const selectSingleTree = useCallback(
    (treeId: number) => {
      setSelectedTreeIds([treeId]);
      dispatch(setActiveTreeAction(treeId));
    },
    [dispatch],
  );

  const multiSelectTree = useCallback(
    (treeId: number) => {
      const update = getMultiSelectTreeUpdate(selectedTreeIds, activeTreeId, treeId);
      setSelectedTreeIds(update.selectedTreeIds);
      if (update.suppressNextActiveTreeSync) {
        suppressNextActiveTreeSync.current = true;
      }
      for (const action of update.actions) {
        dispatch(action);
      }
    },
    [dispatch, selectedTreeIds, activeTreeId],
  );

  const selectTrees = useCallback(
    (treeIds: number[]) => {
      dispatch(deselectActiveTreeGroupAction());
      setSelectedTreeIds(treeIds);
    },
    [dispatch],
  );

  const deselectAllTrees = useCallback(() => {
    setSelectedTreeIds([]);
  }, []);

  const selectGroup = useCallback(
    (groupId: number) => {
      const activateGroup = () => {
        setSelectedTreeIds([]);
        dispatch(setActiveTreeGroupAction(groupId));
      };

      if (selectedTreeIds.length > 1) {
        modal.confirm({
          title: "Do you really want to select this group?",
          content: `You have ${selectedTreeIds.length} selected Trees. Do you really want to select this group?
        This will deselect all selected trees.`,
          onOk: activateGroup,
          onCancel() {},
        });
      } else {
        activateGroup();
      }
    },
    [dispatch, selectedTreeIds, modal],
  );

  return {
    selectedTreeIds,
    selectSingleTree,
    multiSelectTree,
    selectTrees,
    selectGroup,
    deselectAllTrees,
  };
}
