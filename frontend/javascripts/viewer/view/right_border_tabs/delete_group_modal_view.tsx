import { Button, Modal, Typography, theme } from "antd";
import messages from "messages";
import { ModalWidth } from "theme";

type Props = {
  // The number of segments in the group that the active filter of the segment list hides.
  hiddenSegmentCount?: number;
  onJustDeleteGroup: () => void;
  onDeleteGroupAndChildren: () => void;
  onCancel: () => void;
};

export default function DeleteGroupModalView({
  hiddenSegmentCount = 0,
  onJustDeleteGroup,
  onDeleteGroupAndChildren,
  onCancel,
}: Props) {
  const { token } = theme.useToken();
  return (
    <Modal
      open
      title={messages["tracing.group_deletion_message"]}
      onOk={onJustDeleteGroup}
      onCancel={onCancel}
      width={ModalWidth.Medium}
      footer={[
        <Button key="submit-all" danger onClick={onDeleteGroupAndChildren}>
          Remove group including all children
        </Button>,
        <Button key="submit-groups-only" type="primary" onClick={onJustDeleteGroup}>
          Remove group and keep children
        </Button>,
      ]}
    >
      When selecting &quot;Remove group and keep children&quot;, the children will be moved to the
      level of the original group.
      {hiddenSegmentCount > 0 ? (
        <Typography.Paragraph type="warning" style={{ marginTop: token.marginXS, marginBottom: 0 }}>
          This group also contains{" "}
          {hiddenSegmentCount === 1
            ? "1 segment that is hidden by the active filter. "
            : `${hiddenSegmentCount} segments that are hidden by the active filter. `}
          &quot;Remove group including all children&quot; removes{" "}
          {hiddenSegmentCount === 1 ? "it" : "them"}, too.
        </Typography.Paragraph>
      ) : null}
    </Modal>
  );
}
