import update from "immutability-helper";
import { initialState } from "test/fixtures/skeletontracing_object";
import { getValidZoomRangeForUser } from "viewer/model/accessors/flycam_accessor";
import { getTDViewZoom } from "viewer/model/accessors/view_mode_accessor";
import { zoomTDViewAction } from "viewer/model/actions/view_mode_actions";
import ViewModeReducer from "viewer/model/reducers/view_mode_reducer";
import type { WebknossosState } from "viewer/store";
import { describe, expect, it } from "vitest";

const viewportSize = 400;

function getStateWithTDCameraWidth(width: number): WebknossosState {
  return update(initialState, {
    viewModeData: {
      plane: {
        tdCamera: {
          $merge: { left: -width / 2, right: width / 2, top: width / 2, bottom: -width / 2 },
        },
        inputCatcherRects: {
          TDView: { $set: { top: 0, left: 0, width: viewportSize, height: viewportSize } },
        },
      },
    },
  });
}

function zoomIn(state: WebknossosState, steps: number): WebknossosState {
  for (let i = 0; i < steps; i++) {
    state = ViewModeReducer(
      state,
      zoomTDViewAction(1, { x: 100, y: 300 }, viewportSize, viewportSize),
    );
  }
  return state;
}

describe("ViewModeReducer", () => {
  it("should zoom the 3D viewport in", () => {
    const state = getStateWithTDCameraWidth(100000);
    const newState = zoomIn(state, 1);
    expect(getTDViewZoom(newState) / getTDViewZoom(state)).toBeCloseTo(0.9, 10);
  });

  it("should not zoom the 3D viewport in beyond the minimum zoom of the 2D viewports", () => {
    const [minZoom] = getValidZoomRangeForUser(initialState);
    const state = zoomIn(getStateWithTDCameraWidth(100000), 500);
    expect(getTDViewZoom(state) / minZoom).toBeCloseTo(1, 10);
    // Zooming in at the limit must neither zoom nor pan the camera.
    expect(zoomIn(state, 1).viewModeData.plane.tdCamera).toEqual(state.viewModeData.plane.tdCamera);
  });

  it("should not change the 3D camera if the 3D viewport is hidden", () => {
    const state = update(getStateWithTDCameraWidth(100000), {
      viewModeData: {
        plane: { inputCatcherRects: { TDView: { $merge: { width: 0, height: 0 } } } },
      },
    });
    const newState = ViewModeReducer(state, zoomTDViewAction(1, null, 0, 0));
    expect(newState).toBe(state);
  });

  it("should ignore a NaN zoom value", () => {
    const state = getStateWithTDCameraWidth(100000);
    const newState = ViewModeReducer(
      state,
      zoomTDViewAction(Number.NaN, null, viewportSize, viewportSize),
    );
    expect(newState).toBe(state);
  });

  it("should allow zooming out if the 3D viewport is zoomed in beyond the limit", () => {
    const [minZoom] = getValidZoomRangeForUser(initialState);
    const state = getStateWithTDCameraWidth(1e-6);
    expect(getTDViewZoom(state)).toBeLessThan(minZoom);
    expect(zoomIn(state, 1).viewModeData.plane.tdCamera).toEqual(state.viewModeData.plane.tdCamera);
    const zoomedOutState = ViewModeReducer(
      state,
      zoomTDViewAction(-1, null, viewportSize, viewportSize),
    );
    expect(getTDViewZoom(zoomedOutState)).toBeGreaterThan(getTDViewZoom(state));
  });
});
