export interface DependencyNode {
  id: string;
  blockedBy: readonly string[];
}

export type DependencyGraph =
  | readonly DependencyNode[]
  | ReadonlyMap<string, readonly string[]>
  | Readonly<Record<string, readonly string[]>>;

function buildAdjacency(graph: DependencyGraph): (id: string) => readonly string[] {
  if (Array.isArray(graph)) {
    const map = new Map<string, readonly string[]>();
    for (const node of graph as readonly DependencyNode[]) {
      map.set(node.id, node.blockedBy);
    }
    return (id) => map.get(id) ?? [];
  }
  if (graph instanceof Map) {
    const map = graph as ReadonlyMap<string, readonly string[]>;
    return (id) => map.get(id) ?? [];
  }
  const record = graph as Readonly<Record<string, readonly string[]>>;
  return (id) => (Object.prototype.hasOwnProperty.call(record, id) ? (record[id] ?? []) : []);
}

/**
 * Returns true when adding the edge `nodeId blockedBy blockerId` would create a
 * dependency cycle, i.e. nodeId is already reachable from blockerId by following
 * blockedBy edges (or the two ids are identical).
 */
export function wouldCreateDependencyCycle(
  graph: DependencyGraph,
  nodeId: string,
  blockerId: string,
): boolean {
  if (nodeId === blockerId) return true;

  const neighbors = buildAdjacency(graph);
  const visited = new Set<string>();
  const stack: string[] = [blockerId];

  while (stack.length > 0) {
    const current = stack.pop();
    if (current === undefined) break;
    if (visited.has(current)) continue;
    visited.add(current);

    for (const next of neighbors(current)) {
      if (next === nodeId) return true;
      if (!visited.has(next)) stack.push(next);
    }
  }

  return false;
}
