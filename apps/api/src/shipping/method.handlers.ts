import {
  ApiError,
  MAX_EXCLUDED_PRODUCTS_PER_METHOD,
  MAX_METHODS_PER_ZONE,
  MAX_POSTAL_RULES_PER_METHOD,
  BUILT_RATE_TYPES,
  CarrierRateConfigSchema,
  assertExpectedVersion,
  decodePublicId,
  resolveList,
  shippingError,
  type ListSpec,
  type ShippingMethod,
  type shippingMethodBulkUpdateListings,
  type shippingMethodCreate,
  type shippingMethodDelete,
  type shippingMethodExcludeProducts,
  type shippingMethodGet,
  type shippingMethodIncludeProducts,
  type shippingMethodList,
  type shippingMethodReorder,
  type shippingMethodSetChannelListings,
  type shippingMethodSetPostalRules,
  type shippingMethodSetTiers,
  type shippingMethodTranslate,
  type shippingMethodUpdate,
} from '@commerce/contracts';
import { db, eq, newId, schema, sql } from '@commerce/db';
import { predicateToSql, type FilterColumns } from '../attributes/sql-filter.js';
import {
  diffFields,
  emit,
  environmentOf,
  invalid,
  notFound,
  writeAudit,
} from '../attributes/support.js';
import type { OperationContext, OperationHandler } from '../gateway/handlers.js';
import { buildPage, keysetWhere, orderBy, type SortColumns } from '../lists/index.js';
import { findZone } from './zone.handlers.js';
import {
  amount,
  apiInvalid,
  assertZoneInChannel,
  checkPattern,
  currencyDecimals,
  eventSnapshot,
  findChannelRef,
  findMethod,
  idList,
  presentMethods,
  shmId,
  shzId,
  sourceHash,
  stored,
  type ChannelRef,
  type MethodRow,
} from './method-data.js';
import { divRoundHalfUp, formatDecimal, mul, ONE, parseDecimal, roundCurrency } from './money.js';
import type { ShippingDependencies } from './ports.js';

// F17 §5.5–5.10, §6.2, §9.3 shipping methods (slice F17.2): methods, channel listings, tiers,
// postal rules, product exclusions, translations, reorder and bulk listing updates.

type CreateInput = Parameters<OperationHandler<typeof shippingMethodCreate>>[0];
type ListingItem = NonNullable<CreateInput['channel_listings']>[number];
type TierItem = Parameters<OperationHandler<typeof shippingMethodSetTiers>>[0]['tiers'][number];
type RuleItem = NonNullable<CreateInput['postal_rules']>[number];

export const METHOD_CHANGE_FIELDS = [
  'name',
  'internal_name',
  'description',
  'rate_type',
  'carrier_service_code',
  'pickup_point_provider',
  'pickup_point_types',
  'min_weight_grams',
  'max_weight_grams',
  'max_parcel_length_mm',
  'max_parcel_width_mm',
  'max_parcel_height_mm',
  'max_parcels',
  'use_dimensional_weight',
  'dim_divisor',
  'processing_days_override',
  'cutoff_time_override',
  'transit_days_min',
  'transit_days_max',
  'delivery_weekdays',
  'use_carrier_estimate',
  'tax_class_id',
  'requires_phone',
  'allows_cash_on_delivery',
  'is_active',
  'sort',
  'rate_config',
  'local_delivery_config',
  'label_defaults',
  'external_reference',
  'metadata',
] as const;

const LIST_SPEC: ListSpec = {
  filters: {
    is_active: ['eq'],
    name: ['eq', 'neq', 'in', 'nin', 'contains', 'starts_with'],
    zone_id: ['eq', 'in'],
    channel_id: ['eq', 'in'],
    rate_type: ['eq', 'in'],
    fulfillment_type: ['eq', 'in'],
    carrier_account_id: ['eq', 'in'],
  },
  sortable: ['name', 'sort', 'created_at', 'updated_at'],
  defaultSort: [{ field: 'sort' }, { field: 'name' }],
};
const SORT_COLUMNS: SortColumns = {
  id: sql`id`,
  name: sql`lower(name)`,
  sort: sql`sort`,
  created_at: sql`created_at`,
  updated_at: sql`updated_at`,
};
const FILTER_COLUMNS: FilterColumns = {
  id: { expr: sql`id`, type: 'uuid', prefix: 'shm' },
  created_at: { expr: sql`created_at`, type: 'timestamp' },
  updated_at: { expr: sql`updated_at`, type: 'timestamp' },
  is_active: { expr: sql`is_active`, type: 'boolean' },
  name: { expr: sql`name`, type: 'text' },
  rate_type: { expr: sql`rate_type`, type: 'text' },
  fulfillment_type: { expr: sql`fulfillment_type`, type: 'text' },
  carrier_account_id: { expr: sql`carrier_account_id`, type: 'uuid', prefix: 'cra' },
  external_reference: { expr: sql`external_reference`, type: 'text' },
};

const has = <T>(value: T | null | undefined): value is T => value !== null && value !== undefined;

const escapeLike = (text: string) => text.replaceAll(/[%_\\]/g, '\\$&');

const actorColumns = (context: OperationContext) => ({
  updated_by_type: context.principal.actor.type,
  updated_by_id: context.principal.actor.id,
});

function uniqueViolation(error: unknown, field: string): unknown {
  let current: unknown = error;
  for (let depth = 0; depth < 4 && current !== null && typeof current === 'object'; depth += 1) {
    if ((current as { code?: unknown }).code === '23505') {
      return new ApiError({ code: 'UNIQUE', field });
    }
    current = (current as { cause?: unknown }).cause;
  }
  return error;
}

const LISTING_FIELDS = [
  ['price', 'price_amount'],
  ['additional_item', 'additional_item_amount'],
  ['min_order_value', 'min_order_value_amount'],
  ['max_order_value', 'max_order_value_amount'],
  ['free_above', 'free_above_amount'],
  ['handling_fee', 'handling_fee_amount'],
  ['fallback_price', 'fallback_price_amount'],
] as const;
type ListingColumn = (typeof LISTING_FIELDS)[number][1];

type ListingPatch = Partial<Record<ListingColumn, string | null>> & { is_enabled?: boolean };

/** Rate types whose price comes from the listing's own price (BR-F17-10). */
const PRICE_FROM_LISTING = new Set(['flat', 'per_item']);

function tierBasis(
  method: Pick<MethodRow, 'rate_type' | 'rate_config'>,
): 'weight' | 'price' | 'quantity' | undefined {
  switch (method.rate_type) {
    case 'weight_based':
      return 'weight';
    case 'price_based':
      return 'price';
    case 'table': {
      const dimension = method.rate_config['dimension'];
      return dimension === 'price' || dimension === 'quantity' ? dimension : 'weight';
    }
    case 'flat':
    case 'per_item':
    case 'free':
    case 'carrier_calculated':
    case 'external_app':
      return undefined;
  }
}

function checkRateConfig(rateType: string, config: Record<string, unknown>): void {
  if (rateType === 'external_app') {
    const keys = Object.keys(config).filter((key) => key !== 'cache_ttl_seconds');
    const ttl = config['cache_ttl_seconds'];
    if (keys.length > 0) throw invalid(`rate_config.${keys[0]}`, 'invalid_rate_config');
    if (
      ttl !== undefined &&
      (typeof ttl !== 'number' || !Number.isInteger(ttl) || ttl < 0 || ttl > 86_400)
    ) {
      throw invalid('rate_config.cache_ttl_seconds', 'invalid_rate_config');
    }
  }
  if (rateType === 'carrier_calculated') {
    const parsed = CarrierRateConfigSchema.safeParse(config);
    if (!parsed.success) {
      const issue = parsed.error.issues[0];
      const path = issue?.path.map(String).join('.') ?? '';
      throw invalid(path === '' ? 'rate_config' : `rate_config.${path}`, 'invalid_rate_config');
    }
  }
  if (rateType === 'table') {
    const dimension = config['dimension'];
    if (
      dimension !== undefined &&
      dimension !== 'weight' &&
      dimension !== 'price' &&
      dimension !== 'quantity'
    ) {
      throw invalid('rate_config.dimension', 'invalid_dimension');
    }
  }
  if (rateType === 'per_item') {
    const mode = config['count_mode'];
    if (mode !== undefined && mode !== 'units' && mode !== 'lines') {
      throw invalid('rate_config.count_mode', 'invalid_count_mode');
    }
  }
}

function checkDescription(description: Record<string, unknown> | null | undefined): void {
  if (description === null || description === undefined) return;
  const blocks = description['blocks'];
  if (Array.isArray(blocks) && blocks.length > 20)
    throw invalid('description', 'too_many_blocks', { max: 20 });
}

export function methodHandlers(deps: ShippingDependencies) {
  async function snapshotOf(row: MethodRow): Promise<ShippingMethod> {
    const [presented] = await presentMethods([row]);
    if (!presented) throw new ApiError({ code: 'INTERNAL' });
    return presented;
  }

  async function reload(id: string): Promise<MethodRow> {
    const [row] = await db
      .select()
      .from(schema.shippingMethod)
      .where(eq(schema.shippingMethod.id, id))
      .limit(1);
    if (!row) throw notFound();
    return row;
  }

  async function bump(row: MethodRow, context: OperationContext): Promise<MethodRow> {
    const [updated] = await db
      .update(schema.shippingMethod)
      .set({
        version: sql`${schema.shippingMethod.version} + 1`,
        updated_at: new Date(),
        ...actorColumns(context),
      })
      .where(eq(schema.shippingMethod.id, row.id))
      .returning();
    if (!updated) throw notFound();
    return updated;
  }

  /** Audit and the `updated` event of a change to the parts of a method (listings, tiers, …). */
  async function finishPartChange(
    context: OperationContext,
    operation: string,
    before: MethodRow,
    beforeSnapshot: ShippingMethod,
    key: keyof ShippingMethod,
  ): Promise<ShippingMethod> {
    const updated = await bump(before, context);
    const after = await snapshotOf(updated);
    if (JSON.stringify(beforeSnapshot[key]) !== JSON.stringify(after[key])) {
      await writeAudit(deps.audit, context, {
        operation,
        action: 'update',
        resource: { type: 'shipping_method', id: updated.id, display: updated.name },
        before: { [key]: beforeSnapshot[key] },
        after: { [key]: after[key] },
      });
      await emit(context, 'shipping.method.updated', updated.id, eventSnapshot(after), {
        [key]: [beforeSnapshot[key], after[key]],
      });
    }
    return after;
  }

  // -- listings -------------------------------------------------------------------------------

  /** Builds the column patch of a listing input; amounts validated against the channel currency. */
  async function listingPatch(
    item: Partial<Record<(typeof LISTING_FIELDS)[number][0], string | null | undefined>> & {
      is_enabled?: boolean | undefined;
    },
    channel: ChannelRef,
    field: string,
  ): Promise<ListingPatch> {
    const decimals = await currencyDecimals(channel.currency);
    const patch: ListingPatch = {};
    for (const [key, column] of LISTING_FIELDS) {
      const value = item[key];
      if (value === undefined) continue;
      patch[column] = value === null ? null : stored(amount(value, decimals, `${field}.${key}`));
    }
    if (item.is_enabled !== undefined) patch.is_enabled = item.is_enabled;
    return patch;
  }

  async function upsertListing(
    method: MethodRow,
    channel: ChannelRef,
    patch: ListingPatch,
    context: OperationContext,
    field: string,
  ): Promise<void> {
    await assertZoneInChannel(method.shipping_zone_id, channel.id, `${field}.channel_id`);
    const [existing] = await db
      .select()
      .from(schema.shippingMethodChannelListing)
      .where(
        sql`${schema.shippingMethodChannelListing.shipping_method_id} = ${method.id}
          and ${schema.shippingMethodChannelListing.channel_id} = ${channel.id}`,
      )
      .limit(1);
    const merged = { ...(existing ?? {}), ...patch } as Record<string, unknown>;
    const enabled = (merged['is_enabled'] as boolean | undefined) ?? true;
    const price = (merged['price_amount'] as string | null | undefined) ?? null;
    if (enabled && PRICE_FROM_LISTING.has(method.rate_type) && price === null) {
      throw invalid(`${field}.price`, 'price_required', { rate_type: method.rate_type });
    }
    // §5.7: a live-rate method that falls back to a price needs that price (BR-F17-24).
    if (
      enabled &&
      method.rate_type === 'carrier_calculated' &&
      (method.rate_config['on_failure'] ?? 'fallback_price') === 'fallback_price' &&
      ((merged['fallback_price_amount'] as string | null | undefined) ?? null) === null
    ) {
      throw invalid(`${field}.fallback_price`, 'fallback_price_required');
    }
    const min = merged['min_order_value_amount'] as string | null | undefined;
    const max = merged['max_order_value_amount'] as string | null | undefined;
    if (has(max) && parseDecimal(max) <= parseDecimal(min ?? '0')) {
      throw invalid(`${field}.max_order_value`, 'max_not_above_min');
    }
    if (existing) {
      if (Object.keys(patch).length === 0) return;
      await db
        .update(schema.shippingMethodChannelListing)
        .set({ ...patch, updated_at: new Date(), ...actorColumns(context) })
        .where(eq(schema.shippingMethodChannelListing.id, existing.id));
      return;
    }
    await db.insert(schema.shippingMethodChannelListing).values({
      environment_id: method.environment_id,
      shipping_method_id: method.id,
      channel_id: channel.id,
      currency: channel.currency,
      ...patch,
      ...actorColumns(context),
    });
  }

  async function applyListings(
    method: MethodRow,
    items: readonly ListingItem[],
    context: OperationContext,
  ): Promise<void> {
    const seen = new Set<string>();
    for (const [index, item] of items.entries()) {
      const field = `channel_listings[${String(index)}]`;
      const channel = await findChannelRef(item.channel_id, `${field}.channel_id`);
      if (seen.has(channel.id)) throw invalid(`${field}.channel_id`, 'duplicate_channel');
      seen.add(channel.id);
      await upsertListing(
        method,
        channel,
        await listingPatch(item, channel, field),
        context,
        field,
      );
    }
  }

  // -- tiers ----------------------------------------------------------------------------------

  async function replaceTiers(
    method: MethodRow,
    channel: ChannelRef,
    items: readonly TierItem[],
    field: string,
  ): Promise<void> {
    const basis = tierBasis(method);
    if (items.length > 0 && basis === undefined) {
      throw invalid(field, 'rate_type_has_no_tiers', { rate_type: method.rate_type });
    }
    if (items.length > 0) await assertZoneInChannel(method.shipping_zone_id, channel.id, field);
    const decimals = await currencyDecimals(channel.currency);
    const boundPlaces = basis === 'price' ? decimals : basis === 'weight' ? 3 : 0;
    const rows: (typeof schema.shippingMethodRateTier.$inferInsert)[] = [];
    for (const [index, item] of items.entries()) {
      const at = `${field}[${String(index)}]`;
      const hasDestination =
        has(item.destination_country) ||
        has(item.destination_subdivision) ||
        has(item.destination_postal_pattern);
      if (hasDestination && method.rate_type !== 'table') {
        throw invalid(at, 'destination_only_for_table');
      }
      const min = amount(item.min_value ?? '0', boundPlaces, `${at}.min_value`);
      const max = !has(item.max_value)
        ? null
        : amount(item.max_value, boundPlaces, `${at}.max_value`);
      if (max !== null && max <= min) throw invalid(`${at}.max_value`, 'max_not_above_min');
      const perAmount = !has(item.per_unit_amount)
        ? null
        : amount(item.per_unit_amount, decimals, `${at}.per_unit_amount`);
      const perSize = !has(item.per_unit_size)
        ? null
        : amount(item.per_unit_size, boundPlaces, `${at}.per_unit_size`);
      if ((perAmount === null) !== (perSize === null) || (perSize !== null && perSize <= 0n)) {
        throw invalid(`${at}.per_unit_size`, 'per_unit_pair');
      }
      const postal = !has(item.destination_postal_pattern)
        ? null
        : checkPattern(item.destination_postal_pattern, `${at}.destination_postal_pattern`);
      if (postal !== null && !has(item.destination_country)) {
        throw invalid(`${at}.destination_country`, 'country_required_for_postal');
      }
      rows.push({
        environment_id: method.environment_id,
        shipping_method_id: method.id,
        channel_id: channel.id,
        basis: basis ?? 'weight',
        min_value: stored(min),
        max_value: max === null ? null : stored(max),
        destination_country: item.destination_country?.toUpperCase() ?? null,
        destination_subdivision: item.destination_subdivision ?? null,
        destination_postal_pattern: postal,
        price_amount: stored(amount(item.price, decimals, `${at}.price`)),
        per_unit_amount: perAmount === null ? null : stored(perAmount),
        per_unit_size: perSize === null ? null : stored(perSize),
        currency: channel.currency,
        sort: item.sort ?? index,
      });
    }
    // BR-F17-13: tiers of the same destination do not overlap ([min, max) ranges).
    const groups = new Map<string, { min: bigint; max: bigint | null; index: number }[]>();
    for (const [index, row] of rows.entries()) {
      const key = [
        row.destination_country,
        row.destination_subdivision,
        row.destination_postal_pattern,
      ].join('|');
      const list = groups.get(key) ?? [];
      list.push({
        min: parseDecimal(row.min_value as string),
        max: !has(row.max_value) ? null : parseDecimal(row.max_value),
        index,
      });
      groups.set(key, list);
    }
    for (const list of groups.values()) {
      list.sort((a, b) => (a.min < b.min ? -1 : a.min > b.min ? 1 : 0));
      for (let i = 1; i < list.length; i += 1) {
        const previous = list[i - 1];
        const current = list[i];
        if (previous && current && (previous.max === null || current.min < previous.max)) {
          throw shippingError('TIER_OVERLAP', `${field}[${String(current.index)}]`, {
            other_index: previous.index,
          });
        }
      }
    }
    await db.execute(
      sql`delete from shipping_method_rate_tier where shipping_method_id = ${method.id} and channel_id = ${channel.id}`,
    );
    for (const row of rows) await db.insert(schema.shippingMethodRateTier).values(row);
  }

  // -- postal rules ---------------------------------------------------------------------------

  function ruleRows(method: MethodRow, items: readonly RuleItem[], field: string) {
    return items.map((item, index) => {
      const at = `${field}[${String(index)}]`;
      return {
        environment_id: method.environment_id,
        shipping_method_id: method.id,
        country: item.country?.toUpperCase() ?? null,
        inclusion: item.inclusion,
        pattern: checkPattern(item.pattern, `${at}.pattern`),
        note: item.note ?? null,
      } satisfies typeof schema.shippingMethodPostalRule.$inferInsert;
    });
  }

  async function ruleCount(methodId: string): Promise<number> {
    const found = await db.execute<{ n: string }>(
      sql`select count(*)::text as n from shipping_method_postal_rule where shipping_method_id = ${methodId}`,
    );
    return Number(found.rows[0]?.n ?? 0);
  }

  async function addRules(method: MethodRow, items: readonly RuleItem[], field: string) {
    if ((await ruleCount(method.id)) + items.length > MAX_POSTAL_RULES_PER_METHOD) {
      throw invalid(field, 'too_many_rules', { max: MAX_POSTAL_RULES_PER_METHOD });
    }
    for (const row of ruleRows(method, items, field)) {
      await db.insert(schema.shippingMethodPostalRule).values(row);
    }
  }

  // -- products -------------------------------------------------------------------------------

  async function resolveProducts(refs: readonly string[], field: string): Promise<string[]> {
    const ids: string[] = [];
    for (const [index, ref] of refs.entries()) {
      const id = decodePublicId('prd', ref);
      if (id === undefined) throw notFound(`${field}[${String(index)}]`);
      if (!ids.includes(id)) ids.push(id);
    }
    const existing = await deps.catalog.productsExist(ids);
    for (const [index, id] of ids.entries()) {
      if (!existing.has(id)) throw notFound(`${field}[${String(index)}]`);
    }
    return ids;
  }

  async function excludedCount(methodId: string): Promise<number> {
    const found = await db.execute<{ n: string }>(
      sql`select count(*)::text as n from shipping_method_excluded_product where shipping_method_id = ${methodId}`,
    );
    return Number(found.rows[0]?.n ?? 0);
  }

  async function addExclusions(
    method: MethodRow,
    ids: readonly string[],
    context: OperationContext,
  ): Promise<number> {
    let added = 0;
    for (const id of ids) {
      const inserted = await db
        .insert(schema.shippingMethodExcludedProduct)
        .values({
          environment_id: method.environment_id,
          shipping_method_id: method.id,
          product_id: id,
          created_by_type: context.principal.actor.type,
          created_by_id: context.principal.actor.id,
        })
        .onConflictDoNothing()
        .returning();
      added += inserted.length;
    }
    if ((await excludedCount(method.id)) > MAX_EXCLUDED_PRODUCTS_PER_METHOD) {
      throw invalid('product_ids', 'too_many_excluded_products', {
        max: MAX_EXCLUDED_PRODUCTS_PER_METHOD,
      });
    }
    return added;
  }

  // -- method fields --------------------------------------------------------------------------

  type FieldInput = Partial<Omit<CreateInput, 'shipping_zone_id'>>;

  async function fieldValues(
    input: FieldInput,
    base: { rate_type: string; fulfillment_type: string },
  ): Promise<Partial<typeof schema.shippingMethod.$inferInsert>> {
    const out: Partial<typeof schema.shippingMethod.$inferInsert> = {};
    if (input.name !== undefined) {
      const name = input.name.normalize('NFC').trim();
      if (name.length < 1 || name.length > 200) throw invalid('name', 'invalid_length');
      out.name = name;
    }
    if (input.internal_name !== undefined) out.internal_name = input.internal_name?.trim() || null;
    if (input.description !== undefined) {
      checkDescription(input.description);
      out.description = input.description;
    }
    const rateType = input.rate_type ?? base.rate_type;
    if (input.rate_type !== undefined) {
      if (!(BUILT_RATE_TYPES as readonly string[]).includes(input.rate_type)) {
        throw invalid('rate_type', 'rate_type_not_available');
      }
      out.rate_type = input.rate_type;
    }
    if (input.rate_config !== undefined) {
      checkRateConfig(rateType, input.rate_config);
      out.rate_config = input.rate_config;
    }
    if (input.carrier_account_id !== undefined) {
      if (input.carrier_account_id === null) out.carrier_account_id = null;
      else {
        const id = decodePublicId('cra', input.carrier_account_id);
        if (id === undefined) throw notFound('carrier_account_id');
        const found = await db.execute(
          sql`select 1 from carrier_account where id = ${id}::uuid limit 1`,
        );
        if (found.rows.length === 0) throw notFound('carrier_account_id');
        out.carrier_account_id = id;
      }
    }
    if (input.external_app_id !== undefined) {
      if (input.external_app_id === null) out.external_app_id = null;
      else {
        // F04 apps have no table yet (§5.5): any well-formed app id is accepted.
        const id = decodePublicId('app', input.external_app_id);
        if (id === undefined) throw notFound('external_app_id');
        out.external_app_id = id;
      }
    }
    if (input.carrier_service_code !== undefined)
      out.carrier_service_code = input.carrier_service_code;
    if (input.pickup_point_provider !== undefined)
      out.pickup_point_provider = input.pickup_point_provider;
    if (input.pickup_point_types !== undefined)
      out.pickup_point_types = [...new Set(input.pickup_point_types)];
    if (input.min_weight_grams !== undefined) out.min_weight_grams = input.min_weight_grams;
    if (input.max_weight_grams !== undefined) out.max_weight_grams = input.max_weight_grams;
    if (input.max_parcel !== undefined) {
      out.max_parcel_length_mm = input.max_parcel?.length_mm ?? null;
      out.max_parcel_width_mm = input.max_parcel?.width_mm ?? null;
      out.max_parcel_height_mm = input.max_parcel?.height_mm ?? null;
    }
    if (input.max_parcels !== undefined) out.max_parcels = input.max_parcels;
    if (input.use_dimensional_weight !== undefined)
      out.use_dimensional_weight = input.use_dimensional_weight;
    if (input.dim_divisor !== undefined) out.dim_divisor = input.dim_divisor;
    if (input.processing_days_override !== undefined)
      out.processing_days_override = input.processing_days_override;
    if (input.cutoff_time_override !== undefined) {
      if (
        input.cutoff_time_override !== null &&
        !/^([01]\d|2[0-3]):[0-5]\d(:[0-5]\d)?$/.test(input.cutoff_time_override)
      ) {
        throw invalid('cutoff_time_override', 'invalid_time');
      }
      out.cutoff_time_override = input.cutoff_time_override;
    }
    if (input.transit_days_min !== undefined) out.transit_days_min = input.transit_days_min;
    if (input.transit_days_max !== undefined) out.transit_days_max = input.transit_days_max;
    if (input.delivery_weekdays !== undefined) {
      out.delivery_weekdays = [...new Set(input.delivery_weekdays)].sort((a, b) => a - b);
    }
    if (input.use_carrier_estimate !== undefined)
      out.use_carrier_estimate = input.use_carrier_estimate;
    if (input.tax_class_id !== undefined) {
      if (input.tax_class_id === null) out.tax_class_id = null;
      else {
        const id = decodePublicId('txc', input.tax_class_id);
        if (id === undefined || !(await deps.catalog.taxClassExists(id)))
          throw notFound('tax_class_id');
        out.tax_class_id = id;
      }
    }
    if (input.requires_phone !== undefined) out.requires_phone = input.requires_phone;
    if (input.allows_cash_on_delivery !== undefined)
      out.allows_cash_on_delivery = input.allows_cash_on_delivery;
    if (input.is_active !== undefined) out.is_active = input.is_active;
    if (input.sort !== undefined) out.sort = input.sort;
    if (input.local_delivery_config !== undefined)
      out.local_delivery_config = input.local_delivery_config;
    if (input.label_defaults !== undefined) out.label_defaults = input.label_defaults;
    if (input.external_reference !== undefined)
      out.external_reference = input.external_reference?.trim() || null;
    if (input.metadata !== undefined) out.metadata = input.metadata;
    if (input.private_metadata !== undefined) out.private_metadata = input.private_metadata;
    return out;
  }

  /** Cross-field rules on the merged row (BR-F17-11). */
  function checkMerged(row: {
    fulfillment_type: string;
    pickup_point_provider: string | null;
    min_weight_grams: string | null;
    max_weight_grams: string | null;
    transit_days_min: number | null;
    transit_days_max: number | null;
  }): void {
    if (row.fulfillment_type === 'pickup_point' && row.pickup_point_provider === null) {
      throw invalid('pickup_point_provider', 'required_for_pickup_point');
    }
    if (row.fulfillment_type !== 'pickup_point' && row.pickup_point_provider !== null) {
      throw invalid('pickup_point_provider', 'only_for_pickup_point');
    }
    if (
      row.max_weight_grams !== null &&
      parseDecimal(row.max_weight_grams) <= parseDecimal(row.min_weight_grams ?? '0')
    ) {
      throw invalid('max_weight_grams', 'max_not_above_min');
    }
    if (
      row.transit_days_min !== null &&
      row.transit_days_max !== null &&
      row.transit_days_max < row.transit_days_min
    ) {
      throw invalid('transit_days_max', 'max_below_min');
    }
  }

  /** BR-F17-10: a live-rate method needs a carrier account that quotes rates (F17.8). */
  async function checkCarrierRates(row: {
    rate_type: string;
    carrier_account_id: string | null;
    external_app_id?: string | null | undefined;
  }): Promise<void> {
    // §5.5: `external_app_id` is required iff the rate type is `external_app` (F17.6).
    const appId = row.external_app_id ?? null;
    if (row.rate_type === 'external_app' && appId === null) {
      throw invalid('external_app_id', 'required_for_external_app');
    }
    if (row.rate_type !== 'external_app' && appId !== null) {
      throw invalid('external_app_id', 'only_for_external_app');
    }
    if (row.rate_type !== 'carrier_calculated') return;
    if (row.carrier_account_id === null) {
      throw invalid('carrier_account_id', 'required_for_carrier_calculated');
    }
    const found = await db.execute(sql`select 1 from carrier_account
      where id = ${row.carrier_account_id}::uuid and (capabilities->>'rates')::boolean limit 1`);
    if (found.rows.length === 0) throw invalid('carrier_account_id', 'rates_not_supported');
  }

  /** An enabled service of the method's carrier account (§9.3 CARRIER_SERVICE_UNKNOWN, F17.7). */
  async function checkCarrierService(row: {
    carrier_account_id: string | null;
    carrier_service_code: string | null;
  }): Promise<void> {
    if (row.carrier_account_id === null || row.carrier_service_code === null) return;
    const found = await db.execute(sql`
      select 1 from carrier_account a, jsonb_array_elements(a.services) s
       where a.id = ${row.carrier_account_id}::uuid and s->>'code' = ${row.carrier_service_code}
         and (s->>'enabled')::boolean limit 1`);
    if (found.rows.length === 0) {
      throw shippingError('CARRIER_SERVICE_UNKNOWN', 'carrier_service_code', {
        code: row.carrier_service_code,
      });
    }
  }

  const present = async (row: MethodRow) => snapshotOf(row);

  return {
    create: (async (input, context) => {
      const environment = environmentOf(context);
      const zone = await findZone(environment.id, input.shipping_zone_id, {
        field: 'shipping_zone_id',
      });
      if (input.fulfillment_type === 'local_delivery') {
        throw invalid('fulfillment_type', 'fulfillment_type_not_available');
      }
      const {
        // eslint-disable-next-line @typescript-eslint/no-unused-vars -- the zone id is resolved above
        shipping_zone_id: _z,
        channel_listings,
        tiers,
        postal_rules,
        excluded_product_ids,
        ...fields
      } = input;
      const values = await fieldValues(fields, {
        rate_type: input.rate_type ?? 'flat',
        fulfillment_type: input.fulfillment_type ?? 'ship_to_address',
      });
      if (values.name === undefined) throw invalid('name', 'required');
      const count = await db.execute<{ n: string }>(
        sql`select count(*)::text as n from shipping_method where shipping_zone_id = ${zone.id}`,
      );
      if (Number(count.rows[0]?.n ?? 0) >= MAX_METHODS_PER_ZONE) {
        throw invalid('shipping_zone_id', 'method_limit', { max: MAX_METHODS_PER_ZONE });
      }
      const fulfillment = input.fulfillment_type ?? 'ship_to_address';
      checkMerged({
        fulfillment_type: fulfillment,
        pickup_point_provider: values.pickup_point_provider ?? null,
        min_weight_grams: values.min_weight_grams ?? null,
        max_weight_grams: values.max_weight_grams ?? null,
        transit_days_min: values.transit_days_min ?? null,
        transit_days_max: values.transit_days_max ?? null,
      });
      await checkCarrierService({
        carrier_account_id: values.carrier_account_id ?? null,
        carrier_service_code: values.carrier_service_code ?? null,
      });
      await checkCarrierRates({
        rate_type: values.rate_type ?? 'flat',
        carrier_account_id: values.carrier_account_id ?? null,
        external_app_id: values.external_app_id ?? null,
      });
      if (
        (values.rate_type ?? 'flat') === 'carrier_calculated' &&
        values.rate_config === undefined
      ) {
        values.rate_config = {};
      }
      let row: MethodRow | undefined;
      try {
        [row] = await db
          .insert(schema.shippingMethod)
          .values({
            ...values,
            name: values.name,
            id: newId(),
            environment_id: environment.id,
            shipping_zone_id: zone.id,
            fulfillment_type: fulfillment,
            created_by_type: context.principal.actor.type,
            created_by_id: context.principal.actor.id,
            ...actorColumns(context),
          })
          .returning();
      } catch (error) {
        throw uniqueViolation(error, 'external_reference');
      }
      if (!row) throw new ApiError({ code: 'INTERNAL' });
      await applyListings(row, channel_listings ?? [], context);
      const byChannel = new Map<string, { channel: ChannelRef; items: TierItem[] }>();
      for (const [index, tier] of (tiers ?? []).entries()) {
        const channel = await findChannelRef(tier.channel_id, `tiers[${String(index)}].channel_id`);
        const entry = byChannel.get(channel.id) ?? { channel, items: [] };
        entry.items.push(tier);
        byChannel.set(channel.id, entry);
      }
      for (const entry of byChannel.values())
        await replaceTiers(row, entry.channel, entry.items, 'tiers');
      await addRules(row, postal_rules ?? [], 'postal_rules');
      if (excluded_product_ids && excluded_product_ids.length > 0) {
        await addExclusions(
          row,
          await resolveProducts(excluded_product_ids, 'excluded_product_ids'),
          context,
        );
      }
      const snapshot = await snapshotOf(row);
      await writeAudit(deps.audit, context, {
        operation: 'shipping_method.create',
        action: 'create',
        resource: {
          type: 'shipping_method',
          id: row.id,
          display: row.name,
          parent: { type: 'shipping_zone', id: zone.id },
        },
        after: eventSnapshot(snapshot),
      });
      await emit(context, 'shipping.method.created', row.id, eventSnapshot(snapshot));
      return snapshot;
    }) satisfies OperationHandler<typeof shippingMethodCreate>,

    update: (async (input, context) => {
      const environment = environmentOf(context);
      const current = await findMethod(environment.id, input.id, { lock: true, field: 'id' });
      if (input.expected_version !== undefined) {
        assertExpectedVersion(current.version, input.expected_version);
      }
      // eslint-disable-next-line @typescript-eslint/no-unused-vars -- both are handled before
      const { id: _id, expected_version: _v, ...fields } = input;
      const values = await fieldValues(fields as FieldInput, current);
      // Leaving `external_app` drops its app unless the input names one (F17.6).
      if (
        values.rate_type !== undefined &&
        values.rate_type !== 'external_app' &&
        values.external_app_id === undefined
      ) {
        values.external_app_id = null;
      }
      const next = { ...current, ...values } as MethodRow;
      checkMerged(next);
      await checkCarrierService(next);
      await checkCarrierRates(next);
      if (
        values.rate_type === 'carrier_calculated' &&
        current.rate_type !== 'carrier_calculated' &&
        values.rate_config === undefined
      ) {
        // The settings of the previous rate type do not carry over.
        values.rate_config = {};
      }
      if (values.rate_type !== undefined && values.rate_type !== current.rate_type) {
        // The tiers of a method belong to its rate type; a change starts them over.
        await db.execute(
          sql`delete from shipping_method_rate_tier where shipping_method_id = ${current.id}`,
        );
      }
      if (values.rate_config !== undefined && tierBasis(next) !== tierBasis(current)) {
        await db.execute(
          sql`delete from shipping_method_rate_tier where shipping_method_id = ${current.id}`,
        );
      }
      const before = await snapshotOf(current);
      let updated: MethodRow;
      try {
        const [row] = await db
          .update(schema.shippingMethod)
          .set({
            ...values,
            version: sql`${schema.shippingMethod.version} + 1`,
            updated_at: new Date(),
            ...actorColumns(context),
          })
          .where(eq(schema.shippingMethod.id, current.id))
          .returning();
        if (!row) throw notFound();
        updated = row;
      } catch (error) {
        throw uniqueViolation(error, 'external_reference');
      }
      const after = await snapshotOf(updated);
      await writeAudit(deps.audit, context, {
        operation: 'shipping_method.update',
        action: 'update',
        resource: { type: 'shipping_method', id: updated.id, display: updated.name },
        before: eventSnapshot(before),
        after: eventSnapshot(after),
      });
      const diff = diffFields(current, updated, METHOD_CHANGE_FIELDS);
      if (JSON.stringify(before.tiers) !== JSON.stringify(after.tiers))
        diff['tiers'] = [before.tiers, after.tiers];
      if (Object.keys(diff).length > 0) {
        await emit(context, 'shipping.method.updated', updated.id, eventSnapshot(after), diff);
      }
      return after;
    }) satisfies OperationHandler<typeof shippingMethodUpdate>,

    get: (async (input, context) => {
      const environment = environmentOf(context);
      return present(await findMethod(environment.id, input.id, { field: 'id' }));
    }) satisfies OperationHandler<typeof shippingMethodGet>,

    list: (async (input, context) => {
      const environment = environmentOf(context);
      const list = resolveList(input, LIST_SPEC);
      const cursorQuery = {
        op: 'shipping_method.list',
        filter: input.filter ?? null,
        search: list.search,
        sort: list.sort,
      };
      const after = list.after ? context.cursors.verify(list.after, cursorQuery) : undefined;
      const like = list.search ? `%${escapeLike(list.search)}%` : undefined;
      const search = like
        ? sql`(name ilike ${like} or internal_name ilike ${like} or external_reference ilike ${like})`
        : sql`true`;
      // zone_id and channel_id filters are top-level and/eq|in only.
      const relations: ReturnType<typeof sql>[] = [];
      let rest = list.filter;
      const take = (node: NonNullable<typeof rest>): typeof rest => {
        if (node.kind === 'compare' && (node.path === 'zone_id' || node.path === 'channel_id')) {
          if (node.op !== 'eq' && node.op !== 'in')
            throw invalid(`filter.${node.path}`, 'operator_not_supported');
          const prefix = node.path === 'zone_id' ? 'shz' : 'chn';
          const ids = (Array.isArray(node.value) ? node.value : [node.value]).map((value) => {
            const id = decodePublicId(prefix, String(value));
            if (id === undefined) throw invalid(`filter.${node.path}`, 'invalid_id');
            return id;
          });
          relations.push(
            node.path === 'zone_id'
              ? sql`shipping_zone_id in (${idList(ids)})`
              : sql`id in (select shipping_method_id from shipping_method_channel_listing where channel_id in (${idList(ids)}))`,
          );
          return undefined;
        }
        if (node.kind === 'and') {
          const kept = node.items
            .map(take)
            .filter((item): item is NonNullable<typeof rest> => item !== undefined);
          return kept.length === 0 ? undefined : { kind: 'and', items: kept };
        }
        return node;
      };
      if (rest) rest = take(rest);
      const base = sql`environment_id = ${environment.id} and ${predicateToSql(rest, FILTER_COLUMNS)} and ${search}
        ${sql.join(
          relations.map((condition) => sql`and ${condition}`),
          sql` `,
        )}`;
      const found = await db.execute<{
        id: string;
        name_key: string;
        sort: number;
        created_at: string;
        updated_at: string;
      }>(sql`
        select id, lower(name) as name_key, sort, created_at, updated_at from shipping_method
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
          sql`select count(*)::text as n from shipping_method where ${base}`,
        );
        total = Number(counted.rows[0]?.n ?? 0);
      }
      const ids = page.items.map((item) => item.id);
      const rows =
        ids.length === 0
          ? []
          : await db
              .select()
              .from(schema.shippingMethod)
              .where(sql`${schema.shippingMethod.id} in (${idList(ids)})`);
      const byId = new Map(rows.map((row) => [row.id, row]));
      const ordered = ids
        .map((id) => byId.get(id))
        .filter((row): row is MethodRow => row !== undefined);
      return {
        items: await presentMethods(ordered),
        page_info: page.page_info,
        ...(total === undefined ? {} : { total_count: total }),
      };
    }) satisfies OperationHandler<typeof shippingMethodList>,

    delete: (async (input, context) => {
      const environment = environmentOf(context);
      const method = await findMethod(environment.id, input.id, { lock: true, field: 'id' });
      const blockers = await deps.methodBlockers.find(method.id);
      if (blockers.length > 0) throw new ApiError({ code: 'DEPENDENCY', details: { blockers } });
      await db.delete(schema.shippingMethod).where(eq(schema.shippingMethod.id, method.id));
      await writeAudit(deps.audit, context, {
        operation: 'shipping_method.delete',
        action: 'delete',
        resource: { type: 'shipping_method', id: method.id, display: method.name },
        before: method,
      });
      await emit(context, 'shipping.method.deleted', method.id, {
        id: shmId(method.id),
        shipping_zone_id: shzId(method.shipping_zone_id),
        name: method.name,
        external_reference: method.external_reference,
      });
      return { deleted: true };
    }) satisfies OperationHandler<typeof shippingMethodDelete>,

    setChannelListings: (async (input, context) => {
      const environment = environmentOf(context);
      const method = await findMethod(environment.id, input.id, { lock: true, field: 'id' });
      const before = await snapshotOf(method);
      await applyListings(method, input.upsert ?? [], context);
      for (const [index, ref] of (input.remove_channel_ids ?? []).entries()) {
        const channel = await findChannelRef(ref, `remove_channel_ids[${String(index)}]`);
        await db.execute(
          sql`delete from shipping_method_channel_listing where shipping_method_id = ${method.id} and channel_id = ${channel.id}`,
        );
        await db.execute(
          sql`delete from shipping_method_rate_tier where shipping_method_id = ${method.id} and channel_id = ${channel.id}`,
        );
      }
      return finishPartChange(
        context,
        'shipping_method.set_channel_listings',
        method,
        before,
        'channel_listings',
      );
    }) satisfies OperationHandler<typeof shippingMethodSetChannelListings>,

    setTiers: (async (input, context) => {
      const environment = environmentOf(context);
      const method = await findMethod(environment.id, input.id, { lock: true, field: 'id' });
      const channel = await findChannelRef(input.channel_id, 'channel_id');
      const before = await snapshotOf(method);
      await replaceTiers(method, channel, input.tiers, 'tiers');
      return finishPartChange(context, 'shipping_method.set_tiers', method, before, 'tiers');
    }) satisfies OperationHandler<typeof shippingMethodSetTiers>,

    setPostalRules: (async (input, context) => {
      const environment = environmentOf(context);
      const method = await findMethod(environment.id, input.id, { lock: true, field: 'id' });
      const before = await snapshotOf(method);
      if (input.rules !== undefined) {
        await db.execute(
          sql`delete from shipping_method_postal_rule where shipping_method_id = ${method.id}`,
        );
        await addRules(method, input.rules, 'rules');
      }
      if (input.remove !== undefined && input.remove.length > 0) {
        for (const [index, id] of input.remove.entries()) {
          if (!/^[0-9a-f-]{36}$/i.test(id)) throw notFound(`remove[${String(index)}]`);
        }
        await db.execute(
          sql`delete from shipping_method_postal_rule where shipping_method_id = ${method.id} and id in (${idList(input.remove)})`,
        );
      }
      if (input.add !== undefined) await addRules(method, input.add, 'add');
      return finishPartChange(
        context,
        'shipping_method.set_postal_rules',
        method,
        before,
        'postal_rules',
      );
    }) satisfies OperationHandler<typeof shippingMethodSetPostalRules>,

    excludeProducts: (async (input, context) => {
      const environment = environmentOf(context);
      const method = await findMethod(environment.id, input.id, { lock: true, field: 'id' });
      const ids = await resolveProducts(input.product_ids, 'product_ids');
      const added = await addExclusions(method, ids, context);
      const count = await excludedCount(method.id);
      if (added > 0) {
        const updated = await bump(method, context);
        await writeAudit(deps.audit, context, {
          operation: 'shipping_method.exclude_products',
          action: 'update',
          resource: { type: 'shipping_method', id: method.id, display: method.name },
          context: { product_count: added },
        });
        await emit(
          context,
          'shipping.method.updated',
          method.id,
          eventSnapshot(await snapshotOf(updated)),
          {
            excluded_product_count: [count - added, count],
          },
        );
      }
      return { excluded_product_count: count, added };
    }) satisfies OperationHandler<typeof shippingMethodExcludeProducts>,

    includeProducts: (async (input, context) => {
      const environment = environmentOf(context);
      const method = await findMethod(environment.id, input.id, { lock: true, field: 'id' });
      const ids: string[] = [];
      for (const [index, ref] of input.product_ids.entries()) {
        const id = decodePublicId('prd', ref);
        if (id === undefined) throw notFound(`product_ids[${String(index)}]`);
        ids.push(id);
      }
      const removed = await db.execute(
        sql`delete from shipping_method_excluded_product
          where shipping_method_id = ${method.id} and product_id in (${idList(ids)}) returning product_id`,
      );
      const count = await excludedCount(method.id);
      if (removed.rows.length > 0) {
        const updated = await bump(method, context);
        await writeAudit(deps.audit, context, {
          operation: 'shipping_method.include_products',
          action: 'update',
          resource: { type: 'shipping_method', id: method.id, display: method.name },
          context: { product_count: removed.rows.length },
        });
        await emit(
          context,
          'shipping.method.updated',
          method.id,
          eventSnapshot(await snapshotOf(updated)),
          {
            excluded_product_count: [count + removed.rows.length, count],
          },
        );
      }
      return { excluded_product_count: count, removed: removed.rows.length };
    }) satisfies OperationHandler<typeof shippingMethodIncludeProducts>,

    translate: (async (input, context) => {
      const environment = environmentOf(context);
      const method = await findMethod(environment.id, input.id, { lock: true, field: 'id' });
      if (has(input.name) && input.name.length > 200) throw invalid('name', 'invalid_length');
      checkDescription(input.description);
      const hash = sourceHash(method.name, method.description);
      await db
        .insert(schema.shippingMethodTranslation)
        .values({
          environment_id: method.environment_id,
          shipping_method_id: method.id,
          locale: input.locale,
          name: input.name ?? null,
          description: input.description ?? null,
          translated_by: input.translated_by ?? 'human',
          status: input.status ?? 'published',
          source_hash: hash,
        })
        .onConflictDoUpdate({
          target: [
            schema.shippingMethodTranslation.shipping_method_id,
            schema.shippingMethodTranslation.locale,
          ],
          set: {
            name: input.name ?? null,
            description: input.description ?? null,
            translated_by: input.translated_by ?? 'human',
            status: input.status ?? 'published',
            source_hash: hash,
            updated_at: new Date(),
          },
        });
      await writeAudit(deps.audit, context, {
        operation: 'shipping_method.translate',
        action: 'update',
        resource: { type: 'shipping_method', id: method.id, display: method.name },
        context: { locale: input.locale },
      });
      return snapshotOf(await reload(method.id));
    }) satisfies OperationHandler<typeof shippingMethodTranslate>,

    reorder: (async (input, context) => {
      const environment = environmentOf(context);
      const zone = await findZone(environment.id, input.zone_id, { lock: true, field: 'zone_id' });
      const rows = await db.execute<{ id: string }>(
        sql`select id from shipping_method where shipping_zone_id = ${zone.id} order by sort, name`,
      );
      const wanted: string[] = [];
      for (const [index, ref] of input.method_ids.entries()) {
        const id = decodePublicId('shm', ref);
        if (id === undefined) throw notFound(`method_ids[${String(index)}]`);
        wanted.push(id);
      }
      const have = new Set(rows.rows.map((row) => row.id));
      if (
        wanted.length !== have.size ||
        new Set(wanted).size !== wanted.length ||
        wanted.some((id) => !have.has(id))
      ) {
        throw invalid('method_ids', 'must_equal_zone_methods');
      }
      for (const [index, id] of wanted.entries()) {
        await db
          .update(schema.shippingMethod)
          .set({ sort: index, updated_at: new Date(), ...actorColumns(context) })
          .where(eq(schema.shippingMethod.id, id));
      }
      await writeAudit(deps.audit, context, {
        operation: 'shipping_method.reorder',
        action: 'update',
        resource: { type: 'shipping_zone', id: zone.id, display: zone.name },
        context: { method_ids: input.method_ids },
      });
      return { method_ids: wanted.map(shmId) };
    }) satisfies OperationHandler<typeof shippingMethodReorder>,

    bulkUpdateListings: (async (input, context) => {
      const environment = environmentOf(context);
      const dryRun = input.dry_run ?? false;
      const results: {
        method_id: string;
        channel_id: string;
        field?: string;
        before?: string | null;
        after?: string | null;
        ok: boolean;
        error?: string;
      }[] = [];
      if ((input.items === undefined) === (input.adjust === undefined)) {
        throw invalid('items', 'items_or_adjust');
      }
      const touched = new Map<string, MethodRow>();
      for (const item of input.items ?? []) {
        try {
          const method = await findMethod(environment.id, item.method_id, {
            lock: !dryRun,
            field: 'method_id',
          });
          const channel = await findChannelRef(item.channel_id, 'channel_id');
          const patch = await listingPatch(item, channel, 'item');
          if (!dryRun) {
            await upsertListing(method, channel, patch, context, 'item');
            touched.set(method.id, method);
          }
          results.push({ method_id: item.method_id, channel_id: item.channel_id, ok: true });
        } catch (error) {
          if (!(error instanceof ApiError)) throw error;
          results.push({
            method_id: item.method_id,
            channel_id: item.channel_id,
            ok: false,
            error: apiInvalid(error),
          });
        }
      }
      const adjust = input.adjust;
      if (adjust) {
        const channel = await findChannelRef(adjust.channel_id, 'adjust.channel_id');
        const decimals = await currencyDecimals(channel.currency);
        const column = LISTING_FIELDS.find(([key]) => key === adjust.field)?.[1];
        if (!column) throw invalid('adjust.field', 'unknown_field');
        const conditions = [
          sql`l.channel_id = ${channel.id}`,
          sql`m.environment_id = ${environment.id}`,
        ];
        if (adjust.zone_id) {
          const zone = await findZone(environment.id, adjust.zone_id, { field: 'adjust.zone_id' });
          conditions.push(sql`m.shipping_zone_id = ${zone.id}`);
        }
        if (adjust.method_ids?.length) {
          const ids = adjust.method_ids.map((ref, index) => {
            const id = decodePublicId('shm', ref);
            if (id === undefined) throw notFound(`adjust.method_ids[${String(index)}]`);
            return id;
          });
          conditions.push(sql`m.id in (${idList(ids)})`);
        }
        if (adjust.rate_type?.length) {
          conditions.push(
            sql`m.rate_type in (${sql.join(
              adjust.rate_type.map((value) => sql`${value}`),
              sql`, `,
            )})`,
          );
        }
        if (adjust.fulfillment_type?.length) {
          conditions.push(
            sql`m.fulfillment_type in (${sql.join(
              adjust.fulfillment_type.map((value) => sql`${value}`),
              sql`, `,
            )})`,
          );
        }
        const rows = await db.execute<{ method_id: string; value: string | null }>(sql`
          select l.shipping_method_id as method_id, l.${sql.raw(column)} as value
          from shipping_method_channel_listing l join shipping_method m on m.id = l.shipping_method_id
          where ${sql.join(conditions, sql` and `)} order by m.sort, m.name limit 1000`);
        const delta = parseDecimal(adjust.value);
        for (const row of rows.rows) {
          const publicId = shmId(row.method_id);
          const before = row.value === null ? null : parseDecimal(row.value);
          let next: bigint | null;
          if (adjust.mode === 'set') next = delta;
          else if (before === null) next = null;
          else if (adjust.mode === 'add') next = before + delta;
          else next = mul(before, ONE + divRoundHalfUp(delta * ONE, 100n * ONE));
          if (next !== null) next = roundCurrency(next, decimals);
          if (next !== null && next < 0n) {
            results.push({
              method_id: publicId,
              channel_id: adjust.channel_id,
              field: adjust.field,
              ok: false,
              error: 'INVALID',
            });
            continue;
          }
          if (next === null) {
            results.push({
              method_id: publicId,
              channel_id: adjust.channel_id,
              field: adjust.field,
              before: formatDecimal(before ?? 0n, decimals),
              after: null,
              ok: false,
              error: 'NO_VALUE',
            });
            continue;
          }
          const result = {
            method_id: publicId,
            channel_id: adjust.channel_id,
            field: adjust.field,
            before: before === null ? null : formatDecimal(before, decimals),
            after: formatDecimal(next, decimals),
            ok: true,
          };
          try {
            if (!dryRun) {
              const method = await findMethod(environment.id, publicId, { lock: true });
              await upsertListing(method, channel, { [column]: stored(next) }, context, 'adjust');
              touched.set(method.id, method);
            }
            results.push(result);
          } catch (error) {
            if (!(error instanceof ApiError)) throw error;
            results.push({ ...result, ok: false, error: apiInvalid(error) });
          }
        }
      }
      for (const method of touched.values()) {
        const updated = await bump(method, context);
        await writeAudit(deps.audit, context, {
          operation: 'shipping_method.bulk_update_listings',
          action: 'update',
          resource: { type: 'shipping_method', id: method.id, display: method.name },
        });
        await emit(
          context,
          'shipping.method.updated',
          method.id,
          eventSnapshot(await snapshotOf(updated)),
          {
            channel_listings: ['previous', 'bulk_update'],
          },
        );
      }
      return { results, dry_run: dryRun };
    }) satisfies OperationHandler<typeof shippingMethodBulkUpdateListings>,
  };
}
