import {
  ApiError,
  assertExpectedVersion,
  decodePublicId,
  discountError,
  encodePublicId,
  resolveList,
  type ListSpec,
  type Predicate,
  type Voucher,
  type voucherActivate,
  type voucherArchive,
  type voucherCreate,
  type voucherDelete,
  type voucherDuplicate,
  type voucherEnd,
  type voucherGet,
  type voucherIssuePersonalCode,
  type voucherList,
  type voucherPause,
  type voucherResume,
  type voucherUnarchive,
  type voucherUnschedule,
  type voucherUpdate,
} from '@commerce/contracts';
import { and, db, eq, newId, schema, sql } from '@commerce/db';
import { predicateToSql, type FilterColumns } from '../attributes/sql-filter.js';
import {
  diffFields,
  emit,
  environmentOf,
  invalid,
  notFound,
  writeAudit,
  type EventContext,
} from '../attributes/support.js';
import { checkName } from '../categories/rules.js';
import type { OperationContext, OperationHandler } from '../gateway/handlers.js';
import { buildPage, keysetWhere, orderBy, type SortColumns } from '../lists/index.js';
import { normalizeCode, renderCode, validCodeLength, type Charset } from './codes.js';
import { normalizeEmail } from './identity.js';
import type { DiscountDependencies } from './ports.js';
import { publicPredicate, validatePredicate, type PredicateNode } from './predicate.js';
import { canTransition, liveStatus, type Issue, type LifecycleOp } from './rules.js';
import { omit } from './util.js';

// F13 §5.8 – §5.11, §7.1, §8.9, §9.3 vouchers (slice F13.9): CRUD with channel listings,
// applicability and inline codes, the lifecycle (same machine as promotions, `voucher.` events),
// duplicate and personal code issuance.

type VoucherRow = schema.VoucherRow;
type CodeRow = schema.VoucherCodeRow;
type VoucherInsert = typeof schema.voucher.$inferInsert;
type CreateInput = Parameters<OperationHandler<typeof voucherCreate>>[0];
type UpdateInput = Parameters<OperationHandler<typeof voucherUpdate>>[0];
export type CodeInput = NonNullable<CreateInput['codes']>[number];
type Loose<T> = { [K in keyof T]?: T[K] | undefined };

export const vchId = (id: string) => encodePublicId('vch', id);
export const vccId = (id: string) => encodePublicId('vcc', id);
const isSet = <T>(value: T): value is NonNullable<T> => value !== null && value !== undefined;
const iso = (value: Date | null) => (value === null ? null : new Date(value).toISOString());
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export const VOUCHER_CHANGE_FIELDS = [
  'name',
  'description',
  'type',
  'status',
  'end_reason',
  'starts_at',
  'ends_at',
  'source',
  'code_mode',
  'reward_value_type',
  'reward_value',
  'item_application',
  'max_discounted_units',
  'applicability_predicate',
  'gift_variant_ids',
  'gift_quantity',
  'promotion_id',
  'shipping_country_codes',
  'shipping_method_ids',
  'usage_limit',
  'default_code_max_uses',
  'max_uses_per_customer',
  'new_customers_only',
  'staff_only',
  'requires_login',
  'min_quantity',
  'eligible_customer_group_ids',
  'excluded_customer_group_ids',
  'eligible_segment_ids',
  'eligible_loyalty_tier_ids',
  'combines_with_catalogue',
  'combines_with_line',
  'combines_with_order_promotions',
  'combines_with_other_vouchers',
  'combines_with_shipping',
  'exclude_discounted_items',
  'exclude_price_list_items',
  'budget_amounts',
  'budget_overflow',
  'priority',
  'personal_code_settings',
  'show_in_customer_wallet',
  'external_reference',
  'metadata',
] as const;

const ENTITY_PREFIX: Record<string, string> = {
  product: 'prd',
  variant: 'var',
  category: 'cat',
  collection: 'col',
  brand: 'brd',
  product_type: 'pty',
  tag: 'tag',
};

const LIST_SPEC: ListSpec = {
  filters: {
    status: ['eq', 'neq', 'in', 'nin'],
    type: ['eq', 'neq', 'in', 'nin'],
    code_mode: ['eq'],
    source: ['eq', 'in'],
    priority: ['eq', 'gt', 'gte', 'lt', 'lte', 'between'],
    starts_at: ['gt', 'gte', 'lt', 'lte', 'between'],
    ends_at: ['gt', 'gte', 'lt', 'lte', 'between'],
    usage_count: ['eq', 'gt', 'gte', 'lt', 'lte'],
    name: ['eq', 'neq', 'in', 'nin', 'contains', 'starts_with'],
    channel_id: ['eq', 'in'],
  },
  sortable: ['name', 'created_at', 'ends_at', 'usage_count'],
  defaultSort: [{ field: 'created_at', direction: 'desc' }],
};
const SORT_COLUMNS: SortColumns = {
  id: sql`id`,
  name: sql`lower(name)`,
  created_at: sql`created_at`,
  ends_at: sql`ends_at`,
  usage_count: sql`usage_count`,
};
const FILTER_COLUMNS: FilterColumns = {
  id: { expr: sql`id`, type: 'uuid', prefix: 'vch' },
  created_at: { expr: sql`created_at`, type: 'timestamp' },
  updated_at: { expr: sql`updated_at`, type: 'timestamp' },
  status: { expr: sql`status`, type: 'text' },
  type: { expr: sql`type`, type: 'text' },
  code_mode: { expr: sql`code_mode`, type: 'text' },
  source: { expr: sql`source`, type: 'text' },
  priority: { expr: sql`priority`, type: 'number' },
  starts_at: { expr: sql`starts_at`, type: 'timestamp' },
  ends_at: { expr: sql`ends_at`, type: 'timestamp' },
  usage_count: { expr: sql`usage_count`, type: 'number' },
  name: { expr: sql`name`, type: 'text' },
  external_reference: { expr: sql`external_reference`, type: 'text' },
};
const escapeLike = (text: string) => text.replaceAll(/[%_\\]/g, '\\$&');

export const inList = (ids: readonly string[]) =>
  sql.join(
    ids.map((id) => sql`${id}::uuid`),
    sql`, `,
  );

/** A unique violation (23505) as UNIQUE on `field`; a foreign key one (23503) as INVALID_REFERENCE. */
export function constraintError(
  error: unknown,
  field: string,
  details?: Record<string, unknown>,
): unknown {
  let current: unknown = error;
  for (let depth = 0; depth < 4 && current !== null && typeof current === 'object'; depth += 1) {
    const code = (current as { code?: unknown }).code;
    if (code === '23505')
      return new ApiError({ code: 'UNIQUE', field, ...(details ? { details } : {}) });
    if (code === '23503') return new ApiError({ code: 'INVALID_REFERENCE', field });
    current = (current as { cause?: unknown }).cause;
  }
  return error;
}

const actorColumns = (context: OperationContext) => ({
  updated_by_type: context.principal.actor.type,
  updated_by_id: context.principal.actor.id,
});

/** Takes a top-level `channel_id` condition off the list filter (a subquery, not a column). */
function takeChannelFilter(predicate: Predicate | undefined): {
  rest: Predicate | undefined;
  ids: string[];
} {
  const ids: string[] = [];
  const take = (node: Predicate): Predicate | undefined => {
    if (node.kind === 'compare' && node.path === 'channel_id') {
      if (node.op !== 'eq' && node.op !== 'in')
        throw invalid('filter.channel_id', 'operator_not_supported');
      for (const value of Array.isArray(node.value) ? node.value : [node.value]) {
        const id = decodePublicId('chn', String(value));
        if (id === undefined) throw invalid('filter.channel_id', 'invalid_id');
        ids.push(id);
      }
      return undefined;
    }
    if (node.kind === 'and') {
      const kept = node.items.map(take).filter((item): item is Predicate => item !== undefined);
      return kept.length === 0 ? undefined : { kind: 'and', items: kept };
    }
    if (JSON.stringify(node).includes('"path":"channel_id"')) {
      throw invalid('filter', 'relation_filter_must_be_top_level');
    }
    return node;
  };
  return { rest: predicate === undefined ? undefined : take(predicate), ids };
}

// ---------------------------------------------------------------------------------------------
// Lookup and presentation

/** `vch_…` or `ext:<external_reference>` → the row (NOT_FOUND otherwise). */
export async function findVoucher(
  environmentId: string,
  ref: string,
  options: { lock?: boolean; field?: string } = {},
): Promise<VoucherRow> {
  let where;
  if (ref.startsWith('ext:')) where = eq(schema.voucher.external_reference, ref.slice(4));
  else {
    const id = decodePublicId('vch', ref);
    if (id === undefined) throw notFound(options.field);
    where = eq(schema.voucher.id, id);
  }
  const query = db
    .select()
    .from(schema.voucher)
    .where(and(eq(schema.voucher.environment_id, environmentId), where))
    .limit(1);
  const [row] = await (options.lock ? query.for('update') : query);
  if (!row) throw notFound(options.field);
  return row;
}

const encodeAll = (prefix: string, ids: readonly string[]) =>
  ids.map((id) => encodePublicId(prefix, id));

/** Stored channel ids are raw uuids; the API shows them prefixed. */
function mapKeys(map: Record<string, string>): Record<string, string> {
  return Object.fromEntries(
    Object.entries(map).map(([key, value]) => [
      UUID.test(key) ? encodePublicId('chn', key) : key,
      value,
    ]),
  );
}

export async function presentVouchers(rows: readonly VoucherRow[]): Promise<Voucher[]> {
  if (rows.length === 0) return [];
  const ids = inList(rows.map((row) => row.id));
  const listings = await db
    .select()
    .from(schema.voucherChannelListing)
    .where(sql`${schema.voucherChannelListing.voucher_id} in (${ids})`)
    .orderBy(schema.voucherChannelListing.created_at);
  const applicability = await db
    .select()
    .from(schema.voucherApplicability)
    .where(sql`${schema.voucherApplicability.voucher_id} in (${ids})`)
    .orderBy(schema.voucherApplicability.created_at, schema.voucherApplicability.id);
  const counts = await db.execute<{
    voucher_id: string;
    codes: number;
    used: number;
    single: string | null;
  }>(sql`
    select voucher_id, count(*)::int as codes, count(*) filter (where use_count > 0)::int as used,
           case when count(*) = 1 then min(code::text) end as single
    from voucher_code where voucher_id in (${ids}) group by voucher_id`);
  const countsOf = new Map(counts.rows.map((row) => [row.voucher_id, row]));
  const now = new Date();
  return rows.map((row) => {
    const count = countsOf.get(row.id);
    return {
      id: vchId(row.id),
      name: row.name,
      description: row.description ?? null,
      type: row.type,
      status: row.status,
      live_status: liveStatus(row, now),
      end_reason: row.end_reason ?? null,
      starts_at: iso(row.starts_at),
      ends_at: iso(row.ends_at),
      started_at: iso(row.started_at),
      ended_at: iso(row.ended_at),
      archived_at: iso(row.archived_at),
      source: row.source,
      code_mode: row.code_mode,
      reward_value_type: row.reward_value_type ?? null,
      reward_value: row.reward_value,
      item_application: row.item_application,
      max_discounted_units: row.max_discounted_units,
      applicability_predicate: row.applicability_predicate
        ? (publicPredicate(row.applicability_predicate, 'catalogue') as Record<string, unknown>)
        : null,
      gift_variant_ids: encodeAll('var', row.gift_variant_ids),
      gift_quantity: row.gift_quantity,
      promotion_id: row.promotion_id ? encodePublicId('prm', row.promotion_id) : null,
      shipping_country_codes: row.shipping_country_codes,
      shipping_method_ids: encodeAll('shm', row.shipping_method_ids),
      usage_limit: row.usage_limit,
      usage_count: row.usage_count,
      default_code_max_uses: row.default_code_max_uses,
      max_uses_per_customer: row.max_uses_per_customer,
      new_customers_only: row.new_customers_only,
      staff_only: row.staff_only,
      requires_login: row.requires_login,
      min_quantity: row.min_quantity,
      eligible_customer_group_ids: encodeAll('cgr', row.eligible_customer_group_ids),
      excluded_customer_group_ids: encodeAll('cgr', row.excluded_customer_group_ids),
      eligible_segment_ids: encodeAll('seg', row.eligible_segment_ids),
      eligible_loyalty_tier_ids: encodeAll('ltr', row.eligible_loyalty_tier_ids),
      combines_with_catalogue: row.combines_with_catalogue,
      combines_with_line: row.combines_with_line,
      combines_with_order_promotions: row.combines_with_order_promotions,
      combines_with_other_vouchers: row.combines_with_other_vouchers,
      combines_with_shipping: row.combines_with_shipping,
      exclude_discounted_items: row.exclude_discounted_items,
      exclude_price_list_items: row.exclude_price_list_items,
      budget_amounts: mapKeys(row.budget_amounts),
      budget_overflow: row.budget_overflow,
      discount_totals: mapKeys(row.discount_totals),
      priority: row.priority,
      personal_code_settings: row.personal_code_settings ?? null,
      show_in_customer_wallet: row.show_in_customer_wallet,
      external_reference: row.external_reference,
      channel_listings: listings
        .filter((listing) => listing.voucher_id === row.id)
        .map((listing) => ({
          channel_id: encodePublicId('chn', listing.channel_id),
          currency: listing.currency,
          reward_value: listing.reward_value,
          max_discount_amount: listing.max_discount_amount,
          min_spent_amount: listing.min_spent_amount,
        })),
      applicability: applicability
        .filter((entry) => entry.voucher_id === row.id)
        .map((entry) => ({
          mode: entry.mode,
          entity_type: entry.entity_type,
          entity_id: encodePublicId(ENTITY_PREFIX[entry.entity_type] ?? 'id', entry.entity_id),
          include_descendants: entry.include_descendants,
        })),
      codes_count: count?.codes ?? 0,
      used_codes_count: count?.used ?? 0,
      code: count?.single ?? null,
      metadata: row.metadata,
      private_metadata: row.private_metadata,
      version: row.version,
      created_at: new Date(row.created_at).toISOString(),
      updated_at: new Date(row.updated_at).toISOString(),
    };
  });
}

export async function voucherSnapshot(row: VoucherRow) {
  const [presented] = await presentVouchers([row]);
  return omit(presented as Voucher, 'private_metadata');
}

// ---------------------------------------------------------------------------------------------
// Codes shared by create, add and issuance

/** A code input checked and normalized: upper-case, window, assignment (raw ids). */
export function prepareCode(
  input: CodeInput,
  field: string,
  defaults: { max_uses: number | null; source: CodeRow['issued_source'] },
): Omit<typeof schema.voucherCode.$inferInsert, 'environment_id' | 'voucher_id'> {
  const code = normalizeCode(input.code);
  if (code === null || !validCodeLength(code))
    throw invalid(`${field}.code`, 'invalid_code_format');
  const starts = input.starts_at ? new Date(input.starts_at) : null;
  const expires = input.expires_at ? new Date(input.expires_at) : null;
  if (starts && expires && expires.getTime() <= starts.getTime())
    throw invalid(`${field}.expires_at`, 'must_be_after_starts_at');
  let customer: string | null = null;
  if (input.assigned_customer_id) {
    const id = decodePublicId('cus', input.assigned_customer_id);
    if (id === undefined) throw invalid(`${field}.assigned_customer_id`, 'invalid_id');
    customer = id;
  }
  return {
    code,
    max_uses: input.max_uses === undefined ? defaults.max_uses : input.max_uses,
    starts_at: starts,
    expires_at: expires,
    assigned_customer_id: customer,
    assigned_email: input.assigned_email ? normalizeEmail(input.assigned_email) : null,
    issued_source: defaults.source,
    metadata: input.metadata ?? {},
  };
}

/** Inserts codes; a code that exists in the environment is UNIQUE with `details.code`. */
export async function insertCodes(
  environmentId: string,
  voucherId: string,
  rows: Omit<typeof schema.voucherCode.$inferInsert, 'environment_id' | 'voucher_id'>[],
  context: EventContext,
  field = 'codes',
): Promise<CodeRow[]> {
  if (rows.length === 0) return [];
  const seen = new Set<string>();
  for (const [index, row] of rows.entries()) {
    if (seen.has(row.code)) {
      throw new ApiError({
        code: 'UNIQUE',
        field: `${field}[${String(index)}].code`,
        details: { code: row.code },
      });
    }
    seen.add(row.code);
  }
  const existing = await db.execute<{ code: string }>(sql`
    select code::text as code from voucher_code
    where environment_id = ${environmentId} and upper(code::text) in (${sql.join(
      [...seen].map((code) => sql`${code}`),
      sql`, `,
    )}) limit 1`);
  const taken = existing.rows[0]?.code;
  if (taken !== undefined) {
    const index = rows.findIndex((row) => row.code === taken.toUpperCase());
    throw new ApiError({
      code: 'UNIQUE',
      field: `${field}[${String(Math.max(index, 0))}].code`,
      details: { code: taken.toUpperCase() },
    });
  }
  try {
    return await db
      .insert(schema.voucherCode)
      .values(
        rows.map((row) => ({
          ...row,
          environment_id: environmentId,
          voucher_id: voucherId,
          issued_by_type: (row.issued_by_type ??
            context.principal.actor.type) as CodeRow['issued_by_type'],
          issued_by_id: row.issued_by_id ?? context.principal.actor.id,
        })),
      )
      .returning();
  } catch (error) {
    throw constraintError(error, field);
  }
}

// ---------------------------------------------------------------------------------------------
// Handlers

const PERSONAL_DEFAULTS = {
  prefix: '',
  length: 10,
  charset: 'crockford32' as Charset,
  validity_days: null as number | null,
  max_uses: 1 as number | null,
  max_codes_per_customer: 1,
  reuse_existing: true,
};

export function voucherHandlers(deps: DiscountDependencies) {
  const present = async (row: VoucherRow) => (await presentVouchers([row]))[0] as Voucher;

  async function taken(environmentId: string, reference: string, ignoreId?: string) {
    const rows = await db.execute(sql`select 1 from voucher where environment_id = ${environmentId}
      and external_reference = ${reference} ${ignoreId ? sql`and id <> ${ignoreId}` : sql``} limit 1`);
    return rows.rows.length > 0;
  }

  const decodeIds = (prefix: string, values: readonly string[], field: string): string[] =>
    values.map((value, index) => {
      const id = decodePublicId(prefix, value);
      if (id === undefined) throw invalid(`${field}[${String(index)}]`, 'invalid_id');
      return id;
    });

  async function checkChannels(rawIds: readonly string[], field: string) {
    const found = await deps.references.channels([...new Set(rawIds)]);
    const byId = new Map(found.map((channel) => [channel.id, channel]));
    for (const id of rawIds) {
      if (!byId.has(id)) throw invalid(field, 'channel_not_found');
    }
    return byId;
  }

  async function normalizePredicate(value: unknown, field: string): Promise<PredicateNode> {
    const result = validatePredicate(value, { kind: 'catalogue', fieldPath: field, channels: [] });
    if (!result.valid || result.normalized === null) {
      const first = result.errors[0];
      throw invalid(first?.path ?? field, first?.reason ?? 'invalid_predicate', {
        issues: result.errors,
      });
    }
    for (const [prefix, ids] of Object.entries(result.referenced)) {
      const missing = await deps.references.missing(prefix, ids);
      if (missing.length > 0) {
        throw invalid(field, 'unknown_ids', {
          missing_ids: missing.map((id) => encodePublicId(prefix, id)),
        });
      }
    }
    return result.normalized;
  }

  /** The scalar columns an input sets, validated (§5.8). */
  async function fieldColumns(
    input: Loose<Omit<CreateInput & UpdateInput, 'channel_listings' | 'applicability'>>,
    current: VoucherRow | undefined,
    environmentId: string,
  ): Promise<Partial<VoucherInsert>> {
    const out: Partial<VoucherInsert> = {};
    if (input.name !== undefined) out.name = checkName(input.name);
    if (input.description !== undefined) out.description = input.description;
    if (input.starts_at !== undefined)
      out.starts_at = input.starts_at === null ? null : new Date(input.starts_at);
    if (input.ends_at !== undefined)
      out.ends_at = input.ends_at === null ? null : new Date(input.ends_at);
    const starts = out.starts_at === undefined ? (current?.starts_at ?? null) : out.starts_at;
    const ends = out.ends_at === undefined ? (current?.ends_at ?? null) : out.ends_at;
    if (starts !== null && ends !== null && ends.getTime() <= starts.getTime()) {
      throw invalid('ends_at', 'must_be_after_starts_at');
    }
    for (const key of [
      'source',
      'code_mode',
      'reward_value_type',
      'reward_value',
      'item_application',
      'max_discounted_units',
      'gift_quantity',
      'shipping_country_codes',
      'usage_limit',
      'default_code_max_uses',
      'max_uses_per_customer',
      'new_customers_only',
      'staff_only',
      'requires_login',
      'min_quantity',
      'combines_with_catalogue',
      'combines_with_line',
      'combines_with_order_promotions',
      'combines_with_other_vouchers',
      'combines_with_shipping',
      'exclude_discounted_items',
      'exclude_price_list_items',
      'budget_overflow',
      'priority',
      'personal_code_settings',
      'show_in_customer_wallet',
      'metadata',
      'private_metadata',
    ] as const) {
      const value = input[key];
      if (value !== undefined) (out as Record<string, unknown>)[key] = value;
    }
    if (input.gift_variant_ids !== undefined) {
      out.gift_variant_ids = decodeIds('var', input.gift_variant_ids, 'gift_variant_ids');
      const missing = await deps.references.missing('var', out.gift_variant_ids);
      if (missing.length > 0) {
        throw invalid('gift_variant_ids', 'unknown_ids', {
          missing_ids: missing.map((id) => encodePublicId('var', id)),
        });
      }
    }
    if (input.shipping_method_ids !== undefined)
      out.shipping_method_ids = decodeIds('shm', input.shipping_method_ids, 'shipping_method_ids');
    for (const [key, prefix] of [
      ['eligible_customer_group_ids', 'cgr'],
      ['excluded_customer_group_ids', 'cgr'],
      ['eligible_segment_ids', 'seg'],
      ['eligible_loyalty_tier_ids', 'ltr'],
    ] as const) {
      const value = input[key];
      if (value !== undefined) out[key] = decodeIds(prefix, value, key);
    }
    // Segment and tier offers need an identified customer (BR-F13-23).
    const segments = out.eligible_segment_ids ?? current?.eligible_segment_ids ?? [];
    const tiers = out.eligible_loyalty_tier_ids ?? current?.eligible_loyalty_tier_ids ?? [];
    if (segments.length > 0 || tiers.length > 0) out.requires_login = true;
    if (input.promotion_id !== undefined) {
      if (input.promotion_id === null) out.promotion_id = null;
      else {
        const id = decodePublicId('prm', input.promotion_id);
        if (id === undefined) throw invalid('promotion_id', 'invalid_id');
        const [target] = await db
          .select({ id: schema.promotion.id, gated: schema.promotion.is_code_gated })
          .from(schema.promotion)
          .where(
            and(eq(schema.promotion.environment_id, environmentId), eq(schema.promotion.id, id)),
          )
          .limit(1);
        if (!target) throw invalid('promotion_id', 'not_found');
        if (!target.gated) throw invalid('promotion_id', 'promotion_not_code_gated');
        out.promotion_id = id;
      }
    }
    if (input.applicability_predicate !== undefined) {
      out.applicability_predicate =
        input.applicability_predicate === null
          ? null
          : await normalizePredicate(input.applicability_predicate, 'applicability_predicate');
    }
    if (input.budget_amounts !== undefined) {
      const rawKeys = Object.keys(input.budget_amounts).map((key) => {
        const id = decodePublicId('chn', key);
        if (id === undefined) throw invalid('budget_amounts', 'invalid_channel_id');
        return id;
      });
      await checkChannels(rawKeys, 'budget_amounts');
      out.budget_amounts = Object.fromEntries(
        Object.entries(input.budget_amounts).map(([key, value]) => [
          decodePublicId('chn', key) as string,
          value,
        ]),
      );
    }
    if (input.external_reference !== undefined) {
      const reference =
        input.external_reference === null ? null : input.external_reference.trim() || null;
      if (
        reference !== null &&
        reference !== current?.external_reference &&
        (await taken(environmentId, reference, current?.id))
      ) {
        throw new ApiError({ code: 'UNIQUE', field: 'external_reference' });
      }
      out.external_reference = reference;
    }
    return out;
  }

  /** §5.8 type rules on the merged row (write time). */
  function checkShape(row: Omit<VoucherInsert, 'environment_id'>) {
    const type = row.type;
    const valueType = row.reward_value_type ?? null;
    if ((type === 'free_gift' || type === 'promotion') && valueType !== null)
      throw invalid('reward_value_type', 'not_allowed_for_type');
    if (valueType === 'fixed_price' && type !== 'shipping')
      throw invalid('reward_value_type', 'fixed_price_only_for_shipping');
    if (valueType === 'percentage' && isSet(row.reward_value)) {
      const value = Number(row.reward_value);
      if (!(value > 0 && value <= 100)) throw invalid('reward_value', 'percentage_out_of_range');
    }
    if (type !== 'promotion' && isSet(row.promotion_id))
      throw invalid('promotion_id', 'only_for_promotion_type');
    if (
      type !== 'shipping' &&
      ((row.shipping_country_codes?.length ?? 0) > 0 || (row.shipping_method_ids?.length ?? 0) > 0)
    ) {
      throw invalid('shipping_method_ids', 'only_for_shipping_type');
    }
    if (type !== 'free_gift' && (row.gift_variant_ids?.length ?? 0) > 0)
      throw invalid('gift_variant_ids', 'only_for_free_gift_type');
    if (isSet(row.max_discounted_units) && row.item_application !== 'each_unit')
      throw invalid('max_discounted_units', 'each_unit_only');
  }

  async function writeListings(
    environmentId: string,
    voucherId: string,
    listings: NonNullable<CreateInput['channel_listings']>,
  ) {
    const raw = listings.map((listing, index) => {
      const id = decodePublicId('chn', listing.channel_id);
      if (id === undefined)
        throw invalid(`channel_listings[${String(index)}].channel_id`, 'invalid_id');
      return id;
    });
    if (new Set(raw).size !== raw.length) throw invalid('channel_listings', 'duplicate_channel');
    const byId = await checkChannels(raw, 'channel_listings');
    await db
      .delete(schema.voucherChannelListing)
      .where(eq(schema.voucherChannelListing.voucher_id, voucherId));
    if (listings.length === 0) return;
    await db.insert(schema.voucherChannelListing).values(
      listings.map((listing, index) => ({
        environment_id: environmentId,
        voucher_id: voucherId,
        channel_id: raw[index] as string,
        currency: (byId.get(raw[index] as string) as { currency: string }).currency,
        reward_value: listing.reward_value ?? null,
        max_discount_amount: listing.max_discount_amount ?? null,
        min_spent_amount: listing.min_spent_amount ?? null,
      })),
    );
  }

  async function writeApplicability(
    environmentId: string,
    voucherId: string,
    rows: NonNullable<CreateInput['applicability']>,
  ) {
    const prepared = rows.map((entry, index) => {
      const prefix = ENTITY_PREFIX[entry.entity_type] as string;
      const id = decodePublicId(prefix, entry.entity_id);
      if (id === undefined)
        throw invalid(`applicability[${String(index)}].entity_id`, 'invalid_id');
      return {
        environment_id: environmentId,
        voucher_id: voucherId,
        mode: entry.mode,
        entity_type: entry.entity_type,
        entity_id: id,
        include_descendants:
          entry.entity_type === 'category' ? (entry.include_descendants ?? true) : false,
      };
    });
    const byPrefix = new Map<string, string[]>();
    for (const row of prepared) {
      const prefix = ENTITY_PREFIX[row.entity_type] as string;
      byPrefix.set(prefix, [...(byPrefix.get(prefix) ?? []), row.entity_id]);
    }
    for (const [prefix, ids] of byPrefix) {
      const missing = await deps.references.missing(prefix, ids);
      if (missing.length > 0) {
        throw invalid('applicability', 'unknown_ids', {
          missing_ids: missing.map((id) => encodePublicId(prefix, id)),
        });
      }
    }
    await db
      .delete(schema.voucherApplicability)
      .where(eq(schema.voucherApplicability.voucher_id, voucherId));
    if (prepared.length === 0) return;
    try {
      await db.insert(schema.voucherApplicability).values(prepared);
    } catch (error) {
      throw constraintError(error, 'applicability');
    }
  }

  /** Activation needs (BR-F13-07 for vouchers); INVALID with every problem in `details.issues`. */
  async function assertActivatable(row: VoucherRow, at: Date) {
    const issues: Issue[] = [];
    const listings = await db
      .select()
      .from(schema.voucherChannelListing)
      .where(eq(schema.voucherChannelListing.voucher_id, row.id));
    if (listings.length === 0)
      issues.push({ field: 'channel_listings', reason: 'at_least_one_channel' });
    const valueType = row.reward_value_type;
    if (row.type === 'entire_order' || row.type === 'specific_items' || row.type === 'shipping') {
      if (valueType === null && row.type !== 'shipping')
        issues.push({ field: 'reward_value_type', reason: 'required' });
      for (const [index, listing] of listings.entries()) {
        const value =
          listing.reward_value ?? (valueType === 'percentage' ? row.reward_value : null);
        if (value === null && !(row.type === 'shipping' && valueType === null)) {
          issues.push({
            field: `channel_listings[${String(index)}].reward_value`,
            reason: 'required',
          });
        }
      }
    }
    if (row.type === 'free_gift' && row.gift_variant_ids.length === 0)
      issues.push({ field: 'gift_variant_ids', reason: 'required' });
    if (row.type === 'promotion' && row.promotion_id === null)
      issues.push({ field: 'promotion_id', reason: 'required' });
    if (row.ends_at !== null && row.ends_at.getTime() <= at.getTime())
      issues.push({ field: 'ends_at', reason: 'must_be_in_the_future' });
    if (issues.length > 0) {
      throw new ApiError({
        code: 'INVALID',
        field: issues[0]?.field ?? 'channel_listings',
        details: { reason: issues[0]?.reason, issues },
      });
    }
  }

  async function updateRow(
    current: VoucherRow,
    changes: Partial<VoucherInsert>,
    context: OperationContext,
    operation: string,
    options: { emitUpdated?: boolean; extra?: Record<string, [unknown, unknown]> } = {},
  ): Promise<VoucherRow> {
    let updated: VoucherRow | undefined;
    try {
      [updated] = await db
        .update(schema.voucher)
        .set({ ...changes, version: sql`${schema.voucher.version} + 1`, ...actorColumns(context) })
        .where(eq(schema.voucher.id, current.id))
        .returning();
    } catch (error) {
      throw constraintError(error, 'external_reference');
    }
    if (!updated) throw notFound();
    await writeAudit(deps.audit, context, {
      operation,
      action: 'update',
      resource: { type: 'voucher', id: updated.id, display: updated.name },
      before: current,
      after: updated,
    });
    const diff = { ...diffFields(current, updated, VOUCHER_CHANGE_FIELDS), ...options.extra };
    if (options.emitUpdated !== false && Object.keys(diff).length > 0) {
      await emit(context, 'voucher.updated', updated.id, await voucherSnapshot(updated), diff);
    }
    return updated;
  }

  async function emitTransition(
    context: EventContext,
    row: VoucherRow,
    types: readonly string[],
  ): Promise<void> {
    const snapshot = await voucherSnapshot(row);
    for (const type of types) {
      if (type === 'voucher.ended') {
        await emit(context, type, row.id, {
          voucher: snapshot,
          end_reason: row.end_reason ?? 'manual',
        });
      } else await emit(context, type, row.id, snapshot);
    }
  }

  async function transition(
    op: LifecycleOp,
    ref: string,
    expectedVersion: number | undefined,
    context: OperationContext,
  ): Promise<Voucher> {
    const environment = environmentOf(context);
    const current = await findVoucher(environment.id, ref, { lock: true, field: 'id' });
    if (expectedVersion !== undefined) assertExpectedVersion(current.version, expectedVersion);
    if (!canTransition(op, current.status)) {
      throw new ApiError({
        code: 'STATE_TRANSITION',
        details: { from: current.status, operation: op },
      });
    }
    const now = deps.now();
    let changes: Partial<VoucherInsert> = {};
    let events: string[] = [];
    switch (op) {
      case 'activate': {
        await assertActivatable(current, now);
        if (current.starts_at !== null && current.starts_at.getTime() > now.getTime()) {
          changes = { status: 'scheduled' };
          events = ['voucher.activated'];
        } else {
          changes = { status: 'active', started_at: now, end_reason: null, ended_at: null };
          events = ['voucher.activated', 'voucher.started'];
        }
        break;
      }
      case 'unschedule':
        changes = { status: 'draft' };
        break;
      case 'pause':
        changes = { status: 'paused' };
        events = ['voucher.paused'];
        break;
      case 'resume': {
        if (current.ends_at !== null && current.ends_at.getTime() <= now.getTime())
          throw invalid('ends_at', 'must_be_in_the_future');
        if (current.status === 'ended') {
          if (current.usage_limit !== null && current.usage_count >= current.usage_limit)
            throw invalid('usage_limit', 'limit_reached');
          for (const [channel, limit] of Object.entries(current.budget_amounts)) {
            if (Number(current.discount_totals[channel] ?? 0) >= Number(limit))
              throw invalid('budget_amounts', 'budget_exhausted');
          }
          changes = {
            status: 'active',
            end_reason: null,
            ended_at: null,
            started_at: current.started_at ?? now,
          };
          events = ['voucher.resumed', 'voucher.started'];
        } else {
          changes = { status: 'active', started_at: current.started_at ?? now };
          events = ['voucher.resumed'];
        }
        break;
      }
      case 'end':
        changes = { status: 'ended', end_reason: 'manual', ended_at: now };
        events = ['voucher.ended'];
        break;
      case 'archive':
        changes = { status: 'archived', archived_at: now };
        events = ['voucher.archived'];
        break;
      case 'unarchive':
        changes = { status: 'draft', archived_at: null };
        break;
    }
    const updated = await updateRow(current, changes, context, `voucher.${op}`, {
      emitUpdated: false,
    });
    if (events.length > 0) await emitTransition(context, updated, events);
    else
      await emit(
        context,
        'voucher.updated',
        updated.id,
        await voucherSnapshot(updated),
        diffFields(current, updated, ['status']),
      );
    return present(updated);
  }

  async function createOne(input: CreateInput, context: OperationContext): Promise<VoucherRow> {
    const environment = environmentOf(context);
    if (input.activate === true && !context.principal.permissions.has('discounts:publish')) {
      throw new ApiError({
        code: 'PERMISSION_DENIED',
        details: { required: ['discounts:publish'] },
      });
    }
    if (input.code !== undefined && input.codes !== undefined)
      throw invalid('code', 'code_or_codes');
    const name = checkName(input.name);
    const fields = await fieldColumns(input, undefined, environment.id);
    const values = {
      ...fields,
      id: newId(),
      environment_id: environment.id,
      name,
      type: input.type,
      created_by_type: context.principal.actor.type,
      created_by_id: context.principal.actor.id,
      ...actorColumns(context),
    };
    if (values.type === 'promotion' && !isSet(values.promotion_id))
      throw invalid('promotion_id', 'required');
    checkShape(values);
    let row: VoucherRow | undefined;
    try {
      [row] = await db.insert(schema.voucher).values(values).returning();
    } catch (error) {
      throw constraintError(error, 'external_reference');
    }
    if (!row) throw new ApiError({ code: 'INTERNAL' });
    if (input.channel_listings) await writeListings(environment.id, row.id, input.channel_listings);
    if (input.applicability) await writeApplicability(environment.id, row.id, input.applicability);
    const inline: CodeInput[] =
      input.code !== undefined ? [{ code: input.code }] : (input.codes ?? []);
    const prepared = inline.map((code, index) =>
      prepareCode(code, input.code !== undefined ? 'code' : `codes[${String(index)}]`, {
        max_uses: row.default_code_max_uses,
        source: 'manual',
      }),
    );
    const codes = await insertCodes(
      environment.id,
      row.id,
      prepared,
      context,
      input.code !== undefined ? 'code' : 'codes',
    );
    await writeAudit(deps.audit, context, {
      operation: 'voucher.create',
      action: 'create',
      resource: { type: 'voucher', id: row.id, display: row.name },
      after: row,
    });
    await emit(context, 'voucher.created', row.id, await voucherSnapshot(row));
    if (codes.length > 0) {
      await emit(context, 'voucher.codes_created', row.id, {
        voucher_id: vchId(row.id),
        batch_id: null,
        count: codes.length,
      });
    }
    return row;
  }

  async function hasRedemptions(row: VoucherRow): Promise<number> {
    const found = await db.execute<{ n: number }>(
      sql`select count(*)::int as n from voucher_redemption where voucher_id = ${row.id}`,
    );
    return Math.max(found.rows[0]?.n ?? 0, row.usage_count);
  }

  type TransitionInput = { id: string; expected_version?: number | undefined };
  const lifecycle =
    (op: LifecycleOp) =>
    async (input: TransitionInput, context: OperationContext): Promise<Voucher> =>
      transition(op, input.id, input.expected_version, context);

  return {
    create: (async (input, context) => {
      const row = await createOne(input, context);
      if (input.activate === true) await transition('activate', vchId(row.id), undefined, context);
      return present(await findVoucher(row.environment_id, vchId(row.id)));
    }) satisfies OperationHandler<typeof voucherCreate>,

    update: (async (input, context) => {
      const environment = environmentOf(context);
      const current = await findVoucher(environment.id, input.id, { lock: true, field: 'id' });
      if (input.expected_version !== undefined)
        assertExpectedVersion(current.version, input.expected_version);
      if (current.status === 'archived') {
        throw new ApiError({
          code: 'STATE_TRANSITION',
          details: { from: 'archived', operation: 'update' },
        });
      }
      const changes = await fieldColumns(input, current, environment.id);
      if (input.type !== undefined && input.type !== current.type) {
        if ((await hasRedemptions(current)) > 0) {
          throw new ApiError({
            code: 'STATE_TRANSITION',
            field: 'type',
            details: { reason: 'type_immutable_after_redemption' },
          });
        }
        changes.type = input.type;
      }
      const merged = { ...current, ...changes };
      if (merged.type === 'promotion' && merged.promotion_id === null)
        throw invalid('promotion_id', 'required');
      checkShape(merged);
      const extra: Record<string, [unknown, unknown]> = {};
      if (input.channel_listings !== undefined) {
        await writeListings(environment.id, current.id, input.channel_listings);
        extra['channel_listings'] = [null, ['changed']];
      }
      if (input.applicability !== undefined) {
        await writeApplicability(environment.id, current.id, input.applicability);
        extra['applicability'] = [null, ['changed']];
      }
      const updated = await updateRow(current, changes, context, 'voucher.update', { extra });
      return present(updated);
    }) satisfies OperationHandler<typeof voucherUpdate>,

    get: (async (input, context) => {
      const environment = environmentOf(context);
      return present(await findVoucher(environment.id, input.id, { field: 'id' }));
    }) satisfies OperationHandler<typeof voucherGet>,

    list: (async (input, context) => {
      const environment = environmentOf(context);
      const list = resolveList(input, LIST_SPEC);
      const cursorQuery = {
        op: 'voucher.list',
        filter: input.filter ?? null,
        search: list.search,
        sort: list.sort,
      };
      const after = list.after ? context.cursors.verify(list.after, cursorQuery) : undefined;
      const like = list.search ? `%${escapeLike(list.search)}%` : undefined;
      const search = like
        ? sql`(name ilike ${like} or external_reference ilike ${like} or exists (select 1 from voucher_code c where c.voucher_id = voucher.id and c.code::text ilike ${like}))`
        : sql`true`;
      const split = takeChannelFilter(list.filter);
      const channelCondition =
        split.ids.length === 0
          ? sql`true`
          : sql`id in (select voucher_id from voucher_channel_listing where channel_id in (${inList(split.ids)}))`;
      const base = sql`environment_id = ${environment.id} and ${predicateToSql(split.rest, FILTER_COLUMNS)} and ${search} and ${channelCondition}`;
      const found = await db.execute<{ id: string }>(sql`
        select id, lower(name) as name_key, created_at, ends_at, usage_count from voucher
        where ${base} and ${after ? keysetWhere(list.sort, after, SORT_COLUMNS) : sql`true`}
        order by ${orderBy(list.sort, SORT_COLUMNS)}
        limit ${list.first + 1}`);
      const cursorSort = list.sort.map((key) =>
        key.field === 'name' ? { ...key, field: 'name_key' } : key,
      );
      const page = buildPage(
        found.rows,
        { ...list, sort: cursorSort },
        cursorQuery,
        context.cursors,
      );
      let total: number | undefined;
      if (list.includeTotal) {
        const counted = await db.execute<{ n: string }>(
          sql`select count(*)::text as n from voucher where ${base}`,
        );
        total = Number(counted.rows[0]?.n ?? 0);
      }
      const ids = page.items.map((item) => item.id);
      const rows =
        ids.length === 0
          ? []
          : await db
              .select()
              .from(schema.voucher)
              .where(sql`${schema.voucher.id} in (${inList(ids)})`);
      const byId = new Map(rows.map((row) => [row.id, row]));
      const ordered = ids
        .map((id) => byId.get(id))
        .filter((row): row is VoucherRow => row !== undefined);
      return {
        items: await presentVouchers(ordered),
        page_info: page.page_info,
        ...(total === undefined ? {} : { total_count: total }),
      };
    }) satisfies OperationHandler<typeof voucherList>,

    delete: (async (input, context) => {
      const environment = environmentOf(context);
      const row = await findVoucher(environment.id, input.id, { lock: true, field: 'id' });
      const used = await hasRedemptions(row);
      if (used > 0) {
        throw new ApiError({
          code: 'DEPENDENCY',
          details: { blockers: [{ type: 'redemption', count: used }] },
        });
      }
      await db.delete(schema.voucher).where(eq(schema.voucher.id, row.id));
      await writeAudit(deps.audit, context, {
        operation: 'voucher.delete',
        action: 'delete',
        resource: { type: 'voucher', id: row.id, display: row.name },
        before: row,
      });
      await emit(context, 'voucher.deleted', row.id, {
        id: vchId(row.id),
        name: row.name,
        external_reference: row.external_reference,
      });
      return { deleted: true as const };
    }) satisfies OperationHandler<typeof voucherDelete>,

    activate: lifecycle('activate') satisfies OperationHandler<typeof voucherActivate>,
    unschedule: lifecycle('unschedule') satisfies OperationHandler<typeof voucherUnschedule>,
    pause: lifecycle('pause') satisfies OperationHandler<typeof voucherPause>,
    resume: lifecycle('resume') satisfies OperationHandler<typeof voucherResume>,
    end: lifecycle('end') satisfies OperationHandler<typeof voucherEnd>,
    archive: lifecycle('archive') satisfies OperationHandler<typeof voucherArchive>,
    unarchive: lifecycle('unarchive') satisfies OperationHandler<typeof voucherUnarchive>,

    duplicate: (async (input, context) => {
      const environment = environmentOf(context);
      const source = await findVoucher(environment.id, input.id, { field: 'id' });
      if (input.copy_codes && input.code_suffix === undefined)
        throw invalid('code_suffix', 'required');
      const full = await present(source);
      const copy = await createOne(
        {
          name: input.name ?? `${source.name} (copy)`.slice(0, 250),
          type: source.type,
          description: source.description,
          starts_at: iso(source.starts_at),
          ends_at: iso(source.ends_at),
          code_mode: source.code_mode,
          reward_value_type: source.reward_value_type ?? null,
          reward_value: source.reward_value,
          item_application: source.item_application,
          max_discounted_units: source.max_discounted_units,
          applicability_predicate: full.applicability_predicate,
          gift_variant_ids: full.gift_variant_ids,
          gift_quantity: source.gift_quantity,
          promotion_id: full.promotion_id,
          shipping_country_codes: source.shipping_country_codes,
          shipping_method_ids: full.shipping_method_ids,
          usage_limit: source.usage_limit,
          default_code_max_uses: source.default_code_max_uses,
          max_uses_per_customer: source.max_uses_per_customer,
          new_customers_only: source.new_customers_only,
          staff_only: source.staff_only,
          requires_login: source.requires_login,
          min_quantity: source.min_quantity,
          eligible_customer_group_ids: full.eligible_customer_group_ids,
          excluded_customer_group_ids: full.excluded_customer_group_ids,
          eligible_segment_ids: full.eligible_segment_ids,
          eligible_loyalty_tier_ids: full.eligible_loyalty_tier_ids,
          combines_with_catalogue: source.combines_with_catalogue,
          combines_with_line: source.combines_with_line,
          combines_with_order_promotions: source.combines_with_order_promotions,
          combines_with_other_vouchers: source.combines_with_other_vouchers,
          combines_with_shipping: source.combines_with_shipping,
          exclude_discounted_items: source.exclude_discounted_items,
          exclude_price_list_items: source.exclude_price_list_items,
          budget_amounts: full.budget_amounts,
          budget_overflow: source.budget_overflow,
          priority: source.priority,
          personal_code_settings: full.personal_code_settings,
          show_in_customer_wallet: source.show_in_customer_wallet,
          metadata: source.metadata,
          channel_listings: full.channel_listings.map((listing) => ({
            channel_id: listing.channel_id,
            reward_value: listing.reward_value,
            max_discount_amount: listing.max_discount_amount,
            min_spent_amount: listing.min_spent_amount,
          })),
          applicability: full.applicability,
        },
        context,
      );
      if (input.copy_codes && input.code_suffix !== undefined) {
        const suffix = input.code_suffix.toUpperCase();
        const codes = await db
          .select()
          .from(schema.voucherCode)
          .where(eq(schema.voucherCode.voucher_id, source.id));
        const rows = codes.map((code) => ({
          code: `${code.code.toUpperCase()}${suffix}`.slice(0, 64),
          max_uses: code.max_uses,
          starts_at: code.starts_at,
          expires_at: code.expires_at,
          issued_source: code.issued_source,
          metadata: code.metadata,
        }));
        for (let start = 0; start < rows.length; start += 1000) {
          await insertCodes(environment.id, copy.id, rows.slice(start, start + 1000), context);
        }
        if (rows.length > 0) {
          await emit(context, 'voucher.codes_created', copy.id, {
            voucher_id: vchId(copy.id),
            batch_id: null,
            count: rows.length,
          });
        }
      }
      return present(copy);
    }) satisfies OperationHandler<typeof voucherDuplicate>,

    issuePersonalCode: (async (input, context) => {
      const environment = environmentOf(context);
      const voucher = await findVoucher(environment.id, input.id, { lock: true, field: 'id' });
      if (voucher.status !== 'active' && voucher.status !== 'scheduled') {
        throw new ApiError({
          code: 'STATE_TRANSITION',
          details: { from: voucher.status, operation: 'issue_personal_code' },
        });
      }
      let customerId: string | null = null;
      if (input.customer_id) {
        const id = decodePublicId('cus', input.customer_id);
        if (id === undefined) throw invalid('customer_id', 'invalid_id');
        customerId = id;
      }
      const email = input.email ? normalizeEmail(input.email) : null;
      const result = (row: CodeRow, reused: boolean) => ({
        code: row.code.toUpperCase(),
        voucher_code_id: vccId(row.id),
        expires_at: iso(row.expires_at),
        reused,
      });
      const byReference = async () =>
        input.issue_reference === undefined
          ? undefined
          : (
              await db
                .select()
                .from(schema.voucherCode)
                .where(
                  and(
                    eq(schema.voucherCode.voucher_id, voucher.id),
                    eq(schema.voucherCode.issue_reference, input.issue_reference),
                  ),
                )
                .limit(1)
            )[0];
      const existing = await byReference();
      if (existing) return result(existing, false);

      const s = {
        ...PERSONAL_DEFAULTS,
        ...(voucher.personal_code_settings as Partial<typeof PERSONAL_DEFAULTS> | null),
        ...input.overrides,
      };
      const now = deps.now();
      const identity = sql`(${customerId ? sql`assigned_customer_id = ${customerId}` : sql`false`} or ${email ? sql`lower(assigned_email::text) = ${email}` : sql`false`})`;
      const live = sql`is_active and (expires_at is null or expires_at > ${now.toISOString()}) and (max_uses is null or use_count < max_uses)`;
      if (s.reuse_existing) {
        const reusable = await db.execute<{ id: string }>(sql`
          select id from voucher_code where voucher_id = ${voucher.id} and ${identity} and ${live}
          order by created_at desc limit 1`);
        const id = reusable.rows[0]?.id;
        if (id) {
          const [row] = await db
            .select()
            .from(schema.voucherCode)
            .where(eq(schema.voucherCode.id, id));
          if (row) return result(row, true);
        }
      }
      const active = await db.execute<{ n: number }>(sql`
        select count(*)::int as n from voucher_code where voucher_id = ${voucher.id} and ${identity} and ${live}`);
      if ((active.rows[0]?.n ?? 0) >= s.max_codes_per_customer) {
        throw discountError('VOUCHER_PERSONAL_CODE_LIMIT', undefined, {
          max_codes_per_customer: s.max_codes_per_customer,
        });
      }
      let expires: Date | null = !isSet(s.validity_days)
        ? null
        : new Date(now.getTime() + s.validity_days * 86_400_000);
      if (voucher.ends_at !== null && (expires === null || voucher.ends_at < expires))
        expires = voucher.ends_at;
      const pattern = `${s.prefix}${'#'.repeat(s.length)}`;
      for (let attempt = 0; attempt < 8; attempt += 1) {
        const [inserted] = await db
          .insert(schema.voucherCode)
          .values({
            environment_id: environment.id,
            voucher_id: voucher.id,
            code: renderCode(pattern, s.charset),
            max_uses: s.max_uses ?? null,
            assigned_customer_id: customerId,
            assigned_email: email,
            issued_source: 'api',
            issued_by_type: context.principal.actor.type,
            issued_by_id: context.principal.actor.id,
            issue_reference: input.issue_reference ?? null,
            expires_at: expires,
          })
          .onConflictDoNothing()
          .returning()
          .catch((error: unknown) => {
            throw constraintError(error, 'customer_id');
          });
        if (!inserted) {
          // A concurrent call with the same reference won; otherwise the random code collided.
          const raced = await byReference();
          if (raced) return result(raced, false);
          continue;
        }
        await writeAudit(deps.audit, context, {
          operation: 'voucher.issue_personal_code',
          action: 'create',
          resource: {
            type: 'voucher_code',
            id: inserted.id,
            display: inserted.code,
            parent: { type: 'voucher', id: voucher.id },
          },
          after: inserted,
        });
        await emit(context, 'voucher.code_issued', voucher.id, {
          voucher_id: vchId(voucher.id),
          voucher_code_id: vccId(inserted.id),
          code: inserted.code.toUpperCase(),
          customer_id: customerId ? encodePublicId('cus', customerId) : null,
          email,
          expires_at: iso(inserted.expires_at),
          issue_reference: inserted.issue_reference,
          issued_by: { type: context.principal.actor.type, id: context.principal.actor.id },
        });
        return result(inserted, false);
      }
      throw discountError('TOO_MANY_COLLISIONS');
    }) satisfies OperationHandler<typeof voucherIssuePersonalCode>,

    /** For the scheduler and commit (F13.10). */
    emitTransition,
  };
}

export type VoucherHandlers = ReturnType<typeof voucherHandlers>;
