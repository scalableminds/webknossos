import {
  deselectActiveTreeAction,
  deselectActiveTreeGroupAction,
  setActiveTreeAction,
} from "viewer/model/actions/skeletontracing_actions";
import { getMultiSelectTreeUpdate } from "viewer/view/right_border_tabs/skeleton_tab/tree_selection";
import { describe, expect, it } from "vitest";

describe("getMultiSelectTreeUpdate", () => {
  it("adds a tree to the selection that contains the active tree", () => {
    expect(getMultiSelectTreeUpdate([1], 1, 2)).toEqual({
      selectedTreeIds: [1, 2],
      actions: [deselectActiveTreeGroupAction()],
      suppressNextActiveTreeSync: false,
    });
  });

  it("keeps the active tree selected when the other tree is deselected again", () => {
    // Regression test: the remaining tree already is the active tree, so the store does
    // not change and the selection must not rely on being synced from it.
    // Activating it again would reset its active node, so no action is dispatched.
    expect(getMultiSelectTreeUpdate([1, 2], 1, 2)).toEqual({
      selectedTreeIds: [1],
      actions: [],
      suppressNextActiveTreeSync: false,
    });
  });

  it("activates the remaining tree when the active tree is deselected", () => {
    expect(getMultiSelectTreeUpdate([1, 2], 1, 1)).toEqual({
      selectedTreeIds: [2],
      actions: [setActiveTreeAction(2)],
      suppressNextActiveTreeSync: false,
    });
  });

  it("pulls the active tree into an empty selection", () => {
    expect(getMultiSelectTreeUpdate([], 1, 2)).toEqual({
      selectedTreeIds: [2, 1],
      actions: [deselectActiveTreeGroupAction(), deselectActiveTreeAction()],
      suppressNextActiveTreeSync: true,
    });
  });

  it("removes a tree from a larger selection without touching the active tree", () => {
    expect(getMultiSelectTreeUpdate([1, 2, 3], null, 2)).toEqual({
      selectedTreeIds: [1, 3],
      actions: [],
      suppressNextActiveTreeSync: false,
    });
  });

  it("deselects the active tree when it was the only selected tree", () => {
    expect(getMultiSelectTreeUpdate([1], 1, 1)).toEqual({
      selectedTreeIds: [],
      actions: [deselectActiveTreeAction()],
      suppressNextActiveTreeSync: true,
    });
  });

  it("deselects the active tree in the store when it is removed from a larger selection", () => {
    expect(getMultiSelectTreeUpdate([1, 2, 3], 1, 1)).toEqual({
      selectedTreeIds: [2, 3],
      actions: [deselectActiveTreeAction()],
      suppressNextActiveTreeSync: true,
    });
  });

  it("does not select the active tree twice when it is Ctrl-clicked with an empty selection", () => {
    expect(getMultiSelectTreeUpdate([], 1, 1)).toEqual({
      selectedTreeIds: [1],
      actions: [deselectActiveTreeGroupAction()],
      suppressNextActiveTreeSync: false,
    });
  });
});
