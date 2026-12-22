import {
  getSynapseDestinations,
  getSynapsePositions,
  getSynapseSources,
  getSynapsesOfAgglomerates,
  getSynapseTypes,
} from "admin/rest_api";
import { stringToAntdColorPresetRgb } from "libs/colors";
import DiffableMap from "libs/diffable_map";
import Toast from "libs/toast";
import { diffArrays, map3, safeZipObject, unique } from "libs/utils";
import type { APIConnectomeFile, APIDataset, APISegmentationLayer } from "types/api_types";
import Constants, { TreeTypeEnum, type Vector3 } from "viewer/constants";
import EdgeCollection from "viewer/model/edge_collection";
import type { MutableNode, MutableTree } from "viewer/model/types/tree_types";
import { getBaseSegmentationName } from "viewer/view/right_border_tabs/segments_tab/segments_view_helper";
import { type ConnectomeData, directions, getPartnerId } from "./synapse_tree_data";

export const getSynapseIdsFromConnectomeData = (connectomeData: ConnectomeData): Array<number> => {
  // Since the synapse direction filter filters the agglomerates' in/out keys and the synapse type filter
  // filters the synapses object, the two effectively need to be unioned and only the synapse ids
  // that occur in one of the agglomerates' in/out arrays as well as in the synapses object need to be returned.
  const { synapses, agglomerates } = connectomeData;
  return unique(
    Object.values(agglomerates).flatMap(({ in: inSynapses = [], out: outSynapses = [] }) =>
      inSynapses.concat(outSynapses),
    ),
  ).filter((synapseId) => synapses[synapseId]);
};

export const getAgglomerateIdsFromConnectomeData = (
  connectomeData: ConnectomeData | null,
): Array<bigint> => {
  if (!connectomeData) return [];
  const { synapses, agglomerates } = connectomeData;
  const ids = new Set(Object.keys(agglomerates).map(BigInt));
  // Direction filters remove branches and type filters remove synapses.
  for (const connections of Object.values(agglomerates)) {
    for (const direction of directions) {
      for (const id of connections[direction] ?? []) {
        const synapse = synapses[id];
        if (synapse) ids.add(getPartnerId(synapse, direction));
      }
    }
  }
  return [...ids];
};

export const getTreeNameForSynapse = (synapseId: number): string => `synapse-${synapseId}`;

export const synapseTreeCreator = (synapseId: number, synapseType: string): MutableTree => ({
  name: getTreeNameForSynapse(synapseId),
  treeId: synapseId,
  nodes: new DiffableMap(),
  timestamp: Date.now(),
  color: map3((el) => el / 255, stringToAntdColorPresetRgb(synapseType)),
  branchPoints: [],
  edges: new EdgeCollection(),
  comments: [],
  isVisible: true,
  groupId: null,
  type: TreeTypeEnum.DEFAULT,
  edgesAreVisible: true,
  metadata: [],
});

export const synapseNodeCreator = (synapseId: number, synapsePosition: Vector3): MutableNode => ({
  untransformedPosition: synapsePosition,
  radius: Constants.DEFAULT_NODE_RADIUS,
  rotation: [0, 0, 0],
  viewport: 0,
  mag: 0,
  id: synapseId,
  timestamp: Date.now(),
  bitDepth: 8,
  interpolation: false,
  // Don't assume any additionalCoordinates here, because no 4D connectomes are
  // known yet. Also see https://github.com/scalableminds/webknossos/issues/7229.
  additionalCoordinates: null,
});

export function ensureTypeToString(synapseTypesAndNames: {
  synapseTypes: number[];
  typeToString: string[];
}) {
  const { synapseTypes, typeToString } = synapseTypesAndNames;

  if (typeToString.length === 0) {
    Toast.error(`Couldn't read synapseTypes mapping. Please add a json file (name should be equal to connectome file name) containing the synapseTypes next to the connectome file.
The format should be: \`{
  "synapse_type_names": [ "type1", "type2", ... ]
}\``);
    // Create mocked synapse type strings
    const largestSynapseTypeId = Math.max(...synapseTypes);
    const mockedTypeToString = [...Array(largestSynapseTypeId + 1).keys()].map(
      (i) => `type${i + 1}`,
    );
    return {
      synapseTypes,
      typeToString: mockedTypeToString,
    };
  }

  return synapseTypesAndNames;
}

export type ConnectomeFetchResult = {
  connectomeData: ConnectomeData;
  availableSynapseTypes: Array<string>;
};

export async function fetchConnectomeData(
  dataset: APIDataset,
  segmentationLayer: APISegmentationLayer,
  connectomeFile: APIConnectomeFile,
  activeAgglomerateIds: Array<bigint>,
): Promise<ConnectomeFetchResult> {
  const fetchProperties: [string, APIDataset, string, string] = [
    dataset.dataStore.url,
    dataset,
    getBaseSegmentationName(segmentationLayer),
    connectomeFile.connectomeFileName,
  ];
  const synapsesOfAgglomerates = await getSynapsesOfAgglomerates(
    ...fetchProperties,
    activeAgglomerateIds,
  );

  if (synapsesOfAgglomerates.length !== activeAgglomerateIds.length) {
    throw new Error(
      `Requested synapses of ${activeAgglomerateIds.length} agglomerate(s), but got synapses for ${synapsesOfAgglomerates.length} agglomerate(s).`,
    );
  }

  // Uniquify synapses to avoid requesting data multiple times
  const allInSynapseIds = unique(synapsesOfAgglomerates.flatMap((connections) => connections.in));
  const allOutSynapseIds = unique(synapsesOfAgglomerates.flatMap((connections) => connections.out));
  const allSynapseIds = unique([...allInSynapseIds, ...allOutSynapseIds]);
  const [synapseSources, synapseDestinations, synapsePositions, synapseTypesAndNames] =
    await Promise.all([
      getSynapseSources(...fetchProperties, allInSynapseIds),
      getSynapseDestinations(...fetchProperties, allOutSynapseIds),
      getSynapsePositions(...fetchProperties, allSynapseIds),
      getSynapseTypes(...fetchProperties, allSynapseIds),
    ]);
  // Ideally, the backend would send the typeToString mapping from the hdf5 file.
  // However, the used jhdf5 library seems to have a bug which makes it impossible to read
  // hdf5 array attributes which is why this information is read from a json file, instead.
  // Since it's easy to forget to create the json file, this code exists to act as a fail-safe.
  const { synapseTypes, typeToString } = ensureTypeToString(synapseTypesAndNames);

  const agglomerates = safeZipObject(
    activeAgglomerateIds.map((id) => id.toString()),
    synapsesOfAgglomerates,
  );
  const synapseIdToSource = safeZipObject(allInSynapseIds, synapseSources);
  const synapseIdToDestination = safeZipObject(allOutSynapseIds, synapseDestinations);
  const synapseIdToPosition = safeZipObject(allSynapseIds, synapsePositions);
  const synapseIdToType = safeZipObject(allSynapseIds, synapseTypes);

  const synapseObjects = allSynapseIds.map((synapseId) => ({
    id: synapseId,
    src: synapseIdToSource[synapseId],
    dst: synapseIdToDestination[synapseId],
    position: synapseIdToPosition[synapseId],
    type: typeToString[synapseIdToType[synapseId]],
  }));

  const synapses = safeZipObject(allSynapseIds, synapseObjects);

  const connectomeData = {
    agglomerates,
    synapses,
    connectomeFile,
  };
  return {
    connectomeData,
    availableSynapseTypes: typeToString,
  };
}

export function computeSynapseTreeDiff(
  prevFilteredConnectomeData: ConnectomeData | null | undefined,
  filteredConnectomeData: ConnectomeData | null | undefined,
): { deletedSynapseIds: Array<number>; addedSynapseIds: Array<number> } {
  const prevFilteredSynapseIds =
    prevFilteredConnectomeData != null
      ? getSynapseIdsFromConnectomeData(prevFilteredConnectomeData)
      : [];
  const filteredSynapseIds =
    filteredConnectomeData != null ? getSynapseIdsFromConnectomeData(filteredConnectomeData) : [];

  const connectomeFileChanged =
    prevFilteredConnectomeData != null &&
    filteredConnectomeData != null &&
    prevFilteredConnectomeData.connectomeFile !== filteredConnectomeData.connectomeFile;

  if (connectomeFileChanged) {
    // If the connectome file has changed, all existing trees need to be removed and all non-existing
    // trees need to be newly added. Otherwise, synapse IDs of one connectome file would get mixed up
    // with synapse IDs from the other.
    return {
      deletedSynapseIds: prevFilteredSynapseIds,
      addedSynapseIds: filteredSynapseIds,
    };
  }

  // Find out which synapses were deleted and which were added
  const { onlyA: deletedSynapseIds, onlyB: addedSynapseIds } = diffArrays(
    prevFilteredSynapseIds,
    filteredSynapseIds,
  );
  return {
    deletedSynapseIds,
    addedSynapseIds,
  };
}

export type AgglomerateTreeSnapshot = {
  mappingName: string | undefined;
  allIds: bigint[];
  visibleIds: bigint[];
};

export function getAgglomerateTreeSnapshot(
  mappingName: string | undefined,
  allIds: bigint[],
  filteredIds: Set<bigint>,
  checkedIds: bigint[],
): AgglomerateTreeSnapshot {
  return { mappingName, allIds, visibleIds: checkedIds.filter((id) => filteredIds.has(id)) };
}

export function computeAgglomerateTreeDiff(
  prev: AgglomerateTreeSnapshot,
  current: AgglomerateTreeSnapshot,
) {
  // A different mapping can assign the same ID to a different skeleton.
  if (
    prev.mappingName != null &&
    current.mappingName != null &&
    prev.mappingName !== current.mappingName
  ) {
    return {
      deletedAgglomerateIds: prev.allIds,
      hiddenAgglomerateIds: [],
      addedAgglomerateIds: current.visibleIds,
    };
  }

  const deletedAgglomerateIds =
    prev.allIds === current.allIds ? [] : diffArrays(prev.allIds, current.allIds).onlyA;
  const { onlyA: hiddenAgglomerateIds, onlyB: addedAgglomerateIds } = diffArrays(
    prev.visibleIds,
    current.visibleIds,
  );
  return { deletedAgglomerateIds, hiddenAgglomerateIds, addedAgglomerateIds };
}
