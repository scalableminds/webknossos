import { baseDatasetViewConfiguration } from "types/schemas/dataset_view_configuration.schema";
import { FillModeEnum, OverwriteModeEnum, TDViewDisplayModeEnum } from "viewer/constants";

export const userSettings = {
  clippingDistance: {
    type: "number",
    minimum: 1,
    maximum: 12000,
  },
  clippingDistanceFlight: {
    type: "number",
    minimum: 1,
    maximum: 127,
  },
  clipSkeletonToCurrentSection: {
    type: "boolean",
  },
  crosshairSize: {
    type: "number",
    minimum: 0.05,
    maximum: 0.5,
  },
  displayCrosshair: {
    type: "boolean",
  },
  displayScalebars: {
    type: "boolean",
  },
  dynamicSpaceDirection: {
    type: "boolean",
  },
  keyboardDelay: {
    type: "number",
    minimum: 0,
    maximum: 500,
  },
  mouseRotateValue: {
    type: "number",
    minimum: 0.0001,
    maximum: 0.02,
  },
  moveValue: {
    type: "number",
    minimum: 30,
    maximum: 14000,
  },
  moveValue3d: {
    type: "number",
    minimum: 30,
    maximum: 14000,
  },
  newNodeNewTree: {
    type: "boolean",
  },
  centerNewNode: {
    type: "boolean",
  },
  highlightCommentedNodes: {
    type: "boolean",
  },
  // The node radius is the actual radius of the node in nm, it's dependent on zoom and dataset scale
  nodeRadius: {
    type: "number",
    minimum: 1,
    maximum: 5000,
  },
  overrideNodeRadius: {
    type: "boolean",
  },
  // The node size is measured in pixels - it's independent of zoom and dataset scale
  particleSize: {
    type: "number",
    minimum: 1,
    maximum: 20,
  },
  // The width of skeleton edges is measured in CSS pixels - it's independent of zoom and dataset scale
  // Edges are never thinner than one rendered pixel, e.g., 0.5 is as thin as possible with
  // HiDPI rendering on a display with two device pixels per CSS pixel.
  edgeWidth: {
    type: "number",
    minimum: 0.5,
    maximum: 10,
  },
  radius: {
    type: "number",
    minimum: 1,
    maximum: 5000,
  },
  rotateValue: {
    type: "number",
    minimum: 0.001,
    maximum: 0.08,
  },
  sortCommentsAsc: {
    type: "boolean",
  },
  // The order of the tree list. Only an order by a built-in field is saved.
  treeListSort: {
    type: "object",
    properties: {
      field: {
        type: "object",
        properties: {
          kind: { enum: ["builtin"] },
          field: { enum: ["id", "name", "creationTime", "nodeCount"] },
        },
        required: ["kind", "field"],
        additionalProperties: false,
      },
      direction: { enum: ["asc", "desc"] },
    },
    required: ["field", "direction"],
    additionalProperties: false,
  },
  sphericalCapRadius: {
    type: "number",
    minimum: 50,
    maximum: 500,
  },
  tdViewDisplayPlanes: {
    type: "string",
    enum: Object.values(TDViewDisplayModeEnum),
  },
  tdViewDisplayDatasetBorders: {
    type: "boolean",
  },
  tdViewUsePerspectiveCamera: {
    type: "boolean",
  },
  hideTreeRemovalWarning: {
    type: "boolean",
  },
  // Note that the `maximum` limit is a theoretical one. An actual upper limit
  // is computed depending on the existing magnifications. See
  // getMaximumBrushSize() and its usage in SettingsReducer.
  brushSize: {
    type: "number",
    minimum: 1,
    maximum: 30000,
  },
  autoSaveLayouts: {
    type: "boolean",
  },
  autoRenderMeshInProofreading: {
    type: "boolean",
  },
  gpuMemoryFactor: {
    type: "number",
  },
  segmentationOpacity: {
    type: "number",
    minimum: 0,
    maximum: 100,
  },
  overwriteMode: {
    type: "string",
    enum: Object.values(OverwriteModeEnum),
  },
  fillMode: {
    type: "string",
    enum: Object.values(FillModeEnum),
  },
  useLegacyBindings: {
    type: "boolean",
  },
  mipRaymarchingSteps: {
    type: "number",
    minimum: 16,
    maximum: 512,
  },
  mipDepthWrite: {
    type: "boolean",
  },
  ...baseDatasetViewConfiguration,
};
export default {
  $schema: "http://json-schema.org/draft-06/schema#",
  definitions: {
    "types::UserSettings": {
      type: ["object", "null"],
      properties: userSettings,
      additionalProperties: false,
    },
  },
};
