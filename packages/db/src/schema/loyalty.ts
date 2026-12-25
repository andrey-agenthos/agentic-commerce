import { sql } from 'drizzle-orm';
import {
  type AnyPgColumn,
  bigint,
  boolean,
  char,
  check,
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
import { channel } from './channels.js';
import { customer } from './customers.js';
import { giftCard, promotion, storeCreditAccount, voucher, voucherCode } from './discounts.js';
import { citext } from './identity.js';
import { asset } from './media.js';
import { environment } from './tenancy.js';

// F20 §5.1, §5.2, §5.5 (slice F20.1): the loyalty program, its channels and its members. The
// translations are at the end of the file; tiers (F20.6), earn rules (F20.4), ledger and lots (F20.2),
// rewards and redemptions (F20.8) and referrals (F20.11) arrive with their slices.

export const LOYALTY_PROGRAM_STATUSES = ['draft', 'active', 'paused', 'archived'] as const;
export type LoyaltyProgramStatus = (typeof LOYALTY_PROGRAM_STATUSES)[number];
export const LOYALTY_ENROLLMENT_MODES = ['automatic', 'opt_in'] as const;
export const LOYALTY_TAX_MODES = ['net', 'gross'] as const;
export const LOYALTY_EARN_TRIGGERS = ['order_paid', 'order_fulfilled'] as const;
export const LOYALTY_ROUNDING_MODES = ['floor', 'round_half_up', 'ceil'] as const;
export const LOYALTY_PENDING_MODES = ['immediate', 'fixed_days', 'return_window'] as const;
export const LOYALTY_EXPIRY_POLICIES = ['none', 'fixed_lot', 'inactivity'] as const;
export const LOYALTY_NEGATIVE_BALANCE_POLICIES = ['allow_debt', 'clamp_to_zero'] as const;
export const LOYALTY_TIER_METRICS = ['points', 'spend', 'orders'] as const;
export const LOYALTY_TIER_PERIODS = ['rolling_12_months', 'calendar_year', 'lifetime'] as const;
export const LOYALTY_TIER_DOWNGRADE_MODES = ['one_level', 'to_qualified', 'never'] as const;
export const LOYALTY_MEMBER_STATUSES = ['active', 'suspended', 'opted_out', 'closed'] as const;
export type LoyaltyMemberStatus = (typeof LOYALTY_MEMBER_STATUSES)[number];
export const LOYALTY_ENROLLMENT_SOURCES = [
  'auto_signup',
  'storefront_opt_in',
  'admin',
  'import',
  'journey',
  'checkout',
  'referral',
  'api',
] as const;
export type LoyaltyEnrollmentSource = (typeof LOYALTY_ENROLLMENT_SOURCES)[number];

const inList = (values: readonly string[]) => sql.raw(values.map((v) => `'${v}'`).join(', '));

export const loyaltyProgram = pgTable(
  'loyalty_program',
  {
    ...standardColumns(),
    environment_id: environmentId().references(() => environment.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    status: text('status').$type<LoyaltyProgramStatus>().notNull().default('draft'),
    points_name: text('points_name').notNull().default('points'),
    points_name_singular: text('points_name_singular').notNull().default('point'),
    enrollment_mode: text('enrollment_mode')
      .$type<(typeof LOYALTY_ENROLLMENT_MODES)[number]>()
      .notNull()
      .default('automatic'),
    require_marketing_consent_to_enroll: boolean('require_marketing_consent_to_enroll')
      .notNull()
      .default(false),
    allow_guest_earning_claim: boolean('allow_guest_earning_claim').notNull().default(true),
    guest_claim_lookback_days: integer('guest_claim_lookback_days').notNull().default(90),
    earn_basis_tax_mode: text('earn_basis_tax_mode')
      .$type<(typeof LOYALTY_TAX_MODES)[number]>()
      .notNull()
      .default('net'),
    earn_include_shipping: boolean('earn_include_shipping').notNull().default(false),
    earn_exclude_gift_card_tender: boolean('earn_exclude_gift_card_tender').notNull().default(true),
    earn_exclude_store_credit_tender: boolean('earn_exclude_store_credit_tender')
      .notNull()
      .default(false),
    earn_excluded_product_kinds: text('earn_excluded_product_kinds')
      .array()
      .notNull()
      .default(sql`'{gift_card}'::text[]`),
    earn_trigger: text('earn_trigger')
      .$type<(typeof LOYALTY_EARN_TRIGGERS)[number]>()
      .notNull()
      .default('order_paid'),
    rounding_mode: text('rounding_mode')
      .$type<(typeof LOYALTY_ROUNDING_MODES)[number]>()
      .notNull()
      .default('floor'),
    pending_mode: text('pending_mode')
      .$type<(typeof LOYALTY_PENDING_MODES)[number]>()
      .notNull()
      .default('return_window'),
    pending_days: integer('pending_days').notNull().default(0),
    delivery_fallback_days: integer('delivery_fallback_days').notNull().default(14),
    expiry_policy: text('expiry_policy')
      .$type<(typeof LOYALTY_EXPIRY_POLICIES)[number]>()
      .notNull()
      .default('fixed_lot'),
    expiry_months: integer('expiry_months').default(12),
    inactivity_months: integer('inactivity_months'),
    inactivity_activity_types: text('inactivity_activity_types')
      .array()
      .notNull()
      .default(sql`'{earn_purchase,redeem}'::text[]`),
    expiry_warning_days: integer('expiry_warning_days')
      .array()
      .notNull()
      .default(sql`'{30,7}'::integer[]`),
    negative_balance_policy: text('negative_balance_policy')
      .$type<(typeof LOYALTY_NEGATIVE_BALANCE_POLICIES)[number]>()
      .notNull()
      .default('allow_debt'),
    max_points_per_order: integer('max_points_per_order'),
    max_balance: integer('max_balance'),
    restore_points_on_order_cancel: boolean('restore_points_on_order_cancel')
      .notNull()
      .default(true),
    restore_points_on_refund: boolean('restore_points_on_refund').notNull().default(true),
    restored_expired_grace_days: integer('restored_expired_grace_days').notNull().default(30),
    tier_metric: text('tier_metric')
      .$type<(typeof LOYALTY_TIER_METRICS)[number]>()
      .notNull()
      .default('points'),
    tier_period: text('tier_period')
      .$type<(typeof LOYALTY_TIER_PERIODS)[number]>()
      .notNull()
      .default('rolling_12_months'),
    tier_count_adjustments: boolean('tier_count_adjustments').notNull().default(false),
    tier_spend_currency: char('tier_spend_currency', { length: 3 }),
    tier_retention_months: integer('tier_retention_months').notNull().default(12),
    tier_grace_days: integer('tier_grace_days').notNull().default(30),
    tier_downgrade_mode: text('tier_downgrade_mode')
      .$type<(typeof LOYALTY_TIER_DOWNGRADE_MODES)[number]>()
      .notNull()
      .default('to_qualified'),
    liability_currency: char('liability_currency', { length: 3 }).notNull(),
    liability_point_value_amount: numeric('liability_point_value_amount', {
      precision: 19,
      scale: 4,
    }).notNull(),
    expected_breakage_percent: numeric('expected_breakage_percent', { precision: 7, scale: 4 }),
    terms_url: text('terms_url'),
    description: jsonb('description').$type<Record<string, unknown>>(),
    launched_at: timestamptz('launched_at'),
    paused_at: timestamptz('paused_at'),
  },
  (t) => [
    tenantIsolation('environment'),
    // BR-F20-01: one program per environment (v1).
    uniqueIndex('loyalty_program_environment_unique').on(t.environment_id),
    check('loyalty_program_status', sql`${t.status} in (${inList(LOYALTY_PROGRAM_STATUSES)})`),
    check(
      'loyalty_program_enrollment_mode',
      sql`${t.enrollment_mode} in (${inList(LOYALTY_ENROLLMENT_MODES)})`,
    ),
    check(
      'loyalty_program_ranges',
      sql`${t.guest_claim_lookback_days} between 0 and 365 and ${t.pending_days} between 0 and 365
        and ${t.delivery_fallback_days} between 1 and 90 and ${t.tier_retention_months} between 1 and 36
        and ${t.tier_grace_days} between 0 and 365 and ${t.restored_expired_grace_days} between 0 and 365
        and ${t.liability_point_value_amount} > 0`,
    ),
    check(
      'loyalty_program_expiry',
      sql`(${t.expiry_policy} <> 'fixed_lot' or ${t.expiry_months} between 1 and 120)
        and (${t.expiry_policy} <> 'inactivity' or ${t.inactivity_months} between 1 and 60)`,
    ),
    check(
      'loyalty_program_tier_currency',
      sql`${t.tier_metric} <> 'spend' or ${t.tier_spend_currency} is not null`,
    ),
  ],
);

export const loyaltyProgramChannel = pgTable(
  'loyalty_program_channel',
  {
    ...standardColumns(),
    environment_id: environmentId().references(() => environment.id, { onDelete: 'cascade' }),
    program_id: uuid('program_id')
      .notNull()
      .references(() => loyaltyProgram.id, { onDelete: 'cascade' }),
    channel_id: uuid('channel_id')
      .notNull()
      .references(() => channel.id, { onDelete: 'cascade' }),
    currency: char('currency', { length: 3 }).notNull(),
    is_enabled: boolean('is_enabled').notNull().default(true),
    is_redemption_enabled: boolean('is_redemption_enabled').notNull().default(true),
    earn_points_per_unit: numeric('earn_points_per_unit', { precision: 12, scale: 4 })
      .notNull()
      .default('1'),
    point_value_amount: numeric('point_value_amount', { precision: 19, scale: 4 }).notNull(),
    min_redeem_points: integer('min_redeem_points').notNull().default(0),
    redeem_step_points: integer('redeem_step_points').notNull().default(1),
    max_redeem_percent_of_order: numeric('max_redeem_percent_of_order', {
      precision: 7,
      scale: 4,
    })
      .notNull()
      .default('100'),
    min_order_amount_for_redeem: numeric('min_order_amount_for_redeem', {
      precision: 19,
      scale: 4,
    }),
  },
  (t) => [
    tenantIsolation('environment'),
    uniqueIndex('loyalty_program_channel_unique').on(t.environment_id, t.program_id, t.channel_id),
    check(
      'loyalty_program_channel_ranges',
      sql`${t.earn_points_per_unit} > 0 and ${t.earn_points_per_unit} <= 10000
        and ${t.point_value_amount} > 0 and ${t.min_redeem_points} >= 0
        and ${t.redeem_step_points} >= 1
        and ${t.max_redeem_percent_of_order} between 0 and 100
        and (${t.min_order_amount_for_redeem} is null or ${t.min_order_amount_for_redeem} >= 0)`,
    ),
  ],
);

export const loyaltyMember = pgTable(
  'loyalty_member',
  {
    ...standardColumns(),
    environment_id: environmentId().references(() => environment.id, { onDelete: 'cascade' }),
    program_id: uuid('program_id')
      .notNull()
      .references(() => loyaltyProgram.id, { onDelete: 'cascade' }),
    customer_id: uuid('customer_id')
      .notNull()
      .references(() => customer.id, { onDelete: 'cascade' }),
    status: text('status').$type<LoyaltyMemberStatus>().notNull().default('active'),
    enrolled_at: timestamptz('enrolled_at').notNull().defaultNow(),
    enrollment_source: text('enrollment_source').$type<LoyaltyEnrollmentSource>().notNull(),
    suspended_reason: text('suspended_reason'),
    opted_out_at: timestamptz('opted_out_at'),
    closed_at: timestamptz('closed_at'),
    balance_available: integer('balance_available').notNull().default(0),
    balance_pending: integer('balance_pending').notNull().default(0),
    balance_held: integer('balance_held').notNull().default(0),
    points_debt: integer('points_debt').notNull().default(0),
    lifetime_points_earned: bigint('lifetime_points_earned', { mode: 'number' })
      .notNull()
      .default(0),
    lifetime_points_redeemed: bigint('lifetime_points_redeemed', { mode: 'number' })
      .notNull()
      .default(0),
    lifetime_points_expired: bigint('lifetime_points_expired', { mode: 'number' })
      .notNull()
      .default(0),
    tier_id: uuid('tier_id').references((): AnyPgColumn => loyaltyTier.id, {
      onDelete: 'set null',
    }),
    tier_achieved_at: timestamptz('tier_achieved_at'),
    tier_valid_until: date('tier_valid_until'),
    tier_grace_until: date('tier_grace_until'),
    tier_locked_until: date('tier_locked_until'),
    tier_qualifying_value: numeric('tier_qualifying_value', { precision: 19, scale: 4 })
      .notNull()
      .default('0'),
    tier_qualifying_period_start: date('tier_qualifying_period_start'),
    next_expiry_on: date('next_expiry_on'),
    next_expiry_points: integer('next_expiry_points'),
    last_activity_at: timestamptz('last_activity_at'),
    // The inactivity expiry date the member was warned about, and the offsets (days) sent for it.
    inactivity_warning_on: date('inactivity_warning_on'),
    inactivity_warnings_sent: smallint('inactivity_warnings_sent').array().notNull().default([]),
    birth_date_changed_at: timestamptz('birth_date_changed_at'),
    last_birthday_award_year: smallint('last_birthday_award_year'),
    first_order_awarded: boolean('first_order_awarded').notNull().default(false),
    newsletter_awarded: boolean('newsletter_awarded').notNull().default(false),
  },
  (t) => [
    tenantIsolation('environment'),
    uniqueIndex('loyalty_member_customer_unique').on(t.environment_id, t.program_id, t.customer_id),
    index('loyalty_member_tier').on(t.environment_id, t.tier_id),
    index('loyalty_member_status').on(t.environment_id, t.status),
    index('loyalty_member_next_expiry')
      .on(t.environment_id, t.next_expiry_on)
      .where(sql`${t.next_expiry_on} is not null`),
    index('loyalty_member_balance').on(t.environment_id, t.balance_available.desc()),
    index('loyalty_member_activity').on(t.environment_id, t.last_activity_at),
    index('loyalty_member_tier_valid').on(t.environment_id, t.tier_valid_until),
    check('loyalty_member_status', sql`${t.status} in (${inList(LOYALTY_MEMBER_STATUSES)})`),
    check(
      'loyalty_member_enrollment_source',
      sql`${t.enrollment_source} in (${inList(LOYALTY_ENROLLMENT_SOURCES)})`,
    ),
    check(
      'loyalty_member_balances',
      sql`${t.balance_pending} >= 0 and ${t.balance_held} >= 0 and ${t.points_debt} >= 0`,
    ),
  ],
);

export type LoyaltyProgramRow = typeof loyaltyProgram.$inferSelect;
export type LoyaltyProgramChannelRow = typeof loyaltyProgramChannel.$inferSelect;
export type LoyaltyMemberRow = typeof loyaltyMember.$inferSelect;

// F20 §5.8, §5.9 (slice F20.2): the append-only points ledger and the lots it credits.

export const LOYALTY_LEDGER_ENTRY_TYPES = [
  'earn',
  'earn_reversal',
  'redeem',
  'redeem_reversal',
  'expire',
  'adjust',
  'import',
  'debt_settlement',
] as const;
export type LoyaltyLedgerEntryType = (typeof LOYALTY_LEDGER_ENTRY_TYPES)[number];
export const LOYALTY_LEDGER_SOURCE_TYPES = [
  'order',
  'review',
  'customer',
  'consent',
  'tracked_event',
  'referral',
  'birthday',
  'anniversary',
  'social',
  'journey',
  'admin',
  'import',
  'redemption',
  'system',
  'api',
] as const;
export type LoyaltyLedgerSourceType = (typeof LOYALTY_LEDGER_SOURCE_TYPES)[number];
export const LOYALTY_LOT_STATUSES = [
  'pending',
  'available',
  'consumed',
  'expired',
  'reversed',
] as const;
export type LoyaltyLotStatus = (typeof LOYALTY_LOT_STATUSES)[number];
export type LoyaltyLotAllocation = { lot_id: string; points: number };

/** Append-only: no `updated_at` or `version`; rows are never updated except `note` on erasure. */
export const loyaltyPointsLedger = pgTable(
  'loyalty_points_ledger',
  {
    id: uuid('id').primaryKey(),
    environment_id: environmentId().references(() => environment.id, { onDelete: 'cascade' }),
    program_id: uuid('program_id')
      .notNull()
      .references(() => loyaltyProgram.id, { onDelete: 'cascade' }),
    member_id: uuid('member_id')
      .notNull()
      .references(() => loyaltyMember.id, { onDelete: 'cascade' }),
    customer_id: uuid('customer_id').notNull(),
    entry_type: text('entry_type').$type<LoyaltyLedgerEntryType>().notNull(),
    points: integer('points').notNull(),
    credit_status: text('credit_status').$type<'pending' | 'available'>(),
    lot_id: uuid('lot_id'),
    lot_allocations: jsonb('lot_allocations').$type<LoyaltyLotAllocation[]>(),
    unallocated_points: integer('unallocated_points').notNull().default(0),
    debt_repaid_points: integer('debt_repaid_points').notNull().default(0),
    earn_rule_id: uuid('earn_rule_id'),
    rule_type: text('rule_type'),
    source_type: text('source_type').$type<LoyaltyLedgerSourceType>().notNull(),
    source_id: uuid('source_id'),
    source_ref: text('source_ref'),
    order_id: uuid('order_id'),
    related_entry_id: uuid('related_entry_id'),
    reason_code: text('reason_code'),
    note: text('note'),
    is_note_public: boolean('is_note_public').notNull().default(false),
    breakdown: jsonb('breakdown').$type<Record<string, unknown>>(),
    idempotency_key: text('idempotency_key').notNull(),
    balance_after_available: integer('balance_after_available').notNull(),
    balance_after_pending: integer('balance_after_pending').notNull(),
    actor_type: text('actor_type').$type<ActorType>().notNull(),
    actor_id: uuid('actor_id'),
    occurred_at: timestamptz('occurred_at').notNull().defaultNow(),
    created_at: timestamptz('created_at').notNull().defaultNow(),
  },
  (t) => [
    tenantIsolation('environment'),
    uniqueIndex('loyalty_ledger_idempotency').on(t.environment_id, t.idempotency_key),
    index('loyalty_ledger_member').on(t.environment_id, t.member_id, t.occurred_at.desc()),
    index('loyalty_ledger_order')
      .on(t.environment_id, t.order_id)
      .where(sql`${t.order_id} is not null`),
    index('loyalty_ledger_type').on(t.environment_id, t.entry_type, t.occurred_at),
    index('loyalty_ledger_rule').on(t.environment_id, t.earn_rule_id, t.occurred_at),
    index('loyalty_ledger_source').on(t.environment_id, t.source_type, t.source_id),
    check('loyalty_ledger_points', sql`${t.points} <> 0`),
    check(
      'loyalty_ledger_entry_type',
      sql`${t.entry_type} in (${inList(LOYALTY_LEDGER_ENTRY_TYPES)})`,
    ),
    check(
      'loyalty_ledger_source_type',
      sql`${t.source_type} in (${inList(LOYALTY_LEDGER_SOURCE_TYPES)})`,
    ),
    check(
      'loyalty_ledger_amounts',
      sql`${t.unallocated_points} >= 0 and ${t.debt_repaid_points} >= 0`,
    ),
    check('loyalty_ledger_note', sql`${t.note} is null or length(${t.note}) <= 500`),
  ],
);

export const loyaltyPointsLot = pgTable(
  'loyalty_points_lot',
  {
    id: uuid('id').primaryKey(),
    environment_id: environmentId().references(() => environment.id, { onDelete: 'cascade' }),
    member_id: uuid('member_id')
      .notNull()
      .references(() => loyaltyMember.id, { onDelete: 'cascade' }),
    ledger_entry_id: uuid('ledger_entry_id')
      .notNull()
      .references(() => loyaltyPointsLedger.id, { onDelete: 'cascade' }),
    source_type: text('source_type').$type<LoyaltyLedgerSourceType>().notNull(),
    order_id: uuid('order_id'),
    points_original: integer('points_original').notNull(),
    points_remaining: integer('points_remaining').notNull(),
    points_reversed: integer('points_reversed').notNull().default(0),
    points_expired: integer('points_expired').notNull().default(0),
    status: text('status').$type<LoyaltyLotStatus>().notNull(),
    earned_at: timestamptz('earned_at').notNull(),
    available_at: timestamptz('available_at'),
    expires_at: timestamptz('expires_at'),
    expiry_warnings_sent: integer('expiry_warnings_sent')
      .array()
      .notNull()
      .default(sql`'{}'::integer[]`),
    closed_at: timestamptz('closed_at'),
    updated_at: timestamptz('updated_at')
      .notNull()
      .defaultNow()
      .$onUpdateFn(() => new Date()),
    version: integer('version').notNull().default(1),
  },
  (t) => [
    tenantIsolation('environment'),
    uniqueIndex('loyalty_lot_ledger_entry').on(t.environment_id, t.ledger_entry_id),
    index('loyalty_lot_fifo').on(
      t.environment_id,
      t.member_id,
      t.status,
      t.expires_at,
      t.available_at,
      t.id,
    ),
    index('loyalty_lot_release')
      .on(t.environment_id, t.status, t.available_at)
      .where(sql`${t.status} = 'pending'`),
    index('loyalty_lot_expiry')
      .on(t.environment_id, t.status, t.expires_at)
      .where(sql`${t.status} = 'available'`),
    index('loyalty_lot_order').on(t.environment_id, t.order_id),
    check('loyalty_lot_status', sql`${t.status} in (${inList(LOYALTY_LOT_STATUSES)})`),
    check(
      'loyalty_lot_points',
      sql`${t.points_original} > 0 and ${t.points_remaining} >= 0 and ${t.points_remaining} <= ${t.points_original}`,
    ),
  ],
);

export type LoyaltyPointsLedgerRow = typeof loyaltyPointsLedger.$inferSelect;
export type LoyaltyPointsLotRow = typeof loyaltyPointsLot.$inferSelect;

/** What the order work queue asks the points job to do with an order (F20.3). */
export const LOYALTY_ORDER_WORK_KINDS = [
  'paid',
  'fulfilled',
  'delivered',
  'cancelled',
  'refunded',
  'edited',
] as const;
export type LoyaltyOrderWorkKind = (typeof LOYALTY_ORDER_WORK_KINDS)[number];

/**
 * F20.3: order events (F18) queued by the worker consumer `loyalty` for the API points job, which
 * reads the order through `order.get` and earns or reverses purchase points. One row per order,
 * kind and reference (event or refund id), so a redelivered event is queued once.
 */
export const loyaltyOrderWork = pgTable(
  'loyalty_order_work',
  {
    id: uuid('id').primaryKey(),
    environment_id: environmentId().references(() => environment.id, { onDelete: 'cascade' }),
    order_id: uuid('order_id').notNull(),
    kind: text('kind').$type<LoyaltyOrderWorkKind>().notNull(),
    ref: text('ref').notNull(),
    occurred_at: timestamptz('occurred_at').notNull(),
    attempts: smallint('attempts').notNull().default(0),
    last_error: text('last_error'),
    processed_at: timestamptz('processed_at'),
    created_at: timestamptz('created_at').notNull().defaultNow(),
  },
  (t) => [
    tenantIsolation('environment'),
    uniqueIndex('loyalty_order_work_unique').on(t.environment_id, t.order_id, t.kind, t.ref),
    index('loyalty_order_work_due')
      .on(t.environment_id, t.created_at)
      .where(sql`${t.processed_at} is null`),
    check('loyalty_order_work_kind', sql`${t.kind} in (${inList(LOYALTY_ORDER_WORK_KINDS)})`),
  ],
);

export type LoyaltyOrderWorkRow = typeof loyaltyOrderWork.$inferSelect;

export const LOYALTY_EARN_RULE_TYPES = [
  'purchase',
  'signup',
  'newsletter_opt_in',
  'first_order',
  'review',
  'photo_review',
  'birthday',
  'account_anniversary',
  'social_follow',
  'custom_event',
] as const;
export type LoyaltyEarnRuleType = (typeof LOYALTY_EARN_RULE_TYPES)[number];
export const LOYALTY_AWARD_MODES = ['fixed', 'per_currency_unit', 'multiplier'] as const;
export const LOYALTY_CAP_PERIODS = ['day', 'week', 'month', 'year', 'lifetime'] as const;

/** F20.4 §5.6: earning actions, purchase multipliers and campaigns of the program. */
export const loyaltyEarnRule = pgTable(
  'loyalty_earn_rule',
  {
    ...standardColumns(),
    environment_id: environmentId().references(() => environment.id, { onDelete: 'cascade' }),
    program_id: uuid('program_id')
      .notNull()
      .references(() => loyaltyProgram.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    description: text('description'),
    rule_type: text('rule_type').$type<LoyaltyEarnRuleType>().notNull(),
    award_mode: text('award_mode').$type<(typeof LOYALTY_AWARD_MODES)[number]>().notNull(),
    points_fixed: integer('points_fixed'),
    points_per_unit_override: numeric('points_per_unit_override', { precision: 12, scale: 4 }),
    multiplier: numeric('multiplier', { precision: 6, scale: 3 }),
    scope: text('scope').$type<'order' | 'line'>().notNull().default('order'),
    conditions: jsonb('conditions').$type<Record<string, unknown>>().notNull().default({}),
    stacking: text('stacking').$type<'max' | 'multiply'>().notNull().default('max'),
    priority: integer('priority').notNull().default(100),
    is_active: boolean('is_active').notNull().default(true),
    starts_at: timestamptz('starts_at'),
    ends_at: timestamptz('ends_at'),
    cap_count_per_member: integer('cap_count_per_member'),
    cap_points_per_member: integer('cap_points_per_member'),
    cap_period: text('cap_period').$type<(typeof LOYALTY_CAP_PERIODS)[number]>(),
    budget_points_total: bigint('budget_points_total', { mode: 'number' }),
    awarded_points_total: bigint('awarded_points_total', { mode: 'number' }).notNull().default(0),
    awarded_count: bigint('awarded_count', { mode: 'number' }).notNull().default(0),
    pending_override: text('pending_override')
      .$type<'program_default' | 'immediate'>()
      .notNull()
      .default('program_default'),
    expiry_months_override: integer('expiry_months_override'),
    show_in_storefront: boolean('show_in_storefront').notNull().default(true),
    storefront_action: jsonb('storefront_action').$type<Record<string, unknown>>(),
    is_system: boolean('is_system').notNull().default(false),
  },
  (t) => [
    tenantIsolation('environment'),
    index('loyalty_earn_rule_type').on(t.environment_id, t.program_id, t.rule_type, t.is_active),
    index('loyalty_earn_rule_window').on(t.environment_id, t.starts_at, t.ends_at),
    uniqueIndex('loyalty_earn_rule_system')
      .on(t.environment_id, t.program_id)
      .where(sql`${t.is_system}`),
    check('loyalty_earn_rule_type', sql`${t.rule_type} in (${inList(LOYALTY_EARN_RULE_TYPES)})`),
    check('loyalty_earn_rule_mode', sql`${t.award_mode} in (${inList(LOYALTY_AWARD_MODES)})`),
    check(
      'loyalty_earn_rule_values',
      sql`(${t.points_fixed} is null or ${t.points_fixed} between 1 and 1000000)
        and (${t.multiplier} is null or ${t.multiplier} between 1.001 and 10)
        and (${t.points_per_unit_override} is null or ${t.points_per_unit_override} > 0)
        and (${t.ends_at} is null or ${t.starts_at} is null or ${t.ends_at} > ${t.starts_at})
        and (${t.priority} between 0 and 10000)
        and (${t.expiry_months_override} is null or ${t.expiry_months_override} between 1 and 120)`,
    ),
    check(
      'loyalty_earn_rule_cap',
      sql`(${t.cap_count_per_member} is null and ${t.cap_points_per_member} is null) or ${t.cap_period} is not null`,
    ),
  ],
);

export type LoyaltyEarnRuleRow = typeof loyaltyEarnRule.$inferSelect;

export const LOYALTY_EVENT_WORK_KINDS = [
  'review_published',
  'review_removed',
  'newsletter_opt_in',
  'guest_claim',
  'order_history',
] as const;
export type LoyaltyEventWorkKind = (typeof LOYALTY_EVENT_WORK_KINDS)[number];

/**
 * F20.4: engagement events (F14 reviews, F19 newsletter consent) queued by the worker consumer `loyalty` for the points
 * job, with the event data it needs (`payload`). One row per kind and subject.
 */
export const loyaltyEventWork = pgTable(
  'loyalty_event_work',
  {
    id: uuid('id').primaryKey(),
    environment_id: environmentId().references(() => environment.id, { onDelete: 'cascade' }),
    kind: text('kind').$type<LoyaltyEventWorkKind>().notNull(),
    subject_id: uuid('subject_id').notNull(),
    payload: jsonb('payload').$type<Record<string, unknown>>().notNull().default({}),
    occurred_at: timestamptz('occurred_at').notNull(),
    attempts: smallint('attempts').notNull().default(0),
    last_error: text('last_error'),
    processed_at: timestamptz('processed_at'),
    created_at: timestamptz('created_at').notNull().defaultNow(),
  },
  (t) => [
    tenantIsolation('environment'),
    uniqueIndex('loyalty_event_work_unique').on(t.environment_id, t.kind, t.subject_id),
    index('loyalty_event_work_due')
      .on(t.environment_id, t.created_at)
      .where(sql`${t.processed_at} is null`),
    check('loyalty_event_work_kind', sql`${t.kind} in (${inList(LOYALTY_EVENT_WORK_KINDS)})`),
  ],
);

export type LoyaltyEventWorkRow = typeof loyaltyEventWork.$inferSelect;

// F20 §5.3, §5.4 (slice F20.6): the tier ladder of a program and the history of member tiers.

export const LOYALTY_TIER_STATUSES = ['active', 'archived'] as const;
export const LOYALTY_TIER_DIRECTIONS = ['initial', 'upgrade', 'downgrade', 'lateral'] as const;
export type LoyaltyTierDirection = (typeof LOYALTY_TIER_DIRECTIONS)[number];
export const LOYALTY_TIER_REASONS = [
  'qualification',
  'grace_expired',
  'period_reset',
  'manual',
  'program_change',
  'import',
] as const;
export type LoyaltyTierReason = (typeof LOYALTY_TIER_REASONS)[number];

export const loyaltyTier = pgTable(
  'loyalty_tier',
  {
    ...standardColumns(),
    environment_id: environmentId().references(() => environment.id, { onDelete: 'cascade' }),
    program_id: uuid('program_id')
      .notNull()
      .references(() => loyaltyProgram.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    description: text('description'),
    // 0–20 by the spec; 21–40 is the temporary range a re-rank moves tiers through.
    rank: smallint('rank').notNull(),
    threshold_value: numeric('threshold_value', { precision: 19, scale: 4 }).notNull().default('0'),
    retention_threshold_value: numeric('retention_threshold_value', { precision: 19, scale: 4 }),
    is_invite_only: boolean('is_invite_only').notNull().default(false),
    earn_multiplier: numeric('earn_multiplier', { precision: 6, scale: 3 })
      .notNull()
      .default('1.000'),
    benefits: jsonb('benefits').$type<Record<string, unknown>>().notNull().default({}),
    color_hex: char('color_hex', { length: 7 }),
    // BR-F20-46: the F13 shipping promotion F20 manages for `benefits.free_shipping` (F20.7).
    free_shipping_promotion_id: uuid('free_shipping_promotion_id').references(() => promotion.id, {
      onDelete: 'set null',
    }),
    icon_asset_id: uuid('icon_asset_id').references(() => asset.id, { onDelete: 'set null' }),
    // `segment_id` comes with F19 tier segments.
    status: text('status')
      .$type<(typeof LOYALTY_TIER_STATUSES)[number]>()
      .notNull()
      .default('active'),
  },
  (t) => [
    tenantIsolation('environment'),
    uniqueIndex('loyalty_tier_rank')
      .on(t.environment_id, t.program_id, t.rank)
      .where(sql`${t.status} = 'active'`),
    uniqueIndex('loyalty_tier_name')
      .on(t.environment_id, t.program_id, sql`lower(${t.name})`)
      .where(sql`${t.status} = 'active'`),
    check('loyalty_tier_status', sql`${t.status} in (${inList(LOYALTY_TIER_STATUSES)})`),
    check(
      'loyalty_tier_values',
      sql`${t.rank} between 0 and 40 and ${t.threshold_value} >= 0
        and (${t.rank} <> 0 or ${t.threshold_value} = 0)
        and (${t.retention_threshold_value} is null or ${t.retention_threshold_value} <= ${t.threshold_value})
        and ${t.earn_multiplier} between 1 and 10
        and length(${t.name}) between 1 and 64
        and (${t.description} is null or length(${t.description}) <= 1000)
        and (${t.color_hex} is null or ${t.color_hex} ~ '^#[0-9A-Fa-f]{6}$')`,
    ),
  ],
);

/** Append-only: one row per tier change of a member. */
export const loyaltyTierHistory = pgTable(
  'loyalty_tier_history',
  {
    id: uuid('id').primaryKey(),
    environment_id: environmentId().references(() => environment.id, { onDelete: 'cascade' }),
    member_id: uuid('member_id')
      .notNull()
      .references(() => loyaltyMember.id, { onDelete: 'cascade' }),
    from_tier_id: uuid('from_tier_id').references(() => loyaltyTier.id),
    to_tier_id: uuid('to_tier_id')
      .notNull()
      .references(() => loyaltyTier.id),
    direction: text('direction').$type<LoyaltyTierDirection>().notNull(),
    reason: text('reason').$type<LoyaltyTierReason>().notNull(),
    qualifying_value: numeric('qualifying_value', { precision: 19, scale: 4 }),
    period_start: date('period_start'),
    period_end: date('period_end'),
    locked_until: date('locked_until'),
    note: text('note'),
    actor_type: text('actor_type').$type<ActorType>().notNull(),
    actor_id: uuid('actor_id'),
    occurred_at: timestamptz('occurred_at').notNull().defaultNow(),
  },
  (t) => [
    tenantIsolation('environment'),
    index('loyalty_tier_history_member').on(t.environment_id, t.member_id, t.occurred_at.desc()),
    index('loyalty_tier_history_tier').on(t.environment_id, t.to_tier_id, t.occurred_at),
    check(
      'loyalty_tier_history_direction',
      sql`${t.direction} in (${inList(LOYALTY_TIER_DIRECTIONS)})`,
    ),
    check('loyalty_tier_history_reason', sql`${t.reason} in (${inList(LOYALTY_TIER_REASONS)})`),
    check('loyalty_tier_history_note', sql`${t.note} is null or length(${t.note}) <= 500`),
  ],
);

export type LoyaltyTierRow = typeof loyaltyTier.$inferSelect;
export type LoyaltyTierHistoryRow = typeof loyaltyTierHistory.$inferSelect;

// F20 §5.7 and §5.10 (slice F20.8, part 1): the rewards catalog and the redemptions of points. The
// codes, gift cards and store credit a redemption issues are F13's; F20 keeps their ids only.

export const LOYALTY_REWARD_TYPES = [
  'fixed_amount_off',
  'percent_off',
  'free_shipping',
  'free_product',
  'gift_card',
  'store_credit',
  'custom',
] as const;
export type LoyaltyRewardType = (typeof LOYALTY_REWARD_TYPES)[number];
export const LOYALTY_REWARD_REDEEM_IN = ['account', 'checkout', 'both'] as const;
export const LOYALTY_REWARD_STATUSES = ['active', 'inactive', 'archived'] as const;
export const LOYALTY_LIMIT_PERIODS = ['day', 'week', 'month', 'year', 'lifetime'] as const;

/** §5.7 `loyalty_reward`: a reward members buy with points. */
export const loyaltyReward = pgTable(
  'loyalty_reward',
  {
    ...standardColumns(),
    environment_id: environmentId().references(() => environment.id, { onDelete: 'cascade' }),
    program_id: uuid('program_id')
      .notNull()
      .references(() => loyaltyProgram.id),
    name: text('name').notNull(),
    description: text('description'),
    reward_type: text('reward_type').$type<LoyaltyRewardType>().notNull(),
    points_cost: integer('points_cost').notNull(),
    value_by_currency: jsonb('value_by_currency').$type<Record<string, string>>(),
    percent_value: numeric('percent_value', { precision: 7, scale: 4 }),
    max_discount_by_currency: jsonb('max_discount_by_currency').$type<Record<string, string>>(),
    free_product_variant_ids: uuid('free_product_variant_ids').array(),
    voucher_template_id: uuid('voucher_template_id').references(() => voucher.id, {
      onDelete: 'set null',
    }),
    voucher_validity_days: integer('voucher_validity_days').notNull().default(90),
    min_order_by_currency: jsonb('min_order_by_currency').$type<Record<string, string>>(),
    redeem_in: text('redeem_in')
      .$type<(typeof LOYALTY_REWARD_REDEEM_IN)[number]>()
      .notNull()
      .default('both'),
    channel_ids: uuid('channel_ids').array(),
    tier_ids: uuid('tier_ids').array(),
    min_tier_rank: smallint('min_tier_rank'),
    max_per_member: integer('max_per_member'),
    limit_period: text('limit_period').$type<(typeof LOYALTY_LIMIT_PERIODS)[number]>(),
    stock_total: integer('stock_total'),
    redeemed_count: integer('redeemed_count').notNull().default(0),
    refund_points_on_expiry: boolean('refund_points_on_expiry').notNull().default(false),
    status: text('status')
      .$type<(typeof LOYALTY_REWARD_STATUSES)[number]>()
      .notNull()
      .default('active'),
    starts_at: timestamptz('starts_at'),
    ends_at: timestamptz('ends_at'),
    sort: integer('sort').notNull().default(0),
    image_asset_id: uuid('image_asset_id').references(() => asset.id, { onDelete: 'set null' }),
    fulfillment_instructions: text('fulfillment_instructions'),
  },
  (t) => [
    tenantIsolation('environment'),
    index('loyalty_reward_program').on(t.environment_id, t.program_id, t.status, t.sort),
    index('loyalty_reward_cost').on(t.environment_id, t.points_cost),
    check('loyalty_reward_type', sql`${t.reward_type} in (${inList(LOYALTY_REWARD_TYPES)})`),
    check('loyalty_reward_redeem_in', sql`${t.redeem_in} in (${inList(LOYALTY_REWARD_REDEEM_IN)})`),
    check('loyalty_reward_status', sql`${t.status} in (${inList(LOYALTY_REWARD_STATUSES)})`),
    check(
      'loyalty_reward_limit_period',
      sql`${t.limit_period} is null or ${t.limit_period} in (${inList(LOYALTY_LIMIT_PERIODS)})`,
    ),
    check(
      'loyalty_reward_numbers',
      sql`${t.points_cost} between 1 and 10000000 and ${t.voucher_validity_days} between 1 and 730 and (${t.percent_value} is null or ${t.percent_value} between 0.01 and 100) and (${t.max_per_member} is null or ${t.max_per_member} >= 1) and (${t.stock_total} is null or ${t.stock_total} >= 0) and ${t.redeemed_count} >= 0`,
    ),
    check(
      'loyalty_reward_text',
      sql`length(${t.name}) between 1 and 120 and (${t.description} is null or length(${t.description}) <= 1000) and (${t.fulfillment_instructions} is null or length(${t.fulfillment_instructions}) <= 2000)`,
    ),
  ],
);

export const LOYALTY_REDEMPTION_TYPES = [
  'checkout_points',
  'checkout_reward',
  'account_voucher',
  'gift_card',
  'store_credit',
  'custom',
] as const;
export type LoyaltyRedemptionType = (typeof LOYALTY_REDEMPTION_TYPES)[number];
export const LOYALTY_REDEMPTION_STATUSES = [
  'held',
  'committed',
  'issued',
  'used',
  'pending_fulfillment',
  'fulfilled',
  'released',
  'expired',
  'cancelled',
  'reversed',
  'partially_reversed',
] as const;
export type LoyaltyRedemptionStatus = (typeof LOYALTY_REDEMPTION_STATUSES)[number];

/** §5.10 `loyalty_redemption`: points spent on a reward (account) or at checkout (F20.9). */
export const loyaltyRedemption = pgTable(
  'loyalty_redemption',
  {
    ...standardColumns(),
    environment_id: environmentId().references(() => environment.id, { onDelete: 'cascade' }),
    program_id: uuid('program_id')
      .notNull()
      .references(() => loyaltyProgram.id),
    member_id: uuid('member_id')
      .notNull()
      .references(() => loyaltyMember.id),
    customer_id: uuid('customer_id')
      .notNull()
      .references(() => customer.id),
    reward_id: uuid('reward_id').references(() => loyaltyReward.id),
    redemption_type: text('redemption_type').$type<LoyaltyRedemptionType>().notNull(),
    status: text('status').$type<LoyaltyRedemptionStatus>().notNull(),
    points: integer('points').notNull(),
    points_restored: integer('points_restored').notNull().default(0),
    channel_id: uuid('channel_id').references(() => channel.id),
    currency: char('currency', { length: 3 }),
    discount_amount: numeric('discount_amount', { precision: 19, scale: 4 }),
    point_value_amount: numeric('point_value_amount', { precision: 19, scale: 4 }),
    checkout_id: uuid('checkout_id'),
    order_id: uuid('order_id'),
    voucher_code_id: uuid('voucher_code_id').references(() => voucherCode.id),
    /** The personal code handed to the shopper, for their list of redemptions (F20.8). */
    issued_code: text('issued_code'),
    gift_card_id: uuid('gift_card_id').references(() => giftCard.id),
    store_credit_account_id: uuid('store_credit_account_id').references(
      () => storeCreditAccount.id,
    ),
    selected_variant_id: uuid('selected_variant_id'),
    hold_expires_at: timestamptz('hold_expires_at'),
    issued_expires_at: timestamptz('issued_expires_at'),
    ledger_entry_id: uuid('ledger_entry_id').references(() => loyaltyPointsLedger.id),
    idempotency_key: text('idempotency_key').notNull(),
    fulfilled_note: text('fulfilled_note'),
    cancel_reason: text('cancel_reason'),
  },
  (t) => [
    tenantIsolation('environment'),
    uniqueIndex('loyalty_redemption_key').on(t.environment_id, t.idempotency_key),
    uniqueIndex('loyalty_redemption_held')
      .on(
        t.environment_id,
        t.checkout_id,
        t.redemption_type,
        sql`coalesce(${t.reward_id}, '00000000-0000-0000-0000-000000000000'::uuid)`,
      )
      .where(sql`${t.status} = 'held'`),
    index('loyalty_redemption_member').on(t.environment_id, t.member_id, t.created_at.desc()),
    index('loyalty_redemption_hold')
      .on(t.environment_id, t.status, t.hold_expires_at)
      .where(sql`${t.status} = 'held'`),
    index('loyalty_redemption_voucher_code').on(t.environment_id, t.voucher_code_id),
    index('loyalty_redemption_order').on(t.environment_id, t.order_id),
    index('loyalty_redemption_reward').on(t.environment_id, t.reward_id, t.member_id),
    check(
      'loyalty_redemption_type',
      sql`${t.redemption_type} in (${inList(LOYALTY_REDEMPTION_TYPES)})`,
    ),
    check(
      'loyalty_redemption_status',
      sql`${t.status} in (${inList(LOYALTY_REDEMPTION_STATUSES)})`,
    ),
    check(
      'loyalty_redemption_points',
      sql`${t.points} > 0 and ${t.points_restored} between 0 and ${t.points}`,
    ),
    check(
      'loyalty_redemption_text',
      sql`(${t.fulfilled_note} is null or length(${t.fulfilled_note}) <= 1000) and (${t.cancel_reason} is null or length(${t.cancel_reason}) <= 500)`,
    ),
  ],
);

export type LoyaltyRewardRow = typeof loyaltyReward.$inferSelect;
export type LoyaltyRedemptionRow = typeof loyaltyRedemption.$inferSelect;

// F20 §5.11–§5.13 referrals (slice F20.11, part 1): one referral program per environment, a code
// per referrer, and the referral of each friend with its state, fraud signals and rewards.

export const REFERRAL_PROGRAM_STATUSES = ['draft', 'active', 'paused', 'archived'] as const;
export type ReferralProgramStatus = (typeof REFERRAL_PROGRAM_STATUSES)[number];
export const REFERRAL_REWARD_TIMINGS = ['on_signup', 'on_qualification'] as const;
export const REFERRAL_CAP_PERIODS = ['month', 'year', 'lifetime'] as const;

/** §5.11.1 reward of one party. */
export type ReferralRewardConfig =
  | { type: 'points'; points: number }
  | { type: 'voucher'; voucher_template_id: string; validity_days: number }
  | { type: 'store_credit'; amount_by_currency: Record<string, string> }
  | { type: 'none' };

/** §5.11.2 fraud settings. */
export type ReferralFraudSettings = {
  block_disposable_email: boolean;
  normalize_email: boolean;
  checks: Record<string, boolean>;
  velocity: { max_referrals_per_referrer_per_day: number };
  weights: Record<string, number>;
  hold_threshold: number;
  reject_threshold: number;
  auto_reject: boolean;
};

export const referralProgram = pgTable(
  'referral_program',
  {
    environment_id: environmentId().references(() => environment.id, { onDelete: 'cascade' }),
    ...standardColumns(),
    loyalty_program_id: uuid('loyalty_program_id').references(() => loyaltyProgram.id),
    status: text('status').$type<ReferralProgramStatus>().notNull().default('draft'),
    referrer_reward: jsonb('referrer_reward').$type<ReferralRewardConfig>().notNull(),
    referee_reward: jsonb('referee_reward').$type<ReferralRewardConfig>().notNull(),
    referee_reward_timing: text('referee_reward_timing')
      .$type<(typeof REFERRAL_REWARD_TIMINGS)[number]>()
      .notNull()
      .default('on_signup'),
    min_order_by_currency: jsonb('min_order_by_currency').$type<Record<string, string>>(),
    require_return_window_passed: boolean('require_return_window_passed').notNull().default(true),
    qualification_window_days: integer('qualification_window_days').notNull().default(60),
    new_customers_only: boolean('new_customers_only').notNull().default(true),
    max_rewards_per_referrer: integer('max_rewards_per_referrer'),
    cap_period: text('cap_period').$type<(typeof REFERRAL_CAP_PERIODS)[number]>(),
    fraud_settings: jsonb('fraud_settings').$type<ReferralFraudSettings>().notNull(),
    code_prefix: text('code_prefix'),
    code_length: smallint('code_length').notNull().default(8),
    allow_vanity_codes: boolean('allow_vanity_codes').notNull().default(false),
    share_url_template: text('share_url_template')
      .notNull()
      .default('{storefront_url}/?ref={code}'),
    share_message: text('share_message'),
    allow_invites_by_email: boolean('allow_invites_by_email').notNull().default(false),
    terms_url: text('terms_url'),
  },
  (t) => [
    tenantIsolation('environment'),
    uniqueIndex('referral_program_live')
      .on(t.environment_id)
      .where(sql`${t.status} <> 'archived'`),
    check('referral_program_status', sql`${t.status} in (${inList(REFERRAL_PROGRAM_STATUSES)})`),
    check(
      'referral_program_timing',
      sql`${t.referee_reward_timing} in (${inList(REFERRAL_REWARD_TIMINGS)})`,
    ),
    check(
      'referral_program_cap',
      sql`(${t.cap_period} is null or ${t.cap_period} in (${inList(REFERRAL_CAP_PERIODS)})) and (${t.max_rewards_per_referrer} is null or ${t.max_rewards_per_referrer} >= 1)`,
    ),
    check(
      'referral_program_numbers',
      sql`${t.qualification_window_days} between 1 and 365 and ${t.code_length} between 6 and 16`,
    ),
    check(
      'referral_program_text',
      sql`(${t.code_prefix} is null or ${t.code_prefix} ~ '^[A-Z0-9]{0,6}$') and position('{code}' in ${t.share_url_template}) > 0 and (${t.share_message} is null or length(${t.share_message}) <= 500)`,
    ),
  ],
);

export const REFERRAL_CODE_STATUSES = ['active', 'disabled'] as const;

export const referralCode = pgTable(
  'referral_code',
  {
    environment_id: environmentId().references(() => environment.id, { onDelete: 'cascade' }),
    ...standardColumns(),
    referral_program_id: uuid('referral_program_id')
      .notNull()
      .references(() => referralProgram.id, { onDelete: 'cascade' }),
    customer_id: uuid('customer_id')
      .notNull()
      .references(() => customer.id, { onDelete: 'cascade' }),
    code: citext('code').notNull(),
    is_vanity: boolean('is_vanity').notNull().default(false),
    status: text('status')
      .$type<(typeof REFERRAL_CODE_STATUSES)[number]>()
      .notNull()
      .default('active'),
    click_count: integer('click_count').notNull().default(0),
    signup_count: integer('signup_count').notNull().default(0),
    qualified_count: integer('qualified_count').notNull().default(0),
    rewarded_count: integer('rewarded_count').notNull().default(0),
    last_click_at: timestamptz('last_click_at'),
  },
  (t) => [
    tenantIsolation('environment'),
    uniqueIndex('referral_code_code').on(t.environment_id, t.code),
    uniqueIndex('referral_code_customer')
      .on(t.environment_id, t.referral_program_id, t.customer_id)
      .where(sql`${t.status} = 'active' and ${t.is_vanity} = false`),
    index('referral_code_by_customer').on(t.environment_id, t.customer_id),
    check('referral_code_status', sql`${t.status} in (${inList(REFERRAL_CODE_STATUSES)})`),
    check('referral_code_format', sql`${t.code} ~ '^[A-Za-z0-9-]{4,32}$'`),
  ],
);

/** F20.11 part 2: invitations sent, for the limits per customer and per friend; no address is kept. */
export const referralInvitation = pgTable(
  'referral_invitation',
  {
    id: uuid('id').primaryKey().$defaultFn(newId),
    environment_id: environmentId().references(() => environment.id, { onDelete: 'cascade' }),
    referral_program_id: uuid('referral_program_id')
      .notNull()
      .references(() => referralProgram.id, { onDelete: 'cascade' }),
    customer_id: uuid('customer_id')
      .notNull()
      .references(() => customer.id, { onDelete: 'cascade' }),
    /** sha256 of the normalized e-mail (§8.11 `norm_email`). */
    email_hash: text('email_hash').notNull(),
    created_at: timestamptz('created_at').notNull().defaultNow(),
  },
  (t) => [
    tenantIsolation('environment'),
    index('referral_invitation_customer').on(t.environment_id, t.customer_id, t.created_at.desc()),
    index('referral_invitation_email').on(t.environment_id, t.email_hash, t.created_at.desc()),
  ],
);

export const REFERRAL_SOURCES = [
  'link',
  'code_at_signup',
  'code_at_checkout',
  'email_invite',
  'admin',
] as const;
export const REFERRAL_STATUSES = [
  'pending',
  'awaiting_qualification',
  'on_hold',
  'qualified',
  'rewarded',
  'rejected',
  'expired',
] as const;
export type ReferralStatus = (typeof REFERRAL_STATUSES)[number];
export const REFERRAL_REJECTED_REASONS = [
  'self_referral',
  'existing_customer',
  'fraud',
  'order_cancelled',
  'order_refunded',
  'below_minimum',
  'cap_reached',
  'expired',
  'manual',
] as const;
export type ReferralRejectedReason = (typeof REFERRAL_REJECTED_REASONS)[number];
export type ReferralFraudSignal = { signal: string; weight: number; detail: string | null };

export const referral = pgTable(
  'referral',
  {
    environment_id: environmentId().references(() => environment.id, { onDelete: 'cascade' }),
    ...standardColumns(),
    referral_program_id: uuid('referral_program_id')
      .notNull()
      .references(() => referralProgram.id, { onDelete: 'cascade' }),
    referral_code_id: uuid('referral_code_id')
      .notNull()
      .references(() => referralCode.id),
    referrer_customer_id: uuid('referrer_customer_id')
      .notNull()
      .references(() => customer.id),
    referee_customer_id: uuid('referee_customer_id').references(() => customer.id),
    referee_email: citext('referee_email'),
    referee_email_normalized: citext('referee_email_normalized'),
    source: text('source').$type<(typeof REFERRAL_SOURCES)[number]>().notNull(),
    status: text('status').$type<ReferralStatus>().notNull().default('pending'),
    qualifying_order_id: uuid('qualifying_order_id'),
    /** Currency of the qualifying order: the referrer's store credit is in it. */
    order_currency: char('order_currency', { length: 3 }),
    qualifies_at: timestamptz('qualifies_at'),
    qualified_at: timestamptz('qualified_at'),
    rewarded_at: timestamptz('rewarded_at'),
    rejected_at: timestamptz('rejected_at'),
    expires_at: timestamptz('expires_at').notNull(),
    fraud_score: smallint('fraud_score').notNull().default(0),
    fraud_signals: jsonb('fraud_signals').$type<ReferralFraudSignal[]>().notNull().default([]),
    review_decision: text('review_decision').$type<'approved' | 'rejected'>(),
    reviewed_by_type: text('reviewed_by_type').$type<ActorType>(),
    reviewed_by_id: text('reviewed_by_id'),
    review_note: text('review_note'),
    rejected_reason: text('rejected_reason').$type<ReferralRejectedReason>(),
    referrer_reward_snapshot: jsonb('referrer_reward_snapshot').$type<ReferralRewardConfig>(),
    referee_reward_snapshot: jsonb('referee_reward_snapshot').$type<ReferralRewardConfig>(),
    referrer_ledger_entry_id: uuid('referrer_ledger_entry_id').references(
      () => loyaltyPointsLedger.id,
    ),
    referee_ledger_entry_id: uuid('referee_ledger_entry_id').references(
      () => loyaltyPointsLedger.id,
    ),
    referrer_voucher_code_id: uuid('referrer_voucher_code_id').references(() => voucherCode.id),
    referee_voucher_code_id: uuid('referee_voucher_code_id').references(() => voucherCode.id),
    referrer_voucher_code: text('referrer_voucher_code'),
    referee_voucher_code: text('referee_voucher_code'),
    referrer_store_credit_amount: numeric('referrer_store_credit_amount', {
      precision: 19,
      scale: 4,
    }),
    referee_store_credit_amount: numeric('referee_store_credit_amount', {
      precision: 19,
      scale: 4,
    }),
    store_credit_currency: char('store_credit_currency', { length: 3 }),
    referee_reward_issued_at: timestamptz('referee_reward_issued_at'),
  },
  (t) => [
    tenantIsolation('environment'),
    uniqueIndex('referral_live_referee')
      .on(t.environment_id, t.referee_customer_id)
      .where(
        sql`${t.referee_customer_id} is not null and ${t.status} not in ('rejected', 'expired')`,
      ),
    uniqueIndex('referral_live_email')
      .on(t.environment_id, t.referee_email_normalized)
      .where(sql`${t.status} not in ('rejected', 'expired')`),
    index('referral_referrer').on(t.environment_id, t.referrer_customer_id, t.created_at.desc()),
    index('referral_due').on(t.environment_id, t.status, t.qualifies_at),
    index('referral_on_hold')
      .on(t.environment_id, t.status)
      .where(sql`${t.status} = 'on_hold'`),
    check('referral_source', sql`${t.source} in (${inList(REFERRAL_SOURCES)})`),
    check('referral_status', sql`${t.status} in (${inList(REFERRAL_STATUSES)})`),
    check(
      'referral_rejected_reason',
      sql`${t.rejected_reason} is null or ${t.rejected_reason} in (${inList(REFERRAL_REJECTED_REASONS)})`,
    ),
    check('referral_fraud_score', sql`${t.fraud_score} between 0 and 100`),
    check(
      'referral_review',
      sql`(${t.review_decision} is null or ${t.review_decision} in ('approved', 'rejected')) and (${t.review_note} is null or length(${t.review_note}) <= 1000)`,
    ),
  ],
);

export type ReferralProgramRow = typeof referralProgram.$inferSelect;
export type ReferralCodeRow = typeof referralCode.$inferSelect;
export type ReferralRow = typeof referral.$inferSelect;

// Translations (01 §12, F05 §8.6): the shopper-facing texts of the module, one row per locale, edited
// through the generic `translation.*` operations (registered in the API's translation registry).

const translationColumns = () => ({
  environment_id: environmentId().references(() => environment.id, { onDelete: 'cascade' }),
  locale: text('locale').notNull(),
  translated_by: text('translated_by', { enum: ['human', 'machine'] })
    .notNull()
    .default('human'),
  status: text('status', { enum: ['draft', 'published'] })
    .notNull()
    .default('published'),
  source_hash: text('source_hash').notNull(),
  updated_at: timestamptz('updated_at').notNull().defaultNow(),
});

export const loyaltyProgramTranslation = pgTable(
  'loyalty_program_translation',
  {
    ...translationColumns(),
    program_id: uuid('program_id')
      .notNull()
      .references(() => loyaltyProgram.id, { onDelete: 'cascade' }),
    name: text('name'),
    points_name: text('points_name'),
    points_name_singular: text('points_name_singular'),
  },
  (t) => [tenantIsolation('environment'), primaryKey({ columns: [t.program_id, t.locale] })],
);

export const loyaltyTierTranslation = pgTable(
  'loyalty_tier_translation',
  {
    ...translationColumns(),
    tier_id: uuid('tier_id')
      .notNull()
      .references(() => loyaltyTier.id, { onDelete: 'cascade' }),
    name: text('name'),
    description: text('description'),
  },
  (t) => [tenantIsolation('environment'), primaryKey({ columns: [t.tier_id, t.locale] })],
);

export const loyaltyEarnRuleTranslation = pgTable(
  'loyalty_earn_rule_translation',
  {
    ...translationColumns(),
    earn_rule_id: uuid('earn_rule_id')
      .notNull()
      .references(() => loyaltyEarnRule.id, { onDelete: 'cascade' }),
    name: text('name'),
    description: text('description'),
  },
  (t) => [tenantIsolation('environment'), primaryKey({ columns: [t.earn_rule_id, t.locale] })],
);

export const loyaltyRewardTranslation = pgTable(
  'loyalty_reward_translation',
  {
    ...translationColumns(),
    reward_id: uuid('reward_id')
      .notNull()
      .references(() => loyaltyReward.id, { onDelete: 'cascade' }),
    name: text('name'),
    description: text('description'),
  },
  (t) => [tenantIsolation('environment'), primaryKey({ columns: [t.reward_id, t.locale] })],
);

export const referralProgramTranslation = pgTable(
  'referral_program_translation',
  {
    ...translationColumns(),
    referral_program_id: uuid('referral_program_id')
      .notNull()
      .references(() => referralProgram.id, { onDelete: 'cascade' }),
    share_message: text('share_message'),
  },
  (t) => [
    tenantIsolation('environment'),
    primaryKey({ columns: [t.referral_program_id, t.locale] }),
  ],
);
