import { MAX_CATEGORY_DEPTH, type CategoryNode } from '@commerce/contracts';

/** A node with where it stands: its parent (null = top level) and its place among the siblings. */
export type TreeRow = { node: CategoryNode; parentId: string | null; index: number };
/** A gap among the children of `parentId`: before the child that is at `index` now. */
export type Place = { parentId: string | null; index: number };
export type DropZone = 'before' | 'inside' | 'after';
/** One `category.move`: `index` counts the siblings without the moved node. */
export type Move = { id: string; parentId: string | null; index: number };
export type Refusal = 'cycle' | 'depth';

/** Every node, parents before their children. */
export function allRows(nodes: readonly CategoryNode[], parentId: string | null = null): TreeRow[] {
  return nodes.flatMap((node, index) => [
    { node, parentId, index },
    ...allRows(node.children, node.id),
  ]);
}

/** The rows on screen: the children of closed nodes are left out. */
export function visibleRows(rows: readonly TreeRow[], open: ReadonlySet<string>): TreeRow[] {
  const shown = new Set<string>();
  return rows.filter(({ node, parentId }) => {
    const visible = parentId === null || (shown.has(parentId) && open.has(parentId));
    if (visible) shown.add(node.id);
    return visible;
  });
}

/** The ids above a node, nearest first. */
export function ancestorsOf(rows: readonly TreeRow[], id: string): string[] {
  const parents = new Map(rows.map((row) => [row.node.id, row.parentId]));
  const found: string[] = [];
  for (let at = parents.get(id); at !== null && at !== undefined; at = parents.get(at)) {
    found.push(at);
  }
  return found;
}

/** §12.1.1 search: the matches and the nodes above them. */
export function searchRows(
  rows: readonly TreeRow[],
  query: string,
): { rows: TreeRow[]; matches: Set<string> } {
  const wanted = query.trim().toLocaleLowerCase();
  const matches = new Set(
    rows
      .filter(
        ({ node }) => node.name.toLocaleLowerCase().includes(wanted) || node.slug.includes(wanted),
      )
      .map(({ node }) => node.id),
  );
  const kept = new Set([...matches].flatMap((id) => [id, ...ancestorsOf(rows, id)]));
  return { rows: rows.filter(({ node }) => kept.has(node.id)), matches };
}

/** The chosen nodes without those that move along with a chosen ancestor, in tree order. */
export function topmost(rows: readonly TreeRow[], ids: ReadonlySet<string>): string[] {
  return rows
    .filter(({ node }) => ids.has(node.id) && !ancestorsOf(rows, node.id).some((id) => ids.has(id)))
    .map(({ node }) => node.id);
}

const levels = (node: CategoryNode): number =>
  1 + node.children.reduce((most, child) => Math.max(most, levels(child)), 0);

/** Why the nodes cannot go under `parentId`, or null when they can (BR-F08-13, BR-F08-14). */
export function refusalOf(
  rows: readonly TreeRow[],
  ids: readonly string[],
  parentId: string | null,
): Refusal | null {
  if (parentId === null) return null;
  const above = ancestorsOf(rows, parentId);
  if (ids.includes(parentId) || above.some((id) => ids.includes(id))) return 'cycle';
  const deepest = rows
    .filter(({ node }) => ids.includes(node.id))
    .reduce((most, { node }) => Math.max(most, levels(node)), 0);
  return above.length + 1 + deepest > MAX_CATEGORY_DEPTH ? 'depth' : null;
}

/** The place a drop on a row means; under an open node, "after" is its first child. */
export function placeOf(row: TreeRow, zone: DropZone, open: ReadonlySet<string>): Place {
  if (zone === 'inside') return { parentId: row.node.id, index: row.node.children.length };
  if (zone === 'before') return { parentId: row.parentId, index: row.index };
  return row.node.children.length > 0 && open.has(row.node.id)
    ? { parentId: row.node.id, index: 0 }
    : { parentId: row.parentId, index: row.index + 1 };
}

/** The tree after one move. */
export function withMove(nodes: readonly CategoryNode[], move: Move): CategoryNode[] {
  const moved = allRows(nodes).find(({ node }) => node.id === move.id)?.node;
  if (!moved) return [...nodes];
  const shift = (node: CategoryNode, depth: number): CategoryNode => ({
    ...node,
    depth,
    children: node.children.map((child) => shift(child, depth + 1)),
  });
  const rebuild = (
    children: readonly CategoryNode[],
    parentId: string | null,
    depth: number,
  ): CategoryNode[] => {
    const next = children
      .filter((child) => child.id !== move.id)
      .map((child) => {
        const under = rebuild(child.children, child.id, depth + 1);
        return { ...child, children: under, children_count: under.length };
      });
    if (parentId === move.parentId) next.splice(move.index, 0, shift(moved, depth));
    return next;
  };
  return rebuild(nodes, null, 0);
}

/**
 * The moves that bring `ids` (topmost, in tree order) to one place, one after the other, and those
 * that take them back.
 */
export function planMoves(
  nodes: readonly CategoryNode[],
  ids: readonly string[],
  place: Place,
): { moves: Move[]; undo: Move[] } {
  const { parentId } = place;
  const childrenIn = (tree: readonly CategoryNode[]) =>
    allRows(tree).filter((row) => row.parentId === parentId);
  // The moved nodes line up before the first sibling after the place that stays where it is.
  const anchor = childrenIn(nodes).find(
    (row) => row.index >= place.index && !ids.includes(row.node.id),
  )?.node.id;
  const moves: Move[] = [];
  const undo: Move[] = [];
  let tree: readonly CategoryNode[] = nodes;
  for (const id of ids) {
    const from = allRows(tree).find(({ node }) => node.id === id);
    if (!from) continue;
    const others = childrenIn(tree).filter(({ node }) => node.id !== id);
    const at = others.findIndex(({ node }) => node.id === anchor);
    const index = at === -1 ? others.length : at;
    if (from.parentId === parentId && from.index === index) continue;
    moves.push({ id, parentId, index });
    undo.unshift({ id, parentId: from.parentId, index: from.index });
    tree = withMove(tree, { id, parentId, index });
  }
  return { moves, undo };
}

/** The keyboard moves of §12.1.1, null where the node cannot go that way. */
export function keyboardPlace(
  rows: readonly TreeRow[],
  id: string,
  way: 'up' | 'down' | 'in' | 'out',
): Place | null {
  const row = rows.find(({ node }) => node.id === id);
  if (!row) return null;
  const siblings = rows.filter((other) => other.parentId === row.parentId);
  if (way === 'up')
    return row.index === 0 ? null : { parentId: row.parentId, index: row.index - 1 };
  if (way === 'down') {
    return row.index + 1 >= siblings.length
      ? null
      : { parentId: row.parentId, index: row.index + 2 };
  }
  if (way === 'in') {
    const previous = siblings[row.index - 1];
    return previous ? { parentId: previous.node.id, index: previous.node.children.length } : null;
  }
  const parent = rows.find(({ node }) => node.id === row.parentId);
  return parent ? { parentId: parent.parentId, index: parent.index + 1 } : null;
}
