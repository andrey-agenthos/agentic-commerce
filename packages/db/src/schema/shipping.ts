import { sql } from 'drizzle-orm';
import {
  boolean,
  char,
  check,
  index,
  pgTable,
  primaryKey,
  text,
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
import { country } from './reference-data.js';
import { environment } from './tenancy.js';
import { warehouse } from './warehouses.js';

// F17 shipping & delivery, slice F17.1: zones (`shz`), their countries, warehouses and channels.
// Spec: F17 §5.1–5.4. Methods and rates arrive with F17.2.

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
