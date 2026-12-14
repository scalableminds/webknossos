import { sleep } from "libs/utils";
import { DataBucket } from "viewer/model/bucket_data_handling/bucket";
import TemporalBucketManager from "viewer/model/bucket_data_handling/temporal_bucket_manager";
import { beforeEach, describe, expect, it, vi } from "vitest";

// Mock dependencies
vi.mock("viewer/model/sagas/root_saga", () => {
  return {
    default: function* () {
      yield;
    },
  };
});

// Mock libs/request
vi.mock("libs/request");

interface TestContext {
  cube: any;
  manager: TemporalBucketManager;
}

describe("TemporalBucketManager", () => {
  beforeEach<TestContext>(async (context) => {
    const pullQueue = {
      add: vi.fn(),
      pull: vi.fn(),
    };
    const pushQueue = {
      insert: vi.fn(),
      push: vi.fn(),
    };
    const mockedCube = {
      isSegmentation: true,
      pushQueue,
      pullQueue,
      triggerNeededBucketDataChanged: vi.fn(),
      currentBucketPickerTick: 0,
      previousBucketPickerTick: 0,
      onBucketMarkedAsNeeded: vi.fn(),
      getEffectiveBucketVoxelCount: () => 32 ** 3,
      getJournalIfExists: () => null,
    };

    const manager = new TemporalBucketManager(pullQueue as any, pushQueue as any);

    context.cube = mockedCube;
    context.manager = manager;
  });

  // Helper function to fake labeling
  function fakeLabel(bucket: any) {
    // To simulate some labeling on the bucket's data,
    // we simply use the start and end mutation methods
    // without any action in between.
    bucket.startDataMutationForFullBucket();
    bucket.endDataMutationForFullBucket();
  }

  it<TestContext>("should be added when bucket has not been requested", ({ manager, cube }) => {
    const bucket = new DataBucket("uint8", [0, 0, 0, 0], manager, { type: "full" }, cube);

    fakeLabel(bucket);
    expect(manager.getCount()).toBe(1);
  });

  it<TestContext>("should be added when bucket has not been received", ({ manager, cube }) => {
    const bucket = new DataBucket("uint8", [0, 0, 0, 0], manager, { type: "full" }, cube);

    bucket.markAsRequested();
    expect(bucket.needsRequest()).toBe(false);

    fakeLabel(bucket);
    expect(manager.getCount()).toBe(1);
  });

  it<TestContext>("should not be added when bucket has been received", ({ manager, cube }) => {
    const bucket = new DataBucket("uint8", [0, 0, 0, 0], manager, { type: "full" }, cube);
    bucket.markAsRequested();
    bucket.receiveData(new Uint8Array(1 << 15), 0);

    expect(bucket.isLoaded()).toBe(true);

    fakeLabel(bucket);
    expect(manager.getCount()).toBe(0);
  });

  it<TestContext>("should be removed once it is loaded", ({ manager, cube }) => {
    const bucket = new DataBucket("uint8", [0, 0, 0, 0], manager, { type: "full" }, cube);
    fakeLabel(bucket);

    bucket.markAsRequested();
    bucket.receiveData(new Uint8Array(1 << 15), 0);

    expect(manager.getCount()).toBe(0);
  });

  // Helper function to prepare buckets
  function prepareBuckets(manager: TemporalBucketManager, cube: any) {
    // Insert two buckets into manager
    const bucket1 = new DataBucket("uint8", [0, 0, 0, 0], manager, { type: "full" }, cube);
    const bucket2 = new DataBucket("uint8", [1, 0, 0, 0], manager, { type: "full" }, cube);

    for (const bucket of [bucket1, bucket2]) {
      bucket.startDataMutationForFullBucket();
      bucket.endDataMutationForFullBucket();
      bucket.markAsRequested();
    }

    return {
      bucket1,
      bucket2,
    };
  }

  it<TestContext>("Make Loaded Promise should be initially unresolved", async ({
    manager,
    cube,
  }) => {
    prepareBuckets(manager, cube);
    let resolved = false;
    manager.getAllLoadedPromise().then(() => {
      resolved = true;
    });

    expect(resolved).toBe(false);
  });

  it<TestContext>("Make Loaded Promise should be unresolved when only one bucket is loaded", async ({
    manager,
    cube,
  }) => {
    const { bucket1 } = prepareBuckets(manager, cube);
    let resolved = false;
    manager.getAllLoadedPromise().then(() => {
      resolved = true;
    });
    bucket1.receiveData(new Uint8Array(1 << 15), 0);

    expect(resolved).toBe(false);
  });

  it<TestContext>("Make Loaded Promise should be resolved when both buckets are loaded", async ({
    manager,
    cube,
  }) => {
    const { bucket1, bucket2 } = prepareBuckets(manager, cube);
    let resolved = false;
    manager.getAllLoadedPromise().then(() => {
      resolved = true;
    });
    bucket1.receiveData(new Uint8Array(1 << 15), 0);
    bucket2.receiveData(new Uint8Array(1 << 15), 0);

    await sleep(0); // sleep a bit so that the event loop can process the `then` from above
    expect(resolved).toBe(true);
  });
});
