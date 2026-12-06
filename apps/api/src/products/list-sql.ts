import { ApiError, decodePublicId, type Predicate } from '@commerce/contracts';
import { and, db, eq, schema, sql, type SQL } from '@commerce/db';
import type { OperationContext } from '../gateway/handlers.js';
import type { ChannelAccess } from './ports.js';

/**
 * Shared pieces of the product and variant lists (F07.6) and the storefront list (F07.7):
 * turning a validated predicate into SQL and reading the references the filters carry.
 * Only the fields a list maps reach SQL; values are always bound parameters.
 */

export type FilterField = {
  column: SQL;
  /** `ref` values are public ids with `prefix`; the column holds the raw uuid. */
  kind: 'text' | 'number' | 'time' | 'flag' | 'ref';
  prefix?: string;
};
export type FilterMap = Readonly<Record<string, FilterField>>;

const invalidFilter = (path: string, reason: string) =>
  new ApiError({ code: 'INVALID', field: `filter.${path}`, details: { reason } });

function convert(field: FilterField, value: unknown, path: string): unknown {
  if (value === null) return null;
  switch (field.kind) {
    case 'ref': {
      const id = typeof value === 'string' ? decodePublicId(field.prefix ?? '', value) : undefined;
      if (id === undefined) throw invalidFilter(path, 'invalid_reference');
      return id;
    }
    case 'number': {
      const number = Number(value);
      if (!Number.isFinite(number)) throw invalidFilter(path, 'invalid_number');
      return number;
    }
    case 'time': {
      if (typeof value !== 'string' || Number.isNaN(Date.parse(value))) {
        throw invalidFilter(path, 'invalid_timestamp');
      }
      return value;
    }
    case 'flag': {
      if (typeof value !== 'boolean') throw invalidFilter(path, 'invalid_boolean');
      return value;
    }
    case 'text':
    default:
      return typeof value === 'string' ? value : JSON.stringify(value);
  }
}

/** `%`, `_` and `\` of user text, escaped for LIKE. */
export const likeEscape = (text: string): string => text.replace(/[\\%_]/g, '\\$&');

export function predicateSql(node: Predicate, fields: FilterMap, metadata: SQL | undefined): SQL {
  if (node.kind === 'and') {
    return sql`(${sql.join(
      node.items.map((item) => predicateSql(item, fields, metadata)),
      sql` and `,
    )})`;
  }
  if (node.kind === 'or') {
    return sql`(${sql.join(
      node.items.map((item) => predicateSql(item, fields, metadata)),
      sql` or `,
    )})`;
  }
  if (node.kind === 'not') return sql`(not ${predicateSql(node.item, fields, metadata)})`;

  const { path, op } = node;
  let field: FilterField | undefined = fields[path];
  if (!field && path.startsWith('metadata.') && metadata) {
    field = { column: sql`(${metadata} ->> ${path.slice('metadata.'.length)})`, kind: 'text' };
  }
  if (!field) throw invalidFilter(path, 'field_not_filterable');
  const column = field.column;
  const values = (Array.isArray(node.value) ? node.value : [node.value]).map((value) =>
    op === 'is_null' ? value : (convert(field, value, path) as string | number | boolean | null),
  );
  const first = values[0];
  switch (op) {
    case 'eq':
      return first === null ? sql`${column} is null` : sql`${column} = ${first}`;
    case 'neq':
      return first === null ? sql`${column} is not null` : sql`${column} is distinct from ${first}`;
    case 'in':
      return sql`${column} in (${sql.join(
        values.map((value) => sql`${value}`),
        sql`, `,
      )})`;
    case 'nin':
      return sql`(${column} is null or ${column} not in (${sql.join(
        values.map((value) => sql`${value}`),
        sql`, `,
      )}))`;
    case 'gt':
      return sql`${column} > ${first}`;
    case 'gte':
      return sql`${column} >= ${first}`;
    case 'lt':
      return sql`${column} < ${first}`;
    case 'lte':
      return sql`${column} <= ${first}`;
    case 'between':
      return sql`${column} between ${values[0]} and ${values[1]}`;
    case 'contains':
      return sql`${column} ilike ${`%${likeEscape(String(first))}%`}`;
    case 'starts_with':
      return sql`${column} ilike ${`${likeEscape(String(first))}%`}`;
    case 'ends_with':
      return sql`${column} ilike ${`%${likeEscape(String(first))}`}`;
    case 'is_null':
      return first === true ? sql`${column} is null` : sql`${column} is not null`;
    case 'exists':
    case 'matches':
    case 'size_gt':
    case 'size_lt':
    default:
      throw invalidFilter(path, 'operator_not_allowed');
  }
}

export type ChannelRef = { id: string; currency: string };

/** A channel of the environment by `chn_…` id or slug. */
export async function resolveChannel(
  environmentId: string,
  ref: string,
  field: string,
): Promise<ChannelRef> {
  const id = decodePublicId('chn', ref);
  const [row] = await db
    .select({ id: schema.channel.id, currency: schema.channel.currency_code })
    .from(schema.channel)
    .where(
      and(
        eq(schema.channel.environment_id, environmentId),
        id === undefined ? sql`${schema.channel.slug} = ${ref}` : eq(schema.channel.id, id),
      ),
    )
    .limit(1);
  if (!row) throw new ApiError({ code: 'NOT_FOUND', field });
  return row;
}

/**
 * Resolves the channels a list touches and checks them against the caller's channel
 * restriction (BR-F07-18): a restricted caller names only channels it may read.
 */
export function channelGuard(access: ChannelAccess, context: OperationContext) {
  const allowedPromise = access.allowed(context);
  return {
    allowed: () => allowedPromise,
    async resolve(environmentId: string, ref: string, field: string): Promise<ChannelRef> {
      const channel = await resolveChannel(environmentId, ref, field);
      const allowed = await allowedPromise;
      if (allowed && !allowed.has(channel.id)) {
        throw new ApiError({ code: 'PERMISSION_DENIED', field });
      }
      return channel;
    },
  };
}

/** The catalog filter object from its object or JSON-text form. */
export function parseCatalogFilter<T>(
  input: unknown,
  schemaOf: { safeParse(value: unknown): { success: true; data: T } | { success: false } },
  field = 'catalog_filter',
): T | undefined {
  if (input === undefined) return undefined;
  let raw: unknown = input;
  if (typeof input === 'string') {
    try {
      raw = JSON.parse(input);
    } catch {
      throw new ApiError({ code: 'INVALID_FORMAT', field, details: { format: 'json' } });
    }
  }
  const parsed = schemaOf.safeParse(raw);
  if (!parsed.success) throw new ApiError({ code: 'INVALID', field });
  return parsed.data;
}
