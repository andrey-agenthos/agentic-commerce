import { sql } from 'drizzle-orm';
import {
  boolean,
  check,
  jsonb,
  pgTable,
  primaryKey,
  smallint,
  text,
  uuid,
  integer,
} from 'drizzle-orm/pg-core';
import { environmentId, tenantIsolation, timestamptz, type ActorType } from '../columns.js';
import { apiKey } from './api-keys.js';
import { channel } from './channels.js';
import { asset } from './media.js';
import { environment } from './tenancy.js';

// F30 hosted checkout (§5): environment settings, their per-locale notice and the per-channel
// settings, with every column of the spec. `domain_id` stays a plain uuid until F02 gives
// `environment_domain` a table to point at. Handoff tokens are not stored (§5.4).

export const HOSTED_CHECKOUT_STATUSES = ['disabled', 'enabled'] as const;
export const HOSTED_CHECKOUT_FONTS = [
  'system_sans',
  'system_serif',
  'inter',
  'work_sans',
  'lora',
  'source_serif',
  'barlow',
] as const;
export const HOSTED_CHECKOUT_CORNERS = ['sharp', 'rounded', 'pill'] as const;
export const HOSTED_CHECKOUT_ALIGNMENTS = ['left', 'center'] as const;
export const HOSTED_CHECKOUT_SUMMARY_MODES = ['collapsed', 'expanded'] as const;
export const HOSTED_CHECKOUT_CONFIRMATION_MODES = ['hosted_page', 'redirect'] as const;
export const HOSTED_CHECKOUT_RECOVERY_TARGETS = ['auto', 'storefront', 'hosted_checkout'] as const;

function oneOf(name: string, column: unknown, values: readonly string[]) {
  const list = sql.raw(values.map((value) => `'${value}'`).join(', '));
  return check(name, sql`${column as never} IN (${list})`);
}

/** §5.1, 1:1 environment, created lazily with defaults. */
export const hostedCheckoutSettings = pgTable(
  'hosted_checkout_settings',
  {
    environment_id: environmentId()
      .primaryKey()
      .references(() => environment.id, { onDelete: 'cascade' }),
    status: text('status', { enum: HOSTED_CHECKOUT_STATUSES }).notNull().default('disabled'),
    enabled_at: timestamptz('enabled_at'),
    publishable_key_id: uuid('publishable_key_id').references(() => apiKey.id),
    logo_asset_id: uuid('logo_asset_id').references(() => asset.id),
    logo_height_px: smallint('logo_height_px').notNull().default(32),
    icon_asset_id: uuid('icon_asset_id').references(() => asset.id),
    colors: jsonb('colors').$type<Record<string, string>>().notNull().default({}),
    font: text('font', { enum: HOSTED_CHECKOUT_FONTS }).notNull().default('system_sans'),
    corner_style: text('corner_style', { enum: HOSTED_CHECKOUT_CORNERS })
      .notNull()
      .default('rounded'),
    header_alignment: text('header_alignment', { enum: HOSTED_CHECKOUT_ALIGNMENTS })
      .notNull()
      .default('center'),
    notice: text('notice'),
    summary_on_mobile: text('summary_on_mobile', { enum: HOSTED_CHECKOUT_SUMMARY_MODES })
      .notNull()
      .default('collapsed'),
    show_express_checkout: boolean('show_express_checkout').notNull().default(true),
    cart_permalinks_enabled: boolean('cart_permalinks_enabled').notNull().default(false),
    permalink_max_lines: smallint('permalink_max_lines').notNull().default(20),
    order_page_enabled: boolean('order_page_enabled').notNull().default(true),
    order_page_ttl_days: smallint('order_page_ttl_days').notNull().default(90),
    version: integer('version').notNull().default(1),
    updated_at: timestamptz('updated_at').notNull().defaultNow(),
    updated_by_type: text('updated_by_type').$type<ActorType>(),
    updated_by_id: uuid('updated_by_id'),
  },
  (t) => [
    tenantIsolation('environment'),
    oneOf('hcs_status_enum', t.status, HOSTED_CHECKOUT_STATUSES),
    oneOf('hcs_font_enum', t.font, HOSTED_CHECKOUT_FONTS),
    oneOf('hcs_corner_enum', t.corner_style, HOSTED_CHECKOUT_CORNERS),
    oneOf('hcs_alignment_enum', t.header_alignment, HOSTED_CHECKOUT_ALIGNMENTS),
    oneOf('hcs_summary_enum', t.summary_on_mobile, HOSTED_CHECKOUT_SUMMARY_MODES),
    check('hcs_logo_height_range', sql`${t.logo_height_px} BETWEEN 20 AND 64`),
    check('hcs_notice_length', sql`char_length(${t.notice}) <= 280`),
    check('hcs_permalink_lines_range', sql`${t.permalink_max_lines} BETWEEN 1 AND 50`),
    check('hcs_order_page_ttl_range', sql`${t.order_page_ttl_days} BETWEEN 1 AND 365`),
    check('hcs_colors_object', sql`jsonb_typeof(${t.colors}) = 'object'`),
  ],
);
export type HostedCheckoutSettingsRow = typeof hostedCheckoutSettings.$inferSelect;

/** §5.2: the notice per locale. */
export const hostedCheckoutSettingsTranslation = pgTable(
  'hosted_checkout_settings_translation',
  {
    environment_id: environmentId().references(() => hostedCheckoutSettings.environment_id, {
      onDelete: 'cascade',
    }),
    locale: text('locale').notNull(),
    notice: text('notice'),
    updated_at: timestamptz('updated_at').notNull().defaultNow(),
  },
  (t) => [
    tenantIsolation('environment'),
    primaryKey({ columns: [t.environment_id, t.locale] }),
    check('hcst_notice_length', sql`char_length(${t.notice}) <= 280`),
  ],
);

/** §5.3, 1:1 channel, created lazily with defaults. */
export const hostedCheckoutChannelSettings = pgTable(
  'hosted_checkout_channel_settings',
  {
    channel_id: uuid('channel_id')
      .primaryKey()
      .references(() => channel.id, { onDelete: 'cascade' }),
    environment_id: environmentId().references(() => environment.id, { onDelete: 'cascade' }),
    enabled: boolean('enabled').notNull().default(true),
    domain_id: uuid('domain_id'),
    store_url: text('store_url'),
    cart_url: text('cart_url'),
    confirmation_mode: text('confirmation_mode', { enum: HOSTED_CHECKOUT_CONFIRMATION_MODES })
      .notNull()
      .default('hosted_page'),
    success_url_template: text('success_url_template'),
    allowed_return_origins: text('allowed_return_origins')
      .array()
      .notNull()
      .default(sql`'{}'::text[]`),
    recovery_target: text('recovery_target', { enum: HOSTED_CHECKOUT_RECOVERY_TARGETS })
      .notNull()
      .default('auto'),
    version: integer('version').notNull().default(1),
    updated_at: timestamptz('updated_at').notNull().defaultNow(),
    updated_by_type: text('updated_by_type').$type<ActorType>(),
    updated_by_id: uuid('updated_by_id'),
  },
  (t) => [
    tenantIsolation('environment'),
    oneOf('hccs_confirmation_enum', t.confirmation_mode, HOSTED_CHECKOUT_CONFIRMATION_MODES),
    oneOf('hccs_recovery_enum', t.recovery_target, HOSTED_CHECKOUT_RECOVERY_TARGETS),
    check(
      'hccs_success_url_required',
      sql`${t.confirmation_mode} <> 'redirect' OR ${t.success_url_template} IS NOT NULL`,
    ),
    check('hccs_store_url_length', sql`char_length(${t.store_url}) <= 2048`),
    check('hccs_cart_url_length', sql`char_length(${t.cart_url}) <= 2048`),
    check('hccs_success_url_length', sql`char_length(${t.success_url_template}) <= 2048`),
    check('hccs_origins_count', sql`cardinality(${t.allowed_return_origins}) <= 20`),
  ],
);
export type HostedCheckoutChannelSettingsRow = typeof hostedCheckoutChannelSettings.$inferSelect;
