import { setupWebknossosForTesting, type WebknossosTestContext } from "test/helpers/apiHelpers";
import { updateSegmentAction } from "viewer/model/actions/volumetracing_actions";
import { hasRootSagaCrashed } from "viewer/model/sagas/root_saga";
import Store, { type Segment, type VolumeTracing } from "viewer/store";
import { adoptSegmentItemsFromServer } from "viewer/view/right_border_tabs/skeleton_tab/import_tracing_files";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

function makeSegment(id: bigint, props: Partial<Segment> = {}): Segment {
  return {
    id,
    name: null,
    anchorPosition: null,
    additionalCoordinates: null,
    creationTime: 1,
    color: null,
    groupId: null,
    isVisible: true,
    metadata: [],
    ...props,
  };
}

function getVolumeTracing(): VolumeTracing {
  return Store.getState().annotation.volumes[0];
}

// After importing volume data, the server has merged the imported segment items. The frontend
// adopts that state, which must neither be dropped by the rebase edit guard (which is active
// while forwarding) nor be sent back to the server.
describe("adoptSegmentItemsFromServer", () => {
  beforeEach<WebknossosTestContext>(async (context) => {
    await setupWebknossosForTesting(context, "volume");
  });

  afterEach<WebknossosTestContext>(async (context) => {
    expect(hasRootSagaCrashed()).toBe(false);
    context.tearDownPullQueues();
  });

  it<WebknossosTestContext>("updates segments, segment groups and largest segment id without queueing update actions", async ({
    api,
  }) => {
    const localTracing = getVolumeTracing();
    const importedGroup = { name: "imported", groupId: 1000, isExpanded: true, children: [] };
    const serverTracing: VolumeTracing = {
      ...localTracing,
      segments: localTracing.segments
        .set(4242n, makeSegment(4242n, { name: "imported segment", groupId: 1000 }))
        .set(4243n, makeSegment(4243n, { metadata: [{ key: "note", stringValue: "x" }] })),
      segmentGroups: [...localTracing.segmentGroups, importedGroup],
      largestSegmentId: 5000n,
    };

    adoptSegmentItemsFromServer([localTracing], [serverTracing]);

    const tracing = getVolumeTracing();
    expect(tracing.segments.getNullable(4242n)).toMatchObject({
      name: "imported segment",
      groupId: 1000,
    });
    expect(tracing.segments.getNullable(4243n)?.metadata).toEqual([
      { key: "note", stringValue: "x" },
    ]);
    expect(tracing.segmentGroups.map((group) => group.groupId)).toContain(1000);
    expect(tracing.largestSegmentId).toBe(5000n);
    // The adopted state is the new baseline for rebasing.
    const rebaseVolumes = Store.getState().save.rebaseRelevantServerAnnotationState.volumes;
    expect(rebaseVolumes[0].segments.has(4242n)).toBe(true);

    // The adopted state already exists on the server, so nothing must be sent back.
    await api.tracing.save();
    expect(Store.getState().save.queue).toEqual([]);
    expect(getVolumeTracing().segments.has(4242n)).toBe(true);
  });

  it<WebknossosTestContext>("adopts volumeBucketDataHasChanged without queueing update actions", async ({
    api,
  }) => {
    // The import writes buckets on the server, which therefore sets the flag.
    const tracingBeforeImport = { ...getVolumeTracing(), volumeBucketDataHasChanged: false };
    const serverTracing: VolumeTracing = {
      ...tracingBeforeImport,
      volumeBucketDataHasChanged: true,
    };
    expect(getVolumeTracing().volumeBucketDataHasChanged).not.toBe(true);

    adoptSegmentItemsFromServer([tracingBeforeImport], [serverTracing]);

    expect(getVolumeTracing().volumeBucketDataHasChanged).toBe(true);
    // The server already knows the flag, so nothing must be sent back.
    await api.tracing.save();
    expect(Store.getState().save.queue).toEqual([]);
  });

  it<WebknossosTestContext>("keeps local segment edits that were made during the import", async () => {
    const tracingBeforeImport = getVolumeTracing();
    const serverTracing: VolumeTracing = {
      ...tracingBeforeImport,
      segments: tracingBeforeImport.segments.set(4242n, makeSegment(4242n, { name: "imported" })),
    };
    // The user creates a segment while the volume data is being uploaded.
    Store.dispatch(
      updateSegmentAction(
        7000n,
        makeSegment(7000n, { name: "local" }),
        tracingBeforeImport.tracingId,
      ),
    );

    adoptSegmentItemsFromServer([tracingBeforeImport], [serverTracing]);

    const tracing = getVolumeTracing();
    expect(tracing.segments.getNullable(4242n)?.name).toBe("imported");
    expect(tracing.segments.getNullable(7000n)?.name).toBe("local");
  });

  it<WebknossosTestContext>("keeps the groups of segments in several new groups", async () => {
    // Regression test: the segments were adopted before their groups. Creating the first group
    // then moved the segments of the other, not yet created groups to the root group.
    const tracingBeforeImport = getVolumeTracing();
    const newGroups = [1001, 1002, 1003].map((groupId) => ({
      name: `group ${groupId}`,
      groupId,
      isExpanded: true,
      children: [],
    }));
    const serverTracing: VolumeTracing = {
      ...tracingBeforeImport,
      segments: tracingBeforeImport.segments
        .set(5001n, makeSegment(5001n, { groupId: 1001 }))
        .set(5002n, makeSegment(5002n, { groupId: 1002 }))
        .set(5003n, makeSegment(5003n, { groupId: 1003 })),
      segmentGroups: [...tracingBeforeImport.segmentGroups, ...newGroups],
    };

    adoptSegmentItemsFromServer([tracingBeforeImport], [serverTracing]);

    const tracing = getVolumeTracing();
    expect(tracing.segments.getNullable(5001n)?.groupId).toBe(1001);
    expect(tracing.segments.getNullable(5002n)?.groupId).toBe(1002);
    expect(tracing.segments.getNullable(5003n)?.groupId).toBe(1003);
  });
});
