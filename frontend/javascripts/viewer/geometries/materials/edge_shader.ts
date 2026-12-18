import { M4x4 } from "libs/mjs";
import type TPS3D from "libs/thin_plate_spline";
import range from "lodash-es/range";
import template from "lodash-es/template";
import { type DataTexture, GLSL3, RawShaderMaterial } from "three";
import {
  COLOR_TEXTURE_WIDTH_FIXED,
  DIMMED_TREE_ALPHA_OFFSET,
  DIMMED_TREE_OPACITY,
} from "viewer/geometries/materials/node_shader";
import type { Uniforms } from "viewer/geometries/materials/plane_material_factory";
import {
  createWideLineUniforms,
  WIDE_LINE_MATERIAL_PARAMETERS,
} from "viewer/geometries/wide_lines";
import { getTransformsForSkeletonLayer } from "viewer/model/accessors/dataset_layer_transformation_accessor";
import { listenToStoreProperty } from "viewer/model/helpers/listener_helpers";
import shaderEditor from "viewer/model/helpers/shader_editor";
import {
  generateCalculateTpsOffsetFunction,
  generateTpsInitialization,
} from "viewer/shaders/thin_plate_spline.glsl";
import { formatNumberAsGLSLFloat } from "viewer/shaders/utils.glsl";
import { wideLineVertexFunctions } from "viewer/shaders/wide_lines.glsl";
import { Store } from "viewer/singletons";

class EdgeShader {
  material: RawShaderMaterial;
  // Renders the edges as screen-space quads with a configurable width (see WideLine).
  // It shares the uniforms with the regular material.
  wideLineMaterial: RawShaderMaterial;
  uniforms: Uniforms = {};
  scaledTps: TPS3D | null = null;
  oldVertexShaderCode: string | null = null;
  storePropertyUnsubscribers: Array<() => void> = [];

  constructor(treeColorTexture: DataTexture) {
    this.setupUniforms(treeColorTexture);
    this.material = new RawShaderMaterial({
      uniforms: this.uniforms,
      vertexShader: this.getVertexShader(),
      fragmentShader: this.getFragmentShader(),
      transparent: true,
      glslVersion: GLSL3,
    });
    shaderEditor.addMaterial("edge", this.material);
    this.wideLineMaterial = new RawShaderMaterial({
      uniforms: this.uniforms,
      vertexShader: this.getVertexShader(true),
      fragmentShader: this.getFragmentShader(true),
      transparent: true,
      glslVersion: GLSL3,
      ...WIDE_LINE_MATERIAL_PARAMETERS,
    });
    shaderEditor.addMaterial("wideEdge", this.wideLineMaterial);
  }

  setupUniforms(treeColorTexture: DataTexture): void {
    this.uniforms = {
      activeTreeId: {
        value: Number.NaN,
      },
      treeColors: {
        value: treeColorTexture,
      },
      // When >= 0, edge fragments are discarded unless they lie on the currently
      // visible section. The value is the perpendicular axis of the rendered
      // viewport (0 = x, 1 = y, 2 = z). -1 disables section clipping. It is set
      // per render pass, see SceneController.updateSceneForCam.
      clippingAxis: {
        value: -1,
      },
      currentSectionFlycamPosition: {
        value: [0, 0, 0],
      },
      ...createWideLineUniforms(),
    };

    const dataset = Store.getState().dataset;
    const nativelyRenderedLayerName =
      Store.getState().datasetConfiguration.nativelyRenderedLayerName;
    this.uniforms["transform"] = {
      value: M4x4.transpose(
        getTransformsForSkeletonLayer(dataset, nativelyRenderedLayerName).affineMatrix,
      ),
    };

    const { additionalCoordinates } = Store.getState().flycam;

    for (const coord of additionalCoordinates ?? []) {
      this.uniforms[`currentAdditionalCoord_${coord.name}`] = {
        value: 0,
      };
    }

    this.storePropertyUnsubscribers = [
      listenToStoreProperty(
        (storeState) => storeState.flycam.additionalCoordinates,
        (additionalCoordinates) => {
          for (const coord of additionalCoordinates ?? []) {
            this.uniforms[`currentAdditionalCoord_${coord.name}`].value = coord.value;
          }
        },
        true,
      ),

      listenToStoreProperty(
        (storeState) =>
          getTransformsForSkeletonLayer(
            storeState.dataset,
            storeState.datasetConfiguration.nativelyRenderedLayerName,
          ),
        (skeletonTransforms) => {
          const transforms = skeletonTransforms;
          const { affineMatrix } = transforms;

          const scaledTps = transforms.type === "thin_plate_spline" ? transforms.scaledTps : null;

          if (scaledTps) {
            this.scaledTps = scaledTps;
          } else {
            this.scaledTps = null;
          }

          this.uniforms["transform"].value = M4x4.transpose(affineMatrix);

          this.recomputeVertexShader();
        },
      ),
    ];
  }

  getMaterial(): RawShaderMaterial {
    return this.material;
  }

  recomputeVertexShader() {
    const newVertexShaderCode = this.getVertexShader();

    // Comparing to this.material.vertexShader does not work. The code seems
    // to be modified by a third party.
    if (this.oldVertexShaderCode != null && this.oldVertexShaderCode === newVertexShaderCode) {
      return;
    }

    this.oldVertexShaderCode = newVertexShaderCode;
    this.material.vertexShader = newVertexShaderCode;
    this.material.needsUpdate = true;
    this.wideLineMaterial.vertexShader = this.getVertexShader(true);
    this.wideLineMaterial.needsUpdate = true;
  }

  // If isWideLine is true, each edge is rendered as an instanced quad. Then, the attributes
  // of both edge vertices are available as <name>Start and <name>End (see WideLine).
  getVertexShader(isWideLine: boolean = false): string {
    const { additionalCoordinates } = Store.getState().flycam;

    return template(`
precision highp float;
precision highp int;

out vec3 color;

uniform mat4 modelViewMatrix;
uniform mat4 projectionMatrix;
uniform float activeTreeId;
uniform sampler2D treeColors;

uniform mat4 transform;

<% if (tpsTransform != null) { %>
  <%= generateTpsInitialization({Skeleton: tpsTransform}, "Skeleton") %>
  <%= generateCalculateTpsOffsetFunction("Skeleton", true) %>
<% } %>

<% additionalCoordinates.map((coord) => { %>
  uniform float currentAdditionalCoord_<%= coord.name %>;
<% }) %>

<% if (isWideLine) { %>
  uniform float lineWidth;
  uniform float pixelRatio;
  uniform vec2 resolution;

  ${wideLineVertexFunctions}

  in vec2 corner;
  in vec3 positionStart;
  in vec3 positionEnd;
  in float treeIdStart;

  <% additionalCoordinates.map((coord) => { %>
    in float additionalCoord_<%= coord.name %>Start;
    in float additionalCoord_<%= coord.name %>End;
  <% }) %>
<% } else { %>
  in vec3 position;
  in float treeId;

  <% additionalCoordinates.map((coord) => { %>
    in float additionalCoord_<%= coord.name %>;
  <% }) %>
<% } %>

out float alpha;
// Passed to the fragment shader so edges can be clipped partway along their
// length to the currently visible section (in voxel coordinates).
out vec3 v_position;

vec4 transformPosition(vec3 untransformedPosition) {
    <% if (tpsTransform != null) { %>
      vec3 tpsOffset = calculateTpsOffsetForSkeleton(untransformedPosition);
      return vec4(untransformedPosition + tpsOffset, 1.);
    <% } else { %>
      return transform * vec4(untransformedPosition, 1.);
    <% } %>
}

void main() {
    <% if (isWideLine) { %>
      // Deleted edges (and unused buffer slots) have the same start and end position.
      if (positionStart == positionEnd) {
        gl_Position = vec4(-1.0, -1.0, -1.0, -1.0);
        return;
      }
      bool isEnd = corner.x > 0.5;
      vec3 position = isEnd ? positionEnd : positionStart;
      float treeId = treeIdStart;
      <% additionalCoordinates.map((coord) => { %>
        float additionalCoord_<%= coord.name %> =
          isEnd ? additionalCoord_<%= coord.name %>End : additionalCoord_<%= coord.name %>Start;
      <% }) %>
    <% } %>

    alpha = 1.0;
    <% additionalCoordinates.map((coord) => { %>
      if (!isnan(additionalCoord_<%= coord.name %>) && additionalCoord_<%= coord.name %> != currentAdditionalCoord_<%= coord.name %>) {
        alpha = 0.;
      }
    <% }) %>

    <% if (tpsTransform != null) { %>
      initializeTPSArraysForSkeleton();
    <% } %>

    ivec2 treeIdToTextureCoordinate = ivec2(
      mod(treeId, ${COLOR_TEXTURE_WIDTH_FIXED}),
      mod(floor(treeId / ${COLOR_TEXTURE_WIDTH_FIXED}), ${COLOR_TEXTURE_WIDTH_FIXED})
    );
    vec4 rgba = texelFetch(treeColors, treeIdToTextureCoordinate, 0);
    bool isVisible = mod(rgba.a, ${formatNumberAsGLSLFloat(DIMMED_TREE_ALPHA_OFFSET)}) == 1.0;

    if (!isVisible) {
      gl_Position = vec4(-1.0, -1.0, -1.0, -1.0);
      return;
    }
    if (rgba.a >= ${formatNumberAsGLSLFloat(DIMMED_TREE_ALPHA_OFFSET)}) {
      alpha *= ${formatNumberAsGLSLFloat(DIMMED_TREE_OPACITY)};
    }

    // As nodes are rendered in the center of a voxel, so are edges.
    vec3 positionWithOffset = position + vec3(0.5);
    v_position = positionWithOffset;

    <% if (isWideLine) { %>
      gl_Position = getWideLineClipPosition(
        modelViewMatrix * transformPosition(positionStart + vec3(0.5)),
        modelViewMatrix * transformPosition(positionEnd + vec3(0.5)),
        corner,
        // Thinner quads would not be rasterized without gaps.
        max(lineWidth * pixelRatio, 1.0),
        resolution
      );
    <% } else { %>
      gl_Position = projectionMatrix * modelViewMatrix * transformPosition(positionWithOffset);
    <% } %>


    color = rgba.rgb;
}`)({
      additionalCoordinates: additionalCoordinates || [],
      isWideLine,
      tpsTransform: this.scaledTps,
      generateTpsInitialization,
      generateCalculateTpsOffsetFunction,
      range,
    });
  }

  // If isWideLine is true, invisible fragments are discarded. Otherwise, they would write depth
  // across the line width before the nodes and other transparent objects are rendered.
  getFragmentShader(isWideLine: boolean = false): string {
    return `
precision highp float;
precision highp int;

uniform int clippingAxis;
uniform vec3 currentSectionFlycamPosition;

out vec4 fragColor;
in vec3 color;
in float alpha;
in vec3 v_position;

void main()
{
    // Clip the edge to the currently visible section. Because v_position is
    // interpolated linearly across the edge (orthographic projection), this
    // discards exactly the part of the edge that lies outside the section,
    // yielding a partially rendered edge instead of an all-or-nothing one.
    if (clippingAxis >= 0) {
      float sectionStart = floor(currentSectionFlycamPosition[clippingAxis]);
      float perpCoord = v_position[clippingAxis];
      if (perpCoord < sectionStart || perpCoord >= sectionStart + 1.0) {
        discard;
      }
    }

    ${isWideLine ? "if (alpha <= 0.0) discard;" : ""}
    fragColor = vec4(color, alpha);
}`;
  }

  destroy() {
    for (const fn of this.storePropertyUnsubscribers) {
      fn();
    }
    this.storePropertyUnsubscribers = [];

    // Avoid memory leaks on tear down.
    for (const key of Object.keys(this.uniforms)) {
      this.uniforms[key].value = null;
    }
  }
}

export default EdgeShader;
