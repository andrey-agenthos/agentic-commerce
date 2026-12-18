import { sql } from 'drizzle-orm';
import {
  boolean,
  char,
  check,
  index,
  inet,
  integer,
  pgTable,
  text,
  uniqueIndex,
  uuid,
  type AnyPgColumn,
} from 'drizzle-orm/pg-core';
import {
  environmentId,
  standardColumns,
  tenantIsolation,
  timestamptz,
  type ActorType,
} from '../columns.js';
import { newId } from '../id.js';
import { customer } from './customers.js';
import { asset } from './media.js';
import { orderLine } from './orders.js';
import { productVariant } from './products.js';
import { environment } from './tenancy.js';

// F07 §5.11–5.12 (slice F07.11): the downloadable file of a digital variant and the download
// links issued for fulfilled order lines. Own file because the link points at F18 `order_line`,
// and `orders.ts` already imports `products.ts`.

/** §5.11 `digital_content` (`dgc`). */
export const digitalContent = pgTable(
  'digital_content',
  {
    ...standardColumns(),
    environment_id: environmentId().references(() => environment.id, { onDelete: 'cascade' }),
    variant_id: uuid('variant_id')
      .notNull()
      .references(() => productVariant.id, { onDelete: 'cascade' }),
    asset_id: uuid('asset_id').references(() => asset.id, { onDelete: 'restrict' }),
    external_url: text('external_url'),
    use_default_settings: boolean('use_default_settings').notNull().default(true),
    max_downloads: integer('max_downloads'),
    url_valid_days: integer('url_valid_days'),
    automatic_fulfillment: boolean('automatic_fulfillment').notNull().default(true),
    license_text: text('license_text'),
  },
  (t) => [
    tenantIsolation('environment'),
    uniqueIndex('ux_digital_content_variant').on(t.environment_id, t.variant_id),
    check('digital_content_source', sql`(${t.asset_id} IS NULL) <> (${t.external_url} IS NULL)`),
    check(
      'digital_content_external_url',
      sql`${t.external_url} IS NULL OR (${t.external_url} LIKE 'https://%' AND length(${t.external_url}) <= 2048)`,
    ),
    check(
      'digital_content_max_downloads',
      sql`${t.max_downloads} IS NULL OR ${t.max_downloads} BETWEEN 1 AND 1000`,
    ),
    check(
      'digital_content_valid_days',
      sql`${t.url_valid_days} IS NULL OR ${t.url_valid_days} BETWEEN 1 AND 3650`,
    ),
    check(
      'digital_content_license',
      sql`${t.license_text} IS NULL OR length(${t.license_text}) <= 5000`,
    ),
  ],
);
export type DigitalContentRow = typeof digitalContent.$inferSelect;

export const DOWNLOAD_LINK_STATUSES = ['active', 'exhausted', 'expired', 'revoked'] as const;
export type DownloadLinkStatus = (typeof DOWNLOAD_LINK_STATUSES)[number];

/** §5.12 `digital_download_link` (`dlk`). */
export const digitalDownloadLink = pgTable(
  'digital_download_link',
  {
    id: uuid('id').primaryKey().$defaultFn(newId),
    environment_id: environmentId().references(() => environment.id, { onDelete: 'cascade' }),
    digital_content_id: uuid('digital_content_id')
      .notNull()
      .references(() => digitalContent.id, { onDelete: 'restrict' }),
    order_line_id: uuid('order_line_id')
      .notNull()
      .references(() => orderLine.id, { onDelete: 'cascade' }),
    customer_id: uuid('customer_id').references(() => customer.id, { onDelete: 'set null' }),
    token_hash: text('token_hash').notNull(),
    token_last4: char('token_last4', { length: 4 }).notNull(),
    status: text('status', { enum: DOWNLOAD_LINK_STATUSES }).notNull().default('active'),
    max_downloads: integer('max_downloads'),
    download_count: integer('download_count').notNull().default(0),
    expires_at: timestamptz('expires_at'),
    first_downloaded_at: timestamptz('first_downloaded_at'),
    last_downloaded_at: timestamptz('last_downloaded_at'),
    last_download_ip: inet('last_download_ip'),
    revoked_at: timestamptz('revoked_at'),
    revoked_reason: text('revoked_reason'),
    replaced_by_link_id: uuid('replaced_by_link_id').references(
      (): AnyPgColumn => digitalDownloadLink.id,
    ),
    created_at: timestamptz('created_at').notNull().defaultNow(),
    created_by_type: text('created_by_type').$type<ActorType>(),
    created_by_id: uuid('created_by_id'),
    updated_at: timestamptz('updated_at').notNull().defaultNow(),
  },
  (t) => [
    tenantIsolation('environment'),
    uniqueIndex('ux_dlk_token').on(t.environment_id, t.token_hash),
    index('ix_dlk_order_line').on(t.environment_id, t.order_line_id),
    index('ix_dlk_expiry')
      .on(t.environment_id, t.expires_at)
      .where(sql`${t.status} = 'active'`),
    check('dlk_download_count', sql`${t.download_count} >= 0`),
    check(
      'dlk_revoked_reason',
      sql`${t.revoked_reason} IS NULL OR length(${t.revoked_reason}) <= 500`,
    ),
  ],
);
export type DigitalDownloadLinkRow = typeof digitalDownloadLink.$inferSelect;
