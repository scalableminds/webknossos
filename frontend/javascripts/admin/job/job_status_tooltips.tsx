import {
  CheckCircleTwoTone,
  ClockCircleTwoTone,
  CloseCircleTwoTone,
  LoadingOutlined,
  QuestionCircleTwoTone,
} from "@ant-design/icons";
import { ThemeIndependentStatusColor } from "theme";

export const TOOLTIP_MESSAGES_AND_ICONS = {
  UNKNOWN: {
    tooltip:
      "The status information for this job could not be retrieved. Please try again in a few minutes, or contact us if you need assistance.",
    icon: (
      <QuestionCircleTwoTone
        twoToneColor={ThemeIndependentStatusColor.neutral}
        className="icon-margin-right"
      />
    ),
  },
  SUCCESS: {
    tooltip: "This job has successfully been executed.",
    icon: (
      <CheckCircleTwoTone
        twoToneColor={ThemeIndependentStatusColor.success}
        className="icon-margin-right"
      />
    ),
  },
  PENDING: {
    tooltip: "This job will run as soon as a worker becomes available.",
    icon: (
      <ClockCircleTwoTone
        twoToneColor={ThemeIndependentStatusColor.warning}
        className="icon-margin-right"
      />
    ),
  },
  STARTED: {
    tooltip: "This job is currently running.",
    icon: <LoadingOutlined className="icon-margin-right" />,
  },
  FAILURE: {
    tooltip:
      "Something went wrong when executing this job. Feel free to contact us if you need assistance.",
    icon: (
      <CloseCircleTwoTone
        twoToneColor={ThemeIndependentStatusColor.error}
        className="icon-margin-right"
      />
    ),
  },
  CANCELLED: {
    tooltip: "This job was cancelled.",
    icon: (
      <CloseCircleTwoTone
        twoToneColor={ThemeIndependentStatusColor.neutral}
        className="icon-margin-right"
      />
    ),
  },
};
