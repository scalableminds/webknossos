import {
  createBucketResponseFunction,
  setupWebknossosForTesting,
  type WebknossosTestContext,
} from "test/helpers/apiHelpers";
import { OrthoViews, type Vector3 } from "viewer/constants";
import { getGlobalVoxelSizeFromState } from "viewer/model/accessors/dataset_layer_transformation_accessor";
import { getDisabledInfoForTools } from "viewer/model/accessors/disabled_tool_accessor";
import { AnnotationTool } from "viewer/model/accessors/tool_accessor";
import { calculateGlobalPos, getInputCatcherRect } from "viewer/model/accessors/view_mode_accessor";
import { setPositionAction, setRotationAction } from "viewer/model/actions/flycam_actions";
import { updateUserSettingAction } from "viewer/model/actions/settings_actions";
import { setToolAction } from "viewer/model/actions/ui_actions";
import {
  addToContourListAction,
  finishEditingAction,
  setActiveCellAction,
  startEditingAction,
} from "viewer/model/actions/volumetracing_actions";
import { hasRootSagaCrashed } from "viewer/model/sagas/root_saga";
import { getUnitPerPixel } from "viewer/model/scaleinfo";
import Store from "viewer/store";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const SEGMENT_ID = 2;
const BRUSH_SIZE = 10;
// Is the flycam position. The viewport plane passes through it.
const center: Vector3 = [16, 16, 16];

function brushAtCenter() {
  Store.dispatch(startEditingAction(center, OrthoViews.PLANE_XY));
  Store.dispatch(addToContourListAction(center));
  Store.dispatch(finishEditingAction());
}

/**
 * Returns the voxel that the XY viewport shows at the given distance and angle from its
 * center. The distance is given in the unit of the voxel size.
 */
function getShownVoxel(distanceInUnit: number, angle: number): Vector3 {
  const state = Store.getState();
  const { width, height } = getInputCatcherRect(state, OrthoViews.PLANE_XY);
  const unitPerPixel = getUnitPerPixel(getGlobalVoxelSizeFromState(state), state.flycam.zoomStep);
  const distanceInPixels = distanceInUnit / unitPerPixel;
  const { floating } = calculateGlobalPos(
    state,
    {
      x: width / 2 + distanceInPixels * Math.cos(angle),
      y: height / 2 + distanceInPixels * Math.sin(angle),
    },
    OrthoViews.PLANE_XY,
  );
  return floating.map(Math.floor) as Vector3;
}

describe("Brushing in a rotated viewport", () => {
  beforeEach<WebknossosTestContext>(async (context) => {
    await setupWebknossosForTesting(context, "volume");
    vi.mocked(context.mocks.Request).sendJSONReceiveArraybufferWithHeaders.mockImplementation(
      createBucketResponseFunction({ volumeTracingId: "uint16", color: "uint8" }, 0, 5),
    );
    await context.api.data.reloadAllBuckets();
    Store.dispatch(updateUserSettingAction("brushSize", BRUSH_SIZE));
    Store.dispatch(setPositionAction(center));
    Store.dispatch(setToolAction(AnnotationTool.BRUSH));
    Store.dispatch(setActiveCellAction(BigInt(SEGMENT_ID)));
  });

  afterEach<WebknossosTestContext>(async (context) => {
    expect(hasRootSagaCrashed()).toBe(false);
    await context.api.tracing.save();
    expect(hasRootSagaCrashed()).toBe(false);
    context.tearDownPullQueues();
  });

  it("enables the brush tools, but not the other volume tools", () => {
    Store.dispatch(setRotationAction([30, 40, 0]));
    const disabledInfo = getDisabledInfoForTools(Store.getState());
    expect(disabledInfo[AnnotationTool.BRUSH.id].isDisabled).toBe(false);
    expect(disabledInfo[AnnotationTool.ERASE_BRUSH.id].isDisabled).toBe(false);
    expect(disabledInfo[AnnotationTool.TRACE.id].isDisabled).toBe(true);
    expect(disabledInfo[AnnotationTool.FILL_CELL.id].isDisabled).toBe(true);
  });

  it<WebknossosTestContext>("paints a slice of the viewport plane for a rotation by 90° around x", async ({
    api,
  }) => {
    Store.dispatch(setRotationAction([90, 0, 0]));
    brushAtCenter();

    const layerName = api.data.getVolumeTracingLayerIds()[0];
    const valueAt = (position: Vector3) => api.data.getDataValue(layerName, position);
    // The XY viewport shows the XZ plane through the center.
    expect(await valueAt([16, 16, 16])).toBe(SEGMENT_ID);
    expect(await valueAt([19, 16, 16])).toBe(SEGMENT_ID);
    expect(await valueAt([16, 16, 17])).toBe(SEGMENT_ID);
    expect(await valueAt([16, 15, 16])).toBe(0);
    expect(await valueAt([16, 17, 16])).toBe(0);
  });

  it<WebknossosTestContext>("paints the voxels that an obliquely rotated viewport shows within the brush", async ({
    api,
  }) => {
    Store.dispatch(setRotationAction([30, 40, 0]));
    brushAtCenter();

    const layerName = api.data.getVolumeTracingLayerIds()[0];
    const valueAt = (position: Vector3) => api.data.getDataValue(layerName, position);
    const voxelSize = getGlobalVoxelSizeFromState(Store.getState());
    const radiusInUnit = (BRUSH_SIZE * getUnitPerPixel(voxelSize)) / 2;
    for (let step = 0; step < 12; step++) {
      const angle = (step * Math.PI) / 6;
      // A shown voxel's center lies at most half a voxel diagonal (16 nm here) away from
      // the shown point. So, the voxels shown well within the brush are painted, and the
      // ones shown far outside of it are not.
      expect(await valueAt(getShownVoxel(0.6 * radiusInUnit, angle))).toBe(SEGMENT_ID);
      expect(await valueAt(getShownVoxel(2 * radiusInUnit, angle))).toBe(0);
    }
    expect(await valueAt(getShownVoxel(0, 0))).toBe(SEGMENT_ID);
  });
});
