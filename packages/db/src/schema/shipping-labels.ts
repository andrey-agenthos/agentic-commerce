import { sql } from 'drizzle-orm';
import {
  boolean,
  char,
  check,
  date,
  index,
  jsonb,
  numeric,
  pgTable,
  text,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';
import { environmentId, standardColumns, tenantIsolation, timestamptz } from '../columns.js';
import { citext } from './identity.js';
import { asset } from './media.js';
import { orderFulfillment, salesOrder } from './orders.js';
import { carrierAccount, LABEL_FORMATS, LABEL_SIZES } from './shipping-carriers.js';
import { environment } from './tenancy.js';

// F17 shipping & delivery, slice F17.10: shipment labels (`lbl`, §5.13). A label is bought for an
// F18 fulfillment through a carrier account (§8.14). `fulfillment_id → order_fulfillment.id` is the
// registry's fixed FK; `return_id` stays a plain uuid until F18.11 creates `order_return`. The
// tracking columns are written by F17.11.

function oneOf(name: string, column: unknown, values: readonly string[]) {
  const list = sql.raw(values.map((value) => `'${value}'`).join(', '));
  return check(name, sql`${column as never} IN (${list})`);
}

export const LABEL_STATUSES = [
  'pending',
  'purchased',
  'failed',
  'void_requested',
  'voided',
  'void_failed',
] as const;
export type LabelStatus = (typeof LABEL_STATUSES)[number];
export const VOID_REFUND_STATUSES = ['not_applicable', 'pending', 'refunded', 'rejected'] as const;
export type VoidRefundStatus = (typeof VOID_REFUND_STATUSES)[number];
/** §8.11 normalized tracking statuses. */
export const TRACKING_STATUSES = [
  'label_created',
  'in_transit',
  'out_for_delivery',
  'available_for_pickup',
  'delivered',
  'exception',
  'returned',
  'cancelled',
] as const;
export type TrackingStatus = (typeof TRACKING_STATUSES)[number];

/** §5.13.1 one parcel of a label. */
export type LabelParcelValue = {
  index: number;
  tracking_number: string | null;
  package_id: string | null;
  carrier_package_code: string | null;
  length_mm: number | null;
  width_mm: number | null;
  height_mm: number | null;
  weight_grams: number;
  billable_weight_grams: number | null;
  reference: string | null;
  items: { order_line_id: string; quantity: number }[];
  label_page: number | null;
};

/** `cost_breakdown` entries: base, fuel, insurance, COD fee… */
export type LabelCostEntry = { code: string; label: string; amount: string };

/** F17 §5.13 `shipment_label` (`lbl`). */
export const shipmentLabel = pgTable(
  'shipment_label',
  {
    ...standardColumns(),
    environment_id: environmentId().references(() => environment.id, { onDelete: 'cascade' }),
    fulfillment_id: uuid('fulfillment_id').references(() => orderFulfillment.id),
    order_id: uuid('order_id')
      .notNull()
      .references(() => salesOrder.id),
    /** F18.11 `order_return.id` once that table exists. */
    return_id: uuid('return_id'),
    is_return: boolean('is_return').notNull().default(false),
    carrier_account_id: uuid('carrier_account_id')
      .notNull()
      .references(() => carrierAccount.id),
    carrier: text('carrier').notNull(),
    service_code: text('service_code').notNull(),
    service_name: text('service_name').notNull(),
    status: text('status').$type<LabelStatus>().notNull().default('pending'),
    tracking_number: text('tracking_number'),
    tracking_url: text('tracking_url'),
    parcels: jsonb('parcels').$type<LabelParcelValue[]>().notNull().default([]),
    label_asset_id: uuid('label_asset_id').references(() => asset.id, { onDelete: 'set null' }),
    label_format: text('label_format').$type<(typeof LABEL_FORMATS)[number]>().notNull(),
    label_size: text('label_size').$type<(typeof LABEL_SIZES)[number]>().notNull(),
    additional_document_asset_ids: uuid('additional_document_asset_ids')
      .array()
      .notNull()
      .default(sql`'{}'::uuid[]`),
    return_code: text('return_code'),
    pickup_point_provider: text('pickup_point_provider'),
    pickup_point_external_id: text('pickup_point_external_id'),
    sender_address: jsonb('sender_address').$type<Record<string, unknown>>().notNull(),
    recipient_address: jsonb('recipient_address').$type<Record<string, unknown>>().notNull(),
    recipient_email: citext('recipient_email'),
    recipient_phone: text('recipient_phone'),
    declared_value_amount: numeric('declared_value_amount', { precision: 19, scale: 4 }),
    insurance_amount: numeric('insurance_amount', { precision: 19, scale: 4 }),
    cod_amount: numeric('cod_amount', { precision: 19, scale: 4 }),
    cost_amount: numeric('cost_amount', { precision: 19, scale: 4 }),
    cost_currency: char('cost_currency', { length: 3 }),
    cost_breakdown: jsonb('cost_breakdown').$type<LabelCostEntry[]>().notNull().default([]),
    rate_reference: text('rate_reference'),
    external_shipment_id: text('external_shipment_id'),
    idempotency_key: text('idempotency_key').notNull(),
    purchased_at: timestamptz('purchased_at'),
    voided_at: timestamptz('voided_at'),
    void_refund_status: text('void_refund_status')
      .$type<VoidRefundStatus>()
      .notNull()
      .default('not_applicable'),
    error_code: text('error_code'),
    error_message: text('error_message'),
    tracking_status: text('tracking_status').$type<TrackingStatus>(),
    tracking_status_at: timestamptz('tracking_status_at'),
    estimated_delivery_on: date('estimated_delivery_on', { mode: 'string' }),
    delivered_at: timestamptz('delivered_at'),
    tracking_stopped_at: timestamptz('tracking_stopped_at'),
    next_poll_at: timestamptz('next_poll_at'),
  },
  (t) => [
    tenantIsolation('environment'),
    oneOf('lbl_status_enum', t.status, LABEL_STATUSES),
    oneOf('lbl_label_format_enum', t.label_format, LABEL_FORMATS),
    oneOf('lbl_label_size_enum', t.label_size, LABEL_SIZES),
    oneOf('lbl_void_refund_enum', t.void_refund_status, VOID_REFUND_STATUSES),
    check(
      'lbl_tracking_status_enum',
      sql`${t.tracking_status} IS NULL OR ${t.tracking_status} IN (${sql.raw(
        TRACKING_STATUSES.map((value) => `'${value}'`).join(', '),
      )})`,
    ),
    check(
      'lbl_return_binding',
      sql`(${t.is_return} = (${t.return_id} IS NOT NULL)) AND (${t.is_return} OR ${t.fulfillment_id} IS NOT NULL)`,
    ),
    check('lbl_tracking_number_length', sql`char_length(${t.tracking_number}) <= 100`),
    check('lbl_tracking_url_length', sql`char_length(${t.tracking_url}) <= 2000`),
    check('lbl_return_code_length', sql`char_length(${t.return_code}) <= 64`),
    check('lbl_external_id_length', sql`char_length(${t.external_shipment_id}) <= 200`),
    check('lbl_idempotency_key_length', sql`char_length(${t.idempotency_key}) BETWEEN 1 AND 255`),
    check('lbl_error_message_length', sql`char_length(${t.error_message}) <= 2000`),
    check('lbl_parcels_count', sql`jsonb_array_length(${t.parcels}) BETWEEN 1 AND 50`),
    check(
      'lbl_amounts_nonnegative',
      sql`coalesce(${t.declared_value_amount}, 0) >= 0 AND coalesce(${t.insurance_amount}, 0) >= 0
        AND coalesce(${t.cod_amount}, 0) >= 0 AND coalesce(${t.cost_amount}, 0) >= 0`,
    ),
    uniqueIndex('ux_lbl_idempotency').on(t.environment_id, t.idempotency_key),
    uniqueIndex('ux_lbl_external')
      .on(t.environment_id, t.carrier_account_id, t.external_shipment_id)
      .where(sql`${t.external_shipment_id} IS NOT NULL`),
    uniqueIndex('ux_lbl_tracking')
      .on(t.environment_id, t.carrier, t.tracking_number)
      .where(
        sql`${t.tracking_number} IS NOT NULL AND ${t.status} IN ('purchased', 'void_requested', 'void_failed')`,
      ),
    index('ix_lbl_fulfillment').on(t.environment_id, t.fulfillment_id),
    index('ix_lbl_order').on(t.environment_id, t.order_id),
    index('ix_lbl_return')
      .on(t.environment_id, t.return_id)
      .where(sql`${t.return_id} IS NOT NULL`),
    index('ix_lbl_poll')
      .on(t.next_poll_at)
      .where(sql`${t.tracking_stopped_at} IS NULL AND ${t.status} = 'purchased'`),
    index('ix_lbl_status').on(t.environment_id, t.status, t.created_at.desc()),
    index('ix_lbl_carrier_account').on(t.environment_id, t.carrier_account_id),
  ],
);
export type ShipmentLabelRow = typeof shipmentLabel.$inferSelect;

// F17.11 tracking (§5.14): one normalized carrier event per row, deduped by `dedupe_hash`.

export const TRACKING_EXCEPTION_REASONS = [
  'address_issue',
  'recipient_unavailable',
  'refused',
  'damaged',
  'lost',
  'customs_hold',
  'weather_delay',
  'pickup_expired',
  'other',
] as const;
export type TrackingExceptionReason = (typeof TRACKING_EXCEPTION_REASONS)[number];
export const TRACKING_EVENT_SOURCES = ['webhook', 'poll', 'manual', 'app'] as const;
export type TrackingEventSource = (typeof TRACKING_EVENT_SOURCES)[number];

/** §5.14 `location` of a tracking event. */
export type TrackingLocationValue = {
  city?: string | null;
  postal_code?: string | null;
  country?: string | null;
  facility?: string | null;
  latitude?: number | null;
  longitude?: number | null;
};

/** F17 §5.14 `shipment_tracking_event`. `return_id` stays a plain uuid until F18.11. */
export const shipmentTrackingEvent = pgTable(
  'shipment_tracking_event',
  {
    ...standardColumns(),
    environment_id: environmentId().references(() => environment.id, { onDelete: 'cascade' }),
    shipment_label_id: uuid('shipment_label_id').references(() => shipmentLabel.id, {
      onDelete: 'cascade',
    }),
    fulfillment_id: uuid('fulfillment_id').references(() => orderFulfillment.id),
    return_id: uuid('return_id'),
    order_id: uuid('order_id')
      .notNull()
      .references(() => salesOrder.id),
    carrier: text('carrier').notNull(),
    tracking_number: text('tracking_number').notNull(),
    status: text('status').$type<TrackingStatus>().notNull(),
    exception_reason: text('exception_reason').$type<TrackingExceptionReason>(),
    raw_status_code: text('raw_status_code'),
    raw_status_text: text('raw_status_text'),
    description: text('description'),
    location: jsonb('location').$type<TrackingLocationValue>(),
    occurred_at: timestamptz('occurred_at').notNull(),
    received_at: timestamptz('received_at').notNull().defaultNow(),
    source: text('source').$type<TrackingEventSource>().notNull(),
    dedupe_hash: text('dedupe_hash').notNull(),
    is_latest: boolean('is_latest').notNull().default(false),
  },
  (t) => [
    tenantIsolation('environment'),
    oneOf('ste_status_enum', t.status, TRACKING_STATUSES),
    oneOf('ste_source_enum', t.source, TRACKING_EVENT_SOURCES),
    check(
      'ste_exception_reason',
      sql`(${t.exception_reason} IS NULL OR (${t.status} = 'exception' AND ${t.exception_reason} IN (${sql.raw(
        TRACKING_EXCEPTION_REASONS.map((value) => `'${value}'`).join(', '),
      )})))`,
    ),
    check('ste_tracking_number_length', sql`char_length(${t.tracking_number}) BETWEEN 1 AND 100`),
    check('ste_raw_code_length', sql`char_length(${t.raw_status_code}) <= 100`),
    check('ste_raw_text_length', sql`char_length(${t.raw_status_text}) <= 500`),
    check('ste_description_length', sql`char_length(${t.description}) <= 1000`),
    uniqueIndex('ux_ste_dedupe').on(t.environment_id, t.dedupe_hash),
    index('ix_ste_label').on(t.environment_id, t.shipment_label_id, t.occurred_at),
    index('ix_ste_fulfillment').on(t.environment_id, t.fulfillment_id, t.occurred_at),
    index('ix_ste_number').on(t.environment_id, t.carrier, t.tracking_number),
    index('ix_ste_exceptions')
      .on(t.environment_id, t.status, t.occurred_at.desc())
      .where(sql`${t.status} = 'exception'`),
    index('ix_ste_order').on(t.environment_id, t.order_id),
  ],
);
export type ShipmentTrackingEventRow = typeof shipmentTrackingEvent.$inferSelect;
