// F20 §9.2–§9.3 loyalty program, channels and members (slice F20.1). Operation names have two
// parts (`loyalty_program.get` for the spec's `loyalty.program.get`). Handlers: apps/api/src/loyalty.
import { z } from 'zod';
import { eventRegistry } from '../events.js';
import { listInput, listOutput } from '../list.js';
import { registry } from './registry.js';

const Ref = z.string().min(1).max(100);
const Timestamp = z.iso.datetime({ offset: true });
const Money = z.string().regex(/^\d{1,15}(\.\d{1,4})?$/);
const Decimal = z.string().regex(/^\d{1,8}(\.\d{1,4})?$/);
const Currency = z.string().regex(/^[A-Z]{3}$/);
/** A query-string boolean: GET parameters arrive as the strings `true` and `false`. */
const QueryBoolean = z.preprocess(
  (value) => (value === 'true' ? true : value === 'false' ? false : value),
  z.boolean(),
);

export const LOYALTY_PROGRAM_STATUS_VALUES = ['draft', 'active', 'paused', 'archived'] as const;
export const LOYALTY_MEMBER_STATUS_VALUES = ['active', 'suspended', 'opted_out', 'closed'] as const;
export const LOYALTY_ENROLLMENT_SOURCE_VALUES = [
  'auto_signup',
  'storefront_opt_in',
  'admin',
  'import',
  'journey',
  'checkout',
  'referral',
  'api',
] as const;

/** §5.1 program settings that `loyalty_program.create` / `.update` take. */
const ProgramSettingsShape = {
  name: z.string().trim().min(1).max(120),
  points_name: z.string().trim().min(1).max(32),
  points_name_singular: z.string().trim().min(1).max(32),
  enrollment_mode: z.enum(['automatic', 'opt_in']),
  require_marketing_consent_to_enroll: z.boolean(),
  allow_guest_earning_claim: z.boolean(),
  guest_claim_lookback_days: z.number().int().min(0).max(365),
  earn_basis_tax_mode: z.enum(['net', 'gross']),
  earn_include_shipping: z.boolean(),
  earn_exclude_gift_card_tender: z.boolean(),
  earn_exclude_store_credit_tender: z.boolean(),
  earn_excluded_product_kinds: z.array(z.string().min(1).max(40)).max(20),
  earn_trigger: z.enum(['order_paid', 'order_fulfilled']),
  rounding_mode: z.enum(['floor', 'round_half_up', 'ceil']),
  pending_mode: z.enum(['immediate', 'fixed_days', 'return_window']),
  pending_days: z.number().int().min(0).max(365),
  delivery_fallback_days: z.number().int().min(1).max(90),
  expiry_policy: z.enum(['none', 'fixed_lot', 'inactivity']),
  expiry_months: z.number().int().min(1).max(120).nullable(),
  inactivity_months: z.number().int().min(1).max(60).nullable(),
  inactivity_activity_types: z
    .array(z.enum(['earn_purchase', 'earn_any', 'redeem', 'login']))
    .min(1)
    .max(4),
  expiry_warning_days: z.array(z.number().int().min(1).max(180)).max(5),
  negative_balance_policy: z.enum(['allow_debt', 'clamp_to_zero']),
  max_points_per_order: z.number().int().positive().nullable(),
  max_balance: z.number().int().positive().nullable(),
  restore_points_on_order_cancel: z.boolean(),
  restore_points_on_refund: z.boolean(),
  restored_expired_grace_days: z.number().int().min(0).max(365),
  tier_metric: z.enum(['points', 'spend', 'orders']),
  tier_period: z.enum(['rolling_12_months', 'calendar_year', 'lifetime']),
  tier_count_adjustments: z.boolean(),
  tier_spend_currency: Currency.nullable(),
  tier_retention_months: z.number().int().min(1).max(36),
  tier_grace_days: z.number().int().min(0).max(365),
  tier_downgrade_mode: z.enum(['one_level', 'to_qualified', 'never']),
  liability_currency: Currency,
  liability_point_value_amount: Money,
  expected_breakage_percent: Decimal.nullable(),
  terms_url: z.url().max(2000).nullable(),
  description: z.record(z.string(), z.unknown()).nullable(),
};

export const LoyaltyProgramChannelSchema = z.object({
  channel_id: z.string(),
  currency: z.string(),
  is_enabled: z.boolean(),
  is_redemption_enabled: z.boolean(),
  earn_points_per_unit: z.string(),
  point_value_amount: z.string(),
  min_redeem_points: z.number().int(),
  redeem_step_points: z.number().int(),
  max_redeem_percent_of_order: z.string(),
  min_order_amount_for_redeem: z.string().nullable(),
  /** `earn_points_per_unit × point_value_amount` as a percentage (§5.2 note). */
  return_rate_percent: z.string(),
  version: z.number().int(),
  updated_at: Timestamp,
});
export type LoyaltyProgramChannel = z.infer<typeof LoyaltyProgramChannelSchema>;

export const LoyaltyProgramSchema = z.object(ProgramSettingsShape).extend({
  id: z.string(),
  status: z.enum(LOYALTY_PROGRAM_STATUS_VALUES),
  terms_url: z.string().nullable(),
  launched_at: Timestamp.nullable(),
  paused_at: Timestamp.nullable(),
  channels: z.array(LoyaltyProgramChannelSchema),
  member_counts: z.record(z.enum(LOYALTY_MEMBER_STATUS_VALUES), z.number().int()),
  metadata: z.record(z.string(), z.unknown()),
  version: z.number().int(),
  created_at: Timestamp,
  updated_at: Timestamp,
});
export type LoyaltyProgram = z.infer<typeof LoyaltyProgramSchema>;

const ChannelInputShape = {
  channel_id: Ref,
  earn_points_per_unit: Decimal.optional(),
  point_value_amount: Money,
  min_redeem_points: z.number().int().min(0).optional(),
  redeem_step_points: z.number().int().min(1).optional(),
  max_redeem_percent_of_order: Decimal.optional(),
  min_order_amount_for_redeem: Money.nullable().optional(),
  is_enabled: z.boolean().optional(),
  is_redemption_enabled: z.boolean().optional(),
};

const ProgramCreateInput = z
  .object(ProgramSettingsShape)
  .partial()
  .extend({
    name: ProgramSettingsShape.name,
    liability_currency: Currency,
    liability_point_value_amount: Money,
    channels: z.array(z.object(ChannelInputShape)).max(50).optional(),
  });

export const loyaltyProgramGet = registry.define({
  name: 'loyalty_program.get',
  surface: 'admin',
  kind: 'read_action',
  title: 'Get the loyalty program',
  summary:
    'The loyalty program of the environment with its channels and member counts by status. NOT_FOUND until one is created.',
  input: z.object({}),
  output: LoyaltyProgramSchema,
  permissions: ['loyalty:read'],
  http: { method: 'GET', path: '/loyalty/program' },
});

export const loyaltyProgramCreate = registry.define({
  name: 'loyalty_program.create',
  surface: 'admin',
  kind: 'create',
  title: 'Create the loyalty program',
  summary:
    'Creates the one loyalty program of the environment, as a draft (LOYALTY_PROGRAM_EXISTS for a second one), with its channel economics. Unset settings take the §5.1 defaults.',
  input: ProgramCreateInput,
  output: LoyaltyProgramSchema,
  permissions: ['loyalty:write'],
  http: { method: 'POST', path: '/loyalty/program', success: 201 },
});

export const loyaltyProgramUpdate = registry.define({
  name: 'loyalty_program.update',
  surface: 'admin',
  kind: 'update',
  title: 'Update the loyalty program',
  summary:
    'Changes program settings; `expected_version` guards concurrent edits. The status changes through activate, pause, resume and archive.',
  input: z
    .object(ProgramSettingsShape)
    .partial()
    .extend({ expected_version: z.number().int().optional() }),
  output: LoyaltyProgramSchema,
  permissions: ['loyalty:write'],
  http: { method: 'PATCH', path: '/loyalty/program' },
});

export const loyaltyProgramActivate = registry.define({
  name: 'loyalty_program.activate',
  surface: 'admin',
  kind: 'action',
  title: 'Activate the loyalty program',
  summary:
    'Starts a draft program (BR-F20-01: at least one enabled channel; the liability currency and value are set). With `backfill_existing_customers` and automatic enrollment, every registered customer becomes a member. `backfill_historical_orders_days` (0–365, needs that enrollment) also credits their paid orders of the last days, as available points; the points job does it in the background.',
  input: z.object({
    backfill_existing_customers: z.boolean().default(false),
    backfill_historical_orders_days: z.number().int().min(0).max(365).default(0),
  }),
  output: LoyaltyProgramSchema.extend({ enrolled_count: z.number().int() }),
  permissions: ['loyalty:write'],
  http: { method: 'POST', path: '/loyalty/program/activate', success: 200 },
});

const ProgramStateInput = z.object({ reason: z.string().max(500).optional() });

export const loyaltyProgramPause = registry.define({
  name: 'loyalty_program.pause',
  surface: 'admin',
  kind: 'action',
  title: 'Pause the loyalty program',
  summary: 'Stops new earning and redemption of an active program (BR-F20-02).',
  input: ProgramStateInput,
  output: LoyaltyProgramSchema,
  permissions: ['loyalty:write'],
  http: { method: 'POST', path: '/loyalty/program/pause', success: 200 },
});

export const loyaltyProgramResume = registry.define({
  name: 'loyalty_program.resume',
  surface: 'admin',
  kind: 'action',
  title: 'Resume the loyalty program',
  summary: 'Makes a paused program active again.',
  input: ProgramStateInput,
  output: LoyaltyProgramSchema,
  permissions: ['loyalty:write'],
  http: { method: 'POST', path: '/loyalty/program/resume', success: 200 },
});

export const loyaltyProgramArchive = registry.define({
  name: 'loyalty_program.archive',
  surface: 'admin',
  kind: 'action',
  title: 'Archive the loyalty program',
  summary:
    'Ends an active or paused program for good. Refused with DEPENDENCY while members hold points, unless `force`.',
  input: z.object({ force: z.boolean().default(false) }),
  output: LoyaltyProgramSchema,
  permissions: ['loyalty:write'],
  destructive: true,
  http: { method: 'POST', path: '/loyalty/program/archive', success: 200 },
});

export const loyaltyProgramChannelUpsert = registry.define({
  name: 'loyalty_program_channel.upsert',
  surface: 'admin',
  kind: 'action',
  title: 'Set the loyalty economics of a channel',
  summary:
    'Creates or changes the earn rate, point value and redemption limits of a channel; the currency is the channel’s.',
  input: z.object(ChannelInputShape),
  output: LoyaltyProgramChannelSchema,
  permissions: ['loyalty:write'],
  http: { method: 'PUT', path: '/loyalty/program/channels/{channel_id}', success: 200 },
});

export const loyaltyProgramChannelDelete = registry.define({
  name: 'loyalty_program_channel.delete',
  surface: 'admin',
  kind: 'delete',
  title: 'Remove a channel from the loyalty program',
  summary: 'The channel no longer earns or redeems points.',
  input: z.object({ channel_id: Ref }),
  output: z.object({ deleted: z.boolean() }),
  permissions: ['loyalty:write'],
  destructive: true,
  http: { method: 'DELETE', path: '/loyalty/program/channels/{channel_id}', success: 200 },
});

export const LoyaltyMemberSchema = z.object({
  id: z.string(),
  customer_id: z.string(),
  customer: z
    .object({
      email: z.string(),
      first_name: z.string().nullable(),
      last_name: z.string().nullable(),
    })
    .nullable(),
  status: z.enum(LOYALTY_MEMBER_STATUS_VALUES),
  enrolled_at: Timestamp,
  enrollment_source: z.enum(LOYALTY_ENROLLMENT_SOURCE_VALUES),
  suspended_reason: z.string().nullable(),
  opted_out_at: Timestamp.nullable(),
  closed_at: Timestamp.nullable(),
  balance_available: z.number().int(),
  balance_pending: z.number().int(),
  balance_held: z.number().int(),
  points_debt: z.number().int(),
  lifetime_points_earned: z.number().int(),
  lifetime_points_redeemed: z.number().int(),
  lifetime_points_expired: z.number().int(),
  tier_id: z.string().nullable(),
  tier_achieved_at: Timestamp.nullable(),
  tier_valid_until: z.string().nullable(),
  tier_grace_until: z.string().nullable(),
  tier_locked_until: z.string().nullable(),
  tier_qualifying_value: z.string(),
  next_expiry_on: z.string().nullable(),
  next_expiry_points: z.number().int().nullable(),
  last_activity_at: Timestamp.nullable(),
  version: z.number().int(),
  created_at: Timestamp,
  updated_at: Timestamp,
});
export type LoyaltyMember = z.infer<typeof LoyaltyMemberSchema>;

export const loyaltyMemberList = registry.define({
  name: 'loyalty_member.list',
  surface: 'admin',
  kind: 'list',
  title: 'List loyalty members',
  summary:
    'Members of the program with their balances, newest first (§9.3). Narrow by `status`, `customer_id`, `tier_id`, `has_debt`, available balance (`balance_min`, `balance_max`), points expiring within `expiring_within_days`, enrollment and last activity days (UTC, inclusive) and `search` (name or email, needs `customers:read`). Sort by `created_at`, `enrolled_at`, `balance_available`, `lifetime_points_earned` or `last_activity_at`. The customer name and email come with `customers:read`.',
  input: listInput({
    status: z.enum(LOYALTY_MEMBER_STATUS_VALUES).optional(),
    customer_id: Ref.optional(),
    tier_id: Ref.optional(),
    has_debt: QueryBoolean.optional(),
    balance_min: z.coerce.number().int().min(-10_000_000).max(1_000_000_000).optional(),
    balance_max: z.coerce.number().int().min(-10_000_000).max(1_000_000_000).optional(),
    expiring_within_days: z.coerce.number().int().min(1).max(365).optional(),
    enrolled_from: z.iso.date().optional(),
    enrolled_to: z.iso.date().optional(),
    last_activity_from: z.iso.date().optional(),
    last_activity_to: z.iso.date().optional(),
  }),
  output: listOutput(LoyaltyMemberSchema),
  permissions: ['loyalty:read'],
  http: { method: 'GET', path: '/loyalty/members' },
});

export const loyaltyMemberGet = registry.define({
  name: 'loyalty_member.get',
  surface: 'admin',
  kind: 'get',
  title: 'Get a loyalty member',
  summary: 'A member by its id (`lmb_…`) or by `customer_id`.',
  input: z.object({ id: Ref.optional(), customer_id: Ref.optional() }),
  output: LoyaltyMemberSchema,
  permissions: ['loyalty:read'],
  http: { method: 'GET', path: '/loyalty/member' },
});

export const loyaltyMemberEnroll = registry.define({
  name: 'loyalty_member.enroll',
  surface: 'admin',
  kind: 'action',
  title: 'Enroll a customer in the loyalty program',
  summary:
    'Makes a registered customer a member (INVALID for a guest profile, BR-F20-03); an opted-out member comes back active with a zero balance. Enrolling an active member answers it unchanged.',
  input: z.object({
    customer_id: Ref,
    source: z.enum(['admin', 'import', 'journey', 'api']).default('admin'),
  }),
  output: LoyaltyMemberSchema,
  permissions: ['loyalty:write'],
  http: { method: 'POST', path: '/loyalty/members/enroll', success: 200 },
});

export const loyaltyMemberSuspend = registry.define({
  name: 'loyalty_member.suspend',
  surface: 'admin',
  kind: 'action',
  title: 'Suspend a loyalty member',
  summary: 'Stops earning and redemption of an active member (BR-F20-05).',
  input: z.object({ id: Ref, reason: z.string().trim().min(1).max(500) }),
  output: LoyaltyMemberSchema,
  permissions: ['loyalty:write'],
  http: { method: 'POST', path: '/loyalty/members/{id}/suspend', success: 200 },
});

export const loyaltyMemberReactivate = registry.define({
  name: 'loyalty_member.reactivate',
  surface: 'admin',
  kind: 'action',
  title: 'Reactivate a loyalty member',
  summary: 'Makes a suspended member active again.',
  input: z.object({ id: Ref }),
  output: LoyaltyMemberSchema,
  permissions: ['loyalty:write'],
  http: { method: 'POST', path: '/loyalty/members/{id}/reactivate', success: 200 },
});

export const loyaltyMemberOptOut = registry.define({
  name: 'loyalty_member.opt_out',
  surface: 'admin',
  kind: 'action',
  title: 'Opt a member out of the loyalty program',
  summary:
    'Takes an active member out of the program (BR-F20-04). The whole balance expires, unless `expire_balance` is false: then the points stay on the member, cannot be used while opted out, still expire by their date and are there again on re-enrollment.',
  input: z.object({ id: Ref, expire_balance: z.boolean().default(true) }),
  output: LoyaltyMemberSchema,
  permissions: ['loyalty:write'],
  http: { method: 'POST', path: '/loyalty/members/{id}/opt-out', success: 200 },
});

// ---------------------------------------------------------------------------------------------
// Events (§10.1)

const ProgramEventData = z.object({
  program_id: z.string(),
  status: z.enum(LOYALTY_PROGRAM_STATUS_VALUES),
  name: z.string(),
  reason: z.string().nullable(),
});
const SAMPLE_PROGRAM = {
  program_id: 'lpg_4fQx2',
  status: 'active' as const,
  name: 'Stars Club',
  reason: null,
};

const programEvent = (type: string, description: string) =>
  eventRegistry.define({
    type,
    emitterModule: 'F20',
    subjectType: 'loyalty_program',
    description,
    data: ProgramEventData,
    sample: SAMPLE_PROGRAM,
    requiredPermission: 'loyalty:read',
  });

export const loyaltyProgramCreated = programEvent(
  'loyalty.program.created',
  'The loyalty program was created (as a draft).',
);
export const loyaltyProgramUpdated = programEvent(
  'loyalty.program.updated',
  'Loyalty program settings or channel economics changed; `changes` lists them.',
);
export const loyaltyProgramActivated = programEvent(
  'loyalty.program.activated',
  'The loyalty program went live.',
);
export const loyaltyProgramPaused = programEvent(
  'loyalty.program.paused',
  'The loyalty program was paused: no earning or redemption.',
);
export const loyaltyProgramResumed = programEvent(
  'loyalty.program.resumed',
  'A paused loyalty program is active again.',
);
export const loyaltyProgramArchived = programEvent(
  'loyalty.program.archived',
  'The loyalty program ended.',
);

const MemberEventData = z.object({
  member_id: z.string(),
  customer_id: z.string(),
  status: z.enum(LOYALTY_MEMBER_STATUS_VALUES),
  enrollment_source: z.enum(LOYALTY_ENROLLMENT_SOURCE_VALUES),
  reason: z.string().nullable(),
});
const SAMPLE_MEMBER = {
  member_id: 'lmb_7Hk2',
  customer_id: 'cus_2Lm9',
  status: 'active' as const,
  enrollment_source: 'auto_signup' as const,
  reason: null,
};

const memberEvent = (type: string, description: string) =>
  eventRegistry.define({
    type,
    emitterModule: 'F20',
    subjectType: 'loyalty_member',
    description,
    data: MemberEventData,
    sample: SAMPLE_MEMBER,
    requiredPermission: 'loyalty:read',
  });

export const loyaltyMemberEnrolled = memberEvent(
  'loyalty.member.enrolled',
  'A customer joined the loyalty program (sign-up, opt-in, admin, import).',
);
export const loyaltyMemberSuspended = memberEvent(
  'loyalty.member.suspended',
  'A member was suspended: no earning or redemption.',
);
export const loyaltyMemberReactivated = memberEvent(
  'loyalty.member.reactivated',
  'A suspended member is active again.',
);
export const loyaltyMemberOptedOut = memberEvent(
  'loyalty.member.opted_out',
  'A member left the loyalty program.',
);
export const loyaltyMemberClosed = memberEvent(
  'loyalty.member.closed',
  'The customer account of a member was deleted; the membership is closed (BR-F20-06).',
);

// ---------------------------------------------------------------------------------------------
// F20.2 ledger, lots and adjustments (§9.3)

export const LOYALTY_LEDGER_ENTRY_TYPE_VALUES = [
  'earn',
  'earn_reversal',
  'redeem',
  'redeem_reversal',
  'expire',
  'adjust',
  'import',
  'debt_settlement',
] as const;
export const LOYALTY_LEDGER_SOURCE_TYPE_VALUES = [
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
export const LOYALTY_LOT_STATUS_VALUES = [
  'pending',
  'available',
  'consumed',
  'expired',
  'reversed',
] as const;
/** BR-F20-50: the reasons of a manual adjustment; `other` needs a note of 10 characters. */
export const LOYALTY_ADJUST_REASON_VALUES = [
  'goodwill',
  'correction',
  'compensation',
  'promotion',
  'migration',
  'fraud',
  'automation',
  'import',
  'other',
] as const;

const BalanceAfter = z.object({
  available: z.number().int(),
  pending: z.number().int(),
  held: z.number().int(),
});

export const LoyaltyLedgerEntrySchema = z.object({
  id: z.string(),
  member_id: z.string(),
  customer_id: z.string(),
  entry_type: z.enum(LOYALTY_LEDGER_ENTRY_TYPE_VALUES),
  points: z.number().int(),
  credit_status: z.enum(['pending', 'available']).nullable(),
  lot_id: z.string().nullable(),
  lot_allocations: z.array(z.object({ lot_id: z.string(), points: z.number().int() })).nullable(),
  unallocated_points: z.number().int(),
  debt_repaid_points: z.number().int(),
  source_type: z.enum(LOYALTY_LEDGER_SOURCE_TYPE_VALUES),
  source_id: z.string().nullable(),
  order_id: z.string().nullable(),
  related_entry_id: z.string().nullable(),
  reason_code: z.string().nullable(),
  note: z.string().nullable(),
  is_note_public: z.boolean(),
  breakdown: z.record(z.string(), z.unknown()).nullable(),
  balance_after_available: z.number().int(),
  balance_after_pending: z.number().int(),
  actor: z.object({ type: z.string(), id: z.string().nullable() }),
  occurred_at: Timestamp,
});
export type LoyaltyLedgerEntry = z.infer<typeof LoyaltyLedgerEntrySchema>;

export const LoyaltyLotSchema = z.object({
  id: z.string(),
  member_id: z.string(),
  ledger_entry_id: z.string(),
  source_type: z.enum(LOYALTY_LEDGER_SOURCE_TYPE_VALUES),
  points_original: z.number().int(),
  points_remaining: z.number().int(),
  points_reversed: z.number().int(),
  points_expired: z.number().int(),
  status: z.enum(LOYALTY_LOT_STATUS_VALUES),
  earned_at: Timestamp,
  available_at: Timestamp.nullable(),
  expires_at: Timestamp.nullable(),
  closed_at: Timestamp.nullable(),
});
export type LoyaltyLot = z.infer<typeof LoyaltyLotSchema>;

const AdjustInput = z.object({
  customer_id: Ref,
  points: z
    .number()
    .int()
    .min(-1_000_000)
    .max(1_000_000)
    .refine((value) => value !== 0),
  reason_code: z.enum(LOYALTY_ADJUST_REASON_VALUES),
  note: z.string().trim().max(500).optional(),
  is_note_public: z.boolean().default(false),
  available_immediately: z.boolean().default(true),
  expires_in_days: z.number().int().min(1).max(3650).optional(),
  allow_debt: z.boolean().default(false),
  idempotency_key: z.string().min(1).max(200).optional(),
  source_type: z.enum(['admin', 'journey', 'api', 'import']).default('admin'),
});

export const loyaltyPointsAdjust = registry.define({
  name: 'loyalty_points.adjust',
  surface: 'admin',
  kind: 'action',
  title: 'Adjust loyalty points',
  summary:
    'Adds (points > 0) or removes (points < 0) points of a member with a reason (BR-F20-50; `other` needs a note of at least 10 characters). Removal consumes the oldest-expiring points first and fails with LOYALTY_INSUFFICIENT_POINTS unless `allow_debt`. The same `idempotency_key` answers the first result.',
  input: AdjustInput,
  output: z.object({ ledger_entry_id: z.string(), balance_after: BalanceAfter }),
  permissions: ['loyalty:adjust_points'],
  destructive: true,
  http: { method: 'POST', path: '/loyalty/points/adjust', success: 200 },
});

export const LOYALTY_ADJUST_BULK_MAX = 100;

export const loyaltyPointsAdjustBulk = registry.define({
  name: 'loyalty_points.adjust_bulk',
  surface: 'admin',
  kind: 'action',
  title: 'Adjust loyalty points of several members',
  summary:
    'Up to 100 adjustments of the shape of `loyalty_points.adjust`, each on its own: a refused item answers its error in `results` and leaves the others in place.',
  input: z.object({ items: z.array(AdjustInput).min(1).max(LOYALTY_ADJUST_BULK_MAX) }),
  output: z.object({
    succeeded: z.number().int(),
    failed: z.number().int(),
    results: z.array(
      z.object({
        index: z.number().int(),
        ok: z.boolean(),
        ledger_entry_id: z.string().nullable(),
        balance_after: BalanceAfter.nullable(),
        error: z
          .object({
            code: z.string(),
            field: z.string().nullable(),
            reason: z.string().nullable(),
          })
          .nullable(),
      }),
    ),
  }),
  permissions: ['loyalty:adjust_points'],
  destructive: true,
  http: { method: 'POST', path: '/loyalty/points/adjust-bulk', success: 200 },
});

export const loyaltyLedgerList = registry.define({
  name: 'loyalty_ledger.list',
  surface: 'admin',
  kind: 'list',
  title: 'List loyalty ledger entries',
  summary:
    'Points movements, newest first, of a member (`member_id` or `customer_id`), or of the program narrowed by `entry_type`, `source_type` or `order_id`.',
  input: listInput({
    member_id: Ref.optional(),
    customer_id: Ref.optional(),
    entry_type: z.enum(LOYALTY_LEDGER_ENTRY_TYPE_VALUES).optional(),
    source_type: z.enum(LOYALTY_LEDGER_SOURCE_TYPE_VALUES).optional(),
    order_id: Ref.optional(),
  }),
  output: listOutput(LoyaltyLedgerEntrySchema),
  permissions: ['loyalty:read'],
  http: { method: 'GET', path: '/loyalty/ledger' },
});

export const loyaltyLotList = registry.define({
  name: 'loyalty_lot.list',
  surface: 'admin',
  kind: 'read_action',
  title: 'List the points lots of a member',
  summary:
    'The lots of a member in FIFO order (soonest expiry first): original, remaining, status, availability and expiry.',
  input: z.object({
    member_id: Ref,
    status: z.array(z.enum(LOYALTY_LOT_STATUS_VALUES)).max(5).optional(),
  }),
  output: z.object({ items: z.array(LoyaltyLotSchema) }),
  permissions: ['loyalty:read'],
  http: { method: 'POST', path: '/loyalty/lots', success: 200 },
});

export const loyaltyMemberRecalculate = registry.define({
  name: 'loyalty_member.recalculate',
  surface: 'admin',
  kind: 'action',
  title: 'Recalculate a member balance',
  summary:
    'Rebuilds the balance caches of a member from its lots and lifetime totals from the ledger; answers the member.',
  input: z.object({ id: Ref }),
  output: LoyaltyMemberSchema,
  permissions: ['loyalty:write'],
  http: { method: 'POST', path: '/loyalty/members/{id}/recalculate', success: 200 },
});

export const loyaltyPointsAdjusted = eventRegistry.define({
  type: 'loyalty.points_adjusted',
  emitterModule: 'F20',
  subjectType: 'loyalty_member',
  description:
    'Points of a member were added or removed by staff, an API client, a journey or an import.',
  data: z.object({
    member_id: z.string(),
    customer_id: z.string(),
    ledger_entry_id: z.string(),
    points: z.number().int(),
    reason_code: z.string().nullable(),
    note_public: z.string().nullable(),
    source_type: z.string(),
    source_id: z.string().nullable(),
    balance_after: BalanceAfter,
  }),
  sample: {
    member_id: 'lmb_7Hk2',
    customer_id: 'cus_2Lm9',
    ledger_entry_id: 'lle_9Qw1',
    points: 250,
    reason_code: 'goodwill',
    note_public: null,
    source_type: 'admin',
    source_id: null,
    balance_after: { available: 1440, pending: 0, held: 0 },
  },
  requiredPermission: 'loyalty:read',
});

export const loyaltyPointsExpired = eventRegistry.define({
  type: 'loyalty.points_expired',
  emitterModule: 'F20',
  subjectType: 'loyalty_member',
  description: 'Points of a member expired (lot expiry, inactivity, opt-out, closed account).',
  data: z.object({
    member_id: z.string(),
    customer_id: z.string(),
    points: z.number().int(),
    reason: z.enum(['lot_expiry', 'inactivity', 'opt_out', 'account_closed', 'program_archived']),
    lot_ids: z.array(z.string()),
    balance_after: BalanceAfter,
  }),
  sample: {
    member_id: 'lmb_7Hk2',
    customer_id: 'cus_2Lm9',
    points: 120,
    reason: 'opt_out',
    lot_ids: ['llt_3Xa'],
    balance_after: { available: 0, pending: 0, held: 0 },
  },
  requiredPermission: 'loyalty:read',
});

export const loyaltyPointsAvailable = eventRegistry.define({
  type: 'loyalty.points_available',
  emitterModule: 'F20',
  subjectType: 'loyalty_member',
  description: 'A pending points lot of a member became spendable (release job).',
  data: z.object({
    member_id: z.string(),
    customer_id: z.string(),
    lot_id: z.string(),
    ledger_entry_id: z.string(),
    points: z.number().int(),
    expires_at: z.string().nullable(),
    order_id: z.string().nullable(),
    balance_after: z.object({ available: z.number().int(), pending: z.number().int() }),
  }),
  sample: {
    member_id: 'lmb_7Hk2',
    customer_id: 'cus_2Lm9',
    lot_id: 'llt_3Xa',
    ledger_entry_id: 'lle_9Qw1',
    points: 120,
    expires_at: '2027-12-19T23:59:59.999Z',
    order_id: null,
    balance_after: { available: 1560, pending: 0 },
  },
  requiredPermission: 'loyalty:read',
});

export const loyaltyPointsExpiring = eventRegistry.define({
  type: 'loyalty.points_expiring',
  emitterModule: 'F20',
  subjectType: 'loyalty_member',
  description:
    'Points of a member expire on `expires_on`; one per member, expiry date and warning offset (BR-F20-56).',
  data: z.object({
    member_id: z.string(),
    customer_id: z.string(),
    points: z.number().int(),
    expires_on: z.string(),
    days_before: z.number().int(),
    balance_available: z.number().int(),
    balance_value: z.object({ amount: z.string(), currency: z.string() }),
  }),
  sample: {
    member_id: 'lmb_7Hk2',
    customer_id: 'cus_2Lm9',
    points: 300,
    expires_on: '2027-12-19',
    days_before: 30,
    balance_available: 1440,
    balance_value: { amount: '14.40', currency: 'BAM' },
  },
  requiredPermission: 'loyalty:read',
});

export const loyaltyPointsEarned = eventRegistry.define({
  type: 'loyalty.points_earned',
  emitterModule: 'F20',
  subjectType: 'loyalty_member',
  description:
    'A member earned points (purchase or another earn rule), pending until `available_at` or available now.',
  data: z.object({
    member_id: z.string(),
    customer_id: z.string(),
    ledger_entry_id: z.string(),
    points: z.number().int(),
    status: z.enum(['pending', 'available']),
    earn_rule_id: z.string().nullable(),
    rule_type: z.string(),
    source_type: z.string(),
    source_id: z.string().nullable(),
    order_id: z.string().nullable(),
    available_at: z.string().nullable(),
    expires_at: z.string().nullable(),
    breakdown_summary: z
      .object({
        basis: z.string(),
        currency: z.string(),
        multipliers: z.array(z.record(z.string(), z.unknown())),
      })
      .nullable(),
    balance_after: z.object({ available: z.number().int(), pending: z.number().int() }),
  }),
  sample: {
    member_id: 'lmb_7Hk2',
    customer_id: 'cus_2Lm9',
    ledger_entry_id: 'lle_9Qw1',
    points: 412,
    status: 'pending',
    earn_rule_id: null,
    rule_type: 'purchase',
    source_type: 'order',
    source_id: 'ord_2KqX7mQ2nWc9RtYb1KzLpE',
    order_id: 'ord_2KqX7mQ2nWc9RtYb1KzLpE',
    available_at: '2026-12-19T10:00:00.000Z',
    expires_at: null,
    breakdown_summary: { basis: '412.50', currency: 'BAM', multipliers: [] },
    balance_after: { available: 1240, pending: 722 },
  },
  requiredPermission: 'loyalty:read',
});

export const loyaltyPointsReversed = eventRegistry.define({
  type: 'loyalty.points_reversed',
  emitterModule: 'F20',
  subjectType: 'loyalty_member',
  description:
    'Earned points were taken back (order cancelled or refunded) or redeemed points restored.',
  data: z.object({
    member_id: z.string(),
    customer_id: z.string(),
    ledger_entry_id: z.string(),
    related_entry_id: z.string().nullable(),
    points: z.number().int(),
    direction: z.enum(['earn_reversed', 'redemption_restored']),
    reason: z.enum([
      'order_cancelled',
      'order_refunded',
      'order_edited',
      'return_completed',
      'review_removed',
      'redemption_cancelled',
      'voucher_expired',
    ]),
    order_id: z.string().nullable(),
    refund_id: z.string().nullable(),
    debt_after: z.number().int(),
    balance_after: z.object({ available: z.number().int(), pending: z.number().int() }),
  }),
  sample: {
    member_id: 'lmb_7Hk2',
    customer_id: 'cus_2Lm9',
    ledger_entry_id: 'lle_4Rt8',
    related_entry_id: 'lle_9Qw1',
    points: 206,
    direction: 'earn_reversed',
    reason: 'order_refunded',
    order_id: 'ord_2KqX7mQ2nWc9RtYb1KzLpE',
    refund_id: 'rfd_8Hh2',
    debt_after: 0,
    balance_after: { available: 1240, pending: 516 },
  },
  requiredPermission: 'loyalty:read',
});

// ---------------------------------------------------------------------------------------------
// F20.10 storefront (§9.6), part 1: program, my summary, join, leave, my points history

const PointsMoney = z.object({ amount: z.string(), currency: z.string() });

/** F20.6: a tier as the shop shows it (public benefits only). */
export const StorefrontLoyaltyTierSchema = z.object({
  id: z.string(),
  name: z.string(),
  description: z.string().nullable(),
  rank: z.number().int(),
  threshold_value: z.string(),
  earn_multiplier: z.string(),
  color_hex: z.string().nullable(),
  icon_asset_id: z.string().nullable(),
  is_invite_only: z.boolean(),
  benefits: z.object({
    free_shipping: z.boolean(),
    early_access_hours: z.number().int().nullable(),
    birthday_points: z.number().int().nullable(),
    custom_perks: z.array(z.object({ title: z.string(), description: z.string().nullable() })),
  }),
});
export type StorefrontLoyaltyTier = z.infer<typeof StorefrontLoyaltyTierSchema>;

export const StorefrontLoyaltyProgramSchema = z.object({
  name: z.string(),
  points_name: z.string(),
  points_name_singular: z.string(),
  enrollment_mode: z.enum(['automatic', 'opt_in']),
  earn_rate: z.object({ points_per_unit: z.string(), currency: z.string() }),
  point_value: PointsMoney,
  ways_to_earn: z.array(
    z.object({
      rule_id: z.string().nullable(),
      rule_type: z.string(),
      name: z.string().nullable(),
      description: z.string().nullable(),
      points_per_unit: z.string().nullable(),
      points: z.number().int().nullable(),
      multiplier: z.string().nullable(),
      ends_at: z.string().nullable(),
      /** What the shopper does for it (`social_follow`): the page to open, its network and label. */
      action: z
        .object({
          url: z.string().nullable(),
          network: z.string().nullable(),
          cta: z.string().nullable(),
        })
        .nullable(),
    }),
  ),
  tier_metric: z.enum(['points', 'spend', 'orders']),
  tier_period: z.enum(['rolling_12_months', 'calendar_year', 'lifetime']),
  tiers: z.array(StorefrontLoyaltyTierSchema),
  rewards: z.array(z.lazy(() => StorefrontLoyaltyRewardSchema)),
  terms_url: z.string().nullable(),
  description: z.record(z.string(), z.unknown()).nullable(),
});

export const LoyaltySummarySchema = z.object({
  program: z.object({ points_name: z.string(), points_name_singular: z.string() }),
  status: z.enum(LOYALTY_MEMBER_STATUS_VALUES),
  balance_available: z.number().int(),
  balance_pending: z.number().int(),
  balance_held: z.number().int(),
  points_debt: z.number().int(),
  lifetime_points: z.number().int(),
  balance_value: PointsMoney.nullable(),
  tier: StorefrontLoyaltyTierSchema.extend({
    achieved_at: Timestamp.nullable(),
    valid_until: z.string().nullable(),
    grace_until: z.string().nullable(),
    qualifying_value: z.string(),
    metric: z.enum(['points', 'spend', 'orders']),
  }).nullable(),
  next_tier: z
    .object({
      tier: StorefrontLoyaltyTierSchema,
      remaining_value: z.string(),
      progress_percent: z.number().int().min(0).max(100),
    })
    .nullable(),
  points_expiring_next: z.object({ points: z.number().int(), expires_on: z.string() }).nullable(),
  pending_schedule: z.array(
    z.object({
      points: z.number().int(),
      available_on: z.string().nullable(),
      order_id: z.string().nullable(),
    }),
  ),
  referral: z.record(z.string(), z.unknown()).nullable(),
  rewards_available: z.array(
    z.object({ id: z.string(), name: z.string(), points_cost: z.number().int() }),
  ),
  earn_preview: z.record(z.string(), z.number().int()),
  /** `social_follow` rules the member has already been given points for (`ler_…`). */
  claimed_rule_ids: z.array(z.string()),
});
export type LoyaltySummary = z.infer<typeof LoyaltySummarySchema>;

export const LoyaltyLedgerMineSchema = z.object({
  id: z.string(),
  occurred_at: Timestamp,
  entry_type: z.enum(LOYALTY_LEDGER_ENTRY_TYPE_VALUES),
  points: z.number().int(),
  status: z.enum(['pending', 'available']).nullable(),
  reason_code: z.string().nullable(),
  note: z.string().nullable(),
  order_id: z.string().nullable(),
  available_at: Timestamp.nullable(),
  expires_at: Timestamp.nullable(),
});

export const storefrontLoyaltyProgram = registry.define({
  name: 'storefront_loyalty.program',
  surface: 'storefront',
  kind: 'get',
  title: 'Get the loyalty program',
  summary:
    'What the shop shows about its loyalty program: names, how points are earned in the channel and what a point is worth. LOYALTY_PROGRAM_INACTIVE when no program runs. `tiers` is the active tier ladder (invite-only tiers included, marked); `rewards` the rewards of the channel that are live now.',
  input: z.object({ channel: Ref }),
  output: StorefrontLoyaltyProgramSchema,
  permissions: [],
  http: { method: 'GET', path: '/loyalty/program' },
});

export const storefrontLoyaltyMe = registry.define({
  name: 'storefront_loyalty.me',
  surface: 'storefront',
  kind: 'get',
  title: 'Get my loyalty summary',
  summary:
    "The signed-in shopper's points: balances, value in the channel's currency, next expiry and the pending schedule. LOYALTY_NOT_MEMBER when they have not joined.",
  input: z.object({ channel: Ref.optional() }),
  output: LoyaltySummarySchema,
  permissions: [],
  http: { method: 'GET', path: '/loyalty/me' },
});

export const storefrontLoyaltyEnroll = registry.define({
  name: 'storefront_loyalty.enroll',
  surface: 'storefront',
  kind: 'action',
  title: 'Join the loyalty program',
  summary:
    'The signed-in shopper joins the program (`accept_terms` must be true). Joining again answers the summary; a shopper who left joins again.',
  input: z.object({ accept_terms: z.literal(true), channel: Ref.optional() }),
  output: LoyaltySummarySchema,
  permissions: [],
  http: { method: 'POST', path: '/loyalty/me/enroll', success: 200 },
});

export const storefrontLoyaltyClaimSocial = registry.define({
  name: 'storefront_loyalty.claim_social',
  surface: 'storefront',
  kind: 'action',
  title: 'Claim points for a social follow',
  summary:
    'The signed-in member says they followed the page of a live `social_follow` rule and gets its points, once per rule (BR-F20-15, honour system). Claiming again answers 0 points. LOYALTY_RULE_INVALID for any other rule.',
  input: z.object({ rule_id: Ref }),
  output: z.object({ ledger_entry_id: z.string().nullable(), points: z.number().int() }),
  permissions: [],
  http: { method: 'POST', path: '/loyalty/me/social-follows', success: 200 },
});

export const storefrontLoyaltyOptOut = registry.define({
  name: 'storefront_loyalty.opt_out',
  surface: 'storefront',
  kind: 'action',
  title: 'Leave the loyalty program',
  summary:
    'The signed-in shopper leaves the program (`confirm` must be true); their remaining points expire (BR-F20-04).',
  input: z.object({ confirm: z.literal(true) }),
  output: z.object({ ok: z.literal(true) }),
  permissions: [],
  destructive: true,
  http: { method: 'POST', path: '/loyalty/me/opt-out', success: 200 },
});

export const storefrontLoyaltyLedger = registry.define({
  name: 'storefront_loyalty.ledger',
  surface: 'storefront',
  kind: 'list',
  title: 'List my points history',
  summary:
    "The signed-in shopper's points movements, newest first; notes only when they are public.",
  input: listInput({ entry_type: z.enum(LOYALTY_LEDGER_ENTRY_TYPE_VALUES).optional() }),
  output: listOutput(LoyaltyLedgerMineSchema),
  permissions: [],
  http: { method: 'GET', path: '/loyalty/me/ledger' },
});

// ---------------------------------------------------------------------------------------------
// F20.4 earn rules (§5.6, §9.3), part 1

export const LOYALTY_EARN_RULE_TYPE_VALUES = [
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

const ProductSelector = z
  .object({
    product_ids: z.array(Ref).max(500).optional(),
    variant_ids: z.array(Ref).max(500).optional(),
    category_ids: z.array(Ref).max(100).optional(),
    collection_ids: z.array(Ref).max(100).optional(),
    brand_ids: z.array(Ref).max(100).optional(),
    tag_ids: z.array(Ref).max(100).optional(),
  })
  .strict();

export const LoyaltyRuleConditionsSchema = z
  .object({
    channel_ids: z.array(Ref).max(50).optional(),
    tier_ids: z.array(Ref).max(20).optional(),
    segment_ids: z.array(Ref).max(20).optional(),
    min_order_amount: z.record(z.string().length(3), Money).optional(),
    products: z
      .object({ include: ProductSelector.optional(), exclude: ProductSelector.optional() })
      .strict()
      .optional(),
    order_number_in_lifetime: z
      .object({ op: z.enum(['eq', 'gte', 'lte']), value: z.number().int().min(1) })
      .optional(),
    review: z.record(z.string(), z.unknown()).optional(),
    event: z.record(z.string(), z.unknown()).optional(),
    birthday: z.record(z.string(), z.unknown()).optional(),
    anniversary: z.record(z.string(), z.unknown()).optional(),
    social: z.record(z.string(), z.unknown()).optional(),
  })
  .strict();

export const LoyaltyEarnRuleSchema = z.object({
  id: z.string(),
  name: z.string(),
  description: z.string().nullable(),
  rule_type: z.enum(LOYALTY_EARN_RULE_TYPE_VALUES),
  award_mode: z.enum(['fixed', 'per_currency_unit', 'multiplier']),
  points_fixed: z.number().int().nullable(),
  points_per_unit_override: z.string().nullable(),
  multiplier: z.string().nullable(),
  scope: z.enum(['order', 'line']),
  conditions: LoyaltyRuleConditionsSchema,
  stacking: z.enum(['max', 'multiply']),
  priority: z.number().int(),
  is_active: z.boolean(),
  starts_at: Timestamp.nullable(),
  ends_at: Timestamp.nullable(),
  cap_count_per_member: z.number().int().nullable(),
  cap_points_per_member: z.number().int().nullable(),
  cap_period: z.enum(['day', 'week', 'month', 'year', 'lifetime']).nullable(),
  budget_points_total: z.number().int().nullable(),
  awarded_points_total: z.number().int(),
  awarded_count: z.number().int(),
  pending_override: z.enum(['program_default', 'immediate']),
  expiry_months_override: z.number().int().nullable(),
  show_in_storefront: z.boolean(),
  storefront_action: z.record(z.string(), z.unknown()).nullable(),
  is_system: z.boolean(),
  version: z.number().int(),
  created_at: Timestamp,
  updated_at: Timestamp,
});
export type LoyaltyEarnRule = z.infer<typeof LoyaltyEarnRuleSchema>;

const RuleFields = {
  name: z.string().trim().min(1).max(120),
  description: z.string().trim().max(500).nullable().optional(),
  award_mode: z.enum(['fixed', 'per_currency_unit', 'multiplier']),
  points_fixed: z.number().int().min(1).max(1_000_000).nullable().optional(),
  points_per_unit_override: Decimal.nullable().optional(),
  multiplier: Decimal.nullable().optional(),
  scope: z.enum(['order', 'line']).optional(),
  conditions: LoyaltyRuleConditionsSchema.optional(),
  stacking: z.enum(['max', 'multiply']).optional(),
  priority: z.number().int().min(0).max(10_000).optional(),
  is_active: z.boolean().optional(),
  starts_at: Timestamp.nullable().optional(),
  ends_at: Timestamp.nullable().optional(),
  cap_count_per_member: z.number().int().min(1).nullable().optional(),
  cap_points_per_member: z.number().int().min(1).nullable().optional(),
  cap_period: z.enum(['day', 'week', 'month', 'year', 'lifetime']).nullable().optional(),
  budget_points_total: z.number().int().min(1).nullable().optional(),
  pending_override: z.enum(['program_default', 'immediate']).optional(),
  expiry_months_override: z.number().int().min(1).max(120).nullable().optional(),
  show_in_storefront: z.boolean().optional(),
  storefront_action: z.record(z.string(), z.unknown()).nullable().optional(),
};

export const loyaltyEarnRuleList = registry.define({
  name: 'loyalty_earn_rule.list',
  surface: 'admin',
  kind: 'list',
  title: 'List loyalty earn rules',
  summary:
    'The earn rules of the program by priority: the system purchase rule, purchase multipliers and bonuses, and the other ways to earn. Narrow by `rule_type`, `is_active` or `active_at` (rules whose window contains it).',
  input: listInput({
    rule_type: z.enum(LOYALTY_EARN_RULE_TYPE_VALUES).optional(),
    is_active: z.boolean().optional(),
    active_at: Timestamp.optional(),
  }),
  output: listOutput(LoyaltyEarnRuleSchema),
  permissions: ['loyalty:read'],
  http: { method: 'GET', path: '/loyalty/earn-rules' },
});

export const loyaltyEarnRuleGet = registry.define({
  name: 'loyalty_earn_rule.get',
  surface: 'admin',
  kind: 'get',
  title: 'Get a loyalty earn rule',
  summary: 'One earn rule by id (`ler_…`).',
  input: z.object({ id: Ref }),
  output: LoyaltyEarnRuleSchema,
  permissions: ['loyalty:read'],
  http: { method: 'GET', path: '/loyalty/earn-rules/{id}' },
});

export const loyaltyEarnRuleCreate = registry.define({
  name: 'loyalty_earn_rule.create',
  surface: 'admin',
  kind: 'create',
  title: 'Create a loyalty earn rule',
  summary:
    'Adds an earn rule. Purchase rules are multipliers (order or line scope), per-unit rates (line scope) or fixed bonuses; the other types award fixed points (LOYALTY_RULE_INVALID otherwise). Campaign windows are evaluated against the order placement time.',
  input: z.object({ rule_type: z.enum(LOYALTY_EARN_RULE_TYPE_VALUES), ...RuleFields }),
  output: LoyaltyEarnRuleSchema,
  permissions: ['loyalty:write'],
  http: { method: 'POST', path: '/loyalty/earn-rules', success: 201 },
});

export const loyaltyEarnRuleUpdate = registry.define({
  name: 'loyalty_earn_rule.update',
  surface: 'admin',
  kind: 'update',
  title: 'Update a loyalty earn rule',
  summary:
    'Changes an earn rule; `expected_version` guards concurrent edits. Of the system purchase rule only the rate (`points_per_unit_override`), name and description change.',
  input: z.object({
    id: Ref,
    expected_version: z.number().int().optional(),
    ...RuleFields,
    name: RuleFields.name.optional(),
    award_mode: RuleFields.award_mode.optional(),
  }),
  output: LoyaltyEarnRuleSchema,
  permissions: ['loyalty:write'],
  http: { method: 'PATCH', path: '/loyalty/earn-rules/{id}' },
});

export const LoyaltyEarnRulePreviewSchema = z.object({
  order_id: z.string(),
  currency: z.string(),
  /** What the order's points are computed from, after exclusions (§8.1). */
  basis_total: z.string(),
  /** The tier of the order's customer, when they are a member with one. */
  tier: z.object({ tier_id: z.string(), multiplier: z.string() }).nullable(),
  /** Whether the previewed rule applies to the order (its conditions and window match). */
  applies: z.boolean(),
  points: z.number().int(),
  /** The order's points without the previewed rule. */
  points_without_rule: z.number().int(),
  entries: z.array(
    z.object({
      /** Null for the previewed rule when it is not saved yet. */
      rule_id: z.string().nullable(),
      name: z.string(),
      points: z.number().int(),
      is_previewed: z.boolean(),
      caps_applied: z.array(z.string()),
    }),
  ),
});
export type LoyaltyEarnRulePreview = z.infer<typeof LoyaltyEarnRulePreviewSchema>;

export const loyaltyEarnRulePreview = registry.define({
  name: 'loyalty_earn_rule.preview',
  surface: 'admin',
  kind: 'action',
  title: 'Preview a loyalty earn rule',
  summary:
    'What an existing order would earn with this rule (saved or not) next to the other live rules, and without it. Nothing is written. `id` previews changes to a saved rule. Only `purchase` and `first_order` rules depend on an order; the others are refused with LOYALTY_RULE_INVALID. Per-member caps and budgets count what was already awarded.',
  input: z.object({
    id: Ref.optional(),
    order_id: Ref,
    rule_type: z.enum(LOYALTY_EARN_RULE_TYPE_VALUES),
    ...RuleFields,
  }),
  output: LoyaltyEarnRulePreviewSchema,
  permissions: ['loyalty:read', 'orders:read'],
  http: { method: 'POST', path: '/loyalty/earn-rules/preview', success: 200 },
});

export const loyaltyEarnRuleDelete = registry.define({
  name: 'loyalty_earn_rule.delete',
  surface: 'admin',
  kind: 'delete',
  title: 'Delete a loyalty earn rule',
  summary:
    'Removes an earn rule; a rule that already awarded points is deactivated instead (its ledger history stays). The system purchase rule cannot be deleted (DEPENDENCY).',
  input: z.object({ id: Ref }),
  output: z.object({ id: z.string(), deleted: z.boolean(), is_active: z.boolean() }),
  permissions: ['loyalty:write'],
  destructive: true,
  http: { method: 'DELETE', path: '/loyalty/earn-rules/{id}' },
});

const earnRuleEvent = (type: string, description: string) =>
  eventRegistry.define({
    type,
    emitterModule: 'F20',
    subjectType: 'loyalty_earn_rule',
    description,
    data: z.object({
      id: z.string(),
      name: z.string(),
      rule_type: z.string(),
      award_mode: z.string(),
      is_active: z.boolean(),
    }),
    sample: {
      id: 'ler_winter_x2',
      name: 'Winter ×2',
      rule_type: 'purchase',
      award_mode: 'multiplier',
      is_active: true,
    },
    requiredPermission: 'loyalty:read',
  });

export const loyaltyEarnRuleCreated = earnRuleEvent(
  'loyalty.earn_rule.created',
  'An earn rule was added to the loyalty program.',
);
export const loyaltyEarnRuleUpdated = earnRuleEvent(
  'loyalty.earn_rule.updated',
  'An earn rule changed (also when it was deactivated instead of deleted).',
);
export const loyaltyEarnRuleDeleted = earnRuleEvent(
  'loyalty.earn_rule.deleted',
  'An earn rule that never awarded points was deleted.',
);

export const loyaltyEarnRuleBudgetExhausted = eventRegistry.define({
  type: 'loyalty.earn_rule.budget_exhausted',
  emitterModule: 'F20',
  subjectType: 'loyalty_earn_rule',
  description: 'An earn rule used up its points budget and was deactivated (BR-F20-17).',
  data: z.object({ earn_rule_id: z.string(), budget_points_total: z.number().int() }),
  sample: { earn_rule_id: 'ler_winter_x2', budget_points_total: 100000 },
  requiredPermission: 'loyalty:read',
});

// ---------------------------------------------------------------------------------------------
// F20.6 tiers (§5.3, §5.4, §8.7, §9.2), part 1

export const LOYALTY_TIER_REASON_VALUES = [
  'qualification',
  'grace_expired',
  'period_reset',
  'manual',
  'program_change',
  'import',
] as const;

export const LoyaltyTierBenefitsSchema = z
  .object({
    free_shipping: z
      .object({
        enabled: z.boolean(),
        channel_ids: z.array(Ref).max(50).optional(),
        min_order_amount: z.record(z.string(), Money).optional(),
        shipping_method_ids: z.array(Ref).max(50).optional(),
      })
      .optional(),
    early_access: z
      .object({
        enabled: z.boolean(),
        collection_ids: z.array(Ref).max(50).optional(),
        hours_before: z.number().int().min(1).max(720),
      })
      .optional(),
    birthday_gift: z
      .object({
        enabled: z.boolean(),
        points: z.number().int().min(0).max(100_000),
        reward_id: Ref.nullable().optional(),
      })
      .optional(),
    signup_bonus_on_reach: z.object({ points: z.number().int().min(1).max(1_000_000) }).optional(),
    custom_perks: z
      .array(
        z.object({
          title: z.string().trim().min(1).max(120),
          description: z.string().trim().max(500).nullable().optional(),
          icon: z.string().max(40).nullable().optional(),
        }),
      )
      .max(20)
      .optional(),
  })
  .strict();

export const LoyaltyTierSchema = z.object({
  id: z.string(),
  name: z.string(),
  description: z.string().nullable(),
  rank: z.number().int(),
  threshold_value: z.string(),
  retention_threshold_value: z.string().nullable(),
  is_invite_only: z.boolean(),
  earn_multiplier: z.string(),
  benefits: LoyaltyTierBenefitsSchema,
  color_hex: z.string().nullable(),
  icon_asset_id: z.string().nullable(),
  /** BR-F20-46: the F13 shipping promotion that gives this tier free shipping (`prm_…`). */
  free_shipping_promotion_id: z.string().nullable(),
  status: z.enum(['active', 'archived']),
  member_count: z.number().int(),
  version: z.number().int(),
  created_at: Timestamp,
  updated_at: Timestamp,
});
export type LoyaltyTier = z.infer<typeof LoyaltyTierSchema>;

const TierFields = {
  name: z.string().trim().min(1).max(64),
  description: z.string().trim().max(1000).nullable().optional(),
  threshold_value: Money,
  retention_threshold_value: Money.nullable().optional(),
  is_invite_only: z.boolean().optional(),
  earn_multiplier: Decimal.optional(),
  benefits: LoyaltyTierBenefitsSchema.optional(),
  color_hex: z
    .string()
    .regex(/^#[0-9A-Fa-f]{6}$/)
    .nullable()
    .optional(),
  /** An image of the media library (`ast_…`) shown with the tier. */
  icon_asset_id: Ref.nullable().optional(),
};

export const loyaltyTierList = registry.define({
  name: 'loyalty_tier.list',
  surface: 'admin',
  kind: 'list',
  title: 'List loyalty tiers',
  summary:
    'The tier ladder of the program by rank, with the number of members in each tier. Archived tiers only with `status: archived`.',
  input: listInput({ status: z.enum(['active', 'archived']).optional() }),
  output: listOutput(LoyaltyTierSchema),
  permissions: ['loyalty:read'],
  http: { method: 'GET', path: '/loyalty/tiers' },
});

export const loyaltyTierGet = registry.define({
  name: 'loyalty_tier.get',
  surface: 'admin',
  kind: 'get',
  title: 'Get a loyalty tier',
  summary: 'One tier by id (`ltr_…`) with its member count.',
  input: z.object({ id: Ref }),
  output: LoyaltyTierSchema,
  permissions: ['loyalty:read'],
  http: { method: 'GET', path: '/loyalty/tiers/{id}' },
});

export const loyaltyTierCreate = registry.define({
  name: 'loyalty_tier.create',
  surface: 'admin',
  kind: 'create',
  title: 'Create a loyalty tier',
  summary:
    'Adds a tier; its rank follows from the threshold (the base tier has threshold 0 and rank 0, BR-F20-40). The first tier must be the base tier, and thresholds are unique (LOYALTY_TIER_INVALID). Members are placed in the new ladder at once: upgrades apply, nobody is downgraded (BR-F20-44).',
  input: z.object(TierFields),
  output: LoyaltyTierSchema,
  permissions: ['loyalty:write'],
  http: { method: 'POST', path: '/loyalty/tiers', success: 201 },
});

export const loyaltyTierUpdate = registry.define({
  name: 'loyalty_tier.update',
  surface: 'admin',
  kind: 'update',
  title: 'Update a loyalty tier',
  summary:
    'Changes a tier; `expected_version` guards concurrent edits. A threshold change re-ranks the ladder and re-evaluates members (upgrades only, BR-F20-44). The base tier keeps threshold 0.',
  input: z.object({
    id: Ref,
    expected_version: z.number().int().optional(),
    ...TierFields,
    name: TierFields.name.optional(),
    threshold_value: TierFields.threshold_value.optional(),
  }),
  output: LoyaltyTierSchema,
  permissions: ['loyalty:write'],
  http: { method: 'PATCH', path: '/loyalty/tiers/{id}' },
});

export const loyaltyTierArchive = registry.define({
  name: 'loyalty_tier.archive',
  surface: 'admin',
  kind: 'action',
  title: 'Archive a loyalty tier',
  summary:
    'Retires a tier. Its members move to `move_members_to_tier_id` (default: the next lower tier) with a `lateral` history entry. The base tier cannot be archived while other tiers exist (DEPENDENCY).',
  input: z.object({ id: Ref, move_members_to_tier_id: Ref.optional() }),
  output: LoyaltyTierSchema,
  permissions: ['loyalty:write'],
  destructive: true,
  http: { method: 'POST', path: '/loyalty/tiers/{id}/archive', success: 200 },
});

export const loyaltyTierReevaluate = registry.define({
  name: 'loyalty_tier.reevaluate',
  surface: 'admin',
  kind: 'action',
  title: 'Re-evaluate loyalty tiers',
  summary:
    'Recomputes the qualifying value of every member and applies the upgrades it earns (reason `program_change`); downgrades wait for validity and grace (BR-F20-44).',
  input: z.object({}),
  output: z.object({ evaluated: z.number().int(), upgraded: z.number().int() }),
  permissions: ['loyalty:write'],
  http: { method: 'POST', path: '/loyalty/tiers/reevaluate', success: 200 },
});

export const loyaltyMemberSetTier = registry.define({
  name: 'loyalty_member.set_tier',
  surface: 'admin',
  kind: 'action',
  title: "Set a loyalty member's tier",
  summary:
    'Assigns a tier by hand (invite-only tiers included) and locks it until `locked_until` (at most 3 years ahead, BR-F20-43): the daily job does not downgrade a locked member, qualification can still upgrade.',
  input: z.object({
    id: Ref,
    tier_id: Ref,
    locked_until: z.iso.date(),
    note: z.string().trim().max(500).optional(),
  }),
  output: LoyaltyMemberSchema,
  permissions: ['loyalty:write'],
  http: { method: 'POST', path: '/loyalty/members/{id}/tier', success: 200 },
});

export const LoyaltyTierHistorySchema = z.object({
  id: z.string(),
  from_tier: z.object({ id: z.string(), name: z.string(), rank: z.number().int() }).nullable(),
  to_tier: z.object({ id: z.string(), name: z.string(), rank: z.number().int() }),
  direction: z.enum(['initial', 'upgrade', 'downgrade', 'lateral']),
  reason: z.enum(LOYALTY_TIER_REASON_VALUES),
  qualifying_value: z.string().nullable(),
  locked_until: z.string().nullable(),
  note: z.string().nullable(),
  occurred_at: Timestamp,
});

export const loyaltyMemberTierHistory = registry.define({
  name: 'loyalty_member.tier_history',
  surface: 'admin',
  kind: 'list',
  title: "List a loyalty member's tier changes",
  summary: 'The tier timeline of a member, newest first (§5.4).',
  input: listInput({ member_id: Ref }),
  output: listOutput(LoyaltyTierHistorySchema),
  permissions: ['loyalty:read'],
  http: { method: 'GET', path: '/loyalty/members/{member_id}/tier-history' },
});

const TierRef = z.object({ id: z.string(), name: z.string(), rank: z.number().int() });

const tierEvent = (type: string, description: string) =>
  eventRegistry.define({
    type,
    emitterModule: 'F20',
    subjectType: 'loyalty_tier',
    description,
    data: z.object({
      id: z.string(),
      name: z.string(),
      rank: z.number().int(),
      threshold_value: z.string(),
      status: z.string(),
    }),
    sample: { id: 'ltr_gold', name: 'Gold', rank: 2, threshold_value: '3000', status: 'active' },
    requiredPermission: 'loyalty:read',
  });

export const loyaltyTierCreated = tierEvent(
  'loyalty.tier.created',
  'A tier was added to the loyalty program.',
);
export const loyaltyTierUpdated = tierEvent('loyalty.tier.updated', 'A loyalty tier changed.');
export const loyaltyTierArchived = tierEvent(
  'loyalty.tier.archived',
  'A loyalty tier was retired; its members moved to another tier.',
);

export const loyaltyTierChanged = eventRegistry.define({
  type: 'loyalty.tier_changed',
  emitterModule: 'F20',
  subjectType: 'loyalty_member',
  description:
    'A member moved to another tier: qualification upgrade, downgrade after grace, manual assignment or a program change.',
  data: z.object({
    member_id: z.string(),
    customer_id: z.string(),
    old_tier: TierRef.nullable(),
    new_tier: TierRef,
    direction: z.enum(['initial', 'upgrade', 'downgrade', 'lateral']),
    reason: z.enum(LOYALTY_TIER_REASON_VALUES),
    qualifying_value: z.string(),
    metric: z.enum(['points', 'spend', 'orders']),
    period_end: z.string().nullable(),
    valid_until: z.string().nullable(),
    benefits: z.object({
      earn_multiplier: z.string(),
      free_shipping: z.boolean(),
      early_access_hours: z.number().int().nullable(),
      custom_perks: z.array(z.string()),
    }),
  }),
  sample: {
    member_id: 'lmb_7Hq',
    customer_id: 'cus_2Wd',
    old_tier: { id: 'ltr_silver', name: 'Silver', rank: 1 },
    new_tier: { id: 'ltr_gold', name: 'Gold', rank: 2 },
    direction: 'upgrade',
    reason: 'qualification',
    qualifying_value: '3042',
    metric: 'points',
    period_end: '2027-12-02',
    valid_until: '2027-12-02',
    benefits: {
      earn_multiplier: '1.500',
      free_shipping: true,
      early_access_hours: 48,
      custom_perks: ['Priority support'],
    },
  },
  requiredPermission: 'loyalty:read',
});

export const loyaltyTierGraceStarted = eventRegistry.define({
  type: 'loyalty.tier_grace_started',
  emitterModule: 'F20',
  subjectType: 'loyalty_member',
  description:
    'A member no longer qualifies for their tier after its validity; the grace period before a downgrade started (BR-F20-42).',
  data: z.object({
    member_id: z.string(),
    customer_id: z.string(),
    tier: TierRef,
    grace_until: z.string(),
    qualifying_value: z.string(),
    required_value: z.string(),
  }),
  sample: {
    member_id: 'lmb_7Hq',
    customer_id: 'cus_2Wd',
    tier: { id: 'ltr_gold', name: 'Gold', rank: 2 },
    grace_until: '2028-01-02',
    qualifying_value: '1500',
    required_value: '3000',
  },
  requiredPermission: 'loyalty:read',
});

// ---------------------------------------------------------------------------------------------
// F20.8 rewards catalog and account redemption (§5.7, §5.10, §8.8, §9.3, §9.6), part 1

export const LOYALTY_REWARD_TYPE_VALUES = [
  'fixed_amount_off',
  'percent_off',
  'free_shipping',
  'free_product',
  'gift_card',
  'store_credit',
  'custom',
] as const;
export const LOYALTY_REDEMPTION_TYPE_VALUES = [
  'checkout_points',
  'checkout_reward',
  'account_voucher',
  'gift_card',
  'store_credit',
  'custom',
] as const;
export const LOYALTY_REDEMPTION_STATUS_VALUES = [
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
const LimitPeriod = z.enum(['day', 'week', 'month', 'year', 'lifetime']);
const ByCurrency = z.record(Currency, Money);

export const LoyaltyRewardSchema = z.object({
  id: z.string(),
  name: z.string(),
  description: z.string().nullable(),
  reward_type: z.enum(LOYALTY_REWARD_TYPE_VALUES),
  points_cost: z.number().int(),
  value_by_currency: z.record(z.string(), z.string()).nullable(),
  percent_value: z.string().nullable(),
  max_discount_by_currency: z.record(z.string(), z.string()).nullable(),
  free_product_variant_ids: z.array(z.string()),
  voucher_template_id: z.string().nullable(),
  voucher_validity_days: z.number().int(),
  min_order_by_currency: z.record(z.string(), z.string()).nullable(),
  redeem_in: z.enum(['account', 'checkout', 'both']),
  channel_ids: z.array(z.string()).nullable(),
  tier_ids: z.array(z.string()).nullable(),
  min_tier_rank: z.number().int().nullable(),
  max_per_member: z.number().int().nullable(),
  limit_period: LimitPeriod.nullable(),
  stock_total: z.number().int().nullable(),
  redeemed_count: z.number().int(),
  refund_points_on_expiry: z.boolean(),
  status: z.enum(['active', 'inactive', 'archived']),
  starts_at: Timestamp.nullable(),
  ends_at: Timestamp.nullable(),
  sort: z.number().int(),
  fulfillment_instructions: z.string().nullable(),
  image_asset_id: z.string().nullable(),
  version: z.number().int(),
  created_at: Timestamp,
  updated_at: Timestamp,
});
export type LoyaltyReward = z.infer<typeof LoyaltyRewardSchema>;

const RewardFields = {
  name: z.string().trim().min(1).max(120),
  description: z.string().trim().max(1000).nullable().optional(),
  points_cost: z.number().int().min(1).max(10_000_000),
  value_by_currency: ByCurrency.nullable().optional(),
  percent_value: Decimal.nullable().optional(),
  max_discount_by_currency: ByCurrency.nullable().optional(),
  free_product_variant_ids: z.array(Ref).max(20).optional(),
  voucher_validity_days: z.number().int().min(1).max(730).optional(),
  min_order_by_currency: ByCurrency.nullable().optional(),
  redeem_in: z.enum(['account', 'checkout', 'both']).optional(),
  channel_ids: z.array(Ref).max(50).nullable().optional(),
  tier_ids: z.array(Ref).max(20).nullable().optional(),
  min_tier_rank: z.number().int().min(0).max(20).nullable().optional(),
  max_per_member: z.number().int().min(1).nullable().optional(),
  limit_period: LimitPeriod.nullable().optional(),
  stock_total: z.number().int().min(0).nullable().optional(),
  refund_points_on_expiry: z.boolean().optional(),
  status: z.enum(['active', 'inactive']).optional(),
  starts_at: Timestamp.nullable().optional(),
  ends_at: Timestamp.nullable().optional(),
  sort: z.number().int().min(0).max(100_000).optional(),
  fulfillment_instructions: z.string().trim().max(2000).nullable().optional(),
  /** An image of the media library (`ast_…`) shown with the reward. */
  image_asset_id: Ref.nullable().optional(),
};

export const loyaltyRewardList = registry.define({
  name: 'loyalty_reward.list',
  surface: 'admin',
  kind: 'list',
  title: 'List loyalty rewards',
  summary:
    'The rewards catalog by `sort`, then points cost. Archived rewards only with `status: archived`. Narrow by `reward_type` or `tier_id` (rewards open to the tier).',
  input: listInput({
    status: z.enum(['active', 'inactive', 'archived']).optional(),
    reward_type: z.enum(LOYALTY_REWARD_TYPE_VALUES).optional(),
    tier_id: Ref.optional(),
  }),
  output: listOutput(LoyaltyRewardSchema),
  permissions: ['loyalty:read'],
  http: { method: 'GET', path: '/loyalty/rewards' },
});

export const loyaltyRewardGet = registry.define({
  name: 'loyalty_reward.get',
  surface: 'admin',
  kind: 'get',
  title: 'Get a loyalty reward',
  summary: 'One reward by id (`lrw_…`).',
  input: z.object({ id: Ref }),
  output: LoyaltyRewardSchema,
  permissions: ['loyalty:read'],
  http: { method: 'GET', path: '/loyalty/rewards/{id}' },
});

export const loyaltyRewardCreate = registry.define({
  name: 'loyalty_reward.create',
  surface: 'admin',
  kind: 'create',
  title: 'Create a loyalty reward',
  summary:
    'Adds a reward. `fixed_amount_off`, `gift_card` and `store_credit` need `value_by_currency`, `percent_off` needs `percent_value`, `free_product` needs `free_product_variant_ids`; gift cards, store credit and custom rewards are redeemed in the account only (INVALID otherwise). Code rewards are issued as single-use personal codes of an F13 voucher the reward creates on first redemption.',
  input: z.object({ reward_type: z.enum(LOYALTY_REWARD_TYPE_VALUES), ...RewardFields }),
  output: LoyaltyRewardSchema,
  permissions: ['loyalty:write'],
  http: { method: 'POST', path: '/loyalty/rewards', success: 201 },
});

export const loyaltyRewardUpdate = registry.define({
  name: 'loyalty_reward.update',
  surface: 'admin',
  kind: 'update',
  title: 'Update a loyalty reward',
  summary:
    'Changes a reward; `expected_version` guards concurrent edits. Codes already issued keep their value; a change of value, percent, minimum order or validity applies to codes issued afterwards. `stock_total` cannot drop below the redemptions counted.',
  input: z.object({
    id: Ref,
    expected_version: z.number().int().optional(),
    ...RewardFields,
    name: RewardFields.name.optional(),
    points_cost: RewardFields.points_cost.optional(),
  }),
  output: LoyaltyRewardSchema,
  permissions: ['loyalty:write'],
  http: { method: 'PATCH', path: '/loyalty/rewards/{id}' },
});

export const loyaltyRewardArchive = registry.define({
  name: 'loyalty_reward.archive',
  surface: 'admin',
  kind: 'action',
  title: 'Archive a loyalty reward',
  summary:
    'Takes a reward out of the catalog for good; redemptions already made keep it. Archiving again answers the reward.',
  input: z.object({ id: Ref }),
  output: LoyaltyRewardSchema,
  permissions: ['loyalty:write'],
  http: { method: 'POST', path: '/loyalty/rewards/{id}/archive', success: 200 },
});

export const loyaltyRewardReorder = registry.define({
  name: 'loyalty_reward.reorder',
  surface: 'admin',
  kind: 'action',
  title: 'Reorder loyalty rewards',
  summary:
    'Sets the catalog order: `ids` in the order to show (sort 0, 10, 20 …); rewards not listed keep their place after them.',
  input: z.object({ ids: z.array(Ref).min(1).max(500) }),
  output: z.object({ ok: z.literal(true) }),
  permissions: ['loyalty:write'],
  http: { method: 'POST', path: '/loyalty/rewards/reorder', success: 200 },
});

export const LoyaltyRedemptionSchema = z.object({
  id: z.string(),
  member_id: z.string(),
  customer_id: z.string(),
  reward_id: z.string().nullable(),
  reward_name: z.string().nullable(),
  redemption_type: z.enum(LOYALTY_REDEMPTION_TYPE_VALUES),
  status: z.enum(LOYALTY_REDEMPTION_STATUS_VALUES),
  points: z.number().int(),
  points_restored: z.number().int(),
  channel_id: z.string().nullable(),
  currency: z.string().nullable(),
  discount_amount: z.string().nullable(),
  checkout_id: z.string().nullable(),
  order_id: z.string().nullable(),
  voucher_code_id: z.string().nullable(),
  gift_card_id: z.string().nullable(),
  store_credit_account_id: z.string().nullable(),
  issued_expires_at: Timestamp.nullable(),
  ledger_entry_id: z.string().nullable(),
  fulfilled_note: z.string().nullable(),
  cancel_reason: z.string().nullable(),
  created_at: Timestamp,
  updated_at: Timestamp,
});
export type LoyaltyRedemption = z.infer<typeof LoyaltyRedemptionSchema>;

export const loyaltyRedemptionList = registry.define({
  name: 'loyalty_redemption.list',
  surface: 'admin',
  kind: 'list',
  title: 'List loyalty redemptions',
  summary:
    'Redemptions of points, newest first. Narrow by `member_id`, `status`, `redemption_type`, `reward_id` or a `created_from`/`created_to` range.',
  input: listInput({
    member_id: Ref.optional(),
    status: z.enum(LOYALTY_REDEMPTION_STATUS_VALUES).optional(),
    redemption_type: z.enum(LOYALTY_REDEMPTION_TYPE_VALUES).optional(),
    reward_id: Ref.optional(),
    created_from: Timestamp.optional(),
    created_to: Timestamp.optional(),
  }),
  output: listOutput(LoyaltyRedemptionSchema),
  permissions: ['loyalty:read'],
  http: { method: 'GET', path: '/loyalty/redemptions' },
});

export const loyaltyRedemptionGet = registry.define({
  name: 'loyalty_redemption.get',
  surface: 'admin',
  kind: 'get',
  title: 'Get a loyalty redemption',
  summary: 'One redemption by id (`lrd_…`).',
  input: z.object({ id: Ref }),
  output: LoyaltyRedemptionSchema,
  permissions: ['loyalty:read'],
  http: { method: 'GET', path: '/loyalty/redemptions/{id}' },
});

/** What a redemption hands the shopper: the code or card number once, and the balance after. */
export const LoyaltyRedeemResultSchema = z.object({
  redemption: LoyaltyRedemptionSchema,
  voucher_code: z.object({ code: z.string(), expires_at: Timestamp.nullable() }).nullable(),
  gift_card_code: z.string().nullable(),
  balance_after: z.object({
    available: z.number().int(),
    pending: z.number().int(),
    held: z.number().int(),
  }),
});

export const loyaltyRedemptionCreateForMember = registry.define({
  name: 'loyalty_redemption.create_for_member',
  surface: 'admin',
  kind: 'action',
  title: 'Redeem a reward for a member',
  summary:
    "Redeems an account reward on a member's behalf, as the shop would (§8.8): the points are spent and F13 issues the code, gift card or store credit; custom rewards wait for fulfilment. `waive_points` gives the reward without spending points. The same `idempotency_key` answers the same redemption.",
  input: z.object({
    customer_id: Ref,
    reward_id: Ref,
    channel_id: Ref,
    waive_points: z.boolean().default(false),
    selected_variant_id: Ref.optional(),
    idempotency_key: z.string().min(1).max(128).optional(),
  }),
  output: LoyaltyRedeemResultSchema,
  permissions: ['loyalty:adjust_points'],
  http: { method: 'POST', path: '/loyalty/redemptions', success: 201 },
});

export const loyaltyRedemptionCancel = registry.define({
  name: 'loyalty_redemption.cancel',
  surface: 'admin',
  kind: 'action',
  title: 'Cancel a loyalty redemption',
  summary:
    'Cancels an issued code redemption (the code is deactivated; LOYALTY_REDEMPTION_STATE when it was used) or a custom reward awaiting fulfilment, and gives the points back unless `restore_points` is false. Gift cards and store credit, once issued, are not cancelled here.',
  input: z.object({
    id: Ref,
    reason: z.string().trim().min(1).max(500),
    restore_points: z.boolean().default(true),
  }),
  output: LoyaltyRedemptionSchema,
  permissions: ['loyalty:adjust_points'],
  destructive: true,
  http: { method: 'POST', path: '/loyalty/redemptions/{id}/cancel', success: 200 },
});

export const loyaltyRedemptionMarkFulfilled = registry.define({
  name: 'loyalty_redemption.mark_fulfilled',
  surface: 'admin',
  kind: 'action',
  title: 'Mark a reward fulfilled',
  summary: 'Records that staff delivered a custom reward (`pending_fulfillment` → `fulfilled`).',
  input: z.object({ id: Ref, note: z.string().trim().max(1000).nullable().optional() }),
  output: LoyaltyRedemptionSchema,
  permissions: ['loyalty:write'],
  http: { method: 'POST', path: '/loyalty/redemptions/{id}/fulfil', success: 200 },
});

/** §9.6 a reward as the shop shows it to everyone. */
export const StorefrontLoyaltyRewardSchema = z.object({
  id: z.string(),
  name: z.string(),
  description: z.string().nullable(),
  reward_type: z.enum(LOYALTY_REWARD_TYPE_VALUES),
  points_cost: z.number().int(),
  value: PointsMoney.nullable(),
  percent_value: z.string().nullable(),
  min_order: PointsMoney.nullable(),
  min_tier_rank: z.number().int().nullable(),
  tier_ids: z.array(z.string()).nullable(),
  redeem_in: z.enum(['account', 'checkout', 'both']),
  image_asset_id: z.string().nullable(),
  ends_at: Timestamp.nullable(),
  /** `free_product`: what to choose from; one is chosen by `selected_variant_id`. */
  free_products: z.array(
    z.object({
      variant_id: z.string(),
      product_id: z.string(),
      product_name: z.string(),
      variant_name: z.string().nullable(),
    }),
  ),
});

export type StorefrontLoyaltyReward = z.infer<typeof StorefrontLoyaltyRewardSchema>;

/** §9.6 `loyalty.rewards.list_mine`: a reward with what it means for the signed-in shopper. */
export const LoyaltyRewardMineSchema = StorefrontLoyaltyRewardSchema.extend({
  affordable: z.boolean(),
  points_missing: z.number().int(),
  eligible: z.boolean(),
  ineligible_reason: z
    .enum(['tier', 'limit', 'stock', 'not_in_account', 'not_in_checkout', 'program', 'member'])
    .nullable(),
  remaining_limit: z.number().int().nullable(),
});

export const LoyaltyRedemptionMineSchema = z.object({
  id: z.string(),
  reward_id: z.string().nullable(),
  reward_name: z.string().nullable(),
  reward_type: z.enum(LOYALTY_REWARD_TYPE_VALUES).nullable(),
  points: z.number().int(),
  status: z.enum(LOYALTY_REDEMPTION_STATUS_VALUES),
  code: z.string().nullable(),
  expires_at: Timestamp.nullable(),
  created_at: Timestamp,
});

export const storefrontLoyaltyRewards = registry.define({
  name: 'storefront_loyalty.rewards',
  surface: 'storefront',
  kind: 'get',
  title: 'List rewards for me',
  summary:
    'The rewards of the channel with whether the signed-in shopper can redeem each one now: `affordable` and `points_missing` from the spendable balance, `eligible` with `ineligible_reason` (tier, per-member limit, stock, checkout-only) and `remaining_limit`.',
  input: z.object({ channel: Ref }),
  output: z.object({ items: z.array(LoyaltyRewardMineSchema) }),
  permissions: [],
  http: { method: 'GET', path: '/loyalty/me/rewards' },
});

export const storefrontLoyaltyRedeem = registry.define({
  name: 'storefront_loyalty.redeem',
  surface: 'storefront',
  kind: 'action',
  title: 'Redeem a reward',
  summary:
    'The signed-in shopper spends points on an account reward: a code reward answers a personal single-use code (`voucher_code`), a gift card reward its number once (`gift_card_code`), store credit lands in their account and a custom reward waits for the shop. Retrying with the same `idempotency_key` answers the same redemption without the code or number again. LOYALTY_INSUFFICIENT_POINTS, LOYALTY_REWARD_UNAVAILABLE, LOYALTY_REDEMPTION_LIMIT.',
  input: z.object({
    reward_id: Ref,
    channel: Ref,
    selected_variant_id: Ref.optional(),
    idempotency_key: z.string().min(8).max(128),
  }),
  output: LoyaltyRedeemResultSchema.omit({ redemption: true }).extend({
    redemption: LoyaltyRedemptionMineSchema,
  }),
  permissions: [],
  http: { method: 'POST', path: '/loyalty/me/redemptions', success: 201 },
});

export const storefrontLoyaltyRedemptions = registry.define({
  name: 'storefront_loyalty.redemptions',
  surface: 'storefront',
  kind: 'list',
  title: 'List my redemptions',
  summary:
    "The signed-in shopper's redemptions, newest first, with the personal code of code rewards.",
  input: listInput(),
  output: listOutput(LoyaltyRedemptionMineSchema),
  permissions: [],
  http: { method: 'GET', path: '/loyalty/me/redemptions' },
});

export const storefrontLoyaltyEarlyAccess = registry.define({
  name: 'storefront_loyalty.early_access',
  surface: 'storefront',
  kind: 'read_action',
  title: 'Check early access',
  summary:
    'Which of the given products (not on sale yet, `available_for_purchase_at` in the future) the signed-in shopper can already buy with their loyalty tier, and otherwise from when and for which tier. Products no tier gets early are left out.',
  input: z.object({ channel: Ref, product_ids: z.array(Ref).min(1).max(50) }),
  output: z.object({
    items: z.array(
      z.object({
        product_id: z.string(),
        allowed: z.boolean(),
        opens_at: z.string(),
        tier: z.object({ id: z.string(), name: z.string(), rank: z.number().int() }),
      }),
    ),
  }),
  permissions: [],
  http: { method: 'POST', path: '/loyalty/me/early-access', success: 200 },
});

const rewardEvent = (type: string, description: string) =>
  eventRegistry.define({
    type,
    emitterModule: 'F20',
    subjectType: 'loyalty_reward',
    description,
    data: z.object({
      id: z.string(),
      name: z.string(),
      reward_type: z.string(),
      points_cost: z.number().int(),
      status: z.string(),
    }),
    sample: {
      id: 'lrw_20bam',
      name: '20 KM off',
      reward_type: 'fixed_amount_off',
      points_cost: 2000,
      status: 'active',
    },
    requiredPermission: 'loyalty:read',
  });

export const loyaltyRewardCreated = rewardEvent(
  'loyalty.reward.created',
  'A reward was added to the loyalty catalog.',
);
export const loyaltyRewardUpdated = rewardEvent(
  'loyalty.reward.updated',
  'A loyalty reward changed (also when it was archived).',
);

export const loyaltyPointsRedeemed = eventRegistry.define({
  type: 'loyalty.points_redeemed',
  emitterModule: 'F20',
  subjectType: 'loyalty_member',
  description:
    'A member spent points: an account reward was issued (F20.8) or a checkout redemption committed (F20.9). The code is in the event for subscribers with loyalty:read.',
  data: z.object({
    member_id: z.string(),
    customer_id: z.string(),
    redemption_id: z.string(),
    reward_id: z.string().nullable(),
    reward_type: z.string().nullable(),
    redemption_type: z.string(),
    points: z.number().int(),
    discount_amount: PointsMoney.nullable(),
    voucher_code_id: z.string().nullable(),
    voucher_code: z.string().nullable(),
    checkout_id: z.string().nullable(),
    order_id: z.string().nullable(),
    balance_after: z.object({
      available: z.number().int(),
      pending: z.number().int(),
      held: z.number().int(),
    }),
  }),
  sample: {
    member_id: 'lmb_7Hk2',
    customer_id: 'cus_2Lm9',
    redemption_id: 'lrd_5Tt1',
    reward_id: 'lrw_20bam',
    reward_type: 'fixed_amount_off',
    redemption_type: 'account_voucher',
    points: 2000,
    discount_amount: null,
    voucher_code_id: 'vcc_8Jk3',
    voucher_code: 'LOY7K2M9Q4XP',
    checkout_id: null,
    order_id: null,
    balance_after: { available: 340, pending: 120, held: 0 },
  },
  requiredPermission: 'loyalty:read',
});

const redemptionEvent = (type: string, description: string) =>
  eventRegistry.define({
    type,
    emitterModule: 'F20',
    subjectType: 'loyalty_redemption',
    description,
    data: z.object({
      redemption_id: z.string(),
      member_id: z.string(),
      customer_id: z.string(),
      reward_id: z.string().nullable(),
      points: z.number().int(),
      points_restored: z.number().int(),
    }),
    sample: {
      redemption_id: 'lrd_5Tt1',
      member_id: 'lmb_7Hk2',
      customer_id: 'cus_2Lm9',
      reward_id: 'lrw_tshirt',
      points: 1500,
      points_restored: 1500,
    },
    requiredPermission: 'loyalty:read',
  });

export const loyaltyRedemptionCancelled = redemptionEvent(
  'loyalty.redemption.cancelled',
  'A redemption was cancelled by staff; `points_restored` went back to the member.',
);
export const loyaltyRedemptionFulfilled = redemptionEvent(
  'loyalty.redemption.fulfilled',
  'Staff delivered a custom reward.',
);
