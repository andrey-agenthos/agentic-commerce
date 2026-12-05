import type { PageInfo, ResolvedList } from '@commerce/contracts';
import { boundaryKeys } from './keyset.js';
import type { CursorCodec, CursorQuery } from './cursor.js';

export type Page<Row> = { items: Row[]; page_info: PageInfo };

/**
 * Turns rows fetched with `LIMIT first + 1` into a page: trims the extra row (it proves there is
 * a next page) and signs the cursors. Rows must expose each sort field by name.
 */
export function buildPage<Row extends Readonly<Record<string, unknown>>>(
  rows: readonly Row[],
  list: Pick<ResolvedList, 'first' | 'sort' | 'after'>,
  query: CursorQuery,
  cursors: Pick<CursorCodec, 'sign'>,
): Page<Row> {
  const items = rows.slice(0, list.first);
  const first = items[0];
  const last = items.at(-1);
  const cursor = (row: Row | undefined) =>
    row ? cursors.sign(query, boundaryKeys(row, list.sort)) : null;
  return {
    items,
    page_info: {
      has_next_page: rows.length > list.first,
      has_previous_page: list.after !== undefined,
      start_cursor: cursor(first),
      end_cursor: cursor(last),
    },
  };
}
