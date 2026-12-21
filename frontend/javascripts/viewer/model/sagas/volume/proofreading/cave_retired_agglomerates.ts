/*
 * CAVE never reuses a root id: once an edit retired an agglomerate id, the id names no current
 * agglomerate anymore. Meshes and segment items that are requested for such an id after the edit
 * are dropped. Such requests come from work that started before the edit and finishes after it,
 * e.g. a mesh load of the segment that was selected for the edit.
 */
const retiredIdsByLayer = new Map<string, Set<bigint>>();

export function markCaveAgglomeratesAsRetired(layerName: string, ids: Iterable<bigint>): void {
  let retiredIds = retiredIdsByLayer.get(layerName);
  if (retiredIds == null) {
    retiredIds = new Set();
    retiredIdsByLayer.set(layerName, retiredIds);
  }
  for (const id of ids) {
    retiredIds.add(id);
  }
}

export function isRetiredCaveAgglomerate(layerName: string, id: bigint): boolean {
  return retiredIdsByLayer.get(layerName)?.has(id) ?? false;
}
