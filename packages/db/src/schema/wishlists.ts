import { sql } from 'drizzle-orm';
import {
  boolean,
  char,
  check,
  index,
  integer,
  numeric,
  pgTable,
  text,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';
import { environmentId, standardColumns, tenantIsolation, timestamptz } from '../columns.js';
import { channel } from './channels.js';
import { customer } from './customers.js';
import { product, productVariant } from './products.js';
import { environment } from './tenancy.js';

// F14 wishlists (slice F14.11): `wishlist` (wsl) and `wishlist_item` (wli). Spec: F14 §5.12, §5.13.
// `anonymous_token_hash` is the hex sha256 of the anonymous token; `visitor_id` has no foreign key
// until F19 creates `visitor`.

export const WISHLIST_VISIBILITIES = ['private', 'link', 'public'] as const;
export type WishlistVisibility = (typeof WISHLIST_VISIBILITIES)[number];

export const wishlist = pgTable(
  'wishlist',
  {
    ...standardColumns(),
    environment_id: environmentId().references(() => environment.id, { onDelete: 'cascade' }),
    customer_id: uuid('customer_id').references(() => customer.id, { onDelete: 'cascade' }),
    anonymous_token_hash: text('anonymous_token_hash'),
    visitor_id: uuid('visitor_id'),
    channel_id: uuid('channel_id')
      .notNull()
      .references(() => channel.id, { onDelete: 'cascade' }),
    name: text('name').notNull().default('Wishlist'),
    description: text('description'),
    is_default: boolean('is_default').notNull().default(false),
    visibility: text('visibility').$type<WishlistVisibility>().notNull().default('private'),
    share_token: text('share_token'),
    item_count: integer('item_count').notNull().default(0),
    expires_at: timestamptz('expires_at'),
    last_activity_at: timestamptz('last_activity_at').notNull().defaultNow(),
  },
  (t) => [
    tenantIsolation('environment'),
    index('ix_wishlist_customer').on(t.environment_id, t.customer_id),
    uniqueIndex('ux_wishlist_default')
      .on(t.environment_id, t.customer_id)
      .where(sql`${t.is_default}`),
    uniqueIndex('ux_wishlist_share')
      .on(t.environment_id, t.share_token)
      .where(sql`${t.share_token} IS NOT NULL`),
    uniqueIndex('ux_wishlist_anon')
      .on(t.anonymous_token_hash)
      .where(sql`${t.anonymous_token_hash} IS NOT NULL`),
    index('ix_wishlist_expires')
      .on(t.expires_at)
      .where(sql`${t.expires_at} IS NOT NULL`),
    check(
      'wishlist_owner_one',
      sql`(${t.customer_id} IS NULL) <> (${t.anonymous_token_hash} IS NULL)`,
    ),
    check('wishlist_name_length', sql`char_length(${t.name}) BETWEEN 1 AND 100`),
    check('wishlist_description_length', sql`char_length(${t.description}) <= 500`),
    check('wishlist_visibility_valid', sql`${t.visibility} IN ('private','link','public')`),
  ],
);

export const wishlistItem = pgTable(
  'wishlist_item',
  {
    ...standardColumns(),
    environment_id: environmentId().references(() => environment.id, { onDelete: 'cascade' }),
    wishlist_id: uuid('wishlist_id')
      .notNull()
      .references(() => wishlist.id, { onDelete: 'cascade' }),
    product_id: uuid('product_id')
      .notNull()
      .references(() => product.id, { onDelete: 'cascade' }),
    variant_id: uuid('variant_id').references(() => productVariant.id, { onDelete: 'set null' }),
    quantity: integer('quantity').notNull().default(1),
    note: text('note'),
    added_price_amount: numeric('added_price_amount', { precision: 19, scale: 4 }),
    added_price_currency: char('added_price_currency', { length: 3 }),
    added_channel_id: uuid('added_channel_id').references(() => channel.id, {
      onDelete: 'set null',
    }),
    lowest_seen_price_amount: numeric('lowest_seen_price_amount', { precision: 19, scale: 4 }),
    last_price_alert_at: timestamptz('last_price_alert_at'),
    last_price_alert_amount: numeric('last_price_alert_amount', { precision: 19, scale: 4 }),
    last_back_in_stock_alert_at: timestamptz('last_back_in_stock_alert_at'),
    sort: integer('sort').notNull().default(0),
    added_at: timestamptz('added_at').notNull().defaultNow(),
  },
  (t) => [
    tenantIsolation('environment'),
    uniqueIndex('ux_wishlist_item').on(
      t.environment_id,
      t.wishlist_id,
      t.product_id,
      sql`coalesce(${t.variant_id}, '00000000-0000-0000-0000-000000000000'::uuid)`,
    ),
    index('ix_wishlist_item_variant').on(t.environment_id, t.variant_id),
    index('ix_wishlist_item_product').on(t.environment_id, t.product_id),
    check('wishlist_item_quantity', sql`${t.quantity} BETWEEN 1 AND 999`),
    check('wishlist_item_note_length', sql`char_length(${t.note}) <= 500`),
  ],
);
