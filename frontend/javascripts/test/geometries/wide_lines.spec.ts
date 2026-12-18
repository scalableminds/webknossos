import "test/helpers/apiHelpers";
import {
  BufferAttribute,
  BufferGeometry,
  DataTexture,
  DoubleSide,
  type InterleavedBufferAttribute,
  LineSegments,
} from "three";
import Cube from "viewer/geometries/cube";
import EdgeShader from "viewer/geometries/materials/edge_shader";
import { shouldRenderWideLines, WideLine } from "viewer/geometries/wide_lines";
import { updateUserSettingAction } from "viewer/model/actions/settings_actions";
import Store from "viewer/store";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

function createEdges() {
  const geometry = new BufferGeometry();
  geometry.setAttribute("position", new BufferAttribute(new Float32Array(4 * 2 * 3), 3));
  geometry.setAttribute("treeId", new BufferAttribute(new Float32Array(4 * 2), 1));
  const edgeShader = new EdgeShader(new DataTexture());
  const edges = new LineSegments(geometry, edgeShader.getMaterial());
  const wideLine = new WideLine(edges, {
    kind: "skeletonEdge",
    material: edgeShader.wideLineMaterial,
    attributeNames: ["position", "treeId"],
  });
  return { edges, wideLine, edgeShader };
}

describe("WideLine", () => {
  beforeEach(() => {
    // Simulate a HiDPI display. Its pixel ratio is only used with HiDPI rendering.
    vi.stubGlobal("window", { devicePixelRatio: 2 });
  });

  afterEach(() => {
    Store.dispatch(updateUserSettingAction("edgeWidth", 1));
    Store.dispatch(updateUserSettingAction("hiDpiRendering", false));
    vi.unstubAllGlobals();
  });

  it("should only render lines wider than one drawing buffer pixel as wide lines", () => {
    // Without HiDPI rendering (pixel ratio 1)
    expect(shouldRenderWideLines(0.5, 1)).toBe(false);
    expect(shouldRenderWideLines(1, 1)).toBe(false);
    expect(shouldRenderWideLines(1.5, 1)).toBe(true);
    // With HiDPI rendering on a display with two device pixels per CSS pixel
    expect(shouldRenderWideLines(0.5, 2)).toBe(false);
    expect(shouldRenderWideLines(1, 2)).toBe(true);
    // With HiDPI rendering on a display with 1.5 device pixels per CSS pixel
    expect(shouldRenderWideLines(0.5, 1.5)).toBe(false);
    expect(shouldRenderWideLines(1, 1.5)).toBe(true);
  });

  it("should render bounding boxes 1 CSS pixel wide with HiDPI rendering", () => {
    const cube = new Cube({
      min: [0, 0, 0],
      max: [10, 10, 10],
      isHighlighted: false,
      isActive: false,
    });
    const [wideLine] = cube.wideLines;
    // Disabled wide lines are not attached and have no geometry.
    expect(wideLine.parent).toBeNull();
    expect(wideLine.geometry.getAttribute("positionStart")).toBeUndefined();

    // The edge width only affects skeleton edges.
    Store.dispatch(updateUserSettingAction("edgeWidth", 3));
    expect(wideLine.parent).toBeNull();
    expect(cube.cube.layers.mask).toBe(1);

    Store.dispatch(updateUserSettingAction("hiDpiRendering", true));
    expect(wideLine.parent).toBe(cube.cube);
    expect(cube.cube.layers.mask).toBe(0);

    // The cube's line strip shares its vertices with the wide line, also after the corners change
    // (which replaces the position attribute).
    cube.setCorners([1, 1, 1], [5, 5, 5]);
    const positionStart = wideLine.geometry.getAttribute(
      "positionStart",
    ) as InterleavedBufferAttribute;
    expect(positionStart.data.array).toBe(cube.cube.geometry.attributes.position.array);
    expect(positionStart.data.stride).toBe(3);

    cube.destroy();
    expect(wideLine.parent).toBeNull();
  });

  it("should toggle between native and wide lines", () => {
    const { edges, wideLine, edgeShader } = createEdges();
    expect(wideLine.parent).toBeNull();
    // The quads would be culled for mirroring transforms (e.g., of layer transformations) otherwise.
    expect(wideLine.material.side).toBe(DoubleSide);
    expect(edges.layers.mask).toBe(1);

    let disposedGeometries = 0;
    edges.geometry.addEventListener("dispose", () => disposedGeometries++);

    Store.dispatch(updateUserSettingAction("edgeWidth", 3));
    expect(wideLine.parent).toBe(edges);
    // The native line is hidden, but its children (the wide line) are still rendered.
    expect(edges.layers.mask).toBe(0);
    // The GPU buffers of the native line are freed.
    expect(disposedGeometries).toBe(1);

    Store.dispatch(updateUserSettingAction("edgeWidth", 1));
    Store.dispatch(updateUserSettingAction("hiDpiRendering", true));
    expect(wideLine.parent).toBe(edges);

    let disposedWideGeometries = 0;
    wideLine.geometry.addEventListener("dispose", () => disposedWideGeometries++);
    Store.dispatch(updateUserSettingAction("hiDpiRendering", false));
    expect(wideLine.parent).toBeNull();
    expect(edges.layers.mask).toBe(1);
    // The GPU buffers of the wide line are freed.
    expect(disposedWideGeometries).toBe(1);

    // With HiDPI rendering, 0.5 CSS pixels are one device pixel, i.e., a native line.
    Store.dispatch(updateUserSettingAction("hiDpiRendering", true));
    expect(wideLine.parent).toBe(edges);
    Store.dispatch(updateUserSettingAction("edgeWidth", 0.5));
    expect(wideLine.parent).toBeNull();

    wideLine.dispose();
    edgeShader.destroy();
    expect(wideLine.parent).toBeNull();
  });

  it("should share the vertex data of the source edges", () => {
    const { edges, wideLine, edgeShader } = createEdges();
    Store.dispatch(updateUserSettingAction("edgeWidth", 3));
    const positionStart = wideLine.geometry.getAttribute(
      "positionStart",
    ) as InterleavedBufferAttribute;
    const treeIdEnd = wideLine.geometry.getAttribute("treeIdEnd") as InterleavedBufferAttribute;
    const sourcePosition = edges.geometry.attributes.position as BufferAttribute;
    expect(positionStart.data.array).toBe(sourcePosition.array);
    // Each segment consists of two vertices.
    expect(positionStart.data.stride).toBe(6);
    expect(treeIdEnd.offset).toBe(1);

    // Updates of the source attribute are uploaded for the wide line as well.
    const versionBefore = positionStart.data.version;
    sourcePosition.needsUpdate = true;
    expect(positionStart.data.version).toBe(versionBefore + 1);
    wideLine.dispose();
    edgeShader.destroy();
  });
});
