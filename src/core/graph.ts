/** Graph algorithms over nodes that are plain numbers and edges computed on demand. */
export type Successors = (node: number) => Iterable<number>;

/** Thrown when a search explores more than it was allowed to. */
export class BudgetExceeded extends Error {}

/** Wraps an edge function so that it gives up after producing a given number of edges. */
export class Budget {
  private remaining: number;

  constructor(edges: number) {
    this.remaining = edges;
  }

  spend(amount = 1): void {
    this.remaining -= amount;
    if (this.remaining < 0) throw new BudgetExceeded('The search budget ran out');
  }
}

/**
 * Tarjan's strongly connected components, written with an explicit stack because product
 * graphs are deep enough to overflow the call stack.
 */
export function components(roots: Iterable<number>, successors: Successors): number[][] {
  const order = new Map<number, number>();
  const lowest = new Map<number, number>();
  const open: number[] = [];
  const isOpen = new Set<number>();
  const result: number[][] = [];

  const enter = (node: number) => {
    order.set(node, order.size);
    lowest.set(node, order.get(node)!);
    open.push(node);
    isOpen.add(node);
    return { node, edges: successors(node)[Symbol.iterator]() };
  };

  for (const root of roots) {
    if (order.has(root)) continue;
    const path = [enter(root)];
    while (path.length > 0) {
      const { node, edges } = path.at(-1)!;
      const edge = edges.next();
      if (!edge.done) {
        const target = edge.value;
        if (!order.has(target)) path.push(enter(target));
        else if (isOpen.has(target)) lowest.set(node, Math.min(lowest.get(node)!, order.get(target)!));
        continue;
      }
      path.pop();
      const parent = path.at(-1);
      if (parent) {
        lowest.set(parent.node, Math.min(lowest.get(parent.node)!, lowest.get(node)!));
      }
      if (lowest.get(node) === order.get(node)) {
        const members = open.splice(open.indexOf(node));
        for (const member of members) isOpen.delete(member);
        result.push(members);
      }
    }
  }
  return result;
}

/**
 * The shortest path with at least one edge from `start` to a goal, as the nodes after `start`.
 */
export function shortestPath(
  start: number,
  isGoal: (node: number) => boolean,
  successors: Successors,
): number[] | null {
  const cameFrom = new Map<number, number>();
  let frontier = [start];
  while (frontier.length > 0) {
    const following: number[] = [];
    for (const node of frontier) {
      for (const target of successors(node)) {
        if (cameFrom.has(target)) continue;
        cameFrom.set(target, node);
        if (isGoal(target)) {
          const path = [target];
          for (let at = node; at !== start; at = cameFrom.get(at)!) path.push(at);
          return path.reverse();
        }
        following.push(target);
      }
    }
    frontier = following;
  }
  return null;
}

export function reachable(start: number, successors: Successors): Set<number> {
  const seen = new Set([start]);
  for (const node of seen) for (const target of successors(node)) seen.add(target);
  return seen;
}
