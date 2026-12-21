import { CaretDownOutlined, CaretRightOutlined } from "@ant-design/icons";
import { Avatar, List } from "antd";
import FormattedDate from "components/formatted_date";
import max from "lodash-es/max";
import type { APIUpdateActionBatch } from "types/api_types";
import VersionEntry from "viewer/view/version_restore_view/version_entry";

type Props = {
  batches: APIUpdateActionBatch[];
  initialAllowUpdate: boolean;
  newestVersion: number;
  activeVersion: number;
  // The expansion state is controlled by the parent so that it survives the
  // virtualized list unmounting off-screen groups.
  expanded: boolean;
  onSetExpanded: (expanded: boolean) => void;
  onRestoreVersion: (arg0: number) => Promise<void>;
  onPreviewVersion: (arg0: number) => Promise<void>;
};

function GroupHeader({
  toggleExpand,
  expanded,
  batches,
}: {
  toggleExpand: () => void;
  expanded: boolean;
  batches: APIUpdateActionBatch[];
}) {
  const lastTimestamp = max(batches[0].value.map((action) => action.value.actionTimestamp)) || 0;
  const lastVersion = batches.at(-1)?.version || 0;
  return (
    <List.Item
      style={{
        cursor: "pointer",
      }}
      className="version-entry version-entry-header"
      onClick={toggleExpand}
    >
      <List.Item.Meta
        title={
          <>
            {lastVersion} to {batches[0].version} (
            <FormattedDate timestamp={lastTimestamp} format="HH:mm" />)
          </>
        }
        avatar={
          <Avatar size="small" icon={expanded ? <CaretDownOutlined /> : <CaretRightOutlined />} />
        }
      />
    </List.Item>
  );
}
// Returns whether the given group contains the active version. Used by the
// parent to decide the default expansion state for a group.
export function isActiveVersionInGroup(
  batches: APIUpdateActionBatch[],
  activeVersion: number,
): boolean {
  const newestBatch = batches.at(0);
  const oldestBatch = batches.at(-1);
  return (
    newestBatch != null &&
    oldestBatch != null &&
    oldestBatch.version <= activeVersion &&
    activeVersion <= newestBatch.version
  );
}

export default function VersionEntryGroup({
  batches,
  initialAllowUpdate,
  newestVersion,
  activeVersion,
  expanded,
  onSetExpanded,
  onRestoreVersion,
  onPreviewVersion,
}: Props) {
  const containsMultipleBatches = batches.length > 1;
  return (
    <>
      {containsMultipleBatches ? (
        <GroupHeader
          toggleExpand={() => onSetExpanded(!expanded)}
          expanded={expanded}
          batches={batches}
        />
      ) : null}
      {expanded || !containsMultipleBatches
        ? batches.map((batch) => (
            <VersionEntry
              initialAllowUpdate={initialAllowUpdate}
              isIndented={containsMultipleBatches}
              actions={batch.value}
              version={batch.version}
              isNewest={batch.version === newestVersion}
              isActive={batch.version === activeVersion}
              onRestoreVersion={onRestoreVersion}
              onPreviewVersion={onPreviewVersion}
              key={batch.version}
            />
          ))
        : null}
    </>
  );
}
