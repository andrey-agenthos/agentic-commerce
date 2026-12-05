import { ApiError, decodePublicId, type Predicate } from '@commerce/contracts';
import { sql, type SQL } from '@commerce/db';
import { escapeLike } from './rules.js';

/** Columns a filter path maps to; only mapped paths reach SQL, values are always parameters. */
export type FilterColumns = Readonly<Record<string, SQL>>;

/** Public id prefixes of the paths whose values are `ast_…` / `fld_…` ids. */
const ID_PREFIX: Readonly<Record<string, string>> = { id: 'ast', folder_id: 'fld' };

function operand(path: string, value: unknown): unknown {
  const prefix = ID_PREFIX[path];
  if (prefix === undefined || typeof value !== 'string') return value;
  const decoded = decodePublicId(prefix, value);
  if (decoded === undefined) {
    throw new ApiError({
      code: 'INVALID',
      field: `filter.${path}`,
      details: { reason: 'invalid_id' },
    });
  }
  return decoded;
}

function operands(path: string, value: unknown): unknown[] {
  return (Array.isArray(value) ? value : [value]).map((item) => operand(path, item));
}

function compare(column: SQL, path: string, op: string, value: unknown, textValue: boolean): SQL {
  switch (op) {
    case 'eq':
      return value === null ? sql`${column} is null` : sql`${column} = ${operand(path, value)}`;
    case 'neq':
      return value === null
        ? sql`${column} is not null`
        : sql`${column} is distinct from ${operand(path, value)}`;
    case 'in':
      return sql`${column} in (${sql.join(
        operands(path, value).map((item) => sql`${item}`),
        sql`, `,
      )})`;
    case 'nin':
      return sql`${column} not in (${sql.join(
        operands(path, value).map((item) => sql`${item}`),
        sql`, `,
      )})`;
    case 'gt':
      return sql`${column} > ${operand(path, value)}`;
    case 'gte':
      return sql`${column} >= ${operand(path, value)}`;
    case 'lt':
      return sql`${column} < ${operand(path, value)}`;
    case 'lte':
      return sql`${column} <= ${operand(path, value)}`;
    case 'between': {
      const [low, high] = value as [unknown, unknown];
      return sql`${column} between ${low} and ${high}`;
    }
    case 'is_null':
      return value === true ? sql`${column} is null` : sql`${column} is not null`;
    case 'exists':
      return value === true ? sql`${column} is not null` : sql`${column} is null`;
    case 'contains':
    case 'starts_with':
    case 'ends_with': {
      if (!textValue) break;
      const text = escapeLike(String(value));
      const pattern =
        op === 'contains' ? `%${text}%` : op === 'starts_with' ? `${text}%` : `%${text}`;
      return sql`${column}::text ilike ${pattern}`;
    }
  }
  throw new ApiError({ code: 'INVALID', field: `filter.${path}`, details: { reason: 'operator' } });
}

/** Turns a validated predicate into a `WHERE` fragment. */
export function predicateSql(predicate: Predicate, columns: FilterColumns): SQL {
  switch (predicate.kind) {
    case 'and':
      return sql`(${sql.join(
        predicate.items.map((item) => predicateSql(item, columns)),
        sql` and `,
      )})`;
    case 'or':
      return sql`(${sql.join(
        predicate.items.map((item) => predicateSql(item, columns)),
        sql` or `,
      )})`;
    case 'not':
      return sql`not (${predicateSql(predicate.item, columns)})`;
    case 'compare': {
      const { path, op, value } = predicate;
      if (path.startsWith('metadata.')) {
        const key = path.slice('metadata.'.length);
        const metadata = columns['metadata'];
        if (!metadata) break;
        return sql`${metadata} ->> ${key} = ${String(value)}`;
      }
      const column = columns[path];
      if (!column) break;
      return compare(column, path, op, value, true);
    }
  }
  throw new ApiError({ code: 'INVALID', field: 'filter', details: { reason: 'field' } });
}
