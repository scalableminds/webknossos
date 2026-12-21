import { UploadOutlined } from "@ant-design/icons";
import { Button, Input, Space } from "antd";
import type { SearchProps } from "antd/es/input";
import { DashboardToolbar } from "dashboard/dashboard_tabs";
import { isPrimaryPointerFine } from "libs/utils";
import { useDispatch } from "react-redux";
import { setDropzoneModalVisibilityAction } from "viewer/model/actions/ui_actions";

const { Search } = Input;

export function DashboardTopBar({
  isAdminView,
  handleOnSearch,
  handleSearchChanged,
  searchQuery,
  shouldShowArchivedAnnotations,
  archiveAll,
}: {
  isAdminView: boolean;
  handleOnSearch: SearchProps["onSearch"];
  handleSearchChanged: (event: React.ChangeEvent<HTMLInputElement>) => void;
  searchQuery: string;
  shouldShowArchivedAnnotations: boolean;
  archiveAll: () => void;
}) {
  const dispatch = useDispatch();

  const search = (
    <Search
      // Autofocusing on touch devices would pop up the on-screen keyboard.
      autoFocus={isPrimaryPointerFine()}
      style={{
        width: 200,
      }}
      onSearch={handleOnSearch}
      onChange={handleSearchChanged}
      value={searchQuery}
    />
  );

  const content = isAdminView ? (
    search
  ) : (
    <Space wrap>
      <Button
        icon={<UploadOutlined />}
        onClick={() => dispatch(setDropzoneModalVisibilityAction(true))}
      >
        Upload Annotation(s)
      </Button>
      {!shouldShowArchivedAnnotations ? <Button onClick={archiveAll}>Archive All</Button> : null}
      {search}
    </Space>
  );

  return <DashboardToolbar>{content}</DashboardToolbar>;
}
