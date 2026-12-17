import { sleep } from "libs/utils";
import isEqual from "lodash-es/isEqual";
import type { WebknossosTestContext } from "test/helpers/apiHelpers";
import type { APIUpdateActionBatch } from "types/api_types";
import constants, { type Vector3 } from "viewer/constants";
import { saveNowAction } from "viewer/model/actions/save_actions";
import type { ServerUpdateAction } from "viewer/model/sagas/volume/update_actions";
import { applyRun, decodeBucketDiffBase64 } from "viewer/model/volumetracing/core/bucket_diff";
import { Store } from "viewer/singletons";
import type { SaveQueueEntry } from "viewer/store";
import { onTestFinished, vi } from "vitest";

/*
 * A fake tracingstore for live collaboration tests: it stores the saved update groups (checking
 * that versions are consecutive), serves them as the update action log, and answers bucket
 * requests of the volume tracing by folding the partial bucket updates at the requested version,
 * honoring undo/redo markers like the real one (see InvalidationRefoldPlanner). Other users'
 * versions are injected. Layers other than the volume tracing are empty.
 * Like the real one, it stages the groups of a transaction split into several save queue entries
 * until the last one arrives, and stores them only then.
 * Bucket responses can be held back (see holdBucketResponses), and buckets that were never
 * written can be reported as missing (see reportsUnwrittenBucketsAsMissing).
 */

export const BOB = "bob-user-id";
export const VOLUME_TRACING_ID = "volumeTracingId";

export const bucketWidth = constants.BUCKET_WIDTH;
export const flatIndexInBucket = ([x, y, z]: Vector3) =>
  (x % bucketWidth) + (y % bucketWidth) * bucketWidth + (z % bucketWidth) * bucketWidth ** 2;
export const bucketOrigin = (voxel: Vector3): Vector3 =>
  voxel.map((coordinate) => Math.floor(coordinate / bucketWidth) * bucketWidth) as Vector3;

export class FakeTracingstore {
  log: APIUpdateActionBatch[] = [];
  errors: string[] = [];

  constructor(
    public version: number,
    private receivedDataPerSaveRequest: SaveQueueEntry[][],
  ) {}

  // Rejects requests with undo/redo markers, like the real one does for invalid ones.
  rejectMarkers = false;
  // HTTP statuses that the next requests with undo/redo markers fail with, e.g. due to an outage.
  markerRequestFailures: number[] = [];

  // Called (and awaited) before a save request is handled, e.g. to fetch buckets in between.
  beforeSaving: ((entries: SaveQueueEntry[]) => unknown) | null = null;

  // The groups of transactions whose last group didn't arrive yet.
  private stagedGroups: SaveQueueEntry[] = [];

  sendSaveRequestWithToken = async (_url: string, payload: { data: SaveQueueEntry[] }) => {
    this.receivedDataPerSaveRequest.push(payload.data);
    await this.beforeSaving?.(payload.data);
    const isMarker = (action: { name: string }) =>
      action.name === "invalidateUpdateActionsFromVersion" ||
      action.name === "revalidateUpdateActionsFromVersion";
    const markerCount = payload.data.flatMap((entry) => entry.actions).filter(isMarker).length;
    const actionCount = payload.data.flatMap((entry) => entry.actions).length;
    if (markerCount > 0 && markerCount < actionCount) {
      this.errors.push("Markers were sent together with other actions.");
    }
    const failureStatus = markerCount > 0 ? this.markerRequestFailures.shift() : undefined;
    if (failureStatus != null) {
      // Retry right away instead of after the save queue's retry delay.
      setTimeout(() => Store.dispatch(saveNowAction()), 0);
      throw Object.assign(new Error("Save request failed"), { status: failureStatus });
    }
    if (markerCount > 0 && this.rejectMarkers) {
      throw Object.assign(new Error("Unprocessable Entity"), { status: 422 });
    }
    for (const entry of payload.data) {
      if (entry.transactionGroupIndex < entry.transactionGroupCount - 1) {
        this.stagedGroups.push(entry);
        continue;
      }
      const groups = [
        ...this.stagedGroups.filter((group) => group.transactionId === entry.transactionId),
        entry,
      ];
      this.stagedGroups = this.stagedGroups.filter(
        (group) => group.transactionId !== entry.transactionId,
      );
      for (const group of groups) {
        const actions = group.actions.map(
          (action) =>
            ({
              ...action,
              value: { ...action.value, actionTimestamp: 0, actionAuthorId: group.authorId },
            }) as ServerUpdateAction,
        );
        this.append(group.version, actions);
      }
    }
  };

  // Another user saves a version.
  inject(actions: Array<{ name: string; value: object }>, authorId: string = BOB) {
    this.append(
      this.version + 1,
      actions.map(
        (action) =>
          ({
            ...action,
            value: { ...action.value, actionTimestamp: 0, actionAuthorId: authorId },
          }) as unknown as ServerUpdateAction,
      ),
    );
    return this.version;
  }

  private append(version: number, actions: ServerUpdateAction[]) {
    if (version === this.version + 1) {
      this.log.push({ version, value: actions });
      this.version = version;
    } else if (version === this.version && this.log.length > 0) {
      // A transaction split into several save queue entries.
      this.log.at(-1)!.value.push(...actions);
    } else {
      this.errors.push(`Received version ${version}, but the newest version is ${this.version}.`);
    }
  }

  // Called (and awaited) before the update action log is read, e.g. to let another user save in
  // between.
  beforeReadingLog:
    | ((oldestVersion: number | undefined, newestVersion: number | undefined) => unknown)
    | null = null;

  getUpdateActionLog = async (
    _tracingStoreUrl: string,
    _annotationId: string,
    oldestVersion?: number,
    newestVersion?: number,
    _truncate: boolean = false,
    sortAscending: boolean = false,
  ) => {
    await this.beforeReadingLog?.(oldestVersion, newestVersion);
    const batches = this.log.filter(
      ({ version }) =>
        (oldestVersion == null || version >= oldestVersion) &&
        (newestVersion == null || version <= newestVersion),
    );
    return { ok: true as const, value: sortAscending ? batches : batches.toReversed() };
  };

  // The versions whose updateBucketPartial actions are skipped at `version`: those whose last
  // marker up to it is an invalidation.
  private invalidVersionsAt(version: number): Set<number> {
    const lastMarkerInvalidates = new Map<number, boolean>();
    for (const batch of this.log) {
      if (batch.version > version) break;
      for (const action of batch.value) {
        if (action.name === "invalidateUpdateActionsFromVersion") {
          lastMarkerInvalidates.set(action.value.invalidatedVersion, true);
        } else if (action.name === "revalidateUpdateActionsFromVersion") {
          lastMarkerInvalidates.set(action.value.revalidatedVersion, false);
        }
      }
    }
    return new Set(
      [...lastMarkerInvalidates].filter(([, invalidates]) => invalidates).map(([v]) => v),
    );
  }

  // The bucket's content at `version`, or null if no version up to it wrote to the bucket.
  private bucketContent(
    bucketPosition: Vector3,
    mag: Vector3,
    version: number,
  ): Uint16Array | null {
    const data = new Uint16Array(bucketWidth ** 3);
    const invalidVersions = this.invalidVersionsAt(version);
    let isWritten = false;
    for (const batch of this.log) {
      if (batch.version > version) break;
      for (const action of batch.value) {
        if (
          action.name === "updateBucketPartial" &&
          isEqual(action.value.position, bucketPosition) &&
          isEqual(action.value.mag, mag)
        ) {
          isWritten = true;
          if (invalidVersions.has(batch.version)) continue;
          for (const run of decodeBucketDiffBase64(action.value.voxelRunsBase64)) {
            applyRun(data, run);
          }
        }
      }
    }
    return isWritten ? data : null;
  }

  // Whether buckets of the volume tracing that no version wrote to are reported as missing (as
  // the real tracingstore does), instead of being served as data with zeros. Other layers'
  // buckets, including those of the fallback layer, are missing then, too.
  reportsUnwrittenBucketsAsMissing = false;

  private heldResponses: Array<() => void> | null = null;

  // Bucket requests are answered only once releaseBucketResponses is called. The data is the
  // one at the requested version nevertheless, as with a slow response.
  holdBucketResponses() {
    this.heldResponses ??= [];
  }

  get heldResponseCount(): number {
    return this.heldResponses?.length ?? 0;
  }

  // Answers the held requests, and doesn't hold back further ones.
  releaseBucketResponses() {
    const held = this.heldResponses ?? [];
    this.heldResponses = null;
    for (const respond of held) respond();
  }

  requestedVersions: Array<number | undefined> = [];
  // The volume tracing's requested buckets, with the version each was requested at.
  requestedBuckets: Array<{ position: Vector3; mag: Vector3; version: number | undefined }> = [];

  getBuckets = async (
    url: string,
    payload: {
      data: Array<{ position: Vector3; mag: Vector3; version?: number }>;
    },
  ) => {
    await sleep(2);
    const isVolumeTracing = url.includes(VOLUME_TRACING_ID);
    const bytesPerVoxel = isVolumeTracing ? 2 : 1;
    const bucketByteLength = bucketWidth ** 3 * bytesPerVoxel;
    // Missing buckets aren't part of the buffer.
    const missingIndices: number[] = [];
    const sentBuckets: Uint8Array[] = [];
    payload.data.forEach(({ position: bucketPosition, mag, version }, index) => {
      if (!isVolumeTracing) {
        // This includes the fallback layer, which missing buckets are looked up in.
        if (this.reportsUnwrittenBucketsAsMissing) missingIndices.push(index);
        else sentBuckets.push(new Uint8Array(bucketByteLength));
        return;
      }
      this.requestedVersions.push(version);
      this.requestedBuckets.push({ position: bucketPosition, mag, version });
      const content = this.bucketContent(bucketPosition, mag, version ?? this.version);
      if (content == null && this.reportsUnwrittenBucketsAsMissing) {
        missingIndices.push(index);
      } else {
        sentBuckets.push(
          content != null ? new Uint8Array(content.buffer) : new Uint8Array(bucketByteLength),
        );
      }
    });
    if (this.heldResponses != null) {
      await new Promise<void>((resolve) => this.heldResponses?.push(resolve));
    }
    const buffer = new Uint8Array(sentBuckets.length * bucketByteLength);
    for (const [index, bucket] of sentBuckets.entries()) {
      buffer.set(bucket, index * bucketByteLength);
    }
    return {
      buffer: buffer.buffer,
      headers: {
        "empty-bucket-indices": JSON.stringify(missingIndices),
        "failure-bucket-indices": "[]",
        "missing-buckets": "[]",
      },
    };
  };
}

// Lets the fake answer the test context's save, update log and bucket requests, until the test
// finishes. Call it from within a test or a beforeEach hook.
export function installFakeTracingstore(context: WebknossosTestContext): FakeTracingstore {
  const server = new FakeTracingstore(
    Store.getState().annotation.version,
    context.receivedDataPerSaveRequest,
  );
  const request = vi.mocked(context.mocks.Request).sendJSONReceiveArraybufferWithHeaders;
  const previousImplementations = [
    [request, request.getMockImplementation()],
    [
      context.mocks.sendSaveRequestWithToken,
      context.mocks.sendSaveRequestWithToken.getMockImplementation(),
    ],
    [context.mocks.getUpdateActionLog, context.mocks.getUpdateActionLog.getMockImplementation()],
  ] as const;
  onTestFinished(() => {
    server.releaseBucketResponses();
    for (const [mock, implementation] of previousImplementations) {
      if (implementation != null) (mock as any).mockImplementation(implementation);
    }
  });
  vi.mocked(context.mocks.Request).sendJSONReceiveArraybufferWithHeaders.mockImplementation(
    server.getBuckets as any,
  );
  context.mocks.sendSaveRequestWithToken.mockImplementation(server.sendSaveRequestWithToken as any);
  context.mocks.getUpdateActionLog.mockImplementation(server.getUpdateActionLog);
  return server;
}
