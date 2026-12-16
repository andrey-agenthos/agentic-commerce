import type { ResolvedList } from '@commerce/contracts';
import { db, sql, type SQL } from '@commerce/db';
import type { OperationContext } from '../gateway/handlers.js';
import { buildPage, keysetWhere, orderBy, type SortColumns } from '../lists/index.js';

/** `%term%` for ILIKE with the wildcard characters of the term removed. */
export const likeTerm = (term: string) => `%${term.replace(/[%_\\]/g, '')}%`;

/**
 * One keyset page of ids from `table` (RLS keeps it to the environment). The caller loads the
 * rows of the ids and presents them in this order.
 */
export async function pageIds(
  context: OperationContext,
  options: {
    op: string;
    table: SQL;
    list: ResolvedList;
    columns: SortColumns;
    where: SQL;
    filter: unknown[];
  },
): Promise<{ ids: string[]; page_info: ReturnType<typeof buildPage>['page_info'] }> {
  const { list, columns } = options;
  const cursorQuery = {
    op: options.op,
    search: list.search,
    filter: options.filter,
    sort: list.sort,
  };
  const after = list.after ? context.cursors.verify(list.after, cursorQuery) : undefined;
  const selected = sql.join(
    Object.entries(columns).map(([name, column]) => sql`${column} as ${sql.identifier(name)}`),
    sql`, `,
  );
  const found = await db.execute<Record<string, unknown> & { id: string }>(sql`
    select ${selected} from ${options.table}
     where ${options.where}
       and ${after ? keysetWhere(list.sort, after, columns) : sql`true`}
     order by ${orderBy(list.sort, columns)}
     limit ${list.first + 1}`);
  const page = buildPage(found.rows, list, cursorQuery, context.cursors);
  return { ids: page.items.map((row) => row.id), page_info: page.page_info };
}

/** Rows in the order of `ids`. */
export function inOrder<Row extends { id: string }>(ids: readonly string[], rows: Row[]): Row[] {
  const byId = new Map(rows.map((row) => [row.id, row]));
  return ids.flatMap((id) => {
    const row = byId.get(id);
    return row ? [row] : [];
  });
}
