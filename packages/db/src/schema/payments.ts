import { sql } from 'drizzle-orm';
import {
  boolean,
  char,
  check,
  index,
  inet,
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
import { newId } from '../id.js';
import { channel } from './channels.js';
import { customer } from './customers.js';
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

// ---------------------------------------------------------------------------------------------
// Slice F16.2: the transaction ledger (§5.5, §5.6). `checkout_id`, `order_id`, `app_id`,
// `customer_payment_method_id`, `granted_refund_id`, `dispute_id` and `integration_log_id` are
// plain uuids until F15, F18, F04 apps, F16.8, F16.9 and the F24 log give them a table.

export const TRANSACTION_STATES = [
  'initiated',
  'action_required',
  'pending',
  'authorized',
  'partially_charged',
  'charged',
  'partially_refunded',
  'refunded',
  'canceled',
  'failed',
  'expired',
  'chargeback',
] as const;
export type TransactionState = (typeof TRANSACTION_STATES)[number];
export const TRANSACTION_ACTIONS = ['charge', 'refund', 'cancel'] as const;
export type TransactionAction = (typeof TRANSACTION_ACTIONS)[number];
export const TRANSACTION_EVENT_TYPES = [
  'authorization_request',
  'authorization_action_required',
  'authorization_success',
  'authorization_failure',
  'authorization_adjustment',
  'authorization_expired',
  'charge_request',
  'charge_action_required',
  'charge_success',
  'charge_failure',
  'charge_back',
  'charge_back_reversal',
  'refund_request',
  'refund_success',
  'refund_failure',
  'refund_reverse',
  'cancel_request',
  'cancel_success',
  'cancel_failure',
  'info',
] as const;
export type TransactionEventType = (typeof TRANSACTION_EVENT_TYPES)[number];
export const TRANSACTION_EVENT_SOURCES = [
  'storefront_session',
  'psp_webhook',
  'app_report',
  'staff',
  'system',
  'poll',
  'import',
  // F16.4: the PSP's own answer to a connector call (initialize, process, capture, refund, void).
  'psp_response',
] as const;
export type TransactionEventSource = (typeof TRANSACTION_EVENT_SOURCES)[number];
export const PAYMENT_FAILURE_CODES = [
  'declined',
  'insufficient_funds',
  'expired_instrument',
  'invalid_instrument',
  'authentication_required',
  'authentication_failed',
  'fraud_suspected',
  'risk_blocked',
  'limit_exceeded',
  'canceled_by_customer',
  'timeout',
  'extension_failed',
  'invalid_request',
  'not_supported',
  'already_captured',
  'already_refunded',
  'amount_too_large',
  'authorization_expired',
  'processing_error',
  'provider_unavailable',
  'other',
] as const;
export type PaymentFailureCode = (typeof PAYMENT_FAILURE_CODES)[number];

const money = (name: string) => numeric(name, { precision: 19, scale: 4 });
const amount = (name: string) => money(name).notNull().default('0');

/** F16 §5.5 `payment_transaction` (`txn`). Amounts are derived from events only (BR-F16-11). */
export const paymentTransaction = pgTable(
  'payment_transaction',
  {
    ...standardColumns(),
    environment_id: environmentId().references(() => environment.id, { onDelete: 'cascade' }),
    checkout_id: uuid('checkout_id'),
    order_id: uuid('order_id'),
    channel_id: uuid('channel_id')
      .notNull()
      .references(() => channel.id),
    customer_id: uuid('customer_id').references(() => customer.id, { onDelete: 'set null' }),
    gateway_config_id: uuid('gateway_config_id')
      .notNull()
      .references(() => paymentGatewayConfig.id),
    kind: text('kind').$type<PaymentGatewayKind>().notNull(),
    app_id: uuid('app_id'),
    channel_payment_method_id: uuid('channel_payment_method_id').references(
      () => channelPaymentMethod.id,
      { onDelete: 'set null' },
    ),
    method_type: text('method_type').notNull(),
    name: text('name').notNull(),
    message: text('message'),
    psp_reference: text('psp_reference'),
    merchant_reference: text('merchant_reference').notNull(),
    payment_reference: text('payment_reference'),
    payment_due_at: timestamptz('payment_due_at'),
    currency: char('currency', { length: 3 }).notNull(),
    flow: text('flow').$type<PaymentFlow>().notNull(),
    is_test: boolean('is_test').notNull(),
    initiated_by: text('initiated_by')
      .$type<'customer' | 'merchant' | 'system'>()
      .notNull()
      .default('customer'),
    is_off_session: boolean('is_off_session').notNull().default(false),
    requested_amount: money('requested_amount').notNull(),
    authorized_amount: amount('authorized_amount'),
    authorize_pending_amount: amount('authorize_pending_amount'),
    charged_amount: amount('charged_amount'),
    charge_pending_amount: amount('charge_pending_amount'),
    refunded_amount: amount('refunded_amount'),
    refund_pending_amount: amount('refund_pending_amount'),
    canceled_amount: amount('canceled_amount'),
    cancel_pending_amount: amount('cancel_pending_amount'),
    chargeback_amount: amount('chargeback_amount'),
    captured_total_amount: amount('captured_total_amount'),
    psp_fee_amount: money('psp_fee_amount'),
    state: text('state').$type<TransactionState>().notNull().default('initiated'),
    available_actions: text('available_actions')
      .array()
      .$type<TransactionAction[]>()
      .notNull()
      .default(sql`'{}'::text[]`),
    /** The actions an app allows (`transaction.update`); null: no restriction (§8.4). */
    restricted_actions: text('restricted_actions').array().$type<TransactionAction[]>(),
    method_details: jsonb('method_details').$type<Record<string, unknown>>().notNull().default({}),
    customer_payment_method_id: uuid('customer_payment_method_id'),
    store_payment_method: text('store_payment_method')
      .$type<'none' | 'on_session' | 'off_session'>()
      .notNull()
      .default('none'),
    authorization_expires_at: timestamptz('authorization_expires_at'),
    external_url: text('external_url'),
    risk_score: numeric('risk_score', { precision: 5, scale: 2 }),
    risk_level: text('risk_level').$type<'normal' | 'elevated' | 'highest' | 'unknown'>(),
    risk_provider: text('risk_provider'),
    risk_details: jsonb('risk_details').$type<Record<string, unknown>>(),
    idempotency_key: text('idempotency_key'),
    return_url: text('return_url'),
    customer_ip_address: inet('customer_ip_address'),
    last_event_at: timestamptz('last_event_at'),
    attention_required: boolean('attention_required').notNull().default(false),
    reason: text('reason'),
    proof_asset_id: uuid('proof_asset_id').references(() => asset.id, { onDelete: 'set null' }),
  },
  (t) => [
    tenantIsolation('environment'),
    check('txn_target', sql`${t.checkout_id} IS NOT NULL OR ${t.order_id} IS NOT NULL`),
    check('txn_name_length', sql`char_length(${t.name}) BETWEEN 1 AND 255`),
    check('txn_message_length', sql`char_length(${t.message}) <= 1000`),
    check('txn_psp_reference_length', sql`char_length(${t.psp_reference}) <= 512`),
    check('txn_merchant_reference_length', sql`char_length(${t.merchant_reference}) <= 128`),
    check('txn_payment_reference_length', sql`char_length(${t.payment_reference}) <= 35`),
    check('txn_idempotency_key_length', sql`char_length(${t.idempotency_key}) <= 255`),
    check('txn_reason_length', sql`char_length(${t.reason}) <= 500`),
    check('txn_requested_non_negative', sql`${t.requested_amount} >= 0`),
    check(
      'txn_amounts_non_negative',
      sql`${t.authorized_amount} >= 0 AND ${t.authorize_pending_amount} >= 0 AND ${t.charged_amount} >= 0
        AND ${t.charge_pending_amount} >= 0 AND ${t.refunded_amount} >= 0 AND ${t.refund_pending_amount} >= 0
        AND ${t.canceled_amount} >= 0 AND ${t.cancel_pending_amount} >= 0 AND ${t.chargeback_amount} >= 0`,
    ),
    check(
      'txn_available_actions_valid',
      sql`${t.available_actions} <@ ARRAY['charge','refund','cancel']::text[]`,
    ),
    check(
      'txn_restricted_actions_valid',
      sql`${t.restricted_actions} <@ ARRAY['charge','refund','cancel']::text[]`,
    ),
    check('txn_risk_score_range', sql`${t.risk_score} BETWEEN 0 AND 100`),
    oneOf('txn_kind_enum', t.kind, PAYMENT_GATEWAY_KINDS),
    oneOf('txn_flow_enum', t.flow, PAYMENT_FLOWS),
    oneOf('txn_state_enum', t.state, TRANSACTION_STATES),
    oneOf('txn_initiated_by_enum', t.initiated_by, ['customer', 'merchant', 'system']),
    oneOf('txn_store_method_enum', t.store_payment_method, ['none', 'on_session', 'off_session']),
    oneOf('txn_risk_level_enum', t.risk_level, ['normal', 'elevated', 'highest', 'unknown']),
    index('ix_txn_checkout').on(t.environment_id, t.checkout_id),
    index('ix_txn_order').on(t.environment_id, t.order_id),
    index('ix_txn_gateway').on(t.environment_id, t.gateway_config_id),
    uniqueIndex('ux_txn_psp_ref')
      .on(t.environment_id, t.gateway_config_id, t.psp_reference)
      .where(sql`${t.psp_reference} IS NOT NULL`),
    uniqueIndex('ux_txn_idem')
      .on(t.environment_id, t.idempotency_key)
      .where(sql`${t.idempotency_key} IS NOT NULL`),
    index('ix_txn_state').on(t.environment_id, t.state, t.created_at),
    index('ix_txn_auth_expiry')
      .on(t.environment_id, t.authorization_expires_at)
      .where(sql`${t.authorized_amount} > 0`),
    index('ix_txn_attention')
      .on(t.environment_id)
      .where(sql`${t.attention_required}`),
    index('ix_txn_payment_ref').on(t.environment_id, t.payment_reference),
  ],
);
export type PaymentTransactionRow = typeof paymentTransaction.$inferSelect;

/**
 * F16 §5.6 `payment_transaction_event` (`txv`): insert-only. Not partitioned: the dedupe indexes
 * (`ux_txv_psp_event`, `ux_txv_report_dedupe`) must be unique across all months.
 */
export const paymentTransactionEvent = pgTable(
  'payment_transaction_event',
  {
    id: uuid('id').primaryKey().$defaultFn(newId),
    environment_id: environmentId().references(() => environment.id, { onDelete: 'cascade' }),
    transaction_id: uuid('transaction_id')
      .notNull()
      .references(() => paymentTransaction.id, { onDelete: 'cascade' }),
    type: text('type').$type<TransactionEventType>().notNull(),
    amount: money('amount'),
    currency: char('currency', { length: 3 }).notNull(),
    psp_reference: text('psp_reference'),
    psp_event_id: text('psp_event_id'),
    related_event_id: uuid('related_event_id'),
    occurred_at: timestamptz('occurred_at').notNull(),
    created_at: timestamptz('created_at').notNull().defaultNow(),
    source: text('source').$type<TransactionEventSource>().notNull(),
    created_by_type: text('created_by_type').$type<ActorType>().notNull(),
    created_by_id: uuid('created_by_id'),
    message: text('message'),
    failure_code: text('failure_code').$type<PaymentFailureCode>(),
    failure_detail: text('failure_detail'),
    action: jsonb('action').$type<Record<string, unknown>>(),
    external_url: text('external_url'),
    granted_refund_id: uuid('granted_refund_id'),
    dispute_id: uuid('dispute_id'),
    fee_amount: money('fee_amount'),
    risk: jsonb('risk').$type<Record<string, unknown>>(),
    info_code: text('info_code'),
    integration_log_id: uuid('integration_log_id'),
    is_amount_anomaly: boolean('is_amount_anomaly').notNull().default(false),
  },
  (t) => [
    tenantIsolation('environment'),
    check('txv_amount_non_negative', sql`${t.amount} >= 0`),
    check('txv_amount_required', sql`${t.type} = 'info' OR ${t.amount} IS NOT NULL`),
    check('txv_psp_reference_length', sql`char_length(${t.psp_reference}) <= 512`),
    check('txv_psp_event_id_length', sql`char_length(${t.psp_event_id}) <= 255`),
    check('txv_message_length', sql`char_length(${t.message}) <= 1000`),
    check('txv_failure_detail_length', sql`char_length(${t.failure_detail}) <= 255`),
    check('txv_info_code_length', sql`char_length(${t.info_code}) <= 64`),
    oneOf('txv_type_enum', t.type, TRANSACTION_EVENT_TYPES),
    oneOf('txv_source_enum', t.source, TRANSACTION_EVENT_SOURCES),
    oneOf('txv_failure_code_enum', t.failure_code, PAYMENT_FAILURE_CODES),
    index('ix_txv_txn').on(t.environment_id, t.transaction_id, t.created_at),
    uniqueIndex('ux_txv_psp_event')
      .on(t.environment_id, t.transaction_id, t.psp_event_id)
      .where(sql`${t.psp_event_id} IS NOT NULL`),
    uniqueIndex('ux_txv_report_dedupe')
      .on(t.environment_id, t.transaction_id, t.type, t.psp_reference, t.amount)
      .where(
        sql`${t.psp_reference} IS NOT NULL AND ${t.source} IN ('app_report','psp_webhook','poll','psp_response') AND ${t.type} <> 'info'`,
      ),
    index('ix_txv_refund').on(t.environment_id, t.granted_refund_id),
  ],
);
export type PaymentTransactionEventRow = typeof paymentTransactionEvent.$inferSelect;

// ---------------------------------------------------------------------------------------------
// Slice F16.4: the inbox of connector webhooks (§5.9). The raw body and the normalized event are
// stored sealed (`payload_enc`, the secret vault) so a receipt can be processed again.

export const WEBHOOK_RECEIPT_STATUSES = [
  'received',
  'processed',
  'ignored',
  'deferred',
  'failed',
] as const;
export type WebhookReceiptStatus = (typeof WEBHOOK_RECEIPT_STATUSES)[number];

/** F16 §5.9 `payment_webhook_receipt`: idempotent inbox of PSP webhooks (connector gateways). */
export const paymentWebhookReceipt = pgTable(
  'payment_webhook_receipt',
  {
    id: uuid('id').primaryKey().$defaultFn(newId),
    environment_id: environmentId().references(() => environment.id, { onDelete: 'cascade' }),
    gateway_config_id: uuid('gateway_config_id')
      .notNull()
      .references(() => paymentGatewayConfig.id),
    psp_event_id: text('psp_event_id').notNull(),
    psp_event_type: text('psp_event_type'),
    received_at: timestamptz('received_at').notNull().defaultNow(),
    signature_valid: boolean('signature_valid').notNull(),
    status: text('status').$type<WebhookReceiptStatus>().notNull().default('received'),
    attempts: smallint('attempts').notNull().default(0),
    next_attempt_at: timestamptz('next_attempt_at'),
    error: text('error'),
    /** Sealed `{ raw_body_base64, event }`; purged after 30 days. */
    payload_enc: text('payload_enc'),
    related_transaction_id: uuid('related_transaction_id').references(() => paymentTransaction.id, {
      onDelete: 'set null',
    }),
    processed_at: timestamptz('processed_at'),
  },
  (t) => [
    tenantIsolation('environment'),
    check('pwr_psp_event_id_length', sql`char_length(${t.psp_event_id}) BETWEEN 1 AND 255`),
    check('pwr_psp_event_type_length', sql`char_length(${t.psp_event_type}) <= 128`),
    check('pwr_error_length', sql`char_length(${t.error}) <= 1000`),
    oneOf('pwr_status_enum', t.status, WEBHOOK_RECEIPT_STATUSES),
    uniqueIndex('ux_webhook_receipt').on(t.environment_id, t.gateway_config_id, t.psp_event_id),
    index('ix_webhook_receipt_pending')
      .on(t.status, t.next_attempt_at)
      .where(sql`${t.status} IN ('received','deferred','failed')`),
    index('ix_webhook_receipt_gateway').on(t.environment_id, t.gateway_config_id, t.received_at),
  ],
);
export type PaymentWebhookReceiptRow = typeof paymentWebhookReceipt.$inferSelect;
