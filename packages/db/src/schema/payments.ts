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
import { channel } from './channels.js';
import { integrationConnection } from './integrations.js';
import { asset } from './media.js';
import { environment } from './tenancy.js';

// F16 payments. Slice F16.1: gateway configuration (§5.1), channel payment methods (§5.2, §5.3)
// and channel payment settings (§5.4). `app_id` and `customer_group_ids` are plain uuids until
// F04 apps and F14 customer groups give them a table to point at.

function oneOf(name: string, column: unknown, values: readonly string[]) {
  const list = sql.raw(values.map((value) => `'${value}'`).join(', '));
  return check(name, sql`${column as never} IN (${list})`);
}

export const PAYMENT_GATEWAY_KINDS = ['connector', 'app', 'manual'] as const;
export type PaymentGatewayKind = (typeof PAYMENT_GATEWAY_KINDS)[number];
export const PAYMENT_MODES = ['test', 'live'] as const;
export type PaymentMode = (typeof PAYMENT_MODES)[number];
export const PAYMENT_GATEWAY_STATUSES = ['active', 'disabled', 'error'] as const;
export type PaymentGatewayStatus = (typeof PAYMENT_GATEWAY_STATUSES)[number];
export const PAYMENT_HEALTH_STATUSES = ['unknown', 'healthy', 'degraded', 'failing'] as const;
export const PAYMENT_FLOWS = ['authorization', 'charge'] as const;
export type PaymentFlow = (typeof PAYMENT_FLOWS)[number];
export const CAPTURE_TRIGGERS = [
  'manual',
  'on_order_created',
  'on_fulfillment',
  'on_full_fulfillment',
] as const;
export type CaptureTrigger = (typeof CAPTURE_TRIGGERS)[number];
export const SAVE_METHOD_MODES = ['off', 'optional', 'always_for_customers'] as const;
export const DELIVERY_KINDS = ['shipping', 'click_and_collect', 'pickup_point'] as const;

/** F16 §5.1 `payment_gateway_config` (`pgc`). */
export const paymentGatewayConfig = pgTable(
  'payment_gateway_config',
  {
    ...standardColumns(),
    environment_id: environmentId().references(() => environment.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    kind: text('kind').$type<PaymentGatewayKind>().notNull(),
    provider_key: text('provider_key').notNull(),
    integration_connection_id: uuid('integration_connection_id').references(
      () => integrationConnection.id,
    ),
    app_id: uuid('app_id'),
    app_gateway_id: text('app_gateway_id'),
    mode: text('mode').$type<PaymentMode>().notNull().default('test'),
    status: text('status').$type<PaymentGatewayStatus>().notNull().default('active'),
    status_reason: text('status_reason'),
    supported_method_types: text('supported_method_types')
      .array()
      .notNull()
      .default(sql`'{}'::text[]`),
    supported_currencies: char('supported_currencies', { length: 3 })
      .array()
      .notNull()
      .default(sql`'{}'::char(3)[]`),
    capabilities: jsonb('capabilities').$type<Record<string, unknown>>().notNull().default({}),
    flow_override: text('flow_override').$type<PaymentFlow>(),
    capture_trigger_override: text('capture_trigger_override').$type<CaptureTrigger>(),
    authorization_validity_hours: integer('authorization_validity_hours'),
    config: jsonb('config').$type<Record<string, unknown>>().notNull().default({}),
    webhook_endpoint_token: text('webhook_endpoint_token'),
    webhook_signing_secret_ref: text('webhook_signing_secret_ref'),
    manual_settings: jsonb('manual_settings').$type<Record<string, unknown>>(),
    health_status: text('health_status')
      .$type<(typeof PAYMENT_HEALTH_STATUSES)[number]>()
      .notNull()
      .default('unknown'),
    last_health_check_at: timestamptz('last_health_check_at'),
    last_error: jsonb('last_error').$type<Record<string, unknown>>(),
    deleted_at: timestamptz('deleted_at'),
  },
  (t) => [
    tenantIsolation('environment'),
    check('pgc_name_length', sql`char_length(${t.name}) BETWEEN 1 AND 100`),
    check('pgc_provider_key_length', sql`char_length(${t.provider_key}) BETWEEN 1 AND 64`),
    check('pgc_app_gateway_id_length', sql`char_length(${t.app_gateway_id}) <= 255`),
    check('pgc_status_reason_length', sql`char_length(${t.status_reason}) <= 500`),
    check('pgc_validity_range', sql`${t.authorization_validity_hours} BETWEEN 1 AND 2160`),
    check('pgc_config_size', sql`pg_column_size(${t.config}) <= 32768`),
    check(
      'pgc_kind_references',
      sql`(${t.kind} <> 'connector' OR ${t.integration_connection_id} IS NOT NULL)
        AND (${t.kind} <> 'app' OR (${t.app_id} IS NOT NULL AND ${t.app_gateway_id} IS NOT NULL))
        AND (${t.kind} <> 'manual' OR ${t.manual_settings} IS NOT NULL)`,
    ),
    oneOf('pgc_kind_enum', t.kind, PAYMENT_GATEWAY_KINDS),
    oneOf('pgc_mode_enum', t.mode, PAYMENT_MODES),
    oneOf('pgc_status_enum', t.status, PAYMENT_GATEWAY_STATUSES),
    oneOf('pgc_health_enum', t.health_status, PAYMENT_HEALTH_STATUSES),
    oneOf('pgc_flow_enum', t.flow_override, PAYMENT_FLOWS),
    oneOf('pgc_capture_trigger_enum', t.capture_trigger_override, CAPTURE_TRIGGERS),
    uniqueIndex('ux_pgc_name')
      .on(t.environment_id, sql`lower(${t.name})`)
      .where(sql`${t.deleted_at} IS NULL`),
    uniqueIndex('ux_pgc_app')
      .on(t.environment_id, t.app_id, t.app_gateway_id)
      .where(sql`${t.kind} = 'app' AND ${t.deleted_at} IS NULL`),
    uniqueIndex('ux_pgc_webhook_token').on(t.webhook_endpoint_token),
    index('ix_pgc_kind').on(t.environment_id, t.kind, t.status),
  ],
);
export type PaymentGatewayConfigRow = typeof paymentGatewayConfig.$inferSelect;

/** F16 §5.2 `channel_payment_method` (`cpy`): a gateway method offered in a channel. */
export const channelPaymentMethod = pgTable(
  'channel_payment_method',
  {
    ...standardColumns(),
    environment_id: environmentId().references(() => environment.id, { onDelete: 'cascade' }),
    channel_id: uuid('channel_id')
      .notNull()
      .references(() => channel.id, { onDelete: 'cascade' }),
    gateway_config_id: uuid('gateway_config_id')
      .notNull()
      .references(() => paymentGatewayConfig.id),
    method_type: text('method_type').notNull(),
    display_name: text('display_name').notNull(),
    description: text('description'),
    instructions: jsonb('instructions').$type<Record<string, unknown>>(),
    icon_asset_id: uuid('icon_asset_id').references(() => asset.id, { onDelete: 'set null' }),
    is_enabled: boolean('is_enabled').notNull().default(true),
    sort: integer('sort').notNull().default(0),
    is_default: boolean('is_default').notNull().default(false),
    countries: char('countries', { length: 2 })
      .array()
      .notNull()
      .default(sql`'{}'::char(2)[]`),
    excluded_countries: char('excluded_countries', { length: 2 })
      .array()
      .notNull()
      .default(sql`'{}'::char(2)[]`),
    min_amount: numeric('min_amount', { precision: 19, scale: 4 }),
    max_amount: numeric('max_amount', { precision: 19, scale: 4 }),
    customer_group_ids: uuid('customer_group_ids')
      .array()
      .notNull()
      .default(sql`'{}'::uuid[]`),
    excluded_customer_group_ids: uuid('excluded_customer_group_ids')
      .array()
      .notNull()
      .default(sql`'{}'::uuid[]`),
    allow_guest: boolean('allow_guest').notNull().default(true),
    requires_shipping_country_match: boolean('requires_shipping_country_match')
      .notNull()
      .default(false),
    delivery_kinds: text('delivery_kinds')
      .array()
      .notNull()
      .default(sql`'{}'::text[]`),
    requires_billing_address: boolean('requires_billing_address').notNull().default(false),
    allows_unpaid_completion: boolean('allows_unpaid_completion').notNull().default(false),
    flow_override: text('flow_override').$type<PaymentFlow>(),
    express_enabled: boolean('express_enabled').notNull().default(false),
    save_method_mode: text('save_method_mode')
      .$type<(typeof SAVE_METHOD_MODES)[number]>()
      .notNull()
      .default('off'),
    max_attempts_per_checkout: smallint('max_attempts_per_checkout').notNull().default(5),
  },
  (t) => [
    tenantIsolation('environment'),
    check('cpy_display_name_length', sql`char_length(${t.display_name}) BETWEEN 1 AND 100`),
    check('cpy_description_length', sql`char_length(${t.description}) <= 500`),
    check('cpy_min_amount_non_negative', sql`${t.min_amount} >= 0`),
    check(
      'cpy_max_above_min',
      sql`${t.max_amount} IS NULL OR ${t.max_amount} > coalesce(${t.min_amount}, 0)`,
    ),
    check('cpy_max_attempts_range', sql`${t.max_attempts_per_checkout} BETWEEN 1 AND 20`),
    check(
      'cpy_delivery_kinds_valid',
      sql`${t.delivery_kinds} <@ ARRAY['shipping','click_and_collect','pickup_point']::text[]`,
    ),
    oneOf('cpy_flow_enum', t.flow_override, PAYMENT_FLOWS),
    oneOf('cpy_save_method_mode_enum', t.save_method_mode, SAVE_METHOD_MODES),
    uniqueIndex('ux_cpy_channel_method').on(
      t.environment_id,
      t.channel_id,
      t.gateway_config_id,
      t.method_type,
    ),
    uniqueIndex('ux_cpy_channel_default')
      .on(t.environment_id, t.channel_id)
      .where(sql`${t.is_default}`),
    index('ix_cpy_channel_sort').on(t.environment_id, t.channel_id, t.is_enabled, t.sort),
    index('ix_cpy_gateway').on(t.environment_id, t.gateway_config_id),
  ],
);
export type ChannelPaymentMethodRow = typeof channelPaymentMethod.$inferSelect;

/** F16 §5.3 `channel_payment_method_translation` (01 §12). */
export const channelPaymentMethodTranslation = pgTable(
  'channel_payment_method_translation',
  {
    environment_id: environmentId().references(() => environment.id, { onDelete: 'cascade' }),
    channel_payment_method_id: uuid('channel_payment_method_id')
      .notNull()
      .references(() => channelPaymentMethod.id, { onDelete: 'cascade' }),
    locale: text('locale').notNull(),
    display_name: text('display_name'),
    description: text('description'),
    instructions: jsonb('instructions').$type<Record<string, unknown>>(),
    translated_by: text('translated_by').$type<'human' | 'machine'>().notNull().default('human'),
    status: text('status').$type<'draft' | 'published'>().notNull().default('published'),
    source_hash: text('source_hash').notNull(),
    updated_at: timestamptz('updated_at').notNull().defaultNow(),
  },
  (t) => [
    tenantIsolation('environment'),
    primaryKey({ columns: [t.channel_payment_method_id, t.locale] }),
    check('cpyt_display_name_length', sql`char_length(${t.display_name}) <= 100`),
    check('cpyt_description_length', sql`char_length(${t.description}) <= 500`),
    oneOf('cpyt_translated_by_enum', t.translated_by, ['human', 'machine']),
    oneOf('cpyt_status_enum', t.status, ['draft', 'published']),
    index('ix_cpyt_locale').on(t.environment_id, t.locale, t.status),
  ],
);
export type ChannelPaymentMethodTranslationRow =
  typeof channelPaymentMethodTranslation.$inferSelect;

export const FRAUD_CHECK_MODES = ['off', 'before_authorization', 'after_authorization'] as const;

/** F16 §5.4 `channel_payment_settings`: one row per channel, created with it. */
export const channelPaymentSettings = pgTable(
  'channel_payment_settings',
  {
    channel_id: uuid('channel_id')
      .primaryKey()
      .references(() => channel.id, { onDelete: 'cascade' }),
    environment_id: environmentId().references(() => environment.id, { onDelete: 'cascade' }),
    default_flow: text('default_flow').$type<PaymentFlow>().notNull().default('charge'),
    capture_trigger: text('capture_trigger')
      .$type<CaptureTrigger>()
      .notNull()
      .default('on_order_created'),
    capture_delay_minutes: integer('capture_delay_minutes').notNull().default(0),
    partial_capture_on_partial_fulfillment: boolean('partial_capture_on_partial_fulfillment')
      .notNull()
      .default(true),
    capture_shipping_with: text('capture_shipping_with')
      .$type<'first_fulfillment' | 'last_fulfillment'>()
      .notNull()
      .default('first_fulfillment'),
    authorization_expiry_warning_hours: integer('authorization_expiry_warning_hours')
      .notNull()
      .default(24),
    auto_capture_before_expiry: boolean('auto_capture_before_expiry').notNull().default(false),
    release_funds_for_unfinished_checkouts: boolean('release_funds_for_unfinished_checkouts')
      .notNull()
      .default(true),
    checkout_ttl_before_releasing_funds_hours: integer('checkout_ttl_before_releasing_funds_hours')
      .notNull()
      .default(6),
    release_funds_cutoff_at: timestamptz('release_funds_cutoff_at'),
    void_on_order_cancel: boolean('void_on_order_cancel').notNull().default(true),
    refund_on_order_cancel: text('refund_on_order_cancel')
      .$type<'manual' | 'automatic'>()
      .notNull()
      .default('manual'),
    auto_refund_overcharge: boolean('auto_refund_overcharge').notNull().default(false),
    allow_mark_as_paid: boolean('allow_mark_as_paid').notNull().default(true),
    require_proof_for_mark_as_paid: boolean('require_proof_for_mark_as_paid')
      .notNull()
      .default(false),
    max_payment_attempts_per_checkout: smallint('max_payment_attempts_per_checkout')
      .notNull()
      .default(10),
    fraud_check: text('fraud_check')
      .$type<(typeof FRAUD_CHECK_MODES)[number]>()
      .notNull()
      .default('off'),
    fraud_connection_id: uuid('fraud_connection_id').references(() => integrationConnection.id, {
      onDelete: 'set null',
    }),
    risk_hold_threshold: numeric('risk_hold_threshold', { precision: 5, scale: 2 }),
    risk_block_threshold: numeric('risk_block_threshold', { precision: 5, scale: 2 }),
    dispute_alert_days: smallint('dispute_alert_days')
      .array()
      .notNull()
      .default(sql`'{7,3,1}'::smallint[]`),
    allow_test_gateways_in_production: boolean('allow_test_gateways_in_production')
      .notNull()
      .default(false),
    version: integer('version').notNull().default(1),
    updated_at: timestamptz('updated_at').notNull().defaultNow(),
    updated_by_type: text('updated_by_type').$type<ActorType>(),
    updated_by_id: uuid('updated_by_id'),
  },
  (t) => [
    tenantIsolation('environment'),
    oneOf('cps_default_flow_enum', t.default_flow, PAYMENT_FLOWS),
    oneOf('cps_capture_trigger_enum', t.capture_trigger, CAPTURE_TRIGGERS),
    oneOf('cps_capture_shipping_enum', t.capture_shipping_with, [
      'first_fulfillment',
      'last_fulfillment',
    ]),
    oneOf('cps_refund_on_cancel_enum', t.refund_on_order_cancel, ['manual', 'automatic']),
    oneOf('cps_fraud_check_enum', t.fraud_check, FRAUD_CHECK_MODES),
    check('cps_capture_delay_range', sql`${t.capture_delay_minutes} BETWEEN 0 AND 10080`),
    check(
      'cps_expiry_warning_range',
      sql`${t.authorization_expiry_warning_hours} BETWEEN 1 AND 168`,
    ),
    check(
      'cps_checkout_ttl_range',
      sql`${t.checkout_ttl_before_releasing_funds_hours} BETWEEN 1 AND 720`,
    ),
    check('cps_max_attempts_range', sql`${t.max_payment_attempts_per_checkout} BETWEEN 1 AND 50`),
    check(
      'cps_thresholds',
      sql`${t.risk_hold_threshold} BETWEEN 0 AND 100 AND ${t.risk_block_threshold} BETWEEN 0 AND 100
        AND (${t.risk_hold_threshold} IS NULL OR ${t.risk_block_threshold} IS NULL OR ${t.risk_block_threshold} > ${t.risk_hold_threshold})`,
    ),
    check(
      'cps_dispute_alert_days_valid',
      sql`${t.dispute_alert_days} <@ ARRAY[1,2,3,4,5,6,7,8,9,10,11,12,13,14,15,16,17,18,19,20,21,22,23,24,25,26,27,28,29,30]::smallint[]`,
    ),
    index('ix_cps_environment').on(t.environment_id),
  ],
);
export type ChannelPaymentSettingsRow = typeof channelPaymentSettings.$inferSelect;
