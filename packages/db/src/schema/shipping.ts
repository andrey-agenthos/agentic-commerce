import { sql } from 'drizzle-orm';
import {
  boolean,
  char,
  check,
  index,
  integer,
  jsonb,
  numeric,
  pgTable,
  primaryKey,
  smallint,
  text,
  time,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';
import {
  environmentId,
  standardColumns,
  tenantIsolation,
  timestamptz,
  type ActorType,
} from '../columns.js';
import { newId } from '../id.js';
import { channel } from './channels.js';
import { product } from './products.js';
import { carrierAccount } from './shipping-carriers.js';
import { country } from './reference-data.js';
import { taxClass } from './taxes.js';
import { environment } from './tenancy.js';
import { warehouse } from './warehouses.js';

// F17 shipping & delivery, slice F17.1: zones (`shz`), their countries, warehouses and channels.
// Spec: F17 §5.1–5.4. Slice F17.2 adds the methods (§5.5–5.10).

/** F17 §5.1 `shipping_zone`. */
export const shippingZone = pgTable(
  'shipping_zone',
  {
    ...standardColumns(),
    environment_id: environmentId().references(() => environment.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    description: text('description'),
    /** The catch-all "rest of world" zone (§3); has no country rows. */
    is_default: boolean('is_default').notNull().default(false),
    is_active: boolean('is_active').notNull().default(true),
    external_reference: text('external_reference'),
  },
  (t) => [
    tenantIsolation('environment'),
    check('shipping_zone_name_length', sql`char_length(${t.name}) BETWEEN 1 AND 200`),
    check('shipping_zone_description_length', sql`char_length(${t.description}) <= 1000`),
    uniqueIndex('ux_shz_name').on(t.environment_id, sql`lower(${t.name})`),
    uniqueIndex('ux_shz_extref')
      .on(t.environment_id, t.external_reference)
      .where(sql`${t.external_reference} IS NOT NULL`),
    index('ix_shz_default')
      .on(t.environment_id)
      .where(sql`${t.is_default}`),
  ],
);
export type ShippingZoneRow = typeof shippingZone.$inferSelect;

/** F17 §5.2 `shipping_zone_country`: one row per country of a zone, optionally narrowed. */
export const shippingZoneCountry = pgTable(
  'shipping_zone_country',
  {
    id: uuid('id').primaryKey().$defaultFn(newId),
    environment_id: environmentId().references(() => environment.id, { onDelete: 'cascade' }),
    shipping_zone_id: uuid('shipping_zone_id')
      .notNull()
      .references(() => shippingZone.id, { onDelete: 'cascade' }),
    country: char('country', { length: 2 })
      .notNull()
      .references(() => country.code),
    /** ISO 3166-2 codes; empty = the whole country. */
    subdivision_codes: text('subdivision_codes')
      .array()
      .notNull()
      .default(sql`'{}'::text[]`),
    /** Postal patterns (§8.2); non-empty = the zone covers only matching codes. */
    postal_include: text('postal_include')
      .array()
      .notNull()
      .default(sql`'{}'::text[]`),
    postal_exclude: text('postal_exclude')
      .array()
      .notNull()
      .default(sql`'{}'::text[]`),
    created_at: timestamptz('created_at').notNull().defaultNow(),
    updated_at: timestamptz('updated_at').notNull().defaultNow(),
  },
  (t) => [
    tenantIsolation('environment'),
    uniqueIndex('ux_shzc_zone_country').on(t.shipping_zone_id, t.country),
    index('ix_shzc_country').on(t.environment_id, t.country),
    check('shzc_subdivisions_limit', sql`cardinality(${t.subdivision_codes}) <= 200`),
    check('shzc_postal_include_limit', sql`cardinality(${t.postal_include}) <= 500`),
    check('shzc_postal_exclude_limit', sql`cardinality(${t.postal_exclude}) <= 500`),
  ],
);
export type ShippingZoneCountryRow = typeof shippingZoneCountry.$inferSelect;

/** F17 §5.3 `shipping_zone_warehouse`: warehouses that can ship to the zone. */
export const shippingZoneWarehouse = pgTable(
  'shipping_zone_warehouse',
  {
    environment_id: environmentId().references(() => environment.id, { onDelete: 'cascade' }),
    shipping_zone_id: uuid('shipping_zone_id')
      .notNull()
      .references(() => shippingZone.id, { onDelete: 'cascade' }),
    warehouse_id: uuid('warehouse_id')
      .notNull()
      .references(() => warehouse.id, { onDelete: 'cascade' }),
    created_at: timestamptz('created_at').notNull().defaultNow(),
  },
  (t) => [
    tenantIsolation('environment'),
    primaryKey({ columns: [t.shipping_zone_id, t.warehouse_id] }),
    index('ix_shzw_warehouse').on(t.environment_id, t.warehouse_id),
  ],
);

/** F17 §5.4 `shipping_zone_channel`: the channels a zone is offered in. */
export const shippingZoneChannel = pgTable(
  'shipping_zone_channel',
  {
    environment_id: environmentId().references(() => environment.id, { onDelete: 'cascade' }),
    shipping_zone_id: uuid('shipping_zone_id')
      .notNull()
      .references(() => shippingZone.id, { onDelete: 'cascade' }),
    channel_id: uuid('channel_id')
      .notNull()
      .references(() => channel.id, { onDelete: 'cascade' }),
    created_at: timestamptz('created_at').notNull().defaultNow(),
  },
  (t) => [
    tenantIsolation('environment'),
    primaryKey({ columns: [t.shipping_zone_id, t.channel_id] }),
    index('ix_shzch_channel').on(t.environment_id, t.channel_id),
  ],
);

export type ShippingActor = { type: ActorType; id: string | null };

export const FULFILLMENT_TYPES = ['ship_to_address', 'pickup_point', 'local_delivery'] as const;
export type FulfillmentType = (typeof FULFILLMENT_TYPES)[number];
export const RATE_TYPES = [
  'flat',
  'price_based',
  'weight_based',
  'per_item',
  'table',
  'free',
  'carrier_calculated',
  'external_app',
] as const;
export type RateType = (typeof RATE_TYPES)[number];
export const PICKUP_POINT_PROVIDERS = [
  'inpost',
  'dhl_pop',
  'dpd_pickup',
  'orlen_paczka',
  'poczta_polska',
  'ups_access_point',
  'gls_parcelshop',
  'other',
] as const;
export const TIER_BASES = ['weight', 'price', 'quantity'] as const;
export type TierBasis = (typeof TIER_BASES)[number];

function oneOf(name: string, column: unknown, values: readonly string[]) {
  const list = sql.raw(values.map((value) => `'${value}'`).join(', '));
  return check(name, sql`${column as never} IN (${list})`);
}

/**
 * F17 §5.5 `shipping_method` (`shm`). `external_app_id` is a plain uuid until the sync-webhook apps
 * (F17.6/F04) give it a table to point at; `carrier_account_id` points at F17.7 carrier accounts.
 */
export const shippingMethod = pgTable(
  'shipping_method',
  {
    ...standardColumns(),
    environment_id: environmentId().references(() => environment.id, { onDelete: 'cascade' }),
    shipping_zone_id: uuid('shipping_zone_id')
      .notNull()
      .references(() => shippingZone.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    internal_name: text('internal_name'),
    description: jsonb('description').$type<Record<string, unknown>>(),
    fulfillment_type: text('fulfillment_type')
      .$type<FulfillmentType>()
      .notNull()
      .default('ship_to_address'),
    rate_type: text('rate_type').$type<RateType>().notNull().default('flat'),
    carrier_account_id: uuid('carrier_account_id').references(() => carrierAccount.id, {
      onDelete: 'set null',
    }),
    carrier_service_code: text('carrier_service_code'),
    pickup_point_provider: text('pickup_point_provider'),
    pickup_point_types: text('pickup_point_types')
      .array()
      .notNull()
      .default(sql`'{}'::text[]`),
    external_app_id: uuid('external_app_id'),
    min_weight_grams: numeric('min_weight_grams', { precision: 12, scale: 3 }),
    max_weight_grams: numeric('max_weight_grams', { precision: 12, scale: 3 }),
    max_parcel_length_mm: numeric('max_parcel_length_mm', { precision: 10, scale: 2 }),
    max_parcel_width_mm: numeric('max_parcel_width_mm', { precision: 10, scale: 2 }),
    max_parcel_height_mm: numeric('max_parcel_height_mm', { precision: 10, scale: 2 }),
    max_parcels: smallint('max_parcels'),
    use_dimensional_weight: boolean('use_dimensional_weight').notNull().default(false),
    dim_divisor: integer('dim_divisor'),
    processing_days_override: smallint('processing_days_override'),
    cutoff_time_override: time('cutoff_time_override'),
    transit_days_min: smallint('transit_days_min'),
    transit_days_max: smallint('transit_days_max'),
    delivery_weekdays: smallint('delivery_weekdays')
      .array()
      .notNull()
      .default(sql`'{1,2,3,4,5}'::smallint[]`),
    use_carrier_estimate: boolean('use_carrier_estimate').notNull().default(false),
    tax_class_id: uuid('tax_class_id').references(() => taxClass.id, { onDelete: 'set null' }),
    requires_phone: boolean('requires_phone').notNull().default(false),
    allows_cash_on_delivery: boolean('allows_cash_on_delivery').notNull().default(false),
    is_active: boolean('is_active').notNull().default(true),
    sort: integer('sort').notNull().default(0),
    rate_config: jsonb('rate_config').$type<Record<string, unknown>>().notNull().default({}),
    local_delivery_config: jsonb('local_delivery_config').$type<Record<string, unknown>>(),
    label_defaults: jsonb('label_defaults').$type<Record<string, unknown>>().notNull().default({}),
    external_reference: text('external_reference'),
  },
  (t) => [
    tenantIsolation('environment'),
    check('shipping_method_name_length', sql`char_length(${t.name}) BETWEEN 1 AND 200`),
    check('shipping_method_internal_name_length', sql`char_length(${t.internal_name}) <= 200`),
    oneOf('shipping_method_fulfillment_type_enum', t.fulfillment_type, FULFILLMENT_TYPES),
    oneOf('shipping_method_rate_type_enum', t.rate_type, RATE_TYPES),
    check(
      'shipping_method_weight_range',
      sql`${t.min_weight_grams} >= 0 AND (${t.max_weight_grams} IS NULL OR ${t.min_weight_grams} IS NULL OR ${t.max_weight_grams} > ${t.min_weight_grams})`,
    ),
    check('shipping_method_max_parcels_range', sql`${t.max_parcels} BETWEEN 1 AND 50`),
    check('shipping_method_dim_divisor_range', sql`${t.dim_divisor} BETWEEN 1000 AND 10000`),
    check('shipping_method_processing_range', sql`${t.processing_days_override} BETWEEN 0 AND 30`),
    check(
      'shipping_method_transit_range',
      sql`${t.transit_days_min} BETWEEN 0 AND 60 AND (${t.transit_days_max} IS NULL OR (${t.transit_days_max} <= 90 AND (${t.transit_days_min} IS NULL OR ${t.transit_days_max} >= ${t.transit_days_min})))`,
    ),
    check(
      'shipping_method_weekdays_valid',
      sql`cardinality(${t.delivery_weekdays}) >= 1 AND ${t.delivery_weekdays} <@ ARRAY[1,2,3,4,5,6,7]::smallint[]`,
    ),
    uniqueIndex('ux_shm_extref')
      .on(t.environment_id, t.external_reference)
      .where(sql`${t.external_reference} IS NOT NULL`),
    index('ix_shm_zone').on(t.environment_id, t.shipping_zone_id, t.sort),
    index('ix_shm_carrier').on(t.environment_id, t.carrier_account_id),
    index('ix_shm_app')
      .on(t.environment_id, t.external_app_id)
      .where(sql`${t.rate_type} = 'external_app'`),
  ],
);
export type ShippingMethodRow = typeof shippingMethod.$inferSelect;

/** F17 §5.6 `shipping_method_translation`: shopper-facing [T] fields. */
export const shippingMethodTranslation = pgTable(
  'shipping_method_translation',
  {
    environment_id: environmentId().references(() => environment.id, { onDelete: 'cascade' }),
    shipping_method_id: uuid('shipping_method_id')
      .notNull()
      .references(() => shippingMethod.id, { onDelete: 'cascade' }),
    locale: text('locale').notNull(),
    name: text('name'),
    description: jsonb('description').$type<Record<string, unknown>>(),
    translated_by: text('translated_by').$type<'human' | 'machine'>().notNull().default('human'),
    status: text('status').$type<'draft' | 'published'>().notNull().default('published'),
    source_hash: text('source_hash').notNull(),
    updated_at: timestamptz('updated_at').notNull().defaultNow(),
  },
  (t) => [
    tenantIsolation('environment'),
    primaryKey({ columns: [t.shipping_method_id, t.locale] }),
    check('shipping_method_translation_name_length', sql`char_length(${t.name}) <= 200`),
  ],
);
export type ShippingMethodTranslationRow = typeof shippingMethodTranslation.$inferSelect;

/** F17 §5.7 `shipping_method_channel_listing`: per-channel price and thresholds of a method. */
export const shippingMethodChannelListing = pgTable(
  'shipping_method_channel_listing',
  {
    id: uuid('id').primaryKey().$defaultFn(newId),
    environment_id: environmentId().references(() => environment.id, { onDelete: 'cascade' }),
    shipping_method_id: uuid('shipping_method_id')
      .notNull()
      .references(() => shippingMethod.id, { onDelete: 'cascade' }),
    channel_id: uuid('channel_id')
      .notNull()
      .references(() => channel.id, { onDelete: 'cascade' }),
    currency: char('currency', { length: 3 }).notNull(),
    price_amount: numeric('price_amount', { precision: 19, scale: 4 }),
    additional_item_amount: numeric('additional_item_amount', { precision: 19, scale: 4 }),
    min_order_value_amount: numeric('min_order_value_amount', { precision: 19, scale: 4 }),
    max_order_value_amount: numeric('max_order_value_amount', { precision: 19, scale: 4 }),
    free_above_amount: numeric('free_above_amount', { precision: 19, scale: 4 }),
    handling_fee_amount: numeric('handling_fee_amount', { precision: 19, scale: 4 }),
    fallback_price_amount: numeric('fallback_price_amount', { precision: 19, scale: 4 }),
    is_enabled: boolean('is_enabled').notNull().default(true),
    created_at: timestamptz('created_at').notNull().defaultNow(),
    updated_at: timestamptz('updated_at').notNull().defaultNow(),
    updated_by_type: text('updated_by_type').$type<ActorType>(),
    updated_by_id: uuid('updated_by_id'),
  },
  (t) => [
    tenantIsolation('environment'),
    uniqueIndex('ux_smcl').on(t.shipping_method_id, t.channel_id),
    index('ix_smcl_channel').on(t.environment_id, t.channel_id),
    check(
      'smcl_amounts_non_negative',
      sql`coalesce(${t.price_amount}, 0) >= 0 AND coalesce(${t.additional_item_amount}, 0) >= 0
        AND coalesce(${t.min_order_value_amount}, 0) >= 0 AND coalesce(${t.free_above_amount}, 0) >= 0
        AND coalesce(${t.handling_fee_amount}, 0) >= 0 AND coalesce(${t.fallback_price_amount}, 0) >= 0`,
    ),
    check(
      'smcl_max_above_min',
      sql`${t.max_order_value_amount} IS NULL OR ${t.max_order_value_amount} > coalesce(${t.min_order_value_amount}, 0)`,
    ),
  ],
);
export type ShippingMethodListingRow = typeof shippingMethodChannelListing.$inferSelect;

/** F17 §5.8 `shipping_method_rate_tier`: ranges on weight, order value or quantity → price. */
export const shippingMethodRateTier = pgTable(
  'shipping_method_rate_tier',
  {
    id: uuid('id').primaryKey().$defaultFn(newId),
    environment_id: environmentId().references(() => environment.id, { onDelete: 'cascade' }),
    shipping_method_id: uuid('shipping_method_id')
      .notNull()
      .references(() => shippingMethod.id, { onDelete: 'cascade' }),
    channel_id: uuid('channel_id')
      .notNull()
      .references(() => channel.id, { onDelete: 'cascade' }),
    basis: text('basis').$type<TierBasis>().notNull(),
    min_value: numeric('min_value', { precision: 19, scale: 4 }).notNull().default('0'),
    /** Exclusive; NULL = no upper bound. */
    max_value: numeric('max_value', { precision: 19, scale: 4 }),
    destination_country: char('destination_country', { length: 2 }),
    destination_subdivision: text('destination_subdivision'),
    destination_postal_pattern: text('destination_postal_pattern'),
    price_amount: numeric('price_amount', { precision: 19, scale: 4 }).notNull(),
    per_unit_amount: numeric('per_unit_amount', { precision: 19, scale: 4 }),
    per_unit_size: numeric('per_unit_size', { precision: 19, scale: 4 }),
    currency: char('currency', { length: 3 }).notNull(),
    sort: integer('sort').notNull().default(0),
    created_at: timestamptz('created_at').notNull().defaultNow(),
    updated_at: timestamptz('updated_at').notNull().defaultNow(),
  },
  (t) => [
    tenantIsolation('environment'),
    oneOf('smrt_basis_enum', t.basis, TIER_BASES),
    check('smrt_min_non_negative', sql`${t.min_value} >= 0`),
    check('smrt_max_above_min', sql`${t.max_value} IS NULL OR ${t.max_value} > ${t.min_value}`),
    check(
      'smrt_price_non_negative',
      sql`${t.price_amount} >= 0 AND coalesce(${t.per_unit_amount}, 0) >= 0`,
    ),
    check(
      'smrt_per_unit_pair',
      sql`(${t.per_unit_amount} IS NULL) = (${t.per_unit_size} IS NULL) AND coalesce(${t.per_unit_size}, 1) > 0`,
    ),
    index('ix_smrt_method').on(t.shipping_method_id, t.channel_id, t.basis, t.min_value),
    index('ix_smrt_channel').on(t.environment_id, t.channel_id),
  ],
);
export type ShippingMethodTierRow = typeof shippingMethodRateTier.$inferSelect;

/** F17 §5.9 `shipping_method_postal_rule`: include/exclude patterns on the destination postal code. */
export const shippingMethodPostalRule = pgTable(
  'shipping_method_postal_rule',
  {
    id: uuid('id').primaryKey().$defaultFn(newId),
    environment_id: environmentId().references(() => environment.id, { onDelete: 'cascade' }),
    shipping_method_id: uuid('shipping_method_id')
      .notNull()
      .references(() => shippingMethod.id, { onDelete: 'cascade' }),
    country: char('country', { length: 2 }),
    inclusion: text('inclusion').$type<'include' | 'exclude'>().notNull(),
    pattern: text('pattern').notNull(),
    note: text('note'),
    created_at: timestamptz('created_at').notNull().defaultNow(),
  },
  (t) => [
    tenantIsolation('environment'),
    oneOf('smpr_inclusion_enum', t.inclusion, ['include', 'exclude']),
    check('smpr_pattern_length', sql`char_length(${t.pattern}) BETWEEN 1 AND 200`),
    check('smpr_note_length', sql`char_length(${t.note}) <= 200`),
    index('ix_smpr_method').on(t.shipping_method_id, t.country),
  ],
);
export type ShippingMethodPostalRuleRow = typeof shippingMethodPostalRule.$inferSelect;

/** F17 §5.10 `shipping_method_excluded_product`: a product in the cart hides the method. */
export const shippingMethodExcludedProduct = pgTable(
  'shipping_method_excluded_product',
  {
    environment_id: environmentId().references(() => environment.id, { onDelete: 'cascade' }),
    shipping_method_id: uuid('shipping_method_id')
      .notNull()
      .references(() => shippingMethod.id, { onDelete: 'cascade' }),
    product_id: uuid('product_id')
      .notNull()
      .references(() => product.id, { onDelete: 'cascade' }),
    created_at: timestamptz('created_at').notNull().defaultNow(),
    created_by_type: text('created_by_type').$type<ActorType>(),
    created_by_id: uuid('created_by_id'),
  },
  (t) => [
    tenantIsolation('environment'),
    primaryKey({ columns: [t.shipping_method_id, t.product_id] }),
    index('ix_smep_product').on(t.environment_id, t.product_id),
  ],
);
