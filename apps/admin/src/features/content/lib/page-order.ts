import type { Page } from '@commerce/contracts';

/** One page of the order dialog: the tree in pre-order with its depth. */
export type OrderRow = {
  id: string;
  title: string;
  depth: number;
  /** What is saved. */
  saved: { sort: number; parent: string | null };
};

/** The pages by manual order, then title, each followed by the pages under it. */
export function orderRows(pages: readonly Page[]): OrderRow[] {
  const known = new Set(pages.map((page) => page.id));
  const under = new Map<string | null, Page[]>();
  for (const page of pages) {
    // A page whose parent is in the trash stands at the top.
    const parent =
      page.parent_page_id !== null && known.has(page.parent_page_id) ? page.parent_page_id : null;
    under.set(parent, [...(under.get(parent) ?? []), page]);
  }
  const walk = (parent: string | null, depth: number): OrderRow[] =>
    [...(under.get(parent) ?? [])]
      .sort((a, b) => a.sort - b.sort || a.title.localeCompare(b.title))
      .flatMap((page) => [
        { id: page.id, title: page.title, depth, saved: { sort: page.sort, parent } },
        ...walk(page.id, depth + 1),
      ]);
  return walk(null, 0);
}

/** The pages whose place changed, parents first. */
export function movesOf(rows: readonly OrderRow[]) {
  const path: { id: string; next: number }[] = [];
  let top = 0;
  return rows.flatMap((row) => {
    path.length = Math.min(path.length, row.depth);
    const above = path.at(-1);
    const parent = above?.id ?? null;
    const sort = above ? above.next++ : top++;
    path.push({ id: row.id, next: 0 });
    return sort === row.saved.sort && parent === row.saved.parent
      ? []
      : [
          {
            id: row.id,
            sort,
            ...(parent === row.saved.parent ? {} : { parent_page_id: parent }),
          },
        ];
  });
}
