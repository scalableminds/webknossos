import FastTooltip from "components/fast_tooltip";
import { useWkSelector } from "libs/react_hooks";
import { settings, settingsTooltips } from "messages";
import type { ComponentProps, ReactNode } from "react";
import { useDispatch } from "react-redux";
import { userSettings } from "types/schemas/user_settings.schema";
import defaultState from "viewer/default_state";
import { updateUserSettingAction } from "viewer/model/actions/settings_actions";
import type { UserConfiguration } from "viewer/store";
import NumberSliderSetting from "./number_slider_setting";
import SwitchSetting from "./switch_setting";

export function settingLabel(name: keyof typeof settings, label = settings[name]) {
  return <FastTooltip title={settingsTooltips[name]}>{label}</FastTooltip>;
}

type KeysOfType<T, Value> = {
  [K in keyof T]-?: T[K] extends Value ? K : never;
}[keyof T];

type SliderProps = {
  name: KeysOfType<UserConfiguration, number> &
    KeysOfType<typeof userSettings, { minimum: number; maximum: number }>;
  step?: number;
  label?: ReactNode;
};

export function UserNumberSetting({ name, step, label = settingLabel(name) }: SliderProps) {
  const dispatch = useDispatch();
  const value = useWkSelector((state) => state.userConfiguration[name]);
  const { minimum, maximum } = userSettings[name];
  return (
    <NumberSliderSetting
      label={label}
      min={minimum}
      max={maximum}
      step={step}
      value={value}
      onChange={(next) => dispatch(updateUserSettingAction(name, next))}
      defaultValue={defaultState.userConfiguration[name]}
    />
  );
}

type SwitchProps = Omit<ComponentProps<typeof SwitchSetting>, "value" | "onChange" | "label"> & {
  name: KeysOfType<UserConfiguration, boolean>;
  label?: ReactNode;
};

export function UserSwitch({ name, label = settingLabel(name), ...props }: SwitchProps) {
  const dispatch = useDispatch();
  const value = useWkSelector((state) => state.userConfiguration[name]);
  return (
    <SwitchSetting
      {...props}
      label={label}
      value={value}
      onChange={(next) => {
        dispatch(updateUserSettingAction(name, next));
      }}
    />
  );
}
