// biome-ignore assist/source/organizeImports: test setup and mocking needs to be loaded first
import {
  idUserA,
  replaceVolatileValues,
  resetDatabase,
  setUserAuthToken,
  tokenUserA,
  writeTypeCheckingFile,
} from "test/e2e_setup";
import {
  createExplorational,
  editAnnotation,
  editLockedState,
  finishAllAnnotations,
  finishAnnotation,
  getAnnotationProto,
  getCompactAnnotationsForUser,
  getReadableAnnotations,
  getTracingsForAnnotation,
  getUnversionedAnnotationInformation,
  reOpenAnnotation,
  sendSaveRequestWithToken,
} from "admin/rest_api";
import { unwrapOrThrow } from "admin/api/api_result";
import DiffableMap from "libs/diffable_map";
import type { APIAnnotation, SkeletonUserState } from "types/api_types";
import { AnnotationLayerEnum, APIAnnotationTypeEnum } from "types/api_types";
import { getNullableSkeletonTracing } from "viewer/model/accessors/skeletontracing_accessor";
import { getServerVolumeTracings } from "viewer/model/accessors/volumetracing_accessor";
import generateDummyTrees from "viewer/model/helpers/generate_dummy_trees";
import { createTreeMapFromTreeArray } from "viewer/model/reducers/skeletontracing_reducer_helpers";
import { addVersionNumbers } from "viewer/model/sagas/saving/save_queue_draining_saga";
import { diffTrees } from "viewer/model/sagas/skeletontracing_saga";
import {
  updateActiveNode,
  updateCameraAnnotation,
  updateMetadataOfAnnotation,
  updateTree,
  updateTreeGroups,
} from "viewer/model/sagas/volume/update_actions";
import type { SaveQueueEntry } from "viewer/store";
import { beforeAll, describe, expect, it } from "vitest";
import { createSaveQueueFromUpdateActions } from "../helpers/saveHelpers";

const datasetId = "59e9cfbdba632ac2ab8b23b3";

process.on("unhandledRejection", (err, promise) => {
  console.error("Unhandled rejection (promise: ", promise, ", reason: ", err, ").");
});

describe("Annotation API (E2E)", () => {
  // Reset database
  beforeAll(async () => {
    resetDatabase();
    setUserAuthToken(tokenUserA);
  });

  it("getAnnotationInformation()", async () => {
    const annotationId = "570ba0092a7c0e980056fe9b";
    const annotation = unwrapOrThrow(await getUnversionedAnnotationInformation(annotationId));
    expect(annotation.id).toBe(annotationId);

    writeTypeCheckingFile(annotation, "annotation", "APIAnnotation");

    expect(annotation).toMatchSnapshot();
  });

  it("getAnnotationInformation() for public annotation while logged out", async () => {
    setUserAuthToken("invalidToken");
    const annotationId = "88135c192faeb34c0081c05d";
    const annotation = unwrapOrThrow(await getUnversionedAnnotationInformation(annotationId));

    expect(annotation.id).toBe(annotationId);
    expect(annotation).toMatchSnapshot();
    setUserAuthToken(tokenUserA);
  });

  it("getReadableAnnotations()", async () => {
    const annotations = await getReadableAnnotations(false, 0);
    expect(replaceVolatileValues(annotations)).toMatchSnapshot();
  });

  it("getReadableAnnotations() returns an empty page after the last one", async () => {
    expect(await getReadableAnnotations(false, 1)).toEqual([]);
  });

  it("getCompactAnnotationsForUser()", async () => {
    const annotations = await getCompactAnnotationsForUser(idUserA, false, 0);
    expect(annotations.length).toBeGreaterThan(0);
    expect(annotations.every((annotation) => annotation.owner?.id === idUserA)).toBe(true);
    expect(replaceVolatileValues(annotations)).toMatchSnapshot();

    expect(await getCompactAnnotationsForUser(idUserA, false, 1)).toEqual([]);
  });

  it("archiving and reopening moves an annotation between the annotation lists", async () => {
    const annotationId = "68135c192faeb34c0081c05d";
    const getListedIds = async (isFinished: boolean) => {
      const lists = await Promise.all([
        getReadableAnnotations(isFinished, 0),
        getCompactAnnotationsForUser(idUserA, isFinished, 0),
      ]);
      return lists.map((annotations) => annotations.map(({ id }) => id));
    };
    const activeIds = await getListedIds(false);
    expect(activeIds).toEqual([
      expect.arrayContaining([annotationId]),
      expect.arrayContaining([annotationId]),
    ]);
    expect(await getListedIds(true)).toEqual([[], []]);

    await finishAnnotation(annotationId, APIAnnotationTypeEnum.Explorational);
    expect(await getListedIds(true)).toEqual([[annotationId], [annotationId]]);
    expect(await getListedIds(false)).toEqual(
      activeIds.map((ids) => ids.filter((id) => id !== annotationId)),
    );

    await reOpenAnnotation(annotationId, APIAnnotationTypeEnum.Explorational);
    expect(await getListedIds(true)).toEqual([[], []]);
    expect(await getListedIds(false)).toEqual(activeIds);
  });

  it("finishAnnotation() and reOpenAnnotation() for task", async () => {
    const annotationId = "78135c192faeb34c0081c05d";
    const finishedAnnotation = await finishAnnotation(annotationId, APIAnnotationTypeEnum.Task);

    expect(finishedAnnotation.state).toBe("Finished");
    expect(replaceVolatileValues(finishedAnnotation)).toMatchSnapshot();

    const reopenedAnnotation = await reOpenAnnotation(annotationId, APIAnnotationTypeEnum.Task);
    expect(reopenedAnnotation.state).toBe("Active");
    expect(replaceVolatileValues(reopenedAnnotation)).toMatchSnapshot();
  });

  it("finishAnnotation() and reOpenAnnotation() for explorational", async () => {
    const annotationId = "68135c192faeb34c0081c05d";
    const finishedAnnotation = await finishAnnotation(
      annotationId,
      APIAnnotationTypeEnum.Explorational,
    );
    expect(finishedAnnotation.state).toBe("Finished");
    expect(replaceVolatileValues(finishedAnnotation)).toMatchSnapshot();

    const reopenedAnnotation = await reOpenAnnotation(
      annotationId,
      APIAnnotationTypeEnum.Explorational,
    );
    expect(reopenedAnnotation.state).toBe("Active");
    expect(replaceVolatileValues(reopenedAnnotation)).toMatchSnapshot();
  });

  it("editAnnotation()", async () => {
    const annotationId = "68135c192faeb34c0081c05d";
    const originalAnnotation = unwrapOrThrow(
      await getUnversionedAnnotationInformation(annotationId),
    );
    const { visibility } = originalAnnotation;
    const newName = "new name";
    const newVisibility = "Public";
    await editAnnotation(annotationId, APIAnnotationTypeEnum.Explorational, {
      visibility: newVisibility,
      name: newName,
    });
    const editedAnnotation = unwrapOrThrow(await getUnversionedAnnotationInformation(annotationId));
    expect(editedAnnotation.name).toBe(newName);
    expect(editedAnnotation.visibility).toBe(newVisibility);
    expect(editedAnnotation.id).toBe(annotationId);
    expect(editedAnnotation.annotationLayers[0].typ).toBe(AnnotationLayerEnum.Skeleton);
    expect(editedAnnotation.annotationLayers[0].tracingId).toBe(
      "ae417175-f7bb-4a34-8187-d9c3b50143af",
    );
    expect(replaceVolatileValues(editedAnnotation)).toMatchSnapshot();

    await editAnnotation(annotationId, APIAnnotationTypeEnum.Explorational, {
      visibility,
    });
  });

  it("editAnnotation() replaces the tags", async () => {
    const annotationId = "68135c192faeb34c0081c05d";
    // The backend adds the dataset name to the tags of every annotation.
    const datasetTag = "2012-06-28_Cortex";
    const editTags = async (tags: string[]) => {
      unwrapOrThrow(
        await editAnnotation(annotationId, APIAnnotationTypeEnum.Explorational, { tags }),
      );
      const annotations = await getReadableAnnotations(false, 0);
      return new Set(annotations.find(({ id }) => id === annotationId)?.tags);
    };

    expect(await editTags(["tag a", "tag b"])).toEqual(new Set(["tag a", "tag b", datasetTag]));
    expect(await editTags(["tag b"])).toEqual(new Set(["tag b", datasetTag]));
    expect(await editTags([])).toEqual(new Set([datasetTag]));
  });

  it("editLockedState()", async () => {
    const annotationId = "68135c192faeb34c0081c05d";
    for (const isLocked of [true, false]) {
      const annotation = await editLockedState(
        annotationId,
        APIAnnotationTypeEnum.Explorational,
        isLocked,
      );
      expect(annotation.id).toBe(annotationId);
      expect(annotation.isLockedByOwner).toBe(isLocked);

      const annotations = await getReadableAnnotations(false, 0);
      expect(annotations.find(({ id }) => id === annotationId)?.isLockedByOwner).toBe(isLocked);
    }
  });

  it("finishAllAnnotations()", async () => {
    const annotationIds = ["78135c192faeb34c0081c05d", "78135c192faeb34c0081c05e"];
    await finishAllAnnotations(annotationIds);

    const finishedAnnotations = await Promise.all(
      annotationIds.map(async (id) => unwrapOrThrow(await getUnversionedAnnotationInformation(id))),
    );
    expect(finishedAnnotations.length).toBe(2);

    finishedAnnotations.forEach((annotation) => {
      expect(annotation.state).toBe("Finished");
    });
    await Promise.all(annotationIds.map((id) => reOpenAnnotation(id, APIAnnotationTypeEnum.Task)));
  });

  it("createExplorational() and finishAnnotation()", async () => {
    const createdExplorational = await createExplorational(datasetId, "skeleton", false, null);
    expect(replaceVolatileValues(createdExplorational)).toMatchSnapshot();

    await finishAnnotation(createdExplorational.id, APIAnnotationTypeEnum.Explorational);
    const finishedAnnotation = unwrapOrThrow(
      await getUnversionedAnnotationInformation(createdExplorational.id),
    );
    expect(finishedAnnotation.state).toBe("Finished");
  });

  it("getTracingsForAnnotation()", async () => {
    const createdExplorational = await createExplorational(datasetId, "skeleton", false, null);
    const tracings = await getTracingsForAnnotation(createdExplorational);

    writeTypeCheckingFile(tracings[0], "tracing", "ServerSkeletonTracing");

    expect(replaceVolatileValues(tracings[0])).toMatchSnapshot();
  });

  it("getTracingsForAnnotation() for volume", async () => {
    const createdExplorational = await createExplorational(datasetId, "volume", false, null);
    const tracings = await getTracingsForAnnotation(createdExplorational);

    writeTypeCheckingFile(tracings[0], "tracing-volume", "ServerVolumeTracing");

    expect(replaceVolatileValues(tracings[0])).toMatchSnapshot();
  });

  it("getTracingsForAnnotation() for hybrid", async () => {
    const createdExplorational = await createExplorational(datasetId, "hybrid", false, null);
    const tracings = await getTracingsForAnnotation(createdExplorational);

    writeTypeCheckingFile(tracings, "tracing-hybrid", "ServerTracing", {
      isArray: true,
    });

    // The volatileValues list includes "skeleton" and "volume", because of other requests, so we need to do it like this
    expect({
      skeleton: replaceVolatileValues(getNullableSkeletonTracing(tracings)),
      volume: replaceVolatileValues(getServerVolumeTracings(tracings)[0]),
    }).toMatchSnapshot();
  });

  async function sendUpdateActions(explorational: APIAnnotation, queue: SaveQueueEntry[]) {
    return sendSaveRequestWithToken(
      `${explorational.tracingStore.url}/tracings/annotation/${explorational.id}/update?token=`,
      {
        method: "POST",
        data: queue,
        compress: false,
      },
    );
  }

  it("Send update actions and compare resulting tracing", async () => {
    const createdExplorational = await createExplorational(datasetId, "skeleton", false, null);
    const tracingId = createdExplorational.annotationLayers[0].tracingId;
    const initialSkeleton = {
      activeNodeId: 3,
      userBoundingBoxes: [],
      tracingId,
    };
    const [saveQueue] = addVersionNumbers(
      createSaveQueueFromUpdateActions(
        [
          [updateActiveNode(initialSkeleton)],
          [updateCameraAnnotation([2, 3, 4], null, [1, 2, 3], 2)],
        ],
        123456789,
        null,
        true,
      ),
      0,
    );
    await sendUpdateActions(createdExplorational, saveQueue);

    const tracings = await getTracingsForAnnotation(createdExplorational);
    const annotationProto = await getAnnotationProto(
      createdExplorational.tracingStore.url,
      createdExplorational.id,
    );

    expect((tracings[0].userStates[0] as SkeletonUserState).activeNodeId).toEqual(
      initialSkeleton.activeNodeId,
    );
    expect(annotationProto.userStates[0].editPosition).toEqual({ x: 2, y: 3, z: 4 });
    expect(annotationProto.userStates[0].editRotation).toEqual({ x: 1, y: 2, z: 3 });
    expect(annotationProto.userStates[0].zoomLevel).toEqual(2);
  });

  it("Send complex update actions and compare resulting tracing", async () => {
    const createdExplorational = await createExplorational(datasetId, "skeleton", false, null);
    const { tracingId } = createdExplorational.annotationLayers[0];
    const trees = createTreeMapFromTreeArray(generateDummyTrees(5, 6));
    const treeGroups = [
      {
        groupId: 1,
        name: "Axon 1",
        children: [
          {
            groupId: 3,
            name: "Blah",
            children: [],
          },
          {
            groupId: 4,
            name: "Blah 2",
            children: [],
          },
        ],
      },
    ];
    const createTreesUpdateActions = Array.from(
      diffTrees(tracingId, new DiffableMap(), trees, false),
    );
    const updateTreeGroupsUpdateAction = updateTreeGroups(treeGroups, tracingId);
    const [saveQueue] = addVersionNumbers(
      createSaveQueueFromUpdateActions(
        [createTreesUpdateActions, [updateTreeGroupsUpdateAction]],
        123456789,
        null,
        true,
      ),
      0,
    );

    await sendUpdateActions(createdExplorational, saveQueue);
    const tracings = await getTracingsForAnnotation(createdExplorational);

    writeTypeCheckingFile(tracings[0], "tracing", "ServerSkeletonTracing");

    expect(replaceVolatileValues(tracings[0])).toMatchSnapshot();
  });

  it("Update Metadata for Skeleton Tracing", async () => {
    const createdExplorational = await createExplorational(datasetId, "skeleton", false, null);
    const { tracingId } = createdExplorational.annotationLayers[0];
    let trees = createTreeMapFromTreeArray(generateDummyTrees(5, 6));
    const createTreesUpdateActions = Array.from(
      diffTrees(tracingId, new DiffableMap(), trees, false),
    );
    const metadata = [
      {
        key: "city",
        stringValue: "springfield",
      },
      {
        key: "zip",
        numberValue: 12345,
      },
      {
        key: "tags",
        stringListValue: ["tagA", "tagB"],
      },
    ];
    trees = trees.set(1, {
      ...trees.getOrThrow(1),
      metadata,
    });

    const updateTreeAction = updateTree(trees.getOrThrow(1), tracingId);
    const [saveQueue] = addVersionNumbers(
      createSaveQueueFromUpdateActions(
        [createTreesUpdateActions, [updateTreeAction]],
        123456789,
        null,
        true,
      ),
      0,
    );

    await sendUpdateActions(createdExplorational, saveQueue);

    const tracings = await getTracingsForAnnotation(createdExplorational);
    expect(replaceVolatileValues(tracings[0])).toMatchSnapshot();
  });

  it("Send update actions for updating metadata", async () => {
    const createdExplorational = await createExplorational(datasetId, "skeleton", false, null);
    const newDescription = "new description";
    const [saveQueue] = addVersionNumbers(
      createSaveQueueFromUpdateActions(
        [[updateMetadataOfAnnotation(newDescription)]],
        123456789,
        null,
        true,
      ),
      0,
    );
    await sendUpdateActions(createdExplorational, saveQueue);

    const annotation = await getAnnotationProto(
      createdExplorational.tracingStore.url,
      createdExplorational.id,
    );
    expect(annotation.description).toBe(newDescription);
  });
});
