import type { Action } from "viewer/model/actions/actions";
import {
  deselectActiveTreeAction,
  deselectActiveTreeGroupAction,
  setActiveTreeAction,
} from "viewer/model/actions/skeletontracing_actions";

export type MultiSelectTreeUpdate = {
  selectedTreeIds: number[];
  actions: Action[];
  // Set when one of the actions changes the active tree, but the selection must not
  // follow that change.
  suppressNextActiveTreeSync: boolean;
};

/*
 * Toggles a tree in the multi selection (Ctrl/Cmd-click) and returns the new selection
 * together with the store actions that keep the active tree in sync with it.
 */
export function getMultiSelectTreeUpdate(
  selectedTreeIds: number[],
  activeTreeId: number | null | undefined,
  treeId: number,
): MultiSelectTreeUpdate {
  if (selectedTreeIds.includes(treeId)) {
    const remainingTreeIds = selectedTreeIds.filter((id) => id !== treeId);
    if (remainingTreeIds.length === 1) {
      // Only one tree remains selected -> make it the active tree again. Keep it in the
      // selection explicitly: if it already is the active tree, the store does not change
      // and the selection would not be synced from it. Activating it again would reset
      // its active node, so that is skipped.
      const [remainingTreeId] = remainingTreeIds;
      return {
        selectedTreeIds: remainingTreeIds,
        actions: remainingTreeId === activeTreeId ? [] : [setActiveTreeAction(remainingTreeId)],
        suppressNextActiveTreeSync: false,
      };
    }
    if (treeId === activeTreeId) {
      // A deselected tree must not stay active. Clearing it in the store must not clear
      // the remaining selection, though.
      return {
        selectedTreeIds: remainingTreeIds,
        actions: [deselectActiveTreeAction()],
        suppressNextActiveTreeSync: true,
      };
    }
    return {
      selectedTreeIds: remainingTreeIds,
      actions: [],
      suppressNextActiveTreeSync: false,
    };
  }

  if (selectedTreeIds.length === 0 && activeTreeId != null && activeTreeId !== treeId) {
    // The first multi-selected tree also pulls the active tree into the selection. The
    // active tree is deselected in the store, which must not clear this selection.
    return {
      selectedTreeIds: [treeId, activeTreeId],
      actions: [deselectActiveTreeGroupAction(), deselectActiveTreeAction()],
      suppressNextActiveTreeSync: true,
    };
  }

  return {
    selectedTreeIds: [...selectedTreeIds, treeId],
    actions: [deselectActiveTreeGroupAction()],
    suppressNextActiveTreeSync: false,
  };
}
