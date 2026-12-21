import { PricingPlanEnum } from "admin/organization/pricing_plan_utils";
import { clearCache } from "admin/rest_api";
import { Collapse } from "antd";
import FastTooltip from "components/fast_tooltip";
import { PricingEnforcedSwitchSetting } from "components/pricing_enforcers";
import { useWkSelector } from "libs/react_hooks";
import Toast from "libs/toast";
import messages, { settings } from "messages";
import { useDispatch } from "react-redux";
import Constants, { BLEND_MODES, LongUnitToShortUnitMap } from "viewer/constants";
import defaultState from "viewer/default_state";
import { getValidZoomRangeForUser } from "viewer/model/accessors/flycam_accessor";
import { setZoomStepAction } from "viewer/model/actions/flycam_actions";
import {
  updateDatasetSettingAction,
  updateUserSettingAction,
} from "viewer/model/actions/settings_actions";
import { GPU_MEMORY_OPTIONS } from "viewer/model/bucket_data_handling/data_rendering_logic";
import { api } from "viewer/singletons";
import Store, { type LoadingStrategy } from "viewer/store";
import { DropdownSetting } from "./components/dropdown_setting";
import { LogSliderSetting } from "./components/log_slider_setting";
import { PERFORMANCE_WARNING_ICON } from "./components/setting_input_helper";
import SwitchSetting from "./components/switch_setting";
import { settingLabel, UserNumberSetting, UserSwitch } from "./components/user_setting";

function askUserToReload() {
  Toast.warning("Please reload the page to allow the changes to take full effect.", {
    sticky: true,
  });
}

function ZoomSetting() {
  const dispatch = useDispatch();
  const zoomStep = useWkSelector((state) => state.flycam.zoomStep);
  const [min, max] = useWkSelector(getValidZoomRangeForUser);
  return (
    <LogSliderSetting
      label={settingLabel("zoom")}
      roundToDigit={3}
      min={min}
      max={max}
      value={zoomStep}
      onChange={(value) => dispatch(setZoomStepAction(value))}
      defaultValue={defaultState.flycam.zoomStep}
    />
  );
}

export default function ControlsAndRenderingSettingsTab() {
  const dispatch = useDispatch();
  const isFlightMode = useWkSelector(
    (state) => state.temporaryConfiguration.viewMode === Constants.MODE_FLIGHT,
  );
  const unit = useWkSelector(
    (state) => LongUnitToShortUnitMap[state.dataset.dataSource.scale.unit],
  );
  const renderWatermark = useWkSelector((state) => state.userConfiguration.renderWatermark);
  return (
    <Collapse
      ghost
      defaultActiveKey={["1", "2", "3"]}
      className="tracing-settings-menu"
      style={{ padding: 0 }}
      items={[
        {
          label: "Controls",
          key: "1",
          children: (
            <>
              <UserNumberSetting name="keyboardDelay" />
              <UserNumberSetting
                name={isFlightMode ? "moveValue3d" : "moveValue"}
                step={10}
                label={settingLabel("moveValue", `${settings.moveValue} (${unit}/s)`)}
              />
              <UserSwitch name="dynamicSpaceDirection" />
              <UserSwitch name="useLegacyBindings" />
            </>
          ),
        },
        {
          label: isFlightMode ? "Flight Options" : "Viewport Options",
          key: "2",
          children: (
            <>
              <ZoomSetting />
              {isFlightMode && (
                <>
                  <UserNumberSetting name="mouseRotateValue" step={0.001} />
                  <UserNumberSetting name="rotateValue" step={0.001} />
                  <UserNumberSetting name="crosshairSize" step={0.01} />
                  <UserNumberSetting name="sphericalCapRadius" />
                </>
              )}
              <UserSwitch name="displayCrosshair" />
              {!isFlightMode && (
                <>
                  <UserSwitch name="displayScalebars" />
                  <PricingEnforcedSwitchSetting
                    label={settingLabel("renderWatermark")}
                    value={renderWatermark}
                    onChange={(value) => {
                      dispatch(updateUserSettingAction("renderWatermark", value));
                    }}
                    requiredPricingPlan={PricingPlanEnum.Team}
                    requiresPaidPlan
                    defaultValue={true}
                  />
                </>
              )}
            </>
          ),
        },
        { label: "Data Rendering", key: "3", children: <DataRenderingSettings /> },
      ]}
    />
  );
}

function DataRenderingSettings() {
  const dispatch = useDispatch();
  const isLoggedIn = useWkSelector((state) => state.activeUser != null);
  const loginRequired = {
    disabled: !isLoggedIn,
    disabledReason: isLoggedIn ? null : "Log in to change this setting.",
  };
  const loadingStrategy = useWkSelector((state) => state.datasetConfiguration.loadingStrategy);
  const blendMode = useWkSelector((state) => state.datasetConfiguration.blendMode);
  const fourBit = useWkSelector((state) => state.datasetConfiguration.fourBit);
  const interpolation = useWkSelector((state) => state.datasetConfiguration.interpolation);
  const renderMissingDataBlack = useWkSelector(
    (state) => state.datasetConfiguration.renderMissingDataBlack,
  );
  const gpuMemoryFactor = useWkSelector((state) => state.userConfiguration.gpuMemoryFactor);
  const antialiasRendering = useWkSelector((state) => state.userConfiguration.antialiasRendering);
  const hiDpiRendering = useWkSelector((state) => state.userConfiguration.hiDpiRendering);
  async function onChangeRenderMissingDataBlack(value: boolean) {
    Toast.info(
      value
        ? messages["data.enabled_render_missing_data_black"]
        : messages["data.disabled_render_missing_data_black"],
      {
        timeout: 8000,
      },
    );
    dispatch(updateDatasetSettingAction("renderMissingDataBlack", value));
    // Read layers and dataset on demand so that layer setting changes don't re-render this section.
    const { dataset, datasetConfiguration } = Store.getState();
    const reloadAllLayersPromises = Object.keys(datasetConfiguration.layers).map(
      async (layerName) => {
        if (isLoggedIn) {
          // Only registered users may clear the server's cache
          await clearCache(dataset, layerName);
        }
        await api.data.reloadBuckets(layerName);
      },
    );
    await Promise.all(reloadAllLayersPromises);
    Toast.success("Successfully reloaded data of all layers.");
  }

  return (
    <>
      <DropdownSetting
        label={settingLabel("gpuMemoryFactor")}
        value={gpuMemoryFactor || Constants.DEFAULT_GPU_MEMORY_FACTOR}
        onChange={(value) => {
          askUserToReload();
          dispatch(updateUserSettingAction("gpuMemoryFactor", value));
        }}
        {...loginRequired}
        options={GPU_MEMORY_OPTIONS}
      />
      <DropdownSetting<LoadingStrategy>
        label={settingLabel("loadingStrategy")}
        value={loadingStrategy}
        onChange={(value) => {
          dispatch(updateDatasetSettingAction("loadingStrategy", value));
        }}
        options={[
          {
            value: "BEST_QUALITY_FIRST",
            label: "Best quality first",
          },
          {
            value: "PROGRESSIVE_QUALITY",
            label: "Progressive quality",
          },
        ]}
      />
      <DropdownSetting<BLEND_MODES>
        label={settingLabel("blendMode")}
        value={blendMode}
        onChange={(value) => {
          dispatch(updateDatasetSettingAction("blendMode", value));
        }}
        options={[
          {
            value: BLEND_MODES.Additive,
            label: "Additive",
          },
          {
            value: BLEND_MODES.Cover,
            label: "Cover",
          },
          {
            value: BLEND_MODES.CoverWithBlackAsTransparent,
            label: "Cover (black as transparent)",
          },
        ]}
      />
      <SwitchSetting
        label={settingLabel("fourBit")}
        value={fourBit}
        onChange={(value) => {
          dispatch(updateDatasetSettingAction("fourBit", value));
        }}
      />
      <SwitchSetting
        label={settingLabel("interpolation")}
        value={interpolation}
        onChange={(value) => {
          dispatch(updateDatasetSettingAction("interpolation", value));
        }}
      >
        {interpolation && (
          <FastTooltip title="Consider disabling interpolation if you notice degraded rendering performance.">
            {PERFORMANCE_WARNING_ICON}
          </FastTooltip>
        )}
      </SwitchSetting>
      <SwitchSetting
        label={settingLabel("antialiasRendering")}
        value={antialiasRendering}
        {...loginRequired}
        onChange={(value) => {
          askUserToReload();
          dispatch(updateUserSettingAction("antialiasRendering", value));
        }}
      >
        {antialiasRendering && (
          <FastTooltip title="Consider disabling antialiasing if you notice degraded rendering performance.">
            {PERFORMANCE_WARNING_ICON}
          </FastTooltip>
        )}
      </SwitchSetting>
      <SwitchSetting
        label={settingLabel("hiDpiRendering")}
        value={hiDpiRendering}
        onChange={(value) => {
          dispatch(updateUserSettingAction("hiDpiRendering", value));
        }}
      >
        {hiDpiRendering && (
          <FastTooltip title="Consider disabling HiDPI rendering if you notice degraded rendering performance.">
            {PERFORMANCE_WARNING_ICON}
          </FastTooltip>
        )}
      </SwitchSetting>
      <SwitchSetting
        label={settingLabel("renderMissingDataBlack")}
        value={renderMissingDataBlack}
        onChange={onChangeRenderMissingDataBlack}
      />
    </>
  );
}
