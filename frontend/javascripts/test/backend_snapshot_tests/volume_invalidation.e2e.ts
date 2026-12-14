// biome-ignore assist/source/organizeImports: test setup and mocking needs to be loaded first
import { resetDatabase, setUserAuthToken, tokenUserA } from "test/e2e_setup";
import { createExplorational, doWithToken, sendSaveRequestWithToken } from "admin/rest_api";
import Request from "libs/request";
import type { APIAnnotation } from "types/api_types";
import { addVersionNumbers } from "viewer/model/sagas/saving/save_queue_draining_saga";
import {
  invalidateUpdateActionsFromVersion,
  revalidateUpdateActionsFromVersion,
  updateBucketPartial,
} from "viewer/model/sagas/volume/update_actions";
import type { UpdateAction } from "viewer/model/sagas/volume/update_actions";
import { encodeBucketDiffBase64 } from "viewer/model/volumetracing/core/bucket_diff";
import type { SaveQueueEntry } from "viewer/store";
import { beforeAll, describe, expect, it } from "vitest";
import { createSaveQueueFromUpdateActions } from "../helpers/saveHelpers";

const datasetId = "59e9cfbdba632ac2ab8b23b3";
const bucketVoxelCount = 32 ** 3;

// The tests undo or redo a version that has later versions on top of it (e.g., undo v1 while
// v2 is kept). A single user only undoes their topmost version, but in live collaboration each
// user undoes their own versions: user A paints v1, user B paints v2, and then A undoes v1. The
// backend has to keep B's v2 in that case, which is what these tests check. All versions are
// saved by one user here: the backend keeps later versions the same way, no matter who saved
// them.
describe("Volume update invalidation (E2E)", () => {
  beforeAll(async () => {
    resetDatabase();
    setUserAuthToken(tokenUserA);
  });

  function stroke(
    tracingId: string,
    start: number,
    length: number,
    segmentId: number,
    mag: [number, number, number] = [1, 1, 1],
  ): UpdateAction {
    const runsBase64 = encodeBucketDiffBase64({
      address: [0, 0, 0, 0, null],
      runs: [{ start, length, value: BigInt(segmentId) }],
    });
    return updateBucketPartial(
      { position: [0, 0, 0], mag, cubeSize: 32, additionalCoordinates: null },
      runsBase64,
      tracingId,
    ) as unknown as UpdateAction;
  }

  function invalidate(tracingId: string, invalidatedVersion: number) {
    return invalidateUpdateActionsFromVersion(invalidatedVersion, tracingId);
  }

  function revalidate(tracingId: string, revalidatedVersion: number) {
    return revalidateUpdateActionsFromVersion(revalidatedVersion, tracingId);
  }

  async function save(
    annotation: APIAnnotation,
    actionGroups: UpdateAction[][],
    previousVersion: number,
  ) {
    const [queue]: [SaveQueueEntry[], number] = addVersionNumbers(
      createSaveQueueFromUpdateActions(actionGroups, Date.now(), null, true),
      previousVersion,
    );
    return sendSaveRequestWithToken(
      `${annotation.tracingStore.url}/tracings/annotation/${annotation.id}/update?token=`,
      { method: "POST", data: queue, compress: false },
    );
  }

  async function readBucket(
    annotation: APIAnnotation,
    tracingId: string,
    version: number,
    mag: [number, number, number] = [1, 1, 1],
  ): Promise<number[]> {
    const buffer: ArrayBuffer = await doWithToken((token) =>
      Request.sendJSONReceiveArraybuffer(
        `${annotation.tracingStore.url}/tracings/volume/${tracingId}/data?annotationId=${annotation.id}&token=${token}`,
        { data: [{ position: [0, 0, 0], mag, cubeSize: 32, fourBit: false, version }] },
      ),
    );
    const bytesPerVoxel = buffer.byteLength / bucketVoxelCount;
    const view = new DataView(buffer);
    return Array.from({ length: 20 }, (_, i) => view.getUint8(i * bytesPerVoxel));
  }

  it("undoes one version, keeps later overlapping edits, and keeps history truthful", async () => {
    const annotation = await createExplorational(datasetId, "volume", false, null);
    const tracingId = annotation.annotationLayers[0].tracingId;

    // v1: segment 6 on voxels [0, 10) at mags 1 and 2. v2: segment 7 on [5, 15). v3: undo v1.
    await save(
      annotation,
      [
        [stroke(tracingId, 0, 10, 6), stroke(tracingId, 0, 10, 6, [2, 2, 2])],
        [stroke(tracingId, 5, 10, 7)],
        [invalidate(tracingId, 1)],
      ],
      0,
    );

    const withV1 = [...Array(5).fill(6), ...Array(10).fill(7), ...Array(5).fill(0)];
    const withoutV1 = [...Array(5).fill(0), ...Array(10).fill(7), ...Array(5).fill(0)];
    expect(await readBucket(annotation, tracingId, 2)).toEqual(withV1);
    expect(await readBucket(annotation, tracingId, 3)).toEqual(withoutV1);
    expect(await readBucket(annotation, tracingId, 3, [2, 2, 2])).toEqual(Array(20).fill(0));
    // Reading the history again after the undo still shows v1.
    expect(await readBucket(annotation, tracingId, 2)).toEqual(withV1);
    expect(await readBucket(annotation, tracingId, 2, [2, 2, 2])).toEqual([
      ...Array(10).fill(6),
      ...Array(10).fill(0),
    ]);

    // v4 paints on top, v5 undoes v2 (so the bucket must be re-folded across the invalidation marker at v3).
    await save(annotation, [[stroke(tracingId, 12, 4, 8)], [invalidate(tracingId, 2)]], 3);
    expect(await readBucket(annotation, tracingId, 5)).toEqual([
      ...Array(12).fill(0),
      ...Array(4).fill(8),
      ...Array(4).fill(0),
    ]);
  });

  it("redoes an undone version, keeping later edits, also with several markers in one batch", async () => {
    const annotation = await createExplorational(datasetId, "volume", false, null);
    const tracingId = annotation.annotationLayers[0].tracingId;

    // v1: segment 6 on [0, 10) at mags 1 and 2. v2: segment 7 on [5, 15). v3: undo v1. v4: redo v1.
    // v5: segment 8 on [12, 16). v6: undo v1 again. All in one request, so that they are
    // materialized together.
    await save(
      annotation,
      [
        [stroke(tracingId, 0, 10, 6), stroke(tracingId, 0, 10, 6, [2, 2, 2])],
        [stroke(tracingId, 5, 10, 7)],
        [invalidate(tracingId, 1)],
        [revalidate(tracingId, 1)],
        [stroke(tracingId, 12, 4, 8)],
        [invalidate(tracingId, 1)],
      ],
      0,
    );

    expect(await readBucket(annotation, tracingId, 6)).toEqual([
      ...Array(5).fill(0),
      ...Array(7).fill(7),
      ...Array(4).fill(8),
      ...Array(4).fill(0),
    ]);
    expect(await readBucket(annotation, tracingId, 6, [2, 2, 2])).toEqual(Array(20).fill(0));
    expect(await readBucket(annotation, tracingId, 5)).toEqual([
      ...Array(5).fill(6),
      ...Array(7).fill(7),
      ...Array(4).fill(8),
      ...Array(4).fill(0),
    ]);
    expect(await readBucket(annotation, tracingId, 4)).toEqual([
      ...Array(5).fill(6),
      ...Array(10).fill(7),
      ...Array(5).fill(0),
    ]);
    expect(await readBucket(annotation, tracingId, 4, [2, 2, 2])).toEqual([
      ...Array(10).fill(6),
      ...Array(10).fill(0),
    ]);
    expect(await readBucket(annotation, tracingId, 3)).toEqual([
      ...Array(5).fill(0),
      ...Array(10).fill(7),
      ...Array(5).fill(0),
    ]);

    // Redo it in a separate request.
    await save(annotation, [[revalidate(tracingId, 1)]], 6);
    expect(await readBucket(annotation, tracingId, 7)).toEqual(
      await readBucket(annotation, tracingId, 5),
    );

    // Revalidating a version that is valid is rejected.
    await expect(save(annotation, [[revalidate(tracingId, 1)]], 7)).rejects.toMatchObject({
      status: 422,
    });
    await expect(save(annotation, [[revalidate(tracingId, 5)]], 7)).rejects.toMatchObject({
      status: 422,
    });
  });

  it("rejects invalid invalidations", async () => {
    const annotation = await createExplorational(datasetId, "volume", false, null);
    const tracingId = annotation.annotationLayers[0].tracingId;
    await save(annotation, [[stroke(tracingId, 0, 10, 6)], [invalidate(tracingId, 1)]], 0);

    // Already invalidated.
    await expect(save(annotation, [[invalidate(tracingId, 1)]], 2)).rejects.toMatchObject({
      status: 422,
    });
    // Not older than the invalidation marker's own version.
    await expect(save(annotation, [[invalidate(tracingId, 3)]], 2)).rejects.toMatchObject({
      status: 422,
    });
    // A version without partial bucket updates.
    await expect(save(annotation, [[invalidate(tracingId, 2)]], 2)).rejects.toMatchObject({
      status: 422,
    });
    expect(await readBucket(annotation, tracingId, 2)).toEqual(Array(20).fill(0));
  });

  it("rejects update groups that mix markers with other actions", async () => {
    const annotation = await createExplorational(datasetId, "volume", false, null);
    const tracingId = annotation.annotationLayers[0].tracingId;
    await save(annotation, [[stroke(tracingId, 0, 10, 6)]], 0);

    await expect(
      save(annotation, [[stroke(tracingId, 10, 4, 7), invalidate(tracingId, 1)]], 1),
    ).rejects.toMatchObject({ status: 422 });
    expect(await readBucket(annotation, tracingId, 1)).toEqual(
      Array(10).fill(6).concat(Array(10).fill(0)),
    );
  });
});
