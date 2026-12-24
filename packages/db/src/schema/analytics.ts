import { sql } from 'drizzle-orm';
import {
  boolean,
  char,
  check,
  date,
  index,
  integer,
  numeric,
  pgTable,
  text,
  uniqueIndex,
  bigint,
  primaryKey,
  uuid,
} from 'drizzle-orm/pg-core';
import { environmentId, tenantIsolation, timestamptz } from '../columns.js';
import { newId } from '../id.js';
import { environment } from './tenancy.js';

// F22 analytics, the part B1A.1 needs (F22.13 / F22.14 subset): the sales ledger posted from
// order events and the daily product rollup the `best_selling` sorts read (F08 §8.11). The
// remaining F22 columns (FX `*_rc` twins, tax and customer dimensions) arrive with F22.13/14.
// No foreign keys to F18 or F07 tables: history outlives purged orders and deleted products.

const money = (name: string) =>
  numeric(name, { precision: 19, scale: 4 })
    .notNull()
    .default(sql`0`);

export const ANALYTICS_LEDGER_KINDS = [
  'placed',
  'edited',
  'cancelled',
  'returned',
  'refund_adjustment',
  'shipping_refund',
  'correction',
] as const;
export const ANALYTICS_SOURCE_REF_TYPES = [
  'order',
  'order_edit',
  'order_refund',
  'order_return',
  'cancellation',
  'recompute',
] as const;

/** F22 §5.2.3: append-only line-grain movements, one per (event, line, kind). */
export const analyticsSalesLedger = pgTable(
  'analytics_sales_ledger',
  {
    id: uuid('id').primaryKey().$defaultFn(newId),
    environment_id: environmentId().references(() => environment.id, { onDelete: 'cascade' }),
    kind: text('kind', { enum: ANALYTICS_LEDGER_KINDS }).notNull(),
    occurred_at: timestamptz('occurred_at').notNull(),
    local_date: date('local_date', { mode: 'string' }).notNull(),
    order_local_date: date('order_local_date', { mode: 'string' }).notNull(),
    order_id: uuid('order_id').notNull(),
    order_line_id: uuid('order_line_id'),
    source_ref_type: text('source_ref_type', { enum: ANALYTICS_SOURCE_REF_TYPES }).notNull(),
    source_ref_id: uuid('source_ref_id'),
    source_event_id: uuid('source_event_id'),
    channel_id: uuid('channel_id').notNull(),
    currency: char('currency', { length: 3 }).notNull(),
    variant_id: uuid('variant_id'),
    product_id: uuid('product_id'),
    sku: text('sku'),
    is_gift_card: boolean('is_gift_card').notNull().default(false),
    is_free_gift: boolean('is_free_gift').notNull().default(false),
    bundle_parent_line_id: uuid('bundle_parent_line_id'),
    quantity: integer('quantity').notNull().default(0),
    gross_sales: money('gross_sales'),
    discounts: money('discounts'),
    returns: money('returns'),
    net_sales: money('net_sales'),
    shipping: money('shipping'),
    taxes: money('taxes'),
    total_sales: money('total_sales'),
    created_at: timestamptz('created_at').notNull().defaultNow(),
  },
  (t) => [
    tenantIsolation('environment'),
    index('ix_asl_date_channel').on(t.environment_id, t.local_date, t.channel_id),
    index('ix_asl_order').on(t.environment_id, t.order_id),
    index('ix_asl_product').on(t.environment_id, t.product_id, t.local_date),
    uniqueIndex('ux_asl_source').on(
      t.environment_id,
      t.source_event_id,
      sql`coalesce(${t.order_line_id}, '00000000-0000-0000-0000-000000000000'::uuid)`,
      t.kind,
    ),
    check(
      'asl_kind_enum',
      sql`${t.kind} in ('placed', 'edited', 'cancelled', 'returned', 'refund_adjustment', 'shipping_refund', 'correction')`,
    ),
    check(
      'asl_source_ref_type_enum',
      sql`${t.source_ref_type} in ('order', 'order_edit', 'order_refund', 'order_return', 'cancellation', 'recompute')`,
    ),
    check('asl_returns_nonnegative', sql`${t.returns} >= 0`),
  ],
);

/** F22 §5.2.5: day × channel × product × variant (variant NULL for product-level counters). */
export const analyticsDailyProduct = pgTable(
  'analytics_daily_product',
  {
    id: uuid('id').primaryKey().$defaultFn(newId),
    environment_id: environmentId().references(() => environment.id, { onDelete: 'cascade' }),
    local_date: date('local_date', { mode: 'string' }).notNull(),
    channel_id: uuid('channel_id').notNull(),
    product_id: uuid('product_id').notNull(),
    variant_id: uuid('variant_id'),
    currency: char('currency', { length: 3 }).notNull(),
    views: integer('views').notNull().default(0),
    viewer_sessions: integer('viewer_sessions').notNull().default(0),
    list_impressions: integer('list_impressions').notNull().default(0),
    search_clicks: integer('search_clicks').notNull().default(0),
    recommendation_clicks: integer('recommendation_clicks').notNull().default(0),
    add_to_cart_events: integer('add_to_cart_events').notNull().default(0),
    add_to_cart_units: integer('add_to_cart_units').notNull().default(0),
    remove_from_cart_units: integer('remove_from_cart_units').notNull().default(0),
    wishlist_adds: integer('wishlist_adds').notNull().default(0),
    orders_count: integer('orders_count').notNull().default(0),
    units_sold: integer('units_sold').notNull().default(0),
    units_returned: integer('units_returned').notNull().default(0),
    gross_sales: money('gross_sales'),
    discounts: money('discounts'),
    returns: money('returns'),
    net_sales: money('net_sales'),
    cost_of_goods: money('cost_of_goods'),
    out_of_stock_minutes: integer('out_of_stock_minutes').notNull().default(0),
    is_out_of_stock_eod: boolean('is_out_of_stock_eod'),
    computed_at: timestamptz('computed_at').notNull().defaultNow(),
  },
  (t) => [
    tenantIsolation('environment'),
    uniqueIndex('ux_adp_grain').on(
      t.environment_id,
      t.local_date,
      t.channel_id,
      t.product_id,
      sql`coalesce(${t.variant_id}, '00000000-0000-0000-0000-000000000000'::uuid)`,
    ),
    index('ix_adp_product').on(t.environment_id, t.product_id, t.local_date),
    index('ix_adp_channel_date').on(t.environment_id, t.channel_id, t.local_date),
    check('adp_out_of_stock_minutes', sql`${t.out_of_stock_minutes} between 0 and 1440`),
  ],
);

export type AnalyticsSalesLedgerRow = typeof analyticsSalesLedger.$inferSelect;
export type AnalyticsDailyProductRow = typeof analyticsDailyProduct.$inferSelect;

export const ANALYTICS_SEARCH_SOURCE_VALUES = ['search', 'browse', 'suggest'] as const;
export type AnalyticsSearchSource = (typeof ANALYTICS_SEARCH_SOURCE_VALUES)[number];

/**
 * F22 §5.2.8 (F22.10): day × channel × locale × normalized query × source, rebuilt from
 * `search_query_log` by the worker's `search.query_rollup` (bot rows left out). `''` is the browse
 * aggregate. Click, add-to-cart, order and refinement counters stay 0 until §8.20 attribution.
 */
export const analyticsDailySearch = pgTable(
  'analytics_daily_search',
  {
    environment_id: environmentId().references(() => environment.id, { onDelete: 'cascade' }),
    local_date: date('local_date', { mode: 'string' }).notNull(),
    channel_id: uuid('channel_id').notNull(),
    locale: text('locale').notNull(),
    query_normalized: text('query_normalized').notNull(),
    source: text('source').$type<AnalyticsSearchSource>().notNull(),
    searches: integer('searches').notNull().default(0),
    unique_sessions: integer('unique_sessions').notNull().default(0),
    zero_result_searches: integer('zero_result_searches').notNull().default(0),
    searches_with_click: integer('searches_with_click').notNull().default(0),
    clicks: integer('clicks').notNull().default(0),
    sum_first_click_position: integer('sum_first_click_position').notNull().default(0),
    searches_with_add_to_cart: integer('searches_with_add_to_cart').notNull().default(0),
    orders: integer('orders').notNull().default(0),
    revenue_rc: numeric('revenue_rc', { precision: 19, scale: 4 }).notNull().default('0'),
    sum_result_count: bigint('sum_result_count', { mode: 'number' }).notNull().default(0),
    refinements: integer('refinements').notNull().default(0),
    redirects: integer('redirects').notNull().default(0),
  },
  (t) => [
    tenantIsolation('environment'),
    primaryKey({
      columns: [
        t.environment_id,
        t.local_date,
        t.channel_id,
        t.locale,
        t.query_normalized,
        t.source,
      ],
    }),
    check('analytics_daily_search_source', sql`${t.source} in ('search', 'browse', 'suggest')`),
    check('analytics_daily_search_query_length', sql`length(${t.query_normalized}) <= 200`),
  ],
);
export type AnalyticsDailySearchRow = typeof analyticsDailySearch.$inferSelect;
