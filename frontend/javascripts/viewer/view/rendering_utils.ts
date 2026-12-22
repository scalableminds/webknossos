import logoScreenshot from "@images/logo-screenshot.svg";
import { saveAs } from "file-saver";
import importDynamic from "libs/import_dynamic";
import { convertBufferToImage } from "libs/utils";
import { getActiveTheme } from "theme";
import {
  type OrthographicCamera,
  type PerspectiveCamera,
  type Scene,
  type WebGLRenderer,
  WebGLRenderTarget,
} from "three";
import type { APIViewport } from "types/api_types";
import constants, {
  BOOKMARK_THUMBNAIL_MIME_TYPE,
  FLIGHT_CAM_DISTANCE,
  FlightViewport,
  type OrthoView,
  OrthoViewColors,
  OrthoViews,
  OrthoViewValues,
  TDViewPerspectiveCameraName,
  type Viewport,
} from "viewer/constants";
import { registerRendererDisposalCallback } from "viewer/controller/renderer";
import getSceneController from "viewer/controller/scene_controller_provider";
import { getFlooredPosition } from "viewer/model/accessors/flycam_accessor";
import { getInputCatcherRect } from "viewer/model/accessors/view_mode_accessor";
import Store, { type WebknossosState } from "viewer/store";

const getBackgroundColor = (): number =>
  getActiveTheme(Store.getState()) === "dark" ? 0x000000 : 0xffffff;

// Shared with PlaneView.getActiveTDViewCamera so both places agree on which
// camera is actually active for the TD viewport.
export const getActiveTDViewCameraName = (
  tdViewUsePerspectiveCamera: boolean,
): OrthoView | typeof TDViewPerspectiveCameraName =>
  tdViewUsePerspectiveCamera ? TDViewPerspectiveCameraName : OrthoViews.TDView;

export const setupRenderArea = (
  renderer: WebGLRenderer,
  x: number,
  y: number,
  viewportWidth: number,
  viewportHeight: number,
  color: number,
) => {
  // In WebGLRenderer.setViewport() and WebGLRenderer.setScissor()
  // (x, y) is the coordinate of the lower left corner of the rectangular region.
  // Both expect CSS pixels (three.js multiplies them with the renderer's pixel ratio),
  // which is why the canvas height must not be read from the drawing buffer.
  const overallHeight = renderer.domElement.height / renderer.getPixelRatio();
  renderer.setViewport(x, overallHeight - y - viewportHeight, viewportWidth, viewportHeight);
  renderer.setScissor(x, overallHeight - y - viewportHeight, viewportWidth, viewportHeight);
  renderer.setScissorTest(true);
  renderer.setClearColor(color === 0xffffff ? getBackgroundColor() : color, 1);
};
export const clearCanvas = (renderer: WebGLRenderer) => {
  const pixelRatio = renderer.getPixelRatio();
  setupRenderArea(
    renderer,
    0,
    0,
    renderer.domElement.width / pixelRatio,
    renderer.domElement.height / pixelRatio,
    0xffffff,
  );
  renderer.clear();
};
function adaptCameraToCurrentClippingDistance<T extends OrthographicCamera | PerspectiveCamera>(
  camera: T,
  state: WebknossosState,
): T {
  const isFlightMode = state.temporaryConfiguration.viewMode === constants.MODE_FLIGHT;
  const adaptedCamera = camera.clone() as T;
  // The near value is already set in the camera (done in the CameraController/FlightModeView).
  if (isFlightMode) {
    // The far value has to be set, since in normal rendering the far clipping is
    // achieved by the data plane which is not rendered during node picking
    adaptedCamera.far = FLIGHT_CAM_DISTANCE;
  } else {
    // The far value has to be set, since in normal rendering the far clipping is
    // achieved by offsetting the plane instead of setting the far property.
    adaptedCamera.far = state.userConfiguration.clippingDistance;
  }
  adaptedCamera.updateProjectionMatrix();
  return adaptedCamera;
}

// Reused across node picking calls to avoid allocating a WebGLRenderTarget on every click.
let pickingRenderTargetEntry: { renderer: WebGLRenderer; target: WebGLRenderTarget } | null = null;

export function disposePickingRenderTarget(): void {
  pickingRenderTargetEntry?.target.dispose();
  pickingRenderTargetEntry = null;
}

registerRendererDisposalCallback(disposePickingRenderTarget);

function getPickingRenderTarget(
  renderer: WebGLRenderer,
  width: number,
  height: number,
): WebGLRenderTarget {
  if (pickingRenderTargetEntry == null || pickingRenderTargetEntry.renderer !== renderer) {
    pickingRenderTargetEntry?.target.dispose();
    pickingRenderTargetEntry = {
      renderer,
      target: new WebGLRenderTarget(width, height),
    };
  } else if (
    pickingRenderTargetEntry.target.width !== width ||
    pickingRenderTargetEntry.target.height !== height
  ) {
    pickingRenderTargetEntry.target.setSize(width, height);
  }
  return pickingRenderTargetEntry.target;
}

// Renders `scene` into a scissored 1x1 pixel of an offscreen WebGLRenderTarget and
// reads back just that pixel (RGBA). Unlike `renderToTexture`, this avoids clearing,
// shading, and downloading the entire viewport when only a single pixel is needed.
export function renderPickingPixel(
  plane: OrthoView | typeof FlightViewport,
  scene: Scene,
  camera: OrthographicCamera | PerspectiveCamera,
  x: number,
  y: number,
  withFarClipping: boolean = true,
): Uint8Array | null {
  const { renderer } = getSceneController();
  const state = Store.getState();

  let { width, height } = getInputCatcherRect(state, plane);
  width = Math.round(width);
  height = Math.round(height);

  // Invert along the y-axis because WebGL has its origin bottom-left:
  // CSS pixel row y in [0, height) maps to WebGL row height - 1 - floor(y).
  const pixelX = Math.floor(x);
  const pixelY = height - 1 - Math.floor(y);
  if (
    width <= 0 ||
    height <= 0 ||
    pixelX < 0 ||
    pixelX >= width ||
    pixelY < 0 ||
    pixelY >= height
  ) {
    return null;
  }

  const effectiveCamera =
    withFarClipping && plane !== OrthoViews.TDView
      ? adaptCameraToCurrentClippingDistance(camera, state)
      : camera;

  const renderTarget = getPickingRenderTarget(renderer, width, height);
  // Keep the full viewport so GL_POINTS centers near the cursor aren't clipped by the
  // frustum, while scissoring clearing and rasterization to the single target pixel.
  renderTarget.scissorTest = true;
  renderTarget.scissor.set(pixelX, pixelY, 1, 1);

  const pixelBuffer = new Uint8Array(4);
  renderer.autoClear = true;
  renderer.setClearColor(0x000000, 1);
  renderer.setRenderTarget(renderTarget);
  renderer.render(scene, effectiveCamera);
  renderer.readRenderTargetPixels(renderTarget, pixelX, pixelY, 1, 1, pixelBuffer);
  renderer.setRenderTarget(null);
  return pixelBuffer;
}

// Returns true iff `changedKey` actually changed (`!==`) and every other key is `===`.
function didOnlyKeyChange<T extends object>(prev: T, next: T, changedKey: keyof T): boolean {
  if (prev === next || prev[changedKey] === next[changedKey]) return false;
  const prevKeys = Object.keys(prev) as Array<keyof T>;
  const nextKeys = Object.keys(next);
  if (prevKeys.length !== nextKeys.length) return false;
  for (const key of prevKeys) {
    if (key === changedKey) continue;
    if (prev[key] !== next[key]) return false;
  }
  return true;
}

// Returns false when a Redux state update only touched UI fields that do not
// affect the WebGL scene, avoiding unnecessary viewport re-renders (e.g., when
// opening or closing the context menu).
export function shouldScheduleRerenderForStateChange(
  prevState: WebknossosState,
  nextState: WebknossosState,
): boolean {
  if (prevState === nextState) {
    return false;
  }

  // Opening/closing the context menu only updates uiInformation.contextInfo, which is
  // purely React UI state and has no effect on the WebGL canvas.
  if (
    didOnlyKeyChange(prevState, nextState, "uiInformation") &&
    didOnlyKeyChange(prevState.uiInformation, nextState.uiInformation, "contextInfo")
  ) {
    return false;
  }

  return true;
}

export function renderToTexture(
  plane: OrthoView | typeof FlightViewport,
  scene?: Scene,
  camera?: OrthographicCamera | PerspectiveCamera,
  // When withFarClipping is true, the user-specified clipping distance is used.
  // Note that the data planes might not be included in the rendered texture, since
  // these are exactly offset by the clipping distance.
  withFarClipping?: boolean,
  clearColor?: number,
  enableAntialiasing: boolean = false,
): Uint8Array {
  const SceneController = getSceneController();
  const { renderer, scene: defaultScene } = SceneController;
  const state = Store.getState();
  scene = scene || defaultScene;
  if (camera == null) {
    const cameraName =
      plane === OrthoViews.TDView
        ? getActiveTDViewCameraName(state.userConfiguration.tdViewUsePerspectiveCamera)
        : plane;
    camera = scene.getObjectByName(cameraName) as OrthographicCamera | PerspectiveCamera;
  }

  // Don't respect withFarClipping for the TDViewport as we don't do any clipping for
  // nodes there.
  if (withFarClipping && plane !== OrthoViews.TDView) {
    camera = adaptCameraToCurrentClippingDistance(camera, state);
  }

  clearColor = clearColor != null ? clearColor : 0x000000;
  renderer.autoClear = true;
  let { width, height } = getInputCatcherRect(state, plane);
  width = Math.round(width);
  height = Math.round(height);
  renderer.setViewport(0, 0 + height, width, height);
  renderer.setScissorTest(false);
  renderer.setClearColor(clearColor === 0xffffff ? getBackgroundColor() : clearColor, 1);
  const renderTarget = new WebGLRenderTarget(width, height);
  if (enableAntialiasing) renderTarget.samples = 4;
  const buffer = new Uint8Array(width * height * 4);

  if (plane !== FlightViewport) {
    SceneController.updateSceneForCam(plane);
  }

  renderer.setRenderTarget(renderTarget);
  renderer.render(scene, camera);
  renderer.readRenderTargetPixels(renderTarget, 0, 0, width, height, buffer);
  renderer.setRenderTarget(null);
  renderTarget.dispose();
  return buffer;
}

function getScreenshotLogoImage(): Promise<HTMLImageElement> {
  const logo = document.createElement("img");
  logo.src = logoScreenshot;
  return new Promise((resolve) => {
    logo.onload = () => resolve(logo);
  });
}

export type ScreenshotBlob = { name: string; blob: Blob };

export async function captureScreenshots(
  prefix?: string,
  onScreenshot?: (screenshot: ScreenshotBlob) => void,
): Promise<ScreenshotBlob[]> {
  const { dataset, flycam, temporaryConfiguration, userConfiguration } = Store.getState();
  const { renderWatermark } = userConfiguration;
  const { viewMode } = temporaryConfiguration;
  const datasetName = dataset.name;
  const [x, y, z] = getFlooredPosition(flycam);
  const positionSuffix = `${datasetName}__${x}_${y}_${z}`;
  const baseName = prefix != null ? `${prefix}__${positionSuffix}` : positionSuffix;
  const planeIds: Array<OrthoView | typeof FlightViewport> =
    viewMode === constants.MODE_PLANE_TRACING ? OrthoViewValues : [FlightViewport];
  const logo = renderWatermark ? await getScreenshotLogoImage() : null;

  const results: ScreenshotBlob[] = [];

  for (const planeId of planeIds) {
    const { width, height } = getInputCatcherRect(Store.getState(), planeId);
    if (width === 0 || height === 0) continue;
    const clearColor = planeId !== FlightViewport ? OrthoViewColors[planeId] : 0xffffff;

    // Always anti-alias when creating screenshots since it looks better and performance is mostly irrelevant
    const buffer = renderToTexture(planeId, undefined, undefined, false, clearColor, true);

    const inputCatcherElement = document.querySelector(`#inputcatcher_${planeId}`);
    const drawImageIntoCanvasCallback =
      renderWatermark && logo != null
        ? (ctx: CanvasRenderingContext2D) => {
            const scalebarDistanceToRightBorder = constants.SCALEBAR_OFFSET;
            const scalebarDistanceToTopBorder =
              ctx.canvas.height - constants.SCALEBAR_OFFSET - constants.SCALEBAR_HEIGHT;
            const logoHeight = constants.SCALEBAR_HEIGHT;
            const logoWidth = (logoHeight / logo.height) * logo.width;
            ctx.drawImage(
              logo,
              scalebarDistanceToRightBorder,
              scalebarDistanceToTopBorder,
              logoWidth,
              logoHeight,
            );
          }
        : null;
    const canvas =
      inputCatcherElement != null
        ? await importDynamic(() => import("html2canvas"))
            .then((html2canvas) =>
              html2canvas.default(inputCatcherElement as HTMLElement, {
                backgroundColor: null,
                // Since the viewports do not honor devicePixelRation yet, always use a scale of 1
                // as otherwise the two images would not fit together on a HiDPI screen.
                // Can be removed once https://github.com/scalableminds/webknossos/issues/5116 is fixed.
                scale: 1,
                ignoreElements: (element) => element.id === "TDViewControls",
              }),
            )
            .catch((error) => {
              // Still create the screenshot, but without the HTML overlay (e.g., the scalebar).
              console.error("Could not render HTML overlay for screenshot.", error);
              return null;
            })
        : null;

    const blob = await convertBufferToImage(
      buffer,
      width,
      height,
      canvas,
      drawImageIntoCanvasCallback,
      true,
    );
    if (blob != null) {
      const planeDescriptor = viewMode === constants.MODE_PLANE_TRACING ? planeId : viewMode;
      const screenshot = { name: `${baseName}__${planeDescriptor}.png`, blob };
      results.push(screenshot);
      onScreenshot?.(screenshot);
    }
  }

  if (logo) {
    logo.remove();
  }

  return results;
}

// In plane mode, the thumbnail shows the first of these viewports that is visible in the layout.
const BOOKMARK_THUMBNAIL_PRIORITY: OrthoView[] = [
  OrthoViews.PLANE_XY,
  OrthoViews.PLANE_YZ,
  OrthoViews.PLANE_XZ,
  OrthoViews.TDView,
];

function blobToBase64(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    // The data URL has the form "data:<mime>;base64,<data>".
    reader.onload = () => resolve((reader.result as string).split(",")[1]);
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(blob);
  });
}

const SMALL_BOOKMARK_THUMBNAIL_MAX_EDGE = 96;
// Set explicitly, as the default differs between browsers.
const BOOKMARK_THUMBNAIL_QUALITY = 0.9;

async function downsampleImage(blob: Blob, maxEdge: number): Promise<Blob> {
  const bitmap = await createImageBitmap(blob);
  const scale = Math.min(1, maxEdge / Math.max(bitmap.width, bitmap.height));
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.round(bitmap.width * scale));
  canvas.height = Math.max(1, Math.round(bitmap.height * scale));
  const context = canvas.getContext("2d");
  if (context == null) {
    bitmap.close();
    throw new Error("Could not create a 2D canvas context.");
  }
  context.imageSmoothingQuality = "high";
  context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  bitmap.close();
  return new Promise((resolve, reject) =>
    canvas.toBlob(
      (smallBlob) =>
        smallBlob != null ? resolve(smallBlob) : reject(new Error("Could not encode the image.")),
      BOOKMARK_THUMBNAIL_MIME_TYPE,
      BOOKMARK_THUMBNAIL_QUALITY,
    ),
  );
}

export type BookmarkThumbnails = {
  largeDataBase64: string;
  smallDataBase64: string;
  viewport: APIViewport;
};

const API_BOOKMARK_THUMBNAIL_VIEWPORTS: Record<Viewport, APIViewport> = {
  PLANE_XY: "XY",
  PLANE_YZ: "YZ",
  PLANE_XZ: "XZ",
  TDView: "TD",
  [FlightViewport]: "FLIGHT",
};

// The viewports that are visible in the current layout, by thumbnail priority.
export function getRenderedBookmarkThumbnailViewports(): Viewport[] {
  const state = Store.getState();
  const candidates: Viewport[] =
    state.temporaryConfiguration.viewMode === constants.MODE_PLANE_TRACING
      ? BOOKMARK_THUMBNAIL_PRIORITY
      : [FlightViewport];
  return candidates.filter((candidate) => {
    const { width, height } = getInputCatcherRect(state, candidate);
    return width > 0 && height > 0;
  });
}

// Renders the first visible viewport (by priority) as base64-encoded JPEG images, once in
// full size and once downsampled. Returns null if no viewport is visible in the current layout.
// Throws if capturing fails.
export async function captureBookmarkThumbnails(): Promise<BookmarkThumbnails | null> {
  const viewport = getRenderedBookmarkThumbnailViewports()[0];
  if (viewport == null) return null;
  return captureBookmarkThumbnailsOfViewport(viewport);
}

export async function captureBookmarkThumbnailsOfViewport(
  viewport: Viewport,
): Promise<BookmarkThumbnails> {
  const { width, height } = getInputCatcherRect(Store.getState(), viewport);
  // A clear color of 0xffffff is mapped to black or white depending on the theme (see getBackgroundColor).
  const buffer = renderToTexture(viewport, undefined, undefined, false, 0xffffff, true);
  const blob = await convertBufferToImage(
    buffer,
    width,
    height,
    null,
    null,
    true,
    BOOKMARK_THUMBNAIL_MIME_TYPE,
    BOOKMARK_THUMBNAIL_QUALITY,
  );
  if (blob == null) throw new Error("Could not encode the bookmark thumbnail.");
  const smallBlob = await downsampleImage(blob, SMALL_BOOKMARK_THUMBNAIL_MAX_EDGE);
  return {
    largeDataBase64: await blobToBase64(blob),
    smallDataBase64: await blobToBase64(smallBlob),
    viewport: API_BOOKMARK_THUMBNAIL_VIEWPORTS[viewport],
  };
}

export async function downloadScreenshot() {
  // Save each screenshot after another with a delay as else Safari only downloads the last one. (See #10018)
  await captureScreenshots(undefined, ({ name, blob }) => saveAs(blob, name));
}

export async function downloadScreenshotsAsZip(
  screenshots: ScreenshotBlob[],
  zipName = "screenshots",
) {
  // @zip.js is a fairly large module
  // Dynamically import it to avoid loading it on Dashboard/admin pages.
  const { BlobReader, ZipWriter, BlobWriter } = await importDynamic(() => import("@zip.js/zip.js"));
  const zipBlob = new BlobWriter("application/zip");
  const zipWriter = new ZipWriter(zipBlob);
  for (const { name, blob } of screenshots) {
    await zipWriter.add(name, new BlobReader(blob));
  }
  await zipWriter.close();
  saveAs(await zipBlob.getData(), `${zipName}.zip`);
}
