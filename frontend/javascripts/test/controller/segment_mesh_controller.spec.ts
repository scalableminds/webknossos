import { BoxGeometry, BufferAttribute, BufferGeometry, Mesh, MeshPhysicalMaterial } from "three";
import type { Vector3 } from "viewer/constants";
import { type BufferGeometryWithInfo, VertexSegmentMapping } from "viewer/controller/mesh_helpers";
import SegmentLOD from "viewer/controller/segment_lod";
import SegmentMeshController, {
  type MeshSceneNode,
} from "viewer/controller/segment_mesh_controller";
import { AnnotationTool } from "viewer/model/accessors/tool_accessor";
import { NO_LOD_MESH_INDEX } from "viewer/model/sagas/meshes/common_mesh_saga";
import Store from "viewer/store";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// The BVH worker can't be created in the test environment.
vi.mock("libs/compute_bvh_async", () => ({
  computeBvhAsync: vi.fn().mockResolvedValue(undefined),
}));

// Without an annotation, the highlighting of the active segment is skipped.
vi.mock("viewer/model/accessors/volumetracing_accessor", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  getActiveSegmentationTracing: () => null,
}));

const LAYER_NAME = "segmentation";
const SEGMENT_ID = 1n;

function createController() {
  const controller = new SegmentMeshController();
  // The material setup of real meshes needs a full store and is irrelevant here.
  vi.spyOn(controller, "constructMesh").mockImplementation(
    (_segmentId, _layerName, geometry) => new Mesh(geometry) as any as MeshSceneNode,
  );
  return controller;
}

function addChunk(controller: SegmentMeshController, lod: number) {
  controller.addMeshFromGeometry(
    new BoxGeometry(1, 1, 1),
    SEGMENT_ID,
    null,
    lod,
    LAYER_NAME,
    null,
    undefined,
  );
}

function getSegmentLODs(controller: SegmentMeshController): SegmentLOD[] {
  return (controller.getLayerGroup(LAYER_NAME)?.children ?? []).filter(
    (child): child is SegmentLOD => child instanceof SegmentLOD,
  );
}

describe("SegmentMeshController", () => {
  beforeEach(() => {
    vi.spyOn(Store, "getState").mockReturnValue({
      dataset: { dataSource: { scale: { factor: [1, 1, 1] } } },
      localSegmentationStateByLayer: {},
    } as any);
  });
  afterEach(() => vi.restoreAllMocks());

  it("keeps the SegmentLOD when a single LOD is replaced by another one", () => {
    const controller = createController();
    addChunk(controller, 0);
    const [segmentLOD] = getSegmentLODs(controller);

    controller.removeMeshById(SEGMENT_ID, LAYER_NAME, {
      lod: 0,
      additionalCoordinates: null,
    });
    addChunk(controller, 1);

    // Otherwise, the hysteresis state of the SegmentLOD would be lost.
    expect(getSegmentLODs(controller)).toEqual([segmentLOD]);
  });

  it("fully removes a segment whose only LOD was removed before", () => {
    const controller = createController();
    addChunk(controller, 0);

    // E.g., the chunks were removed to be replaced by the merged mesh, but loading
    // the merged mesh was cancelled.
    controller.removeMeshById(SEGMENT_ID, LAYER_NAME, {
      lod: 0,
      additionalCoordinates: null,
    });
    expect(controller.hasMesh(SEGMENT_ID, LAYER_NAME, null)).toBe(true);
    controller.removeMeshById(SEGMENT_ID, LAYER_NAME, {
      additionalCoordinates: null,
    });

    expect(controller.hasMesh(SEGMENT_ID, LAYER_NAME, null)).toBe(false);
    expect(getSegmentLODs(controller)).toEqual([]);
  });
});

describe("SegmentMeshController highlighting of ad-hoc chunks split by unmapped segment", () => {
  const ORIGINAL_COLOR: Vector3 = [0.1, 0.2, 0.3];
  const VERTICES_PER_SEGMENT = 4;

  beforeEach(() => {
    // The cast is needed because the controller only reads these few parts of the store state,
    // and building a complete WebknossosState would make the test much longer.
    vi.spyOn(Store, "getState").mockReturnValue({
      dataset: { dataSource: { scale: { factor: [1, 1, 1] } } },
      localSegmentationStateByLayer: {},
      uiInformation: { activeTool: AnnotationTool.PROOFREAD },
    } as any);
  });
  afterEach(() => vi.restoreAllMocks());

  // Creates a controller whose meshes have the material and the color attribute that the
  // highlighting needs.
  function createControllerWithMaterials(): SegmentMeshController {
    const controller = new SegmentMeshController();
    vi.spyOn(controller, "constructMesh").mockImplementation((_segmentId, _layerName, geometry) => {
      const material = Object.assign(
        new MeshPhysicalMaterial({
          vertexColors: true,
          emissiveIntensity: 0,
        }),
        { originalColor: ORIGINAL_COLOR },
      );
      const colors = new Float32Array(geometry.attributes.position.count * 3);
      for (let i = 0; i < geometry.attributes.position.count; i++) {
        colors.set(ORIGINAL_COLOR, i * 3);
      }
      geometry.setAttribute("color", new BufferAttribute(colors, 3));
      // The cast only narrows the type of `parent`. The controller sets it when it adds the mesh
      // to its scene group.
      return new Mesh(geometry, material) as MeshSceneNode;
    });
    return controller;
  }

  // Adds an ad-hoc chunk with VERTICES_PER_SEGMENT vertices per unmapped segment, or without a
  // vertexSegmentMapping if no unmapped segment ids are given. Returns the mesh of the chunk.
  function addAdHocChunk(
    controller: SegmentMeshController,
    unmappedSegmentIds: bigint[],
  ): MeshSceneNode {
    const vertexCount = Math.max(1, unmappedSegmentIds.length) * VERTICES_PER_SEGMENT;
    const geometry: BufferGeometryWithInfo = new BufferGeometry();
    geometry.setAttribute("position", new BufferAttribute(new Float32Array(vertexCount * 3), 3));
    if (unmappedSegmentIds.length > 0) {
      geometry.vertexSegmentMapping = new VertexSegmentMapping(
        unmappedSegmentIds,
        unmappedSegmentIds.map(() => VERTICES_PER_SEGMENT),
      );
    }
    controller.addMeshFromGeometry(
      geometry,
      SEGMENT_ID,
      null,
      NO_LOD_MESH_INDEX,
      LAYER_NAME,
      null,
      undefined,
    );
    // constructMesh is mocked by createControllerWithMaterials, so its last result is the mesh
    // that was just created.
    const mesh = vi.mocked(controller.constructMesh).mock.results.at(-1)?.value;
    if (mesh == null) {
      throw new Error("addMeshFromGeometry did not create a mesh.");
    }
    return mesh;
  }

  function getVertexColor(mesh: MeshSceneNode, vertex: number): number[] {
    return Array.from(mesh.geometry.attributes.color.array.slice(vertex * 3, vertex * 3 + 3));
  }

  it("highlights the hovered unmapped segment in all chunks that contain it", () => {
    const controller = createControllerWithMaterials();
    const hoveredChunk = addAdHocChunk(controller, [3n, 4n]);
    const otherChunkWith4 = addAdHocChunk(controller, [4n, 5n]);

    controller.highlightHoveredUnmappedSegment(hoveredChunk, 4n);
    expect(hoveredChunk.hoveredState).toEqual([{ range: [4, 8] }]);
    expect(otherChunkWith4.hoveredState).toEqual([{ range: [0, 4] }]);
    expect(getVertexColor(hoveredChunk, 0)).toEqual(ORIGINAL_COLOR.map(Math.fround));
    expect(getVertexColor(hoveredChunk, 4)).not.toEqual(ORIGINAL_COLOR.map(Math.fround));
    expect(getVertexColor(otherChunkWith4, 0)).not.toEqual(ORIGINAL_COLOR.map(Math.fround));

    controller.clearHoveredUnmappedSegmentHighlighting();
    expect(hoveredChunk.hoveredState).toBeNull();
    expect(otherChunkWith4.hoveredState).toBeNull();
    expect(getVertexColor(hoveredChunk, 4)).toEqual(ORIGINAL_COLOR.map(Math.fround));
    expect(getVertexColor(otherChunkWith4, 0)).toEqual(ORIGINAL_COLOR.map(Math.fround));
  });

  it("highlights the hovered unmapped segment in chunks that are added later", () => {
    const controller = createControllerWithMaterials();
    const hoveredChunk = addAdHocChunk(controller, [3n, 4n]);
    controller.highlightHoveredUnmappedSegment(hoveredChunk, 4n);

    // Chunks stream in while the cursor rests on unmapped segment 4.
    const laterChunkWith4 = addAdHocChunk(controller, [4n, 5n]);
    const laterChunkWithout4 = addAdHocChunk(controller, [5n]);
    expect(laterChunkWith4.hoveredState).toEqual([{ range: [0, 4] }]);
    expect(laterChunkWithout4.hoveredState).toBeUndefined();

    controller.clearHoveredUnmappedSegmentHighlighting();
    expect(laterChunkWith4.hoveredState).toBeNull();
    // After the hover ended, new chunks are no longer highlighted.
    const chunkAfterHover = addAdHocChunk(controller, [4n]);
    expect(chunkAfterHover.hoveredState).toBeUndefined();
  });

  it("highlights the hovered unmapped segment in chunks of the reloaded segment", () => {
    const controller = createControllerWithMaterials();
    const hoveredChunk = addAdHocChunk(controller, [3n, 4n]);
    controller.highlightHoveredUnmappedSegment(hoveredChunk, 4n);

    // E.g., the mesh is reloaded after a proofreading action, possibly several times while the
    // cursor rests on it.
    controller.removeMeshById(SEGMENT_ID, LAYER_NAME, {
      additionalCoordinates: null,
    });
    addAdHocChunk(controller, [4n]);
    controller.removeMeshById(SEGMENT_ID, LAYER_NAME, {
      additionalCoordinates: null,
    });
    const reloadedChunk = addAdHocChunk(controller, [4n]);
    expect(reloadedChunk.hoveredState).toEqual([{ range: [0, 4] }]);
    // Only the meshes in the scene are referenced, so that removed geometries are not kept alive.
    // The cast is needed to access the private field.
    expect((controller as any).meshesHighlightedByHitTest).toEqual([reloadedChunk]);

    controller.clearHoveredUnmappedSegmentHighlighting();
    expect(reloadedChunk.hoveredState).toBeNull();
  });

  it("keeps the highlighted parts of a chunk when another chunk of the segment is updated", () => {
    const controller = createControllerWithMaterials();
    const hoveredChunk = addAdHocChunk(controller, [3n, 4n]);
    const activeChunk = addAdHocChunk(controller, [4n, 5n]);

    // Unmapped segment 4 is active, so it is highlighted in both chunks. Hovering and unhovering
    // unmapped segment 3 updates the hovered chunk, which must not reset activeChunk.
    controller.updateActiveUnmappedSegmentIdHighlighting(4n);
    controller.highlightHoveredUnmappedSegment(hoveredChunk, 3n);
    controller.clearHoveredUnmappedSegmentHighlighting();

    expect(activeChunk.activeState).toEqual([{ range: [0, 4], color: undefined }]);
    expect(activeChunk.material.vertexColors).toBe(true);
    expect(getVertexColor(activeChunk, 0)).not.toEqual(ORIGINAL_COLOR.map(Math.fround));
  });

  it("highlights all chunks of a segment whose chunks have no vertexSegmentMapping", () => {
    const controller = createControllerWithMaterials();
    const hoveredChunk = addAdHocChunk(controller, []);
    const otherChunk = addAdHocChunk(controller, []);

    controller.highlightHoveredUnmappedSegment(hoveredChunk, null);
    expect(hoveredChunk.material.emissiveIntensity).toBeGreaterThan(0);
    expect(otherChunk.material.emissiveIntensity).toBeGreaterThan(0);

    controller.clearHoveredUnmappedSegmentHighlighting();
    expect(hoveredChunk.material.emissiveIntensity).toBe(0);
    expect(otherChunk.material.emissiveIntensity).toBe(0);
  });
});
