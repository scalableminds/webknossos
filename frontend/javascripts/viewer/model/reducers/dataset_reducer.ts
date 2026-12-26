import DiffableMap from "libs/diffable_map";
import { deepIterate } from "libs/utils";
import { ContourModeEnum, MappingStatusEnum } from "viewer/constants";
import { getSegmentationLayers } from "viewer/model/accessors/dataset_accessor";
import { isValidNativelyRenderedLayerName } from "viewer/model/accessors/dataset_layer_transformation_accessor";
import type { Action } from "viewer/model/actions/actions";
import { updateKey2 } from "viewer/model/helpers/deep_update";
import type { WebknossosState } from "viewer/store";

function createDictWithKeysAndValue<T>(
  keys: Array<string>,
  makeDefaultValue: () => T,
): Record<string, T> {
  return Object.fromEntries(keys.map((key) => [key, makeDefaultValue()]));
}

function DatasetReducer(state: WebknossosState, action: Action): WebknossosState {
  switch (action.type) {
    case "SET_DATASET": {
      const { dataset } = action;
      const segmentationLayerNames = getSegmentationLayers(dataset).map((layer) => layer.name);
      // On a reload (e.g., into another annotation), the natively rendered layer is still the
      // one of the previous dataset or annotation until the settings are initialized. A layer
      // that doesn't exist in the new dataset can't be resolved (e.g., by getTransformsPerLayer),
      // so it is reset together with the dataset.
      const { nativelyRenderedLayerName } = state.datasetConfiguration;
      const datasetConfiguration =
        nativelyRenderedLayerName == null ||
        isValidNativelyRenderedLayerName(dataset, nativelyRenderedLayerName)
          ? state.datasetConfiguration
          : { ...state.datasetConfiguration, nativelyRenderedLayerName: null };
      return {
        ...state,
        dataset,
        datasetConfiguration,
        localSegmentationStateByLayer: createDictWithKeysAndValue(segmentationLayerNames, () => ({
          meshes: {},
          availableMeshFiles: null,
          currentMeshFile: null,
          segments: new DiffableMap(),
          connectomeData: {
            availableConnectomeFiles: null,
            currentConnectomeFile: null,
            pendingConnectomeFileName: null,
            activeAgglomerateIds: [],
            skeleton: null,
          },
          selectedIds: {
            segments: [],
            group: null,
          },
          hideUnregisteredSegments: false,
          minCutPartitions: { partitionA: [], partitionB: [], agglomerateId: null },
          proofreadingMarkerPosition: undefined,
          activeUnmappedSegmentId: null,
          lastLabelActions: [],
          contourTracingMode: ContourModeEnum.DRAW,
          contourList: [],
        })),
        temporaryConfiguration: {
          ...state.temporaryConfiguration,
          activeMappingByLayer: createDictWithKeysAndValue(segmentationLayerNames, () => ({
            mappingName: null,
            mapping: null,
            mappingColors: null,
            hideUnmappedIds: false,
            mappingStatus: MappingStatusEnum.DISABLED,
            mappingType: "JSON",
          })),
        },
      };
    }

    case "SET_LAYER_MAPPINGS": {
      const { layerName, mappingNames, agglomerateNames } = action;
      const newLayers = state.dataset.dataSource.dataLayers.map((layer) => {
        if (layer.category === "segmentation" && layer.name === layerName) {
          return { ...layer, mappings: mappingNames, agglomerates: agglomerateNames };
        } else {
          return layer;
        }
      });
      return updateKey2(state, "dataset", "dataSource", {
        dataLayers: newLayers,
      });
    }

    case "SET_LAYER_HAS_SEGMENT_INDEX": {
      const { layerName, hasSegmentIndex } = action;
      const newLayers = state.dataset.dataSource.dataLayers.map((layer) => {
        if (layer.name === layerName) {
          return {
            ...layer,
            hasSegmentIndex,
          };
        } else {
          return layer;
        }
      });

      return updateKey2(state, "dataset", "dataSource", {
        dataLayers: newLayers,
      });
    }

    case "SET_LAYER_TRANSFORMS": {
      const { layerName, coordinateTransformations } = action;

      let hasNaN = false;
      deepIterate(coordinateTransformations, (el: any) => {
        if (Number.isNaN(el)) hasNaN = true;
      });

      if (hasNaN) {
        console.error(
          "Did not update layer transforms, because it contained NaN values.",
          coordinateTransformations,
        );
        return state;
      }
      const newLayers = state.dataset.dataSource.dataLayers.map((layer) => {
        if (layer.name === layerName) {
          return {
            ...layer,
            coordinateTransformations,
          };
        } else {
          return layer;
        }
      });

      return updateKey2(state, "dataset", "dataSource", {
        dataLayers: newLayers,
      });
    }

    default: // pass;
  }

  return state;
}

export default DatasetReducer;
