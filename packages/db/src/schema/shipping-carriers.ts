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
  text,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';
import { environmentId, standardColumns, tenantIsolation, timestamptz } from '../columns.js';
import { integrationConnection } from './integrations.js';
import { environment } from './tenancy.js';

// F17 shipping & delivery, slice F17.7: carrier accounts (`cra`, §5.12), the binding of a carrier
// to an F24 integration connection (or to an app for `custom_app`). `app_id` is a plain uuid until
// F04 apps give it a table to point at.

function oneOf(name: string, column: unknown, values: readonly string[]) {
  const list = sql.raw(values.map((value) => `'${value}'`).join(', '));
  return check(name, sql`${column as never} IN (${list})`);
}

export const CARRIER_MODES = ['test', 'live'] as const;
export const LABEL_FORMATS = ['pdf', 'zpl', 'png'] as const;
export const LABEL_SIZES = ['a4', 'a6', '4x6'] as const;
export const SENDER_ADDRESS_SOURCES = ['warehouse', 'custom'] as const;
export const CARRIER_HEALTH_STATUSES = ['unknown', 'ok', 'degraded', 'failing'] as const;
export type CarrierHealthStatus = (typeof CARRIER_HEALTH_STATUSES)[number];

/** §5.12.1 one service of a carrier account. */
export type CarrierServiceValue = {
  code: string;
  name: string;
  enabled: boolean;
  fulfillment_type: 'ship_to_address' | 'pickup_point';
  supports_cod: boolean;
  supports_insurance: boolean;
  supports_return: boolean;
  max_parcel?:
    | {
        length_mm?: number | undefined;
        width_mm?: number | undefined;
        height_mm?: number | undefined;
        weight_grams?: number | undefined;
      }
    | null
    | undefined;
  package_sizes?:
    { code: string; length_mm: number; width_mm: number; height_mm: number }[] | undefined;
  default_package_id?: string | null | undefined;
};

/** §5.12 `capabilities`, reported by the adapter (read-only). */
export type CarrierCapabilitiesValue = {
  rates: boolean;
  labels: boolean;
  multi_parcel: boolean;
  void: boolean;
  return_labels: boolean;
  tracking_webhook: boolean;
  tracking_poll: boolean;
  pickup_points: boolean;
  pickup_points_sync: boolean;
  cod: boolean;
  insurance: boolean;
  label_formats: string[];
};

/** F17 §5.12 `carrier_account` (`cra`). */
export const carrierAccount = pgTable(
  'carrier_account',
  {
    ...standardColumns(),
    environment_id: environmentId().references(() => environment.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    /** Adapter key: the F24 `integration_definition.key` of the connection, or `custom_app`. */
    carrier: text('carrier').notNull(),
    integration_connection_id: uuid('integration_connection_id').references(
      () => integrationConnection.id,
    ),
    app_id: uuid('app_id'),
    mode: text('mode').$type<(typeof CARRIER_MODES)[number]>().notNull().default('test'),
    account_number: text('account_number'),
    is_active: boolean('is_active').notNull().default(true),
    services: jsonb('services').$type<CarrierServiceValue[]>().notNull().default([]),
    capabilities: jsonb('capabilities')
      .$type<CarrierCapabilitiesValue>()
      .notNull()
      .default({
        rates: false,
        labels: false,
        multi_parcel: false,
        void: false,
        return_labels: false,
        tracking_webhook: false,
        tracking_poll: false,
        pickup_points: false,
        pickup_points_sync: false,
        cod: false,
        insurance: false,
        label_formats: ['pdf'],
      }),
    default_label_format: text('default_label_format')
      .$type<(typeof LABEL_FORMATS)[number]>()
      .notNull()
      .default('pdf'),
    default_label_size: text('default_label_size')
      .$type<(typeof LABEL_SIZES)[number]>()
      .notNull()
      .default('a6'),
    sender_address_source: text('sender_address_source')
      .$type<(typeof SENDER_ADDRESS_SOURCES)[number]>()
      .notNull()
      .default('warehouse'),
    custom_sender_address: jsonb('custom_sender_address').$type<Record<string, unknown>>(),
    dim_divisor: integer('dim_divisor').notNull().default(5000),
    tracking_poll_interval_minutes: integer('tracking_poll_interval_minutes')
      .notNull()
      .default(120),
    rate_cache_ttl_seconds: integer('rate_cache_ttl_seconds').notNull().default(600),
    health_status: text('health_status').$type<CarrierHealthStatus>().notNull().default('unknown'),
    last_health_check_at: timestamptz('last_health_check_at'),
    last_error: text('last_error'),
  },
  (t) => [
    tenantIsolation('environment'),
    check('cra_name_length', sql`char_length(${t.name}) BETWEEN 1 AND 100`),
    check('cra_carrier_key', sql`${t.carrier} ~ '^[a-z0-9_]{2,40}$'`),
    check('cra_account_number_length', sql`char_length(${t.account_number}) <= 64`),
    check('cra_last_error_length', sql`char_length(${t.last_error}) <= 1000`),
    check(
      'cra_binding',
      sql`(${t.carrier} = 'custom_app') = (${t.app_id} IS NOT NULL)
        AND (${t.carrier} = 'custom_app' OR ${t.integration_connection_id} IS NOT NULL)`,
    ),
    check(
      'cra_custom_sender',
      sql`(${t.sender_address_source} = 'custom') = (${t.custom_sender_address} IS NOT NULL)`,
    ),
    check('cra_services_limit', sql`jsonb_array_length(${t.services}) <= 100`),
    check('cra_dim_divisor_range', sql`${t.dim_divisor} BETWEEN 1000 AND 10000`),
    check('cra_poll_interval_range', sql`${t.tracking_poll_interval_minutes} BETWEEN 15 AND 1440`),
    check('cra_rate_cache_range', sql`${t.rate_cache_ttl_seconds} BETWEEN 0 AND 86400`),
    oneOf('cra_mode_enum', t.mode, CARRIER_MODES),
    oneOf('cra_label_format_enum', t.default_label_format, LABEL_FORMATS),
    oneOf('cra_label_size_enum', t.default_label_size, LABEL_SIZES),
    oneOf('cra_sender_source_enum', t.sender_address_source, SENDER_ADDRESS_SOURCES),
    oneOf('cra_health_enum', t.health_status, CARRIER_HEALTH_STATUSES),
    uniqueIndex('ux_cra_name').on(t.environment_id, sql`lower(${t.name})`),
    index('ix_cra_carrier').on(t.environment_id, t.carrier),
    index('ix_cra_connection').on(t.environment_id, t.integration_connection_id),
  ],
);
export type CarrierAccountRow = typeof carrierAccount.$inferSelect;

// Slice F17.9: the cached directory of carrier pickup points (§5.15, `"<provider>:<external_id>"`).

export const PICKUP_POINT_TYPES = ['locker', 'shop', 'post_office', 'depot'] as const;
export const PICKUP_POINT_STATUSES = ['active', 'temporarily_unavailable', 'removed'] as const;
export type PickupPointServices = {
  cod?: boolean | undefined;
  parcel_send?: boolean | undefined;
  parcel_collect?: boolean | undefined;
  returns?: boolean | undefined;
  accessible?: boolean | undefined;
};
export type PickupPointMaxParcel = {
  length_mm?: number | undefined;
  width_mm?: number | undefined;
  height_mm?: number | undefined;
  weight_grams?: number | undefined;
};

export const pickupPoint = pgTable(
  'pickup_point',
  {
    ...standardColumns(),
    environment_id: environmentId().references(() => environment.id, { onDelete: 'cascade' }),
    /** `shipping_method.pickup_point_provider`. */
    provider: text('provider').notNull(),
    carrier_account_id: uuid('carrier_account_id').references(() => carrierAccount.id, {
      onDelete: 'set null',
    }),
    external_id: text('external_id').notNull(),
    name: text('name').notNull(),
    type: text('type').$type<(typeof PICKUP_POINT_TYPES)[number]>().notNull(),
    /** Address VO (01 §5.1). */
    address: jsonb('address').$type<Record<string, unknown>>().notNull(),
    country: char('country', { length: 2 }).generatedAlwaysAs(sql`(address->>'country')`),
    postal_code: text('postal_code').generatedAlwaysAs(
      sql`upper(replace(address->>'postal_code', ' ', ''))`,
    ),
    city: text('city').generatedAlwaysAs(sql`(address->>'city')`),
    latitude: numeric('latitude', { precision: 9, scale: 6 }).notNull(),
    longitude: numeric('longitude', { precision: 9, scale: 6 }).notNull(),
    location_description: text('location_description'),
    /** F10 §5.1.1 opening hours (`regular`, `exceptions`, `note`). */
    opening_hours: jsonb('opening_hours').$type<Record<string, unknown>>(),
    is_24_7: boolean('is_24_7').notNull().default(false),
    services: jsonb('services').$type<PickupPointServices>().notNull().default({}),
    max_parcel: jsonb('max_parcel').$type<PickupPointMaxParcel>(),
    status: text('status')
      .$type<(typeof PICKUP_POINT_STATUSES)[number]>()
      .notNull()
      .default('active'),
    /** The last sync (or live search) that contained the point. */
    last_seen_at: timestamptz('last_seen_at').notNull().defaultNow(),
  },
  (t) => [
    tenantIsolation('environment'),
    check('pp_external_id_length', sql`char_length(${t.external_id}) BETWEEN 1 AND 64`),
    check('pp_name_length', sql`char_length(${t.name}) BETWEEN 1 AND 200`),
    check('pp_location_length', sql`char_length(${t.location_description}) <= 500`),
    check('pp_provider_key', sql`${t.provider} ~ '^[a-z0-9_]{2,40}$'`),
    check('pp_latitude_range', sql`${t.latitude} BETWEEN -90 AND 90`),
    check('pp_longitude_range', sql`${t.longitude} BETWEEN -180 AND 180`),
    oneOf('pp_type_enum', t.type, PICKUP_POINT_TYPES),
    oneOf('pp_status_enum', t.status, PICKUP_POINT_STATUSES),
    uniqueIndex('ux_pp').on(t.environment_id, t.provider, t.external_id),
    index('ix_pp_geo')
      .on(t.environment_id, t.provider, t.country, t.latitude, t.longitude)
      .where(sql`${t.status} = 'active'`),
    index('ix_pp_postal').on(t.environment_id, t.provider, t.country, t.postal_code),
    index('ix_pp_account').on(t.environment_id, t.carrier_account_id),
  ],
);
export type PickupPointRow = typeof pickupPoint.$inferSelect;
