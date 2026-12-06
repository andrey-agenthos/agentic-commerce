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
import { environmentId, standardColumns, tenantIsolation, timestamptz } from '../columns.js';
import { citext } from './identity.js';
import { environment } from './tenancy.js';

// F10 inventory (slice F10.1): `warehouse` (wh) and `warehouse_translation`. Spec: F10 §5.1, §5.2.
// The channel assignment, stock and ledger tables arrive with F10.2 and F10.3.

export const CLICK_AND_COLLECT_OPTIONS = ['disabled', 'local_stock', 'all_warehouses'] as const;
export type ClickAndCollectOption = (typeof CLICK_AND_COLLECT_OPTIONS)[number];

/** F10 §5.1 `warehouse`. Soft-deleted (`deleted_at`, BR-F10-06). */
export const warehouse = pgTable(
  'warehouse',
  {
    ...standardColumns(),
    environment_id: environmentId().references(() => environment.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    slug: text('slug').notNull(),
    description: text('description'),
    /** Address VO (01 §5.1). */
    address: jsonb('address').$type<Record<string, unknown>>().notNull(),
    country: char('country', { length: 2 }).generatedAlwaysAs(sql`(address->>'country')`),
    country_area: text('country_area').generatedAlwaysAs(sql`(address->>'country_area')`),
    postal_code: text('postal_code').generatedAlwaysAs(sql`(address->>'postal_code')`),
    latitude: numeric('latitude', { precision: 9, scale: 6 }),
    longitude: numeric('longitude', { precision: 9, scale: 6 }),
    email: citext('email'),
    phone: text('phone'),
    is_active: boolean('is_active').notNull().default(true),
    is_private: boolean('is_private').notNull().default(false),
    is_shipping_enabled: boolean('is_shipping_enabled').notNull().default(true),
    click_and_collect_option: text('click_and_collect_option')
      .$type<ClickAndCollectOption>()
      .notNull()
      .default('disabled'),
    pickup_instructions: text('pickup_instructions'),
    pickup_ready_minutes: integer('pickup_ready_minutes').default(120),
    pickup_hold_days: smallint('pickup_hold_days').default(7),
    opening_hours: jsonb('opening_hours').$type<Record<string, unknown>>().notNull().default({}),
    timezone: text('timezone').notNull(),
    fulfillment_cutoff_time: time('fulfillment_cutoff_time'),
    processing_days: smallint('processing_days').notNull().default(1),
    business_days: smallint('business_days')
      .array()
      .notNull()
      .default(sql`'{1,2,3,4,5}'::smallint[]`),
    holidays: jsonb('holidays').$type<Record<string, unknown>[]>().notNull().default([]),
    external_reference: text('external_reference'),
    deleted_at: timestamptz('deleted_at'),
  },
  (t) => [
    tenantIsolation('environment'),
    check('warehouse_name_length', sql`char_length(${t.name}) BETWEEN 1 AND 250`),
    check('warehouse_description_length', sql`char_length(${t.description}) <= 2000`),
    check('warehouse_latitude_range', sql`${t.latitude} BETWEEN -90 AND 90`),
    check('warehouse_longitude_range', sql`${t.longitude} BETWEEN -180 AND 180`),
    check(
      'warehouse_private_no_pickup',
      sql`${t.is_private} = false OR ${t.click_and_collect_option} = 'disabled'`,
    ),
    check(
      'warehouse_cc_option_valid',
      sql`${t.click_and_collect_option} IN ('disabled','local_stock','all_warehouses')`,
    ),
    check('warehouse_pickup_ready_range', sql`${t.pickup_ready_minutes} BETWEEN 0 AND 20160`),
    check('warehouse_pickup_hold_range', sql`${t.pickup_hold_days} BETWEEN 1 AND 60`),
    check('warehouse_processing_days_range', sql`${t.processing_days} BETWEEN 0 AND 30`),
    check(
      'warehouse_business_days_valid',
      sql`cardinality(${t.business_days}) >= 1 AND ${t.business_days} <@ ARRAY[1,2,3,4,5,6,7]::smallint[]`,
    ),
    check('warehouse_holidays_limit', sql`jsonb_array_length(${t.holidays}) <= 400`),
    uniqueIndex('ux_warehouse_slug')
      .on(t.environment_id, t.slug)
      .where(sql`${t.deleted_at} IS NULL`),
    uniqueIndex('ux_warehouse_name')
      .on(t.environment_id, sql`lower(${t.name})`)
      .where(sql`${t.deleted_at} IS NULL`),
    uniqueIndex('ux_warehouse_extref')
      .on(t.environment_id, t.external_reference)
      .where(sql`${t.external_reference} IS NOT NULL AND ${t.deleted_at} IS NULL`),
    index('ix_warehouse_cc')
      .on(t.environment_id, t.click_and_collect_option)
      .where(sql`${t.is_active} AND ${t.deleted_at} IS NULL`),
    index('ix_warehouse_geo')
      .on(t.environment_id, t.latitude, t.longitude)
      .where(sql`${t.latitude} IS NOT NULL`),
  ],
);
export type WarehouseRow = typeof warehouse.$inferSelect;

/** F10 §5.2 `warehouse_translation`: shopper-facing [T] fields. */
export const warehouseTranslation = pgTable(
  'warehouse_translation',
  {
    environment_id: environmentId().references(() => environment.id, { onDelete: 'cascade' }),
    warehouse_id: uuid('warehouse_id')
      .notNull()
      .references(() => warehouse.id, { onDelete: 'cascade' }),
    locale: text('locale').notNull(),
    name: text('name'),
    pickup_instructions: text('pickup_instructions'),
    opening_hours_note: text('opening_hours_note'),
    translated_by: text('translated_by').$type<'human' | 'machine'>().notNull().default('human'),
    status: text('status').$type<'draft' | 'published'>().notNull().default('published'),
    source_hash: text('source_hash').notNull(),
    updated_at: timestamptz('updated_at').notNull().defaultNow(),
  },
  (t) => [
    tenantIsolation('environment'),
    primaryKey({ columns: [t.warehouse_id, t.locale] }),
    check('warehouse_translation_name_length', sql`char_length(${t.name}) <= 250`),
    check(
      'warehouse_translation_pickup_length',
      sql`char_length(${t.pickup_instructions}) <= 2000`,
    ),
    check('warehouse_translation_note_length', sql`char_length(${t.opening_hours_note}) <= 500`),
    index('ix_warehouse_translation_locale').on(t.environment_id, t.locale),
  ],
);
export type WarehouseTranslationRow = typeof warehouseTranslation.$inferSelect;
