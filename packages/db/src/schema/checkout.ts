import { sql } from 'drizzle-orm';
import { newId } from '../id.js';
import {
  boolean,
  char,
  check,
  date,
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
  type AnyPgColumn,
} from 'drizzle-orm/pg-core';
import {
  environmentId,
  standardColumns,
  tenantIsolation,
  timestamptz,
  type ActorType,
} from '../columns.js';
import { channel } from './channels.js';
import { customer } from './customers.js';
import { citext } from './identity.js';
import { asset } from './media.js';
import { priceList } from './price-lists.js';
import { product, productVariant } from './products.js';
import { giftCard, promotionRule, voucherCode } from './discounts.js';
import { currency } from './reference-data.js';
import { taxClass } from './taxes.js';
import { environment } from './tenancy.js';

// F15 cart & checkout (slices F15.1, F15.2): `checkout` (chk), `checkout_line` (chl),
// `channel_checkout_settings` and `checkout_discount`; `checkout_delivery` (F15.6);
// `checkout_gift_card` (gift card tenders, F15.5 port). Ids of modules that are not built yet
// (`sales_order`, `visitor`, `tax_exemption`, `promotion_rule`, `recommendation_placement`) are
// plain uuids until their owners add the foreign keys.

export const CHECKOUT_STATUSES = ['active', 'completing', 'completed', 'expired'] as const;
export type CheckoutStatus = (typeof CHECKOUT_STATUSES)[number];

export const CHECKOUT_ORIGINS = [
  'storefront',
  'admin',
  'api',
  'app',
  'express',
  'reorder',
  'recovery_copy',
  'wishlist',
  'merge',
] as const;
export type CheckoutOrigin = (typeof CHECKOUT_ORIGINS)[number];

export const CHECKOUT_TAX_STATUSES = [
  'not_calculated',
  'calculated',
  'estimated',
  'error',
] as const;
export type CheckoutTaxStatus = (typeof CHECKOUT_TAX_STATUSES)[number];

export const CHECKOUT_LINE_KINDS = [
  'standard',
  'gift',
  'gift_wrap',
  'bundle_parent',
  'bundle_component',
  'custom',
] as const;
export type CheckoutLineKind = (typeof CHECKOUT_LINE_KINDS)[number];

export const CHECKOUT_LINE_ADDED_FROM = [
  'storefront',
  'recommendation',
  'wishlist',
  'reorder',
  'admin',
  'upsell',
  'recovery',
  'express',
  'app',
  'merge',
] as const;
export type CheckoutLineAddedFrom = (typeof CHECKOUT_LINE_ADDED_FROM)[number];

export const CHECKOUT_PRICE_SOURCES = [
  'listing',
  'price_list',
  'override',
  'app_override',
] as const;
export type CheckoutPriceSource = (typeof CHECKOUT_PRICE_SOURCES)[number];

/** 01 §5.1 Address value object as stored in checkout snapshots, plus `is_partial` (BR-F15-15). */
export type CheckoutAddress = {
  first_name: string | null;
  last_name: string | null;
  company_name: string | null;
  street_address_1: string | null;
  street_address_2: string | null;
  city: string | null;
  city_area: string | null;
  postal_code: string | null;
  country: string;
  country_area: string | null;
  phone: string | null;
  vat_id: string | null;
  validation_status: 'unvalidated' | 'valid' | 'invalid' | 'overridden';
  is_partial: boolean;
};

/** §8.6 problem shape; `message_key` + `params` render it in the viewer's language (01 §17.5). */
export type CheckoutProblem = {
  code: string;
  severity: 'blocking' | 'warning' | 'info';
  scope: 'checkout' | 'line';
  line_id?: string | null;
  variant_id?: string | null;
  details?: Record<string, unknown>;
  message_key: string;
  since: string;
};

/** §5.1.1 attached voucher codes. */
export type CheckoutPromoCode = {
  code: string;
  voucher_code_id: string | null;
  voucher_id: string | null;
  status: 'applied' | 'inactive';
  error_code: string | null;
  hint_id: string | null;
  attached_at: string;
  discount_amount: string;
};

const amount = (name: string) => numeric(name, { precision: 19, scale: 4 }).notNull().default('0');
const optionalAmount = (name: string) => numeric(name, { precision: 19, scale: 4 });
const percent = (name: string) => numeric(name, { precision: 7, scale: 4 }).notNull().default('0');

/** F15 §5.1 `checkout` (prefix `chk`). */
export const checkout = pgTable(
  'checkout',
  {
    ...standardColumns(),
    environment_id: environmentId().references(() => environment.id, { onDelete: 'cascade' }),
    status: text('status').$type<CheckoutStatus>().notNull().default('active'),
    channel_id: uuid('channel_id')
      .notNull()
      .references(() => channel.id, { onDelete: 'cascade' }),
    currency: char('currency', { length: 3 })
      .notNull()
      .references(() => currency.code),
    origin: text('origin').$type<CheckoutOrigin>().notNull().default('storefront'),
    customer_id: uuid('customer_id').references(() => customer.id, { onDelete: 'set null' }),
    email: citext('email'),
    /** A code from a recovery link that needs the shopper's email or account first (F15 §8.11). */
    pending_voucher_code: text('pending_voucher_code'),
    email_captured_at: timestamptz('email_captured_at'),
    phone: text('phone'),
    locale: text('locale'),
    shipping_address: jsonb('shipping_address').$type<CheckoutAddress>(),
    billing_address: jsonb('billing_address').$type<CheckoutAddress>(),
    billing_same_as_shipping: boolean('billing_same_as_shipping').notNull().default(false),
    save_shipping_address: boolean('save_shipping_address').notNull().default(true),
    save_billing_address: boolean('save_billing_address').notNull().default(true),
    requires_shipping: boolean('requires_shipping').notNull().default(false),
    total_weight_grams: numeric('total_weight_grams', { precision: 12, scale: 3 })
      .notNull()
      .default('0'),
    line_count: integer('line_count').notNull().default(0),
    quantity_total: integer('quantity_total').notNull().default(0),
    customer_note: text('customer_note'),
    gift_message: text('gift_message'),
    is_gift_wrapped: boolean('is_gift_wrapped').notNull().default(false),
    purchase_order_number: text('purchase_order_number'),
    terms_accepted_at: timestamptz('terms_accepted_at'),
    terms_version: text('terms_version'),
    promo_codes: jsonb('promo_codes').$type<CheckoutPromoCode[]>().notNull().default([]),
    store_credit_requested: boolean('store_credit_requested').notNull().default(false),
    store_credit_requested_amount: optionalAmount('store_credit_requested_amount'),
    declined_gift_rule_ids: uuid('declined_gift_rule_ids')
      .array()
      .notNull()
      .default(sql`'{}'::uuid[]`),
    selected_gift_variants: jsonb('selected_gift_variants')
      .$type<Record<string, string>>()
      .notNull()
      .default({}),
    // Totals (§5.1), all in `currency`.
    subtotal_undiscounted_net_amount: amount('subtotal_undiscounted_net_amount'),
    subtotal_undiscounted_gross_amount: amount('subtotal_undiscounted_gross_amount'),
    subtotal_net_amount: amount('subtotal_net_amount'),
    subtotal_gross_amount: amount('subtotal_gross_amount'),
    line_discount_amount: amount('line_discount_amount'),
    order_discount_amount: amount('order_discount_amount'),
    shipping_undiscounted_net_amount: amount('shipping_undiscounted_net_amount'),
    shipping_undiscounted_gross_amount: amount('shipping_undiscounted_gross_amount'),
    shipping_discount_amount: amount('shipping_discount_amount'),
    shipping_net_amount: amount('shipping_net_amount'),
    shipping_gross_amount: amount('shipping_gross_amount'),
    shipping_tax_amount: amount('shipping_tax_amount'),
    shipping_tax_rate: percent('shipping_tax_rate'),
    discount_total_amount: amount('discount_total_amount'),
    tax_total_amount: amount('tax_total_amount'),
    total_net_amount: amount('total_net_amount'),
    total_gross_amount: amount('total_gross_amount'),
    undiscounted_total_net_amount: amount('undiscounted_total_net_amount'),
    undiscounted_total_gross_amount: amount('undiscounted_total_gross_amount'),
    gift_card_applied_amount: amount('gift_card_applied_amount'),
    store_credit_applied_amount: amount('store_credit_applied_amount'),
    amount_due_amount: amount('amount_due_amount'),
    authorized_amount: amount('authorized_amount'),
    charged_amount: amount('charged_amount'),
    authorize_status: text('authorize_status')
      .$type<'none' | 'partial' | 'full'>()
      .notNull()
      .default('none'),
    charge_status: text('charge_status')
      .$type<'none' | 'partial' | 'full' | 'overcharged'>()
      .notNull()
      .default('none'),
    // Pricing cache (§5.1, §8.2).
    price_hash: text('price_hash'),
    prices_calculated_at: timestamptz('prices_calculated_at'),
    prices_expire_at: timestamptz('prices_expire_at'),
    pricing_version: integer('pricing_version').notNull().default(0),
    tax_status: text('tax_status').$type<CheckoutTaxStatus>().notNull().default('not_calculated'),
    tax_error: jsonb('tax_error').$type<Record<string, unknown>>(),
    tax_exemption_id: uuid('tax_exemption_id'),
    problems: jsonb('problems').$type<CheckoutProblem[]>().notNull().default([]),
    has_blocking_problems: boolean('has_blocking_problems').notNull().default(false),
    // Activity, abandonment, recovery (§5.1, §8.11–8.12).
    last_activity_at: timestamptz('last_activity_at').notNull().defaultNow(),
    abandoned_at: timestamptz('abandoned_at'),
    abandoned_count: smallint('abandoned_count').notNull().default(0),
    last_abandoned_at: timestamptz('last_abandoned_at'),
    reactivated_at: timestamptz('reactivated_at'),
    recovery_token: text('recovery_token'),
    recovery_sent_count: smallint('recovery_sent_count').notNull().default(0),
    last_recovery_sent_at: timestamptz('last_recovery_sent_at'),
    recovered_at: timestamptz('recovered_at'),
    recovery_source: text('recovery_source').$type<
      'email' | 'sms' | 'push' | 'staff_link' | 'other'
    >(),
    recovered_from_checkout_id: uuid('recovered_from_checkout_id').references(
      (): AnyPgColumn => checkout.id,
      { onDelete: 'set null' },
    ),
    merged_into_checkout_id: uuid('merged_into_checkout_id').references(
      (): AnyPgColumn => checkout.id,
      { onDelete: 'set null' },
    ),
    expires_at: timestamptz('expires_at').notNull(),
    // Completion (§8.8).
    completing_started_at: timestamptz('completing_started_at'),
    completion_attempt_id: uuid('completion_attempt_id'),
    completion_attempts: smallint('completion_attempts').notNull().default(0),
    last_completion_error: jsonb('last_completion_error').$type<Record<string, unknown>>(),
    auto_complete_at: timestamptz('auto_complete_at'),
    completed_at: timestamptz('completed_at'),
    order_id: uuid('order_id'),
    // Attribution & risk.
    visitor_id: uuid('visitor_id'),
    attribution: jsonb('attribution').$type<Record<string, unknown>>().notNull().default({}),
    /** 03 C-02: consent snapshot handed to the order for server-side forwarding (F22). */
    tracking_consent: jsonb('tracking_consent')
      .$type<Record<string, unknown>>()
      .notNull()
      .default({}),
    ip_address: inet('ip_address'),
    user_agent: text('user_agent'),
    captcha_verified_at: timestamptz('captcha_verified_at'),
    failed_payment_attempts: smallint('failed_payment_attempts').notNull().default(0),
    deleted_at: timestamptz('deleted_at'),
  },
  (t) => [
    tenantIsolation('environment'),
    check('checkout_status', sql`${t.status} IN ('active', 'completing', 'completed', 'expired')`),
    check(
      'checkout_origin',
      sql`${t.origin} IN ('storefront', 'admin', 'api', 'app', 'express', 'reorder', 'recovery_copy', 'wishlist', 'merge')`,
    ),
    check(
      'checkout_tax_status',
      sql`${t.tax_status} IN ('not_calculated', 'calculated', 'estimated', 'error')`,
    ),
    check('checkout_line_count', sql`${t.line_count} BETWEEN 0 AND 500`),
    check('checkout_customer_note_length', sql`char_length(${t.customer_note}) <= 2000`),
    check('checkout_po_number_length', sql`char_length(${t.purchase_order_number}) <= 64`),
    check('checkout_user_agent_length', sql`char_length(${t.user_agent}) <= 512`),
    check('checkout_amount_due', sql`${t.amount_due_amount} >= 0`),
    index('ix_checkout_customer').on(
      t.environment_id,
      t.customer_id,
      t.channel_id,
      t.status,
      t.last_activity_at.desc(),
    ),
    index('ix_checkout_email').on(t.environment_id, t.email, t.status),
    index('ix_checkout_status_activity').on(t.environment_id, t.status, t.last_activity_at),
    index('ix_checkout_abandoned')
      .on(t.environment_id, t.channel_id, t.abandoned_at.desc())
      .where(sql`${t.abandoned_at} IS NOT NULL`),
    index('ix_checkout_expires')
      .on(t.environment_id, t.expires_at)
      .where(sql`${t.status} = 'active'`),
    index('ix_checkout_completing')
      .on(t.environment_id, t.completing_started_at)
      .where(sql`${t.status} = 'completing'`),
    index('ix_checkout_auto_complete')
      .on(t.environment_id, t.auto_complete_at)
      .where(sql`${t.auto_complete_at} IS NOT NULL AND ${t.status} = 'active'`),
    uniqueIndex('ux_checkout_order')
      .on(t.environment_id, t.order_id)
      .where(sql`${t.order_id} IS NOT NULL`),
    index('ix_checkout_total').on(t.environment_id, t.channel_id, t.total_gross_amount),
  ],
);
export type CheckoutRow = typeof checkout.$inferSelect;

/** F15 §5.2 `checkout_line` (prefix `chl`). */
export const checkoutLine = pgTable(
  'checkout_line',
  {
    ...standardColumns(),
    environment_id: environmentId().references(() => environment.id, { onDelete: 'cascade' }),
    checkout_id: uuid('checkout_id')
      .notNull()
      .references(() => checkout.id, { onDelete: 'cascade' }),
    variant_id: uuid('variant_id').references(() => productVariant.id, { onDelete: 'set null' }),
    product_id: uuid('product_id').references(() => product.id, { onDelete: 'set null' }),
    line_kind: text('line_kind').$type<CheckoutLineKind>().notNull().default('standard'),
    is_gift: boolean('is_gift').notNull().default(false),
    gift_promotion_rule_id: uuid('gift_promotion_rule_id'),
    // A gift of a `free_gift` voucher (F13 §8.8) names the voucher instead of a rule.
    gift_voucher_id: uuid('gift_voucher_id'),
    // F20 BR-F20-32: the held `loyalty_redemption` of a free product reward (F20 owns the row).
    gift_loyalty_redemption_id: uuid('gift_loyalty_redemption_id'),
    bundle_parent_line_id: uuid('bundle_parent_line_id').references(
      (): AnyPgColumn => checkoutLine.id,
      { onDelete: 'cascade' },
    ),
    bundle_component_ref: jsonb('bundle_component_ref').$type<Record<string, unknown>>(),
    quantity: integer('quantity').notNull(),
    sort_index: integer('sort_index').notNull().default(0),
    added_from: text('added_from').$type<CheckoutLineAddedFrom>().notNull().default('storefront'),
    recommendation_placement_id: uuid('recommendation_placement_id'),
    price_override_amount: optionalAmount('price_override_amount'),
    price_override_reason: text('price_override_reason'),
    price_override_by_type: text('price_override_by_type').$type<ActorType>(),
    price_override_by_id: uuid('price_override_by_id'),
    price_source: text('price_source').$type<CheckoutPriceSource>().notNull().default('listing'),
    price_list_id: uuid('price_list_id').references(() => priceList.id, { onDelete: 'set null' }),
    base_unit_price_amount: amount('base_unit_price_amount'),
    compare_at_unit_price_amount: optionalAmount('compare_at_unit_price_amount'),
    catalogue_unit_price_amount: amount('catalogue_unit_price_amount'),
    prior_unit_price_amount: optionalAmount('prior_unit_price_amount'),
    undiscounted_unit_price_net_amount: amount('undiscounted_unit_price_net_amount'),
    undiscounted_unit_price_gross_amount: amount('undiscounted_unit_price_gross_amount'),
    unit_price_net_amount: amount('unit_price_net_amount'),
    unit_price_gross_amount: amount('unit_price_gross_amount'),
    undiscounted_total_net_amount: amount('undiscounted_total_net_amount'),
    undiscounted_total_gross_amount: amount('undiscounted_total_gross_amount'),
    line_discount_amount: amount('line_discount_amount'),
    order_discount_allocated_amount: amount('order_discount_allocated_amount'),
    total_net_amount: amount('total_net_amount'),
    total_gross_amount: amount('total_gross_amount'),
    tax_amount: amount('tax_amount'),
    tax_rate: percent('tax_rate'),
    tax_class_id: uuid('tax_class_id').references(() => taxClass.id, { onDelete: 'set null' }),
    is_shipping_required: boolean('is_shipping_required').notNull().default(true),
    unit_weight_grams: numeric('unit_weight_grams', { precision: 12, scale: 3 }),
    product_name: text('product_name'),
    variant_name: text('variant_name'),
    sku: text('sku'),
    thumbnail_asset_id: uuid('thumbnail_asset_id').references(() => asset.id, {
      onDelete: 'set null',
    }),
    added_at: timestamptz('added_at').notNull().defaultNow(),
  },
  (t) => [
    tenantIsolation('environment'),
    check(
      'checkout_line_kind',
      sql`${t.line_kind} IN ('standard', 'gift', 'gift_wrap', 'bundle_parent', 'bundle_component', 'custom')`,
    ),
    check('checkout_line_quantity', sql`${t.quantity} BETWEEN 1 AND 100000`),
    check('checkout_line_gift', sql`${t.is_gift} = (${t.line_kind} = 'gift')`),
    check(
      'checkout_line_gift_source',
      sql`num_nonnulls(${t.gift_promotion_rule_id}, ${t.gift_voucher_id}, ${t.gift_loyalty_redemption_id}) = CASE WHEN ${t.is_gift} THEN 1 ELSE 0 END`,
    ),
    check(
      'checkout_line_bundle_parent',
      sql`(${t.line_kind} = 'bundle_component') = (${t.bundle_parent_line_id} IS NOT NULL)`,
    ),
    check(
      'checkout_line_override',
      sql`${t.price_override_amount} IS NULL OR (${t.price_override_amount} >= 0 AND ${t.price_override_reason} IS NOT NULL)`,
    ),
    check(
      'checkout_line_override_reason_length',
      sql`char_length(${t.price_override_reason}) <= 255`,
    ),
    index('ix_checkout_line_checkout').on(t.environment_id, t.checkout_id, t.sort_index),
    index('ix_checkout_line_variant').on(t.environment_id, t.variant_id),
    uniqueIndex('ux_checkout_gift_line')
      .on(t.environment_id, t.checkout_id, t.gift_promotion_rule_id, t.variant_id)
      .where(sql`${t.is_gift} AND ${t.gift_promotion_rule_id} IS NOT NULL`),
    uniqueIndex('ux_checkout_voucher_gift_line')
      .on(t.environment_id, t.checkout_id, t.gift_voucher_id, t.variant_id)
      .where(sql`${t.is_gift} AND ${t.gift_voucher_id} IS NOT NULL`),
    uniqueIndex('ux_checkout_loyalty_gift_line')
      .on(t.environment_id, t.checkout_id, t.gift_loyalty_redemption_id)
      .where(sql`${t.is_gift} AND ${t.gift_loyalty_redemption_id} IS NOT NULL`),
  ],
);
export type CheckoutLineRow = typeof checkoutLine.$inferSelect;

// §5.3 `checkout_discount`: one row per AppliedDiscount (F13 §8.1.3, 01 §6.3), replaced on every
// recalculation that changes outputs. Immutable rows: no standard update columns.
export const CHECKOUT_DISCOUNT_SCOPES = ['line', 'order', 'shipping'] as const;
export const CHECKOUT_DISCOUNT_SOURCES = [
  'promotion',
  'voucher',
  'bundle_offer',
  'loyalty',
  'manual',
  'price_list',
] as const;

export const checkoutDiscount = pgTable(
  'checkout_discount',
  {
    id: uuid('id').primaryKey().$defaultFn(newId),
    environment_id: environmentId().references(() => environment.id, { onDelete: 'cascade' }),
    checkout_id: uuid('checkout_id')
      .notNull()
      .references(() => checkout.id, { onDelete: 'cascade' }),
    engine_ref: text('engine_ref').notNull(),
    sort: smallint('sort').notNull(),
    scope: text('scope').$type<(typeof CHECKOUT_DISCOUNT_SCOPES)[number]>().notNull(),
    line_id: uuid('line_id').references(() => checkoutLine.id, { onDelete: 'cascade' }),
    source: text('source').$type<(typeof CHECKOUT_DISCOUNT_SOURCES)[number]>().notNull(),
    source_id: uuid('source_id'),
    promotion_rule_id: uuid('promotion_rule_id').references(() => promotionRule.id, {
      onDelete: 'set null',
    }),
    voucher_code: text('voucher_code'),
    voucher_code_id: uuid('voucher_code_id').references(() => voucherCode.id, {
      onDelete: 'set null',
    }),
    discount_class: text('discount_class').$type<'catalogue' | 'line' | 'order' | 'shipping'>(),
    promotion_type: text('promotion_type'),
    name: text('name').notNull(),
    reason: text('reason'),
    value_type: text('value_type').$type<'fixed' | 'percentage' | 'fixed_price'>().notNull(),
    value: numeric('value', { precision: 19, scale: 4 }).notNull(),
    amount: numeric('amount', { precision: 19, scale: 4 }).notNull(),
    currency: char('currency', { length: 3 })
      .notNull()
      .references(() => currency.code),
    allocations: jsonb('allocations')
      .$type<{ line_id: string; amount: string }[]>()
      .notNull()
      .default([]),
    quantity_affected: integer('quantity_affected'),
    application_count: integer('application_count'),
    is_gift_reward: boolean('is_gift_reward').notNull().default(false),
    unit_amounts:
      jsonb('unit_amounts').$type<{ line_id: string; units: number; unit_discount: string }[]>(),
    created_at: timestamptz('created_at').notNull().defaultNow(),
  },
  (t) => [
    tenantIsolation('environment'),
    check('checkout_discount_scope', sql`${t.scope} IN ('line', 'order', 'shipping')`),
    check(
      'checkout_discount_source',
      sql`${t.source} IN ('promotion', 'voucher', 'bundle_offer', 'loyalty', 'manual', 'price_list')`,
    ),
    check('checkout_discount_line', sql`(${t.scope} = 'line') = (${t.line_id} IS NOT NULL)`),
    check('checkout_discount_amount', sql`${t.amount} >= 0`),
    check(
      'checkout_discount_value_type',
      sql`${t.value_type} IN ('fixed', 'percentage', 'fixed_price')`,
    ),
    check('checkout_discount_name_length', sql`char_length(${t.name}) <= 255`),
    index('ix_checkout_discount').on(t.environment_id, t.checkout_id, t.sort),
  ],
);
export type CheckoutDiscountRow = typeof checkoutDiscount.$inferSelect;

/** F15 §5.6 `channel_checkout_settings`: one row per channel, created with it (03 S-05). */
export const channelCheckoutSettings = pgTable(
  'channel_checkout_settings',
  {
    channel_id: uuid('channel_id')
      .primaryKey()
      .references(() => channel.id, { onDelete: 'cascade' }),
    environment_id: environmentId().references(() => environment.id, { onDelete: 'cascade' }),
    // Access
    allow_guest_checkout: boolean('allow_guest_checkout').notNull().default(true),
    block_disabled_customer_emails: boolean('block_disabled_customer_emails')
      .notNull()
      .default(false),
    cart_merge_strategy: text('cart_merge_strategy')
      .$type<'merge' | 'keep_both'>()
      .notNull()
      .default('merge'),
    prefill_addresses_from_account: boolean('prefill_addresses_from_account')
      .notNull()
      .default(true),
    use_account_email: boolean('use_account_email').notNull().default(true),
    // Fields
    require_phone: text('require_phone')
      .$type<'hidden' | 'optional' | 'required'>()
      .notNull()
      .default('optional'),
    company_field: text('company_field')
      .$type<'hidden' | 'optional' | 'required'>()
      .notNull()
      .default('optional'),
    vat_id_field: text('vat_id_field')
      .$type<'hidden' | 'optional' | 'required_for_company'>()
      .notNull()
      .default('optional'),
    require_billing_address: text('require_billing_address')
      .$type<'always' | 'when_payment_requires' | 'never'>()
      .notNull()
      .default('always'),
    address_validation_mode: text('address_validation_mode')
      .$type<'strict' | 'lenient' | 'external'>()
      .notNull()
      .default('strict'),
    customer_note_enabled: boolean('customer_note_enabled').notNull().default(true),
    gift_message_enabled: boolean('gift_message_enabled').notNull().default(false),
    gift_message_max_length: smallint('gift_message_max_length').notNull().default(500),
    gift_wrap_enabled: boolean('gift_wrap_enabled').notNull().default(false),
    gift_wrap_variant_id: uuid('gift_wrap_variant_id').references(() => productVariant.id, {
      onDelete: 'set null',
    }),
    po_number_mode: text('po_number_mode')
      .$type<'hidden' | 'optional' | 'required' | 'required_for_groups'>()
      .notNull()
      .default('hidden'),
    po_number_group_ids: uuid('po_number_group_ids')
      .array()
      .notNull()
      .default(sql`'{}'::uuid[]`),
    terms_mode: text('terms_mode')
      .$type<'none' | 'implicit' | 'checkbox_required'>()
      .notNull()
      .default('none'),
    terms_url: text('terms_url'),
    terms_version: text('terms_version'),
    // Limits
    max_lines: smallint('max_lines').notNull().default(500),
    max_quantity_per_line: integer('max_quantity_per_line').default(999),
    max_promo_codes: smallint('max_promo_codes').notNull().default(1),
    max_gift_cards: smallint('max_gift_cards').notNull().default(5),
    allow_store_credit: boolean('allow_store_credit').notNull().default(true),
    minimum_order_amount: optionalAmount('minimum_order_amount'),
    minimum_order_basis: text('minimum_order_basis')
      .$type<'subtotal_before_discounts' | 'subtotal_after_discounts'>()
      .notNull()
      .default('subtotal_after_discounts'),
    maximum_order_amount: optionalAmount('maximum_order_amount'),
    // Pricing
    price_ttl_minutes: smallint('price_ttl_minutes').notNull().default(60),
    price_change_policy: text('price_change_policy')
      .$type<'silent' | 'warn' | 'require_acknowledgement'>()
      .notNull()
      .default('warn'),
    price_change_threshold_percent: percent('price_change_threshold_percent'),
    // Lifecycle
    expire_empty_after_hours: smallint('expire_empty_after_hours').notNull().default(24),
    expire_anonymous_after_days: smallint('expire_anonymous_after_days').notNull().default(30),
    expire_with_email_after_days: smallint('expire_with_email_after_days').notNull().default(60),
    expire_customer_after_days: smallint('expire_customer_after_days').notNull().default(90),
    purge_expired_after_days: smallint('purge_expired_after_days').notNull().default(30),
    purge_completed_after_days: smallint('purge_completed_after_days').notNull().default(30),
    // Abandonment & recovery
    abandonment_enabled: boolean('abandonment_enabled').notNull().default(true),
    abandonment_threshold_minutes: integer('abandonment_threshold_minutes').notNull().default(60),
    abandonment_min_value_amount: amount('abandonment_min_value_amount'),
    abandonment_reemit_cooldown_hours: smallint('abandonment_reemit_cooldown_hours')
      .notNull()
      .default(24),
    abandonment_max_episodes: smallint('abandonment_max_episodes').notNull().default(3),
    recovery_token_ttl_days: smallint('recovery_token_ttl_days').notNull().default(30),
    recovery_restores_customer_checkout: text('recovery_restores_customer_checkout')
      .$type<'copy_lines' | 'require_sign_in'>()
      .notNull()
      .default('copy_lines'),
    // Completion
    completion_payment_requirement: text('completion_payment_requirement')
      .$type<'full_authorization' | 'full_charge' | 'none'>()
      .notNull()
      .default('full_authorization'),
    auto_complete_enabled: boolean('auto_complete_enabled').notNull().default(true),
    auto_complete_delay_minutes: smallint('auto_complete_delay_minutes').notNull().default(0),
    auto_complete_cutoff_at: timestamptz('auto_complete_cutoff_at'),
    // Abuse
    captcha_mode: text('captcha_mode')
      .$type<'off' | 'risk_based' | 'on_complete' | 'always'>()
      .notNull()
      .default('off'),
    captcha_risk_failed_payments: smallint('captcha_risk_failed_payments').notNull().default(3),
    captcha_risk_promo_attempts: smallint('captcha_risk_promo_attempts').notNull().default(5),
    version: integer('version').notNull().default(1),
    updated_at: timestamptz('updated_at')
      .notNull()
      .defaultNow()
      .$onUpdateFn(() => new Date()),
    updated_by_type: text('updated_by_type').$type<ActorType>(),
    updated_by_id: uuid('updated_by_id'),
  },
  (t) => [
    tenantIsolation('environment'),
    check('channel_checkout_settings_max_lines', sql`${t.max_lines} BETWEEN 1 AND 500`),
    check(
      'channel_checkout_settings_max_quantity',
      sql`${t.max_quantity_per_line} IS NULL OR ${t.max_quantity_per_line} BETWEEN 1 AND 100000`,
    ),
    check('channel_checkout_settings_price_ttl', sql`${t.price_ttl_minutes} BETWEEN 5 AND 1440`),
    index('ix_channel_checkout_settings_env').on(t.environment_id),
  ],
);
export type ChannelCheckoutSettingsRow = typeof channelCheckoutSettings.$inferSelect;

export const CHECKOUT_DELIVERY_KINDS = ['shipping', 'click_and_collect', 'pickup_point'] as const;

/** The F17 snapshot (`delivery-options.ts` `snapshot`) as F15 keeps it for F18. */
export type CheckoutDeliverySnapshot = Record<string, unknown>;

/**
 * F15 §5.4 `checkout_delivery`: the selected delivery option, 1:1 with its checkout (deleted when
 * cleared). Method, warehouse and pickup point ids are plain uuids/text: the selection is
 * revalidated through F17 on every recalculation and the snapshot outlives a deleted method.
 */
export const checkoutDelivery = pgTable(
  'checkout_delivery',
  {
    checkout_id: uuid('checkout_id')
      .primaryKey()
      .references(() => checkout.id, { onDelete: 'cascade' }),
    environment_id: environmentId().references(() => environment.id, { onDelete: 'cascade' }),
    kind: text('kind').$type<(typeof CHECKOUT_DELIVERY_KINDS)[number]>().notNull(),
    /** F17 `DeliveryOption.type` and `id` (`shm_…`, `wh_…`, `app:<app>:<method>`). */
    delivery_type: text('delivery_type').notNull(),
    option_id: text('option_id').notNull(),
    shipping_method_id: uuid('shipping_method_id'),
    external_method_id: text('external_method_id'),
    external_app_id: text('external_app_id'),
    pickup_warehouse_id: uuid('pickup_warehouse_id'),
    /** F17 pickup point id (`<provider>:<external id>` until F17.9). */
    pickup_point_id: text('pickup_point_id'),
    pickup_point_snapshot: jsonb('pickup_point_snapshot').$type<Record<string, unknown>>(),
    method_name: text('method_name').notNull(),
    method_description: jsonb('method_description').$type<Record<string, unknown>>(),
    carrier_key: text('carrier_key'),
    carrier_service: text('carrier_service'),
    quoted_price_amount: amount('quoted_price_amount'),
    currency: char('currency', { length: 3 })
      .notNull()
      .references(() => currency.code),
    tax_class_id: uuid('tax_class_id').references(() => taxClass.id, { onDelete: 'set null' }),
    estimated_delivery_from: date('estimated_delivery_from'),
    estimated_delivery_to: date('estimated_delivery_to'),
    phone: text('phone'),
    external_metadata: jsonb('external_metadata')
      .$type<Record<string, unknown>>()
      .notNull()
      .default({}),
    snapshot: jsonb('snapshot').$type<CheckoutDeliverySnapshot>().notNull(),
    quoted_at: timestamptz('quoted_at').notNull().defaultNow(),
    is_valid: boolean('is_valid').notNull().default(true),
    invalid_reason: text('invalid_reason'),
    selected_at: timestamptz('selected_at').notNull().defaultNow(),
    updated_at: timestamptz('updated_at')
      .notNull()
      .defaultNow()
      .$onUpdateFn(() => new Date()),
  },
  (t) => [
    tenantIsolation('environment'),
    check(
      'checkout_delivery_kind',
      sql`${t.kind} IN ('shipping', 'click_and_collect', 'pickup_point')`,
    ),
    check(
      'checkout_delivery_target',
      sql`(${t.kind} <> 'click_and_collect' OR ${t.pickup_warehouse_id} IS NOT NULL)
        AND (${t.kind} <> 'pickup_point' OR ${t.pickup_point_id} IS NOT NULL)`,
    ),
    check('checkout_delivery_price', sql`${t.quoted_price_amount} >= 0`),
    index('ix_checkout_delivery_env').on(t.environment_id),
  ],
);
export type CheckoutDeliveryRow = typeof checkoutDelivery.$inferSelect;

// §5.5 `checkout_gift_card`: F13 gift cards attached as tenders, applied in step 8 in attach
// order (BR-F13-36). `applied_amount`/`status` are the last calculation's.
export const CHECKOUT_GIFT_CARD_STATUSES = ['applied', 'inactive'] as const;
export const CHECKOUT_GIFT_CARD_INACTIVE_REASONS = [
  'expired',
  'deactivated',
  'zero_balance',
  'currency_mismatch',
  'channel_not_allowed',
  'cannot_pay_for_gift_card',
  'not_needed',
] as const;
export type CheckoutGiftCardInactiveReason = (typeof CHECKOUT_GIFT_CARD_INACTIVE_REASONS)[number];

export const checkoutGiftCard = pgTable(
  'checkout_gift_card',
  {
    environment_id: environmentId().references(() => environment.id, { onDelete: 'cascade' }),
    checkout_id: uuid('checkout_id')
      .notNull()
      .references(() => checkout.id, { onDelete: 'cascade' }),
    gift_card_id: uuid('gift_card_id')
      .notNull()
      .references(() => giftCard.id, { onDelete: 'cascade' }),
    sort: smallint('sort').notNull(),
    last4: text('last4').notNull(),
    status: text('status')
      .$type<(typeof CHECKOUT_GIFT_CARD_STATUSES)[number]>()
      .notNull()
      .default('applied'),
    inactive_reason: text('inactive_reason').$type<CheckoutGiftCardInactiveReason>(),
    applied_amount: numeric('applied_amount', { precision: 19, scale: 4 }).notNull().default('0'),
    balance_snapshot_amount: numeric('balance_snapshot_amount', { precision: 19, scale: 4 })
      .notNull()
      .default('0'),
    attached_at: timestamptz('attached_at').notNull().defaultNow(),
  },
  (t) => [
    primaryKey({ columns: [t.checkout_id, t.gift_card_id] }),
    tenantIsolation('environment'),
    check('checkout_gift_card_status', sql`${t.status} IN ('applied', 'inactive')`),
    check(
      'checkout_gift_card_reason',
      sql`${t.inactive_reason} IS NULL OR ${t.inactive_reason} IN ('expired', 'deactivated', 'zero_balance', 'currency_mismatch', 'channel_not_allowed', 'cannot_pay_for_gift_card', 'not_needed')`,
    ),
    check('checkout_gift_card_last4', sql`char_length(${t.last4}) = 4`),
    check('checkout_gift_card_applied', sql`${t.applied_amount} >= 0`),
    index('ix_checkout_gift_card').on(t.environment_id, t.checkout_id, t.sort),
  ],
);
export type CheckoutGiftCardRow = typeof checkoutGiftCard.$inferSelect;
