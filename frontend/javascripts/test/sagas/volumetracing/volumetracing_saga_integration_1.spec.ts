/*
 * Also have a look at the sibling module volumetracing_saga_integration_2.spec.ts.
 * The tests are split into two modules to allow for isolated parallelization and thus
 * increased performance.
 */
import { V3 } from "libs/mjs";
import max from "lodash-es/max";
import {
  createBucketResponseFunction,
  setupWebknossosForTesting,
  type WebknossosTestContext,
} from "test/helpers/apiHelpers";
import {
  ContourModeEnum,
  OrthoViews,
  OverwriteModeEnum,
  type Vector3,
  type Vector4,
} from "viewer/constants";
import {
  handleEndForDrawOrErase,
  handleEraseStart,
} from "viewer/controller/combinations/volume_handlers";
import { AnnotationTool } from "viewer/model/accessors/tool_accessor";
import { setLayerTransformsAction } from "viewer/model/actions/dataset_actions";
import { setPositionAction, setZoomStepAction } from "viewer/model/actions/flycam_actions";
import { dispatchRedoAsync, dispatchUndoAsync } from "viewer/model/actions/save_actions";
import { updateUserSettingAction } from "viewer/model/actions/settings_actions";
import { setToolAction } from "viewer/model/actions/ui_actions";
import {
  addToContourListAction,
  batchUpdateGroupsAndSegmentsAction,
  clickSegmentAction,
  finishEditingAction,
  removeSegmentAction,
  resetContourAction,
  setActiveCellAction,
  setContourTracingModeAction,
  setSegmentGroupsAction,
  startEditingAction,
  updateSegmentAction,
} from "viewer/model/actions/volumetracing_actions";
import BoundingBox from "viewer/model/bucket_data_handling/bounding_box";
import Dimensions from "viewer/model/dimensions";
import { hasRootSagaCrashed } from "viewer/model/sagas/root_saga";
import Store from "viewer/store";
import { MISSING_GROUP_ID } from "viewer/view/right_border_tabs/shared/tree_hierarchy_view_helpers";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

function translationMatrix([x, y, z]: Vector3) {
  return [
    [1, 0, 0, x],
    [0, 1, 0, y],
    [0, 0, 1, z],
    [0, 0, 0, 1],
  ] as [Vector4, Vector4, Vector4, Vector4];
}

describe("Volume Tracing", () => {
  beforeEach<WebknossosTestContext>(async (context) => {
    await setupWebknossosForTesting(context, "volume");
  });

  afterEach<WebknossosTestContext>(async (context) => {
    expect(hasRootSagaCrashed()).toBe(false);
    // Saving after each test and checking that the root saga didn't crash,
    // ensures that each test is cleanly exited. Without it weird output can
    // occur (e.g., a promise gets resolved which interferes with the next test).
    await context.api.tracing.save();
    expect(hasRootSagaCrashed()).toBe(false);
    context.tearDownPullQueues();
  });

  it<WebknossosTestContext>("Brushing with undo and garbage collection", async ({ api, mocks }) => {
    const oldCellId = 11;

    vi.mocked(mocks.Request).sendJSONReceiveArraybufferWithHeaders.mockImplementation(
      createBucketResponseFunction({ volumeTracingId: "uint16", color: "uint8" }, oldCellId, 5),
    );

    // Reload buckets which might have already been loaded before swapping the sendJSONReceiveArraybufferWithHeaders
    // function.
    await api.data.reloadAllBuckets();

    const paintCenter = [0, 0, 0] as Vector3;
    const brushSize = 10;
    const newCellId = 2n;
    const volumeTracingLayerName = api.data.getVolumeTracingLayerIds()[0];

    Store.dispatch(updateUserSettingAction("brushSize", brushSize));
    Store.dispatch(setPositionAction([0, 0, 0]));
    Store.dispatch(setToolAction(AnnotationTool.BRUSH));
    // Brush with ${newCellId}
    Store.dispatch(setActiveCellAction(newCellId));
    Store.dispatch(startEditingAction(paintCenter, OrthoViews.PLANE_XY));
    Store.dispatch(addToContourListAction(paintCenter));
    Store.dispatch(finishEditingAction());
    // Brush with ${newCellId + 1}
    Store.dispatch(setActiveCellAction(newCellId + 1n));
    Store.dispatch(startEditingAction(paintCenter, OrthoViews.PLANE_XY));
    Store.dispatch(addToContourListAction(paintCenter));
    Store.dispatch(finishEditingAction());

    expect(
      await api.data.getDataValue(volumeTracingLayerName, paintCenter),
      "Before undo, there should be newCellId + 1",
    ).toBe(Number(newCellId) + 1);

    await api.tracing.save();

    vi.mocked(mocks.Request).sendJSONReceiveArraybufferWithHeaders.mockImplementation(
      createBucketResponseFunction(
        { volumeTracingId: "uint16", color: "uint8" },
        Number(newCellId) + 1,
        5,
      ),
    );

    const cube = api.data.model.getCubeByLayerName(volumeTracingLayerName);
    cube.removeAllBuckets();

    await dispatchUndoAsync(Store.dispatch);

    expect(await api.data.getDataValue(volumeTracingLayerName, paintCenter)).toBe(
      Number(newCellId),
    );

    await dispatchRedoAsync(Store.dispatch);
    expect(await api.data.getDataValue(volumeTracingLayerName, paintCenter)).toBe(
      Number(newCellId) + 1,
    );
  });

  it<WebknossosTestContext>("Brushing does not paint outside of the bounding box of the volume layer", async ({
    api,
    mocks,
  }) => {
    const oldCellId = 11;
    vi.mocked(mocks.Request).sendJSONReceiveArraybufferWithHeaders.mockImplementation(
      createBucketResponseFunction({ volumeTracingId: "uint16", color: "uint8" }, oldCellId, 5),
    );
    await api.data.reloadAllBuckets();
    const layerName = api.data.getVolumeTracingLayerIds()[0];
    // Usually set from the tracing's bounding box (e.g., a task bounding box).
    // Its x border lies within the first bucket, which is thus only partially contained.
    const cube = api.data.model.getCubeByLayerName(layerName);
    cube.boundingBox = new BoundingBox({ min: [0, 0, 0], max: [8, 64, 64] });

    const newCellId = 2n;
    Store.dispatch(updateUserSettingAction("brushSize", 100));
    Store.dispatch(setToolAction(AnnotationTool.BRUSH));
    Store.dispatch(setActiveCellAction(newCellId));
    const brushAt = (position: Vector3) => {
      Store.dispatch(setPositionAction(position));
      Store.dispatch(startEditingAction(position, OrthoViews.PLANE_XY));
      Store.dispatch(addToContourListAction(position));
      Store.dispatch(finishEditingAction());
    };

    brushAt([8, 5, 5]);
    expect(await api.data.getDataValue(layerName, [7, 5, 5])).toBe(Number(newCellId));
    expect(await api.data.getDataValue(layerName, [8, 5, 5])).toBe(oldCellId);

    brushAt([20, 5, 5]);
    expect(await api.data.getDataValue(layerName, [20, 5, 5])).toBe(oldCellId);
  });

  it<WebknossosTestContext>("Brushing a layer that is rotated by 90° paints a slice of the rotated plane", async ({
    api,
    mocks,
  }) => {
    vi.mocked(mocks.Request).sendJSONReceiveArraybufferWithHeaders.mockImplementation(
      createBucketResponseFunction({ volumeTracingId: "uint16", color: "uint8" }, 0, 5),
    );
    await api.data.reloadAllBuckets();
    const layerName = api.data.getVolumeTracingLayerIds()[0];
    // Rotates the layer by 90° around the x axis through [16, 16, 16]: the layer's
    // y axis becomes the rendered z axis. So, the rendered XY plane is a layer XZ plane.
    const center: Vector3 = [16, 16, 16];
    Store.dispatch(
      setLayerTransformsAction(layerName, [
        { type: "affine", matrix: translationMatrix(V3.scale(center, -1)) },
        {
          type: "affine",
          matrix: [
            [1, 0, 0, 0],
            [0, 0, -1, 0],
            [0, 1, 0, 0],
            [0, 0, 0, 1],
          ],
        },
        { type: "affine", matrix: translationMatrix(center) },
      ]),
    );

    const newCellId = 2n;
    Store.dispatch(updateUserSettingAction("brushSize", 10));
    Store.dispatch(setPositionAction(center));
    Store.dispatch(setToolAction(AnnotationTool.BRUSH));
    Store.dispatch(setActiveCellAction(newCellId));
    // The rotation maps the center onto itself.
    Store.dispatch(startEditingAction(center, OrthoViews.PLANE_XY));
    Store.dispatch(addToContourListAction(center));
    Store.dispatch(finishEditingAction());

    expect(hasRootSagaCrashed()).toBe(false);
    const valueAt = (position: Vector3) => api.data.getDataValue(layerName, position);
    expect(await valueAt([16, 16, 16])).toBe(Number(newCellId));
    // Expects the voxels within the layer's XZ plane through the center to be painted.
    expect(await valueAt([19, 16, 16])).toBe(Number(newCellId));
    expect(await valueAt([16, 16, 19])).toBe(Number(newCellId));
    // Expects the voxels along the layer's y axis, which is the rendered z axis, to stay
    // unpainted.
    expect(await valueAt([16, 17, 16])).toBe(0);
    expect(await valueAt([16, 15, 16])).toBe(0);
    expect(await valueAt([16, 19, 16])).toBe(0);
  });

  it<WebknossosTestContext>("Brushing a layer whose x axis is mirrored onto the plane axis paints the displayed slice", async ({
    api,
    mocks,
  }) => {
    vi.mocked(mocks.Request).sendJSONReceiveArraybufferWithHeaders.mockImplementation(
      createBucketResponseFunction({ volumeTracingId: "uint16", color: "uint8" }, 0, 5),
    );
    await api.data.reloadAllBuckets();
    const layerName = api.data.getVolumeTracingLayerIds()[0];
    // Rotates the layer by 90° around the y axis through [16, 16, 16]: the rendered z is
    // 32 - x. The XY plane at z = 16 shows the layer slice x = 16, which covers the
    // rendered z range (15, 16], i.e., it lies below the plane.
    const center: Vector3 = [16, 16, 16];
    Store.dispatch(
      setLayerTransformsAction(layerName, [
        { type: "affine", matrix: translationMatrix(V3.scale(center, -1)) },
        {
          type: "affine",
          matrix: [
            [0, 0, 1, 0],
            [0, 1, 0, 0],
            [-1, 0, 0, 0],
            [0, 0, 0, 1],
          ],
        },
        { type: "affine", matrix: translationMatrix(center) },
      ]),
    );

    const newCellId = 2n;
    Store.dispatch(updateUserSettingAction("brushSize", 10));
    Store.dispatch(setPositionAction(center));
    Store.dispatch(setToolAction(AnnotationTool.BRUSH));
    Store.dispatch(setActiveCellAction(newCellId));
    Store.dispatch(startEditingAction(center, OrthoViews.PLANE_XY));
    Store.dispatch(addToContourListAction(center));
    Store.dispatch(finishEditingAction());

    expect(hasRootSagaCrashed()).toBe(false);
    const valueAt = (position: Vector3) => api.data.getDataValue(layerName, position);
    expect(await valueAt([16, 16, 16])).toBe(Number(newCellId));
    expect(await valueAt([16, 19, 19])).toBe(Number(newCellId));
    expect(await valueAt([15, 16, 16])).toBe(0);
    expect(await valueAt([17, 16, 16])).toBe(0);
  });

  it<WebknossosTestContext>("Dragging the brush on a rotated layer paints along the rendered path", async ({
    api,
    mocks,
  }) => {
    vi.mocked(mocks.Request).sendJSONReceiveArraybufferWithHeaders.mockImplementation(
      createBucketResponseFunction({ volumeTracingId: "uint16", color: "uint8" }, 0, 5),
    );
    await api.data.reloadAllBuckets();
    const layerName = api.data.getVolumeTracingLayerIds()[0];
    // Rotates the layer by 90° around the x axis through [16, 16, 16]: the rendered
    // position of a layer position [x, y, z] is [x, 32 - z, y].
    const center: Vector3 = [16, 16, 16];
    Store.dispatch(
      setLayerTransformsAction(layerName, [
        { type: "affine", matrix: translationMatrix(V3.scale(center, -1)) },
        {
          type: "affine",
          matrix: [
            [1, 0, 0, 0],
            [0, 0, -1, 0],
            [0, 1, 0, 0],
            [0, 0, 0, 1],
          ],
        },
        { type: "affine", matrix: translationMatrix(center) },
      ]),
    );

    const newCellId = 2n;
    Store.dispatch(updateUserSettingAction("brushSize", 4));
    Store.dispatch(setPositionAction(center));
    Store.dispatch(setToolAction(AnnotationTool.BRUSH));
    Store.dispatch(setActiveCellAction(newCellId));
    // Drags from the center to the rendered position [26, 6, 16], which is the
    // layer position [26, 16, 26].
    Store.dispatch(startEditingAction(center, OrthoViews.PLANE_XY));
    Store.dispatch(addToContourListAction(center));
    Store.dispatch(addToContourListAction([26, 16, 26]));
    Store.dispatch(finishEditingAction());

    expect(hasRootSagaCrashed()).toBe(false);
    const valueAt = (position: Vector3) => api.data.getDataValue(layerName, position);
    // Expects the end point and the middle of the path to be painted. Both lie far outside
    // of the initial dab.
    expect(await valueAt([26, 16, 26])).toBe(Number(newCellId));
    expect(await valueAt([21, 16, 21])).toBe(Number(newCellId));
    // Expects a voxel off the path within the layer's XZ plane and a voxel off that plane
    // to stay unpainted.
    expect(await valueAt([26, 16, 16])).toBe(0);
    expect(await valueAt([21, 17, 21])).toBe(0);
  });

  it<WebknossosTestContext>("A brush stroke ends when the transform of the layer changes", async ({
    api,
    mocks,
  }) => {
    vi.mocked(mocks.Request).sendJSONReceiveArraybufferWithHeaders.mockImplementation(
      createBucketResponseFunction({ volumeTracingId: "uint16", color: "uint8" }, 0, 5),
    );
    await api.data.reloadAllBuckets();
    const layerName = api.data.getVolumeTracingLayerIds()[0];
    // Rotates the layer by 90° around the x axis through [16, 16, 16], as above.
    const center: Vector3 = [16, 16, 16];
    Store.dispatch(
      setLayerTransformsAction(layerName, [
        { type: "affine", matrix: translationMatrix(V3.scale(center, -1)) },
        {
          type: "affine",
          matrix: [
            [1, 0, 0, 0],
            [0, 0, -1, 0],
            [0, 1, 0, 0],
            [0, 0, 0, 1],
          ],
        },
        { type: "affine", matrix: translationMatrix(center) },
      ]),
    );

    const newCellId = 2n;
    Store.dispatch(updateUserSettingAction("brushSize", 10));
    Store.dispatch(setPositionAction(center));
    Store.dispatch(setToolAction(AnnotationTool.BRUSH));
    Store.dispatch(setActiveCellAction(newCellId));
    Store.dispatch(startEditingAction(center, OrthoViews.PLANE_XY));
    Store.dispatch(addToContourListAction(center));
    // Removes the transform during the stroke, which happens, e.g., when the user switches
    // the segmentation layer to native rendering. The next position is computed without
    // the transform, so mapping it with the transform from pointer-down would paint
    // somewhere else.
    Store.dispatch(setLayerTransformsAction(layerName, null));
    Store.dispatch(addToContourListAction([16, 16, 26]));
    Store.dispatch(finishEditingAction());

    expect(hasRootSagaCrashed()).toBe(false);
    const valueAt = (position: Vector3) => api.data.getDataValue(layerName, position);
    expect(await valueAt([16, 16, 16])).toBe(Number(newCellId));
    expect(await valueAt([16, 16, 26])).toBe(0);
  });

  it<WebknossosTestContext>("Brushing a layer that is translated by half a voxel snaps to the layer's voxels", async ({
    api,
    mocks,
  }) => {
    vi.mocked(mocks.Request).sendJSONReceiveArraybufferWithHeaders.mockImplementation(
      createBucketResponseFunction({ volumeTracingId: "uint16", color: "uint8" }, 0, 5),
    );
    await api.data.reloadAllBuckets();
    const layerName = api.data.getVolumeTracingLayerIds()[0];
    // The layer's voxel centers lie on integers along the rendered x axis. A brush that
    // snapped to the half-integers of the rendered space would be half a voxel off.
    Store.dispatch(
      setLayerTransformsAction(layerName, [
        { type: "affine", matrix: translationMatrix([0.5, 0, 0]) },
      ]),
    );

    const newCellId = 2n;
    // A brush of size 1 paints exactly the hovered voxel, if it's centered on it.
    Store.dispatch(updateUserSettingAction("brushSize", 1));
    Store.dispatch(setPositionAction([16, 16, 16]));
    Store.dispatch(setToolAction(AnnotationTool.BRUSH));
    Store.dispatch(setActiveCellAction(newCellId));
    const floatingPosition: Vector3 = [16.3, 16.4, 16];
    Store.dispatch(startEditingAction([16, 16, 16], OrthoViews.PLANE_XY, floatingPosition));
    Store.dispatch(addToContourListAction([16, 16, 16], floatingPosition));
    Store.dispatch(finishEditingAction());

    expect(hasRootSagaCrashed()).toBe(false);
    const valueAt = (position: Vector3) => api.data.getDataValue(layerName, position);
    expect(await valueAt([16, 16, 16])).toBe(Number(newCellId));
    expect(await valueAt([15, 16, 16])).toBe(0);
    expect(await valueAt([17, 16, 16])).toBe(0);
  });

  it<WebknossosTestContext>("Brushing an obliquely rotated layer paints every voxel that the viewport plane cuts through", async ({
    api,
    mocks,
  }) => {
    vi.mocked(mocks.Request).sendJSONReceiveArraybufferWithHeaders.mockImplementation(
      createBucketResponseFunction({ volumeTracingId: "uint16", color: "uint8" }, 0, 5),
    );
    await api.data.reloadAllBuckets();
    const layerName = api.data.getVolumeTracingLayerIds()[0];
    // Rotates the layer by 30° around the x axis through [16, 16, 16]. The plane does
    // not pass through the center of the hovered voxel, but the brush must still paint
    // the voxels that the plane cuts through, since these are the ones that are shown.
    const center: Vector3 = [16, 16, 16];
    const [cos, sin] = [Math.cos(Math.PI / 6), Math.sin(Math.PI / 6)];
    Store.dispatch(
      setLayerTransformsAction(layerName, [
        { type: "affine", matrix: translationMatrix(V3.scale(center, -1)) },
        {
          type: "affine",
          matrix: [
            [1, 0, 0, 0],
            [0, cos, -sin, 0],
            [0, sin, cos, 0],
            [0, 0, 0, 1],
          ],
        },
        { type: "affine", matrix: translationMatrix(center) },
      ]),
    );

    const newCellId = 2n;
    Store.dispatch(updateUserSettingAction("brushSize", 10));
    Store.dispatch(setPositionAction(center));
    Store.dispatch(setToolAction(AnnotationTool.BRUSH));
    Store.dispatch(setActiveCellAction(newCellId));
    Store.dispatch(startEditingAction(center, OrthoViews.PLANE_XY));
    Store.dispatch(addToContourListAction(center));
    Store.dispatch(finishEditingAction());

    expect(hasRootSagaCrashed()).toBe(false);
    const valueAt = (position: Vector3) => api.data.getDataValue(layerName, position);
    // Samples the rendered plane z = 16 within the brush and maps each sample back into
    // the layer. The voxel that contains the sample is what the viewport shows there.
    const shownVoxels = new Map<string, Vector3>();
    for (let u = -2.5; u <= 2.5; u += 0.25) {
      for (let v = -2.5; v <= 2.5; v += 0.25) {
        if (u * u + v * v > 2.5 * 2.5) continue;
        const voxel = [16 + u, 16 + cos * v, 16 - sin * v].map(Math.floor) as Vector3;
        shownVoxels.set(voxel.join(","), voxel);
      }
    }
    expect(shownVoxels.size).toBeGreaterThan(20);
    for (const voxel of shownVoxels.values()) {
      expect(await valueAt(voxel), `voxel ${voxel}`).toBe(Number(newCellId));
    }
    // Voxels whose centers are more than half their extent away from the plane are not cut by it.
    expect(await valueAt([16, 16, 17])).toBe(0);
    expect(await valueAt([16, 15, 15])).toBe(0);
  });

  it<WebknossosTestContext>("Erasing with overwrite-empty removes only the active segment", async ({
    api,
    mocks,
  }) => {
    const existingCellId = 11;
    vi.mocked(mocks.Request).sendJSONReceiveArraybufferWithHeaders.mockImplementation(
      createBucketResponseFunction(
        { volumeTracingId: "uint16", color: "uint8" },
        existingCellId,
        5,
      ),
    );
    await api.data.reloadAllBuckets();
    const layerName = api.data.getVolumeTracingLayerIds()[0];
    const position: Vector3 = [0, 0, 0];
    // Loads the bucket, as rendering it would. The check only protects what is
    // loaded: unloaded buckets are written optimistically.
    expect(await api.data.getDataValue(layerName, position)).toBe(existingCellId);

    Store.dispatch(updateUserSettingAction("brushSize", 10));
    Store.dispatch(setPositionAction(position));
    Store.dispatch(setContourTracingModeAction(ContourModeEnum.DELETE));
    Store.dispatch(updateUserSettingAction("overwriteMode", OverwriteModeEnum.OVERWRITE_EMPTY));
    Store.dispatch(setToolAction(AnnotationTool.ERASE_BRUSH));
    const eraseStroke = () => {
      Store.dispatch(startEditingAction(position, OrthoViews.PLANE_XY));
      Store.dispatch(addToContourListAction([2, 0, 0]));
      Store.dispatch(finishEditingAction());
    };

    // A different active segment: the existing one is protected.
    Store.dispatch(setActiveCellAction(99n));
    eraseStroke();
    expect(await api.data.getDataValue(layerName, position)).toBe(existingCellId);

    // The existing segment is the active one: it gets erased.
    Store.dispatch(setActiveCellAction(BigInt(existingCellId)));
    eraseStroke();
    expect(await api.data.getDataValue(layerName, position)).toBe(0);
  });

  it<WebknossosTestContext>("Erasing with a single click", async ({ api, mocks }) => {
    const existingCellId = 11;
    vi.mocked(mocks.Request).sendJSONReceiveArraybufferWithHeaders.mockImplementation(
      createBucketResponseFunction(
        { volumeTracingId: "uint16", color: "uint8" },
        existingCellId,
        5,
      ),
    );
    await api.data.reloadAllBuckets();
    const layerName = api.data.getVolumeTracingLayerIds()[0];
    const position: Vector3 = [0, 0, 0];
    expect(await api.data.getDataValue(layerName, position)).toBe(existingCellId);

    Store.dispatch(updateUserSettingAction("brushSize", 10));
    Store.dispatch(setPositionAction(position));
    Store.dispatch(setContourTracingModeAction(ContourModeEnum.DELETE));
    Store.dispatch(updateUserSettingAction("overwriteMode", OverwriteModeEnum.OVERWRITE_ALL));
    Store.dispatch(setToolAction(AnnotationTool.ERASE_BRUSH));
    const labelActionCount = () =>
      Store.getState().localSegmentationStateByLayer[layerName].lastLabelActions.length;
    const countBefore = labelActionCount();

    // Press and release through the real handlers, with no mouse move between.
    handleEraseStart({ x: 0, y: 0 }, OrthoViews.PLANE_XY);
    const [clickedPosition] = Store.getState().localSegmentationStateByLayer[layerName].contourList;
    handleEndForDrawOrErase();

    expect(hasRootSagaCrashed()).toBe(false);
    expect(await api.data.getDataValue(layerName, clickedPosition)).toBe(0);
    // Counts for interpolation and the tracing direction, like a single draw
    // click or an erase stroke that moves.
    expect(labelActionCount()).toBe(countBefore + 1);

    // A stroke without any contour point (nothing in the UI produces one) has
    // no centroid to register, and must not crash either.
    Store.dispatch(startEditingAction(position, OrthoViews.PLANE_XY));
    Store.dispatch(finishEditingAction());
    Store.dispatch(resetContourAction());
    expect(hasRootSagaCrashed()).toBe(false);
    expect(labelActionCount()).toBe(countBefore + 1);
  });

  describe.each([OrthoViews.PLANE_XY, OrthoViews.PLANE_YZ, OrthoViews.PLANE_XZ] as const)(
    "brush auto-fill in %s",
    (plane) => {
      const newCellId = 2n;
      // Maps a position within the viewport (u, v) to layer space, on slice 0.
      const [u, v] = Dimensions.getIndices(plane);
      const inPlane = (a: number, b: number): Vector3 => {
        const position: Vector3 = [0, 0, 0];
        position[u] = a;
        position[v] = b;
        return position;
      };
      // A square stroke around `inside`, far enough from its edges that the brush
      // itself never reaches it. The contour starts at the first pointer move,
      // not at the press position, hence the tiny first step.
      const pressPosition = inPlane(10, 10);
      const squarePath: Vector3[] = [
        inPlane(11, 10),
        inPlane(50, 10),
        inPlane(50, 50),
        inPlane(10, 50),
      ];
      const inside = inPlane(30, 30);
      const onStroke = inPlane(30, 10);

      function brushStroke(path: Vector3[]) {
        Store.dispatch(startEditingAction(pressPosition, plane));
        for (const position of path) Store.dispatch(addToContourListAction(position));
        Store.dispatch(finishEditingAction());
      }

      beforeEach<WebknossosTestContext>(async ({ api, mocks }) => {
        vi.mocked(mocks.Request).sendJSONReceiveArraybufferWithHeaders.mockImplementation(
          createBucketResponseFunction({ volumeTracingId: "uint16", color: "uint8" }, 0, 5),
        );
        await api.data.reloadAllBuckets();
        Store.dispatch(updateUserSettingAction("brushSize", 10));
        Store.dispatch(setPositionAction([0, 0, 0]));
        Store.dispatch(setToolAction(AnnotationTool.BRUSH));
        Store.dispatch(setActiveCellAction(newCellId));
      });

      it<WebknossosTestContext>("fills a stroke released near its start, in the same undo step", async ({
        api,
      }) => {
        const layerName = api.data.getVolumeTracingLayerIds()[0];
        // Released 2 voxels from the first contour point, well within the brush size.
        brushStroke([...squarePath, inPlane(10, 12)]);

        expect(await api.data.getDataValue(layerName, inside)).toBe(Number(newCellId));
        expect(await api.data.getDataValue(layerName, onStroke)).toBe(Number(newCellId));
        // The fill is propagated to the coarser mags along with the stroke.
        expect(await api.data.getDataValue(layerName, inside, 1), "fill in mag 2").toBe(
          Number(newCellId),
        );

        // One undo removes both: the fill is not an undo step of its own.
        await dispatchUndoAsync(Store.dispatch);
        expect(await api.data.getDataValue(layerName, inside), "fill undone").toBe(0);
        expect(await api.data.getDataValue(layerName, onStroke), "stroke undone").toBe(0);
        expect(await api.data.getDataValue(layerName, inside, 1), "fill undone in mag 2").toBe(0);
      });

      it<WebknossosTestContext>("does not fill an open stroke", async ({ api }) => {
        const layerName = api.data.getVolumeTracingLayerIds()[0];
        // Released at the last corner, ~40 voxels from the first contour point.
        brushStroke(squarePath);

        expect(await api.data.getDataValue(layerName, inside)).toBe(0);
        expect(await api.data.getDataValue(layerName, onStroke)).toBe(Number(newCellId));

        await dispatchUndoAsync(Store.dispatch);
        expect(await api.data.getDataValue(layerName, onStroke)).toBe(0);
      });
    },
  );

  // Earlier code versions, re-evaluated the overwrite-empty predicate once real backend
  // data merged in. Thus, an optimistic paint over a not-yet-loaded, actually-occupied
  // voxel got retroactively undone.
  // With the redesign of volume annotation (#9972), the overwrite-empty check is only
  // evaluated once against what is visible (i.e., already loaded data). Sticking to the
  // older mechanism would make saving dependent on downloading the painted-over data first
  // which would bring a lot of complexity with it.
  it<WebknossosTestContext>("Brushing/Tracing with upsampling to unloaded data paints optimistically", async ({
    api,
    mocks,
  }) => {
    const oldCellId = 11;

    vi.mocked(mocks.Request).sendJSONReceiveArraybufferWithHeaders.mockImplementation(
      createBucketResponseFunction({ volumeTracingId: "uint16", color: "uint8" }, oldCellId, 5),
    );

    Store.dispatch(setZoomStepAction(4));
    // Reload buckets which might have already been loaded before swapping the sendJSONReceiveArraybufferWithHeaders
    // function.
    await api.data.reloadAllBuckets();

    const volumeTracingLayerName = api.data.getVolumeTracingLayerIds()[0];
    const paintCenter = [0, 0, 0] as Vector3;
    const brushSize = 16;
    const newCellId = 2n;

    Store.dispatch(updateUserSettingAction("overwriteMode", OverwriteModeEnum.OVERWRITE_EMPTY));
    Store.dispatch(updateUserSettingAction("brushSize", brushSize));
    Store.dispatch(setPositionAction([0, 0, 0]));
    Store.dispatch(setToolAction(AnnotationTool.BRUSH));
    Store.dispatch(setActiveCellAction(newCellId));
    Store.dispatch(startEditingAction(paintCenter, OrthoViews.PLANE_XY));
    Store.dispatch(addToContourListAction(paintCenter));
    Store.dispatch(finishEditingAction());
    await api.tracing.save();

    for (let zoomStep = 0; zoomStep <= 5; zoomStep++) {
      expect(
        await api.data.getDataValue(volumeTracingLayerName, [0, 0, 0], zoomStep),
        `Center should carry the painted value at zoomstep=${zoomStep}`,
      ).toBe(Number(newCellId));
    }
  });

  it<WebknossosTestContext>("Erasing on mag 4 where mag 1 is unloaded", async (context) => {
    await eraseInMag4Helper(context, false);
  });

  it<WebknossosTestContext>("Erasing on mag 4 where mag 1 is loaded", async (context) => {
    await eraseInMag4Helper(context, true);
  });

  async function eraseInMag4Helper(context: WebknossosTestContext, loadDataAtBeginning: boolean) {
    const { mocks, api } = context;
    const oldCellId = 11;

    vi.mocked(mocks.Request).sendJSONReceiveArraybufferWithHeaders.mockImplementation(
      createBucketResponseFunction({ volumeTracingId: "uint16", color: "uint8" }, oldCellId, 5),
    );

    Store.dispatch(setZoomStepAction(4));

    // Reload buckets which might have already been loaded before swapping the sendJSONReceiveArraybufferWithHeaders
    // function.
    await api.data.reloadAllBuckets();

    const volumeTracingLayerName = api.data.getVolumeTracingLayerIds()[0];
    const paintCenter = [0, 0, 0] as Vector3;
    // This particular brushSize used to trigger a bug. It should not be changed.
    const brushSize = 263;

    if (loadDataAtBeginning) {
      for (let zoomStep = 0; zoomStep <= 5; zoomStep++) {
        expect(
          await api.data.getDataValue(volumeTracingLayerName, [0, 0, 0], zoomStep),
          `Center should have old value at zoomstep=${zoomStep}`,
        ).toBe(oldCellId);
      }
    }

    Store.dispatch(setContourTracingModeAction(ContourModeEnum.DELETE));
    Store.dispatch(updateUserSettingAction("overwriteMode", OverwriteModeEnum.OVERWRITE_ALL));
    Store.dispatch(updateUserSettingAction("brushSize", brushSize));
    Store.dispatch(setPositionAction([0, 0, 0]));
    Store.dispatch(setToolAction(AnnotationTool.ERASE_BRUSH));
    Store.dispatch(startEditingAction(paintCenter, OrthoViews.PLANE_XY));
    Store.dispatch(addToContourListAction(paintCenter));
    Store.dispatch(finishEditingAction());

    await api.tracing.save();
    const data = await api.data.getDataForBoundingBox(volumeTracingLayerName, {
      min: [0, 0, 0],
      max: [35, 1, 1],
    });

    for (let zoomStep = 0; zoomStep <= 5; zoomStep++) {
      const readValue = await api.data.getDataValue(volumeTracingLayerName, [32, 0, 0], zoomStep);
      expect(readValue, `Voxel should be erased at zoomstep=${zoomStep}`).toBe(0);
    }

    // @ts-expect-error
    expect(max(data), "All the data should be 0 (== erased).").toBe(0);
  }

  it<WebknossosTestContext>("Undo erasing in mag 4 (load before undo)", async (context) => {
    return await undoEraseInMag4Helper(context, false);
  });

  it<WebknossosTestContext>("Undo erasing in mag 4 (load after undo)", (context) => {
    return undoEraseInMag4Helper(context, true);
  });

  async function undoEraseInMag4Helper(context: WebknossosTestContext, loadBeforeUndo: boolean) {
    const { mocks, api } = context;
    const oldCellId = 11;

    vi.mocked(mocks.Request).sendJSONReceiveArraybufferWithHeaders.mockImplementation(
      createBucketResponseFunction({ volumeTracingId: "uint16", color: "uint8" }, oldCellId, 5),
    );

    Store.dispatch(setZoomStepAction(4));

    // Reload buckets which might have already been loaded before swapping the sendJSONReceiveArraybufferWithHeaders
    // function.
    await api.data.reloadAllBuckets();

    const volumeTracingLayerName = api.data.getVolumeTracingLayerIds()[0];
    const paintCenter = [0, 0, 0] as Vector3;
    const brushSize = 10;

    Store.dispatch(setContourTracingModeAction(ContourModeEnum.DELETE));
    Store.dispatch(updateUserSettingAction("overwriteMode", OverwriteModeEnum.OVERWRITE_ALL));
    Store.dispatch(updateUserSettingAction("brushSize", brushSize));
    Store.dispatch(setPositionAction([0, 0, 0]));
    Store.dispatch(setToolAction(AnnotationTool.ERASE_BRUSH));
    Store.dispatch(startEditingAction(paintCenter, OrthoViews.PLANE_XY));
    Store.dispatch(addToContourListAction(paintCenter));
    Store.dispatch(finishEditingAction());

    if (loadBeforeUndo) {
      for (let zoomStep = 0; zoomStep <= 5; zoomStep++) {
        const readValue = await api.data.getDataValue(volumeTracingLayerName, [0, 0, 0], zoomStep);
        expect(readValue, `Voxel should be erased at zoomstep=${zoomStep}`).toBe(0);
      }
    }

    await dispatchUndoAsync(Store.dispatch);

    for (let zoomStep = 0; zoomStep <= 5; zoomStep++) {
      const readValue = await api.data.getDataValue(volumeTracingLayerName, [0, 0, 0], zoomStep);
      expect(readValue, `After undo, voxel should have old value at zoomstep=${zoomStep}`).toBe(
        oldCellId,
      );
    }
  }

  it<WebknossosTestContext>("Provoke race condition when bucket compression is very slow", async ({
    api,
    mocks,
    setSlowCompression,
  }) => {
    setSlowCompression(true);
    const oldCellId = 11;

    vi.mocked(mocks.Request).sendJSONReceiveArraybufferWithHeaders.mockImplementation(
      createBucketResponseFunction({ volumeTracingId: "uint16", color: "uint8" }, oldCellId, 5),
    );
    Store.dispatch(setZoomStepAction(4));
    // Reload buckets which might have already been loaded before swapping the sendJSONReceiveArraybufferWithHeaders
    // function.
    await api.data.reloadAllBuckets();

    const volumeTracingLayerName = api.data.getVolumeTracingLayerIds()[0];
    const paintCenter = [0, 0, 0] as Vector3;
    const brushSize = 10;

    Store.dispatch(setContourTracingModeAction(ContourModeEnum.DELETE));
    Store.dispatch(updateUserSettingAction("overwriteMode", OverwriteModeEnum.OVERWRITE_ALL));
    Store.dispatch(updateUserSettingAction("brushSize", brushSize));
    Store.dispatch(setPositionAction([0, 0, 0]));
    Store.dispatch(setToolAction(AnnotationTool.ERASE_BRUSH));
    Store.dispatch(startEditingAction(paintCenter, OrthoViews.PLANE_XY));
    Store.dispatch(addToContourListAction(paintCenter));
    Store.dispatch(finishEditingAction());

    for (let zoomStep = 0; zoomStep <= 5; zoomStep++) {
      const readValue = await api.data.getDataValue(volumeTracingLayerName, [0, 0, 0], zoomStep);
      expect(readValue, `Voxel should be erased at zoomstep=${zoomStep}`).toBe(0);
    }

    await dispatchUndoAsync(Store.dispatch);

    for (let zoomStep = 0; zoomStep <= 5; zoomStep++) {
      const readValue = await api.data.getDataValue(volumeTracingLayerName, [0, 0, 0], zoomStep);
      expect(readValue, `After undo, voxel should have old value at zoomstep=${zoomStep}`).toBe(
        oldCellId,
      );
    }

    await dispatchRedoAsync(Store.dispatch);

    for (let zoomStep = 0; zoomStep <= 5; zoomStep++) {
      const readValue = await api.data.getDataValue(volumeTracingLayerName, [0, 0, 0], zoomStep);
      expect(readValue, `Voxel should be erased at zoomstep=${zoomStep}`).toBe(0);
    }
  });

  it<WebknossosTestContext>("Undo for deleting segment group (without recursion)", async ({
    api,
  }) => {
    const volumeTracingLayerName = api.data.getVolumeTracingLayerIds()[0];
    const position = [1, 2, 3] as Vector3;

    Store.dispatch(clickSegmentAction(1n, position, undefined));
    Store.dispatch(clickSegmentAction(2n, position, undefined));
    Store.dispatch(clickSegmentAction(3n, position, undefined));
    Store.dispatch(clickSegmentAction(4n, position, undefined));

    Store.dispatch(
      setSegmentGroupsAction(
        [
          { name: "Group 1", groupId: 1, children: [] },
          { name: "Group 2", groupId: 2, children: [] },
        ],
        volumeTracingLayerName,
      ),
    );

    Store.dispatch(updateSegmentAction(1n, { groupId: 1 }, volumeTracingLayerName));
    Store.dispatch(updateSegmentAction(2n, { groupId: 1 }, volumeTracingLayerName));
    Store.dispatch(updateSegmentAction(3n, { groupId: 2 }, volumeTracingLayerName));
    Store.dispatch(updateSegmentAction(4n, { groupId: 2 }, volumeTracingLayerName));

    Store.dispatch(
      batchUpdateGroupsAndSegmentsAction([
        updateSegmentAction(1n, { groupId: MISSING_GROUP_ID }, volumeTracingLayerName),
        updateSegmentAction(2n, { groupId: MISSING_GROUP_ID }, volumeTracingLayerName),
        updateSegmentAction(3n, { groupId: MISSING_GROUP_ID }, volumeTracingLayerName),
        updateSegmentAction(4n, { groupId: MISSING_GROUP_ID }, volumeTracingLayerName),
        setSegmentGroupsAction([], volumeTracingLayerName),
      ]),
    );

    const state = Store.getState();
    const tracing = state.annotation.volumes[0];
    expect(tracing.segmentGroups.length).toBe(0);
    expect(tracing.segments.size()).toBe(4);

    for (const segment of tracing.segments.values()) {
      expect(segment.groupId).toBe(null);
    }

    await dispatchUndoAsync(Store.dispatch);

    const stateRestored = Store.getState();
    const tracingRestored = stateRestored.annotation.volumes[0];
    expect(tracingRestored.segmentGroups.length).toBe(2);
    expect(tracingRestored.segments.size()).toBe(4);

    expect(tracingRestored.segments.getOrThrow(1n).groupId).toBe(1);
    expect(tracingRestored.segments.getOrThrow(2n).groupId).toBe(1);
    expect(tracingRestored.segments.getOrThrow(3n).groupId).toBe(2);
    expect(tracingRestored.segments.getOrThrow(4n).groupId).toBe(2);
  });

  it<WebknossosTestContext>("Undo for deleting segment group (with recursion)", async ({ api }) => {
    const volumeTracingLayerName = api.data.getVolumeTracingLayerIds()[0];
    const position = [1, 2, 3] as Vector3;

    Store.dispatch(clickSegmentAction(1n, position, undefined));
    Store.dispatch(clickSegmentAction(2n, position, undefined));
    Store.dispatch(clickSegmentAction(3n, position, undefined));
    Store.dispatch(clickSegmentAction(4n, position, undefined));

    Store.dispatch(
      setSegmentGroupsAction(
        [
          {
            name: "Group 1",
            groupId: 1,
            children: [{ name: "Group 2", groupId: 2, children: [] }],
          },
        ],
        volumeTracingLayerName,
      ),
    );

    Store.dispatch(updateSegmentAction(1n, { groupId: 1 }, volumeTracingLayerName));
    Store.dispatch(updateSegmentAction(2n, { groupId: 1 }, volumeTracingLayerName));
    Store.dispatch(updateSegmentAction(3n, { groupId: 2 }, volumeTracingLayerName));
    Store.dispatch(updateSegmentAction(4n, { groupId: 2 }, volumeTracingLayerName));

    Store.dispatch(
      batchUpdateGroupsAndSegmentsAction([
        removeSegmentAction(1n, volumeTracingLayerName),
        removeSegmentAction(2n, volumeTracingLayerName),
        removeSegmentAction(3n, volumeTracingLayerName),
        removeSegmentAction(4n, volumeTracingLayerName),
        setSegmentGroupsAction([], volumeTracingLayerName),
      ]),
    );

    const state = Store.getState();
    const tracing = state.annotation.volumes[0];
    expect(tracing.segmentGroups.length).toBe(0);
    expect(tracing.segments.size()).toBe(0);

    await dispatchUndoAsync(Store.dispatch);

    const stateRestored = Store.getState();
    const tracingRestored = stateRestored.annotation.volumes[0];
    expect(tracingRestored.segmentGroups.length).toBe(1);
    expect(tracingRestored.segmentGroups[0]?.children.length || 0).toBe(1);
    expect(tracingRestored.segments.size()).toBe(4);

    expect(tracingRestored.segments.getOrThrow(1n).groupId).toBe(1);
    expect(tracingRestored.segments.getOrThrow(2n).groupId).toBe(1);
    expect(tracingRestored.segments.getOrThrow(3n).groupId).toBe(2);
    expect(tracingRestored.segments.getOrThrow(4n).groupId).toBe(2);
  });

  it<WebknossosTestContext>("Undo for deleting segment group (bug repro)", async ({ api }) => {
    const volumeTracingLayerName = api.data.getVolumeTracingLayerIds()[0];
    const position = [1, 2, 3] as Vector3;

    Store.dispatch(clickSegmentAction(1n, position, undefined));
    Store.dispatch(clickSegmentAction(2n, position, undefined));
    Store.dispatch(clickSegmentAction(3n, position, undefined));
    Store.dispatch(clickSegmentAction(4n, position, undefined));

    /* Set up
    Group 1
      Segment 1
      Segment 2
    Group 2
      Segment 3
      Segment 4
    */
    Store.dispatch(
      setSegmentGroupsAction(
        [
          { name: "Group 1", groupId: 1, children: [] },
          { name: "Group 2", groupId: 2, children: [] },
        ],
        volumeTracingLayerName,
      ),
    );

    Store.dispatch(updateSegmentAction(1n, { groupId: 1 }, volumeTracingLayerName));
    Store.dispatch(updateSegmentAction(2n, { groupId: 1 }, volumeTracingLayerName));
    Store.dispatch(updateSegmentAction(3n, { groupId: 2 }, volumeTracingLayerName));
    Store.dispatch(updateSegmentAction(4n, { groupId: 2 }, volumeTracingLayerName));

    expect(Store.getState().annotation.volumes[0].segmentGroups.length).toBe(2);

    // Delete everything
    Store.dispatch(
      batchUpdateGroupsAndSegmentsAction([
        removeSegmentAction(1n, volumeTracingLayerName),
        removeSegmentAction(2n, volumeTracingLayerName),
        removeSegmentAction(3n, volumeTracingLayerName),
        removeSegmentAction(4n, volumeTracingLayerName),
        setSegmentGroupsAction([], volumeTracingLayerName),
      ]),
    );

    const state = Store.getState();
    const tracing = state.annotation.volumes[0];
    expect(tracing.segmentGroups.length).toBe(0);
    expect(tracing.segments.size()).toBe(0);

    // Undo again
    await dispatchUndoAsync(Store.dispatch);

    expect(Store.getState().annotation.volumes[0].segmentGroups.length).toBe(2);

    // Delete without recursion
    Store.dispatch(
      batchUpdateGroupsAndSegmentsAction([
        updateSegmentAction(1n, { groupId: MISSING_GROUP_ID }, volumeTracingLayerName),
        updateSegmentAction(2n, { groupId: MISSING_GROUP_ID }, volumeTracingLayerName),
        updateSegmentAction(3n, { groupId: MISSING_GROUP_ID }, volumeTracingLayerName),
        updateSegmentAction(4n, { groupId: MISSING_GROUP_ID }, volumeTracingLayerName),
        setSegmentGroupsAction([], volumeTracingLayerName),
      ]),
    );

    await dispatchUndoAsync(Store.dispatch);

    const stateRestored = Store.getState();
    const tracingRestored = stateRestored.annotation.volumes[0];
    expect(tracingRestored.segments.size()).toBe(4);
    expect(tracingRestored.segmentGroups.length).toBe(2);

    expect(tracingRestored.segments.getOrThrow(1n).groupId).toBe(1);
    expect(tracingRestored.segments.getOrThrow(2n).groupId).toBe(1);
    expect(tracingRestored.segments.getOrThrow(3n).groupId).toBe(2);
    expect(tracingRestored.segments.getOrThrow(4n).groupId).toBe(2);
  });
});
