import { useEffect, useMemo, useRef } from "react";
import { getConnectomeDataForLayer } from "viewer/model/accessors/connectome_accessor";
import { getTreeNameForAgglomerateTree } from "viewer/model/accessors/skeletontracing_accessor";
import {
  addConnectomeTreesAction,
  deleteConnectomeTreesAction,
  loadConnectomeAgglomerateTreeAction,
  removeConnectomeAgglomerateTreeAction,
  setConnectomeTreesVisibilityAction,
} from "viewer/model/actions/connectome_actions";
import { type MutableTree, MutableTreeMap } from "viewer/model/types/tree_types";
import Store from "viewer/store";
import {
  type AgglomerateTreeSnapshot,
  computeAgglomerateTreeDiff,
  computeSynapseTreeDiff,
  getAgglomerateIdsFromConnectomeData,
  getAgglomerateTreeSnapshot,
  getTreeNameForSynapse,
  synapseNodeCreator,
  synapseTreeCreator,
} from "viewer/view/right_border_tabs/connectome_tab/connectome_data_utils";
import type { ConnectomeData } from "viewer/view/right_border_tabs/connectome_tab/synapse_tree_data";

// Create a mapping from tree name to tree object that works with DiffableMap
const getTreeNameToTree = (trees: MutableTreeMap): Record<string, MutableTree> => {
  const treeNameToTree: Record<string, MutableTree> = {};
  for (const tree of trees.values()) {
    treeNameToTree[tree.name] = tree;
  }
  return treeNameToTree;
};

// Keeps the synapse trees (single-node trees at the synapse positions) in sync
// with the filtered connectome data by adding/deleting trees as synapses
// appear/disappear.
export function useSynapseTreeSync(
  layerName: string | null | undefined,
  filteredConnectomeData: ConnectomeData | null | undefined,
) {
  const prevRef = useRef<{
    layerName: string | null | undefined;
    data: ConnectomeData | null | undefined;
  }>({ layerName: null, data: null });

  useEffect(() => {
    const prev = prevRef.current;
    prevRef.current = { layerName, data: filteredConnectomeData };
    // A new layer starts with an empty skeleton, so diff against nothing.
    const prevFilteredConnectomeData = prev.layerName === layerName ? prev.data : null;
    if (prevFilteredConnectomeData === filteredConnectomeData) return;
    if (layerName == null) return;

    const { deletedSynapseIds, addedSynapseIds } = computeSynapseTreeDiff(
      prevFilteredConnectomeData,
      filteredConnectomeData,
    );

    const skeleton = getConnectomeDataForLayer(Store.getState(), layerName).skeleton;
    if (skeleton == null) return;
    const treeNameToTree = getTreeNameToTree(skeleton.trees);

    if (deletedSynapseIds.length > 0) {
      const treeIdsToDelete: number[] = [];
      deletedSynapseIds.forEach((synapseId) => {
        const tree = treeNameToTree[getTreeNameForSynapse(synapseId)];

        if (tree != null) {
          treeIdsToDelete.push(tree.treeId);
        }
      });

      if (treeIdsToDelete.length) {
        Store.dispatch(deleteConnectomeTreesAction(treeIdsToDelete, layerName));
      }
    }

    if (addedSynapseIds.length > 0 && filteredConnectomeData != null) {
      const { synapses } = filteredConnectomeData;
      const newTrees = new MutableTreeMap();

      for (const synapseId of addedSynapseIds) {
        const synapseTree = synapseTreeCreator(synapseId, synapses[synapseId].type);
        synapseTree.nodes.mutableSet(
          synapseId,
          synapseNodeCreator(synapseId, synapses[synapseId].position),
        );
        newTrees.mutableSet(synapseId, synapseTree);
      }

      Store.dispatch(addConnectomeTreesAction(newTrees, layerName));
    }
  }, [filteredConnectomeData, layerName]);
}

const emptyAgglomerateTreeSnapshot: AgglomerateTreeSnapshot = {
  mappingName: undefined,
  allIds: [],
  visibleIds: [],
};

// Keeps the agglomerate trees in sync with the connectome data and the checked
// state of the synapse tree by loading/removing agglomerate skeletons and toggling
// their visibility.
export function useAgglomerateTreeSync(
  layerName: string | null | undefined,
  connectomeData: ConnectomeData | null,
  filteredConnectomeData: ConnectomeData | null,
  checkedIds: bigint[],
) {
  // The graph changes on fetch/filter, but toggling a checkbox only changes checkedIds.
  const allIds = useMemo(
    () => getAgglomerateIdsFromConnectomeData(connectomeData),
    [connectomeData],
  );
  const filteredIds = useMemo(
    () =>
      new Set(
        filteredConnectomeData === connectomeData
          ? allIds
          : getAgglomerateIdsFromConnectomeData(filteredConnectomeData),
      ),
    [connectomeData, filteredConnectomeData, allIds],
  );
  const mappingName = connectomeData?.connectomeFile.mappingName;
  const prevRef = useRef<{
    layerName: string | null | undefined;
    snapshot: AgglomerateTreeSnapshot;
  }>({ layerName: null, snapshot: emptyAgglomerateTreeSnapshot });
  useEffect(() => {
    // A new layer starts with an empty skeleton, so diff against nothing.
    const prev =
      prevRef.current.layerName === layerName
        ? prevRef.current.snapshot
        : emptyAgglomerateTreeSnapshot;
    const current = getAgglomerateTreeSnapshot(mappingName, allIds, filteredIds, checkedIds);
    prevRef.current = { layerName, snapshot: current };
    if (layerName == null) return;

    const { deletedAgglomerateIds, hiddenAgglomerateIds, addedAgglomerateIds } =
      computeAgglomerateTreeDiff(prev, current);

    if (deletedAgglomerateIds.length && prev.mappingName != null) {
      for (const agglomerateId of deletedAgglomerateIds) {
        // The check whether these skeleton were actually loaded and need to be removed is done by the saga
        Store.dispatch(
          removeConnectomeAgglomerateTreeAction(layerName, prev.mappingName, agglomerateId),
        );
      }
    }

    const skeleton = getConnectomeDataForLayer(Store.getState(), layerName).skeleton;
    if (skeleton == null) return;
    const treeNameToTree = getTreeNameToTree(skeleton.trees);

    if (hiddenAgglomerateIds.length && prev.mappingName != null) {
      const mappingName = prev.mappingName;

      // Hide agglomerates that are no longer visible, in a single batched action
      const treeIdsToHide = hiddenAgglomerateIds
        .map(
          (agglomerateId) =>
            treeNameToTree[getTreeNameForAgglomerateTree(agglomerateId, mappingName)]?.treeId,
        )
        .filter((treeId) => treeId != null);

      if (treeIdsToHide.length) {
        Store.dispatch(setConnectomeTreesVisibilityAction(treeIdsToHide, false, layerName));
      }
    }

    if (addedAgglomerateIds.length && mappingName != null) {
      const treeIdsToShow: number[] = [];

      for (const agglomerateId of addedAgglomerateIds) {
        // Show agglomerates that were made visible
        const treeName = getTreeNameForAgglomerateTree(agglomerateId, mappingName);
        const tree = treeNameToTree[treeName];

        // If the tree was already loaded, make it visible, otherwise load it
        if (tree != null) {
          treeIdsToShow.push(tree.treeId);
        } else {
          Store.dispatch(
            loadConnectomeAgglomerateTreeAction(layerName, mappingName, agglomerateId),
          );
        }
      }

      if (treeIdsToShow.length) {
        Store.dispatch(setConnectomeTreesVisibilityAction(treeIdsToShow, true, layerName));
      }
    }
  }, [mappingName, allIds, filteredIds, checkedIds, layerName]);
}
