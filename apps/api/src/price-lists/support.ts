// Shared helpers of the price list handlers: lookups, presentation, channel restriction, events.
import {
  ApiError,
  decodePublicId,
  encodePublicId,
  type AssigneeRef,
  type PriceList,
  type PriceListAssignment,
  type PriceListDetail,
  type PriceListScope,
} from '@commerce/contracts';
import { afterCommit, db, schema, sql } from '@commerce/db';
import { emit, environmentOf, writeAudit, type AuditInput } from '../attributes/support.js';
import type { OperationContext } from '../gateway/handlers.js';
import { effectiveState, type ListScope } from './engine.js';
import type { PriceListDependencies } from './ports.js';
import { invalidatePriceCache } from './resolver.js';

export type PriceListRow = typeof schema.priceList.$inferSelect;
export type AssignmentRowFull = typeof schema.priceListAssignment.$inferSelect;

export const listPublicId = (id: string) => encodePublicId('prl', id);
const iso = (value: Date | null) => (value === null ? null : value.toISOString());

/** Scope ids are stored raw; the API speaks public ids (§5.7.1). */
const SCOPE_PREFIXES = {
  category_ids: 'cat',
  collection_ids: 'col',
  product_type_ids: 'pty',
  brand_ids: 'brd',
  product_ids: 'prd',
  variant_ids: 'var',
} as const;

export function scopeToStorage(scope: PriceListScope, field = 'adjust_scope'): ListScope {
  const decode = (prefix: string, ids: string[] | undefined, path: string) =>
    ids === undefined
      ? undefined
      : ids.map((ref, index) => {
          const id = decodePublicId(prefix, ref);
          if (id === undefined)
            throw new ApiError({
              code: 'INVALID',
              field: `${field}.${path}.${String(index)}`,
              details: { reason: 'invalid_id', prefix },
            });
          return id;
        });
  const out: ListScope = { all: scope.all };
  for (const [key, prefix] of Object.entries(SCOPE_PREFIXES) as [
    keyof typeof SCOPE_PREFIXES,
    string,
  ][]) {
    const ids = decode(prefix, scope[key], key);
    if (ids !== undefined) out[key] = ids;
  }
  if (scope.include_subcategories !== undefined)
    out.include_subcategories = scope.include_subcategories;
  if (scope.exclude) {
    const exclude: NonNullable<ListScope['exclude']> = {};
    for (const key of ['brand_ids', 'product_ids', 'variant_ids', 'collection_ids'] as const) {
      const ids = decode(SCOPE_PREFIXES[key], scope.exclude[key], `exclude.${key}`);
      if (ids !== undefined) exclude[key] = ids;
    }
    out.exclude = exclude;
  }
  return out;
}

export function scopeToApi(scope: ListScope): PriceListScope {
  const encode = (prefix: string, ids: string[] | undefined) =>
    ids === undefined ? undefined : ids.map((id) => encodePublicId(prefix, id));
  const out: PriceListScope = { all: scope.all };
  for (const [key, prefix] of Object.entries(SCOPE_PREFIXES) as [
    keyof typeof SCOPE_PREFIXES,
    string,
  ][]) {
    const ids = encode(prefix, scope[key]);
    if (ids !== undefined) out[key] = ids;
  }
  if (scope.include_subcategories !== undefined)
    out.include_subcategories = scope.include_subcategories;
  if (scope.exclude) {
    const exclude: NonNullable<PriceListScope['exclude']> = {};
    for (const key of ['brand_ids', 'product_ids', 'variant_ids', 'collection_ids'] as const) {
      const ids = encode(SCOPE_PREFIXES[key], scope.exclude[key]);
      if (ids !== undefined) exclude[key] = ids;
    }
    out.exclude = exclude;
  }
  return out;
}

export function presentAssignment(row: AssignmentRowFull): PriceListAssignment {
  return {
    id: row.id,
    assignee_type: row.assignee_type,
    customer_group_id:
      row.customer_group_id === null ? null : encodePublicId('cgr', row.customer_group_id),
    customer_id: row.customer_id === null ? null : encodePublicId('cus', row.customer_id),
    audience_scope: row.audience_scope,
    created_at: row.created_at.toISOString(),
  };
}

export function summarize(
  assignments: readonly AssignmentRowFull[],
): PriceList['assignment_summary'] {
  return {
    customer_groups: assignments.filter((a) => a.assignee_type === 'customer_group').length,
    customers: assignments.filter((a) => a.assignee_type === 'customer').length,
    channel_audience:
      assignments.find((a) => a.assignee_type === 'channel_audience')?.audience_scope ?? null,
  };
}

export function presentList(
  row: PriceListRow,
  assignments: readonly AssignmentRowFull[],
  at: Date,
): PriceList {
  return {
    id: listPublicId(row.id),
    name: row.name,
    code: row.code,
    description: row.description,
    storefront_label: row.storefront_label,
    channel_id: row.channel_id === null ? null : encodePublicId('chn', row.channel_id),
    currency: row.currency,
    type: row.type,
    adjust_percent: row.adjust_percent,
    adjust_basis: row.adjust_basis,
    adjust_scope: scopeToApi(row.adjust_scope),
    rounding: row.rounding,
    tier_quantity_basis: row.tier_quantity_basis,
    priority: row.priority,
    cap_at_base_price: row.cap_at_base_price,
    allow_catalogue_promotions: row.allow_catalogue_promotions,
    promotion_policy: row.promotion_policy,
    allow_order_discounts: row.allow_order_discounts,
    report_as_discount: row.report_as_discount,
    compare_at_mode: row.compare_at_mode,
    is_consumer_facing: row.is_consumer_facing,
    valid_from: iso(row.valid_from),
    valid_until: iso(row.valid_until),
    status: row.status,
    effective_state: effectiveState(row, at),
    entry_count: row.entry_count,
    assignment_summary: summarize(assignments),
    external_reference: row.external_reference,
    version: row.version,
    metadata: row.metadata,
    private_metadata: row.private_metadata,
    created_at: row.created_at.toISOString(),
    updated_at: row.updated_at.toISOString(),
  };
}

export async function assignmentsOfList(listId: string): Promise<AssignmentRowFull[]> {
  return db
    .select()
    .from(schema.priceListAssignment)
    .where(sql`${schema.priceListAssignment.price_list_id} = ${listId}`)
    .orderBy(schema.priceListAssignment.created_at, schema.priceListAssignment.id);
}

export async function presentDetail(row: PriceListRow, at: Date): Promise<PriceListDetail> {
  const assignments = await assignmentsOfList(row.id);
  return { ...presentList(row, assignments, at), assignments: assignments.map(presentAssignment) };
}

/** `prl_…`, the code, or `ext:<external_reference>`. */
export async function findList(
  ref: string,
  options: { lock?: boolean; field?: string } = {},
): Promise<PriceListRow> {
  const id = decodePublicId('prl', ref);
  const where =
    id !== undefined
      ? sql`${schema.priceList.id} = ${id}`
      : ref.startsWith('ext:')
        ? sql`${schema.priceList.external_reference} = ${ref.slice(4)}`
        : sql`${schema.priceList.code} = ${ref}`;
  const query = db.select().from(schema.priceList).where(where).limit(1);
  const row = (await (options.lock ? query.for('update') : query))[0];
  if (!row)
    throw new ApiError({
      code: 'NOT_FOUND',
      field: options.field ?? 'id',
      details: { resource: 'price_list' },
    });
  return row;
}

/**
 * Channel restriction (F12 §11, BR-F04-46): a caller restricted to channels sees lists bound to one
 * of them and unbound lists of their currencies; it may change only lists bound to its channels.
 */
export function channelGate(deps: PriceListDependencies, context: OperationContext) {
  const allowedPromise = deps.channels.allowed(context);
  let currencies: Promise<Set<string>> | undefined;
  const currenciesOf = (ids: ReadonlySet<string>) =>
    (currencies ??= (async () => {
      if (ids.size === 0) return new Set<string>();
      const rows = await db
        .select({ currency: schema.channel.currency_code })
        .from(schema.channel)
        .where(
          sql`${schema.channel.id} in (${sql.join(
            [...ids].map((id) => sql`${id}::uuid`),
            sql`, `,
          )})`,
        );
      return new Set(rows.map((row) => row.currency));
    })());
  return {
    allowed: () => allowedPromise,
    /** A SQL condition for lists the caller may read; `true` when unrestricted. */
    async readable() {
      const allowed = await allowedPromise;
      if (!allowed) return sql`true`;
      const own = [...allowed];
      const ccys = [...(await currenciesOf(allowed))];
      const bound =
        own.length === 0
          ? sql`false`
          : sql`channel_id in (${sql.join(
              own.map((id) => sql`${id}::uuid`),
              sql`, `,
            )})`;
      const unbound =
        ccys.length === 0
          ? sql`false`
          : sql`(channel_id is null and currency in (${sql.join(
              ccys.map((code) => sql`${code}`),
              sql`, `,
            )}))`;
      return sql`(${bound} or ${unbound})`;
    },
    async assertReadable(row: Pick<PriceListRow, 'channel_id' | 'currency'>) {
      const allowed = await allowedPromise;
      if (!allowed) return;
      if (
        row.channel_id !== null
          ? allowed.has(row.channel_id)
          : (await currenciesOf(allowed)).has(row.currency)
      )
        return;
      throw new ApiError({ code: 'NOT_FOUND', field: 'id', details: { resource: 'price_list' } });
    },
    async assertWritable(channelId: string | null, field = 'channel_id') {
      const allowed = await allowedPromise;
      if (!allowed) return;
      if (channelId !== null && allowed.has(channelId)) return;
      throw new ApiError({ code: 'CHANNEL_NOT_ALLOWED', field });
    },
    async assertChannel(channelId: string, field: string) {
      const allowed = await allowedPromise;
      if (allowed && !allowed.has(channelId))
        throw new ApiError({ code: 'CHANNEL_NOT_ALLOWED', field });
    },
  };
}

export async function audit(
  deps: PriceListDependencies,
  context: OperationContext,
  input: AuditInput,
): Promise<void> {
  await writeAudit(deps.audit, context, input);
}

export async function emitListEvent(
  context: OperationContext,
  type: 'price_list.created' | 'price_list.updated',
  row: PriceListRow,
  at: Date,
  changes?: Record<string, [unknown, unknown]>,
): Promise<void> {
  const assignments = await assignmentsOfList(row.id);
  await emit(context, type, row.id, { price_list: presentList(row, assignments, at) }, changes);
}

/** After the transaction commits, drop the cached effective lists of the environment. */
export function invalidateAfterCommit(context: OperationContext): void {
  const environment = environmentOf(context);
  afterCommit(() => {
    invalidatePriceCache(environment.id);
  });
}

export type AssigneeKey = {
  type: AssigneeRef['type'];
  id: string | null;
  audience_scope: 'everyone' | 'logged_in' | null;
};

/** Decodes an assignee reference; `field` points at it for errors. */
export function assigneeKey(ref: AssigneeRef, field: string): AssigneeKey {
  if (ref.type === 'channel_audience')
    return { type: ref.type, id: null, audience_scope: ref.audience_scope };
  const prefix = ref.type === 'customer_group' ? 'cgr' : 'cus';
  const id = decodePublicId(prefix, ref.id);
  if (id === undefined)
    throw new ApiError({
      code: 'INVALID',
      field: `${field}.id`,
      details: { reason: 'invalid_id', prefix },
    });
  return { type: ref.type, id, audience_scope: null };
}

export function assigneeEventRef(row: AssignmentRowFull | AssigneeKey) {
  if ('assignee_type' in row) {
    return {
      type: row.assignee_type,
      id:
        row.customer_group_id !== null
          ? encodePublicId('cgr', row.customer_group_id)
          : row.customer_id !== null
            ? encodePublicId('cus', row.customer_id)
            : null,
      audience_scope: row.audience_scope,
    };
  }
  return {
    type: row.type,
    id:
      row.id === null
        ? null
        : encodePublicId(row.type === 'customer_group' ? 'cgr' : 'cus', row.id),
    audience_scope: row.audience_scope,
  };
}
