import { UserAddOutlined } from "@ant-design/icons";
import { Button, Space } from "antd";
import { AsyncButton } from "components/async_clickables";
import { DashboardToolbar } from "dashboard/dashboard_tabs";

export function TaskListTopBar({
  confirmGetNewTask,
  isAdminView,
  toggleShowFinished,
  showFinishedTasks,
}: {
  confirmGetNewTask: () => Promise<void>;
  isAdminView: boolean;
  toggleShowFinished: () => void;
  showFinishedTasks: boolean;
}) {
  const content = (
    <Space wrap>
      <AsyncButton
        type="primary"
        icon={<UserAddOutlined />}
        onClick={confirmGetNewTask}
        disabled={isAdminView}
      >
        Get a New Task
      </AsyncButton>
      <Button onClick={toggleShowFinished}>
        Show {showFinishedTasks ? "Unfinished" : "Finished"} Tasks Only
      </Button>
    </Space>
  );

  return <DashboardToolbar>{content}</DashboardToolbar>;
}
