import type { Segment } from "viewer/store";
import {
  type FilterSortConfig,
  getDefaultFilterSort,
} from "viewer/view/right_border_tabs/shared/filter_sort/list_filter_sort";
import {
  getSegmentGroupId,
  MISSING_GROUP_ID,
} from "viewer/view/right_border_tabs/shared/tree_hierarchy_view_helpers";

function getCustomSegmentName(segment: Segment): string | null {
  return segment.name?.trim() || null;
}

// The "Filter and sort" settings that the segment list offers.
export const SEGMENT_LIST_CONFIG: FilterSortConfig<Segment> = {
  itemNoun: "segment",
  idLabel: "Segment ID",
  builtInFields: ["id", "name", "creationTime", "groupId"],
  quickFilters: [
    {
      id: "visible",
      label: "Visible",
      // "Visible" could also be read as "shown in this list".
      tooltip:
        "Only list segments whose checkbox is checked, i.e., that are shown in the viewports.",
    },
    { id: "meshLoaded", label: "Mesh loaded" },
    { id: "named", label: "Named" },
    { id: "hasMetadata", label: "Has metadata" },
    { id: "notInGroup", label: "Not in a group" },
  ],
  defaultSort: { field: { kind: "builtin", field: "id" }, direction: "asc" },
  getFieldValue: (segment, field) => {
    switch (field) {
      case "id":
        return segment.id;
      case "name":
        return getCustomSegmentName(segment);
      case "creationTime":
        return segment.creationTime ?? null;
      case "groupId":
        return getSegmentGroupId(segment);
      case "nodeCount":
        return null;
    }
  },
  getMetadata: (segment) => segment.metadata,
  matchesQuickFilter: (segment, quickFilter, { meshes }) => {
    switch (quickFilter) {
      case "visible":
        return segment.isVisible;
      case "meshLoaded": {
        const mesh = meshes?.[segment.id.toString()];
        return mesh != null && !mesh.isLoading;
      }
      case "named":
        return getCustomSegmentName(segment) != null;
      case "hasMetadata":
        return segment.metadata.length > 0;
      case "notInGroup":
        return getSegmentGroupId(segment) === MISSING_GROUP_ID;
      case "agglomerate":
        return false;
    }
  },
};

export const DEFAULT_SEGMENT_LIST_FILTER_SORT = getDefaultFilterSort(SEGMENT_LIST_CONFIG);
