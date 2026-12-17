import {
  ApiError,
  decodePublicId,
  encodePublicId,
  parsePostalPattern,
  shippingError,
  type ShippingMethod,
} from '@commerce/contracts';
import { and, db, eq, schema, sql } from '@commerce/db';
import { createHash } from 'node:crypto';
import { invalid, notFound } from '../attributes/support.js';
import type { MethodCfg, TierCfg } from './engine.js';
import { exceedsDecimals, formatDecimal, parseDecimal } from './money.js';

// Lookups, formatting and presentation shared by the method and delivery handlers (F17.2).

export type MethodRow = schema.ShippingMethodRow;
export type ListingRow = schema.ShippingMethodListingRow;
export type TierRow = schema.ShippingMethodTierRow;

export const shmId = (id: string) => encodePublicId('shm', id);
export const shzId = (id: string) => encodePublicId('shz', id);
export const chnId = (id: string) => encodePublicId('chn', id);

export const idList = (ids: readonly string[]) =>
  sql.join(
    ids.map((id) => sql`${id}::uuid`),
    sql`, `,
  );

/** `shm_…` or `ext:<external_reference>` → the method row (NOT_FOUND otherwise). */
export async function findMethod(
  environmentId: string,
  ref: string,
  options: { lock?: boolean; field?: string } = {},
): Promise<MethodRow> {
  let where;
  if (ref.startsWith('ext:')) where = eq(schema.shippingMethod.external_reference, ref.slice(4));
  else {
    const id = decodePublicId('shm', ref);
    if (id === undefined) throw notFound(options.field);
    where = eq(schema.shippingMethod.id, id);
  }
  const query = db
    .select()
    .from(schema.shippingMethod)
    .where(and(eq(schema.shippingMethod.environment_id, environmentId), where))
    .limit(1);
  const [row] = await (options.lock ? query.for('update') : query);
  if (!row) throw notFound(options.field);
  return row;
}

export type ChannelRef = { id: string; currency: string };

/** `chn_…` or the channel slug → its raw id and currency. */
export async function findChannelRef(ref: string, field: string): Promise<ChannelRef> {
  const id = decodePublicId('chn', ref);
  const found = await db.execute<{ id: string; currency_code: string }>(
    id === undefined
      ? sql`select id, currency_code from channel where slug = ${ref} limit 1`
      : sql`select id, currency_code from channel where id = ${id} limit 1`,
  );
  const row = found.rows[0];
  if (!row) throw notFound(field);
  return { id: row.id, currency: row.currency_code.trim() };
}

const decimalsCache = new Map<string, number>();

export async function currencyDecimals(code: string): Promise<number> {
  const cached = decimalsCache.get(code);
  if (cached !== undefined) return cached;
  const found = await db.execute<{ decimals: number }>(
    sql`select decimals from currency where code = ${code} limit 1`,
  );
  const decimals = found.rows[0]?.decimals ?? 2;
  decimalsCache.set(code, decimals);
  return decimals;
}

/** A decimal string within `decimals` places, as 4-decimal units. */
export function amount(value: string, decimals: number, field: string): bigint {
  const units = parseDecimal(value);
  if (exceedsDecimals(units, decimals))
    throw invalid(field, 'too_many_decimals', { max: decimals });
  return units;
}

/** The amount as stored (`numeric(19,4)`). */
export const stored = (units: bigint): string => formatDecimal(units, 4);

export function shown(raw: string | null, places: number): string | null {
  return raw === null ? null : formatDecimal(parseDecimal(raw), places);
}

/** The zone of the method is assigned to the channel (BR-F17-12). */
export async function assertZoneInChannel(
  zoneId: string,
  channelId: string,
  field: string,
): Promise<void> {
  const found = await db.execute(
    sql`select 1 from shipping_zone_channel where shipping_zone_id = ${zoneId} and channel_id = ${channelId} limit 1`,
  );
  if (found.rows.length === 0) {
    throw shippingError('ZONE_NOT_IN_CHANNEL', field, {
      zone_id: shzId(zoneId),
      channel_id: chnId(channelId),
    });
  }
}

/** A valid postal pattern in the form it is stored (`canonical`); INVALID_POSTAL_PATTERN otherwise. */
export function checkPattern(text: string, field: string): string {
  const parsed = parsePostalPattern(text);
  if (!parsed.ok) throw shippingError('INVALID_POSTAL_PATTERN', field, { pattern: text });
  return text.trim();
}

/** What a translation was written against; a changed source makes it outdated. */
export function sourceHash(name: string, description: unknown): string {
  return createHash('sha1')
    .update(JSON.stringify([name, description ?? null]))
    .digest('hex');
}

export type MethodParts = {
  listings: ListingRow[];
  tiers: TierRow[];
  rules: schema.ShippingMethodPostalRuleRow[];
  excluded: Map<string, number>;
  translations: schema.ShippingMethodTranslationRow[];
};

function groupBy<T>(rows: readonly T[], key: (row: T) => string): Map<string, T[]> {
  const out = new Map<string, T[]>();
  for (const row of rows) {
    const list = out.get(key(row)) ?? [];
    list.push(row);
    out.set(key(row), list);
  }
  return out;
}

export async function presentMethods(rows: readonly MethodRow[]): Promise<ShippingMethod[]> {
  if (rows.length === 0) return [];
  const ids = idList(rows.map((row) => row.id));
  // Sequential: one transaction client runs one query at a time.
  const listings = await db.execute<ListingRow>(
    sql`select * from shipping_method_channel_listing where shipping_method_id in (${ids}) order by created_at, id`,
  );
  const tiers = await db.execute<TierRow>(
    sql`select * from shipping_method_rate_tier where shipping_method_id in (${ids})
      order by channel_id, basis, sort, min_value, id`,
  );
  const rules = await db.execute<schema.ShippingMethodPostalRuleRow>(
    sql`select * from shipping_method_postal_rule where shipping_method_id in (${ids}) order by created_at, id`,
  );
  const excluded = await db.execute<{ shipping_method_id: string; n: string }>(
    sql`select shipping_method_id, count(*)::text as n from shipping_method_excluded_product
      where shipping_method_id in (${ids}) group by shipping_method_id`,
  );
  const translations = await db.execute<schema.ShippingMethodTranslationRow>(
    sql`select * from shipping_method_translation where shipping_method_id in (${ids}) order by locale`,
  );
  const decimals = new Map<string, number>();
  for (const code of new Set([...listings.rows, ...tiers.rows].map((row) => row.currency.trim()))) {
    decimals.set(code, await currencyDecimals(code));
  }
  const listingsOf = groupBy(listings.rows, (row) => row.shipping_method_id);
  const tiersOf = groupBy(tiers.rows, (row) => row.shipping_method_id);
  const rulesOf = groupBy(rules.rows, (row) => row.shipping_method_id);
  const translationsOf = groupBy(translations.rows, (row) => row.shipping_method_id);
  const excludedOf = new Map(excluded.rows.map((row) => [row.shipping_method_id, Number(row.n)]));
  return rows.map((row) => {
    const hash = sourceHash(row.name, row.description);
    return {
      id: shmId(row.id),
      shipping_zone_id: shzId(row.shipping_zone_id),
      name: row.name,
      internal_name: row.internal_name,
      description: row.description,
      fulfillment_type: row.fulfillment_type,
      rate_type: row.rate_type,
      carrier_account_id:
        row.carrier_account_id === null ? null : encodePublicId('cra', row.carrier_account_id),
      carrier_service_code: row.carrier_service_code,
      pickup_point_provider: row.pickup_point_provider,
      pickup_point_types: row.pickup_point_types,
      external_app_id:
        row.external_app_id === null ? null : encodePublicId('app', row.external_app_id),
      min_weight_grams: row.min_weight_grams,
      max_weight_grams: row.max_weight_grams,
      max_parcel: {
        length_mm: row.max_parcel_length_mm,
        width_mm: row.max_parcel_width_mm,
        height_mm: row.max_parcel_height_mm,
      },
      max_parcels: row.max_parcels,
      use_dimensional_weight: row.use_dimensional_weight,
      dim_divisor: row.dim_divisor,
      processing_days_override: row.processing_days_override,
      cutoff_time_override: row.cutoff_time_override,
      transit_days_min: row.transit_days_min,
      transit_days_max: row.transit_days_max,
      delivery_weekdays: row.delivery_weekdays,
      use_carrier_estimate: row.use_carrier_estimate,
      tax_class_id: row.tax_class_id === null ? null : encodePublicId('txc', row.tax_class_id),
      requires_phone: row.requires_phone,
      allows_cash_on_delivery: row.allows_cash_on_delivery,
      is_active: row.is_active,
      sort: row.sort,
      rate_config: row.rate_config,
      local_delivery_config: row.local_delivery_config,
      label_defaults: row.label_defaults,
      external_reference: row.external_reference,
      channel_listings: (listingsOf.get(row.id) ?? []).map((listing) => {
        const places = decimals.get(listing.currency.trim()) ?? 2;
        return {
          channel_id: chnId(listing.channel_id),
          currency: listing.currency.trim(),
          price: shown(listing.price_amount, places),
          additional_item: shown(listing.additional_item_amount, places),
          min_order_value: shown(listing.min_order_value_amount, places),
          max_order_value: shown(listing.max_order_value_amount, places),
          free_above: shown(listing.free_above_amount, places),
          handling_fee: shown(listing.handling_fee_amount, places),
          fallback_price: shown(listing.fallback_price_amount, places),
          is_enabled: listing.is_enabled,
        };
      }),
      tiers: (tiersOf.get(row.id) ?? []).map((tier) => {
        const places = decimals.get(tier.currency.trim()) ?? 2;
        const bound = tier.basis === 'price' ? places : tier.basis === 'weight' ? 3 : 0;
        return {
          id: tier.id,
          channel_id: chnId(tier.channel_id),
          basis: tier.basis,
          min_value: shown(tier.min_value, bound) ?? '0',
          max_value: shown(tier.max_value, bound),
          destination_country: tier.destination_country,
          destination_subdivision: tier.destination_subdivision,
          destination_postal_pattern: tier.destination_postal_pattern,
          price: shown(tier.price_amount, places) ?? '0',
          per_unit_amount: shown(tier.per_unit_amount, places),
          per_unit_size: shown(tier.per_unit_size, bound),
          currency: tier.currency.trim(),
          sort: tier.sort,
        };
      }),
      postal_rules: (rulesOf.get(row.id) ?? []).map((rule) => ({
        id: rule.id,
        country: rule.country,
        inclusion: rule.inclusion,
        pattern: rule.pattern,
        note: rule.note,
      })),
      excluded_product_count: excludedOf.get(row.id) ?? 0,
      translations: (translationsOf.get(row.id) ?? []).map((translation) => ({
        locale: translation.locale,
        name: translation.name,
        description: translation.description,
        translated_by: translation.translated_by,
        status: translation.status,
        is_outdated: translation.source_hash !== hash,
      })),
      metadata: row.metadata,
      private_metadata: row.private_metadata,
      version: row.version,
      created_at: new Date(row.created_at).toISOString(),
      updated_at: new Date(row.updated_at).toISOString(),
    };
  });
}

/** What goes into events: the method without private metadata and translations. */
export function eventSnapshot(method: ShippingMethod) {
  /* eslint-disable @typescript-eslint/no-unused-vars -- these two are left out of events */
  const { private_metadata: _p, translations: _t, ...rest } = method;
  /* eslint-enable @typescript-eslint/no-unused-vars -- end of the block above */
  return rest;
}

const big = (value: string | null) => (value === null ? null : parseDecimal(value));

/** The engine's view of methods for one channel (listing, tiers, rules, exclusions loaded). */
export async function loadMethodConfigs(
  rows: readonly MethodRow[],
  channelId: string,
): Promise<MethodCfg[]> {
  if (rows.length === 0) return [];
  const ids = idList(rows.map((row) => row.id));
  const listings = await db.execute<ListingRow>(
    sql`select * from shipping_method_channel_listing where shipping_method_id in (${ids}) and channel_id = ${channelId}`,
  );
  const tiers = await db.execute<TierRow>(
    sql`select * from shipping_method_rate_tier where shipping_method_id in (${ids}) and channel_id = ${channelId}`,
  );
  const rules = await db.execute<schema.ShippingMethodPostalRuleRow>(
    sql`select * from shipping_method_postal_rule where shipping_method_id in (${ids})`,
  );
  const excluded = await db.execute<{ shipping_method_id: string; product_id: string }>(
    sql`select shipping_method_id, product_id from shipping_method_excluded_product where shipping_method_id in (${ids})`,
  );
  const accountIds = [
    ...new Set(rows.flatMap((row) => (row.carrier_account_id ? [row.carrier_account_id] : []))),
  ];
  const divisors =
    accountIds.length === 0
      ? { rows: [] }
      : await db.execute<{ id: string; dim_divisor: number; is_active: boolean; rates: boolean }>(
          sql`select id, dim_divisor, is_active, coalesce((capabilities->>'rates')::boolean, false) as rates
            from carrier_account where id in (${idList(accountIds)})`,
        );
  const divisorOf = new Map(divisors.rows.map((row) => [row.id, row.dim_divisor]));
  const accountOf = new Map(divisors.rows.map((row) => [row.id, row]));
  const listingOf = new Map(listings.rows.map((row) => [row.shipping_method_id, row]));
  const tiersOf = groupBy(tiers.rows, (row) => row.shipping_method_id);
  const rulesOf = groupBy(rules.rows, (row) => row.shipping_method_id);
  const excludedOf = groupBy(excluded.rows, (row) => row.shipping_method_id);
  return rows.map((row) => {
    const listing = listingOf.get(row.id);
    return {
      id: row.id,
      rate_type: row.rate_type,
      fulfillment_type: row.fulfillment_type,
      rate_config: row.rate_config,
      min_weight: big(row.min_weight_grams),
      max_weight: big(row.max_weight_grams),
      max_parcel: [
        big(row.max_parcel_length_mm),
        big(row.max_parcel_width_mm),
        big(row.max_parcel_height_mm),
      ],
      max_parcels: row.max_parcels,
      use_dimensional_weight: row.use_dimensional_weight,
      dim_divisor: row.dim_divisor,
      carrier_dim_divisor:
        row.carrier_account_id === null ? null : (divisorOf.get(row.carrier_account_id) ?? null),
      external_app_id: row.external_app_id,
      carrier: (() => {
        const account =
          row.carrier_account_id === null ? undefined : accountOf.get(row.carrier_account_id);
        return account ? { active: account.is_active, rates: account.rates } : null;
      })(),
      excluded_product_ids: new Set(
        (excludedOf.get(row.id) ?? []).map((entry) => entry.product_id),
      ),
      postal_rules: (rulesOf.get(row.id) ?? []).map((rule) => ({
        country: rule.country?.trim() ?? null,
        inclusion: rule.inclusion,
        pattern: rule.pattern,
      })),
      listing: listing
        ? {
            channel_id: listing.channel_id,
            currency: listing.currency.trim(),
            price: big(listing.price_amount),
            additional_item: big(listing.additional_item_amount),
            min_order_value: big(listing.min_order_value_amount),
            max_order_value: big(listing.max_order_value_amount),
            free_above: big(listing.free_above_amount),
            handling_fee: big(listing.handling_fee_amount),
            fallback_price: big(listing.fallback_price_amount),
            is_enabled: listing.is_enabled,
          }
        : undefined,
      tiers: (tiersOf.get(row.id) ?? []).map((tier): TierCfg => ({
        basis: tier.basis,
        min: parseDecimal(tier.min_value),
        max: big(tier.max_value),
        country: tier.destination_country?.trim() ?? null,
        subdivision: tier.destination_subdivision,
        postal: tier.destination_postal_pattern,
        price: parseDecimal(tier.price_amount),
        per_unit_amount: big(tier.per_unit_amount),
        per_unit_size: big(tier.per_unit_size),
        sort: tier.sort,
      })),
    };
  });
}

export function apiInvalid(error: unknown): string {
  if (error instanceof ApiError) return error.items[0]?.code ?? 'INVALID';
  return 'INVALID';
}
