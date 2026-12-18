import { Button, Modal, Typography, theme } from "antd";
import messages from "messages";
import { ModalWidth } from "theme";

type Props = {
  // How the items of the list are called, e.g., "segment".
  itemNoun: string;
  // The number of items in the group that the active filter of the list hides.
  hiddenItemCount: number;
  onJustDeleteGroup: () => void;
  onDeleteGroupAndChildren: () => void;
  onCancel: () => void;
};

export default function DeleteGroupModalView({
  itemNoun,
  hiddenItemCount,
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
      {hiddenItemCount > 0 ? (
        <Typography.Paragraph type="warning" style={{ marginTop: token.marginXS, marginBottom: 0 }}>
          This group also contains{" "}
          {hiddenItemCount === 1
            ? `1 ${itemNoun} that is hidden by the active filter. `
            : `${hiddenItemCount} ${itemNoun}s that are hidden by the active filter. `}
          &quot;Remove group including all children&quot; removes{" "}
          {hiddenItemCount === 1 ? "it" : "them"}, too.
        </Typography.Paragraph>
      ) : null}
    </Modal>
  );
}
