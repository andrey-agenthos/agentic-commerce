import { sql } from 'drizzle-orm';
import {
  boolean,
  check,
  index,
  integer,
  numeric,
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
import { ATTRIBUTE_TRANSLATION_STATUSES, TRANSLATED_BY } from './attributes.js';
import { orderFulfillmentLine, orderLine, orderRefundLine, salesOrder } from './orders.js';
import { productVariant } from './products.js';
import { environment } from './tenancy.js';
import { warehouse } from './warehouses.js';

// F18 returns (slice F18.11): `return_reason` (§5.9) with its translations (§5.10), `order_return`
// (§5.7) and `order_return_line` (§5.8). F18 owns them; `orders.ts` keeps `source_return_id`,
// `order_event.return_id` and `order_refund.return_id` as plain uuids.

function oneOf(name: string, column: unknown, values: readonly string[]) {
  const list = sql.raw(values.map((value) => `'${value}'`).join(', '));
  return check(name, sql`${column as never} IN (${list})`);
}
const money = (name: string) => numeric(name, { precision: 19, scale: 4 });

export const RETURN_REASON_APPLIES_TO = ['return', 'refund', 'both'] as const;
export const RETURN_REASON_FAULTS = ['customer', 'merchant', 'carrier', 'neutral'] as const;
export const RESTOCK_DECISIONS = ['restock', 'do_not_restock'] as const;
export const RETURN_STATUSES = [
  'requested',
  'approved',
  'rejected',
  'in_transit',
  'received',
  'completed',
  'cancelled',
] as const;
export type ReturnStatus = (typeof RETURN_STATUSES)[number];
export const RETURN_REQUESTERS = ['customer', 'staff', 'api'] as const;
export const RETURN_METHODS = [
  'label',
  'paperless_code',
  'own_shipping',
  'in_store',
  'courier_pickup',
  'keep_item',
] as const;
export const RETURN_ITEM_CONDITIONS = [
  'unopened',
  'like_new',
  'used',
  'damaged',
  'defective',
  'wrong_item',
  'missing_parts',
  'not_received',
] as const;
export const RETURN_LINE_RESOLUTIONS = ['refund', 'store_credit', 'exchange', 'none'] as const;

/** §5.9 `return_reason`. */
export const returnReason = pgTable(
  'return_reason',
  {
    ...standardColumns(),
    environment_id: environmentId().references(() => environment.id, { onDelete: 'cascade' }),
    code: text('code').notNull(),
    name: text('name').notNull(),
    description: text('description'),
    applies_to: text('applies_to', { enum: RETURN_REASON_APPLIES_TO }).notNull().default('return'),
    fault: text('fault', { enum: RETURN_REASON_FAULTS }).notNull().default('customer'),
    requires_comment: boolean('requires_comment').notNull().default(false),
    requires_photo: boolean('requires_photo').notNull().default(false),
    default_restock_decision: text('default_restock_decision', { enum: RESTOCK_DECISIONS })
      .notNull()
      .default('restock'),
    is_customer_selectable: boolean('is_customer_selectable').notNull().default(true),
    is_active: boolean('is_active').notNull().default(true),
    sort: integer('sort').notNull().default(0),
  },
  (t) => [
    tenantIsolation('environment'),
    uniqueIndex('ux_return_reason_code').on(t.environment_id, t.code),
    check('return_reason_code_format', sql`${t.code} ~ '^[a-z0-9_]{2,64}$'`),
    check('return_reason_name_length', sql`char_length(${t.name}) BETWEEN 1 AND 100`),
    check('return_reason_description_length', sql`char_length(${t.description}) <= 500`),
    oneOf('return_reason_applies_to_enum', t.applies_to, RETURN_REASON_APPLIES_TO),
    oneOf('return_reason_fault_enum', t.fault, RETURN_REASON_FAULTS),
    oneOf('return_reason_restock_enum', t.default_restock_decision, RESTOCK_DECISIONS),
  ],
);
export type ReturnReasonRow = typeof returnReason.$inferSelect;

/** §5.10 `return_reason_translation`. */
export const returnReasonTranslation = pgTable(
  'return_reason_translation',
  {
    environment_id: environmentId().references(() => environment.id, { onDelete: 'cascade' }),
    return_reason_id: uuid('return_reason_id')
      .notNull()
      .references(() => returnReason.id, { onDelete: 'cascade' }),
    locale: text('locale').notNull(),
    name: text('name'),
    description: text('description'),
    translated_by: text('translated_by', { enum: TRANSLATED_BY }).notNull().default('human'),
    status: text('status', { enum: ATTRIBUTE_TRANSLATION_STATUSES }).notNull().default('published'),
    source_hash: text('source_hash').notNull(),
    updated_at: timestamptz('updated_at').notNull().defaultNow(),
  },
  (t) => [
    tenantIsolation('environment'),
    primaryKey({ columns: [t.return_reason_id, t.locale] }),
    check('return_reason_translation_name_length', sql`char_length(${t.name}) <= 100`),
    check(
      'return_reason_translation_description_length',
      sql`char_length(${t.description}) <= 500`,
    ),
    index('ix_return_reason_translation_locale').on(t.environment_id, t.locale),
  ],
);

/** §5.7 `order_return` (`ret`). */
export const orderReturn = pgTable(
  'order_return',
  {
    ...standardColumns(),
    environment_id: environmentId().references(() => environment.id, { onDelete: 'cascade' }),
    order_id: uuid('order_id')
      .notNull()
      .references(() => salesOrder.id),
    number: text('number').notNull(),
    status: text('status', { enum: RETURN_STATUSES }).notNull(),
    requested_by: text('requested_by', { enum: RETURN_REQUESTERS }).notNull(),
    return_method: text('return_method', { enum: RETURN_METHODS }).notNull().default('label'),
    return_warehouse_id: uuid('return_warehouse_id').references(() => warehouse.id),
    return_shipping_paid_by: text('return_shipping_paid_by', {
      enum: ['customer', 'merchant'],
    }).notNull(),
    return_shipping_fee_amount: money('return_shipping_fee_amount').notNull().default('0'),
    restocking_fee_amount: money('restocking_fee_amount').notNull().default('0'),
    fees_waived: boolean('fees_waived').notNull().default(false),
    currency: text('currency').notNull(),
    items_value_amount: money('items_value_amount').notNull().default('0'),
    customer_comment: text('customer_comment'),
    staff_note: text('staff_note'),
    rejection_reason: text('rejection_reason'),
    cancellation_reason: text('cancellation_reason'),
    return_deadline_at: timestamptz('return_deadline_at'),
    /** When the customer was reminded of the deadline (once, 3 days before). */
    deadline_reminded_at: timestamptz('deadline_reminded_at'),
    exchange_order_id: uuid('exchange_order_id').references(() => salesOrder.id),
    tracking_number: text('tracking_number'),
    carrier: text('carrier'),
    requested_at: timestamptz('requested_at').notNull().defaultNow(),
    approved_at: timestamptz('approved_at'),
    approved_by_type: text('approved_by_type').$type<ActorType>(),
    approved_by_id: uuid('approved_by_id'),
    rejected_at: timestamptz('rejected_at'),
    in_transit_at: timestamptz('in_transit_at'),
    arrived_at: timestamptz('arrived_at'),
    received_at: timestamptz('received_at'),
    completed_at: timestamptz('completed_at'),
    cancelled_at: timestamptz('cancelled_at'),
  },
  (t) => [
    tenantIsolation('environment'),
    uniqueIndex('ux_ret_number').on(t.environment_id, t.number),
    index('ix_ret_order').on(t.environment_id, t.order_id),
    index('ix_ret_status').on(t.environment_id, t.status, t.requested_at.desc()),
    index('ix_ret_deadline')
      .on(t.return_deadline_at)
      .where(sql`status = 'approved'`),
    index('ix_ret_warehouse').on(t.environment_id, t.return_warehouse_id, t.status),
    oneOf('ret_status_enum', t.status, RETURN_STATUSES),
    oneOf('ret_requested_by_enum', t.requested_by, RETURN_REQUESTERS),
    oneOf('ret_method_enum', t.return_method, RETURN_METHODS),
    oneOf('ret_paid_by_enum', t.return_shipping_paid_by, ['customer', 'merchant']),
    check(
      'ret_warehouse_required',
      sql`${t.return_method} = 'keep_item' OR ${t.return_warehouse_id} IS NOT NULL`,
    ),
    check('ret_currency_format', sql`${t.currency} ~ '^[A-Z]{3}$'`),
    check(
      'ret_fees',
      sql`${t.return_shipping_fee_amount} >= 0 AND ${t.restocking_fee_amount} >= 0`,
    ),
    check('ret_customer_comment_length', sql`char_length(${t.customer_comment}) <= 2000`),
    check('ret_staff_note_length', sql`char_length(${t.staff_note}) <= 2000`),
    check('ret_rejection_reason_length', sql`char_length(${t.rejection_reason}) <= 1000`),
    check('ret_cancellation_reason_length', sql`char_length(${t.cancellation_reason}) <= 1000`),
  ],
);
export type OrderReturnRow = typeof orderReturn.$inferSelect;

/** §5.8 `order_return_line`. */
export const orderReturnLine = pgTable(
  'order_return_line',
  {
    id: uuid('id').primaryKey().$defaultFn(newId),
    environment_id: environmentId().references(() => environment.id, { onDelete: 'cascade' }),
    return_id: uuid('return_id')
      .notNull()
      .references(() => orderReturn.id, { onDelete: 'cascade' }),
    order_line_id: uuid('order_line_id')
      .notNull()
      .references(() => orderLine.id),
    fulfillment_line_id: uuid('fulfillment_line_id').references(() => orderFulfillmentLine.id),
    quantity_requested: integer('quantity_requested').notNull(),
    quantity_approved: integer('quantity_approved').notNull().default(0),
    quantity_received: integer('quantity_received').notNull().default(0),
    quantity_restocked: integer('quantity_restocked').notNull().default(0),
    reason_id: uuid('reason_id').references(() => returnReason.id),
    reason_comment: text('reason_comment'),
    photo_asset_ids: uuid('photo_asset_ids')
      .array()
      .notNull()
      .default(sql`'{}'::uuid[]`),
    condition: text('condition', { enum: RETURN_ITEM_CONDITIONS }),
    inspection_note: text('inspection_note'),
    restock_decision: text('restock_decision', { enum: RESTOCK_DECISIONS }),
    restock_warehouse_id: uuid('restock_warehouse_id').references(() => warehouse.id),
    resolution: text('resolution', { enum: RETURN_LINE_RESOLUTIONS }).notNull().default('refund'),
    exchange_variant_id: uuid('exchange_variant_id').references(() => productVariant.id),
    exchange_quantity: integer('exchange_quantity'),
    exchange_order_line_id: uuid('exchange_order_line_id').references(() => orderLine.id),
    refund_line_id: uuid('refund_line_id').references(() => orderRefundLine.id),
    value_amount: money('value_amount').notNull().default('0'),
    sort: integer('sort').notNull().default(0),
    created_at: timestamptz('created_at').notNull().defaultNow(),
    updated_at: timestamptz('updated_at').notNull().defaultNow(),
  },
  (t) => [
    tenantIsolation('environment'),
    index('ix_rtl_return').on(t.environment_id, t.return_id),
    index('ix_rtl_order_line').on(t.environment_id, t.order_line_id),
    check(
      'rtl_quantities',
      sql`${t.quantity_requested} > 0
        AND ${t.quantity_approved} BETWEEN 0 AND ${t.quantity_requested}
        AND ${t.quantity_received} BETWEEN 0 AND ${t.quantity_approved}
        AND ${t.quantity_restocked} BETWEEN 0 AND ${t.quantity_received}`,
    ),
    check('rtl_photos', sql`cardinality(${t.photo_asset_ids}) <= 5`),
    check('rtl_reason_comment_length', sql`char_length(${t.reason_comment}) <= 1000`),
    check('rtl_inspection_note_length', sql`char_length(${t.inspection_note}) <= 1000`),
    check(
      'rtl_exchange',
      sql`(${t.resolution} = 'exchange') = (${t.exchange_variant_id} IS NOT NULL)`,
    ),
    oneOf('rtl_condition_enum', t.condition, RETURN_ITEM_CONDITIONS),
    oneOf('rtl_restock_enum', t.restock_decision, RESTOCK_DECISIONS),
    oneOf('rtl_resolution_enum', t.resolution, RETURN_LINE_RESOLUTIONS),
  ],
);
export type OrderReturnLineRow = typeof orderReturnLine.$inferSelect;
