import DiffableMap from "libs/diffable_map";
import { AnnotationLayerEnum } from "types/api_types";
import { type ParsedNmlVolume, parseNml } from "viewer/model/helpers/nml_helpers";
import {
  assignVolumesToLayers,
  countSegmentGroups,
  getSegmentItemsImportActions,
  mergeTwoSegments,
  VolumeLayerAssignmentError,
  wrapSegmentItemsInNewGroup,
} from "viewer/model/helpers/segment_import_helpers";
import type { Segment, StoreAnnotation, VolumeTracing } from "viewer/store";
import { describe, expect, it } from "vitest";

const nmlWithSegments = `<things>
  <parameters><experiment name="ds" /></parameters>
  <thing id="1" name="tree" color.r="1" color.g="0" color.b="0" color.a="1"><nodes><node id="1" x="0" y="0" z="0" /></nodes><edges /></thing>
  <groups />
  <volume id="0" name="Volume" location="data_Volume.zip" fallbackLayer="segmentation">
    <segments>
      <segment id="18446744073709551615" name="large" created="1000" anchorPositionX="1" anchorPositionY="2" anchorPositionZ="3" color.r="0.5" color.g="0.25" color.b="1" color.a="1" groupId="4">
        <metadata>
          <metadataEntry key="note" stringValue="hello" />
        </metadata>
      </segment>
      <segment id="2" groupId="99" />
    </segments>
    <groups>
      <group name="outer" id="3">
        <group name="inner" id="4" />
      </group>
    </groups>
  </volume>
</things>`;

function makeSegment(id: bigint, props: Partial<Segment> = {}): Segment {
  return {
    id,
    name: null,
    anchorPosition: null,
    additionalCoordinates: null,
    creationTime: null,
    color: null,
    groupId: null,
    isVisible: true,
    metadata: [],
    ...props,
  };
}

function makeVolumeTracing(tracingId: string, segments: Segment[] = []): VolumeTracing {
  return {
    tracingId,
    segments: new DiffableMap(segments.map((s) => [s.id, s])),
    segmentGroups: [{ name: "existing", groupId: 1, isExpanded: true, children: [] }],
    largestSegmentId: 10n,
  } as unknown as VolumeTracing;
}

function makeVolume(props: Partial<ParsedNmlVolume> = {}): ParsedNmlVolume {
  return {
    name: null,
    dataZipLocation: null,
    editedMappingEdgesLocation: null,
    segments: [],
    segmentGroups: [],
    ...props,
  };
}

describe("NML segment import", () => {
  it("parseNml should parse segments and segment groups of volumes", async () => {
    const { volumes, trees } = await parseNml(nmlWithSegments);
    expect(trees.size()).toBe(1);
    expect(volumes).toHaveLength(1);
    const [volume] = volumes;
    expect(volume.name).toBe("Volume");
    expect(volume.dataZipLocation).toBe("data_Volume.zip");
    expect(volume.editedMappingEdgesLocation).toBeNull();
    expect(volume.segmentGroups).toEqual([
      {
        name: "outer",
        groupId: 3,
        isExpanded: true,
        children: [{ name: "inner", groupId: 4, isExpanded: true, children: [] }],
      },
    ]);
    expect(volume.segments).toEqual([
      makeSegment(18446744073709551615n, {
        name: "large",
        creationTime: 1000,
        anchorPosition: [1, 2, 3],
        additionalCoordinates: [],
        color: [0.5, 0.25, 1],
        groupId: 4,
        metadata: [{ key: "note", stringValue: "hello" }],
      }),
      // The group 99 does not exist, so the segment is moved to the root group.
      makeSegment(2n, { name: null }),
    ]);
  });

  it("parseNml should parse the edited mapping edges location of proofreading volumes", async () => {
    const { volumes } = await parseNml(
      `<things><parameters><experiment name="ds" /></parameters><volume id="0" name="Volume" editedMappingEdgesLocation="Volume_edges.zip" /></things>`,
    );
    expect(volumes[0]).toMatchObject({
      dataZipLocation: null,
      editedMappingEdgesLocation: "Volume_edges.zip",
    });
  });

  it("mergeTwoSegments should let the existing segment win and fill missing values", () => {
    const existing = makeSegment(5n, {
      name: "existing",
      creationTime: 200,
      metadata: [{ key: "a", stringValue: "existing" }],
    });
    const added = makeSegment(5n, {
      name: "added",
      anchorPosition: [1, 2, 3],
      creationTime: 100,
      color: [1, 0, 0],
      groupId: 7,
      metadata: [
        { key: "a", stringValue: "added" },
        { key: "b", stringValue: "added" },
      ],
    });
    expect(mergeTwoSegments(existing, added)).toEqual(
      makeSegment(5n, {
        name: "existing",
        anchorPosition: [1, 2, 3],
        creationTime: 100,
        color: [1, 0, 0],
        groupId: 7,
        metadata: [
          { key: "a", stringValue: "existing" },
          { key: "b", stringValue: "added" },
        ],
      }),
    );
  });

  it("getSegmentItemsImportActions should use the reserved group ids and merge existing segments", () => {
    const volumeTracing = makeVolumeTracing("volume", [makeSegment(1n, { name: "existing" })]);
    const volume = makeVolume({
      segments: [
        makeSegment(1n, { name: "imported", color: [1, 0, 0], groupId: 1 }),
        makeSegment(2n, { groupId: 1 }),
      ],
      segmentGroups: [{ name: "imported group", groupId: 1, isExpanded: true, children: [] }],
    });
    // The reserved id doesn't follow the largest local group id (1), e.g. because another user
    // reserved ids in between.
    const actions = getSegmentItemsImportActions(volumeTracing, volume, [17]);
    expect(actions.map((a) => a.type)).toEqual([
      "SET_SEGMENT_GROUPS",
      "UPDATE_SEGMENT",
      "UPDATE_SEGMENT",
    ]);
    const [setGroups, updateFirst, updateSecond] = actions as any[];
    expect(setGroups.segmentGroups.map((g: any) => [g.name, g.groupId])).toEqual([
      ["existing", 1],
      ["imported group", 17],
    ]);
    // The existing name wins, the missing color and group are filled in.
    expect(updateFirst.segment).toMatchObject({ id: 1n, name: "existing", color: [1, 0, 0] });
    expect(updateFirst.segment.groupId).toBe(17);
    expect(updateSecond.segment).toMatchObject({ id: 2n, groupId: 17 });
  });

  it("countSegmentGroups should count nested groups", () => {
    const volume = makeVolume({
      segmentGroups: [
        {
          name: "outer",
          groupId: 3,
          isExpanded: true,
          children: [{ name: "inner", groupId: 4, isExpanded: true, children: [] }],
        },
      ],
    });
    expect(countSegmentGroups(volume)).toBe(2);
    expect(() => getSegmentItemsImportActions(makeVolumeTracing("volume"), volume, [10])).toThrow();
  });

  it("wrapSegmentItemsInNewGroup should move ungrouped segments into the new group", () => {
    const wrapped = wrapSegmentItemsInNewGroup(
      makeVolume({
        segments: [makeSegment(1n), makeSegment(2n, { groupId: 3 })],
        segmentGroups: [{ name: "g", groupId: 3, isExpanded: true, children: [] }],
      }),
      "file",
    );
    expect(wrapped.segmentGroups).toHaveLength(1);
    expect(wrapped.segmentGroups[0]).toMatchObject({ name: "file", groupId: 4 });
    expect(wrapped.segments.map((s) => s.groupId)).toEqual([4, 3]);
  });

  describe("assignVolumesToLayers", () => {
    const tracingA = makeVolumeTracing("tracingA");
    const tracingB = makeVolumeTracing("tracingB");
    const annotation = {
      volumes: [tracingA, tracingB],
      annotationLayers: [
        { name: "A", tracingId: "tracingA", typ: AnnotationLayerEnum.Volume, stats: {} },
        { name: "B", tracingId: "tracingB", typ: AnnotationLayerEnum.Volume, stats: {} },
      ],
    } as unknown as StoreAnnotation;

    it("should use the active layer for a single volume", () => {
      const volume = makeVolume({ name: "does not matter" });
      expect(assignVolumesToLayers([volume], 1, annotation, tracingB)).toEqual([
        { volume, volumeTracing: tracingB },
      ]);
    });

    it("should match multiple volumes by name", () => {
      const volumeA = makeVolume({ name: "A" });
      const volumeB = makeVolume({ name: "B" });
      expect(assignVolumesToLayers([volumeB, volumeA], 2, annotation, tracingA)).toEqual([
        { volume: volumeB, volumeTracing: tracingB },
        { volume: volumeA, volumeTracing: tracingA },
      ]);
    });

    it("should match the only volume to import by name if the file contains multiple volumes", () => {
      // E.g., only volume B of a file with the volumes A and B has a segment list.
      const volumeB = makeVolume({ name: "B" });
      expect(assignVolumesToLayers([volumeB], 2, annotation, tracingA)).toEqual([
        { volume: volumeB, volumeTracing: tracingB },
      ]);
    });

    it("should fail if one of multiple volumes cannot be matched", () => {
      expect(() =>
        assignVolumesToLayers(
          [makeVolume({ name: "A" }), makeVolume({ name: "C" })],
          2,
          annotation,
          tracingA,
        ),
      ).toThrow(VolumeLayerAssignmentError);
    });

    it("should fail if there is no active volume layer for a single volume", () => {
      expect(() => assignVolumesToLayers([makeVolume()], 1, annotation, null)).toThrow(
        VolumeLayerAssignmentError,
      );
    });
  });
});
