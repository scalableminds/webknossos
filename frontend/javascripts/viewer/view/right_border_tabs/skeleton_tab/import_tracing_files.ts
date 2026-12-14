import type { Entry } from "@zip.js/zip.js";
import {
  clearCache,
  getTracingForAnnotationType,
  type ImportedSegmentItems,
  importVolumeTracing,
} from "admin/rest_api";
import { extractServerErrorMessage } from "libs/error_handling";
import importDynamic from "libs/import_dynamic";
import { readFileAsArrayBuffer, readFileAsText } from "libs/read_file";
import Toast from "libs/toast";
import { isFileExtensionEqualTo, promiseAllWithErrors, stripFileExtension } from "libs/utils";
import last from "lodash-es/last";
import { AnnotationLayerEnum, type ServerVolumeTracing } from "types/api_types";
import {
  getReasonForCantChangeAnnotationLayerSet,
  mayEditAnnotationLayerSet,
} from "viewer/model/accessors/annotation_accessor";
import { getSomeTracing } from "viewer/model/accessors/tracing_accessor";
import { getActiveSegmentationTracing } from "viewer/model/accessors/volumetracing_accessor";
import type { Action } from "viewer/model/actions/actions";
import { addUserBoundingBoxesAction } from "viewer/model/actions/annotation_actions";
import { dispatchGetNewIdsAsync } from "viewer/model/actions/id_reservation_actions";
import {
  finishForwardingUpdateActionsAction,
  setVersionNumberAction,
  snapshotAnnotationStateForNextRebaseAction,
  startForwardingUpdateActionsAction,
} from "viewer/model/actions/save_actions";
import { addTreesAndGroupsAction } from "viewer/model/actions/skeletontracing_actions";
import {
  applyVolumeUpdateActionsFromServerAction,
  batchUpdateGroupsAndSegmentsAction,
  setLargestSegmentIdAction,
  volumeDataImportedAction,
} from "viewer/model/actions/volumetracing_actions";
import {
  NmlParseError,
  type ParsedNmlVolume,
  parseNml,
  wrapInNewGroup,
} from "viewer/model/helpers/nml_helpers";
import { parseProtoTracing } from "viewer/model/helpers/proto_helpers";
import {
  assignVolumesToLayers,
  countSegmentGroups,
  getActionsToAdoptServerSegmentItems,
  getLargestSegmentIdOfVolume,
  getSegmentItemsImportActions,
  hasSegmentItems,
  VolumeLayerAssignmentError,
  wrapSegmentItemsInNewGroup,
} from "viewer/model/helpers/segment_import_helpers";
import { createMutableTreeMapFromTreeArray } from "viewer/model/reducers/skeletontracing_reducer_helpers";
import { serverVolumeToClientVolumeTracing } from "viewer/model/reducers/volumetracing_reducer";
import type { MutableTreeMap, TreeGroup } from "viewer/model/types/tree_types";
import { api, Model } from "viewer/singletons";
import Store, { type UserBoundingBox, type VolumeTracing } from "viewer/store";
import type { NmlImportOptions } from "viewer/view/nml_upload/nml_upload_zone_container";
import { MISSING_GROUP_ID } from "viewer/view/right_border_tabs/shared/tree_hierarchy_view_helpers";

// Thrown while importing a volume annotation ZIP when the import cannot proceed
// (e.g. there is no editable volume layer, or the server rejected the data). Unlike
// generic parsing failures, the message of this error is user-facing and should be
// surfaced instead of being replaced by the generic "could not be parsed" message.
class VolumeImportError extends Error {
  name = "VolumeImportError";
}

function getSegmentGroupName(fileName: string, files: File[], newGroupName: string | undefined) {
  return files.length === 1 && newGroupName ? newGroupName : stripFileExtension(fileName);
}

function toImportedSegmentItems(volume: ParsedNmlVolume): ImportedSegmentItems {
  return {
    segments: volume.segments.map((segment) => ({
      id: segment.id,
      name: segment.name,
      anchorPosition: segment.anchorPosition,
      additionalCoordinates: segment.additionalCoordinates,
      color: segment.color,
      groupId: segment.groupId,
      creationTime: segment.creationTime,
      metadata: segment.metadata,
      isVisible: segment.isVisible,
    })),
    segmentGroups: volume.segmentGroups,
  };
}

/*
 * Computes the actions that import the segment list of an NML volume (without voxel data) into
 * the given volume tracing. Segment ids are kept, because they likely refer to segments of a
 * fallback layer.
 */
function getSegmentListImportActions(
  volume: ParsedNmlVolume,
  volumeTracing: VolumeTracing,
  newGroupIds: number[],
): Action[] {
  const actions: Action[] = [];
  const segmentActions = getSegmentItemsImportActions(volumeTracing, volume, newGroupIds);
  if (segmentActions.length > 0) {
    actions.push(batchUpdateGroupsAndSegmentsAction(segmentActions));
  }
  const largestImportedId = getLargestSegmentIdOfVolume(volume);
  if (
    volumeTracing.largestSegmentId != null &&
    largestImportedId > volumeTracing.largestSegmentId
  ) {
    actions.push(setLargestSegmentIdAction(largestImportedId, volumeTracing.tracingId));
  }
  return actions;
}

/*
 * After volume data was imported on the server (which also merged the segment items), the
 * changes of the import are applied to the local segment list, segment groups and largest
 * segment id. tracingsBeforeImport holds the (saved) local tracings from before the import.
 */
async function adoptServerStateOfImportedVolumes(
  tracingIds: string[],
  tracingsBeforeImport: VolumeTracing[],
) {
  const { annotation } = Store.getState();
  const serverTracings = await Promise.all(
    tracingIds.map((tracingId) => {
      const layer = annotation.annotationLayers.find((l) => l.tracingId === tracingId);
      if (layer == null) {
        throw new Error(`Annotation layer for tracing ${tracingId} not found.`);
      }
      return getTracingForAnnotationType(
        { id: annotation.annotationId, tracingStore: annotation.tracingStore },
        layer,
        annotation.version,
      );
    }),
  );
  const state = Store.getState();
  adoptSegmentItemsFromServer(
    tracingsBeforeImport,
    serverTracings
      .filter((tracing) => tracing.typ === AnnotationLayerEnum.Volume)
      .map((tracing) =>
        serverVolumeToClientVolumeTracing(
          tracing as ServerVolumeTracing,
          state.activeUser,
          state.annotation.owner,
        ),
      ),
  );
  // Signals that volume data was imported. Such an import cannot be undone via the undo stack, so
  // the undo saga clears the undo stack in response. It also takes the current segment lists as
  // the new baseline for future undo entries. It was already dispatched after each layer import
  // (to clear the undo stack right away) and is dispatched again here, so that the adopted
  // segment lists become the baseline.
  Store.dispatch(volumeDataImportedAction());
}

/*
 * Applies the changes the server made to the segment items (from tracingsBeforeImport to
 * serverVolumeTracings) to the local volume tracings. Only the server's changes are applied, so
 * that local edits made in the meantime are kept. Like changes of other users in live
 * collaboration, this is done by applying update actions "from the server" while forwarding, so
 * that the changes are neither dropped by the rebase edit guard nor sent back to the server by the
 * diffing saga.
 * Exported for testing.
 */
export function adoptSegmentItemsFromServer(
  tracingsBeforeImport: VolumeTracing[],
  serverVolumeTracings: VolumeTracing[],
) {
  Store.dispatch(startForwardingUpdateActionsAction());
  try {
    for (const serverVolumeTracing of serverVolumeTracings) {
      const tracingBeforeImport = tracingsBeforeImport.find(
        (v) => v.tracingId === serverVolumeTracing.tracingId,
      );
      if (tracingBeforeImport == null) {
        continue;
      }
      const actions = getActionsToAdoptServerSegmentItems(tracingBeforeImport, serverVolumeTracing);
      if (actions.length > 0) {
        Store.dispatch(applyVolumeUpdateActionsFromServerAction(actions));
      }
    }
    Store.dispatch(snapshotAnnotationStateForNextRebaseAction());
  } finally {
    Store.dispatch(finishForwardingUpdateActionsAction());
  }
}

// The segment list of an NML volume (without voxel data) that is imported into a volume tracing.
type SegmentListImport = { volume: ParsedNmlVolume; tracingId: string };

// Volume data of an NML volume that is imported into a volume tracing.
type VolumeDataImport = { volume: ParsedNmlVolume; dataFile: File; tracingId: string };

type FileImportResult = {
  importActions: Action[];
  segmentListImports: SegmentListImport[];
  // Imported on the server only after all files were parsed and validated successfully.
  volumeDataImports: VolumeDataImport[];
  datasetName?: string | null;
};

// Warnings are collected per file and only shown if the file was imported, so that they don't
// contradict an error that aborted the import.
type FileWarnings = Array<{ message: string; sticky: boolean }>;

// Returns the path of the directory that contains the given file (without a trailing slash).
function getParentDirectoryPath(path: string): string {
  const lastSlashIndex = path.lastIndexOf("/");
  return lastSlashIndex >= 0 ? path.slice(0, lastSlashIndex) : "";
}

function describeVolume(volume: ParsedNmlVolume): string {
  return volume.name != null ? `volume layer “${volume.name}”` : "volume layer";
}

export async function importTracingFiles(files: Array<File>, options: NmlImportOptions) {
  const {
    createGroupForEachFile,
    targetGroupId = MISSING_GROUP_ID,
    newGroupName,
    remapSegmentIds = true,
  } = options;
  // Warnings are only shown after everything was imported so that they don't get lost among
  // other toasts.
  const warnings: FileWarnings = [];
  try {
    const wrappedAddTreesAndGroupsAction = async (
      trees: MutableTreeMap,
      treeGroups: TreeGroup[],
      fileName: string,
      userBoundingBoxes?: UserBoundingBox[],
    ): Promise<Action[]> => {
      let addTreesAction = null;
      if (createGroupForEachFile) {
        // A user-provided name is only available for a single-file drop, since there is one
        // group per file otherwise. Fall back to the file name without its extension.
        const groupName = getSegmentGroupName(fileName, files, newGroupName);
        const [wrappedTrees, wrappedTreeGroups] = wrapInNewGroup(trees, treeGroups, groupName);
        addTreesAction = addTreesAndGroupsAction(
          wrappedTrees,
          wrappedTreeGroups,
          undefined,
          true,
          targetGroupId,
        );
      } else {
        addTreesAction = addTreesAndGroupsAction(trees, treeGroups, undefined, true, targetGroupId);
      }
      if (userBoundingBoxes == null || userBoundingBoxes.length === 0) {
        return [addTreesAction];
      }
      try {
        const tracingId = getSomeTracing(Store.getState().annotation).tracingId;
        const ids = await dispatchGetNewIdsAsync(
          Store.dispatch,
          tracingId,
          "BoundingBox",
          userBoundingBoxes.length,
        );
        return [addUserBoundingBoxesAction(userBoundingBoxes, ids), addTreesAction];
      } catch (error) {
        const warnText = "Failed to add Bounding Boxes of Tracing.";
        Toast.warning(warnText);
        console.error(error, warnText);
        return [addTreesAction];
      }
    };

    // Segment groups are wrapped the same way as tree groups (see wrappedAddTreesAndGroupsAction).
    const wrapSegmentItemsIfNeeded = (volume: ParsedNmlVolume, fileName: string) =>
      createGroupForEachFile
        ? wrapSegmentItemsInNewGroup(volume, getSegmentGroupName(fileName, files, newGroupName))
        : volume;

    // Determines the target volume layers for the given volumes. Throws a VolumeImportError with
    // a user-facing message if they can't be determined, so that nothing is imported.
    const getTargetTracingsOfVolumes = (volumes: ParsedNmlVolume[], volumeCountOfFile: number) => {
      const state = Store.getState();
      try {
        return assignVolumesToLayers(
          volumes,
          volumeCountOfFile,
          state.annotation,
          getActiveSegmentationTracing(state),
        );
      } catch (error) {
        if (error instanceof VolumeLayerAssignmentError) {
          throw new VolumeImportError(`${error.message} Nothing was imported.`);
        }
        throw error;
      }
    };

    // Imports the segment lists of NML volumes without voxel data. If they can't be assigned to
    // volume layers, they are skipped with a warning, so that the rest of the file (e.g., its
    // trees) is still imported.
    const getSegmentListImports = (
      volumes: ParsedNmlVolume[],
      fileName: string,
      fileWarnings: FileWarnings,
    ): SegmentListImport[] => {
      const volumesWithSegmentItems = volumes
        .filter(hasSegmentItems)
        .map((volume) => wrapSegmentItemsIfNeeded(volume, fileName));
      if (volumesWithSegmentItems.length === 0) {
        return [];
      }
      const state = Store.getState();
      try {
        return assignVolumesToLayers(
          volumesWithSegmentItems,
          volumes.length,
          state.annotation,
          getActiveSegmentationTracing(state),
        ).map(({ volume, volumeTracing }) => ({ volume, tracingId: volumeTracing.tracingId }));
      } catch (error) {
        if (!(error instanceof VolumeLayerAssignmentError)) {
          throw error;
        }
        fileWarnings.push({
          message: `The segment lists in “${fileName}” were not imported: ${error.message}`,
          sticky: true,
        });
        return [];
      }
    };

    const parseNmlFile = async (file: File) => {
      const nmlString = await readFileAsText(file);
      const parsedNml = await parseNml(nmlString);
      const { trees, treeGroups, userBoundingBoxes } = parsedNml;
      const treeImportActions = await wrappedAddTreesAndGroupsAction(
        trees,
        treeGroups,
        file.name,
        userBoundingBoxes,
      );
      return { parsedNml, treeImportActions };
    };

    const tryParsingFileAsNml = async (
      file: File,
      fileWarnings: FileWarnings,
    ): Promise<FileImportResult | undefined> => {
      let parsed;
      try {
        parsed = await parseNmlFile(file);
      } catch (error) {
        if (error instanceof NmlParseError) {
          // NmlParseError means the file we're dealing with is an NML-like file, but there was
          // an error during the validation.
          // In that case we want to show the validation error instead of the generic one.
          throw error;
        }

        // @ts-expect-error
        console.error(`Tried parsing file "${file.name}" as NML but failed. ${error.message}`);
        return undefined;
      }
      const { parsedNml, treeImportActions } = parsed;
      if (parsedNml.volumes.some((volume) => volume.dataZipLocation != null)) {
        // Not sticky, because importing only the segment lists of such an NML is a valid use case.
        fileWarnings.push({
          message: `“${file.name}” references volume data, which is not part of the NML file, so the volume data was not imported. To import it, import the ZIP file that was downloaded together with the NML.`,
          sticky: false,
        });
      }
      return {
        importActions: treeImportActions,
        segmentListImports: getSegmentListImports(parsedNml.volumes, file.name, fileWarnings),
        volumeDataImports: [],
        datasetName: parsedNml.datasetName,
      };
    };

    const tryParsingFileAsProtobuf = async (file: File): Promise<FileImportResult | undefined> => {
      try {
        const nmlProtoBuffer = await readFileAsArrayBuffer(file);
        const parsedTracing = parseProtoTracing(nmlProtoBuffer, "skeleton");

        if (!("trees" in parsedTracing)) {
          // This check is only for TS to realize that we have a skeleton tracing
          // on our hands.
          throw new Error("Skeleton tracing doesn't contain trees");
        }

        return {
          importActions: await wrappedAddTreesAndGroupsAction(
            createMutableTreeMapFromTreeArray(parsedTracing.trees),
            // @ts-expect-error ts-migrate(2345) FIXME: Argument of type 'TreeGroup[] | null | undefined' ... Remove this comment to see the full error message
            parsedTracing.treeGroups,
            file.name,
          ),
          segmentListImports: [],
          volumeDataImports: [],
        };
      } catch (error) {
        // @ts-expect-error
        console.error(`Tried parsing file "${file.name}" as protobuf but failed. ${error.message}`);
        return undefined;
      }
    };

    // Imports the volume data (and the segment items of the respective volumes) of one file into
    // the assigned volume layers, one after another. The server merges the segment items. The ids
    // of the imported tracings are added to importedTracingIds, also if a later layer fails.
    const importVolumeDataOfFile = async (
      volumeDataImports: VolumeDataImport[],
      importedTracingIds: string[],
    ) => {
      let importedLayerCountOfFile = 0;
      for (const { volume, dataFile, tracingId } of volumeDataImports) {
        // The import is rejected if the annotation version changed in the meantime, so edits
        // that were made during the previous layer's import are saved first.
        await Model.ensureSavedState();
        const { annotation } = Store.getState();
        const volumeTracing = annotation.volumes.find((v) => v.tracingId === tracingId);
        if (volumeTracing == null) {
          throw new VolumeImportError(`Volume layer ${tracingId} could not be found.`);
        }
        try {
          // The layers are imported one after another, because each import creates a new
          // annotation version.
          await importVolumeTracing(
            annotation,
            volumeTracing,
            dataFile,
            annotation.version,
            remapSegmentIds,
            hasSegmentItems(volume) ? toImportedSegmentItems(volume) : null,
          );
        } catch (error) {
          const reason = extractServerErrorMessage(error);
          throw new VolumeImportError(
            importedLayerCountOfFile === 0
              ? `Importing the ${describeVolume(volume)} failed (${reason}).`
              : `Importing the ${describeVolume(volume)} failed (${reason}). The volume layers listed before it in the file were already imported.`,
          );
        }
        importedLayerCountOfFile++;
        importedTracingIds.push(tracingId);
        // The import created a new version. If the user's edits were saved in the meantime, the
        // local version may already be higher, so it must not be decreased.
        Store.dispatch(
          setVersionNumberAction(
            Math.max(annotation.version + 1, Store.getState().annotation.version),
          ),
        );
        // Clear the undo stack right away: undoing changes from before the import would overwrite
        // the imported volume data. This is dispatched again after the server state was adopted
        // (see adoptServerStateOfImportedVolumes), which also updates the undo baseline.
        Store.dispatch(volumeDataImportedAction());
      }
    };

    // Updates the segment lists and the volume data shown in the viewer for the imported layers.
    const refreshImportedVolumes = async (
      importedTracingIds: string[],
      tracingsBeforeImport: VolumeTracing[],
    ) => {
      const uniqueTracingIds = [...new Set(importedTracingIds)];
      await adoptServerStateOfImportedVolumes(uniqueTracingIds, tracingsBeforeImport);
      const { dataset } = Store.getState();
      for (const tracingId of uniqueTracingIds) {
        await clearCache(dataset, tracingId);
        await api.data.reloadBuckets(tracingId);
      }
    };

    // Applies the client-side part of an imported file: its trees, bounding boxes and the
    // segment lists of volumes without volume data, and queues its warnings.
    const applyImportResults = async (
      results: Array<FileImportResult & { warnings: FileWarnings; fileName: string }>,
    ) => {
      warnings.push(...results.flatMap((el) => el.warnings));
      results
        .flatMap((el) => el.importActions)
        .forEach((action) => {
          Store.dispatch(action);
        });
      // The segment list actions depend on the current segments and groups of the target layer
      // (e.g., segments with the same id are merged), so they are computed one after another.
      for (const { segmentListImports, fileName } of results) {
        for (const { volume, tracingId } of segmentListImports) {
          // Like for groups created in the segments tab (see api.tracing.createSegmentGroup), the
          // ids of the imported groups are reserved, so that they don't clash with groups that
          // other users create at the same time in live collaboration.
          let newGroupIds: number[];
          try {
            newGroupIds = await dispatchGetNewIdsAsync(
              Store.dispatch,
              tracingId,
              "SegmentGroup",
              countSegmentGroups(volume),
            );
          } catch (error) {
            // In live collaboration, the ids are reserved on the server, which can fail. Skip only
            // this segment list, so that the rest of the import is still applied and reported.
            console.error(error);
            warnings.push({
              message: `The segment list of the ${describeVolume(volume)} in “${fileName}” could not be imported, because new segment group ids could not be reserved (${extractServerErrorMessage(error)}). The rest of the file was imported.`,
              sticky: true,
            });
            continue;
          }
          const volumeTracing = Store.getState().annotation.volumes.find(
            (v) => v.tracingId === tracingId,
          );
          if (volumeTracing == null) continue;
          getSegmentListImportActions(volume, volumeTracing, newGroupIds).forEach((action) => {
            Store.dispatch(action);
          });
        }
      }
    };

    const tryParsingFileAsZip = async (
      file: File,
      fileWarnings: FileWarnings,
    ): Promise<FileImportResult | undefined> => {
      try {
        // @zip.js is a fairly large module
        // Dynamically import it to avoid loading it on Dashboard/admin pages.
        const { BlobReader, ZipReader, BlobWriter } = await importDynamic(
          () => import("@zip.js/zip.js"),
        );

        const reader = new ZipReader(new BlobReader(file));
        try {
          const entries = await reader.getEntries();
          const nmlFileEntry = entries.find((entry: Entry) =>
            isFileExtensionEqualTo(entry.filename, "nml"),
          );

          if (nmlFileEntry == null) {
            throw Error("Zip file doesn't contain an NML file.");
          }

          // The type definitions for getData are inaccurate. It is defined for entries obtained through calling ZipReader.getEntries, see https://github.com/gildas-lormeau/zip.js/issues/371#issuecomment-1272316813
          if (nmlFileEntry.getData == null) {
            throw Error(`Could not read “${nmlFileEntry.filename}” from the ZIP file.`);
          }
          const nmlBlob = await nmlFileEntry.getData(new BlobWriter());
          const nmlFile = new File([nmlBlob], nmlFileEntry.filename);
          const { parsedNml, treeImportActions } = await parseNmlFile(nmlFile);

          // Find the data ZIP of each volume. Its location is relative to the NML.
          const nmlDirectory = getParentDirectoryPath(nmlFileEntry.filename);
          const resolvePath = (location: string) =>
            nmlDirectory !== "" ? `${nmlDirectory}/${location}` : location;
          // ZIPs with edited mapping edges (proofreading) don't contain volume data.
          const editedMappingEdgesPaths = new Set(
            parsedNml.volumes
              .map((volume) => volume.editedMappingEdgesLocation)
              .filter((location): location is string => location != null)
              .map(resolvePath),
          );
          const dataZipEntries = entries.filter(
            (entry: Entry) =>
              isFileExtensionEqualTo(entry.filename, "zip") &&
              !editedMappingEdgesPaths.has(entry.filename),
          );
          const findDataZipEntry = (volume: ParsedNmlVolume) => {
            if (volume.dataZipLocation == null) return null;
            const path = resolvePath(volume.dataZipLocation);
            return dataZipEntries.find((entry: Entry) => entry.filename === path) ?? null;
          };

          let volumes = parsedNml.volumes;
          let dataZipEntryByVolume = new Map(volumes.map((v) => [v, findDataZipEntry(v)]));
          if (
            dataZipEntries.length === 1 &&
            volumes.length <= 1 &&
            volumes.every((volume) => volume.editedMappingEdgesLocation == null)
          ) {
            // Support ZIPs whose NML doesn't reference the data ZIP (correctly), e.g. because
            // the files were renamed or the NML predates multiple volume layers.
            if (volumes.length === 0) {
              volumes = [
                {
                  name: null,
                  dataZipLocation: null,
                  editedMappingEdgesLocation: null,
                  segments: [],
                  segmentGroups: [],
                },
              ];
            }
            dataZipEntryByVolume = new Map([[volumes[0], dataZipEntries[0]]]);
          }

          for (const volume of volumes) {
            if (volume.dataZipLocation != null && dataZipEntryByVolume.get(volume) == null) {
              fileWarnings.push({
                message: `The ${describeVolume(volume)} in “${file.name}” references the volume data “${volume.dataZipLocation}”, which is not contained in the ZIP file, so its volume data was not imported.`,
                sticky: true,
              });
            }
          }

          const volumesWithData = volumes.filter((v) => dataZipEntryByVolume.get(v) != null);
          if (volumesWithData.length === 0) {
            return {
              importActions: treeImportActions,
              segmentListImports: getSegmentListImports(volumes, file.name, fileWarnings),
              volumeDataImports: [],
              datasetName: parsedNml.datasetName,
            };
          }

          if (Store.getState().annotation.volumes.length === 0) {
            throw new VolumeImportError(
              "The volume data could not be imported because this annotation does not contain an editable volume layer. To import an annotation that contains volume data, upload it via the dashboard to create a new annotation, or add a volume layer to this annotation first.",
            );
          }

          // Validate everything before importing anything.
          const volumesToImport = volumes.filter(
            (v) => dataZipEntryByVolume.get(v) != null || hasSegmentItems(v),
          );
          const targetTracingsOfVolumes = getTargetTracingsOfVolumes(
            volumesToImport.map((volume) => wrapSegmentItemsIfNeeded(volume, file.name)),
            volumes.length,
          );
          const volumeDataImports: VolumeDataImport[] = [];
          const segmentListImports: SegmentListImport[] = [];
          for (const [index, { volume, volumeTracing }] of targetTracingsOfVolumes.entries()) {
            const dataZipEntry = dataZipEntryByVolume.get(volumesToImport[index]);
            if (dataZipEntry == null) {
              segmentListImports.push({ volume, tracingId: volumeTracing.tracingId });
              continue;
            }
            // The type definitions for getData are inaccurate. It is defined for entries obtained through calling ZipReader.getEntries, see https://github.com/gildas-lormeau/zip.js/issues/371#issuecomment-1272316813
            if (dataZipEntry.getData == null) {
              throw Error(`Could not read “${dataZipEntry.filename}” from the ZIP file.`);
            }
            const dataBlob = await dataZipEntry.getData(new BlobWriter());
            volumeDataImports.push({
              volume,
              dataFile: new File([dataBlob], dataZipEntry.filename),
              tracingId: volumeTracing.tracingId,
            });
          }

          return {
            importActions: treeImportActions,
            segmentListImports,
            volumeDataImports,
            datasetName: parsedNml.datasetName,
          };
        } finally {
          // Always release the reader, even if parsing or the volume import throws.
          await reader.close();
        }
      } catch (error) {
        if (error instanceof NmlParseError || error instanceof VolumeImportError) {
          // These errors carry a helpful, user-facing message and should be shown to the
          // user instead of being replaced by the generic "could not be parsed" message.
          throw error;
        }
        // @ts-expect-error
        console.error(`Tried parsing file "${file.name}" as ZIP but failed. ${error.message}`);
        return undefined;
      }
    };

    const { successes: importResults, errors } = await promiseAllWithErrors(
      files.map(async (file) => {
        const fileWarnings: FileWarnings = [];
        const ext = (last(file.name.split(".")) || "").toLowerCase();

        let tryImportFunctions;
        if (ext === "nml" || ext === "xml")
          tryImportFunctions = [tryParsingFileAsNml, tryParsingFileAsProtobuf];
        else if (ext === "zip") tryImportFunctions = [tryParsingFileAsZip];
        else tryImportFunctions = [tryParsingFileAsProtobuf, tryParsingFileAsNml];

        /* eslint-disable no-await-in-loop */
        for (const importFunction of tryImportFunctions) {
          const maybeImportResult = await importFunction(file, fileWarnings);

          if (maybeImportResult) {
            return { ...maybeImportResult, warnings: fileWarnings, fileName: file.name };
          }
        }

        /* eslint-enable no-await-in-loop */
        throw new Error(`"${file.name}" could not be parsed as NML, protobuf or ZIP.`);
      }),
    );

    if (errors.length > 0) {
      throw errors;
    }

    // All files were parsed and validated. Only now, the volume data is imported on the server,
    // so that a file that can't be parsed doesn't leave the annotation half-imported. The files
    // are imported one after another, because each import creates a new annotation version.
    // If a file fails, the files before it are still applied completely, the files after it not
    // at all.
    const completedResults: typeof importResults = [];
    const importedTracingIds: string[] = [];
    let failure: { fileName: string; error: unknown } | null = null;
    const hasVolumeData = importResults.some((el) => el.volumeDataImports.length > 0);
    let tracingsBeforeImport: VolumeTracing[] = [];
    if (hasVolumeData) {
      await Model.ensureSavedState();
      const storeState = Store.getState();
      if (!mayEditAnnotationLayerSet(storeState)) {
        throw new VolumeImportError(
          getReasonForCantChangeAnnotationLayerSet(storeState) ??
            "Importing volume data is currently not allowed.",
        );
      }
      // Everything is saved, so this equals the server state before the import.
      tracingsBeforeImport = storeState.annotation.volumes;
    }
    for (const result of importResults) {
      try {
        await importVolumeDataOfFile(result.volumeDataImports, importedTracingIds);
      } catch (error) {
        failure = { fileName: result.fileName, error };
        break;
      }
      completedResults.push(result);
    }

    // The imported volume data must be reflected in the viewer before the segment lists of
    // other volumes are applied, because those are merged with the current segments, and the id
    // reservation skips ids of groups that already exist locally.
    let refreshError: unknown = null;
    if (importedTracingIds.length > 0) {
      try {
        await refreshImportedVolumes(importedTracingIds, tracingsBeforeImport);
      } catch (error) {
        console.error(error);
        refreshError = error;
      }
    }

    await applyImportResults(completedResults);

    const errorMessages = [];
    if (failure != null) {
      const reason =
        failure.error instanceof VolumeImportError
          ? failure.error.message
          : extractServerErrorMessage(failure.error);
      const completedFileNames = completedResults.map((el) => `“${el.fileName}”`).join(", ");
      errorMessages.push(
        `“${failure.fileName}” could not be imported: ${reason} ` +
          (completedResults.length > 0
            ? `The files before it were imported completely (${completedFileNames}), the files after it were not imported.`
            : importResults.length > 1
              ? "None of the other files were imported."
              : ""),
      );
    }
    if (refreshError != null) {
      errorMessages.push(
        "The volume data was imported, but the segment list and volume data shown here could not be updated. Please reload the page.",
      );
    }
    if (errorMessages.length > 0) {
      throw new VolumeImportError(errorMessages.join(" ").trim());
    }
  } catch (e) {
    (Array.isArray(e) ? e : [e]).forEach((err) => {
      if (err?.messages != null) {
        // Server errors were already shown to the user by the request module.
        return;
      }
      Toast.error(err.message);
    });
  } finally {
    for (const { message, sticky } of warnings) {
      Toast.warning(message, { sticky });
    }
  }
}
