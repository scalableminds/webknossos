import update from "immutability-helper";
import type { Matrix4x4 } from "libs/mjs";
import { M4x4, V3 } from "libs/mjs";
import { clamp, map3, mod } from "libs/utils";
import { Euler, Matrix4, Vector3 as ThreeVector3 } from "three";
import type { VoxelSize } from "types/api_types";
import type { Vector3 } from "viewer/constants";
import {
  getRotationInDegrees,
  getRotationInRadian,
  getValidZoomRangeForUser,
  rotateOnAxis,
  ZOOM_STEP_INTERVAL,
} from "viewer/model/accessors/flycam_accessor";
import type { Action } from "viewer/model/actions/actions";
import Dimensions from "viewer/model/dimensions";
import { getVoxelPerPixel } from "viewer/model/scaleinfo";
import type { WebknossosState } from "viewer/store";
import { getUnifiedAdditionalCoordinates } from "../accessors/dataset_accessor";
import {
  getGlobalVoxelSize,
  getGlobalVoxelSizeFromState,
  getTransformedDatasetBoundingBox,
  isValidNativelyRenderedLayerName,
} from "../accessors/dataset_layer_transformation_accessor";
import type { MoveFlycamOrthoAction, MovePlaneFlycamOrthoAction } from "../actions/flycam_actions";

function cloneMatrix(m: Matrix4x4): Matrix4x4 {
  return [
    m[0],
    m[1],
    m[2],
    m[3],
    m[4],
    m[5],
    m[6],
    m[7],
    m[8],
    m[9],
    m[10],
    m[11],
    m[12],
    m[13],
    m[14],
    m[15],
  ];
}

// Avoid creating new THREE object for some actions.
const flycamRotationEuler = new Euler();
const flycamRotationMatrix = new Matrix4();
const deltaInWorld = new ThreeVector3();

function rotateOnAxisWithDistance(
  zoomStep: number,
  distance: number,
  currentMatrix: Matrix4x4,
  angle: number,
  axis: Vector3,
): Matrix4x4 {
  const distanceVecNegative: Vector3 = [0, 0, -zoomStep * distance];
  const distanceVecPositive: Vector3 = [0, 0, zoomStep * distance];
  let matrix = M4x4.translate(distanceVecNegative, currentMatrix, []);
  matrix = rotateOnAxis(matrix, angle, axis);
  return M4x4.translate(distanceVecPositive, matrix, []);
}

function keepRotationInBounds(rotation: Vector3): Vector3 {
  const rotationInBounds = map3((v) => mod(Math.round(v), 360), rotation);
  return rotationInBounds;
}

function rotateReducer(
  state: WebknossosState,
  angle: number,
  axis: Vector3,
  regardDistance: boolean,
): WebknossosState {
  if (Number.isNaN(angle)) {
    return state;
  }

  const { flycam } = state;
  const updatedMatrix = regardDistance
    ? rotateOnAxisWithDistance(
        flycam.zoomStep,
        state.userConfiguration.sphericalCapRadius,
        flycam.currentMatrix,
        angle,
        axis,
      )
    : rotateOnAxis(flycam.currentMatrix, angle, axis);
  const updatedRotation = getRotationInDegrees(updatedMatrix);

  return update(state, {
    flycam: {
      currentMatrix: {
        $set: updatedMatrix,
      },
      rotation: {
        $set: keepRotationInBounds(updatedRotation),
      },
    },
  });
}

function resetMatrix(matrix: Matrix4x4, voxelSize: VoxelSize) {
  // The flycam's local coordinates are measured in multiples of the smallest voxel extent.
  const scale = getVoxelPerPixel(voxelSize);
  // Save position
  const position = [matrix[12], matrix[13], matrix[14]];
  // Reset rotation. The default rotation of 180 degree around z is applied.
  const newMatrix = rotateOnAxis(M4x4.scale(scale, M4x4.identity(), []), Math.PI, [0, 0, 1]);
  // Restore position
  newMatrix[12] = position[0];
  newMatrix[13] = position[1];
  newMatrix[14] = position[2];
  return newMatrix;
}

function moveReducer(state: WebknossosState, vector: Vector3): WebknossosState {
  const matrix = cloneMatrix(state.flycam.currentMatrix);

  if (!vector.includes(Number.NaN)) {
    matrix[12] += vector[0];
    matrix[13] += vector[1];
    matrix[14] += vector[2];
  }

  return update(state, {
    flycam: {
      currentMatrix: {
        $set: matrix,
      },
    },
  });
}

// Below this magnitude, a delta component is considered floating-point noise (e.g. from
// rotating by 180 degrees, where Math.sin(Math.PI) is not exactly 0) rather than an
// intentional move along that axis.
const MOVED_AXIS_EPSILON = 1e-7;

// Only clamps the axes that this move actually changed, so an axis that is already
// out-of-bounds from a previous (unclamped) pan/keyboard move is left alone.
function clampPositionToDatasetBounds(state: WebknossosState, moveDelta: Vector3): WebknossosState {
  const { dataset } = state;

  if (dataset == null) {
    return state;
  }

  const { min, max } = getTransformedDatasetBoundingBox(
    dataset,
    state.datasetConfiguration.nativelyRenderedLayerName,
  );
  const matrix = cloneMatrix(state.flycam.currentMatrix);

  for (let i = 0; i < 3; i++) {
    if (Math.abs(moveDelta[i]) > MOVED_AXIS_EPSILON) {
      matrix[12 + i] = clamp(
        min[i],
        matrix[12 + i],
        // Subtract 1 because max is exclusive
        max[i] - 1,
      );
    }
  }

  return update(state, {
    flycam: {
      currentMatrix: {
        $set: matrix,
      },
    },
  });
}

export function zoomReducer(state: WebknossosState, zoomStep: number): WebknossosState {
  const [min, max] = getValidZoomRangeForUser(state);
  let newZoomStep = clamp(min, zoomStep, max);

  if (Number.isNaN(newZoomStep)) {
    newZoomStep = 1;
  }

  const newState = update(state, {
    flycam: {
      zoomStep: {
        $set: newZoomStep,
      },
    },
  });
  return newState;
}
export function setDirectionReducer(state: WebknossosState, direction: Vector3) {
  const previousSpaceDirectionOrtho = state.flycam.spaceDirectionOrtho;
  const spaceDirectionOrtho = map3((el, index) => {
    if (el === 0) {
      return previousSpaceDirectionOrtho[index];
    }

    return el < 0 ? -1 : 1;
  }, direction);
  return update(state, {
    flycam: {
      direction: {
        $set: direction,
      },
      spaceDirectionOrtho: {
        $set: spaceDirectionOrtho,
      },
    },
  });
}

// The way rotations are currently handled / interpreted is quirky. See here for more information:
// https://www.notion.so/scalableminds/3D-Rotations-3D-Scene-210b51644c6380c2a4a6f5f3c069738a?source=copy_link#22bb51644c63800fb874e717e49da7bc
function setRotationReducer(state: WebknossosState, rotation: Vector3) {
  if (state.dataset != null) {
    const [x, y, z] = rotation;
    let matrix = resetMatrix(state.flycam.currentMatrix, getGlobalVoxelSizeFromState(state));
    matrix = rotateOnAxis(matrix, (-z * Math.PI) / 180, [0, 0, 1]);
    matrix = rotateOnAxis(matrix, (-y * Math.PI) / 180, [0, 1, 0]);
    matrix = rotateOnAxis(matrix, (-x * Math.PI) / 180, [1, 0, 0]);
    return update(state, {
      flycam: {
        currentMatrix: {
          $set: matrix,
        },
        rotation: {
          $set: keepRotationInBounds(rotation),
        },
      },
    });
  }

  return state;
}

function handleMoveFlycamOrtho(
  state: WebknossosState,
  action: MovePlaneFlycamOrthoAction | MoveFlycamOrthoAction,
  { transposeToPlane, useDatasetScale }: { transposeToPlane: boolean; useDatasetScale: boolean },
): WebknossosState {
  const { flycam } = state;

  const { planeId, increaseSpeedWithZoom } = action;
  const vector =
    transposeToPlane && planeId != null
      ? Dimensions.transDim(action.vector, planeId)
      : action.vector;
  const flycamRotation = getRotationInRadian(flycam);

  flycamRotationMatrix.makeRotationFromEuler(flycamRotationEuler.set(...flycamRotation, "ZYX"));
  let deltaInWorldV3 = deltaInWorld
    .set(...vector)
    .applyMatrix4(flycamRotationMatrix)
    .toArray();

  if (
    planeId != null &&
    state.userConfiguration.dynamicSpaceDirection &&
    action.useDynamicSpaceDirection
  ) {
    // Change direction of the value connected to space, based on the last direction
    deltaInWorldV3 = V3.multiply(deltaInWorldV3, state.flycam.spaceDirectionOrtho);
  }

  const zoomStep = increaseSpeedWithZoom ? flycam.zoomStep : 1;
  // With useDatasetScale, the vector is given in screen pixels.
  const scaleFactor: Vector3 = useDatasetScale
    ? getVoxelPerPixel(getGlobalVoxelSizeFromState(state), zoomStep)
    : [zoomStep, zoomStep, zoomStep];
  let deltaInWorldZoomed = V3.multiply(deltaInWorldV3, scaleFactor);

  const newState = moveReducer(state, deltaInWorldZoomed);
  return action.clampToDatasetBounds
    ? clampPositionToDatasetBounds(newState, deltaInWorldZoomed)
    : newState;
}

function FlycamReducer(state: WebknossosState, action: Action): WebknossosState {
  switch (action.type) {
    case "SET_DATASET": {
      // On a reload, the natively rendered layer is still the one of the previous
      // dataset or annotation. It's only validated once the settings are initialized,
      // so a layer that doesn't exist in the new dataset must not be resolved here.
      const { nativelyRenderedLayerName } = state.datasetConfiguration;
      const validNativelyRenderedLayerName = isValidNativelyRenderedLayerName(
        action.dataset,
        nativelyRenderedLayerName,
      )
        ? nativelyRenderedLayerName
        : null;
      return update(state, {
        flycam: {
          currentMatrix: {
            $set: resetMatrix(
              state.flycam.currentMatrix,
              getGlobalVoxelSize(action.dataset, validNativelyRenderedLayerName),
            ),
          },
          rotation: {
            $set: [0, 0, 0],
          },
        },
      });
    }

    case "ZOOM_IN":
      return zoomReducer(state, state.flycam.zoomStep / ZOOM_STEP_INTERVAL);

    case "ZOOM_OUT":
      return zoomReducer(state, state.flycam.zoomStep * ZOOM_STEP_INTERVAL);

    case "ZOOM_BY_DELTA":
      return zoomReducer(
        state,
        state.flycam.zoomStep / Math.pow(ZOOM_STEP_INTERVAL, action.zoomDelta),
      );

    case "SET_ZOOM_STEP":
      return zoomReducer(state, action.zoomStep);

    case "SET_POSITION": {
      // cannot use M4x4.clone because of immutable-seamless
      const matrix = cloneMatrix(state.flycam.currentMatrix);
      const { position } = action;

      if (action.dimensionToSkip !== 0 && !Number.isNaN(position[0])) {
        matrix[12] = action.position[0];
      }

      if (action.dimensionToSkip !== 1 && !Number.isNaN(position[1])) {
        matrix[13] = action.position[1];
      }

      if (action.dimensionToSkip !== 2 && !Number.isNaN(position[2])) {
        matrix[14] = action.position[2];
      }

      return update(state, {
        flycam: {
          currentMatrix: {
            $set: matrix,
          },
        },
      });
    }

    case "SET_ADDITIONAL_COORDINATES": {
      const unifiedAdditionalCoordinates = getUnifiedAdditionalCoordinates(state.dataset);

      // In case the specified additional coordinates don't cover all existing additional
      // coordinates, add the missing coordinates back.
      // This *should* not happen, but in case of a bug somewhere, it's better to guard
      // against this here (for example, if a skeleton node doesn't have the necessary
      // additional coordinates, the UI shouldn't forget about the other additional
      // coordinates).
      let { values } = action;

      const existingAdditionalCoordinates = state.flycam.additionalCoordinates;
      values = Object.values(unifiedAdditionalCoordinates).map(({ name, bounds }, index) => {
        const fallbackValue =
          (existingAdditionalCoordinates != null
            ? existingAdditionalCoordinates[index]?.value
            : null) ?? bounds[0];
        if (values) {
          const specifiedValue = values.find((element) => element.name === name);
          if (specifiedValue) {
            return {
              name,
              value: clamp(bounds[0], specifiedValue.value, bounds[1]),
            };
          }
        }
        return { name, value: fallbackValue };
      });

      return update(state, {
        flycam: {
          additionalCoordinates: { $set: values },
        },
      });
    }

    case "UPDATE_DATASET_SETTING":
    case "SET_LAYER_TRANSFORMS": {
      // These can change the voxel size of the global space, which the flycam matrix is scaled by.
      // This reducer runs after the settings and dataset reducers, so the state is up to date.
      if (
        action.type === "UPDATE_DATASET_SETTING" &&
        action.propertyName !== "nativelyRenderedLayerName"
      ) {
        return state;
      }
      // Read the rotation from the matrix, because flycam.rotation is rounded to whole degrees.
      return setRotationReducer(state, getRotationInDegrees(state.flycam.currentMatrix));
    }

    case "SET_ROTATION": {
      return setRotationReducer(state, action.rotation);
    }

    case "SET_DIRECTION": {
      return setDirectionReducer(state, action.direction);
    }

    case "MOVE_FLYCAM": {
      if (action.vector.includes(Number.NaN)) {
        // if the action vector is invalid, do not update
        return state;
      }
      const newMatrix = M4x4.translate(action.vector, state.flycam.currentMatrix, []);
      return update(state, {
        flycam: {
          currentMatrix: {
            $set: newMatrix,
          },
        },
      });
    }

    case "MOVE_FLYCAM_ABSOLUTE": {
      if (action.vector.includes(Number.NaN)) {
        // if the action vector is invalid, do not update
        return state;
      }
      return moveReducer(state, action.vector);
    }

    case "MOVE_FLYCAM_ORTHO": {
      return handleMoveFlycamOrtho(state, action, {
        transposeToPlane: false,
        useDatasetScale: false,
      });
    }

    case "MOVE_PLANE_FLYCAM_ORTHO": {
      return handleMoveFlycamOrtho(state, action, {
        transposeToPlane: true,
        useDatasetScale: true,
      });
    }

    case "YAW_FLYCAM":
      return rotateReducer(state, action.angle, [0, 1, 0], action.regardDistance);

    case "ROLL_FLYCAM":
      return rotateReducer(state, action.angle, [0, 0, 1], action.regardDistance);

    case "PITCH_FLYCAM":
      return rotateReducer(state, action.angle, [1, 0, 0], action.regardDistance);

    case "ROTATE_FLYCAM":
      return rotateReducer(state, action.angle, action.axis, action.regardDistance);

    default:
      return state;
  }
}

export default FlycamReducer;
