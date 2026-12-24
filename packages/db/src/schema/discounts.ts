import { sql } from 'drizzle-orm';
import {
  boolean,
  char,
  check,
  customType,
  date,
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
import { newId } from '../id.js';
import { asset } from './media.js';
import { channel } from './channels.js';
import { customer } from './customers.js';
import { citext } from './identity.js';
import { product, productVariant } from './products.js';
import { environment } from './tenancy.js';

// F13 discounts (slice F13.1): promotions, vouchers, gift cards, store credit and the settings of
// all of them. Spec: F13 §5. Columns that point at tables of modules that are not built yet
// (checkout F15, sales_order/order_line/order_refund/order_return F18, loyalty_redemption F20,
// customer_group F14.4, segment F19, shipping_method F17) are plain uuid columns until those
// slices add the foreign key. Enum columns are text with a CHECK (the platform's convention).

const bytea = customType<{ data: Buffer }>({ dataType: () => 'bytea' });

const money = (name: string) => numeric(name, { precision: 19, scale: 4 });
const inList = (column: string, values: readonly string[]) =>
  sql.raw(`"${column}" IN (${values.map((v) => `'${v}'`).join(',')})`);

export const PROMOTION_TYPES = [
  'catalogue',
  'order',
  'shipping',
  'buy_x_get_y',
  'tiered',
  'bundle',
] as const;
export type PromotionType = (typeof PROMOTION_TYPES)[number];
export const DISCOUNT_STATUSES = [
  'draft',
  'scheduled',
  'active',
  'paused',
  'ended',
  'archived',
] as const;
export type DiscountStatus = (typeof DISCOUNT_STATUSES)[number];
export const DISCOUNT_END_REASONS = [
  'schedule',
  'manual',
  'budget_exhausted',
  'redemption_limit_reached',
] as const;
export type DiscountEndReason = (typeof DISCOUNT_END_REASONS)[number];
export const REWARD_TYPES = [
  'item_discount',
  'subtotal_discount',
  'shipping_discount',
  'gift',
] as const;
export type RewardType = (typeof REWARD_TYPES)[number];
export const REWARD_VALUE_TYPES = ['percentage', 'fixed', 'fixed_price'] as const;
export type RewardValueType = (typeof REWARD_VALUE_TYPES)[number];
export const REDEMPTION_STATUSES = ['reserved', 'redeemed', 'released'] as const;
export const RELEASE_REASONS = [
  'checkout_expired',
  'discount_removed',
  'order_cancelled',
  'order_expired',
  'payment_failed',
  'manual',
  'draft_deleted',
] as const;
export const VOUCHER_TYPES = [
  'entire_order',
  'specific_items',
  'shipping',
  'free_gift',
  'promotion',
] as const;
export type VoucherType = (typeof VOUCHER_TYPES)[number];

/** F13 §5.1 `promotion`: an automatic discount definition. Conditions and rewards live in rules. */
export const promotion = pgTable(
  'promotion',
  {
    ...standardColumns(),
    environment_id: environmentId().references(() => environment.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    description: jsonb('description').$type<Record<string, unknown>>(),
    storefront_label: text('storefront_label'),
    near_miss_template: text('near_miss_template'),
    type: text('type').$type<PromotionType>().notNull(),
    template_key: text('template_key'),
    status: text('status').$type<DiscountStatus>().notNull().default('draft'),
    end_reason: text('end_reason').$type<DiscountEndReason>(),
    starts_at: timestamptz('starts_at'),
    ends_at: timestamptz('ends_at'),
    started_at: timestamptz('started_at'),
    ended_at: timestamptz('ended_at'),
    archived_at: timestamptz('archived_at'),
    priority: integer('priority').notNull().default(0),
    is_code_gated: boolean('is_code_gated').notNull().default(false),
    is_exclusive: boolean('is_exclusive').notNull().default(false),
    combines_with_catalogue: boolean('combines_with_catalogue').notNull().default(true),
    combines_with_line: boolean('combines_with_line').notNull().default(true),
    combines_with_order: boolean('combines_with_order').notNull().default(true),
    combines_with_voucher: boolean('combines_with_voucher').notNull().default(true),
    combines_with_shipping: boolean('combines_with_shipping').notNull().default(true),
    eligible_customer_group_ids: uuid('eligible_customer_group_ids')
      .array()
      .notNull()
      .default(sql`'{}'::uuid[]`),
    excluded_customer_group_ids: uuid('excluded_customer_group_ids')
      .array()
      .notNull()
      .default(sql`'{}'::uuid[]`),
    eligible_segment_ids: uuid('eligible_segment_ids')
      .array()
      .notNull()
      .default(sql`'{}'::uuid[]`),
    eligible_loyalty_tier_ids: uuid('eligible_loyalty_tier_ids')
      .array()
      .notNull()
      .default(sql`'{}'::uuid[]`),
    first_order_only: boolean('first_order_only').notNull().default(false),
    requires_login: boolean('requires_login').notNull().default(false),
    max_redemptions: integer('max_redemptions'),
    max_redemptions_per_customer: integer('max_redemptions_per_customer'),
    max_applications_per_order: integer('max_applications_per_order'),
    budget_amounts: jsonb('budget_amounts').$type<Record<string, string>>().notNull().default({}),
    budget_overflow: text('budget_overflow').$type<'cap' | 'skip'>().notNull().default('cap'),
    redemption_count: integer('redemption_count').notNull().default(0),
    discount_totals: jsonb('discount_totals').$type<Record<string, string>>().notNull().default({}),
    exclude_discounted_items: boolean('exclude_discounted_items').notNull().default(false),
    exclude_price_list_items: boolean('exclude_price_list_items').notNull().default(true),
    exclude_predicate: jsonb('exclude_predicate').$type<Record<string, unknown>>(),
    show_on_storefront: boolean('show_on_storefront').notNull().default(true),
    near_miss_enabled: boolean('near_miss_enabled').notNull().default(true),
    external_reference: text('external_reference'),
  },
  (t) => [
    tenantIsolation('environment'),
    check('promotion_name_length', sql`char_length(${t.name}) BETWEEN 1 AND 250`),
    check('promotion_label_length', sql`char_length(${t.storefront_label}) <= 60`),
    check('promotion_near_miss_length', sql`char_length(${t.near_miss_template}) <= 200`),
    check('promotion_type_valid', inList('type', PROMOTION_TYPES)),
    check('promotion_status_valid', inList('status', DISCOUNT_STATUSES)),
    check(
      'promotion_end_reason_valid',
      sql`${t.end_reason} IS NULL OR ${inList('end_reason', DISCOUNT_END_REASONS)}`,
    ),
    check(
      'promotion_window',
      sql`${t.ends_at} IS NULL OR ${t.starts_at} IS NULL OR ${t.ends_at} > ${t.starts_at}`,
    ),
    check('promotion_priority_range', sql`${t.priority} BETWEEN 0 AND 1000`),
    check('promotion_overflow_valid', sql`${t.budget_overflow} IN ('cap','skip')`),
    check(
      'promotion_limits_positive',
      sql`coalesce(${t.max_redemptions}, 1) >= 1 AND coalesce(${t.max_redemptions_per_customer}, 1) >= 1 AND coalesce(${t.max_applications_per_order}, 1) >= 1`,
    ),
    check('promotion_redemption_count', sql`${t.redemption_count} >= 0`),
    check(
      'promotion_group_arrays_limit',
      sql`cardinality(${t.eligible_customer_group_ids}) <= 50 AND cardinality(${t.excluded_customer_group_ids}) <= 50 AND cardinality(${t.eligible_segment_ids}) <= 20 AND cardinality(${t.eligible_loyalty_tier_ids}) <= 20`,
    ),
    index('ix_promotion_status_start').on(t.environment_id, t.status, t.starts_at),
    index('ix_promotion_status_end').on(t.environment_id, t.status, t.ends_at),
    index('ix_promotion_type_status').on(t.environment_id, t.type, t.status),
    uniqueIndex('ux_promotion_extref')
      .on(t.environment_id, t.external_reference)
      .where(sql`${t.external_reference} IS NOT NULL`),
    index('ix_promotion_groups').using('gin', t.environment_id, t.eligible_customer_group_ids),
    index('ix_promotion_name_trgm').using('gin', t.environment_id, sql`${t.name} gin_trgm_ops`),
  ],
);
export type PromotionRow = typeof promotion.$inferSelect;

/** F13 §5.2 `promotion_translation`. */
export const promotionTranslation = pgTable(
  'promotion_translation',
  {
    environment_id: environmentId().references(() => environment.id, { onDelete: 'cascade' }),
    promotion_id: uuid('promotion_id')
      .notNull()
      .references(() => promotion.id, { onDelete: 'cascade' }),
    locale: text('locale').notNull(),
    name: text('name'),
    description: jsonb('description').$type<Record<string, unknown>>(),
    storefront_label: text('storefront_label'),
    near_miss_template: text('near_miss_template'),
    group_labels: jsonb('group_labels').$type<Record<string, string>>().notNull().default({}),
    translated_by: text('translated_by').$type<'human' | 'machine'>().notNull().default('human'),
    status: text('status').$type<'draft' | 'published'>().notNull().default('published'),
    source_hash: text('source_hash').notNull(),
    updated_at: timestamptz('updated_at').notNull().defaultNow(),
  },
  (t) => [
    tenantIsolation('environment'),
    primaryKey({ columns: [t.promotion_id, t.locale] }),
    check('promotion_translation_name_length', sql`char_length(${t.name}) <= 250`),
    check('promotion_translation_label_length', sql`char_length(${t.storefront_label}) <= 60`),
    index('ix_promotion_translation_locale').on(t.environment_id, t.locale),
  ],
);
export type PromotionTranslationRow = typeof promotionTranslation.$inferSelect;

/** F13 §5.3 `promotion_rule`: conditions and reward. */
export const promotionRule = pgTable(
  'promotion_rule',
  {
    ...standardColumns(),
    environment_id: environmentId().references(() => environment.id, { onDelete: 'cascade' }),
    promotion_id: uuid('promotion_id')
      .notNull()
      .references(() => promotion.id, { onDelete: 'cascade' }),
    name: text('name'),
    sort_order: integer('sort_order').notNull().default(0),
    catalogue_predicate: jsonb('catalogue_predicate').$type<Record<string, unknown>>(),
    order_predicate: jsonb('order_predicate').$type<Record<string, unknown>>(),
    reward_type: text('reward_type').$type<RewardType>().notNull(),
    reward_value_type: text('reward_value_type').$type<RewardValueType>(),
    reward_value: money('reward_value'),
    tier_basis: text('tier_basis').$type<'quantity' | 'subtotal'>(),
    tier_mode: text('tier_mode').$type<'all_units' | 'incremental'>().default('all_units'),
    bundle_reward_mode: text('bundle_reward_mode').$type<
      'per_item' | 'fixed_off_instance' | 'fixed_instance_price'
    >(),
    repeat: boolean('repeat').notNull().default(true),
    unit_selection: text('unit_selection')
      .$type<'most_expensive_first' | 'cheapest_first'>()
      .notNull()
      .default('most_expensive_first'),
    reward_unit_selection: text('reward_unit_selection')
      .$type<'cheapest_first' | 'most_expensive_first'>()
      .notNull()
      .default('cheapest_first'),
    gift_variant_ids: uuid('gift_variant_ids')
      .array()
      .notNull()
      .default(sql`'{}'::uuid[]`),
    gift_quantity: integer('gift_quantity').notNull().default(1),
    gift_selection: text('gift_selection')
      .$type<'first_available' | 'customer_choice'>()
      .notNull()
      .default('first_available'),
    shipping_method_ids: uuid('shipping_method_ids')
      .array()
      .notNull()
      .default(sql`'{}'::uuid[]`),
    shipping_country_codes: char('shipping_country_codes', { length: 2 })
      .array()
      .notNull()
      .default(sql`'{}'::char(2)[]`),
  },
  (t) => [
    tenantIsolation('environment'),
    check('promotion_rule_name_length', sql`char_length(${t.name}) <= 120`),
    check('promotion_rule_reward_type', inList('reward_type', REWARD_TYPES)),
    check(
      'promotion_rule_reward_value_type',
      sql`${t.reward_value_type} IS NULL OR ${inList('reward_value_type', REWARD_VALUE_TYPES)}`,
    ),
    check(
      'promotion_rule_gift_value_null',
      sql`(${t.reward_type} = 'gift') = (${t.reward_value_type} IS NULL)`,
    ),
    check(
      'promotion_rule_percentage_range',
      sql`${t.reward_value} IS NULL OR (${t.reward_value} > 0 AND ${t.reward_value} <= 100)`,
    ),
    check(
      'promotion_rule_tier_basis',
      sql`${t.tier_basis} IS NULL OR ${t.tier_basis} IN ('quantity','subtotal')`,
    ),
    check(
      'promotion_rule_tier_mode',
      sql`${t.tier_mode} IS NULL OR ${t.tier_mode} IN ('all_units','incremental')`,
    ),
    check(
      'promotion_rule_bundle_mode',
      sql`${t.bundle_reward_mode} IS NULL OR ${t.bundle_reward_mode} IN ('per_item','fixed_off_instance','fixed_instance_price')`,
    ),
    check(
      'promotion_rule_selection',
      sql`${t.unit_selection} IN ('most_expensive_first','cheapest_first') AND ${t.reward_unit_selection} IN ('most_expensive_first','cheapest_first')`,
    ),
    check('promotion_rule_gift_quantity', sql`${t.gift_quantity} BETWEEN 1 AND 10`),
    check(
      'promotion_rule_gift_selection',
      sql`${t.gift_selection} IN ('first_available','customer_choice')`,
    ),
    check('promotion_rule_gift_variants_limit', sql`cardinality(${t.gift_variant_ids}) <= 10`),
    index('ix_promotion_rule_order').on(t.environment_id, t.promotion_id, t.sort_order),
  ],
);
export type PromotionRuleRow = typeof promotionRule.$inferSelect;

/** F13 §5.4 `promotion_rule_channel`: a rule applies in a channel iff a row exists. */
export const promotionRuleChannel = pgTable(
  'promotion_rule_channel',
  {
    environment_id: environmentId().references(() => environment.id, { onDelete: 'cascade' }),
    promotion_rule_id: uuid('promotion_rule_id')
      .notNull()
      .references(() => promotionRule.id, { onDelete: 'cascade' }),
    channel_id: uuid('channel_id')
      .notNull()
      .references(() => channel.id),
    currency: char('currency', { length: 3 }).notNull(),
    reward_value: money('reward_value'),
    max_discount_amount: money('max_discount_amount'),
    tiers: jsonb('tiers').$type<Record<string, unknown>[]>(),
    bundle_price_amount: money('bundle_price_amount'),
    created_at: timestamptz('created_at').notNull().defaultNow(),
    updated_at: timestamptz('updated_at').notNull().defaultNow(),
  },
  (t) => [
    tenantIsolation('environment'),
    primaryKey({ columns: [t.promotion_rule_id, t.channel_id] }),
    check(
      'promotion_rule_channel_cap',
      sql`${t.max_discount_amount} IS NULL OR ${t.max_discount_amount} > 0`,
    ),
    check(
      'promotion_rule_channel_bundle',
      sql`${t.bundle_price_amount} IS NULL OR ${t.bundle_price_amount} > 0`,
    ),
    check('promotion_rule_channel_value', sql`${t.reward_value} IS NULL OR ${t.reward_value} >= 0`),
    check(
      'promotion_rule_channel_tiers',
      sql`${t.tiers} IS NULL OR (jsonb_typeof(${t.tiers}) = 'array' AND jsonb_array_length(${t.tiers}) BETWEEN 1 AND 10)`,
    ),
    index('ix_promotion_rule_channel').on(t.environment_id, t.channel_id),
  ],
);
export type PromotionRuleChannelRow = typeof promotionRuleChannel.$inferSelect;

/** F13 §5.5 `promotion_bundle_group` (nested id prefix `bgr`, §17). */
export const promotionBundleGroup = pgTable(
  'promotion_bundle_group',
  {
    id: uuid('id').primaryKey().$defaultFn(newId),
    environment_id: environmentId().references(() => environment.id, { onDelete: 'cascade' }),
    promotion_rule_id: uuid('promotion_rule_id')
      .notNull()
      .references(() => promotionRule.id, { onDelete: 'cascade' }),
    label: text('label').notNull(),
    role: text('role').$type<'qualifier' | 'reward' | 'both'>().notNull().default('both'),
    selector: jsonb('selector').$type<Record<string, unknown>>().notNull(),
    quantity: integer('quantity').notNull().default(1),
    reward_value_override: numeric('reward_value_override', { precision: 7, scale: 4 }),
    sort_order: integer('sort_order').notNull().default(0),
    created_at: timestamptz('created_at').notNull().defaultNow(),
    updated_at: timestamptz('updated_at').notNull().defaultNow(),
  },
  (t) => [
    tenantIsolation('environment'),
    check('promotion_bundle_group_label', sql`char_length(${t.label}) BETWEEN 1 AND 80`),
    check('promotion_bundle_group_role', sql`${t.role} IN ('qualifier','reward','both')`),
    check('promotion_bundle_group_quantity', sql`${t.quantity} BETWEEN 1 AND 100`),
    check(
      'promotion_bundle_group_override',
      sql`${t.reward_value_override} IS NULL OR (${t.reward_value_override} > 0 AND ${t.reward_value_override} <= 100)`,
    ),
    index('ix_promotion_bundle_group_order').on(
      t.environment_id,
      t.promotion_rule_id,
      t.sort_order,
    ),
  ],
);
export type PromotionBundleGroupRow = typeof promotionBundleGroup.$inferSelect;

/** F13 §5.6 `promotion_rule_variant` (NEW): variants matching a rule's selector (F13.4 fills it). */
export const promotionRuleVariant = pgTable(
  'promotion_rule_variant',
  {
    environment_id: environmentId().references(() => environment.id, { onDelete: 'cascade' }),
    promotion_rule_id: uuid('promotion_rule_id')
      .notNull()
      .references(() => promotionRule.id, { onDelete: 'cascade' }),
    bundle_group_id: uuid('bundle_group_id').references(() => promotionBundleGroup.id, {
      onDelete: 'cascade',
    }),
    variant_id: uuid('variant_id')
      .notNull()
      .references(() => productVariant.id, { onDelete: 'cascade' }),
    product_id: uuid('product_id')
      .notNull()
      .references(() => product.id, { onDelete: 'cascade' }),
    promotion_id: uuid('promotion_id')
      .notNull()
      .references(() => promotion.id, { onDelete: 'cascade' }),
    is_excluded: boolean('is_excluded').notNull().default(false),
    matched_at: timestamptz('matched_at').notNull().defaultNow(),
  },
  (t) => [
    tenantIsolation('environment'),
    uniqueIndex('ux_promotion_rule_variant').on(
      t.environment_id,
      t.promotion_rule_id,
      sql`coalesce(${t.bundle_group_id}, '00000000-0000-0000-0000-000000000000'::uuid)`,
      t.variant_id,
    ),
    index('ix_promotion_rule_variant_variant').on(t.environment_id, t.variant_id),
    index('ix_promotion_rule_variant_product').on(t.environment_id, t.product_id),
    index('ix_promotion_rule_variant_promotion').on(t.environment_id, t.promotion_id),
  ],
);

/** F13 §5.7 `promotion_redemption` (NEW). */
export const promotionRedemption = pgTable(
  'promotion_redemption',
  {
    id: uuid('id').primaryKey().$defaultFn(newId),
    environment_id: environmentId().references(() => environment.id, { onDelete: 'cascade' }),
    promotion_id: uuid('promotion_id')
      .notNull()
      .references(() => promotion.id),
    promotion_rule_id: uuid('promotion_rule_id').references(() => promotionRule.id, {
      onDelete: 'set null',
    }),
    channel_id: uuid('channel_id')
      .notNull()
      .references(() => channel.id),
    currency: char('currency', { length: 3 }).notNull(),
    checkout_id: uuid('checkout_id'),
    order_id: uuid('order_id'),
    customer_id: uuid('customer_id').references(() => customer.id, { onDelete: 'set null' }),
    customer_email: citext('customer_email'),
    discount_amount: money('discount_amount').notNull(),
    application_count: integer('application_count').notNull().default(1),
    status: text('status')
      .$type<'reserved' | 'redeemed' | 'released'>()
      .notNull()
      .default('reserved'),
    reserved_until: timestamptz('reserved_until'),
    redeemed_at: timestamptz('redeemed_at'),
    released_at: timestamptz('released_at'),
    release_reason: text('release_reason'),
    created_at: timestamptz('created_at').notNull().defaultNow(),
  },
  (t) => [
    tenantIsolation('environment'),
    check('promotion_redemption_amount', sql`${t.discount_amount} >= 0`),
    check('promotion_redemption_count', sql`${t.application_count} >= 1`),
    check('promotion_redemption_status', inList('status', REDEMPTION_STATUSES)),
    check(
      'promotion_redemption_reason',
      sql`${t.release_reason} IS NULL OR ${inList('release_reason', RELEASE_REASONS)}`,
    ),
    index('ix_promotion_redemption_status').on(t.environment_id, t.promotion_id, t.status),
    index('ix_promotion_redemption_customer')
      .on(t.environment_id, t.promotion_id, t.customer_id)
      .where(sql`${t.status} <> 'released'`),
    index('ix_promotion_redemption_email')
      .on(t.environment_id, t.promotion_id, t.customer_email)
      .where(sql`${t.status} <> 'released'`),
    index('ix_promotion_redemption_checkout').on(t.environment_id, t.checkout_id),
    index('ix_promotion_redemption_order').on(t.environment_id, t.order_id),
    uniqueIndex('ux_promotion_redemption_reserved')
      .on(t.environment_id, t.promotion_id, t.checkout_id)
      .where(sql`${t.status} = 'reserved'`),
  ],
);
export type PromotionRedemptionRow = typeof promotionRedemption.$inferSelect;

/** F13 §5.8 `voucher`: a code-based discount definition. */
export const voucher = pgTable(
  'voucher',
  {
    ...standardColumns(),
    environment_id: environmentId().references(() => environment.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    description: jsonb('description').$type<Record<string, unknown>>(),
    type: text('type').$type<VoucherType>().notNull(),
    status: text('status').$type<DiscountStatus>().notNull().default('draft'),
    end_reason: text('end_reason').$type<DiscountEndReason>(),
    starts_at: timestamptz('starts_at'),
    ends_at: timestamptz('ends_at'),
    started_at: timestamptz('started_at'),
    ended_at: timestamptz('ended_at'),
    archived_at: timestamptz('archived_at'),
    source: text('source')
      .$type<'manual' | 'automation' | 'loyalty' | 'referral' | 'api' | 'import'>()
      .notNull()
      .default('manual'),
    code_mode: text('code_mode').$type<'shared' | 'unique'>().notNull().default('shared'),
    reward_value_type: text('reward_value_type').$type<RewardValueType>(),
    reward_value: money('reward_value'),
    item_application: text('item_application')
      .$type<'each_unit' | 'eligible_subtotal' | 'cheapest_unit'>()
      .notNull()
      .default('eligible_subtotal'),
    max_discounted_units: integer('max_discounted_units'),
    applicability_predicate: jsonb('applicability_predicate').$type<Record<string, unknown>>(),
    gift_variant_ids: uuid('gift_variant_ids')
      .array()
      .notNull()
      .default(sql`'{}'::uuid[]`),
    gift_quantity: integer('gift_quantity').notNull().default(1),
    promotion_id: uuid('promotion_id').references(() => promotion.id),
    shipping_country_codes: char('shipping_country_codes', { length: 2 })
      .array()
      .notNull()
      .default(sql`'{}'::char(2)[]`),
    shipping_method_ids: uuid('shipping_method_ids')
      .array()
      .notNull()
      .default(sql`'{}'::uuid[]`),
    usage_limit: integer('usage_limit'),
    usage_count: integer('usage_count').notNull().default(0),
    default_code_max_uses: integer('default_code_max_uses'),
    max_uses_per_customer: integer('max_uses_per_customer'),
    new_customers_only: boolean('new_customers_only').notNull().default(false),
    staff_only: boolean('staff_only').notNull().default(false),
    requires_login: boolean('requires_login').notNull().default(false),
    min_quantity: integer('min_quantity'),
    eligible_customer_group_ids: uuid('eligible_customer_group_ids')
      .array()
      .notNull()
      .default(sql`'{}'::uuid[]`),
    excluded_customer_group_ids: uuid('excluded_customer_group_ids')
      .array()
      .notNull()
      .default(sql`'{}'::uuid[]`),
    eligible_segment_ids: uuid('eligible_segment_ids')
      .array()
      .notNull()
      .default(sql`'{}'::uuid[]`),
    eligible_loyalty_tier_ids: uuid('eligible_loyalty_tier_ids')
      .array()
      .notNull()
      .default(sql`'{}'::uuid[]`),
    combines_with_catalogue: boolean('combines_with_catalogue').notNull().default(true),
    combines_with_line: boolean('combines_with_line').notNull().default(true),
    combines_with_order_promotions: boolean('combines_with_order_promotions')
      .notNull()
      .default(true),
    combines_with_other_vouchers: boolean('combines_with_other_vouchers').notNull().default(false),
    combines_with_shipping: boolean('combines_with_shipping').notNull().default(true),
    exclude_discounted_items: boolean('exclude_discounted_items').notNull().default(false),
    exclude_price_list_items: boolean('exclude_price_list_items').notNull().default(true),
    budget_amounts: jsonb('budget_amounts').$type<Record<string, string>>().notNull().default({}),
    budget_overflow: text('budget_overflow').$type<'cap' | 'skip'>().notNull().default('cap'),
    discount_totals: jsonb('discount_totals').$type<Record<string, string>>().notNull().default({}),
    priority: integer('priority').notNull().default(0),
    personal_code_settings: jsonb('personal_code_settings').$type<Record<string, unknown>>(),
    show_in_customer_wallet: boolean('show_in_customer_wallet').notNull().default(true),
    external_reference: text('external_reference'),
  },
  (t) => [
    tenantIsolation('environment'),
    check('voucher_name_length', sql`char_length(${t.name}) BETWEEN 1 AND 250`),
    check('voucher_type_valid', inList('type', VOUCHER_TYPES)),
    check('voucher_status_valid', inList('status', DISCOUNT_STATUSES)),
    check(
      'voucher_end_reason_valid',
      sql`${t.end_reason} IS NULL OR ${inList('end_reason', DISCOUNT_END_REASONS)}`,
    ),
    check(
      'voucher_window',
      sql`${t.ends_at} IS NULL OR ${t.starts_at} IS NULL OR ${t.ends_at} > ${t.starts_at}`,
    ),
    check(
      'voucher_source_valid',
      inList('source', ['manual', 'automation', 'loyalty', 'referral', 'api', 'import']),
    ),
    check('voucher_code_mode', sql`${t.code_mode} IN ('shared','unique')`),
    check(
      'voucher_item_application',
      sql`${t.item_application} IN ('each_unit','eligible_subtotal','cheapest_unit')`,
    ),
    check('voucher_priority_range', sql`${t.priority} BETWEEN 0 AND 1000`),
    check('voucher_overflow_valid', sql`${t.budget_overflow} IN ('cap','skip')`),
    check(
      'voucher_promotion_link',
      sql`(${t.type} = 'promotion') = (${t.promotion_id} IS NOT NULL)`,
    ),
    check('voucher_usage_count', sql`${t.usage_count} >= 0`),
    check('voucher_gift_quantity', sql`${t.gift_quantity} BETWEEN 1 AND 10`),
    check(
      'voucher_limits_positive',
      sql`coalesce(${t.usage_limit}, 1) >= 1 AND coalesce(${t.default_code_max_uses}, 1) >= 1 AND coalesce(${t.max_uses_per_customer}, 1) >= 1 AND coalesce(${t.min_quantity}, 1) >= 1 AND coalesce(${t.max_discounted_units}, 1) >= 1`,
    ),
    index('ix_voucher_status_end').on(t.environment_id, t.status, t.ends_at),
    index('ix_voucher_type').on(t.environment_id, t.type),
    index('ix_voucher_promotion').on(t.environment_id, t.promotion_id),
    uniqueIndex('ux_voucher_extref')
      .on(t.environment_id, t.external_reference)
      .where(sql`${t.external_reference} IS NOT NULL`),
    index('ix_voucher_name_trgm').using('gin', t.environment_id, sql`${t.name} gin_trgm_ops`),
  ],
);
export type VoucherRow = typeof voucher.$inferSelect;

/** F13 §5.13 `discount_code_batch` (NEW, prefix `dcb`). */
export const discountCodeBatch = pgTable(
  'discount_code_batch',
  {
    ...standardColumns(),
    environment_id: environmentId().references(() => environment.id, { onDelete: 'cascade' }),
    target: text('target').$type<'voucher_code' | 'gift_card'>().notNull(),
    kind: text('kind').$type<'generate' | 'import'>().notNull(),
    voucher_id: uuid('voucher_id').references(() => voucher.id, { onDelete: 'cascade' }),
    status: text('status')
      .$type<'pending' | 'running' | 'completed' | 'failed' | 'cancelled'>()
      .notNull()
      .default('pending'),
    params: jsonb('params').$type<Record<string, unknown>>().notNull(),
    source_asset_id: uuid('source_asset_id').references(() => asset.id),
    requested_count: integer('requested_count').notNull(),
    created_count: integer('created_count').notNull().default(0),
    skipped_count: integer('skipped_count').notNull().default(0),
    error_report_asset_id: uuid('error_report_asset_id').references(() => asset.id),
    /** Rejected rows `{ row, code, error }` (first 1 000) until the F23 error file exists. */
    error_rows: jsonb('error_rows')
      .$type<{ row: number; code: string; error: string }[]>()
      .notNull()
      .default([]),
    started_at: timestamptz('started_at'),
    completed_at: timestamptz('completed_at'),
    error: text('error'),
  },
  (t) => [
    tenantIsolation('environment'),
    check('discount_code_batch_target', sql`${t.target} IN ('voucher_code','gift_card')`),
    check('discount_code_batch_kind', sql`${t.kind} IN ('generate','import')`),
    check(
      'discount_code_batch_status',
      sql`${t.status} IN ('pending','running','completed','failed','cancelled')`,
    ),
    check(
      'discount_code_batch_voucher',
      sql`(${t.target} = 'voucher_code') = (${t.voucher_id} IS NOT NULL)`,
    ),
    check('discount_code_batch_requested', sql`${t.requested_count} BETWEEN 1 AND 1000000`),
    index('ix_discount_code_batch_voucher').on(t.environment_id, t.voucher_id, t.created_at.desc()),
    index('ix_discount_code_batch_status').on(t.environment_id, t.target, t.status),
  ],
);
export type DiscountCodeBatchRow = typeof discountCodeBatch.$inferSelect;

/** F13 §5.9 `voucher_code`: redeemable codes, unique per environment across vouchers. */
export const voucherCode = pgTable(
  'voucher_code',
  {
    id: uuid('id').primaryKey().$defaultFn(newId),
    environment_id: environmentId().references(() => environment.id, { onDelete: 'cascade' }),
    voucher_id: uuid('voucher_id')
      .notNull()
      .references(() => voucher.id, { onDelete: 'cascade' }),
    code: citext('code').notNull(),
    is_active: boolean('is_active').notNull().default(true),
    max_uses: integer('max_uses'),
    use_count: integer('use_count').notNull().default(0),
    assigned_customer_id: uuid('assigned_customer_id').references(() => customer.id, {
      onDelete: 'set null',
    }),
    assigned_email: citext('assigned_email'),
    issued_source: text('issued_source')
      .$type<'manual' | 'generated' | 'imported' | 'api' | 'automation' | 'loyalty' | 'referral'>()
      .notNull()
      .default('manual'),
    issued_by_type: text('issued_by_type').$type<ActorType>(),
    issued_by_id: uuid('issued_by_id'),
    issue_reference: text('issue_reference'),
    batch_id: uuid('batch_id').references(() => discountCodeBatch.id, { onDelete: 'set null' }),
    starts_at: timestamptz('starts_at'),
    expires_at: timestamptz('expires_at'),
    first_used_at: timestamptz('first_used_at'),
    last_used_at: timestamptz('last_used_at'),
    deactivated_at: timestamptz('deactivated_at'),
    created_at: timestamptz('created_at').notNull().defaultNow(),
    updated_at: timestamptz('updated_at').notNull().defaultNow(),
    metadata: jsonb('metadata').$type<Record<string, unknown>>().notNull().default({}),
  },
  (t) => [
    tenantIsolation('environment'),
    check(
      'voucher_code_format',
      sql`char_length(${t.code}::text) BETWEEN 4 AND 64 AND ${t.code}::text ~ '^[A-Za-z0-9_-]+$'`,
    ),
    check('voucher_code_max_uses', sql`${t.max_uses} IS NULL OR ${t.max_uses} >= 1`),
    check('voucher_code_use_count', sql`${t.use_count} >= 0`),
    check(
      'voucher_code_source',
      inList('issued_source', [
        'manual',
        'generated',
        'imported',
        'api',
        'automation',
        'loyalty',
        'referral',
      ]),
    ),
    check('voucher_code_issue_reference', sql`char_length(${t.issue_reference}) <= 128`),
    uniqueIndex('ux_voucher_code').on(t.environment_id, sql`upper(${t.code}::text)`),
    uniqueIndex('ux_voucher_code_issue_ref')
      .on(t.environment_id, t.voucher_id, t.issue_reference)
      .where(sql`${t.issue_reference} IS NOT NULL`),
    index('ix_voucher_code_voucher').on(t.environment_id, t.voucher_id, t.is_active),
    index('ix_voucher_code_customer').on(t.environment_id, t.assigned_customer_id),
    index('ix_voucher_code_email').on(t.environment_id, t.assigned_email),
    index('ix_voucher_code_batch').on(t.environment_id, t.batch_id),
  ],
);
export type VoucherCodeRow = typeof voucherCode.$inferSelect;

/** F13 §5.10 `voucher_channel_listing`: usable in a channel iff a row exists. */
export const voucherChannelListing = pgTable(
  'voucher_channel_listing',
  {
    environment_id: environmentId().references(() => environment.id, { onDelete: 'cascade' }),
    voucher_id: uuid('voucher_id')
      .notNull()
      .references(() => voucher.id, { onDelete: 'cascade' }),
    channel_id: uuid('channel_id')
      .notNull()
      .references(() => channel.id),
    currency: char('currency', { length: 3 }).notNull(),
    reward_value: money('reward_value'),
    max_discount_amount: money('max_discount_amount'),
    min_spent_amount: money('min_spent_amount'),
    created_at: timestamptz('created_at').notNull().defaultNow(),
    updated_at: timestamptz('updated_at').notNull().defaultNow(),
  },
  (t) => [
    tenantIsolation('environment'),
    primaryKey({ columns: [t.voucher_id, t.channel_id] }),
    check(
      'voucher_channel_listing_cap',
      sql`${t.max_discount_amount} IS NULL OR ${t.max_discount_amount} > 0`,
    ),
    check(
      'voucher_channel_listing_min',
      sql`${t.min_spent_amount} IS NULL OR ${t.min_spent_amount} >= 0`,
    ),
    index('ix_voucher_channel_listing_channel').on(t.environment_id, t.channel_id),
  ],
);

/** F13 §5.11 `voucher_applicability`: include/exclude catalogue entities (max 5 000 per voucher). */
export const voucherApplicability = pgTable(
  'voucher_applicability',
  {
    id: uuid('id').primaryKey().$defaultFn(newId),
    environment_id: environmentId().references(() => environment.id, { onDelete: 'cascade' }),
    voucher_id: uuid('voucher_id')
      .notNull()
      .references(() => voucher.id, { onDelete: 'cascade' }),
    mode: text('mode').$type<'include' | 'exclude'>().notNull().default('include'),
    entity_type: text('entity_type')
      .$type<'product' | 'variant' | 'category' | 'collection' | 'brand' | 'product_type' | 'tag'>()
      .notNull(),
    entity_id: uuid('entity_id').notNull(),
    include_descendants: boolean('include_descendants').notNull().default(true),
    created_at: timestamptz('created_at').notNull().defaultNow(),
  },
  (t) => [
    tenantIsolation('environment'),
    check('voucher_applicability_mode', sql`${t.mode} IN ('include','exclude')`),
    check(
      'voucher_applicability_entity',
      sql`${t.entity_type} IN ('product','variant','category','collection','brand','product_type','tag')`,
    ),
    uniqueIndex('ux_voucher_applicability').on(
      t.environment_id,
      t.voucher_id,
      t.mode,
      t.entity_type,
      t.entity_id,
    ),
    index('ix_voucher_applicability_entity').on(t.environment_id, t.entity_type, t.entity_id),
  ],
);

/** F13 §5.12 `voucher_redemption`. */
export const voucherRedemption = pgTable(
  'voucher_redemption',
  {
    id: uuid('id').primaryKey().$defaultFn(newId),
    environment_id: environmentId().references(() => environment.id, { onDelete: 'cascade' }),
    voucher_id: uuid('voucher_id')
      .notNull()
      .references(() => voucher.id),
    voucher_code_id: uuid('voucher_code_id')
      .notNull()
      .references(() => voucherCode.id),
    code: text('code').notNull(),
    channel_id: uuid('channel_id')
      .notNull()
      .references(() => channel.id),
    currency: char('currency', { length: 3 }).notNull(),
    checkout_id: uuid('checkout_id'),
    order_id: uuid('order_id'),
    customer_id: uuid('customer_id').references(() => customer.id, { onDelete: 'set null' }),
    customer_email: citext('customer_email'),
    discount_amount: money('discount_amount').notNull().default('0'),
    status: text('status')
      .$type<'reserved' | 'redeemed' | 'released'>()
      .notNull()
      .default('reserved'),
    reserved_until: timestamptz('reserved_until'),
    redeemed_at: timestamptz('redeemed_at'),
    released_at: timestamptz('released_at'),
    release_reason: text('release_reason'),
    is_draft_order: boolean('is_draft_order').notNull().default(false),
    created_at: timestamptz('created_at').notNull().defaultNow(),
  },
  (t) => [
    tenantIsolation('environment'),
    check('voucher_redemption_amount', sql`${t.discount_amount} >= 0`),
    check('voucher_redemption_status', inList('status', REDEMPTION_STATUSES)),
    check(
      'voucher_redemption_reason',
      sql`${t.release_reason} IS NULL OR ${inList('release_reason', RELEASE_REASONS)}`,
    ),
    index('ix_voucher_redemption_voucher').on(t.environment_id, t.voucher_id, t.status),
    index('ix_voucher_redemption_code').on(t.environment_id, t.voucher_code_id, t.status),
    index('ix_voucher_redemption_customer')
      .on(t.environment_id, t.voucher_id, t.customer_id)
      .where(sql`${t.status} <> 'released'`),
    index('ix_voucher_redemption_email')
      .on(t.environment_id, t.voucher_id, t.customer_email)
      .where(sql`${t.status} <> 'released'`),
    index('ix_voucher_redemption_order').on(t.environment_id, t.order_id),
    uniqueIndex('ux_voucher_redemption_reserved')
      .on(t.environment_id, t.voucher_code_id, t.checkout_id)
      .where(sql`${t.status} = 'reserved'`),
  ],
);
export type VoucherRedemptionRow = typeof voucherRedemption.$inferSelect;

export const GIFT_CARD_EVENT_TYPES = [
  'issued',
  'bought',
  'activated',
  'deactivated',
  'balance_adjusted',
  'used_in_order',
  'refunded_in_order',
  'reversed',
  'expiry_updated',
  'expired',
  'tags_updated',
  'sent_to_customer',
  'resent',
  'delivery_failed',
  'note_added',
  'assigned_to_customer',
  'unassigned_from_customer',
  'code_revealed',
  'updated',
] as const;
export type GiftCardEventType = (typeof GIFT_CARD_EVENT_TYPES)[number];
export const GIFT_CARD_SOURCES = [
  'purchase',
  'manual',
  'bulk',
  'automation',
  'refund',
  'return_resolution',
  'loyalty',
  'import',
  'api',
  'replacement',
] as const;

/** F13 §5.14 `gift_card`: stored-value card. The code is only kept hashed and encrypted. */
export const giftCard = pgTable(
  'gift_card',
  {
    ...standardColumns(),
    environment_id: environmentId().references(() => environment.id, { onDelete: 'cascade' }),
    code_hash: bytea('code_hash').notNull(),
    code_ciphertext: bytea('code_ciphertext').notNull(),
    code_last4: char('code_last4', { length: 4 }).notNull(),
    code_prefix: text('code_prefix'),
    pin_hash: text('pin_hash'),
    currency: char('currency', { length: 3 }).notNull(),
    initial_balance_amount: money('initial_balance_amount').notNull(),
    current_balance_amount: money('current_balance_amount').notNull(),
    status: text('status')
      .$type<'pending' | 'active' | 'deactivated' | 'expired'>()
      .notNull()
      .default('active'),
    is_promotional: boolean('is_promotional').notNull().default(false),
    expires_at: timestamptz('expires_at'),
    source: text('source').$type<(typeof GIFT_CARD_SOURCES)[number]>().notNull(),
    source_order_id: uuid('source_order_id'),
    source_order_line_id: uuid('source_order_line_id'),
    source_variant_id: uuid('source_variant_id').references(() => productVariant.id, {
      onDelete: 'set null',
    }),
    bought_in_channel_id: uuid('bought_in_channel_id').references(() => channel.id),
    usable_channel_ids: uuid('usable_channel_ids')
      .array()
      .notNull()
      .default(sql`'{}'::uuid[]`),
    issued_to_customer_id: uuid('issued_to_customer_id').references(() => customer.id, {
      onDelete: 'set null',
    }),
    issued_to_email: citext('issued_to_email'),
    recipient_name: text('recipient_name'),
    recipient_email: citext('recipient_email'),
    sender_name: text('sender_name'),
    personal_message: text('personal_message'),
    send_at: timestamptz('send_at'),
    delivery_status: text('delivery_status')
      .$type<'not_required' | 'pending' | 'scheduled' | 'sent' | 'failed' | 'bounced'>()
      .notNull()
      .default('not_required'),
    last_sent_at: timestamptz('last_sent_at'),
    send_count: integer('send_count').notNull().default(0),
    /**
     * F13.13 `gift_card.expiring`: the smallest reminder day already sent for the expiry in
     * `expiry_reminder_for`; a new expiry starts the reminders again.
     */
    expiry_reminder_days: smallint('expiry_reminder_days'),
    expiry_reminder_for: timestamptz('expiry_reminder_for'),
    /**
     * F13.13 delivery through F19: the message of the latest send (its `message.*` events set
     * `delivery_status`), the attempts of the current send and when the delivery job tries again
     * (F19 not configured or a transient error).
     */
    delivery_message_id: uuid('delivery_message_id'),
    delivery_attempts: smallint('delivery_attempts').notNull().default(0),
    delivery_retry_at: timestamptz('delivery_retry_at'),
    batch_id: uuid('batch_id').references(() => discountCodeBatch.id, { onDelete: 'set null' }),
    activated_at: timestamptz('activated_at'),
    deactivated_at: timestamptz('deactivated_at'),
    deactivation_reason: text('deactivation_reason'),
    last_used_at: timestamptz('last_used_at'),
    failed_attempts: integer('failed_attempts').notNull().default(0),
    locked_until: timestamptz('locked_until'),
    external_reference: text('external_reference'),
  },
  (t) => [
    tenantIsolation('environment'),
    check('gift_card_initial_positive', sql`${t.initial_balance_amount} > 0`),
    check('gift_card_balance_non_negative', sql`${t.current_balance_amount} >= 0`),
    check(
      'gift_card_status_valid',
      sql`${t.status} IN ('pending','active','deactivated','expired')`,
    ),
    check('gift_card_source_valid', inList('source', GIFT_CARD_SOURCES)),
    check(
      'gift_card_delivery_valid',
      sql`${t.delivery_status} IN ('not_required','pending','scheduled','sent','failed','bounced')`,
    ),
    check('gift_card_message_length', sql`char_length(${t.personal_message}) <= 500`),
    check('gift_card_reason_length', sql`char_length(${t.deactivation_reason}) <= 500`),
    uniqueIndex('ux_gift_card_code').on(t.environment_id, t.code_hash),
    index('ix_gift_card_last4').on(t.environment_id, t.code_last4),
    index('ix_gift_card_status_expiry').on(t.environment_id, t.status, t.expires_at),
    index('ix_gift_card_customer').on(t.environment_id, t.issued_to_customer_id),
    index('ix_gift_card_issued_email').on(t.environment_id, t.issued_to_email),
    index('ix_gift_card_recipient').on(t.environment_id, t.recipient_email),
    index('ix_gift_card_order').on(t.environment_id, t.source_order_id),
    index('ix_gift_card_delivery')
      .on(t.environment_id, t.delivery_status, t.send_at)
      .where(sql`${t.delivery_status} = 'scheduled'`),
    index('ix_gift_card_liability').on(t.environment_id, t.currency, t.status),
    index('ix_gift_card_delivery_message')
      .on(t.environment_id, t.delivery_message_id)
      .where(sql`${t.delivery_message_id} IS NOT NULL`),
    uniqueIndex('ux_gift_card_extref')
      .on(t.environment_id, t.external_reference)
      .where(sql`${t.external_reference} IS NOT NULL`),
  ],
);
export type GiftCardRow = typeof giftCard.$inferSelect;

/** F13 §5.15 `gift_card_event`: immutable timeline and balance ledger. */
export const giftCardEvent = pgTable(
  'gift_card_event',
  {
    id: uuid('id').primaryKey().$defaultFn(newId),
    environment_id: environmentId().references(() => environment.id, { onDelete: 'cascade' }),
    gift_card_id: uuid('gift_card_id')
      .notNull()
      .references(() => giftCard.id, { onDelete: 'cascade' }),
    type: text('type').$type<GiftCardEventType>().notNull(),
    balance_delta_amount: money('balance_delta_amount'),
    balance_after_amount: money('balance_after_amount'),
    currency: char('currency', { length: 3 }).notNull(),
    order_id: uuid('order_id'),
    checkout_id: uuid('checkout_id'),
    order_refund_id: uuid('order_refund_id'),
    actor_type: text('actor_type').$type<ActorType>(),
    actor_id: uuid('actor_id'),
    reason: text('reason'),
    note: text('note'),
    data: jsonb('data').$type<Record<string, unknown>>().notNull().default({}),
    idempotency_key: text('idempotency_key'),
    occurred_at: timestamptz('occurred_at').notNull().defaultNow(),
  },
  (t) => [
    tenantIsolation('environment'),
    check('gift_card_event_type_valid', inList('type', GIFT_CARD_EVENT_TYPES)),
    check(
      'gift_card_event_after',
      sql`${t.balance_after_amount} IS NULL OR ${t.balance_after_amount} >= 0`,
    ),
    check('gift_card_event_reason', sql`char_length(${t.reason}) <= 500`),
    check('gift_card_event_note', sql`char_length(${t.note}) <= 2000`),
    uniqueIndex('ux_gift_card_event_idempotency')
      .on(t.environment_id, t.gift_card_id, t.idempotency_key)
      .where(sql`${t.idempotency_key} IS NOT NULL`),
    index('ix_gift_card_event_card').on(t.environment_id, t.gift_card_id, t.occurred_at),
    index('ix_gift_card_event_order').on(t.environment_id, t.order_id),
  ],
);
export type GiftCardEventRow = typeof giftCardEvent.$inferSelect;

/** F13 §5.16 `gift_card_tag` (max 20 per card). */
export const giftCardTag = pgTable(
  'gift_card_tag',
  {
    environment_id: environmentId().references(() => environment.id, { onDelete: 'cascade' }),
    gift_card_id: uuid('gift_card_id')
      .notNull()
      .references(() => giftCard.id, { onDelete: 'cascade' }),
    name: citext('name').notNull(),
    created_at: timestamptz('created_at').notNull().defaultNow(),
  },
  (t) => [
    tenantIsolation('environment'),
    primaryKey({ columns: [t.gift_card_id, t.name] }),
    check('gift_card_tag_length', sql`char_length(${t.name}::text) BETWEEN 1 AND 50`),
    index('ix_gift_card_tag_name').on(t.environment_id, t.name),
  ],
);

/** F13 §5.17 `store_credit_account` (prefix `sca`): one per customer and currency. */
export const storeCreditAccount = pgTable(
  'store_credit_account',
  {
    ...standardColumns(),
    environment_id: environmentId().references(() => environment.id, { onDelete: 'cascade' }),
    customer_id: uuid('customer_id')
      .notNull()
      .references(() => customer.id),
    currency: char('currency', { length: 3 }).notNull(),
    balance_amount: money('balance_amount').notNull().default('0'),
    status: text('status').$type<'active' | 'frozen' | 'closed'>().notNull().default('active'),
    lifetime_credited_amount: money('lifetime_credited_amount').notNull().default('0'),
    lifetime_debited_amount: money('lifetime_debited_amount').notNull().default('0'),
    next_expiry_at: timestamptz('next_expiry_at'),
    last_activity_at: timestamptz('last_activity_at'),
  },
  (t) => [
    tenantIsolation('environment'),
    check('store_credit_account_balance', sql`${t.balance_amount} >= 0`),
    check('store_credit_account_status', sql`${t.status} IN ('active','frozen','closed')`),
    uniqueIndex('ux_store_credit_account').on(t.environment_id, t.customer_id, t.currency),
    index('ix_store_credit_account_status').on(t.environment_id, t.status),
    index('ix_store_credit_account_expiry')
      .on(t.environment_id, t.next_expiry_at)
      .where(sql`${t.balance_amount} > 0`),
  ],
);
export type StoreCreditAccountRow = typeof storeCreditAccount.$inferSelect;

export const STORE_CREDIT_SOURCES = [
  'refund',
  'return_resolution',
  'goodwill',
  'loyalty_conversion',
  'gift_card_conversion',
  'promotion',
  'order_payment',
  'order_cancellation',
  'refund_of_spend',
  'expiry',
  'manual_adjustment',
  'migration',
] as const;

/** F13 §5.18 `store_credit_transaction`: lot-based ledger, immutable except `lot_remaining_amount`. */
export const storeCreditTransaction = pgTable(
  'store_credit_transaction',
  {
    id: uuid('id').primaryKey().$defaultFn(newId),
    environment_id: environmentId().references(() => environment.id, { onDelete: 'cascade' }),
    account_id: uuid('account_id')
      .notNull()
      .references(() => storeCreditAccount.id),
    customer_id: uuid('customer_id')
      .notNull()
      .references(() => customer.id),
    type: text('type').$type<'credit' | 'debit' | 'expiry' | 'reversal' | 'adjustment'>().notNull(),
    source: text('source').$type<(typeof STORE_CREDIT_SOURCES)[number]>().notNull(),
    amount: money('amount').notNull(),
    currency: char('currency', { length: 3 }).notNull(),
    balance_after_amount: money('balance_after_amount').notNull(),
    lot_expires_at: timestamptz('lot_expires_at'),
    lot_remaining_amount: money('lot_remaining_amount'),
    lot_allocations:
      jsonb('lot_allocations').$type<{ credit_transaction_id: string; amount: string }[]>(),
    reverses_transaction_id: uuid('reverses_transaction_id'),
    order_id: uuid('order_id'),
    checkout_id: uuid('checkout_id'),
    order_refund_id: uuid('order_refund_id'),
    order_return_id: uuid('order_return_id'),
    loyalty_redemption_id: uuid('loyalty_redemption_id'),
    gift_card_id: uuid('gift_card_id').references(() => giftCard.id),
    reason_code: text('reason_code'),
    note: text('note'),
    customer_visible_note: text('customer_visible_note'),
    actor_type: text('actor_type').$type<ActorType>(),
    actor_id: uuid('actor_id'),
    idempotency_key: text('idempotency_key'),
    occurred_at: timestamptz('occurred_at').notNull().defaultNow(),
  },
  (t) => [
    tenantIsolation('environment'),
    check(
      'store_credit_transaction_type',
      sql`${t.type} IN ('credit','debit','expiry','reversal','adjustment')`,
    ),
    check('store_credit_transaction_source', inList('source', STORE_CREDIT_SOURCES)),
    check('store_credit_transaction_amount', sql`${t.amount} <> 0`),
    check('store_credit_transaction_balance', sql`${t.balance_after_amount} >= 0`),
    check(
      'store_credit_transaction_lot',
      sql`${t.lot_remaining_amount} IS NULL OR (${t.lot_remaining_amount} >= 0 AND ${t.lot_remaining_amount} <= ${t.amount})`,
    ),
    check(
      'store_credit_transaction_note',
      sql`char_length(${t.note}) <= 1000 AND char_length(${t.customer_visible_note}) <= 200`,
    ),
    check('store_credit_transaction_reason', sql`char_length(${t.reason_code}) <= 64`),
    uniqueIndex('ux_store_credit_transaction_idempotency')
      .on(t.environment_id, t.account_id, t.idempotency_key)
      .where(sql`${t.idempotency_key} IS NOT NULL`),
    index('ix_store_credit_transaction_account').on(t.environment_id, t.account_id, t.occurred_at),
    index('ix_store_credit_transaction_lots')
      .on(t.environment_id, t.account_id, t.lot_expires_at)
      .where(sql`${t.type} = 'credit' AND ${t.lot_remaining_amount} > 0`),
    index('ix_store_credit_transaction_order').on(t.environment_id, t.order_id),
  ],
);
export type StoreCreditTransactionRow = typeof storeCreditTransaction.$inferSelect;

export const DEFAULT_STORE_CREDIT_REASON_CODES = [
  { code: 'late_delivery', label: 'Late delivery' },
  { code: 'damaged_item', label: 'Damaged item' },
  { code: 'service_recovery', label: 'Service recovery' },
  { code: 'price_match', label: 'Price match' },
  { code: 'return_resolution', label: 'Return resolution' },
  { code: 'loyalty_conversion', label: 'Loyalty conversion' },
  { code: 'migration', label: 'Migration' },
  { code: 'other', label: 'Other' },
] as const;

/** F13 §5.19 `discount_settings` (NEW): one row per environment, created on first use. */
export const discountSettings = pgTable(
  'discount_settings',
  {
    environment_id: environmentId()
      .primaryKey()
      .references(() => environment.id, { onDelete: 'cascade' }),
    max_codes_per_checkout: smallint('max_codes_per_checkout').notNull().default(1),
    voucher_reservation_ttl_minutes: smallint('voucher_reservation_ttl_minutes')
      .notNull()
      .default(30),
    release_redemption_on_order_cancel: boolean('release_redemption_on_order_cancel')
      .notNull()
      .default(true),
    keep_inactive_codes_attached: boolean('keep_inactive_codes_attached').notNull().default(true),
    near_miss_max_gap_percent: smallint('near_miss_max_gap_percent').notNull().default(50),
    near_miss_max_hints: smallint('near_miss_max_hints').notNull().default(3),
    exclusive_scenario_limit: smallint('exclusive_scenario_limit').notNull().default(5),
    catalogue_price_cache_enabled: boolean('catalogue_price_cache_enabled').notNull().default(true),
    gift_cards_discountable: boolean('gift_cards_discountable').notNull().default(false),
    gift_card_code_length: smallint('gift_card_code_length').notNull().default(16),
    gift_card_code_prefix: text('gift_card_code_prefix'),
    gift_card_code_group_size: smallint('gift_card_code_group_size').notNull().default(4),
    gift_card_require_pin: boolean('gift_card_require_pin').notNull().default(false),
    gift_card_expiry_type: text('gift_card_expiry_type')
      .$type<'never' | 'period' | 'fixed_date'>()
      .notNull()
      .default('never'),
    gift_card_expiry_period_value: smallint('gift_card_expiry_period_value'),
    gift_card_expiry_period_unit: text('gift_card_expiry_period_unit')
      .$type<'day' | 'week' | 'month' | 'year'>()
      .default('month'),
    gift_card_expiry_fixed_date: date('gift_card_expiry_fixed_date', { mode: 'string' }),
    gift_card_min_expiry_months: smallint('gift_card_min_expiry_months'),
    promotional_gift_card_expiry_months: smallint('promotional_gift_card_expiry_months'),
    gift_card_issue_on: text('gift_card_issue_on')
      .$type<'payment' | 'fulfillment'>()
      .notNull()
      .default('payment'),
    gift_card_open_amount_limits: jsonb('gift_card_open_amount_limits')
      .$type<Record<string, { min: string; max: string }>>()
      .notNull()
      .default({}),
    gift_card_max_balance: jsonb('gift_card_max_balance')
      .$type<Record<string, string>>()
      .notNull()
      .default({}),
    gift_card_expiry_reminder_days: smallint('gift_card_expiry_reminder_days')
      .array()
      .notNull()
      .default(sql`'{30,7}'::smallint[]`),
    balance_check_rate_limit_per_ip_per_hour: smallint('balance_check_rate_limit_per_ip_per_hour')
      .notNull()
      .default(20),
    store_credit_enabled: boolean('store_credit_enabled').notNull().default(true),
    store_credit_default_expiry_months: smallint('store_credit_default_expiry_months'),
    store_credit_refund_expiry_months: smallint('store_credit_refund_expiry_months'),
    store_credit_reason_codes: jsonb('store_credit_reason_codes')
      .$type<{ code: string; label: string }[]>()
      .notNull()
      .default([...DEFAULT_STORE_CREDIT_REASON_CODES]),
    store_credit_adjust_approval_threshold: jsonb('store_credit_adjust_approval_threshold')
      .$type<Record<string, string>>()
      .notNull()
      .default({}),
    updated_at: timestamptz('updated_at').notNull().defaultNow(),
    updated_by_type: text('updated_by_type').$type<ActorType>(),
    updated_by_id: uuid('updated_by_id'),
    version: integer('version').notNull().default(1),
  },
  (t) => [
    tenantIsolation('environment'),
    check('discount_settings_codes', sql`${t.max_codes_per_checkout} BETWEEN 1 AND 5`),
    check('discount_settings_ttl', sql`${t.voucher_reservation_ttl_minutes} BETWEEN 5 AND 1440`),
    check('discount_settings_gap', sql`${t.near_miss_max_gap_percent} BETWEEN 1 AND 100`),
    check('discount_settings_hints', sql`${t.near_miss_max_hints} BETWEEN 0 AND 10`),
    check('discount_settings_scenarios', sql`${t.exclusive_scenario_limit} BETWEEN 1 AND 10`),
    check('discount_settings_code_length', sql`${t.gift_card_code_length} BETWEEN 12 AND 32`),
    check(
      'discount_settings_code_prefix',
      sql`${t.gift_card_code_prefix} IS NULL OR ${t.gift_card_code_prefix} ~ '^[A-Z0-9]{1,6}$'`,
    ),
    check('discount_settings_group_size', sql`${t.gift_card_code_group_size} IN (0,4,5)`),
    check(
      'discount_settings_expiry_type',
      sql`${t.gift_card_expiry_type} IN ('never','period','fixed_date')`,
    ),
    check(
      'discount_settings_expiry_period',
      sql`(${t.gift_card_expiry_type} <> 'period' OR ${t.gift_card_expiry_period_value} IS NOT NULL) AND (${t.gift_card_expiry_period_value} IS NULL OR ${t.gift_card_expiry_period_value} BETWEEN 1 AND 3650)`,
    ),
    check(
      'discount_settings_expiry_unit',
      sql`${t.gift_card_expiry_period_unit} IS NULL OR ${t.gift_card_expiry_period_unit} IN ('day','week','month','year')`,
    ),
    check(
      'discount_settings_expiry_fixed',
      sql`${t.gift_card_expiry_type} <> 'fixed_date' OR ${t.gift_card_expiry_fixed_date} IS NOT NULL`,
    ),
    check(
      'discount_settings_min_expiry',
      sql`${t.gift_card_min_expiry_months} IS NULL OR ${t.gift_card_min_expiry_months} BETWEEN 0 AND 120`,
    ),
    check(
      'discount_settings_promo_expiry',
      sql`${t.promotional_gift_card_expiry_months} IS NULL OR ${t.promotional_gift_card_expiry_months} BETWEEN 1 AND 120`,
    ),
    check('discount_settings_issue_on', sql`${t.gift_card_issue_on} IN ('payment','fulfillment')`),
    check(
      'discount_settings_rate_limit',
      sql`${t.balance_check_rate_limit_per_ip_per_hour} BETWEEN 5 AND 200`,
    ),
    check(
      'discount_settings_credit_expiry',
      sql`(${t.store_credit_default_expiry_months} IS NULL OR ${t.store_credit_default_expiry_months} BETWEEN 1 AND 120) AND (${t.store_credit_refund_expiry_months} IS NULL OR ${t.store_credit_refund_expiry_months} BETWEEN 1 AND 120)`,
    ),
    check(
      'discount_settings_reason_codes',
      sql`jsonb_typeof(${t.store_credit_reason_codes}) = 'array' AND jsonb_array_length(${t.store_credit_reason_codes}) <= 50`,
    ),
  ],
);
export type DiscountSettingsRow = typeof discountSettings.$inferSelect;

/** F13 §5.20 `discount_daily_stat` (NEW): rollup per day, channel and promotion or voucher. */
export const discountDailyStat = pgTable(
  'discount_daily_stat',
  {
    environment_id: environmentId().references(() => environment.id, { onDelete: 'cascade' }),
    stat_date: date('stat_date', { mode: 'string' }).notNull(),
    channel_id: uuid('channel_id')
      .notNull()
      .references(() => channel.id),
    source_type: text('source_type').$type<'promotion' | 'voucher'>().notNull(),
    source_id: uuid('source_id').notNull(),
    currency: char('currency', { length: 3 }).notNull(),
    orders_count: integer('orders_count').notNull().default(0),
    redemptions_count: integer('redemptions_count').notNull().default(0),
    cancelled_count: integer('cancelled_count').notNull().default(0),
    units_discounted: integer('units_discounted').notNull().default(0),
    discount_amount: money('discount_amount').notNull().default('0'),
    gross_revenue_amount: money('gross_revenue_amount').notNull().default('0'),
    net_revenue_amount: money('net_revenue_amount').notNull().default('0'),
    new_customers_count: integer('new_customers_count').notNull().default(0),
    refunded_amount: money('refunded_amount').notNull().default('0'),
    updated_at: timestamptz('updated_at').notNull().defaultNow(),
  },
  (t) => [
    tenantIsolation('environment'),
    primaryKey({
      columns: [t.environment_id, t.stat_date, t.channel_id, t.source_type, t.source_id],
    }),
    check('discount_daily_stat_source', sql`${t.source_type} IN ('promotion','voucher')`),
  ],
);

export const DISCOUNT_REFRESH_KINDS = ['promotion', 'product', 'variant'] as const;
export type DiscountRefreshKind = (typeof DISCOUNT_REFRESH_KINDS)[number];

/**
 * F13 §8.12.2–8.12.3 (slice F13.4): work for the `discounts.refresh` job. `promotion` re-materializes
 * the promotion's `promotion_rule_variant` rows and refreshes the prices of its variants; `product`
 * re-matches one product against every rule (incremental run); `variant` recomputes the discounted
 * price cache of the variant in each of its channels. Rows are written in the business transaction
 * (or by the worker's catalog consumer); the job deletes what it handled.
 */
export const discountRefreshQueue = pgTable(
  'discount_refresh_queue',
  {
    environment_id: environmentId().references(() => environment.id, { onDelete: 'cascade' }),
    kind: text('kind').$type<DiscountRefreshKind>().notNull(),
    subject_id: uuid('subject_id').notNull(),
    requested_at: timestamptz('requested_at').notNull().defaultNow(),
  },
  (t) => [
    tenantIsolation('environment'),
    primaryKey({ columns: [t.kind, t.subject_id] }),
    check('discount_refresh_queue_kind', inList('kind', DISCOUNT_REFRESH_KINDS)),
    index('ix_discount_refresh_queue_due').on(t.environment_id, t.requested_at),
  ],
);

/**
 * F13 §8.12.3 (slice F13.4): the boundary index of the read path guard. One row per variant ×
 * channel the price cache computed: when, and the next promotion start or end that can change the
 * price. A storefront read after `next_boundary_at` computes the price live.
 */
export const discountPriceState = pgTable(
  'discount_price_state',
  {
    environment_id: environmentId().references(() => environment.id, { onDelete: 'cascade' }),
    variant_id: uuid('variant_id')
      .notNull()
      .references(() => productVariant.id, { onDelete: 'cascade' }),
    channel_id: uuid('channel_id')
      .notNull()
      .references(() => channel.id, { onDelete: 'cascade' }),
    refreshed_at: timestamptz('refreshed_at').notNull(),
    next_boundary_at: timestamptz('next_boundary_at'),
  },
  (t) => [
    tenantIsolation('environment'),
    primaryKey({ columns: [t.variant_id, t.channel_id] }),
    index('ix_discount_price_state_boundary')
      .on(t.environment_id, t.next_boundary_at)
      .where(sql`${t.next_boundary_at} IS NOT NULL`),
  ],
);

export const GIFT_CARD_ORDER_WORK_KINDS = ['paid', 'fulfilled'] as const;

/**
 * F13.13 §8.11.5: F18 order events (`order.paid`, `order.fulfillment.created`) the worker queued
 * for the `gift_cards.issue` job, which reads the order and issues the purchased cards. One row
 * per order and kind; the cards themselves are idempotent per order line and unit.
 */
export const giftCardOrderWork = pgTable(
  'gift_card_order_work',
  {
    id: uuid('id')
      .primaryKey()
      .$defaultFn(() => newId()),
    environment_id: environmentId().references(() => environment.id, { onDelete: 'cascade' }),
    order_id: uuid('order_id').notNull(),
    kind: text('kind').$type<(typeof GIFT_CARD_ORDER_WORK_KINDS)[number]>().notNull(),
    attempts: smallint('attempts').notNull().default(0),
    last_error: text('last_error'),
    processed_at: timestamptz('processed_at'),
    created_at: timestamptz('created_at').notNull().defaultNow(),
  },
  (t) => [
    tenantIsolation('environment'),
    uniqueIndex('ux_gift_card_order_work').on(t.environment_id, t.order_id, t.kind),
    index('ix_gift_card_order_work_due')
      .on(t.environment_id, t.created_at)
      .where(sql`${t.processed_at} IS NULL`),
    check('gift_card_order_work_kind', inList('kind', GIFT_CARD_ORDER_WORK_KINDS)),
  ],
);

export type GiftCardOrderWorkRow = typeof giftCardOrderWork.$inferSelect;
