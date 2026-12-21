import { DeleteOutlined } from "@ant-design/icons";
import { App, Flex, Switch } from "antd";
import FastTooltip from "components/fast_tooltip";
import { useDevicePixelRatio, useWkSelector } from "libs/react_hooks";
import { location } from "libs/window";
import { settings, settingsTooltips } from "messages";
import { useDispatch } from "react-redux";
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
import { PERFORMANCE_WARNING_ICON } from "./setting_input_helper";
import { UserNumberSetting, UserSwitch } from "./user_setting";

export default function SkeletonLayerSettings() {
  const dispatch = useDispatch();
  const { modal } = App.useApp();
  const tracingId = useWkSelector((state) => state.annotation.skeleton?.tracingId);
  const isOnlyAnnotationLayer = useWkSelector(
    (state) => state.annotation.annotationLayers.length === 1,
  );
  const showSkeletons = useWkSelector((state) => state.localSkeletonState.showSkeletons);
  const activeNodeRadius = useWkSelector(
    (state) =>
      getActiveNode(state.annotation.skeleton, state.localSkeletonState.activeTreeId)?.radius ?? 0,
  );
  const hiDpiRendering = useWkSelector((state) => state.userConfiguration.hiDpiRendering);
  const overrideNodeRadius = useWkSelector((state) => state.userConfiguration.overrideNodeRadius);
  const edgeWidth = useWkSelector((state) => state.userConfiguration.edgeWidth);
  const clipSkeletonToCurrentSection = useWkSelector(
    (state) => state.userConfiguration.clipSkeletonToCurrentSection,
  );
  const clippingDistance = useWkSelector((state) => state.userConfiguration.clippingDistance);

  const viewportPixelRatio = computeViewportPixelRatio(hiDpiRendering, useDevicePixelRatio());
  const unit = useWkSelector(
    (state) => LongUnitToShortUnitMap[state.dataset.dataSource.scale.unit],
  );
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

  if (isPublicViewMode || tracingId == null) {
    return null;
  }

  const readableName = "Skeleton";

  const deleteSkeletonIfConfirmed = async () => {
    const shouldDelete = await modal.confirm({
      title: `Delete annotation layer "${readableName}"?`,
      content:
        "Deleting an annotation layer makes its content and history inaccessible. This cannot be undone.",
      okText: "Delete",
      okType: "danger",
      cancelText: "Cancel",
    });
    if (!shouldDelete) return;
    dispatch(
      pushSaveQueueTransaction([
        deleteAnnotationLayer(tracingId, readableName, AnnotationLayerEnum.Skeleton),
      ]),
    );
    await Model.ensureSavedState();
    location.reload();
  };

  const isClippingDistanceDisabled = clipSkeletonToCurrentSection && isSectionClippingAvailable;

  return (
    <>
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
                onChange={(checked) => dispatch(setShowSkeletonsAction(checked))}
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
              onClick={deleteSkeletonIfConfirmed}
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
            onChange={(radius) => dispatch(setNodeRadiusAction(radius))}
            disabled={overrideNodeRadius || activeNodeRadius === 0}
            defaultValue={Constants.DEFAULT_NODE_RADIUS}
          />
          <UserNumberSetting
            name="particleSize"
            label={
              (overrideNodeRadius ? settings.particleSize : `Min. ${settings.particleSize}`) +
              ` (${unit})`
            }
            step={0.1}
          />
          <UserNumberSetting
            name="edgeWidth"
            label={
              <>
                <FastTooltip title={settingsTooltips.edgeWidth}>{settings.edgeWidth}</FastTooltip>
                {
                  // Only warn while the edges are rendered as wide lines (not for the native lines).
                  // The icon is part of the label, so that the slider stays aligned with the others.
                  shouldRenderWideLines(edgeWidth, viewportPixelRatio) ? (
                    <FastTooltip title="Consider setting the edge width to 0 if you notice degraded rendering performance.">
                      {PERFORMANCE_WARNING_ICON}
                    </FastTooltip>
                  ) : null
                }
              </>
            }
            step={0.5}
          />
          {isFlightMode ? (
            <UserNumberSetting
              name="clippingDistanceFlight"
              label={settings.clippingDistanceFlight}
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
                  value={clippingDistance}
                  onChange={(value) => dispatch(updateUserSettingAction("clippingDistance", value))}
                  defaultValue={defaultState.userConfiguration.clippingDistance}
                  disabled={isClippingDistanceDisabled}
                />
              </div>
            </FastTooltip>
          )}
          {!isFlightMode ? (
            <UserSwitch
              name="clipSkeletonToCurrentSection"
              label={settings.clipSkeletonToCurrentSection}
              disabled={!isSectionClippingAvailable}
              tooltipText={settingsTooltips.clipSkeletonToCurrentSection}
              disabledReason={
                isSectionClippingAvailable
                  ? null
                  : "Only available when neither the camera nor the dataset is rotated or transformed."
              }
            />
          ) : null}
          <UserSwitch name="overrideNodeRadius" label={settings.overrideNodeRadius} />
          <UserSwitch
            name="centerNewNode"
            label={settings.centerNewNode}
            tooltipText="When disabled, the active node will not be centered after node creation/deletion."
          />
          <UserSwitch
            name="applyNodeRotationOnActivation"
            label={settings.applyNodeRotationOnActivation}
            tooltipText="If enabled, the rotation that was active when a node was created will be set when activating the node."
          />
          <UserSwitch name="highlightCommentedNodes" label={settings.highlightCommentedNodes} />
        </div>
      ) : null}
    </>
  );
}
