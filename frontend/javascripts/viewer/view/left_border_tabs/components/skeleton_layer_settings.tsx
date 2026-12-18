import { DeleteOutlined } from "@ant-design/icons";
import { App, Flex, Switch } from "antd";
import FastTooltip from "components/fast_tooltip";
import { useDevicePixelRatio, useWkSelector } from "libs/react_hooks";
import { location } from "libs/window";
import { settings, settingsTooltips } from "messages";
import React, { useCallback } from "react";
import { useDispatch } from "react-redux";
import type { AnnotationLayerType } from "types/api_types";
import { AnnotationLayerEnum } from "types/api_types";
import { userSettings } from "types/schemas/user_settings.schema";
import Constants, { ControlModeEnum, LongUnitToShortUnitMap } from "viewer/constants";
import { computeViewportPixelRatio } from "viewer/controller/renderer";
import defaultState from "viewer/default_state";
import { shouldRenderWideLines } from "viewer/geometries/wide_lines";
import { isEditingAnnotationLayerSetDisabled } from "viewer/model/accessors/annotation_accessor";
import { isRotated } from "viewer/model/accessors/flycam_accessor";
import {
  areGeometriesTransformed,
  enforceSkeletonTracing,
  getActiveNode,
} from "viewer/model/accessors/skeletontracing_accessor";
import { pushSaveQueueTransaction } from "viewer/model/actions/save_actions";
import { updateUserSettingAction } from "viewer/model/actions/settings_actions";
import {
  setNodeRadiusAction,
  setShowSkeletonsAction,
} from "viewer/model/actions/skeletontracing_actions";
import { deleteAnnotationLayer } from "viewer/model/sagas/volume/update_actions";
import { Model } from "viewer/singletons";
import ButtonComponent from "viewer/view/components/button_component";
import { DummyDragHandle } from "./drag_handle";
import LayerTransformationIcon from "./layer_transformation_icon";
import { LogSliderSetting } from "./log_slider_setting";
import NumberSliderSetting from "./number_slider_setting";
import { PERFORMANCE_WARNING_ICON } from "./setting_input_helper";
import SwitchSetting from "./switch_setting";

export default function SkeletonLayerSettings() {
  const dispatch = useDispatch();
  const { modal } = App.useApp();
  const annotation = useWkSelector((state) => state.annotation);
  const showSkeletons = useWkSelector((state) => state.localSkeletonState.showSkeletons);
  const activeNodeRadius = useWkSelector(
    (state) =>
      getActiveNode(state.annotation.skeleton, state.localSkeletonState.activeTreeId)?.radius ?? 0,
  );
  const userConfiguration = useWkSelector((state) => state.userConfiguration);
  const viewportPixelRatio = computeViewportPixelRatio(
    userConfiguration.hiDpiRendering,
    useDevicePixelRatio(),
  );
  const dataset = useWkSelector((state) => state.dataset);
  const controlMode = useWkSelector((state) => state.temporaryConfiguration.controlMode);
  const isFlightMode = useWkSelector(
    (state) => state.temporaryConfiguration.viewMode === Constants.MODE_FLIGHT,
  );
  // Section clipping requires an axis-aligned, untransformed scene.
  const isSectionClippingAvailable = useWkSelector(
    (state) => !isRotated(state.flycam) && !areGeometriesTransformed(state),
  );
  const { isDisabled: mayNotEditLayerSet, explanation: reasonForCantEditLayerSet } = useWkSelector(
    (state) => isEditingAnnotationLayerSetDisabled(state),
  );

  const isPublicViewMode = controlMode === ControlModeEnum.VIEW;

  const onChangeShowSkeletons = useCallback(
    (value: boolean) => {
      dispatch(setShowSkeletonsAction(value));
    },
    [dispatch],
  );

  const onChangeRadius = useCallback(
    (radius: number) => {
      dispatch(setNodeRadiusAction(radius));
    },
    [dispatch],
  );

  const onChangeUser = useCallback(
    (propertyName: string, value: any) => {
      dispatch(updateUserSettingAction(propertyName as any, value));
    },
    [dispatch],
  );

  const deleteAnnotationLayerIfConfirmed = useCallback(
    async (
      readableAnnotationLayerName: string,
      type: AnnotationLayerType,
      layerTracingId: string,
    ) => {
      const shouldDelete = await modal.confirm({
        title: `Delete annotation layer "${readableAnnotationLayerName}"?`,
        content:
          "Deleting an annotation layer makes its content and history inaccessible. This cannot be undone.",
        okText: "Delete",
        okType: "danger",
        cancelText: "Cancel",
      });
      if (!shouldDelete) return;
      dispatch(
        pushSaveQueueTransaction([
          deleteAnnotationLayer(layerTracingId, readableAnnotationLayerName, type),
        ]),
      );
      await Model.ensureSavedState();
      location.reload();
    },
    [dispatch, modal],
  );

  const onChangeParticleSize = useCallback(
    (value: number) => onChangeUser("particleSize", value),
    [onChangeUser],
  );

  const onChangeEdgeWidth = useCallback(
    (value: number) => onChangeUser("edgeWidth", value),
    [onChangeUser],
  );

  const onChangeClippingDistanceFlight = useCallback(
    (value: number) => onChangeUser("clippingDistanceFlight", value),
    [onChangeUser],
  );

  const onChangeClippingDistance = useCallback(
    (value: number) => onChangeUser("clippingDistance", value),
    [onChangeUser],
  );

  const onChangeOverrideNodeRadius = useCallback(
    (value: boolean) => onChangeUser("overrideNodeRadius", value),
    [onChangeUser],
  );

  const onChangeCenterNewNode = useCallback(
    (value: boolean) => onChangeUser("centerNewNode", value),
    [onChangeUser],
  );

  const onChangeApplyNodeRotation = useCallback(
    (value: boolean) => onChangeUser("applyNodeRotationOnActivation", value),
    [onChangeUser],
  );

  const onChangeHighlightCommentedNodes = useCallback(
    (value: boolean) => onChangeUser("highlightCommentedNodes", value),
    [onChangeUser],
  );

  const onChangeClipSkeletonToCurrentSection = useCallback(
    (value: boolean) => onChangeUser("clipSkeletonToCurrentSection", value),
    [onChangeUser],
  );

  if (isPublicViewMode || annotation.skeleton == null) {
    return null;
  }

  const readableName = "Skeleton";
  const skeletonTracing = enforceSkeletonTracing(annotation);
  const isOnlyAnnotationLayer = annotation.annotationLayers.length === 1;
  const { tracingId } = skeletonTracing;
  const unit = LongUnitToShortUnitMap[dataset.dataSource.scale.unit];
  const isClippingDistanceDisabled =
    userConfiguration.clipSkeletonToCurrentSection && isSectionClippingAvailable;

  return (
    <React.Fragment>
      <Flex
        style={{
          paddingRight: 1,
        }}
        align="center"
      >
        <DummyDragHandle tooltipTitle="Layer not movable: Skeleton layers are always rendered on top." />
        <Flex
          align="center"
          style={{
            flexGrow: 1,
            marginRight: 8,
            wordBreak: "break-all",
          }}
        >
          <FastTooltip
            title={showSkeletons ? "Hide skeleton layer" : "Show skeleton layer"}
            placement="top"
          >
            {/* This div is necessary for the tooltip to be displayed */}
            <div
              style={{
                display: "flex",
                marginRight: 8,
              }}
            >
              <Switch
                size="small"
                onChange={() => onChangeShowSkeletons(!showSkeletons)}
                checked={showSkeletons}
              />
            </div>
          </FastTooltip>
          <span
            style={{
              fontWeight: 700,
              wordWrap: "break-word",
              flex: 1,
            }}
          >
            {readableName}
          </span>
        </Flex>
        <Flex
          style={{
            paddingRight: 1,
          }}
        >
          <LayerTransformationIcon layer={{ category: "skeleton", name: tracingId }} />
          {!isOnlyAnnotationLayer ? (
            <ButtonComponent
              variant="text"
              color="default"
              size="small"
              disabled={mayNotEditLayerSet}
              onClick={() =>
                deleteAnnotationLayerIfConfirmed(
                  readableName,
                  AnnotationLayerEnum.Skeleton,
                  annotation.skeleton!.tracingId,
                )
              }
              icon={<DeleteOutlined />}
              title={
                mayNotEditLayerSet ? reasonForCantEditLayerSet : "Delete this annotation layer."
              }
            />
          ) : null}
        </Flex>
      </Flex>
      {showSkeletons ? (
        <div
          style={{
            marginLeft: 10,
          }}
        >
          <LogSliderSetting
            label={`Node Radius (${unit})`}
            min={userSettings.nodeRadius.minimum}
            max={userSettings.nodeRadius.maximum}
            roundToDigit={0}
            value={activeNodeRadius}
            onChange={onChangeRadius}
            disabled={userConfiguration.overrideNodeRadius || activeNodeRadius === 0}
            defaultValue={Constants.DEFAULT_NODE_RADIUS}
          />
          <NumberSliderSetting
            label={
              (userConfiguration.overrideNodeRadius
                ? settings.particleSize
                : `Min. ${settings.particleSize}`) + ` (${unit})`
            }
            min={userSettings.particleSize.minimum}
            max={userSettings.particleSize.maximum}
            step={0.1}
            value={userConfiguration.particleSize}
            onChange={onChangeParticleSize}
            defaultValue={defaultState.userConfiguration.particleSize}
          />
          <NumberSliderSetting
            label={
              <>
                <FastTooltip title={settingsTooltips.edgeWidth}>{settings.edgeWidth}</FastTooltip>
                {
                  // Only warn while the edges are rendered as wide lines (not for the native lines).
                  // The icon is part of the label, so that the slider stays aligned with the others.
                  shouldRenderWideLines(userConfiguration.edgeWidth, viewportPixelRatio) ? (
                    <FastTooltip title="Consider setting the edge width to 0 if you notice degraded rendering performance.">
                      {PERFORMANCE_WARNING_ICON}
                    </FastTooltip>
                  ) : null
                }
              </>
            }
            min={userSettings.edgeWidth.minimum}
            max={userSettings.edgeWidth.maximum}
            step={0.5}
            value={userConfiguration.edgeWidth}
            onChange={onChangeEdgeWidth}
            defaultValue={defaultState.userConfiguration.edgeWidth}
          />
          {isFlightMode ? (
            <NumberSliderSetting
              label={settings.clippingDistanceFlight}
              min={userSettings.clippingDistanceFlight.minimum}
              max={userSettings.clippingDistanceFlight.maximum}
              value={userConfiguration.clippingDistanceFlight}
              onChange={onChangeClippingDistanceFlight}
              defaultValue={defaultState.userConfiguration.clippingDistanceFlight}
            />
          ) : (
            <FastTooltip
              title={
                isClippingDistanceDisabled
                  ? 'Disabled because "Only Show Nodes of Current Section" is active.'
                  : null
              }
            >
              <div>
                <LogSliderSetting
                  label={settings.clippingDistance + ` (${unit})`}
                  roundToDigit={3}
                  min={userSettings.clippingDistance.minimum}
                  max={userSettings.clippingDistance.maximum}
                  value={userConfiguration.clippingDistance}
                  onChange={onChangeClippingDistance}
                  defaultValue={defaultState.userConfiguration.clippingDistance}
                  disabled={isClippingDistanceDisabled}
                />
              </div>
            </FastTooltip>
          )}
          {!isFlightMode ? (
            <SwitchSetting
              label={settings.clipSkeletonToCurrentSection}
              value={userConfiguration.clipSkeletonToCurrentSection}
              onChange={onChangeClipSkeletonToCurrentSection}
              disabled={!isSectionClippingAvailable}
              tooltipText={settingsTooltips.clipSkeletonToCurrentSection}
              disabledReason={
                isSectionClippingAvailable
                  ? null
                  : "Only available when neither the camera nor the dataset is rotated or transformed."
              }
            />
          ) : null}
          <SwitchSetting
            label={settings.overrideNodeRadius}
            value={userConfiguration.overrideNodeRadius}
            onChange={onChangeOverrideNodeRadius}
          />
          <SwitchSetting
            label={settings.centerNewNode}
            value={userConfiguration.centerNewNode}
            onChange={onChangeCenterNewNode}
            tooltipText="When disabled, the active node will not be centered after node creation/deletion."
          />
          <SwitchSetting
            label={settings.applyNodeRotationOnActivation}
            value={userConfiguration.applyNodeRotationOnActivation}
            onChange={onChangeApplyNodeRotation}
            tooltipText="If enabled, the rotation that was active when a node was created will be set when activating the node."
          />
          <SwitchSetting
            label={settings.highlightCommentedNodes}
            value={userConfiguration.highlightCommentedNodes}
            onChange={onChangeHighlightCommentedNodes}
          />
        </div>
      ) : null}
    </React.Fragment>
  );
}
