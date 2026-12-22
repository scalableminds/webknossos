// @vitest-environment jsdom
import { Group, Matrix4, Mesh, Scene, ShaderMaterial } from "three";
import { FLIGHT_CAM_DISTANCE, FlightViewport } from "viewer/constants";
import type { SceneControllerType } from "viewer/controller/scene_controller";
import {
  destroySceneController,
  setSceneController,
} from "viewer/controller/scene_controller_provider";
import FlightModeView from "viewer/view/arbitrary_view";
import { expect, it, vi } from "vitest";

const { flight, dispatch } = vi.hoisted(() => ({
  flight: [0, 2, 0, 0, -2, 0, 0, 0, 0, 0, 2, 0, 14, 23, 42, 1],
  dispatch: vi.fn(),
}));
vi.mock("viewer/store", () => ({
  default: {
    getState: () => ({
      userConfiguration: {
        clippingDistanceFlight: 10,
        crosshairSize: 0.25,
        displayCrosshair: true,
      },
      uiInformation: { navbarHeight: 0 },
    }),
    subscribe: () => () => {},
    dispatch,
  },
}));
vi.mock("viewer/model/accessors/flycam_accessor", () => ({ getZoomedMatrix: () => flight }));
vi.mock("viewer/model/accessors/view_mode_accessor", () => ({
  getInputCatcherRect: () => ({ width: 100, height: 100 }),
}));
vi.mock("viewer/controller/renderer", () => ({
  getViewportPixelRatio: () => 1,
  listenToDevicePixelRatioChanges: () => () => {},
}));
vi.mock("viewer/view/layouting/default_layout_configs", () => ({
  getGroundTruthLayoutRect: () => ({ width: 100, height: 100 }),
  show3DViewportInFlightMode: false,
}));
vi.mock("viewer/view/rendering_utils", () => ({ clearCanvas: vi.fn(), setupRenderArea: vi.fn() }));
vi.mock("viewer/geometries/materials/plane_material_factory", () => ({
  default: class {
    setup() {
      return this;
    }
    getMaterial() {
      return new ShaderMaterial();
    }
    stopUpdates() {}
    destroy() {}
  },
}));

function startFlightView() {
  const rootGroup = new Group();
  rootGroup.scale.set(1, 2, 4);
  const scene = new Scene();
  scene.add(rootGroup);
  const renderer = {
    compileAsync: async () => {},
    setPixelRatio: vi.fn(),
    setSize: vi.fn(),
    render: () => scene.updateMatrixWorld(),
  };
  setSceneController({
    scene,
    rootGroup,
    renderer,
    updateDataTextures: vi.fn(),
    registerPendingCompile: vi.fn(),
    deferUntilCompileReady: (fn: () => void) => fn(),
    destroy: async () => {},
  } as unknown as SceneControllerType);
  const view = new FlightModeView();
  view.start();
  return { view, rootGroup, scene };
}

it("keeps the flight plane, crosshair and picking camera aligned in anisotropic datasets", async () => {
  const { view, rootGroup, scene } = startFlightView();
  try {
    await Promise.resolve();
    const camera = view.getCameraForPlane(FlightViewport);
    const meshes: Mesh[] = [];
    scene.traverse((obj) => {
      if (obj instanceof Mesh) meshes.push(obj);
    });
    // A quarter turn around Z, 2x zoom and translation, followed by the flight Y flip.
    const transform = new Matrix4()
      .makeTranslation(14, 23, 42)
      .multiply(new Matrix4().makeRotationZ(Math.PI / 2))
      .multiply(new Matrix4().makeScale(2, 2, 2))
      .multiply(new Matrix4().makeRotationY(Math.PI));
    const planeWorld = rootGroup.matrixWorld.clone().multiply(transform);
    expect(meshes).toHaveLength(3);
    const expectMatrix = (actual: Matrix4, expected: Matrix4) => {
      for (const [i, value] of expected.elements.entries())
        expect(actual.elements[i]).toBeCloseTo(value, 9);
    };
    expectMatrix(meshes[0].matrixWorld, planeWorld);
    const ringWorld = planeWorld
      .clone()
      .multiply(new Matrix4().makeTranslation(0, 0, 0.5))
      .multiply(new Matrix4().makeScale(0.25, 0.25, 0.25));
    for (const ring of meshes.slice(1)) expectMatrix(ring.matrixWorld, ringWorld);
    expectMatrix(
      camera.clone().matrix,
      transform.multiply(new Matrix4().makeTranslation(0, 0, FLIGHT_CAM_DISTANCE)),
    );
  } finally {
    view.stop();
    destroySceneController();
  }
  expect(rootGroup.children).toHaveLength(0);
});

it("disposes all three geometries and skips late UI initialization after leaving flight mode", async () => {
  dispatch.mockClear();
  const { view, scene } = startFlightView();
  const disposed = vi.fn();
  scene.traverse((obj) => {
    if (obj instanceof Mesh) obj.geometry.addEventListener("dispose", disposed);
  });
  view.stop();
  destroySceneController();
  await Promise.resolve();
  expect(disposed).toHaveBeenCalledTimes(3);
  expect(dispatch).not.toHaveBeenCalled();
});
