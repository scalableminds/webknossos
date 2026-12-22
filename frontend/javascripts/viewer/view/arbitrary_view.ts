import app from "app";
import ErrorHandling from "libs/error_handling";
import Toast from "libs/toast";
import { updateTweens } from "libs/tween_group";
import window from "libs/window";
import throttle from "lodash-es/throttle";
import { type Camera, Matrix4, Object3D, OrthographicCamera, PerspectiveCamera } from "three";
import type { OrthoViewMap, Viewport } from "viewer/constants";
import Constants, { FLIGHT_CAM_DISTANCE, FlightViewport, OrthoViews } from "viewer/constants";
import { getViewportPixelRatio, listenToDevicePixelRatioChanges } from "viewer/controller/renderer";
import getSceneController from "viewer/controller/scene_controller_provider";
import FlightModePlane from "viewer/geometries/arbitrary_plane";
import Crosshair from "viewer/geometries/crosshair";
import { getZoomedMatrix } from "viewer/model/accessors/flycam_accessor";
import { getInputCatcherRect } from "viewer/model/accessors/view_mode_accessor";
import { uiReadyAction } from "viewer/model/actions/actions";
import { listenToStoreProperty } from "viewer/model/helpers/listener_helpers";
import Store from "viewer/store";
import {
  getGroundTruthLayoutRect,
  show3DViewportInFlightMode,
} from "viewer/view/layouting/default_layout_configs";
import {
  clearCanvas,
  renderToTexture,
  setupRenderArea,
  shouldScheduleRerenderForStateChange,
} from "viewer/view/rendering_utils";

const flipYRotationMatrix = new Matrix4().makeRotationY(Math.PI);
const cameraOffset = new Matrix4().makeTranslation(0, 0, FLIGHT_CAM_DISTANCE);

class FlightModeView {
  readonly cameras: OrthoViewMap<OrthographicCamera>;
  private readonly camera = new PerspectiveCamera(45, 1, 50, 1000);
  private readonly group = new Object3D();
  private readonly plane = new FlightModePlane();
  private readonly crosshair = new Crosshair();
  private readonly sceneController = getSceneController();
  private needsRerender = true;
  private texturesDirty = true;
  private rerenderRequestId: number | null = null;
  private isRunning = false;
  private animationRequestId: number | null = null;
  private unsubscribeFunctions: Array<() => void> = [];

  constructor() {
    this.camera.name = FlightViewport;
    this.camera.matrixAutoUpdate = false;
    this.group.matrixAutoUpdate = false;
    this.group.add(this.plane.mesh, this.crosshair.mesh);
    const tdCamera = new OrthographicCamera(0, 0, 0, 0);
    tdCamera.position.set(10, 10, -10);
    tdCamera.up.set(0, 0, -1);
    const dummyCamera = new OrthographicCamera(0, 0, 0, 0);
    this.cameras = {
      TDView: tdCamera,
      PLANE_XY: dummyCamera,
      PLANE_YZ: dummyCamera,
      PLANE_XZ: dummyCamera,
    };
  }

  start(): void {
    if (!this.isRunning) {
      this.isRunning = true;

      // We only measure the time to first render in orthogonal
      // mode. If flight mode is active during page load, the navigation
      // timings are no longer accurate and should not be used.
      window.measuredTimeToFirstRender = true;

      let prevStoreState = Store.getState();
      this.unsubscribeFunctions.push(
        app.vent.on("rerender", () => {
          // Layer refreshes (e.g. reloading buckets) only emit "rerender" without a store change.
          this.texturesDirty = true;
          this.needsRerender = true;
        }),
        Store.subscribe(() => {
          const nextStoreState = Store.getState();
          const shouldRerender = shouldScheduleRerenderForStateChange(
            prevStoreState,
            nextStoreState,
          );
          prevStoreState = nextStoreState;
          if (shouldRerender) {
            this.texturesDirty = true;
            this.scheduleRerender();
          }
        }),
      );

      const { rootGroup, renderer, scene } = this.sceneController;
      rootGroup.add(this.camera, this.group);
      this.unsubscribeFunctions.push(
        listenToStoreProperty(
          (state) => state.userConfiguration,
          ({ clippingDistanceFlight, crosshairSize, displayCrosshair }) => {
            this.camera.near = FLIGHT_CAM_DISTANCE - clippingDistanceFlight;
            this.camera.updateProjectionMatrix();
            this.crosshair.setScale(crosshairSize);
            this.crosshair.mesh.visible = displayCrosshair;
          },
          true,
        ),
        listenToStoreProperty(
          (state) => state.datasetConfiguration.interpolation,
          () => this.plane.mesh.material.updateUseInterpolation(),
        ),
      );
      this.resizeImpl();

      const compileAsyncPromise = renderer.compileAsync(scene, this.camera);
      // See SceneController.waitForPendingCompiles for why this needs to be tracked.
      this.sceneController.registerPendingCompile(compileAsyncPromise);
      compileAsyncPromise
        .then(() => {
          if (!this.isRunning) return;
          // Counter-intuitively this is not the moment where the webgl program is fully compiled.
          // There is another stall once render or getProgramInfoLog is called, since not all work is done yet.
          // Only once that is done, the compilation process is fully finished, see `renderFunction`.
          this.animate();
          Store.dispatch(uiReadyAction());
        })
        .catch((error) => {
          // This code will not be hit if there are shader compilation errors. To react to those, see https://github.com/mrdoob/three.js/pull/25679
          Toast.error(`An unexpected error occurred while compiling the WebGL shaders: ${error}`);
          console.error(error);
          ErrorHandling.notify(error);
        });

      window.addEventListener("resize", this.resizeThrottled);
      this.unsubscribeFunctions.push(
        listenToStoreProperty(
          (storeState) => storeState.uiInformation.navbarHeight,
          () => this.resizeThrottled(),
          true,
        ),
        listenToStoreProperty(
          (storeState) => storeState.userConfiguration.hiDpiRendering,
          () => this.resizeThrottled(),
        ),
        listenToDevicePixelRatioChanges(this.resizeThrottled),
      );
    }
  }

  stop(): void {
    if (this.isRunning) {
      this.isRunning = false;

      if (this.animationRequestId != null) {
        window.cancelAnimationFrame(this.animationRequestId);
        this.animationRequestId = null;
      }

      if (this.rerenderRequestId != null) {
        window.cancelAnimationFrame(this.rerenderRequestId);
        this.rerenderRequestId = null;
      }

      this.group.removeFromParent();
      this.camera.removeFromParent();
      this.resizeThrottled.cancel();
      this.plane.materialFactory.stopUpdates();
      this.sceneController.deferUntilCompileReady(() => {
        this.plane.destroy();
        this.crosshair.destroy();
      });
      window.removeEventListener("resize", this.resizeThrottled);

      for (const fn of this.unsubscribeFunctions) {
        fn();
      }
      this.unsubscribeFunctions = [];
    }
  }

  private animate(): void {
    if (!this.isRunning) {
      return;
    }

    this.renderFunction();
    if (this.isRunning)
      this.animationRequestId = window.requestAnimationFrame(() => this.animate());
  }

  // Sets needsRerender in the next animation frame. At most one callback is
  // queued at a time, so high-frequency callers don't pile up closures.
  private scheduleRerender(): void {
    if (this.rerenderRequestId != null) {
      return;
    }
    this.rerenderRequestId = window.requestAnimationFrame(() => {
      this.rerenderRequestId = null;
      this.needsRerender = true;
    });
  }

  renderFunction() {
    updateTweens();

    if (this.needsRerender) {
      const { camera, group } = this;
      const { renderer, scene } = this.sceneController;
      if (this.texturesDirty) {
        this.texturesDirty = false;
        this.sceneController.updateDataTextures();
      }

      // Plane and crosshair share the flight transform. Keep the camera's full
      // transform local because node picking clones it without its parent.
      const storeState = Store.getState();
      group.matrix.fromArray(getZoomedMatrix(storeState.flycam)).multiply(flipYRotationMatrix);
      group.matrixWorldNeedsUpdate = true;
      camera.matrix.multiplyMatrices(group.matrix, cameraOffset);
      camera.matrixWorldNeedsUpdate = true;
      clearCanvas(renderer);

      const renderViewport = (viewport: Viewport, viewportCamera: Camera) => {
        const { left, top, width, height } = getInputCatcherRect(storeState, viewport);

        if (width > 0 && height > 0) {
          setupRenderArea(renderer, left, top, width, height, 0xffffff);
          renderer.render(scene, viewportCamera);
        }
      };

      renderViewport(FlightViewport, camera);
      if (show3DViewportInFlightMode) {
        renderViewport(OrthoViews.TDView, this.cameras.TDView);
      }

      this.needsRerender = false;
    }
  }

  getRenderedBucketsDebug = () => {
    // Read the unique bucket addresses sampled by the fragment shader.
    this.plane.materialFactory.uniforms.renderBucketIndices.value = true;
    const buffer = renderToTexture(FlightViewport);
    this.plane.materialFactory.uniforms.renderBucketIndices.value = false;
    let index = 0;
    const usedBucketSet = new Set();
    const usedBuckets = [];

    while (index < buffer.length) {
      const bucketAddress = buffer.subarray(index, index + 4);
      index += 4;
      const id = bucketAddress.join(",");

      if (!usedBucketSet.has(id)) {
        usedBucketSet.add(id);
        usedBuckets.push(bucketAddress);
      }
    }

    return usedBuckets;
  };

  private resizeImpl = (): void => {
    const { renderer } = this.sceneController;
    // Call this after the canvas was resized to fix the viewport
    const { width, height } = getGroundTruthLayoutRect();
    renderer.setPixelRatio(getViewportPixelRatio());
    renderer.setSize(width, height);
    this.needsRerender = true;
  };

  // throttle resize to avoid annoying flickering
  private resizeThrottled = throttle(this.resizeImpl, Constants.RESIZE_THROTTLE_TIME);

  getCameraForPlane(_plane: Viewport) {
    return this.camera;
  }
}

export default FlightModeView;
