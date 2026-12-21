import { InfoCircleOutlined, PlusOutlined, SaveOutlined, WarningOutlined } from "@ant-design/icons";
import { clearCache, updateDatasetDefaultConfiguration } from "admin/rest_api";
import { App, Button, Divider, Row } from "antd";
import { ColorLayerSorting, useSortableColorLayer } from "components/color_layer_sorting";
import FastTooltip from "components/fast_tooltip";
import { rgbToHex } from "libs/colors";
import ErrorHandling from "libs/error_handling";
import { V3 } from "libs/mjs";
import { useWkSelector } from "libs/react_hooks";
import Toast from "libs/toast";
import { isUserAdminOrDatasetManager } from "libs/utils";
import { settings, settingsTooltips } from "messages";
import { Fragment, useState } from "react";
import { useDispatch } from "react-redux";
import { ModalWidth } from "theme";
import { APIAnnotationTypeEnum, type APIDataLayer } from "types/api_types";
import { getSpecificDefaultsForLayer } from "types/schemas/dataset_view_configuration_defaults";
import { ControlModeEnum, MappingStatusEnum } from "viewer/constants";
import { isEditingAnnotationLayerSetDisabled } from "viewer/model/accessors/annotation_accessor";
import {
  getDefaultValueRangeOfLayer,
  getElementClass,
  isColorLayer as getIsColorLayer,
} from "viewer/model/accessors/dataset_accessor";
import { getPosition } from "viewer/model/accessors/flycam_accessor";
import { pushSaveQueueTransactionIsolated } from "viewer/model/actions/save_actions";
import {
  reloadHistogramAction,
  updateDatasetSettingAction,
  updateLayerSettingAction,
} from "viewer/model/actions/settings_actions";
import { addLayerToAnnotation } from "viewer/model/sagas/volume/update_actions";
import { Model } from "viewer/singletons";
import type { DatasetLayerConfiguration } from "viewer/store";
import Store from "viewer/store";
import { MaterializeVolumeAnnotationModal } from "viewer/view/action_bar/materialize_volume_annotation_modal";
import ColorLayerSettings from "./components/color_layer_settings";
import { DragHandle, DummyDragHandle } from "./components/drag_handle";
import LayerSettingsHeader from "./components/layer_settings_header";
import NumberSliderSetting from "./components/number_slider_setting";
import SegmentationLayerSettings from "./components/segmentation_layer_settings";
import SkeletonLayerSettings from "./components/skeleton_layer_settings";
import Histogram, { isHistogramSupported } from "./histogram_view";
import AddVolumeLayerModal from "./modals/add_volume_layer_modal";

function LayerHistogram({
  layerName,
  layer,
}: {
  layerName: string;
  layer: DatasetLayerConfiguration;
}) {
  const dispatch = useDispatch();
  const dataset = useWkSelector((state) => state.dataset);
  const histograms = useWkSelector(
    (state) => state.temporaryConfiguration.histogramData?.[layerName],
  );
  const { intensityRange, min, max, isInEditMode } = layer;
  if (!intensityRange) {
    return null;
  }
  const defaultIntensityRange = getDefaultValueRangeOfLayer(dataset, layerName);
  const elementClass = getElementClass(dataset, layerName);

  return (
    <Histogram
      supportFractions={elementClass === "float" || elementClass === "double"}
      data={histograms}
      intensityRangeMin={intensityRange[0]}
      intensityRangeMax={intensityRange[1]}
      min={min}
      max={max}
      isInEditMode={isInEditMode}
      layerName={layerName}
      defaultMinMax={defaultIntensityRange}
      reloadHistogram={async () => {
        await clearCache(dataset, layerName);
        dispatch(reloadHistogramAction(layerName));
      }}
    />
  );
}

function LayerSettings({
  layerName,
  onAddVolume,
  onMerge,
  isColorLayer,
  isLastLayer,
  canSort,
  showColorDotWhenCollapsed = false,
  isCollapsible,
  shouldCollapseByDefault,
}: {
  layerName: string;
  onAddVolume: (name: string) => void;
  onMerge: (layer: APIDataLayer) => void;
  isColorLayer: boolean;
  isLastLayer: boolean;
  canSort: boolean;
  showColorDotWhenCollapsed?: boolean;
  isCollapsible: boolean;
  shouldCollapseByDefault: boolean;
}) {
  const dispatch = useDispatch();
  const dataset = useWkSelector((state) => state.dataset);
  const layerConfiguration = useWkSelector((state) => state.datasetConfiguration.layers[layerName]);
  const { ref, style, handleProps } = useSortableColorLayer(layerName, !canSort);
  // null until the user toggles it; until then, the default applies.
  const [isCollapsedOverride, setIsCollapsedOverride] = useState<boolean | null>(null);
  // Layers that aren't collapsible are always expanded.
  const isCollapsed = isCollapsible && (isCollapsedOverride ?? shouldCollapseByDefault);

  // Ensure that every layer needs a layer configuration and that color layers have a color layer.
  if (!layerConfiguration || (isColorLayer && !layerConfiguration.color)) {
    return null;
  }
  const elementClass = getElementClass(dataset, layerName);
  const { isDisabled, alpha } = layerConfiguration;
  const dragHandle = canSort ? (
    <DragHandle handleProps={handleProps} />
  ) : (
    <DummyDragHandle
      tooltipTitle={
        isColorLayer
          ? "Order is only changeable with more than one color layer."
          : "Layer not movable: Volume layers are always rendered on top."
      }
    />
  );

  const opacityLabel =
    alpha === 0 ? (
      <FastTooltip title="The current opacity is zero">
        Opacity <WarningOutlined style={{ color: "var(--ant-color-warning)" }} />
      </FastTooltip>
    ) : (
      "Opacity"
    );

  const isHistogramAvailable = isHistogramSupported(elementClass) && isColorLayer;
  const layerSpecificDefaults = getSpecificDefaultsForLayer(dataset, layerName, isColorLayer);

  return (
    <div style={{ ...style, marginBottom: isLastLayer ? 30 : 0 }} ref={ref}>
      <LayerSettingsHeader
        layerName={layerName}
        layerSettings={layerConfiguration}
        isColorLayer={isColorLayer}
        dragHandle={dragHandle}
        isHistogramAvailable={isHistogramAvailable}
        isColorDotVisible={isCollapsed && showColorDotWhenCollapsed}
        isCollapsed={isCollapsed}
        isCollapsible={isCollapsible}
        onToggleCollapse={() => setIsCollapsedOverride(!isCollapsed)}
        onShowAddVolumeLayerModal={onAddVolume}
        onSetLayerToMergeWithFallback={onMerge}
      />
      {isDisabled || isCollapsed ? null : (
        <div
          style={{
            marginBottom: isLastLayer ? 0 : 30,
            marginLeft: 10,
          }}
        >
          {isHistogramAvailable && (
            <LayerHistogram layerName={layerName} layer={layerConfiguration} />
          )}
          <NumberSliderSetting
            label={opacityLabel}
            min={0}
            max={100}
            value={alpha}
            onChange={(value) => dispatch(updateLayerSettingAction(layerName, "alpha", value))}
            defaultValue={layerSpecificDefaults.alpha}
          />
          {isColorLayer ? (
            <ColorLayerSettings layerName={layerName} layerConfiguration={layerConfiguration} />
          ) : (
            <SegmentationLayerSettings layerName={layerName} />
          )}
        </div>
      )}
    </div>
  );
}

function SaveViewConfigurationButton() {
  const { modal } = App.useApp();
  function saveViewConfigurationAsDefault() {
    const { dataset, datasetConfiguration } = Store.getState();
    const fields = [
      "fourBit",
      "interpolation",
      "renderMissingDataBlack",
      "loadingStrategy",
      "segmentationPatternOpacity",
      "blendMode",
    ] as const;
    modal.confirm({
      title: "Save current view configuration as default?",
      width: ModalWidth.Large,
      content: (
        <>
          Do you really want to save your current view configuration as the dataset's default?
          <br />
          This will overwrite the current default view configuration.
          <br />
          This includes all color and segmentation layer settings, currently active mappings (even
          those of disabled layers), as well as these additional settings:
          <br />
          <br />
          Position, Zoom, Rotation
          {fields.map((key, index) => (
            <Fragment key={key}>
              {index === fields.length - 1 ? " and " : ", "}
              {settings[key]}
              {settingsTooltips[key] && (
                <>
                  {" "}
                  <FastTooltip title={settingsTooltips[key]}>
                    <InfoCircleOutlined style={{ color: "var(--ant-color-text-description)" }} />
                  </FastTooltip>
                </>
              )}
            </Fragment>
          ))}
          .
        </>
      ),
      onOk: async () => {
        try {
          const { flycam, temporaryConfiguration } = Store.getState();
          const layers = { ...datasetConfiguration.layers };
          for (const [name, info] of Object.entries(temporaryConfiguration.activeMappingByLayer)) {
            layers[name] = {
              ...layers[name],
              mapping:
                info.mappingStatus === MappingStatusEnum.ENABLED && info.mappingName != null
                  ? { name: info.mappingName, type: info.mappingType }
                  : null,
            };
          }
          await updateDatasetDefaultConfiguration(dataset.id, {
            ...datasetConfiguration,
            layers,
            position: V3.floor(getPosition(flycam)),
            zoom: flycam.zoomStep,
          });
          Toast.success("Successfully saved the current view configuration as default.");
        } catch (error) {
          Toast.error(
            "Failed to save the current view configuration as default. Please look at the console for more details.",
          );
          ErrorHandling.notify(error as Error);
          console.error(error);
        }
      },
    });
  }
  return (
    <Row justify="center" align="middle">
      <FastTooltip title="Save the current view configuration as default for all users.">
        <Button onClick={saveViewConfigurationAsDefault} icon={<SaveOutlined />}>
          Save View Configuration as Default
        </Button>
      </FastTooltip>
    </Row>
  );
}

export default function LayerSettingsTab() {
  const dispatch = useDispatch();
  const dataset = useWkSelector((state) => state.dataset);
  const layers = useWkSelector((state) => state.datasetConfiguration.layers);
  const colorLayerOrder = useWkSelector((state) => state.datasetConfiguration.colorLayerOrder);
  const canAddVolume = useWkSelector(
    (state) =>
      state.annotation.isUpdatingCurrentlyAllowed &&
      state.temporaryConfiguration.controlMode === ControlModeEnum.TRACE,
  );
  const canAddSkeleton = useWkSelector(
    (state) =>
      state.annotation.isUpdatingCurrentlyAllowed &&
      state.annotation.skeleton == null &&
      state.annotation.annotationType === APIAnnotationTypeEnum.Explorational &&
      state.task === null,
  );
  const canSaveDefaults = useWkSelector(
    (state) =>
      state.temporaryConfiguration.controlMode === ControlModeEnum.VIEW &&
      state.activeUser != null &&
      isUserAdminOrDatasetManager(state.activeUser),
  );
  const { isDisabled, explanation } = useWkSelector(isEditingAnnotationLayerSetDisabled);
  const [volumeModal, setVolumeModal] = useState<{ preselectedLayerName?: string } | null>(null);
  const [layerToMerge, setLayerToMerge] = useState<APIDataLayer | null>(null);

  async function addSkeletonAnnotationLayer() {
    dispatch(
      pushSaveQueueTransactionIsolated(
        addLayerToAnnotation({
          typ: "Skeleton",
          name: "skeleton",
          fallbackLayerName: undefined,
        }),
      ),
    );
    await Model.ensureSavedState();
    location.reload();
  }

  const segmentationLayerNames = Object.keys(layers).filter(
    (layerName) => !getIsColorLayer(dataset, layerName),
  );
  // Collapsed layers show their color as a dot. White is the default color, so the dots
  // only help if some layer has another color.
  const hasNonWhiteColorLayer = colorLayerOrder.some((layerName) => {
    const color = layers[layerName]?.color;
    return color != null && rgbToHex(color) !== "#ffffff";
  });
  // Expanded settings take up a lot of space, so they are collapsible when
  // there are several layers, and initially collapsed when there are many.
  const layerCount = colorLayerOrder.length + segmentationLayerNames.length;
  const areLayersCollapsible = layerCount > 4;
  const shouldCollapseByDefault = layerCount > 10;

  function renderLayers(names: string[], isColorLayer: boolean) {
    return names.map((name, index) => (
      <LayerSettings
        key={name}
        layerName={name}
        isColorLayer={isColorLayer}
        isLastLayer={index === names.length - 1}
        canSort={isColorLayer && names.length > 1}
        showColorDotWhenCollapsed={isColorLayer && hasNonWhiteColorLayer}
        isCollapsible={areLayersCollapsible}
        shouldCollapseByDefault={shouldCollapseByDefault}
        onAddVolume={(preselectedLayerName) => setVolumeModal({ preselectedLayerName })}
        onMerge={setLayerToMerge}
      />
    ));
  }
  return (
    <div className="tracing-settings-menu">
      <ColorLayerSorting
        names={colorLayerOrder}
        onChange={(order) => dispatch(updateDatasetSettingAction("colorLayerOrder", order))}
      >
        {renderLayers(colorLayerOrder, true)}
      </ColorLayerSorting>
      {renderLayers(segmentationLayerNames, false)}
      <SkeletonLayerSettings />
      {canAddVolume && (
        <>
          <Divider />
          <Row justify="center" align="middle">
            <FastTooltip title={explanation}>
              <Button
                onClick={() => setVolumeModal({})}
                icon={<PlusOutlined />}
                disabled={isDisabled}
              >
                Add Volume Annotation Layer
              </Button>
            </FastTooltip>
          </Row>
        </>
      )}
      {canAddSkeleton && (
        <Row justify="center" align="middle">
          <FastTooltip title={explanation}>
            <Button
              onClick={addSkeletonAnnotationLayer}
              style={{ marginTop: 10 }}
              icon={<PlusOutlined />}
              disabled={isDisabled}
            >
              Add Skeleton Annotation Layer
            </Button>
          </FastTooltip>
        </Row>
      )}
      {canSaveDefaults && <SaveViewConfigurationButton />}
      {layerToMerge && (
        <MaterializeVolumeAnnotationModal
          selectedVolumeLayer={layerToMerge}
          handleClose={() => setLayerToMerge(null)}
        />
      )}
      {volumeModal && (
        <AddVolumeLayerModal
          dataset={dataset}
          onCancel={() => setVolumeModal(null)}
          preselectedLayerName={volumeModal.preselectedLayerName}
        />
      )}
    </div>
  );
}
