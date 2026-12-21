import app from "app";
import {
  type BufferAttribute,
  Color,
  DoubleSide,
  Float32BufferAttribute,
  InstancedBufferGeometry,
  InstancedInterleavedBuffer,
  InterleavedBufferAttribute,
  type Line,
  type LineBasicMaterial,
  LineSegments,
  Mesh,
  ShaderMaterial,
  Vector2,
  Vector4,
  type WebGLRenderer,
} from "three";
import { getViewportPixelRatio, listenToDevicePixelRatioChanges } from "viewer/controller/renderer";
import { listenToStoreProperty } from "viewer/model/helpers/listener_helpers";
import { wideLineVertexFunctions } from "viewer/shaders/wide_lines.glsl";
import Store, { type UserConfiguration } from "viewer/store";

// WebGL ignores the line width on most platforms, so that GL lines are always one drawing buffer
// pixel wide. This becomes too thin on HiDPI canvases and makes a configurable line width
// impossible. Therefore, lines can be rendered as screen-space quads instead (see WideLine).
// There are two kinds of wide lines:
// - "skeletonEdge": Skeleton edges with the user-configurable edge width.
// - "overlay": Other lines, such as bounding boxes and crosshairs, which are always 1 CSS pixel
//   wide.
export type WideLineKind = "skeletonEdge" | "overlay";

// Lines that are at most one drawing buffer pixel wide are rendered as native lines, which look
// the same but are cheaper. This keeps the default rendering (1 CSS pixel without HiDPI rendering)
// unchanged. widthInCssPixels * pixelRatio is the width in drawing buffer pixels.
export function shouldRenderWideLines(widthInCssPixels: number, pixelRatio: number): boolean {
  // The tolerance avoids wide lines for device pixel ratios that are a tiny bit above 1.
  return widthInCssPixels * pixelRatio > 1.001;
}

// The line width in CSS pixels.
function getWideLineWidth(
  userConfiguration: Pick<UserConfiguration, "edgeWidth">,
  kind: WideLineKind,
): number {
  return kind === "overlay" ? 1 : userConfiguration.edgeWidth;
}

function areWideLinesEnabled(kind: WideLineKind): boolean {
  return shouldRenderWideLines(
    getWideLineWidth(Store.getState().userConfiguration, kind),
    getViewportPixelRatio(),
  );
}

// Material parameters that every wide line material needs. The quads are always wound
// counter-clockwise on screen, so they would be culled for objects whose world matrix mirrors
// (negative determinant), as three.js flips the front face for those. A single pass suffices
// for transparent materials, as the quads are flat.
export const WIDE_LINE_MATERIAL_PARAMETERS = {
  side: DoubleSide,
  forceSinglePass: true,
} as const;

// The uniforms that every wide line shader needs to declare. They are set before each draw.
export function createWideLineUniforms() {
  return {
    // The line width in CSS pixels.
    lineWidth: { value: 1 },
    // The ratio between drawing buffer pixels and CSS pixels of the current render target.
    pixelRatio: { value: 1 },
    // The size of the current viewport in drawing buffer pixels.
    resolution: { value: new Vector2(1, 1) },
  };
}

const currentViewport = new Vector4();
function updateWideLineUniforms(
  renderer: WebGLRenderer,
  uniforms: ShaderMaterial["uniforms"],
  kind: WideLineKind,
): void {
  // Offscreen renderings (picking, screenshots) use render targets sized in CSS pixels,
  // consistent with the node shader.
  uniforms.pixelRatio.value = renderer.getRenderTarget() == null ? renderer.getPixelRatio() : 1;
  renderer.getCurrentViewport(currentViewport);
  uniforms.resolution.value.set(currentViewport.z, currentViewport.w);
  uniforms.lineWidth.value = getWideLineWidth(Store.getState().userConfiguration, kind);
}

// Shares the array of a (non-instanced) attribute of the source line as an instanced attribute.
// Its version mirrors the one of the source attribute, so that it is re-uploaded to the GPU
// whenever the source attribute is marked as updated.
class MirroredInstancedInterleavedBuffer extends InstancedInterleavedBuffer {
  constructor(source: BufferAttribute, stride: number) {
    super(source.array, stride, 1);
    this.setUsage(source.usage);
    Object.defineProperty(this, "version", {
      get: () => source.version,
      set: () => {},
    });
  }
}

// Two triangles that form the quad of a line segment, see wideLineVertexFunctions.
// biome-ignore format: don't format array
const QUAD_CORNERS = [
  0, -1,
  0, 1,
  1, -1,
  1, 1,
];
const QUAD_INDICES = [0, 2, 1, 2, 3, 1];

const DEFAULT_VERTEX_SHADER = `
attribute vec2 corner;
attribute vec3 positionStart;
attribute vec3 positionEnd;

uniform float lineWidth;
uniform float pixelRatio;
uniform vec2 resolution;

${wideLineVertexFunctions}

void main() {
  // Like native lines, segments of length zero are not rendered.
  if (positionStart == positionEnd) {
    gl_Position = vec4(-1.0, -1.0, -1.0, -1.0);
    return;
  }
  vec4 viewStart = modelViewMatrix * vec4(positionStart, 1.0);
  vec4 viewEnd = modelViewMatrix * vec4(positionEnd, 1.0);
  gl_Position = getWideLineClipPosition(
    viewStart,
    viewEnd,
    corner,
    // Thinner quads would not be rasterized without gaps.
    max(lineWidth * pixelRatio, 1.0),
    resolution
  );
  #ifdef LIES_ON_LOCAL_XY_PLANE
    gl_Position = projectWideLineVertexOntoPlane(
      gl_Position,
      (corner.x < 0.5 ? viewStart : viewEnd).xyz,
      normalize(normalMatrix * vec3(0.0, 0.0, 1.0))
    );
  #endif
}
`;

const DEFAULT_FRAGMENT_SHADER = `
uniform vec3 color;
uniform float opacity;

void main() {
  gl_FragColor = vec4(color, opacity);
  // Like the built-in materials, convert the (linear) color to the output color space.
  #include <colorspace_fragment>
}
`;

// A material that renders the quads like the LineBasicMaterial of the source line.
function createDefaultMaterial(
  sourceMaterial: LineBasicMaterial,
  liesOnLocalXyPlane: boolean,
): ShaderMaterial {
  return new ShaderMaterial({
    defines: liesOnLocalXyPlane ? { LIES_ON_LOCAL_XY_PLANE: "" } : {},
    // Quads that lie on a plane have the same depth as the plane. Rounding errors in the
    // rasterization grow with the slope of the plane, so a constant depth offset isn't enough.
    // The polygon offset pulls the quad towards the camera by a tenth of its depth change per
    // pixel (plus the smallest resolvable offset), which still keeps it behind anything in front
    // of the plane.
    polygonOffset: liesOnLocalXyPlane,
    polygonOffsetFactor: liesOnLocalXyPlane ? -0.1 : 0,
    polygonOffsetUnits: liesOnLocalXyPlane ? -1 : 0,
    uniforms: {
      ...createWideLineUniforms(),
      color: { value: new Color() },
      opacity: { value: 1 },
    },
    vertexShader: DEFAULT_VERTEX_SHADER,
    fragmentShader: DEFAULT_FRAGMENT_SHADER,
    transparent: sourceMaterial.transparent,
    depthTest: sourceMaterial.depthTest,
    depthWrite: sourceMaterial.depthWrite,
    ...WIDE_LINE_MATERIAL_PARAMETERS,
  });
}

type WideLineOptions = {
  // Defaults to "overlay".
  kind?: WideLineKind;
  // The material of the quads. Its vertex shader needs to position the quads (see
  // wideLineVertexFunctions) and declare the uniforms of createWideLineUniforms. Its parameters
  // should include WIDE_LINE_MATERIAL_PARAMETERS. By default, a material that mimics the
  // LineBasicMaterial of the source line is used.
  material?: ShaderMaterial;
  // The attributes of the source geometry that are passed to the shader as instanced
  // <name>Start and <name>End attributes (the values of the segment's start and end vertex).
  // Defaults to ["position"].
  attributeNames?: string[];
  // Defaults to the renderOrder of the source line.
  renderOrder?: number;
  // Whether the source line lies on the z = 0 plane of its local coordinate system, which is
  // rendered, too (e.g., crosshairs on a data plane). Then, the quads get the depth of that plane,
  // so that the plane doesn't hide parts of them (see projectWideLineVertexOntoPlane).
  // Only supported by the default material.
  liesOnLocalXyPlane?: boolean;
};

const wideLines = new Set<WideLine>();
let stopListeningToWideLineSettings: (() => void) | null = null;

function updateAllWideLines() {
  for (const line of wideLines) {
    line.updateVisibility();
  }
  app.vent.emit("rerender");
}

function registerWideLine(wideLine: WideLine) {
  if (stopListeningToWideLineSettings == null) {
    // Whether wide lines are enabled depends on the settings and the device pixel ratio.
    const stopListeningToStore = listenToStoreProperty(
      // A primitive value, so that the handler is only called if one of the modes changes.
      () => `${areWideLinesEnabled("skeletonEdge")}_${areWideLinesEnabled("overlay")}`,
      updateAllWideLines,
    );
    const stopListeningToPixelRatio = listenToDevicePixelRatioChanges(updateAllWideLines);
    stopListeningToWideLineSettings = () => {
      stopListeningToStore();
      stopListeningToPixelRatio();
    };
  }
  wideLines.add(wideLine);
  wideLine.updateVisibility();
}

function unregisterWideLine(wideLine: WideLine) {
  wideLines.delete(wideLine);
  if (wideLines.size === 0 && stopListeningToWideLineSettings != null) {
    stopListeningToWideLineSettings();
    stopListeningToWideLineSettings = null;
  }
}

/*
 * Renders a Line or LineSegments object (the source) as screen-space quads with a width in CSS
 * pixels (see WideLineKind). Each segment is drawn as an instanced quad.
 *
 * A WideLine adds itself to the scene graph, so its owner only creates it, calls syncGeometry()
 * when needed and disposes it. The source always stays in the scene graph as the anchor:
 * - While wide lines of its kind are enabled (see shouldRenderWideLines), the WideLine is a child
 *   of the source and draws the line instead of it. As a child, it inherits the transformation,
 *   visibility and draw range of the source. The source is hidden by disabling its layers, which,
 *   unlike visible = false, does not hide its children. The GPU buffers of the source are freed.
 * - Otherwise, the WideLine is not attached, so it costs nothing on the GPU (no buffers, no shader
 *   compilation). Its geometry is only built once it is enabled, and its GPU buffers are freed
 *   when it is disabled again. The source is rendered as a native line.
 *
 * Only draw ranges starting at 0 are supported.
 */
export class WideLine extends Mesh<InstancedBufferGeometry, ShaderMaterial> {
  private readonly source: Line;
  private readonly kind: WideLineKind;
  private readonly attributeNames: string[];
  private readonly ownsMaterial: boolean;
  private syncedPositionAttribute: unknown = null;
  private isSyncScheduled = false;
  private isDisposed = false;
  // Whether wide lines of this kind are enabled, i.e., this wide line is attached to its source.
  private isEnabled = false;

  constructor(source: Line, options: WideLineOptions = {}) {
    const material =
      options.material ??
      createDefaultMaterial(
        source.material as LineBasicMaterial,
        options.liesOnLocalXyPlane ?? false,
      );
    super(new InstancedBufferGeometry(), material);
    this.source = source;
    this.kind = options.kind ?? "overlay";
    this.attributeNames = options.attributeNames ?? ["position"];
    this.ownsMaterial = options.material == null;
    // The quads are positioned in the vertex shader.
    this.frustumCulled = false;
    this.renderOrder = options.renderOrder ?? source.renderOrder;
    // The geometry is only built and attached to the source once wide lines are enabled (see
    // updateVisibility), so that disabled wide lines don't cost anything (e.g., shader
    // compilation or GPU memory).
    registerWideLine(this);
  }

  // Builds the quad geometry for the current attributes of the source. The quads read their data
  // directly from the arrays of the source attributes; nothing is copied.
  // In-place updates of the source attributes don't need this method: setting needsUpdate on the
  // source attribute also re-uploads the shared array (see MirroredInstancedInterleavedBuffer).
  // Call it only after an attribute of the source geometry was replaced by a new object (e.g., by
  // setFromPoints), because the quads would still read the old array. Replacements are detected
  // by checking the position attribute only. If the call is missing, onBeforeRender skips one
  // frame and syncs the geometry itself. While the WideLine is disabled, this does nothing; the
  // geometry is synced once it is enabled.
  syncGeometry(): void {
    if (!this.isEnabled) {
      // The geometry is synced once wide lines are enabled.
      return;
    }
    const sourceAttributes = this.source.geometry.attributes;
    const positionAttribute = sourceAttributes.position ?? null;
    if (positionAttribute === this.syncedPositionAttribute) {
      return;
    }
    // Segments use two vertices each, whereas consecutive segments of a line strip share a vertex.
    const verticesPerStep = this.source instanceof LineSegments ? 2 : 1;
    const geometry = new InstancedBufferGeometry();
    geometry.setIndex(QUAD_INDICES);
    geometry.setAttribute("corner", new Float32BufferAttribute(QUAD_CORNERS, 2));
    // A source without positions (e.g., a cube before its corners are set) yields an empty geometry.
    for (const name of positionAttribute != null ? this.attributeNames : []) {
      const attribute = sourceAttributes[name] as BufferAttribute;
      const { itemSize } = attribute;
      const buffer = new MirroredInstancedInterleavedBuffer(attribute, verticesPerStep * itemSize);
      geometry.setAttribute(`${name}Start`, new InterleavedBufferAttribute(buffer, itemSize, 0));
      geometry.setAttribute(
        `${name}End`,
        new InterleavedBufferAttribute(buffer, itemSize, itemSize),
      );
    }
    this.geometry.dispose();
    this.geometry = geometry;
    this.syncedPositionAttribute = positionAttribute;
  }

  updateVisibility(): void {
    const isEnabled = areWideLinesEnabled(this.kind);
    if (isEnabled === this.isEnabled) {
      return;
    }
    this.isEnabled = isEnabled;
    // Only one of the native and the wide line is rendered. Disposing the geometry of the other
    // one frees its GPU buffers (e.g., for skeletons with millions of edges). The buffers are
    // uploaded again when it is rendered the next time.
    if (isEnabled) {
      this.syncGeometry();
      this.source.add(this);
      // A disabled layer only hides the source, but not its children (i.e., this wide line).
      this.source.layers.disableAll();
      this.source.geometry.dispose();
    } else {
      this.removeFromParent();
      this.source.layers.set(0);
      this.geometry.dispose();
    }
  }

  onBeforeRender(renderer: WebGLRenderer): void {
    const sourceGeometry = this.source.geometry;
    const positionAttribute = sourceGeometry.attributes.position ?? null;
    if (positionAttribute !== this.syncedPositionAttribute) {
      // syncGeometry() was not called after the source attribute was replaced. The geometry
      // cannot be replaced during rendering, so skip this frame and render again.
      this.geometry.instanceCount = 0;
      if (!this.isSyncScheduled) {
        this.isSyncScheduled = true;
        queueMicrotask(() => {
          this.isSyncScheduled = false;
          if (this.isDisposed) return;
          this.syncGeometry();
          app.vent.emit("rerender");
        });
      }
      return;
    }
    if (positionAttribute == null) {
      this.geometry.instanceCount = 0;
      return;
    }

    const vertexCount = Math.min(sourceGeometry.drawRange.count, positionAttribute.count);
    this.geometry.instanceCount =
      this.source instanceof LineSegments
        ? Math.floor(vertexCount / 2)
        : Math.max(vertexCount - 1, 0);

    const { uniforms } = this.material;
    updateWideLineUniforms(renderer, uniforms, this.kind);
    if (this.ownsMaterial) {
      const sourceMaterial = this.source.material as LineBasicMaterial;
      uniforms.color.value.copy(sourceMaterial.color);
      uniforms.opacity.value = sourceMaterial.opacity;
    }
    // The material might be shared between objects, so the uniforms need to be uploaded for
    // each object.
    this.material.uniformsNeedUpdate = true;
  }

  dispose(): void {
    this.isDisposed = true;
    unregisterWideLine(this);
    this.removeFromParent();
    this.source.layers.set(0);
    this.geometry.dispose();
    if (this.ownsMaterial) {
      this.material.dispose();
    }
  }
}
