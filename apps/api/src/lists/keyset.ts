import type { SortKey } from '@commerce/contracts';
import { sql, type SQL } from '@commerce/db';

/**
 * Keyset pagination in SQL (F04 §8.7): `WHERE (sort1, sort2, id) > (:v1, :v2, :id)` respecting
 * each key's direction and `nulls` placement. The module maps sort field names to columns, so
 * only declared fields reach SQL; values are always bound parameters.
 */

export type SortColumns = Readonly<Record<string, SQL>>;

function column(columns: SortColumns, field: string): SQL {
  const found = columns[field];
  if (!found) throw new Error(`No column is mapped for sort field "${field}".`);
  return found;
}

/** `ORDER BY` for a resolved sort. */
export function orderBy(sort: readonly SortKey[], columns: SortColumns): SQL {
  const parts = sort.map(
    (key) =>
      sql`${column(columns, key.field)} ${key.direction === 'asc' ? sql`ASC` : sql`DESC`} NULLS ${key.nulls === 'first' ? sql`FIRST` : sql`LAST`}`,
  );
  return sql.join(parts, sql`, `);
}

/** True when `col` sorts strictly after `boundary` for this key. */
function after(col: SQL, boundary: unknown, key: SortKey): SQL {
  const nullsLast = key.nulls === 'last';
  if (boundary === null || boundary === undefined) {
    // Boundary row is in the null block. After it: the non-null block, if nulls come first.
    return nullsLast ? sql`false` : sql`${col} IS NOT NULL`;
  }
  const beyond = key.direction === 'asc' ? sql`${col} > ${boundary}` : sql`${col} < ${boundary}`;
  return nullsLast ? sql`(${beyond} OR ${col} IS NULL)` : beyond;
}

/**
 * The condition selecting rows after the boundary row, whose sort values are `keys` (the cursor
 * payload). Expanded as OR over i of (equal on keys < i AND after on key i), which works for
 * mixed directions and nulls where a row comparison does not.
 */
export function keysetWhere(
  sort: readonly SortKey[],
  keys: readonly unknown[],
  columns: SortColumns,
): SQL {
  const branches = sort.map((key, index) => {
    const equal = sort
      .slice(0, index)
      .map((prior, j) => sql`${column(columns, prior.field)} IS NOT DISTINCT FROM ${keys[j]}`);
    return sql.join([...equal, after(column(columns, key.field), keys[index], key)], sql` AND `);
  });
  return sql`(${sql.join(
    branches.map((branch) => sql`(${branch})`),
    sql` OR `,
  )})`;
}

/** The sort values of a row, to put in the cursor. */
export function boundaryKeys(
  row: Readonly<Record<string, unknown>>,
  sort: readonly SortKey[],
): (string | number | boolean | null)[] {
  return sort.map((key) => {
    const value = row[key.field];
    if (value instanceof Date) return value.toISOString();
    if (value === undefined || value === null) return null;
    return value as string | number | boolean;
  });
}
