import "test/helpers/apiHelpers";
import { Object3D, OrthographicCamera, type WebGLRenderer, type WebGLRenderTarget } from "three";
import { OrthoViews } from "viewer/constants";
import { maybeGetNodeIdFromPosition } from "viewer/controller/combinations/skeleton_handlers";
import {
  getSceneControllerOrNull,
  setSceneController,
} from "viewer/controller/scene_controller_provider";
import { updateTemporarySettingAction } from "viewer/model/actions/settings_actions";
import { hideContextMenuAction, showContextMenuAction } from "viewer/model/actions/ui_actions";
import { setInputCatcherRects, setViewportAction } from "viewer/model/actions/view_mode_actions";
import Store from "viewer/store";
import type PlaneView from "viewer/view/plane_view";
import {
  disposePickingRenderTarget,
  renderPickingPixel,
  shouldScheduleRerenderForStateChange,
} from "viewer/view/rendering_utils";
import { afterEach, describe, expect, it, vi } from "vitest";

describe("shouldScheduleRerenderForStateChange", () => {
  afterEach(() => {
    Store.dispatch(hideContextMenuAction());
    Store.dispatch(updateTemporarySettingAction("hoveredSegmentId", 0n));
  });

  it("skips rerendering when opening or closing the context menu", () => {
    const beforeOpen = Store.getState();
    Store.dispatch(
      showContextMenuAction(100, 200, null, null, [1, 2, 3], OrthoViews.PLANE_XY, null, null, null),
    );
    const afterOpen = Store.getState();
    expect(shouldScheduleRerenderForStateChange(beforeOpen, afterOpen)).toBe(false);

    Store.dispatch(hideContextMenuAction());
    const afterClose = Store.getState();
    expect(shouldScheduleRerenderForStateChange(afterOpen, afterClose)).toBe(false);
  });

  it("skips rerendering on no-op SET_VIEWPORT dispatches (triggered on every mouseUp)", () => {
    const activeViewport = Store.getState().viewModeData.plane.activeViewport;
    const before = Store.getState();
    Store.dispatch(setViewportAction(activeViewport));
    const after = Store.getState();
    expect(after).toBe(before);
    expect(shouldScheduleRerenderForStateChange(before, after)).toBe(false);
  });

  it("rerenders when other state changes", () => {
    const prev = Store.getState();
    Store.dispatch(updateTemporarySettingAction("hoveredSegmentId", 123n));
    const next = Store.getState();
    expect(shouldScheduleRerenderForStateChange(prev, next)).toBe(true);
  });
});

describe("node picking", () => {
  const originalSceneController = getSceneControllerOrNull();
  const originalInputCatcherRects = {
    ...Store.getState().viewModeData.plane.inputCatcherRects,
    flightViewport: Store.getState().viewModeData.flight.inputCatcherRect,
  };

  afterEach(() => {
    disposePickingRenderTarget();
    Store.dispatch(setInputCatcherRects(originalInputCatcherRects));
    if (originalSceneController != null) {
      setSceneController(originalSceneController);
    }
  });

  it("skips WebGL picking when the skeleton has no pickable nodes", () => {
    const startPicking = vi.fn();
    const render = vi.fn();
    const readRenderTargetPixels = vi.fn();
    const renderFunction = vi.fn();

    setSceneController({
      renderer: {
        render,
        readRenderTargetPixels,
      } as unknown as WebGLRenderer,
      skeletons: {
        1: {
          supportsPicking: true,
          hasPickableNodes: () => false,
          startPicking,
        },
      },
    } as never);

    const planeView = {
      getCameraForPlane: vi.fn(),
      renderFunction,
    } as unknown as PlaneView;

    const nodeId = maybeGetNodeIdFromPosition(
      planeView,
      { x: 10, y: 20 },
      OrthoViews.PLANE_XY,
      false,
    );
    expect(nodeId).toBeNull();
    expect(startPicking).not.toHaveBeenCalled();
    expect(render).not.toHaveBeenCalled();
    expect(readRenderTargetPixels).not.toHaveBeenCalled();
    expect(renderFunction).not.toHaveBeenCalled();
  });

  it("renders a single scissored pixel, decodes nodeId, and does not force a main-canvas rerender", () => {
    Store.dispatch(
      setInputCatcherRects({
        PLANE_XY: { top: 0, left: 0, width: 200, height: 100 },
        PLANE_YZ: { top: 0, left: 200, width: 200, height: 100 },
        PLANE_XZ: { top: 100, left: 0, width: 200, height: 100 },
        TDView: { top: 100, left: 200, width: 200, height: 100 },
        flightViewport: { top: 0, left: 0, width: 0, height: 0 },
      }),
    );

    const expectedNodeId = 0x010203;
    const setRenderTarget = vi.fn();
    const setClearColor = vi.fn();
    const render = vi.fn();
    const readRenderTargetPixels = vi.fn(
      (
        _target: WebGLRenderTarget,
        _x: number,
        _y: number,
        _width: number,
        _height: number,
        buffer: Uint8Array,
      ) => {
        buffer[0] = 0x01;
        buffer[1] = 0x02;
        buffer[2] = 0x03;
        buffer[3] = 0xff;
      },
    );

    const startPicking = vi.fn(() => new Object3D());
    const stopPicking = vi.fn();
    const setSectionClippingUniforms = vi.fn();
    const renderFunction = vi.fn();

    setSceneController({
      renderer: {
        autoClear: false,
        setClearColor,
        setRenderTarget,
        render,
        readRenderTargetPixels,
      } as unknown as WebGLRenderer,
      skeletons: {
        1: {
          supportsPicking: true,
          hasPickableNodes: () => true,
          startPicking,
          stopPicking,
          setSectionClippingUniforms,
        },
      },
    } as never);

    const camera = new OrthographicCamera(-100, 100, 50, -50, 1, 1000);
    const planeView = {
      getCameraForPlane: () => camera,
      renderFunction,
    } as unknown as PlaneView;

    const nodeId = maybeGetNodeIdFromPosition(
      planeView,
      { x: 40, y: 30 },
      OrthoViews.PLANE_XY,
      false,
    );

    expect(nodeId).toBe(expectedNodeId);
    expect(stopPicking).toHaveBeenCalledTimes(1);
    // Picking renders to an offscreen target and must not force a synchronous 4-viewport rerender.
    expect(renderFunction).not.toHaveBeenCalled();

    // Verify 1x1 scissored readback at (floor(40) = 40, height - 1 - floor(30) = 69).
    expect(readRenderTargetPixels).toHaveBeenCalledTimes(1);
    const [target, readX, readY, readW, readH] = readRenderTargetPixels.mock.calls[0];
    expect(target.scissorTest).toBe(true);
    expect(target.scissor.x).toBe(40);
    expect(target.scissor.y).toBe(69);
    expect(target.scissor.z).toBe(1);
    expect(target.scissor.w).toBe(1);
    expect(readX).toBe(40);
    expect(readY).toBe(69);
    expect(readW).toBe(1);
    expect(readH).toBe(1);
    expect(setRenderTarget).toHaveBeenLastCalledWith(null);

    // Top-left pixel (0, 0) maps to WebGL row height - 1 = 99 and returns a non-aliased copy.
    const firstPixel = renderPickingPixel(
      OrthoViews.PLANE_XY,
      new Object3D() as never,
      camera,
      0,
      0,
    );
    expect(firstPixel).toEqual(new Uint8Array([0x01, 0x02, 0x03, 0xff]));
    expect(readRenderTargetPixels.mock.calls[1][1]).toBe(0);
    expect(readRenderTargetPixels.mock.calls[1][2]).toBe(99);

    // Out-of-bounds coordinates return null without rendering.
    expect(
      renderPickingPixel(OrthoViews.PLANE_XY, new Object3D() as never, camera, -5, 10),
    ).toBeNull();
    expect(render).toHaveBeenCalledTimes(2);
  });
});
