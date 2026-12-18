import Icon, {
  CaretDownOutlined,
  CaretRightOutlined,
  DatabaseOutlined,
  DeleteOutlined,
  DragOutlined,
  EditOutlined,
  EllipsisOutlined,
  LockOutlined,
  MergeCellsOutlined,
  NodeIndexOutlined,
  ReloadOutlined,
  ScanOutlined,
  UnlockOutlined,
  VerticalAlignMiddleOutlined,
  WarningOutlined,
} from "@ant-design/icons";
import BrushIcon from "@images/icons/icon-brush.svg?react";
import { useIsJobAvailable } from "admin/job/job_hooks";
import {
  clearCache,
  findDataPositionForLayer,
  findDataPositionForVolumeTracing,
  startComputeSegmentIndexFileJob,
} from "admin/rest_api";
import { App, Dropdown, Flex, type MenuProps, Switch, Typography } from "antd";
import type { ItemType } from "antd/es/menu/interface";
import type { SwitchChangeEventHandler } from "antd/es/switch";
import FastTooltip from "components/fast_tooltip";
import { HoverIconButton } from "components/hover_icon_button";
import { rgbToHex } from "libs/colors";
import { M4x4, V3 } from "libs/mjs";
import { useWkSelector } from "libs/react_hooks";
import Toast from "libs/toast";
import { isUserAdminOrManager } from "libs/utils";
import differenceWith from "lodash-es/differenceWith";
import isEqual from "lodash-es/isEqual";
import minBy from "lodash-es/minBy";
import React, { useCallback, useState } from "react";
import { useDispatch } from "react-redux";
import type { Dispatch } from "redux";
import {
  AnnotationLayerEnum,
  type AnnotationLayerType,
  type APIDataLayer,
  APIJobCommand,
} from "types/api_types";
import type { Vector3 } from "viewer/constants";
import { isEditingAnnotationLayerSetDisabled } from "viewer/model/accessors/annotation_accessor";
import {
  getLayerBoundingBox,
  getLayerByName,
  getWidestMags,
} from "viewer/model/accessors/dataset_accessor";
import {
  getTransformsForLayerOrNull,
  isLayerWithoutTransformationConfigSupport,
} from "viewer/model/accessors/dataset_layer_transformation_accessor";
import { getMaxZoomValueForMag } from "viewer/model/accessors/flycam_accessor";
import {
  getAllReadableLayerNames,
  getReadableNameByVolumeTracingId,
  getVolumeDescriptorById,
  getVolumeTracingById,
} from "viewer/model/accessors/volumetracing_accessor";
import { editAnnotationLayerAction } from "viewer/model/actions/annotation_actions";
import { setPositionAction, setZoomStepAction } from "viewer/model/actions/flycam_actions";
import { pushSaveQueueTransaction } from "viewer/model/actions/save_actions";
import {
  dispatchClipHistogramAsync,
  reloadHistogramAction,
  updateLayerSettingAction,
} from "viewer/model/actions/settings_actions";
import { waitUntilRebaseFinished } from "viewer/model/helpers/rebase_helpers";
import { deleteAnnotationLayer } from "viewer/model/sagas/volume/update_actions";
import { api, Model } from "viewer/singletons";
import type { DatasetLayerConfiguration, StoreDataset, VolumeTracing } from "viewer/store";
import Store from "viewer/store";
import ButtonComponent from "viewer/view/components/button_component";
import EditableTextLabel from "viewer/view/components/editable_text_label";
import {
  canRegisterLayers,
  getLayerRegistrationListUrl,
  isLayerRegistrationLandmarkIframe,
} from "viewer/view/layer_registration/layer_registration_protocol";
import { validateReadableLayerName } from "../modals/add_volume_layer_modal";
import { DragHandle, DummyDragHandle } from "./drag_handle";
import LayerInfoIconWithTooltip from "./layer_info_icon_with_tooltip";
import { LayerTransformSettingsPopover } from "./layer_transform_settings_popover";
import LayerTransformationIcon from "./layer_transformation_icon";

// Same color as the caret that FlexLayout shows for overflowing tabs.
const COLLAPSE_CARET_STYLE = { color: "var(--color-icon)" };

function LayerColorDot({ color }: { color: Vector3 }) {
  return (
    <span
      style={{
        width: 10,
        height: 10,
        borderRadius: "50%",
        flex: "none",
        marginRight: 6,
        backgroundColor: rgbToHex(color),
        // Keeps colors visible that are similar to the background, e.g. white in the light theme.
        boxShadow: "0 0 0 1px var(--ant-color-border)",
      }}
    />
  );
}

function EnableDisableLayerSwitch({
  isDisabled,
  onChange,
}: {
  isDisabled: boolean;
  onChange: SwitchChangeEventHandler;
}) {
  return (
    <FastTooltip title={isDisabled ? "Show" : "Hide"} placement="top">
      {/* This div is necessary for the tooltip to be displayed */}
      <div
        style={{
          display: "flex",
          marginRight: 8,
        }}
      >
        <Switch size="small" onChange={onChange} checked={!isDisabled} />
      </div>
    </FastTooltip>
  );
}

async function findDataAndJumpToIt(
  dataset: StoreDataset,
  dispatch: Dispatch,
  targetLayerName: string,
  isDataLayer: boolean,
  volume: VolumeTracing | null | undefined,
) {
  const { tracingStore } = Store.getState().annotation;
  let foundPosition;
  let foundMag;

  if (volume && !isDataLayer) {
    const { position, mag } = await findDataPositionForVolumeTracing(
      tracingStore.url,
      volume.tracingId,
    );

    if ((!position || !mag) && volume.fallbackLayer) {
      await findDataAndJumpToIt(dataset, dispatch, volume.fallbackLayer, true, volume);
      return;
    }

    foundPosition = position;
    foundMag = mag;
  } else {
    const { position, mag } = await findDataPositionForLayer(
      dataset.dataStore.url,
      dataset,
      targetLayerName,
    );
    foundPosition = position;
    foundMag = mag;
  }

  if (foundPosition && foundMag) {
    const foundLayer = getLayerByName(dataset, targetLayerName, true);
    const transformMatrix = getTransformsForLayerOrNull(
      dataset,
      foundLayer,
      Store.getState().datasetConfiguration.nativelyRenderedLayerName,
    )?.affineMatrix;
    if (transformMatrix) {
      const matrix = M4x4.transpose(transformMatrix);
      V3.mul4x4(matrix, foundPosition, foundPosition);
    }
  } else {
    const centerPosition = getLayerBoundingBox(dataset, targetLayerName).getCenter();
    Toast.warning(
      `Couldn't find data within layer "${targetLayerName}." Jumping to the center of the layer's bounding box.`,
    );
    dispatch(setPositionAction(centerPosition));
    return;
  }

  dispatch(setPositionAction(foundPosition));
  const targetZoomValue = getMaxZoomValueForMag(Store.getState(), targetLayerName, foundMag);
  dispatch(setZoomStepAction(targetZoomValue));
  Toast.success(
    `Jumping to position ${foundPosition
      .map((el: number) => Math.floor(el))
      .join(", ")} and zooming to ${targetZoomValue.toFixed(2)}`,
  );
}

export default function LayerSettingsHeader({
  layerName,
  layerSettings,
  isColorLayer,
  isDisabled,
  isInEditMode,
  isHistogramAvailable,
  hasLessThanTwoColorLayers = true,
  isColorDotVisible = false,
  isCollapsible,
  isCollapsed,
  onToggleCollapse,
  onShowAddVolumeLayerModal,
  onSetLayerToMergeWithFallback,
}: {
  layerName: string;
  layerSettings: DatasetLayerConfiguration;
  isColorLayer: boolean;
  isDisabled: boolean;
  isInEditMode: boolean;
  isHistogramAvailable: boolean;
  hasLessThanTwoColorLayers?: boolean;
  isColorDotVisible?: boolean;
  isCollapsible: boolean;
  isCollapsed: boolean;
  onToggleCollapse: () => void;
  onShowAddVolumeLayerModal: (preselectedSegmentationLayerName: string) => void;
  onSetLayerToMergeWithFallback: (layer: APIDataLayer) => void;
}) {
  const dispatch = useDispatch();
  const { modal } = App.useApp();
  const dataset = useWkSelector((state) => state.dataset);
  const isSegmentIndexFileJobAvailable = useIsJobAvailable(
    dataset.dataStore,
    APIJobCommand.COMPUTE_SEGMENT_INDEX_FILE,
  );
  const isMaterializeVolumeAnnotationJobAvailable = useIsJobAvailable(
    dataset.dataStore,
    APIJobCommand.MATERIALIZE_VOLUME_ANNOTATION,
  );
  const annotation = useWkSelector((state) => state.annotation);
  const controlMode = useWkSelector((state) => state.temporaryConfiguration.controlMode);
  const isAdminOrManager = useWkSelector((state) =>
    state.activeUser != null ? isUserAdminOrManager(state.activeUser) : false,
  );
  const isSuperUser = useWkSelector((state) => state.activeUser?.isSuperUser || false);
  const { isDisabled: mayNotEditLayerSet, explanation: reasonForCantEditLayerSet } = useWkSelector(
    (state) => isEditingAnnotationLayerSetDisabled(state),
  );
  const histogramData = useWkSelector((state) => state.temporaryConfiguration.histogramData);
  const datasetConfiguration = useWkSelector((state) => state.datasetConfiguration);
  const task = useWkSelector((state) => state.task);

  const [isTransformPopoverOpen, setIsTransformPopoverOpen] = useState(false);

  const { intensityRange } = layerSettings;
  const layer = getLayerByName(dataset, layerName);
  const isSegmentation = layer.category === "segmentation";
  const layerType =
    layer.category === "segmentation" ? AnnotationLayerEnum.Volume : AnnotationLayerEnum.Skeleton;
  const canBeMadeEditable = isSegmentation && layer.tracingId == null && controlMode === "TRACE";
  const isVolumeTracing = isSegmentation ? layer.tracingId != null : false;
  const isAnnotationLayer = isSegmentation && layer.tracingId != null;
  const isOnlyAnnotationLayer =
    isAnnotationLayer && annotation && annotation.annotationLayers.length === 1;
  const maybeTracingId = isSegmentation ? layer.tracingId : null;
  const maybeVolumeTracing =
    maybeTracingId != null ? getVolumeTracingById(annotation, maybeTracingId) : null;
  const maybeFallbackLayer =
    maybeVolumeTracing?.fallbackLayer != null ? maybeVolumeTracing.fallbackLayer : null;

  const volumeDescriptor =
    "tracingId" in layer && layer.tracingId != null
      ? getVolumeDescriptorById(annotation, layer.tracingId)
      : null;
  const readableName =
    "tracingId" in layer && layer.tracingId != null
      ? getReadableNameByVolumeTracingId(annotation, layer.tracingId)
      : layerName;
  const allReadableLayerNames = getAllReadableLayerNames(dataset, annotation);
  const readableLayerNameValidationResult = validateReadableLayerName(
    readableName,
    allReadableLayerNames,
    readableName,
  );
  const hasHistogram = histogramData[layerName] != null;

  // --- Helper functions ---

  const onChangeLayer = useCallback(
    (propertyName: keyof DatasetLayerConfiguration, value: any) => {
      dispatch(updateLayerSettingAction(layerName, propertyName, value));
    },
    [dispatch, layerName],
  );

  const handleFindData = useCallback(
    (targetLayerName: string, isDataLayer: boolean, volume: VolumeTracing | null | undefined) =>
      findDataAndJumpToIt(dataset, dispatch, targetLayerName, isDataLayer, volume),
    [dataset, dispatch],
  );

  const reloadLayerData = useCallback(
    async (
      targetLayerName: string,
      isHistAvailable: boolean,
      maybeFallbackLayerName: string | null,
    ): Promise<void> => {
      await clearCache(dataset, maybeFallbackLayerName ?? targetLayerName);
      if (isHistAvailable) dispatch(reloadHistogramAction(targetLayerName));
      await api.data.reloadBuckets(targetLayerName);
      Toast.success(`Successfully reloaded data of layer ${targetLayerName}.`);
    },
    [dataset, dispatch],
  );

  const deleteAnnotationLayerIfConfirmed = useCallback(
    async (
      readableAnnotationLayerName: string,
      type: AnnotationLayerType,
      tracingId: string,
      targetLayer?: APIDataLayer,
    ) => {
      const fallbackLayerNote =
        targetLayer && targetLayer.category === "segmentation" && targetLayer.fallbackLayer
          ? "Changes to the original segmentation layer will be discarded and the original state will be displayed again. "
          : "";
      const shouldDelete = await modal.confirm({
        title: `Delete annotation layer "${readableAnnotationLayerName}"?`,
        content: `Deleting an annotation layer makes its content and history inaccessible. ${fallbackLayerNote}This cannot be undone.`,
        okText: "Delete",
        okType: "danger",
        cancelText: "Cancel",
      });
      if (!shouldDelete) return;
      dispatch(
        pushSaveQueueTransaction([
          deleteAnnotationLayer(tracingId, readableAnnotationLayerName, type),
        ]),
      );
      await Model.ensureSavedState();
      location.reload();
    },
    [dispatch, modal],
  );

  const getVolumeMagsToDownsample = (
    volumeTracing: VolumeTracing | null | undefined,
  ): Array<Vector3> => {
    if (task != null) return [];
    if (volumeTracing == null) return [];

    const segmentationLayer = Model.getSegmentationTracingLayer(volumeTracing.tracingId);
    const { fallbackLayerInfo } = segmentationLayer;
    const volumeTargetMags =
      fallbackLayerInfo != null
        ? fallbackLayerInfo.mags.map(({ mag }: { mag: Vector3 }) => mag)
        : getWidestMags(dataset);

    const getMaxDim = (mag: Vector3) => Math.max(...mag);
    const volumeTracingMags = segmentationLayer.mags.map((magObj: { mag: Vector3 }) => magObj.mag);
    const sourceMag = minBy(volumeTracingMags, getMaxDim);
    if (sourceMag === undefined) return [];

    const possibleMags = volumeTargetMags.filter(
      (mag: Vector3) => getMaxDim(mag) >= getMaxDim(sourceMag),
    );
    return differenceWith(possibleMags, volumeTracingMags, isEqual);
  };

  const getOptionalDownsampleVolumeIcon = (volumeTracing: VolumeTracing | null | undefined) => {
    if (!volumeTracing) return null;

    const magsToDownsample = getVolumeMagsToDownsample(volumeTracing);
    if (magsToDownsample.length === 0) return null;

    return (
      <FastTooltip title="This volume tracing does not have data at all magnifications.">
        <Typography.Text type="warning">
          <WarningOutlined />
        </Typography.Text>
      </FastTooltip>
    );
  };

  // --- Menu item builders ---

  const getFindDataItem = (): ItemType => {
    let tooltipText = isDisabled
      ? "You cannot search for data when the layer is disabled."
      : "If you are having trouble finding your data, WEBKNOSSOS can try to find a position which contains data.";

    if (!isColorLayer && maybeVolumeTracing && maybeVolumeTracing.fallbackLayer) {
      tooltipText =
        "WEBKNOSSOS will try to find data in your volume tracing first and in the fallback layer afterwards.";
    }

    return {
      key: "findDataButton",
      icon: <ScanOutlined />,
      disabled: isDisabled,
      label: (
        <FastTooltip title={tooltipText}>
          <span>Jump to data</span>
        </FastTooltip>
      ),
      onClick: () => handleFindData(layerName, isColorLayer, maybeVolumeTracing),
    };
  };

  const getReloadDataItem = (): ItemType => {
    const tooltipText = "Use this when the data on the server changed.";
    return {
      key: "reloadDataButton",
      icon: <ReloadOutlined />,
      label: (
        <FastTooltip title={tooltipText}>
          <span>Reload data from server</span>
        </FastTooltip>
      ),
      onClick: () => reloadLayerData(layerName, isHistogramAvailable, maybeFallbackLayer),
    };
  };

  const getEditMinMaxItem = (): ItemType => {
    const tooltipText = isInEditMode
      ? "Stop editing the range of the histogram's x-axis."
      : "Manually set the range of the histogram's x-axis (and of the contrast slider).";
    return {
      key: "editMinMax",
      icon: (
        <EditOutlined
          style={{
            color: isInEditMode ? "var(--ant-color-primary)" : undefined,
          }}
        />
      ),
      label: (
        <FastTooltip title={tooltipText}>
          <span>{isInEditMode ? "Stop editing" : "Edit"} histogram range</span>
        </FastTooltip>
      ),
      onClick: () => onChangeLayer("isInEditMode", !isInEditMode),
    };
  };

  const getMergeWithFallbackLayerItem = (): ItemType => ({
    key: "mergeWithFallbackLayerButton",
    icon: <MergeCellsOutlined />,
    label: "Merge this volume annotation with its fallback layer",
    onClick: () => onSetLayerToMergeWithFallback(layer),
  });

  const getDeleteAnnotationLayerItem = (): ItemType => ({
    key: "deleteAnnotationLayer",
    icon: <DeleteOutlined />,
    disabled: mayNotEditLayerSet,
    label: (
      <FastTooltip title={reasonForCantEditLayerSet}>
        <span>Delete this annotation layer</span>
      </FastTooltip>
    ),
    onClick: () => {
      const tracingId = "tracingId" in layer ? layer.tracingId : null;
      if (tracingId != null) {
        deleteAnnotationLayerIfConfirmed(readableName, layerType, tracingId, layer);
      }
    },
  });

  const getClipItem = (): ItemType => {
    const editModeAddendum = isInEditMode
      ? "In Edit Mode, the histogram's range will be adjusted, too."
      : "";
    const tooltipText = `Automatically clip the histogram to enhance contrast. ${editModeAddendum}`;
    return {
      key: "clipButton",
      icon: (
        <VerticalAlignMiddleOutlined
          style={{
            transform: "rotate(90deg)",
          }}
        />
      ),
      label: (
        <FastTooltip title={tooltipText}>
          <span>Clip histogram</span>
        </FastTooltip>
      ),
      onClick: () => dispatchClipHistogramAsync(layerName, isInEditMode, dispatch),
    };
  };

  const getComputeSegmentIndexFileItem = (): ItemType => {
    if (!(isSuperUser && isSegmentation)) return null;

    const triggerComputeSegmentIndexFileJob = async () => {
      await startComputeSegmentIndexFileJob(dataset.id, layerName);
      Toast.info(
        <React.Fragment>
          Started a job for computing a segment index file.
          <br />
          See{" "}
          <a target="_blank" href="/jobs" rel="noopener noreferrer">
            Processing Jobs
          </a>{" "}
          for an overview of running jobs.
        </React.Fragment>,
      );
    };

    return {
      key: "computeSegmentIndexFileButton",
      icon: <DatabaseOutlined />,
      label: "Compute a Segment Index file",
      onClick: triggerComputeSegmentIndexFileJob,
    };
  };

  const getEditLayerTransformsItem = (): ItemType => ({
    key: "editLayerTransforms",
    icon: <DragOutlined />,
    label: "Edit layer transforms",
    onClick: () => setIsTransformPopoverOpen(true),
  });

  // Opens a new tab, so that the annotation in this tab stays open.
  const getRegisterLayersItem = (): ItemType => ({
    key: "registerLayers",
    icon: <NodeIndexOutlined />,
    label: "Register Layers…",
    onClick: () => window.open(getLayerRegistrationListUrl(dataset), "_blank", "noopener"),
  });
  // Volume annotation layers are not part of the dataset, so they can't be registered. The views
  // of a layer registration show the layers already.
  const showRegisterLayersItem =
    !isAnnotationLayer && canRegisterLayers(dataset) && !isLayerRegistrationLandmarkIframe();

  // --- Visibility logic ---

  const setSingleLayerVisibility = useCallback(
    (isVisible: boolean) => {
      onChangeLayer("isDisabled", !isVisible);
    },
    [onChangeLayer],
  );

  const isLayerExclusivelyVisible = useCallback((): boolean => {
    const { layers } = datasetConfiguration;
    return Object.keys(layers).every((otherLayerName) => {
      const { isDisabled: otherIsDisabled } = layers[otherLayerName];
      return layerName === otherLayerName ? !otherIsDisabled : otherIsDisabled;
    });
  }, [datasetConfiguration, layerName]);

  const setVisibilityForAllLayers = useCallback(
    (isVisible: boolean) => {
      const { layers } = datasetConfiguration;
      Object.keys(layers).forEach((otherLayerName) => {
        dispatch(updateLayerSettingAction(otherLayerName, "isDisabled", !isVisible));
      });
    },
    [datasetConfiguration, dispatch],
  );

  const onChange = useCallback(
    (
      value: boolean,
      event: React.MouseEvent<HTMLButtonElement> | React.KeyboardEvent<HTMLButtonElement>,
    ) => {
      if (!event.ctrlKey && !event.altKey && !event.shiftKey && !event.metaKey) {
        setSingleLayerVisibility(value);
        return;
      }

      if (isLayerExclusivelyVisible()) {
        setVisibilityForAllLayers(true);
      } else {
        setVisibilityForAllLayers(false);
        setSingleLayerVisibility(true);
      }
    },
    [setSingleLayerVisibility, isLayerExclusivelyVisible, setVisibilityForAllLayers],
  );

  // --- Build menu items ---

  const possibleItems: MenuProps["items"] = [
    isVolumeTracing &&
    !isDisabled &&
    maybeFallbackLayer != null &&
    isAdminOrManager &&
    isMaterializeVolumeAnnotationJobAvailable
      ? getMergeWithFallbackLayerItem()
      : null,
    dataset.isEditable ? getReloadDataItem() : null,
    getFindDataItem(),
    isAnnotationLayer && !isOnlyAnnotationLayer ? getDeleteAnnotationLayerItem() : null,
    isHistogramAvailable && !isDisabled ? getEditMinMaxItem() : null,
    hasHistogram && !isDisabled ? getClipItem() : null,
    !isLayerWithoutTransformationConfigSupport(layer) ? getEditLayerTransformsItem() : null,
    showRegisterLayersItem ? getRegisterLayersItem() : null,
    dataset.dataStore.jobsEnabled && isSegmentIndexFileJobAvailable
      ? getComputeSegmentIndexFileItem()
      : null,
  ];
  const items = possibleItems.filter((el) => el);

  // --- Drag handle ---

  const dragHandle = isColorLayer ? (
    hasLessThanTwoColorLayers ? (
      <DummyDragHandle tooltipTitle="Order is only changeable with more than one color layer." />
    ) : (
      <DragHandle id={layerName} />
    )
  ) : (
    <DummyDragHandle tooltipTitle="Layer not movable: Volume layers are always rendered on top." />
  );

  // --- Render ---

  return (
    <Flex align="center">
      {dragHandle}
      <EnableDisableLayerSwitch isDisabled={isDisabled} onChange={onChange} />
      {isColorDotVisible ? <LayerColorDot color={layerSettings.color} /> : null}
      <div
        style={{
          fontWeight: 700,
          paddingRight: 5,
          flexGrow: 1,
          wordBreak: "break-all",
        }}
      >
        {volumeDescriptor != null ? (
          <FastTooltip
            title={
              readableLayerNameValidationResult.isValid
                ? null
                : readableLayerNameValidationResult.message
            }
          >
            <span style={{ display: "inline-block" }}>
              <EditableTextLabel
                width={150}
                value={readableName}
                isInvalid={!readableLayerNameValidationResult.isValid}
                trimValue
                onChange={async (newName) => {
                  // Defer the actual rename until any active rebase/forwarding has
                  // finished, so a rename submitted mid-rebase isn't lost.
                  await waitUntilRebaseFinished();
                  dispatch(
                    editAnnotationLayerAction(volumeDescriptor.tracingId, {
                      name: newName,
                    }),
                  );
                }}
                rules={[
                  {
                    validator: (newReadableLayerName) =>
                      validateReadableLayerName(
                        newReadableLayerName,
                        allReadableLayerNames,
                        readableName,
                      ),
                  },
                ]}
                label="Volume Layer Name"
              />
            </span>
          </FastTooltip>
        ) : (
          layerName
        )}
      </div>
      <Flex
        style={{
          paddingRight: 1,
        }}
        align="center"
      >
        <LayerInfoIconWithTooltip layer={layer} dataset={dataset} />
        {canBeMadeEditable ? (
          <FastTooltip
            title={
              mayNotEditLayerSet
                ? reasonForCantEditLayerSet
                : "Make this segmentation editable by adding a Volume Annotation Layer."
            }
            placement="left"
          >
            <HoverIconButton
              variant="text"
              color="default"
              size="small"
              icon={<LockOutlined />}
              hoveredIcon={<UnlockOutlined />}
              disabled={mayNotEditLayerSet}
              onClick={() => {
                onShowAddVolumeLayerModal(layer.name);
              }}
            />
          </FastTooltip>
        ) : null}
        <LayerTransformationIcon layer={layer} />
        {!isLayerWithoutTransformationConfigSupport(layer) && (
          <LayerTransformSettingsPopover
            layer={layer}
            open={isTransformPopoverOpen}
            onClose={() => setIsTransformPopoverOpen(false)}
          />
        )}
        {isVolumeTracing ? (
          <ButtonComponent
            variant="text"
            color="default"
            size="small"
            disabled
            title={`This layer is a volume annotation.${
              maybeFallbackLayer
                ? ` It is based on the dataset's original layer ${maybeFallbackLayer}`
                : ""
            }`}
            tooltipPlacement="left"
            icon={<Icon component={BrushIcon} />}
          />
        ) : null}
        {intensityRange != null && intensityRange[0] === intensityRange[1] && !isDisabled ? (
          <FastTooltip
            title={`No data is being rendered for this layer as the minimum and maximum of the range have the same values.
            If you want to hide this layer, you can also disable it with the switch on the left.`}
          >
            <Typography.Text type="warning">
              <WarningOutlined />
            </Typography.Text>
          </FastTooltip>
        ) : null}
        {isColorLayer ? null : getOptionalDownsampleVolumeIcon(maybeVolumeTracing)}
        {isCollapsible ? (
          <FastTooltip title={isCollapsed ? "Expand layer settings" : "Collapse layer settings"}>
            <ButtonComponent
              variant="text"
              color="default"
              size="small"
              onClick={onToggleCollapse}
              aria-label={`Settings of layer ${readableName}`}
              aria-expanded={!isCollapsed}
              icon={
                isCollapsed ? (
                  <CaretRightOutlined style={COLLAPSE_CARET_STYLE} />
                ) : (
                  <CaretDownOutlined style={COLLAPSE_CARET_STYLE} />
                )
              }
            />
          </FastTooltip>
        ) : null}
        <Dropdown menu={{ items }} trigger={["hover"]} placement="bottomRight">
          <ButtonComponent
            variant="text"
            color="default"
            size="small"
            icon={<EllipsisOutlined rotate={90} />}
          />
        </Dropdown>
      </Flex>
    </Flex>
  );
}
