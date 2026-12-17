import {
  bucketOrigin,
  FakeTracingstore,
  flatIndexInBucket,
  VOLUME_TRACING_ID,
} from "test/helpers/fake_tracingstore";
import type { Vector3 } from "viewer/constants";
import { encodeBucketDiffBase64 } from "viewer/model/volumetracing/core/bucket_diff";
import type { SaveQueueEntry } from "viewer/store";
import { describe, expect, it } from "vitest";

// The fake is used by the live collaboration tests in place of the tracingstore. These tests make
// sure that it behaves as described there.

const BUCKETS_URL = `/data/annotations/${VOLUME_TRACING_ID}/data`;
const OTHER_LAYER_URL = "/data/datasets/color/data";
const voxel: Vector3 = [1, 2, 3];
const otherVoxel: Vector3 = [40, 2, 3]; // In another bucket.

function partialUpdateOf(target: Vector3, segmentId: number) {
  return {
    name: "updateBucketPartial",
    value: {
      actionTracingId: VOLUME_TRACING_ID,
      position: bucketOrigin(target),
      additionalCoordinates: null,
      mag: [1, 1, 1],
      voxelRunsBase64: encodeBucketDiffBase64({
        address: [0, 0, 0, 0, null],
        runs: [{ start: flatIndexInBucket(target), length: 1, value: BigInt(segmentId) }],
      }),
    },
  };
}

function entry(
  version: number,
  actions: Array<{ name: string; value: object }>,
  { transactionId = `transaction-${version}`, groupIndex = 0, groupCount = 1 } = {},
): SaveQueueEntry {
  return {
    version,
    timestamp: 0,
    authorId: "alice",
    actions: actions as SaveQueueEntry["actions"],
    transactionId,
    transactionGroupCount: groupCount,
    transactionGroupIndex: groupIndex,
    stats: null,
    info: "",
  };
}

async function save(server: FakeTracingstore, entries: SaveQueueEntry[]) {
  await server.sendSaveRequestWithToken("", { data: entries });
}

// The segment id at the voxel, as served at the version, or null if the bucket is missing.
async function segmentIdAt(server: FakeTracingstore, target: Vector3, version?: number) {
  const response = await server.getBuckets(BUCKETS_URL, {
    data: [{ position: bucketOrigin(target), mag: [1, 1, 1], version }],
  });
  if (JSON.parse(response.headers["empty-bucket-indices"]).length > 0) return null;
  return new Uint16Array(response.buffer)[flatIndexInBucket(target)];
}

describe("FakeTracingstore", () => {
  it("stores consecutive versions and reports others", async () => {
    const server = new FakeTracingstore(0, []);
    await save(server, [entry(1, [partialUpdateOf(voxel, 5)])]);
    expect(server.inject([partialUpdateOf(voxel, 6)])).toBe(2);
    expect(server.log.map((batch) => batch.version)).toEqual([1, 2]);
    expect(server.errors).toEqual([]);

    await save(server, [entry(4, [partialUpdateOf(voxel, 7)])]);
    expect(server.errors).toEqual(["Received version 4, but the newest version is 2."]);
  });

  it("stores a transaction split into several groups only once its last group arrives", async () => {
    const receivedDataPerSaveRequest: SaveQueueEntry[][] = [];
    const server = new FakeTracingstore(0, receivedDataPerSaveRequest);
    const groupOptions = { transactionId: "split", groupCount: 2 };
    await save(server, [entry(1, [partialUpdateOf(voxel, 5)], { ...groupOptions, groupIndex: 0 })]);
    expect(server.log).toEqual([]);
    expect(await segmentIdAt(server, voxel, 1)).toBe(0);

    await save(server, [
      entry(1, [partialUpdateOf(otherVoxel, 5)], { ...groupOptions, groupIndex: 1 }),
    ]);
    expect(server.log.map((batch) => [batch.version, batch.value.length])).toEqual([[1, 2]]);
    expect(await segmentIdAt(server, voxel, 1)).toBe(5);
    expect(await segmentIdAt(server, otherVoxel, 1)).toBe(5);
    expect(receivedDataPerSaveRequest).toHaveLength(2);
    expect(server.errors).toEqual([]);
  });

  it("serves the update action log in the requested range and order", async () => {
    const server = new FakeTracingstore(0, []);
    for (let segmentId = 1; segmentId <= 3; segmentId++) {
      server.inject([partialUpdateOf(voxel, segmentId)]);
    }
    const versionsOf = (result: Awaited<ReturnType<FakeTracingstore["getUpdateActionLog"]>>) =>
      result.value.map((batch) => batch.version);
    expect(versionsOf(await server.getUpdateActionLog("", "", 2, 3))).toEqual([3, 2]);
    expect(versionsOf(await server.getUpdateActionLog("", "", 1, 2, false, true))).toEqual([1, 2]);
  });

  it("folds the partial updates at the requested version, honoring undo/redo markers", async () => {
    const server = new FakeTracingstore(0, []);
    server.inject([partialUpdateOf(voxel, 5)]); // 1
    server.inject([partialUpdateOf(voxel, 6)]); // 2
    server.inject([
      { name: "invalidateUpdateActionsFromVersion", value: { invalidatedVersion: 2 } },
    ]); // 3
    server.inject([
      { name: "revalidateUpdateActionsFromVersion", value: { revalidatedVersion: 2 } },
    ]); // 4

    expect(await segmentIdAt(server, voxel, 1)).toBe(5);
    expect(await segmentIdAt(server, voxel, 2)).toBe(6);
    expect(await segmentIdAt(server, voxel, 3)).toBe(5);
    expect(await segmentIdAt(server, voxel, 4)).toBe(6);
    // Without a version, the newest one is served.
    expect(await segmentIdAt(server, voxel)).toBe(6);
    expect(server.requestedVersions).toEqual([1, 2, 3, 4, undefined]);
  });

  it("reports unwritten buckets as missing only if asked to", async () => {
    const server = new FakeTracingstore(0, []);
    server.inject([partialUpdateOf(voxel, 5)]);
    expect(await segmentIdAt(server, otherVoxel)).toBe(0);
    const otherLayerResponse = await server.getBuckets(OTHER_LAYER_URL, {
      data: [{ position: [0, 0, 0], mag: [1, 1, 1] }],
    });
    expect(JSON.parse(otherLayerResponse.headers["empty-bucket-indices"])).toEqual([]);

    server.reportsUnwrittenBucketsAsMissing = true;
    expect(await segmentIdAt(server, otherVoxel)).toBeNull();
    expect(await segmentIdAt(server, voxel)).toBe(5);
    const missingOtherLayerResponse = await server.getBuckets(OTHER_LAYER_URL, {
      data: [{ position: [0, 0, 0], mag: [1, 1, 1] }],
    });
    expect(JSON.parse(missingOtherLayerResponse.headers["empty-bucket-indices"])).toEqual([0]);
  });

  it("holds back bucket responses until they are released, with the data of the requested version", async () => {
    const server = new FakeTracingstore(0, []);
    server.inject([partialUpdateOf(voxel, 5)]);
    server.holdBucketResponses();
    let segmentId: number | null | undefined;
    const response = segmentIdAt(server, voxel, 1).then((value) => {
      segmentId = value;
    });
    await expect.poll(() => server.heldResponseCount).toBe(1);
    server.inject([partialUpdateOf(voxel, 6)]);
    expect(segmentId).toBeUndefined();

    server.releaseBucketResponses();
    await response;
    expect(segmentId).toBe(5);
    expect(server.heldResponseCount).toBe(0);
  });

  it("checks that undo/redo markers are sent in requests of their own, and can reject them", async () => {
    const server = new FakeTracingstore(0, []);
    await save(server, [entry(1, [partialUpdateOf(voxel, 5)])]);
    const marker = {
      name: "invalidateUpdateActionsFromVersion",
      value: { actionTracingId: VOLUME_TRACING_ID, invalidatedVersion: 1 },
    };
    await save(server, [entry(2, [marker, partialUpdateOf(voxel, 6)])]);
    expect(server.errors).toEqual(["Markers were sent together with other actions."]);

    server.rejectMarkers = true;
    await expect(save(server, [entry(3, [marker])])).rejects.toMatchObject({ status: 422 });
    expect(server.version).toBe(2);
  });
});
