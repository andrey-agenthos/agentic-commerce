import { ApiError, decodePublicId, type Predicate, type Scalar } from '@commerce/contracts';
import { sql, type SQL } from '@commerce/db';

/**
 * Turns a validated list filter (`resolveList().filter`) into SQL for the fields an operation
 * declared. Values are always bound parameters; column expressions come from the module's own map.
 */

export type FilterColumn = {
  expr: SQL;
  /** `uuid` columns take public ids of `prefix` (or raw uuids). */
  type: 'text' | 'number' | 'boolean' | 'timestamp' | 'uuid';
  prefix?: string;
};

export type FilterColumns = Readonly<Record<string, FilterColumn>>;

const escapeLike = (text: string) => text.replaceAll(/[%_\\]/g, '\\$&');

function bind(column: FilterColumn, value: Scalar, path: string): unknown {
  if (value === null) return null;
  if (column.type === 'uuid') {
    const text = String(value);
    const decoded = column.prefix ? decodePublicId(column.prefix, text) : undefined;
    if (decoded) return decoded;
    if (/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(text)) return text;
    throw new ApiError({
      code: 'INVALID',
      field: `filter.${path}`,
      details: { reason: 'invalid_id' },
    });
  }
  if (column.type === 'number') {
    const number = Number(value);
    if (!Number.isFinite(number)) {
      throw new ApiError({
        code: 'INVALID',
        field: `filter.${path}`,
        details: { reason: 'not_a_number' },
      });
    }
    return number;
  }
  if (column.type === 'boolean') {
    if (typeof value === 'boolean') return value;
    if (value === 'true' || value === 'false') return value === 'true';
    throw new ApiError({
      code: 'INVALID',
      field: `filter.${path}`,
      details: { reason: 'not_a_boolean' },
    });
  }
  return value;
}

export function predicateToSql(predicate: Predicate | undefined, columns: FilterColumns): SQL {
  if (predicate === undefined) return sql`true`;
  switch (predicate.kind) {
    case 'and':
      return sql`(${sql.join(
        predicate.items.map((item) => predicateToSql(item, columns)),
        sql` AND `,
      )})`;
    case 'or':
      return sql`(${sql.join(
        predicate.items.map((item) => predicateToSql(item, columns)),
        sql` OR `,
      )})`;
    case 'not':
      return sql`NOT ${predicateToSql(predicate.item, columns)}`;
    case 'compare':
      return compare(predicate, columns);
  }
}

function compare(predicate: Extract<Predicate, { kind: 'compare' }>, columns: FilterColumns): SQL {
  const { path, op, value } = predicate;
  let column = columns[path];
  if (!column && path.startsWith('metadata.')) {
    const key = path.slice('metadata.'.length);
    column = { expr: sql`metadata ->> ${key}`, type: 'text' };
  }
  if (!column) {
    throw new ApiError({
      code: 'INVALID',
      field: `filter.${path}`,
      details: { reason: 'unknown_field' },
    });
  }
  const expr = column.expr;
  const one = (v: Scalar | Scalar[]) => bind(column, (Array.isArray(v) ? v[0] : v) as Scalar, path);
  const many = (v: Scalar | Scalar[]) =>
    (Array.isArray(v) ? v : [v]).map((item) => bind(column, item, path));
  switch (op) {
    case 'eq':
      return value === null ? sql`${expr} IS NULL` : sql`${expr} = ${one(value)}`;
    case 'neq':
      return value === null
        ? sql`${expr} IS NOT NULL`
        : sql`${expr} IS DISTINCT FROM ${one(value)}`;
    case 'in':
      return sql`${expr} IN (${sql.join(
        many(value).map((v) => sql`${v}`),
        sql`, `,
      )})`;
    case 'nin':
      return sql`${expr} NOT IN (${sql.join(
        many(value).map((v) => sql`${v}`),
        sql`, `,
      )})`;
    case 'gt':
      return sql`${expr} > ${one(value)}`;
    case 'gte':
      return sql`${expr} >= ${one(value)}`;
    case 'lt':
      return sql`${expr} < ${one(value)}`;
    case 'lte':
      return sql`${expr} <= ${one(value)}`;
    case 'between': {
      const [low, high] = many(value);
      return sql`${expr} BETWEEN ${low} AND ${high}`;
    }
    case 'contains':
      return sql`${expr} ILIKE ${`%${escapeLike(String(one(value)))}%`}`;
    case 'starts_with':
      return sql`${expr} ILIKE ${`${escapeLike(String(one(value)))}%`}`;
    case 'ends_with':
      return sql`${expr} ILIKE ${`%${escapeLike(String(one(value)))}`}`;
    case 'is_null':
      return value === false ? sql`${expr} IS NOT NULL` : sql`${expr} IS NULL`;
    case 'exists':
    case 'matches':
    case 'size_gt':
    case 'size_lt':
      throw new ApiError({
        code: 'INVALID',
        field: `filter.${path}`,
        details: { reason: 'operator_not_supported' },
      });
  }
}
