// @ts-nocheck

import update from "immutability-helper";
import { M4x4, V3 } from "libs/mjs";
import { FlycamMatrixWithDefaultRotation } from "test/fixtures/flycam_object";
import { OrthoViews, UnitLong, type Vector4 } from "viewer/constants";
import {
  getLeft,
  getPosition,
  getRotationInDegrees,
  getUp,
  getZoomedMatrix,
} from "viewer/model/accessors/flycam_accessor";
import { setDatasetAction, setLayerTransformsAction } from "viewer/model/actions/dataset_actions";
import {
  moveFlycamAbsoluteAction,
  moveFlycamAction,
  moveFlycamOrthoAction,
  movePlaneFlycamOrthoAction,
  pitchFlycamAction,
  rollFlycamAction,
  rotateFlycamAction,
  setAdditionalCoordinatesAction,
  setDirectionAction,
  setPositionAction,
  setRotationAction,
  yawFlycamAction,
} from "viewer/model/actions/flycam_actions";
import DatasetReducer from "viewer/model/reducers/dataset_reducer";
import FlycamReducer from "viewer/model/reducers/flycam_reducer";
import { describe, expect, it } from "vitest";

function equalWithEpsilon(a: number[], b: number[], epsilon = 1e-10) {
  expect(a.length).toBe(b.length);

  for (let i = 0; i < a.length; i++) {
    expect(b[i]).toBeGreaterThan(a[i] - epsilon);
    expect(b[i]).toBeLessThan(a[i] + epsilon);
  }
}

const initialState = {
  dataset: {
    dataSource: {
      scale: { factor: [1, 1, 2], unit: UnitLong.nm },
      dataLayers: [{ name: "color", type: "color", additionalCoordinates: [] }],
    },
  },
  userConfiguration: {
    sphericalCapRadius: 100,
    dynamicSpaceDirection: true,
  },
  flycam: {
    zoomStep: 2,
    additionalCoordinates: [],
    // Apply the default 180 z axis rotation to get correct result in ortho related tests.
    // This makes the calculated flycam rotation to  [0, 0, 0]. Otherwise it would be  [0, 0, 180].
    currentMatrix: FlycamMatrixWithDefaultRotation,
    spaceDirectionOrtho: [1, 1, 1],
  },
  datasetConfiguration: {
    nativelyRenderedLayerName: null,
  },
  temporaryConfiguration: {
    viewMode: "flight",
  },
};

describe("Flycam", () => {
  // Removing the default rotation from the matrix to have an easy expected matrix. Else the scaled rotation matrix would be harder to test.
  const stateWithoutDefaultFlycamRotation = update(initialState, {
    flycam: { currentMatrix: { $set: M4x4.identity() } },
  });
  it("should calculate zoomed matrix", () => {
    expect(Array.from(getZoomedMatrix(stateWithoutDefaultFlycamRotation.flycam))).toEqual([
      2, 0, 0, 0, 0, 2, 0, 0, 0, 0, 2, 0, 0, 0, 0, 1,
    ]);
  });

  it("should move the flycam", () => {
    const moveAction = moveFlycamAction([1, 2, 3]);
    const newState = FlycamReducer(initialState, moveAction);
    // Due to initial rotation of 180 degree around z axis, x and y values are inverted.
    equalWithEpsilon(getPosition(newState.flycam), [-1, -2, 3]);
  });

  it("should move the flycam backwards", () => {
    const moveAction = moveFlycamAction([-1, -2, -3]);
    const newState = FlycamReducer(initialState, moveAction);
    // Due to initial rotation of 180 degree around z axis, x and y values are inverted.
    equalWithEpsilon(getPosition(newState.flycam), [1, 2, -3]);
  });

  it("should move the flycam and move it again", () => {
    const moveAction = moveFlycamAction([1, 2, 3]);
    let newState = FlycamReducer(initialState, moveAction);
    newState = FlycamReducer(newState, moveAction);
    // Due to initial rotation of 180 degree around z axis, x and y values are inverted.
    equalWithEpsilon(getPosition(newState.flycam), [-2, -4, 6]);
  });

  it("should move the flycam absolute without taking base rotation into account", () => {
    const moveAction = moveFlycamAbsoluteAction([1, 2, 3]);
    const newState = FlycamReducer(initialState, moveAction);
    // The absolute action should move the flycam without taking the rotation into account. So no invert.
    equalWithEpsilon(getPosition(newState.flycam), [1, 2, 3]);
  });

  it("should move the flycam absolute backwards without taking base rotation into account", () => {
    const moveAction = moveFlycamAbsoluteAction([-1, -2, -3]);
    const newState = FlycamReducer(initialState, moveAction);
    // The absolute action should move the flycam without taking the rotation into account. So no invert.
    equalWithEpsilon(getPosition(newState.flycam), [-1, -2, -3]);
  });

  it("should set the rotation the flycam", () => {
    const rotateAction = setRotationAction([180, 0, 0]);
    const newState = FlycamReducer(initialState, rotateAction);
    equalWithEpsilon(getRotationInDegrees(newState.flycam), [180, 0, 0]);
    equalWithEpsilon(getUp(newState.flycam), [0, 1, -0]);
    equalWithEpsilon(getLeft(newState.flycam), [-1, 0, 0]);
  });

  it("should set the position the flycam", () => {
    const positionAction = setPositionAction([1, 2, 3]);
    const newState = FlycamReducer(initialState, positionAction);
    equalWithEpsilon(getPosition(newState.flycam), [1, 2, 3]);
  });

  it("should set the position the flycam with skipped dimension (1/2)", () => {
    const positionAction = setPositionAction([1, 2, 3], 2);
    const newState = FlycamReducer(initialState, positionAction);
    equalWithEpsilon(getPosition(newState.flycam), [1, 2, 0]);
  });

  it("should set the position the flycam with skipped dimension (2/2)", () => {
    const positionAction = setPositionAction([1, 2, 3], 0);
    const newState = FlycamReducer(initialState, positionAction);
    equalWithEpsilon(getPosition(newState.flycam), [0, 2, 3]);
  });

  it("should rotate the flycam", () => {
    const rotateAction = rotateFlycamAction(0.5 * Math.PI, [1, 1, 0]);
    const newState = FlycamReducer(initialState, rotateAction);
    equalWithEpsilon(getPosition(newState.flycam), [0, 0, 0]);
    equalWithEpsilon(V3.floor(getRotationInDegrees(newState.flycam)), [270, 315, 315]);
  });

  it("should pitch the flycam", () => {
    const rotateAction = pitchFlycamAction(0.5 * Math.PI);
    const newState = FlycamReducer(initialState, rotateAction);
    equalWithEpsilon(getPosition(newState.flycam), [0, 0, 0]);
    equalWithEpsilon(getRotationInDegrees(newState.flycam), [270, 0, 0]);
  });

  it("should pitch the flycam with spherical cap radius", () => {
    const rotateAction = pitchFlycamAction(0.5 * Math.PI, true);
    const newState = FlycamReducer(initialState, rotateAction);
    equalWithEpsilon(getPosition(newState.flycam), [0, 200, -200]);
    equalWithEpsilon(getRotationInDegrees(newState.flycam), [270, 0, 0]);
  });

  it("should yaw the flycam", () => {
    const rotateAction = yawFlycamAction(0.5 * Math.PI);
    const newState = FlycamReducer(initialState, rotateAction);
    equalWithEpsilon(getRotationInDegrees(newState.flycam), [180, 270, 180]);
  });

  it("should roll the flycam", () => {
    const rotateAction = rollFlycamAction(0.5 * Math.PI);
    const newState = FlycamReducer(initialState, rotateAction);
    equalWithEpsilon(getRotationInDegrees(newState.flycam), [0, 0, 270]);
  });

  it("should keep the precise rotation when the layer transforms change", () => {
    // flycam.rotation is rounded to whole degrees, so a rotation of 0.4° is stored as 0°.
    const rotatedState = FlycamReducer(initialState, pitchFlycamAction((0.4 * Math.PI) / 180));
    const newState = FlycamReducer(rotatedState, setLayerTransformsAction("color", null));
    equalWithEpsilon(
      getRotationInDegrees(newState.flycam),
      getRotationInDegrees(rotatedState.flycam),
    );
    equalWithEpsilon(getPosition(newState.flycam), getPosition(rotatedState.flycam));
  });

  it("should reset a natively rendered layer that doesn't exist in a newly set dataset", () => {
    // The layers don't share one rotation, so resolving the natively rendered layer
    // would look it up by name, which throws for a missing layer.
    const rotationAroundZ = {
      type: "affine" as const,
      matrix: [
        [0, -1, 0, 0],
        [1, 0, 0, 0],
        [0, 0, 1, 0],
        [0, 0, 0, 1],
      ] as [Vector4, Vector4, Vector4, Vector4],
    };
    const dataset = update(initialState.dataset, {
      dataSource: {
        dataLayers: {
          $set: [
            {
              name: "color",
              type: "color",
              additionalCoordinates: [],
              coordinateTransformations: [rotationAroundZ],
            },
            { name: "other", type: "color", additionalCoordinates: [] },
          ],
        },
      },
    });
    const stateWithStaleName = update(initialState, {
      datasetConfiguration: { nativelyRenderedLayerName: { $set: "previousLayer" } },
    });
    // As in the store, the DatasetReducer runs before the FlycamReducer.
    const action = setDatasetAction(dataset);
    const newState = FlycamReducer(DatasetReducer(stateWithStaleName, action), action);
    expect(newState.datasetConfiguration.nativelyRenderedLayerName).toBeNull();
    equalWithEpsilon(getPosition(newState.flycam), getPosition(initialState.flycam));
  });

  it("should move in ortho mode", () => {
    const moveAction = moveFlycamOrthoAction([2, 0, 0], OrthoViews.PLANE_XY);
    const newState = FlycamReducer(initialState, moveAction);
    equalWithEpsilon(getPosition(newState.flycam), [2, 0, 0]);
  });

  it("should move in ortho mode with dynamicSpaceDirection", () => {
    let newState = FlycamReducer(initialState, setDirectionAction([0, 0, -2]));
    newState = FlycamReducer(newState, moveFlycamOrthoAction([2, 0, 2], OrthoViews.PLANE_XY, true));
    equalWithEpsilon(getPosition(newState.flycam), [2, 0, -2]);
  });

  it("should move not in ortho mode with dynamicSpaceDirection if action does not explicitly say so", () => {
    let newState = FlycamReducer(initialState, setDirectionAction([0, 0, -2]));
    newState = FlycamReducer(newState, moveFlycamOrthoAction([2, 0, 2], OrthoViews.PLANE_XY));
    equalWithEpsilon(getPosition(newState.flycam), [2, 0, 2]);
  });

  it("should move by plane in ortho mode (1/3)", () => {
    const moveAction = movePlaneFlycamOrthoAction([2, 0, 0], OrthoViews.PLANE_XY, true);
    const newState = FlycamReducer(initialState, moveAction);
    expect(getPosition(newState.flycam)).toEqual([4, 0, 0]);
  });

  it("should move by plane in ortho mode (2/3)", () => {
    const moveAction = movePlaneFlycamOrthoAction([2, 2, 0], OrthoViews.PLANE_XZ, true);
    const newState = FlycamReducer(initialState, moveAction);
    expect(getPosition(newState.flycam)).toEqual([4, 0, 2]);
  });

  it("should move by plane in ortho mode (3/3)", () => {
    const moveAction = movePlaneFlycamOrthoAction([2, 2, 0], OrthoViews.PLANE_XZ, false);
    const newState = FlycamReducer(initialState, moveAction);
    expect(getPosition(newState.flycam)).toEqual([2, 0, 1]);
  });

  it("should move by plane in ortho mode with dynamicSpaceDirection", () => {
    let newState = FlycamReducer(initialState, setDirectionAction([0, 0, -2]));
    newState = FlycamReducer(
      newState,
      movePlaneFlycamOrthoAction([0, 0, 2], OrthoViews.PLANE_XY, true, true),
    );
    equalWithEpsilon(getPosition(newState.flycam), [0, 0, -2]);
  });

  it("should not move by plane in ortho mode with dynamicSpaceDirection if action does not explicitly say so", () => {
    let newState = FlycamReducer(initialState, setDirectionAction([0, 0, -2]));
    newState = FlycamReducer(
      newState,
      movePlaneFlycamOrthoAction([0, 0, 2], OrthoViews.PLANE_XY, true),
    );
    equalWithEpsilon(getPosition(newState.flycam), [0, 0, 2]);
  });

  it("should not change additional coordinates value when layers don't have any", () => {
    const newState = FlycamReducer(
      initialState,
      setAdditionalCoordinatesAction([{ name: "t", value: 123 }]),
    );
    expect(initialState).toEqual(newState);
  });

  it("should get correct subset of additional coordinates value when subset is set", () => {
    const adaptedState = update(initialState, {
      // flycam
      dataset: {
        dataSource: {
          dataLayers: {
            $set: [
              {
                name: "color1",
                type: "color",
                additionalAxes: [{ name: "t", bounds: [0, 10] }],
              },
              {
                name: "color2",
                type: "color",
                additionalAxes: [{ name: "u", bounds: [10, 20] }],
              },
            ],
          },
        },
      },
    });
    const newState = FlycamReducer(
      adaptedState,
      // t is passed, but u is missing. Instead, a superfluous
      // q is passed.
      setAdditionalCoordinatesAction([
        { name: "t", value: 7 },
        { name: "q", value: 0 },
      ]),
    );
    expect(newState.flycam.additionalCoordinates).toEqual([
      { name: "t", value: 7 },
      { name: "u", value: 10 },
    ]);
  });

  it("should get valid additional coordinate value even when invalid value is passed", () => {
    const adaptedState = update(initialState, {
      // flycam
      dataset: {
        dataSource: {
          dataLayers: {
            $set: [
              {
                name: "color1",
                type: "color",
                additionalAxes: [{ name: "t", bounds: [0, 10] }],
              },
            ],
          },
        },
      },
    });
    const newState = FlycamReducer(
      adaptedState,
      // t is passed, but u is missing. Instead, a superfluous
      // q is passed.
      setAdditionalCoordinatesAction([{ name: "t", value: 70 }]),
    );
    expect(newState.flycam.additionalCoordinates).toEqual([{ name: "t", value: 10 }]);
  });
});
