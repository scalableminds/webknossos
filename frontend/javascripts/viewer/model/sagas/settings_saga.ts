import { updateDatasetConfiguration, updateUserConfiguration } from "admin/rest_api";
import ErrorHandling from "libs/error_handling";
import Toast from "libs/toast";
import messages from "messages";
import { all, call, debounce, delay, put, takeEvery, takeLatest } from "typed-redux-saga";
import Constants, { ControlModeEnum, LongUnitToShortUnitMap } from "viewer/constants";
import {
  type SetViewModeAction,
  type UpdateUserSettingAction,
  updateUserSettingAction,
} from "viewer/model/actions/settings_actions";
import { type Saga, select, take } from "viewer/model/sagas/effect_generators";
import { callWithAbortSignal } from "viewer/model/sagas/saga_helpers";
import { SETTINGS_RETRY_OPTIONS } from "viewer/model/sagas/saving/save_saga_constants";
import type { DatasetConfiguration, DatasetLayerConfiguration } from "viewer/store";
import { getUserConfigurationToSave } from "viewer/view/right_border_tabs/skeleton_tab/tree_list_filter_sort";
import { getViewerCapabilities } from "viewer/viewer_capabilities";
import { mayEditAnnotation } from "../accessors/annotation_accessor";
import { getMappingFromLayerNameToBaseDatasetLayerName } from "../accessors/dataset_accessor";
import { Toolkit } from "../accessors/tool_accessor";
import { ensureWkInitialized } from "./ready_sagas";

function* pushUserSettingsAsync(): Saga<void> {
  const activeUser = yield* select((state) => state.activeUser);
  if (activeUser == null) return;
  if (!getViewerCapabilities().shouldPersistSettings) return;
  const userConfiguration = yield* select((state) =>
    getUserConfigurationToSave(state.userConfiguration),
  );
  const result = yield* call(
    updateUserConfiguration,
    userConfiguration,
    {},
    SETTINGS_RETRY_OPTIONS,
  );
  if (!result.ok) {
    // The user was already notified by updateUserConfiguration. The next settings
    // change will try again.
    yield* call({ context: ErrorHandling, fn: ErrorHandling.notify }, result.error.cause as Error);
  }
}

function* pushDatasetSettingsAsync(originalDatasetSettings: DatasetConfiguration): Saga<void> {
  yield* delay(Constants.SETTING_SAVE_DEBOUNCE_MS);
  const activeUser = yield* select((state) => state.activeUser);
  if (activeUser == null) return;
  if (!getViewerCapabilities().shouldPersistSettings) return;
  const dataset = yield* select((state) => state.dataset);
  const layerNamesOfDatasetToFallbackNameMaybe =
    getMappingFromLayerNameToBaseDatasetLayerName(dataset);
  const datasetConfiguration = yield* select((state) => state.datasetConfiguration);

  const maybeMaskedDatasetConfiguration = yield* prepareDatasetSettingsForSaving(
    datasetConfiguration,
    originalDatasetSettings,
    layerNamesOfDatasetToFallbackNameMaybe,
  );

  // Errors in view mode are not that important here and may annoy the user.
  // Therefore, no error toast is shown in that case.
  const isViewMode = yield* select((state) => state.annotation.annotationType === "View");
  // If a newer settings change supersedes this one (takeLatest), the pending request and
  // its retries are aborted so that they cannot overwrite the newer settings.
  const result = yield* callWithAbortSignal((signal) =>
    updateDatasetConfiguration(
      dataset.id,
      maybeMaskedDatasetConfiguration,
      { showErrorToast: !isViewMode, signal },
      SETTINGS_RETRY_OPTIONS,
    ),
  );
  if (!result.ok) {
    // Still log the error to airbrake. The next settings change will try again.
    yield* call({ context: ErrorHandling, fn: ErrorHandling.notify }, result.error.cause as Error);
  }
}

function* prepareDatasetSettingsForSaving(
  datasetConfiguration: DatasetConfiguration,
  originalDatasetSettings: DatasetConfiguration,
  layerNamesOfDatasetToFallbackNameMaybe: Map<string, string>,
) {
  /**
   * If an annotation is open, we don't want to change the visibility settings for
   * the data layers within the dataset configuration. Instead, the visibilities
   * are stored separately within the annotation (see annotation_saga.ts).
   * Therefore, we restore the layer visibilities to their original value before
   * sending them to the back-end. The same applies to the reference mapping
   * of the agglomerate diff, which is configured per annotation.
   * This is not very elegant, but currently the workaround to achieve that creating
   * a new annotation with a fresh volume layer does not hide the original segmentation
   * layer by default when opening the corresponding dataset again.
   * Alternatively, annotation and dataset related settings could be maintained in the
   * Store. However, implementing this would be quite involved.
   * Also refer to the discussion here:
   * https://github.com/scalableminds/webknossos/pull/6186/files#r861800882
   */
  const controlMode = yield* select((state) => state.temporaryConfiguration.controlMode);

  if (controlMode === "VIEW") {
    return datasetConfiguration;
  }

  const newLayersWithNamingAdjusted: Record<string, DatasetLayerConfiguration> = {};
  for (const layerName of Object.keys(datasetConfiguration.layers)) {
    const layerNameOfDataset = layerNamesOfDatasetToFallbackNameMaybe.get(layerName);
    if (layerNameOfDataset) {
      newLayersWithNamingAdjusted[layerNameOfDataset] = {
        ...datasetConfiguration.layers[layerName],
        isDisabled: originalDatasetSettings.layers[layerName].isDisabled,
        agglomerateDiffReferenceMappingName:
          originalDatasetSettings.layers[layerName].agglomerateDiffReferenceMappingName,
        isAgglomerateDiffEnabled:
          originalDatasetSettings.layers[layerName].isAgglomerateDiffEnabled,
      };
    }
  }

  const maskedDatasetConfiguration = {
    ...datasetConfiguration,
    layers: newLayersWithNamingAdjusted,
  };
  return maskedDatasetConfiguration;
}

function* showUserSettingToast(action: UpdateUserSettingAction): Saga<void> {
  const { propertyName } = action;

  if (propertyName === "moveValue" || propertyName === "moveValue3d") {
    const moveValue = yield* select((state) => state.userConfiguration[propertyName]);
    const unit = yield* select(
      (state) => LongUnitToShortUnitMap[state.dataset.dataSource.scale.unit],
    );
    const moveValueMessage = messages["tracing.changed_move_value"] + moveValue + ` ${unit}/s`;
    Toast.success(moveValueMessage, {
      key: "CHANGED_MOVE_VALUE",
    });
  }
}

function* ensureValidToolkit(): Saga<void> {
  /*
   * Use the fixed toolkit of the viewer if it has one (see ViewerCapabilities). Otherwise,
   * default to the ALL_TOOLS toolkit if the annotation/dataset is read-only.
   */
  yield* call(ensureWkInitialized);
  const { fixedToolkit } = getViewerCapabilities();
  if (fixedToolkit != null) {
    yield* put(updateUserSettingAction("activeToolkit", fixedToolkit));
    return;
  }
  const isViewMode = yield* select(
    (state) => state.temporaryConfiguration.controlMode === ControlModeEnum.VIEW,
  );
  const isReadOnly = yield* select((state) => !mayEditAnnotation(state));

  if (isViewMode || isReadOnly) {
    yield* put(updateUserSettingAction("activeToolkit", Toolkit.ALL_TOOLS));
  }

  yield* takeEvery("SET_VIEW_MODE", function* (action: SetViewModeAction) {
    if (action.viewMode !== "orthogonal") {
      yield* put(updateUserSettingAction("activeToolkit", Toolkit.ALL_TOOLS));
    }
  });
}

export default function* watchPushSettingsAsync(): Saga<void> {
  const action = yield* take("INITIALIZE_SETTINGS");
  if (action.type !== "INITIALIZE_SETTINGS") {
    throw new Error("Unexpected action. Satisfy typescript.");
  }

  const { originalDatasetSettings } = action;

  yield* all([
    debounce(Constants.SETTING_SAVE_DEBOUNCE_MS, "UPDATE_USER_SETTING", pushUserSettingsAsync),
    takeLatest(["UPDATE_DATASET_SETTING", "UPDATE_LAYER_SETTING"], () =>
      pushDatasetSettingsAsync(originalDatasetSettings),
    ),
    takeEvery("UPDATE_USER_SETTING", showUserSettingToast),
    call(ensureValidToolkit),
  ]);
}
