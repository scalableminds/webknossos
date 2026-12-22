import type { APIConnectomeFile } from "types/api_types";
import {
  computeAgglomerateTreeDiff,
  computeSynapseTreeDiff,
  ensureTypeToString,
  getAgglomerateIdsFromConnectomeData,
  getAgglomerateTreeSnapshot,
  getSynapseIdsFromConnectomeData,
} from "viewer/view/right_border_tabs/connectome_tab/connectome_data_utils";
import {
  buildSynapseTree,
  type ConnectomeData,
  type Synapse,
} from "viewer/view/right_border_tabs/connectome_tab/synapse_tree_data";
import { describe, expect, it } from "vitest";

const connectomeFileA: APIConnectomeFile = {
  connectomeFileName: "connectome_a",
  mappingName: "mapping_a",
};
const connectomeFileB: APIConnectomeFile = {
  connectomeFileName: "connectome_b",
  mappingName: "mapping_b",
};
const connectomeFileBWithMappingA: APIConnectomeFile = {
  connectomeFileName: "connectome_b",
  mappingName: "mapping_a",
};

const inSynapse = (id: number, src: bigint): Synapse => ({
  id,
  src,
  dst: undefined,
  position: [0, 0, 0],
  type: "synaptic",
});

const outSynapse = (id: number, dst: bigint): Synapse => ({
  id,
  src: undefined,
  dst,
  position: [0, 0, 0],
  type: "synaptic",
});

// Agglomerate 10 has incoming synapses 1 (from 20) and 2 (from 21),
// and outgoing synapse 3 (to 22).
const connectomeData: ConnectomeData = {
  agglomerates: {
    10: {
      in: [1, 2],
      out: [3],
    },
  },
  synapses: {
    1: inSynapse(1, 20n),
    2: inSynapse(2, 21n),
    3: outSynapse(3, 22n),
  },
  connectomeFile: connectomeFileA,
};

// The same connectome data, but with synapse 2 filtered out (e.g. by synapse type).
const filteredConnectomeData: ConnectomeData = {
  agglomerates: connectomeData.agglomerates,
  synapses: {
    1: connectomeData.synapses[1],
    3: connectomeData.synapses[3],
  },
  connectomeFile: connectomeFileA,
};

describe("getSynapseIdsFromConnectomeData", () => {
  it("returns all synapse ids referenced by the agglomerates", () => {
    expect(getSynapseIdsFromConnectomeData(connectomeData)).toEqual([1, 2, 3]);
  });

  it("omits synapse ids that were filtered from the synapses object", () => {
    expect(getSynapseIdsFromConnectomeData(filteredConnectomeData)).toEqual([1, 3]);
  });

  it("omits synapse ids whose direction was filtered from the agglomerates", () => {
    const directionFiltered: ConnectomeData = {
      ...connectomeData,
      agglomerates: {
        10: {
          in: [1, 2],
        },
      },
    };
    expect(getSynapseIdsFromConnectomeData(directionFiltered)).toEqual([1, 2]);
  });
});

describe("getAgglomerateIdsFromConnectomeData", () => {
  it("returns the top-level agglomerates and all synaptic partners", () => {
    expect(getAgglomerateIdsFromConnectomeData(connectomeData)).toEqual([10n, 20n, 21n, 22n]);
  });

  it("includes zero-valued outgoing partner IDs", () => {
    expect(
      getAgglomerateIdsFromConnectomeData({
        ...connectomeData,
        synapses: { 3: outSynapse(3, 0n) },
      }),
    ).toEqual([10n, 0n]);
  });

  it("omits partners whose synapses were filtered out", () => {
    expect(getAgglomerateIdsFromConnectomeData(filteredConnectomeData)).toEqual([10n, 20n, 22n]);
  });
});

describe("buildSynapseTree", () => {
  it("checks all occurrences of an ID without matching longer IDs with the same prefix", () => {
    const large = 18446744073709551615n;
    const tree = buildSynapseTree({
      ...connectomeData,
      agglomerates: { 10: { in: [1, 2], out: [3] }, [large.toString()]: { in: [], out: [] } },
      synapses: { 1: inSynapse(1, large), 2: inSynapse(2, 100n), 3: outSynapse(3, large) },
    });
    expect(tree.checkedKeysFor([large])).toEqual([
      `segment;${large};in;10;`,
      `segment;${large};out;10;`,
      `segment;${large};`,
    ]);
    expect(tree.checkedKeysFor([10n])).toEqual(["segment;10;"]);
    expect(tree.checkedKeysFor([])).toEqual([]);
  });

  it("restores checked partners when clearing filters", () => {
    const checked = [10n, 21n];
    expect(buildSynapseTree(filteredConnectomeData).checkedKeysFor(checked)).toEqual([
      "segment;10;",
    ]);
    expect(buildSynapseTree(connectomeData).checkedKeysFor(checked)).toEqual([
      "segment;10;",
      "segment;21;in;10;",
    ]);
  });

  it("expands segments and directions but leaves synapses as leaves", () => {
    const tree = buildSynapseTree({
      ...filteredConnectomeData,
      agglomerates: { 10: { in: [1, 2] } },
    });
    expect(tree.expandableKeys).toEqual(["segment;10;", "in;segment;10;", "segment;20;in;10;"]);
    expect(tree.nodes[0].children?.[0].children?.[0].children?.[0].data).toEqual({
      type: "synapse",
      synapse: connectomeData.synapses[1],
    });
  });
});

describe("ensureTypeToString", () => {
  it("passes through a valid typeToString mapping", () => {
    const input = {
      synapseTypes: [0, 1],
      typeToString: ["excitatory", "inhibitory"],
    };
    expect(ensureTypeToString(input)).toBe(input);
  });

  it("creates a mocked mapping if typeToString is empty", () => {
    const { typeToString } = ensureTypeToString({
      synapseTypes: [0, 2],
      typeToString: [],
    });
    expect(typeToString).toEqual(["type1", "type2", "type3"]);
  });
});

describe("computeSynapseTreeDiff", () => {
  it("computes added synapses when starting from no data", () => {
    expect(computeSynapseTreeDiff(null, connectomeData)).toEqual({
      deletedSynapseIds: [],
      addedSynapseIds: [1, 2, 3],
    });
  });

  it("computes deleted synapses when the data is reset", () => {
    expect(computeSynapseTreeDiff(connectomeData, null)).toEqual({
      deletedSynapseIds: [1, 2, 3],
      addedSynapseIds: [],
    });
  });

  it("computes the minimal diff when synapses are filtered", () => {
    expect(computeSynapseTreeDiff(connectomeData, filteredConnectomeData)).toEqual({
      deletedSynapseIds: [2],
      addedSynapseIds: [],
    });
  });

  it("recreates all trees when the connectome file changed", () => {
    const otherFileData: ConnectomeData = {
      ...connectomeData,
      connectomeFile: connectomeFileB,
    };
    // Without a connectome file change, identical synapse ids would yield an empty diff.
    // With one, all trees need to be deleted and recreated to avoid mixing up ids.
    expect(computeSynapseTreeDiff(connectomeData, otherFileData)).toEqual({
      deletedSynapseIds: [1, 2, 3],
      addedSynapseIds: [1, 2, 3],
    });
  });
});

describe("computeAgglomerateTreeDiff", () => {
  const allIds = [10n, 20n, 21n, 22n];

  const snapshot = (
    data: ConnectomeData | null,
    filteredData: ConnectomeData | null,
    checkedIds: bigint[],
  ) =>
    getAgglomerateTreeSnapshot(
      data?.connectomeFile.mappingName,
      getAgglomerateIdsFromConnectomeData(data),
      new Set(getAgglomerateIdsFromConnectomeData(filteredData)),
      checkedIds,
    );
  const emptySnapshot = snapshot(null, null, []);

  it("adds all checked agglomerates when starting from no data", () => {
    expect(
      computeAgglomerateTreeDiff(emptySnapshot, snapshot(connectomeData, connectomeData, allIds)),
    ).toEqual({
      deletedAgglomerateIds: [],
      hiddenAgglomerateIds: [],
      addedAgglomerateIds: [10n, 20n, 21n, 22n],
    });
  });

  it("only adds checked agglomerates that are not filtered out", () => {
    expect(
      computeAgglomerateTreeDiff(
        emptySnapshot,
        snapshot(connectomeData, filteredConnectomeData, allIds),
      ),
    ).toEqual({
      deletedAgglomerateIds: [],
      hiddenAgglomerateIds: [],
      addedAgglomerateIds: [10n, 20n, 22n],
    });
  });

  it("deletes all agglomerates when the data is reset", () => {
    expect(
      computeAgglomerateTreeDiff(snapshot(connectomeData, connectomeData, allIds), emptySnapshot),
    ).toEqual({
      deletedAgglomerateIds: [10n, 20n, 21n, 22n],
      // Deleted agglomerates are also reported as hidden. This is harmless because
      // the deletion is dispatched before the visibility update, which then no-ops.
      hiddenAgglomerateIds: [10n, 20n, 21n, 22n],
      addedAgglomerateIds: [],
    });
  });

  it("hides agglomerates that are unchecked but keeps their trees", () => {
    const idsWithout21 = allIds.filter((id) => id !== 21n);
    expect(
      computeAgglomerateTreeDiff(
        snapshot(connectomeData, connectomeData, allIds),
        snapshot(connectomeData, connectomeData, idsWithout21),
      ),
    ).toEqual({
      deletedAgglomerateIds: [],
      hiddenAgglomerateIds: [21n],
      addedAgglomerateIds: [],
    });
  });

  it("hides agglomerates whose synapses were filtered out", () => {
    expect(
      computeAgglomerateTreeDiff(
        snapshot(connectomeData, connectomeData, allIds),
        snapshot(connectomeData, filteredConnectomeData, allIds),
      ),
    ).toEqual({
      deletedAgglomerateIds: [],
      hiddenAgglomerateIds: [21n],
      addedAgglomerateIds: [],
    });
  });

  it("recreates all trees when the mapping of the connectome file changed", () => {
    const otherMappingData: ConnectomeData = {
      ...connectomeData,
      connectomeFile: connectomeFileB,
    };
    expect(
      computeAgglomerateTreeDiff(
        snapshot(connectomeData, connectomeData, allIds),
        snapshot(otherMappingData, otherMappingData, allIds),
      ),
    ).toEqual({
      deletedAgglomerateIds: [10n, 20n, 21n, 22n],
      hiddenAgglomerateIds: [],
      addedAgglomerateIds: [10n, 20n, 21n, 22n],
    });
  });

  it("reuses the trees when the connectome file changed but the mapping stayed the same", () => {
    const otherFileSameMappingData: ConnectomeData = {
      ...connectomeData,
      connectomeFile: connectomeFileBWithMappingA,
    };
    expect(
      computeAgglomerateTreeDiff(
        snapshot(connectomeData, connectomeData, allIds),
        snapshot(otherFileSameMappingData, otherFileSameMappingData, allIds),
      ),
    ).toEqual({
      deletedAgglomerateIds: [],
      hiddenAgglomerateIds: [],
      addedAgglomerateIds: [],
    });
  });
});
