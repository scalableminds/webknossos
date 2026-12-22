import { keys } from "libs/utils";
import groupBy from "lodash-es/groupBy";
import type { APIConnectomeFile } from "types/api_types";
import type { Vector3 } from "viewer/constants";

export const directionCaptions = { in: "Incoming", out: "Outgoing" };
export const directions = keys(directionCaptions);
export type SynapseDirection = keyof typeof directionCaptions;
export type Synapse = {
  id: number;
  position: Vector3;
  type: string;
} & ({ src: bigint; dst?: bigint } | { src?: bigint; dst: bigint });

export type ConnectomeData = {
  // A direction filter can remove either property.
  agglomerates: Record<string, Partial<Record<SynapseDirection, number[]>>>;
  synapses: Record<number, Synapse>;
  connectomeFile: APIConnectomeFile;
};

export function getPartnerId(synapse: Synapse, direction: SynapseDirection) {
  const id = direction === "in" ? synapse.src : synapse.dst;
  if (id == null)
    throw new Error(`Missing partner for ${directionCaptions[direction]} synapse ${synapse.id}`);
  return id;
}

export type TreeNode = {
  key: string;
  title: string;
  children?: TreeNode[];
  checkable?: boolean;
  selectable?: boolean;
  data:
    | { type: "segment"; id: bigint; isPartner: boolean }
    | { type: "direction" }
    | { type: "synapse"; synapse: Synapse };
};

// An agglomerate can be both a root and a partner of several other roots.
// Index its occurrences while building the visible tree so checking a segment
// doesn't need to traverse the synapses or parse a row key.
export function buildSynapseTree({ agglomerates, synapses }: ConnectomeData) {
  const keysById = new Map<bigint, string[]>();
  const expandableKeys: string[] = [];
  function segment(id: bigint, key: string, isPartner: boolean): TreeNode {
    const occurrences = keysById.get(id);
    if (occurrences) occurrences.push(key);
    else keysById.set(id, [key]);
    expandableKeys.push(key);
    return { key, title: `Segment ${id}`, data: { type: "segment", id, isPartner } };
  }

  const nodes = Object.entries(agglomerates).map(([rootId, connections]) => {
    const root = segment(BigInt(rootId), `segment;${rootId};`, false);
    root.children = directions
      .filter((direction) => connections[direction] != null)
      .map((direction): TreeNode => {
        const key = `${direction};segment;${rootId};`;
        expandableKeys.push(key);
        const visible = (connections[direction] ?? [])
          .map((id) => synapses[id])
          .filter((s) => s != null);
        const byPartner = groupBy(visible, (synapse) =>
          getPartnerId(synapse, direction).toString(),
        );
        const children = Object.entries(byPartner).map(([partnerId, group]) => {
          const partner = segment(
            BigInt(partnerId),
            `segment;${partnerId};${direction};${rootId};`,
            true,
          );
          partner.children = group.map(
            (synapse): TreeNode => ({
              key: `synapse;${synapse.id};${direction};`,
              title: `Synapse ${synapse.id}`,
              data: { type: "synapse", synapse },
              checkable: false,
            }),
          );
          return partner;
        });
        return {
          key,
          title: `${directionCaptions[direction]} Synapses`,
          data: { type: "direction" },
          children,
          checkable: false,
          selectable: false,
        };
      });
    return root;
  });

  return {
    nodes,
    expandableKeys,
    checkedKeysFor: (ids: bigint[]) => ids.flatMap((id) => keysById.get(id) ?? []),
  };
}
