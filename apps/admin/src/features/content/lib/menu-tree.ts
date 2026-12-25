import type { MenuItem, MenuItemInput, MenuLinkType } from '@commerce/contracts';

/** One row of the menu editor: the tree in pre-order with its depth (F21 §12.6). */
export type MenuRow = {
  /** Local key; `id` is the saved item id. */
  key: string;
  id: string | undefined;
  depth: number;
  name: string;
  link_type: MenuLinkType;
  target_id: string | null;
  target_label: string | null;
  url: string;
  open_in_new_tab: boolean;
  is_visible: boolean;
  use_target_name: boolean;
};

let counter = 0;
export const newKey = () => `new-${String((counter += 1))}`;

export function rowsFromTree(items: readonly MenuItem[], depth = 0): MenuRow[] {
  return items.flatMap((item) => [
    {
      key: item.id,
      id: item.id,
      depth,
      name: item.name,
      link_type: item.link_type,
      target_id: item.target?.id ?? null,
      target_label: item.target ? item.name : null,
      url: item.url ?? '',
      open_in_new_tab: item.open_in_new_tab,
      is_visible: item.is_visible,
      use_target_name: item.use_target_name,
    },
    ...rowsFromTree(item.children, depth + 1),
  ]);
}

/** The rows back to the nested input of `menu.replace_tree`. */
export function treeFromRows(rows: readonly MenuRow[]): MenuItemInput[] {
  const roots: MenuItemInput[] = [];
  const stack: { depth: number; node: MenuItemInput }[] = [];
  for (const row of rows) {
    const node: MenuItemInput = {
      ...(row.id === undefined ? {} : { id: row.id }),
      name: row.name.trim(),
      link_type: row.link_type,
      ...(row.link_type === 'url' ? { url: row.url.trim() } : {}),
      ...(row.link_type !== 'url' && row.link_type !== 'none' ? { target_id: row.target_id } : {}),
      open_in_new_tab: row.open_in_new_tab,
      is_visible: row.is_visible,
      use_target_name: row.use_target_name,
      children: [],
    };
    while (stack.length > 0 && (stack.at(-1)?.depth ?? 0) >= row.depth) stack.pop();
    const parent = stack.at(-1);
    if (parent) parent.node.children?.push(node);
    else roots.push(node);
    stack.push({ depth: row.depth, node });
  }
  return roots;
}

type Nested = { depth: number };

/** The index range of a row and its subtree. */
function subtree(rows: readonly Nested[], index: number): [number, number] {
  const depth = rows[index]?.depth ?? 0;
  let end = index + 1;
  while (end < rows.length && (rows[end]?.depth ?? 0) > depth) end += 1;
  return [index, end];
}

/** Indents a row (and its subtree) under its previous sibling, within `maxDepth`. */
export function indent<Row extends Nested>(
  rows: readonly Row[],
  index: number,
  maxDepth: number,
): Row[] {
  const row = rows[index];
  const previous = rows[index - 1];
  if (!row || !previous || previous.depth < row.depth) return [...rows];
  const [start, end] = subtree(rows, index);
  const deepest = Math.max(...rows.slice(start, end).map((r) => r.depth));
  if (deepest + 1 >= maxDepth) return [...rows];
  return rows.map((r, i) => (i >= start && i < end ? { ...r, depth: r.depth + 1 } : r));
}

/** Moves a row (and its subtree) one level up. */
export function outdent<Row extends Nested>(rows: readonly Row[], index: number): Row[] {
  const row = rows[index];
  if (!row || row.depth === 0) return [...rows];
  const [start, end] = subtree(rows, index);
  return rows.map((r, i) => (i >= start && i < end ? { ...r, depth: r.depth - 1 } : r));
}

/** Swaps a row (and its subtree) with its previous (`-1`) or next (`1`) sibling. */
export function move<Row extends Nested>(
  rows: readonly Row[],
  index: number,
  direction: -1 | 1,
): Row[] {
  const row = rows[index];
  if (!row) return [...rows];
  const [start, end] = subtree(rows, index);
  if (direction === -1) {
    let sibling = start - 1;
    while (sibling >= 0 && (rows[sibling]?.depth ?? 0) > row.depth) sibling -= 1;
    if (sibling < 0 || rows[sibling]?.depth !== row.depth) return [...rows];
    return [
      ...rows.slice(0, sibling),
      ...rows.slice(start, end),
      ...rows.slice(sibling, start),
      ...rows.slice(end),
    ];
  }
  if (rows[end]?.depth !== row.depth) return [...rows];
  const [, siblingEnd] = subtree(rows, end);
  return [
    ...rows.slice(0, start),
    ...rows.slice(end, siblingEnd),
    ...rows.slice(start, end),
    ...rows.slice(siblingEnd),
  ];
}

/** Removes a row and its subtree. */
export function remove(rows: readonly MenuRow[], index: number): MenuRow[] {
  const [start, end] = subtree(rows, index);
  return [...rows.slice(0, start), ...rows.slice(end)];
}
