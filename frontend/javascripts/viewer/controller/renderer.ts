import { notifyAboutDisposedRenderer } from "libs/UpdatableTexture";
import { document, location } from "libs/window";
import { WebGLRenderer } from "three";
import { Store } from "viewer/singletons";
import type { WebknossosState } from "viewer/store";

let renderer: WebGLRenderer | null = null;

// True while the current webglcontextlost was caused by destroyRenderer() (our own
// teardown) rather than a real GPU crash. Set when we force the loss, cleared once a
// new renderer (fresh context) is created — so a later genuine loss is reported normally.
let wasContextLossForcedByTeardown = false;

export function wasContextLossForced(): boolean {
  return wasContextLossForcedByTeardown;
}

// Callbacks invoked right before the WebGLRenderer is disposed so offscreen GPU
// resources (e.g., cached picking render targets) are released with the context.
const rendererDisposalCallbacks = new Set<() => void>();

export function registerRendererDisposalCallback(callback: () => void): () => void {
  rendererDisposalCallbacks.add(callback);
  return () => {
    rendererDisposalCallbacks.delete(callback);
  };
}

export function destroyRenderer(): void {
  if (renderer == null) return;
  for (const callback of rendererDisposalCallbacks) {
    callback();
  }
  renderer.dispose();
  wasContextLossForcedByTeardown = true;
  renderer.forceContextLoss();
  renderer = null;
  notifyAboutDisposedRenderer();
}

// Rendering at a higher pixel ratio hardly looks sharper, but would multiply the number of
// rendered fragments further (e.g., 9x for a ratio of 3).
const MAX_VIEWPORT_PIXEL_RATIO = 2;

// The ratio between drawing buffer pixels and CSS pixels of the main render canvas.
// Rendering at the device pixel ratio (capped at MAX_VIEWPORT_PIXEL_RATIO) produces sharper
// output on HiDPI screens, but multiplies the number of rendered fragments (e.g., 4x for a
// ratio of 2).
export function getViewportPixelRatio(): number {
  const devicePixelRatio = typeof window !== "undefined" ? window.devicePixelRatio || 1 : 1;
  return computeViewportPixelRatio(
    Store.getState().userConfiguration.hiDpiRendering,
    devicePixelRatio,
  );
}

export function computeViewportPixelRatio(
  hiDpiRendering: boolean,
  devicePixelRatio: number,
): number {
  if (!hiDpiRendering) return 1;
  return Math.min(devicePixelRatio, MAX_VIEWPORT_PIXEL_RATIO);
}

// Calls the callback whenever window.devicePixelRatio changes, e.g., when the browser window is
// moved between a HiDPI and a regular display. Such a move doesn't change the window size,
// so no resize event is fired. Returns an unsubscribe function.
export function listenToDevicePixelRatioChanges(callback: () => void): () => void {
  if (typeof window === "undefined" || typeof window.matchMedia !== "function") return () => {};
  let mediaQuery: MediaQueryList | null = null;
  const onChange = () => {
    subscribe();
    callback();
  };
  // A resolution media query only matches a single ratio, so it has to be renewed on every change.
  const subscribe = () => {
    mediaQuery?.removeEventListener("change", onChange);
    mediaQuery = window.matchMedia(`(resolution: ${window.devicePixelRatio || 1}dppx)`);
    mediaQuery.addEventListener("change", onChange);
  };
  subscribe();
  return () => mediaQuery?.removeEventListener("change", onChange);
}

export function getRenderer(): WebGLRenderer {
  if (renderer != null) return renderer;
  // A fresh context is being created, so any future context loss is genuine again.
  wasContextLossForcedByTeardown = false;

  const renderCanvasElement = document.getElementById("render-canvas");
  renderer = (
    renderCanvasElement != null
      ? // Create a WebGL2 renderer
        new WebGLRenderer({
          canvas: renderCanvasElement,
          // This prevents flickering when rendering to a buffer instead of the canvas
          preserveDrawingBuffer: true,
          // Apparently, there's a bug in the antialias implementation of browsers so that
          // varyings that are marked with a flat modifier are still being interpolated.
          // This caused 1-fragment-wide stripes in the rendering output. Debugging the shader code
          // showed that the bucket addresses which are passed from vertex to fragment shader
          // were interpolated sometimes. Disabling antialiasing helped a bit for that, but there
          // were still problems which is why the fragment shader doesn't use the flat varying
          // for texels close to the bucket borders. Consequently, antialiasing can be enabled
          // without problems (probably) apart from a potential performance drop.
          antialias: Store.getState().userConfiguration.antialiasRendering,
        })
      : {}
  ) as WebGLRenderer;

  return renderer;
}

type GpuInfo = { vendor: string | null; renderer: string | null };

// The GPU vendor never changes during a session. Caching it avoids creating a context just for
// analytics, which can be expensive (especially with software rendering) and blocks the main thread.
let cachedGpuInfo: GpuInfo | null = null;

export function readGpuInfo(gl: WebGLRenderingContext | WebGL2RenderingContext): GpuInfo {
  if (cachedGpuInfo != null) return cachedGpuInfo;
  const info: GpuInfo = { vendor: null, renderer: null };
  const debugInfo = gl.getExtension("WEBGL_debug_renderer_info");
  if (debugInfo != null) {
    info.vendor = gl.getParameter(debugInfo.UNMASKED_VENDOR_WEBGL);
    info.renderer = gl.getParameter(debugInfo.UNMASKED_RENDERER_WEBGL);
    cachedGpuInfo = info;
  }
  return info;
}

function getGpuInfo(): GpuInfo {
  if (cachedGpuInfo != null) return cachedGpuInfo;
  // Prefer the context that is already in use. Creating a new one is only a fallback.
  const activeContext = renderer?.getContext();
  if (activeContext != null && !activeContext.isContextLost()) {
    return readGpuInfo(activeContext);
  }
  const gl = document.createElement("canvas").getContext("webgl2");
  if (gl == null) return { vendor: null, renderer: null };
  const info = readGpuInfo(gl);
  gl.getExtension("WEBGL_lose_context")?.loseContext();
  return info;
}

export function getWebGlAnalyticsInformation(state: WebknossosState) {
  const interpolationEnabled = state.datasetConfiguration.interpolation;

  return {
    url: location.href,
    userAgent: navigator?.userAgent,
    platform: navigator?.platform,
    interpolationEnabled,
    ...getGpuInfo(),
  };
}

if (typeof window !== "undefined") {
  // Call window.testContextLoss() in the console
  // to test the context loss recovery.
  function testContextLoss() {
    const renderer = getRenderer();
    const ext = renderer.getContext().getExtension("WEBGL_lose_context");
    if (ext == null) {
      return;
    }
    ext.loseContext();
    setTimeout(() => ext.restoreContext(), 2500);
  }
  // @ts-expect-error
  window.testContextLoss = testContextLoss;
}
