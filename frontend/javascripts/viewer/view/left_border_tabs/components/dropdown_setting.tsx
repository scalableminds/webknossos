import { Col, Row, Select } from "antd";
import FastTooltip from "components/fast_tooltip";
import {
  ROW_GUTTER,
  SETTING_LEFT_SPAN,
  SETTING_RIGHT_SPAN,
} from "viewer/view/left_border_tabs/components/setting_input_helper";

type DropdownSettingProps<T extends number | string> = {
  onChange: (value: T) => void;
  label: React.ReactNode;
  value: T;
  options: ReadonlyArray<{ value: T; label: string }>;
  disabled?: boolean;
  disabledReason?: string | null;
};

export function DropdownSetting<T extends number | string>(props: DropdownSettingProps<T>) {
  const { onChange, label, value, options, disabled, disabledReason } = props;
  return (
    <Row align="top" gutter={ROW_GUTTER} style={{ marginBottom: "var(--ant-margin-sm)" }}>
      <Col span={SETTING_LEFT_SPAN}>
        <label className="setting-label">{label}</label>
      </Col>
      <Col span={SETTING_RIGHT_SPAN}>
        <FastTooltip title={disabledReason}>
          <Select<T>
            onChange={onChange}
            value={value}
            size="small"
            popupMatchSelectWidth={false}
            // antd expects a mutable array.
            options={[...options]}
            disabled={disabled}
          />
        </FastTooltip>
      </Col>
    </Row>
  );
}
