// F20 §9.4 and §9.6 referrals (slice F20.11, part 1): the referral program, referrals with their
// review, referral codes, and the shopper's code, link and friends. Operation names have two parts
// (`referral_program.get` for the spec's `referral.program.get`). Handlers: apps/api/src/loyalty.
import { z } from 'zod';
import { eventRegistry } from '../events.js';
import { listInput, listOutput } from '../list.js';
import { registry } from './registry.js';

const Ref = z.string().min(1).max(100);
const Timestamp = z.iso.datetime({ offset: true });
const Money = z.string().regex(/^\d{1,15}(\.\d{1,4})?$/);
const Currency = z.string().regex(/^[A-Z]{3}$/);
const AmountByCurrency = z.record(Currency, Money);

export const REFERRAL_PROGRAM_STATUS_VALUES = ['draft', 'active', 'paused', 'archived'] as const;
export const REFERRAL_STATUS_VALUES = [
  'pending',
  'awaiting_qualification',
  'on_hold',
  'qualified',
  'rewarded',
  'rejected',
  'expired',
] as const;
export const REFERRAL_SOURCE_VALUES = [
  'link',
  'code_at_signup',
  'code_at_checkout',
  'email_invite',
  'admin',
] as const;
export const REFERRAL_REJECTED_REASON_VALUES = [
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

/** §5.11.1 the reward of one party. A voucher reward issues personal codes of an F13 voucher. */
export const ReferralRewardSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('points'), points: z.number().int().min(1).max(1_000_000) }),
  z.object({
    type: z.literal('voucher'),
    voucher_template_id: Ref,
    validity_days: z.number().int().min(1).max(730),
  }),
  z.object({ type: z.literal('store_credit'), amount_by_currency: AmountByCurrency }),
  z.object({ type: z.literal('none') }),
]);
export type ReferralReward = z.infer<typeof ReferralRewardSchema>;

/** §5.11.2 fraud settings; part 1 scores the e-mail signals and velocity. */
export const ReferralFraudSettingsSchema = z.object({
  block_disposable_email: z.boolean(),
  normalize_email: z.boolean(),
  checks: z.record(z.string().max(40), z.boolean()),
  velocity: z.object({ max_referrals_per_referrer_per_day: z.number().int().min(1).max(1000) }),
  weights: z.record(z.string().max(40), z.number().int().min(0).max(100)),
  hold_threshold: z.number().int().min(0).max(100),
  reject_threshold: z.number().int().min(0).max(100),
  auto_reject: z.boolean(),
});

const ProgramFields = {
  referrer_reward: ReferralRewardSchema,
  referee_reward: ReferralRewardSchema,
  referee_reward_timing: z.enum(['on_signup', 'on_qualification']).optional(),
  min_order_by_currency: AmountByCurrency.nullable().optional(),
  require_return_window_passed: z.boolean().optional(),
  qualification_window_days: z.number().int().min(1).max(365).optional(),
  new_customers_only: z.boolean().optional(),
  max_rewards_per_referrer: z.number().int().min(1).max(100_000).nullable().optional(),
  cap_period: z.enum(['month', 'year', 'lifetime']).nullable().optional(),
  fraud_settings: ReferralFraudSettingsSchema.optional(),
  code_prefix: z
    .string()
    .regex(/^[A-Z0-9]{0,6}$/)
    .nullable()
    .optional(),
  code_length: z.number().int().min(6).max(16).optional(),
  share_url_template: z.string().min(6).max(500).includes('{code}').optional(),
  share_message: z.string().max(500).nullable().optional(),
  terms_url: z.url().max(2000).nullable().optional(),
};

export const ReferralProgramSchema = z.object({
  id: z.string(),
  loyalty_program_id: z.string().nullable(),
  status: z.enum(REFERRAL_PROGRAM_STATUS_VALUES),
  referrer_reward: ReferralRewardSchema,
  referee_reward: ReferralRewardSchema,
  referee_reward_timing: z.enum(['on_signup', 'on_qualification']),
  min_order_by_currency: AmountByCurrency.nullable(),
  require_return_window_passed: z.boolean(),
  qualification_window_days: z.number().int(),
  new_customers_only: z.boolean(),
  max_rewards_per_referrer: z.number().int().nullable(),
  cap_period: z.enum(['month', 'year', 'lifetime']).nullable(),
  fraud_settings: ReferralFraudSettingsSchema,
  code_prefix: z.string().nullable(),
  code_length: z.number().int(),
  share_url_template: z.string(),
  share_message: z.string().nullable(),
  terms_url: z.string().nullable(),
  version: z.number().int(),
  created_at: Timestamp,
  updated_at: Timestamp,
});
export type ReferralProgram = z.infer<typeof ReferralProgramSchema>;

export const referralProgramGet = registry.define({
  name: 'referral_program.get',
  surface: 'admin',
  kind: 'get',
  title: 'Get the referral program',
  summary: 'The referral program of the environment (NOT_FOUND before one is created).',
  input: z.object({}),
  output: ReferralProgramSchema,
  permissions: ['loyalty:read'],
  http: { method: 'GET', path: '/referrals/program' },
});

export const referralProgramCreate = registry.define({
  name: 'referral_program.create',
  surface: 'admin',
  kind: 'create',
  title: 'Create the referral program',
  summary:
    'Creates the referral program as a draft with the rewards of the referrer and of the friend (points, a personal code of an F13 voucher, store credit, or none). Points need the loyalty program, which the referral program joins. One program per environment (CONFLICT); INVALID for a voucher that does not exist or a store credit reward without amounts.',
  input: z.object(ProgramFields),
  output: ReferralProgramSchema,
  permissions: ['loyalty:write'],
  http: { method: 'POST', path: '/referrals/program', success: 201 },
});

export const referralProgramUpdate = registry.define({
  name: 'referral_program.update',
  surface: 'admin',
  kind: 'update',
  title: 'Update the referral program',
  summary:
    'Changes the referral program; `expected_version` guards concurrent edits. Referrals already created keep the rewards of their time.',
  input: z.object({
    expected_version: z.number().int().optional(),
    ...ProgramFields,
    referrer_reward: ProgramFields.referrer_reward.optional(),
    referee_reward: ProgramFields.referee_reward.optional(),
  }),
  output: ReferralProgramSchema,
  permissions: ['loyalty:write'],
  http: { method: 'PATCH', path: '/referrals/program' },
});

export const referralProgramActivate = registry.define({
  name: 'referral_program.activate',
  surface: 'admin',
  kind: 'action',
  title: 'Activate the referral program',
  summary:
    'Starts (or resumes) the referral program: shoppers get codes and friends can use them. STATE_TRANSITION from archived.',
  input: z.object({}),
  output: ReferralProgramSchema,
  permissions: ['loyalty:write'],
  http: { method: 'POST', path: '/referrals/program/activate' },
});

export const referralProgramPause = registry.define({
  name: 'referral_program.pause',
  surface: 'admin',
  kind: 'action',
  title: 'Pause the referral program',
  summary:
    'Pauses the referral program: no new referrals; referrals in progress still qualify and are rewarded.',
  input: z.object({}),
  output: ReferralProgramSchema,
  permissions: ['loyalty:write'],
  http: { method: 'POST', path: '/referrals/program/pause' },
});

const FraudSignalSchema = z.object({
  signal: z.string(),
  weight: z.number().int(),
  detail: z.string().nullable(),
});

export const ReferralSchema = z.object({
  id: z.string(),
  code: z.string(),
  referrer_customer_id: z.string(),
  referee_customer_id: z.string().nullable(),
  referee_email: z.string().nullable(),
  source: z.enum(REFERRAL_SOURCE_VALUES),
  status: z.enum(REFERRAL_STATUS_VALUES),
  qualifying_order_id: z.string().nullable(),
  qualifies_at: Timestamp.nullable(),
  qualified_at: Timestamp.nullable(),
  rewarded_at: Timestamp.nullable(),
  rejected_at: Timestamp.nullable(),
  expires_at: Timestamp,
  fraud_score: z.number().int(),
  fraud_signals: z.array(FraudSignalSchema),
  review_decision: z.enum(['approved', 'rejected']).nullable(),
  review_note: z.string().nullable(),
  rejected_reason: z.enum(REFERRAL_REJECTED_REASON_VALUES).nullable(),
  referrer_reward: ReferralRewardSchema.nullable(),
  referee_reward: ReferralRewardSchema.nullable(),
  referee_reward_issued_at: Timestamp.nullable(),
  version: z.number().int(),
  created_at: Timestamp,
  updated_at: Timestamp,
});
export type Referral = z.infer<typeof ReferralSchema>;

export const referralList = registry.define({
  name: 'referral.list',
  surface: 'admin',
  kind: 'list',
  title: 'List referrals',
  summary:
    'Referrals, newest first: filter by `status` (the review queue is `on_hold`), `referrer_customer_id` and `referee_customer_id`.',
  input: listInput({
    status: z.enum(REFERRAL_STATUS_VALUES).optional(),
    referrer_customer_id: Ref.optional(),
    referee_customer_id: Ref.optional(),
  }),
  output: listOutput(ReferralSchema),
  permissions: ['loyalty:read'],
  http: { method: 'GET', path: '/referrals' },
});

export const referralGet = registry.define({
  name: 'referral.get',
  surface: 'admin',
  kind: 'get',
  title: 'Get a referral',
  summary: 'One referral (`rfl_…`) with its fraud signals and rewards.',
  input: z.object({ id: Ref }),
  output: ReferralSchema,
  permissions: ['loyalty:read'],
  http: { method: 'GET', path: '/referrals/{id}' },
});

export const referralApprove = registry.define({
  name: 'referral.approve',
  surface: 'admin',
  kind: 'action',
  title: 'Approve a referral on hold',
  summary:
    'Approves a referral held for review (BR-F20-65): once its order is past the return window it qualifies and the referrer is rewarded at once, otherwise it waits for the window without being held again. STATE_TRANSITION unless `on_hold`.',
  input: z.object({ id: Ref, note: z.string().max(1000).optional() }),
  output: ReferralSchema,
  permissions: ['loyalty:manage_referrals'],
  http: { method: 'POST', path: '/referrals/{id}/approve' },
});

export const referralReject = registry.define({
  name: 'referral.reject',
  surface: 'admin',
  kind: 'action',
  title: 'Reject a referral',
  summary:
    'Rejects a referral that is not rewarded yet (reason `manual`); the referrer gets nothing and the friend keeps a reward already given. STATE_TRANSITION once rewarded, rejected or expired.',
  input: z.object({ id: Ref, note: z.string().max(1000).optional() }),
  output: ReferralSchema,
  permissions: ['loyalty:manage_referrals'],
  destructive: true,
  http: { method: 'POST', path: '/referrals/{id}/reject' },
});

export const ReferralCodeSchema = z.object({
  id: z.string(),
  customer_id: z.string(),
  code: z.string(),
  is_vanity: z.boolean(),
  status: z.enum(['active', 'disabled']),
  click_count: z.number().int(),
  signup_count: z.number().int(),
  qualified_count: z.number().int(),
  rewarded_count: z.number().int(),
  last_click_at: Timestamp.nullable(),
  created_at: Timestamp,
});
export type ReferralCode = z.infer<typeof ReferralCodeSchema>;

export const referralCodeList = registry.define({
  name: 'referral_code.list',
  surface: 'admin',
  kind: 'list',
  title: 'List referral codes',
  summary:
    'Referral codes with their clicks, friends, qualified and rewarded referrals, newest first; `customer_id` for one referrer, `search` by code.',
  input: listInput({ customer_id: Ref.optional(), search: z.string().max(32).optional() }),
  output: listOutput(ReferralCodeSchema),
  permissions: ['loyalty:read'],
  http: { method: 'GET', path: '/referrals/codes' },
});

export const referralCodeRegenerate = registry.define({
  name: 'referral_code.regenerate',
  surface: 'admin',
  kind: 'action',
  title: 'Give a referrer a new code',
  summary:
    "Disables the customer's active code and gives them a new random one. Referrals of the old code keep going.",
  input: z.object({ customer_id: Ref }),
  output: ReferralCodeSchema,
  permissions: ['loyalty:write'],
  http: { method: 'POST', path: '/referrals/codes/regenerate' },
});

export const referralCodeDisable = registry.define({
  name: 'referral_code.disable',
  surface: 'admin',
  kind: 'action',
  title: 'Disable a referral code',
  summary: 'The code stops working for new friends (REFERRAL_CODE_INVALID).',
  input: z.object({ id: Ref }),
  output: ReferralCodeSchema,
  permissions: ['loyalty:manage_referrals'],
  destructive: true,
  http: { method: 'POST', path: '/referrals/codes/{id}/disable' },
});

/** What a reward is, for the shop to describe it in its own words. */
const RewardSummarySchema = z.object({
  type: z.enum(['points', 'voucher', 'store_credit', 'none']),
  points: z.number().int().nullable(),
  amount: z.object({ amount: z.string(), currency: z.string() }).nullable(),
  validity_days: z.number().int().nullable(),
});

export const StorefrontReferralMeSchema = z.object({
  code: z.string(),
  share_url: z.string(),
  share_message: z.string().nullable(),
  referrer_reward: RewardSummarySchema,
  referee_reward: RewardSummarySchema,
  terms_url: z.string().nullable(),
  stats: z.object({
    clicks: z.number().int(),
    signups: z.number().int(),
    qualified: z.number().int(),
    rewarded: z.number().int(),
    points_earned: z.number().int(),
  }),
  referrals: z.array(
    z.object({
      masked_email: z.string().nullable(),
      status: z.enum(REFERRAL_STATUS_VALUES),
      created_at: Timestamp,
    }),
  ),
});

export const storefrontReferralMe = registry.define({
  name: 'storefront_referral.me',
  surface: 'storefront',
  kind: 'get',
  title: 'My referral code',
  summary:
    "The signed-in shopper's referral code (created on first call), share link for the channel, what they and their friend get, and their friends with masked e-mails. REFERRAL_PROGRAM_INACTIVE.",
  input: z.object({ channel: Ref }),
  output: StorefrontReferralMeSchema,
  permissions: [],
  http: { method: 'GET', path: '/referrals/me' },
});

export const storefrontReferralValidateCode = registry.define({
  name: 'storefront_referral.validate_code',
  surface: 'storefront',
  kind: 'get',
  title: 'Check a referral code',
  summary:
    'Whether a referral code works, with the initial of the referrer and what the friend gets (for the landing banner). An unknown code answers `valid: false`.',
  input: z.object({ code: z.string().min(1).max(32), channel: Ref }),
  output: z.object({
    valid: z.boolean(),
    referrer_initial: z.string().nullable(),
    referee_reward: RewardSummarySchema.nullable(),
  }),
  permissions: [],
  http: { method: 'GET', path: '/referrals/codes/{code}' },
});

export const storefrontReferralTrackClick = registry.define({
  name: 'storefront_referral.track_click',
  surface: 'storefront',
  kind: 'action',
  title: 'Count a referral link visit',
  summary:
    'Counts a visit of a referral link. Unknown codes are accepted silently (no code guessing).',
  input: z.object({ code: z.string().min(1).max(32) }),
  output: z.object({ ok: z.literal(true) }),
  permissions: [],
  http: { method: 'POST', path: '/referrals/clicks' },
});

export const storefrontReferralApplyCode = registry.define({
  name: 'storefront_referral.apply_code',
  surface: 'storefront',
  kind: 'action',
  title: 'Use a referral code',
  summary:
    "The signed-in shopper uses a friend's code (after registering, or at checkout with `source: code_at_checkout`). With a welcome reward on signup they get it at once: a personal code (`referee_voucher_code`), store credit or points. REFERRAL_CODE_INVALID, REFERRAL_SELF_REFERRAL, REFERRAL_NOT_ELIGIBLE, REFERRAL_ALREADY_REFERRED, REFERRAL_PROGRAM_INACTIVE.",
  input: z.object({
    code: z.string().min(1).max(32),
    channel: Ref,
    source: z.enum(['link', 'code_at_signup', 'code_at_checkout']).optional(),
  }),
  output: z.object({
    referral_id: z.string(),
    status: z.enum(REFERRAL_STATUS_VALUES),
    referee_reward: RewardSummarySchema,
    referee_voucher_code: z.string().nullable(),
  }),
  permissions: [],
  http: { method: 'POST', path: '/referrals/me/apply' },
});

const SAMPLE = 'rfl_2KqX7mQ2nWc9RtYb1KzLpE';

export const referralProgramUpdated = eventRegistry.define({
  type: 'referral.program.updated',
  emitterModule: 'F20',
  subjectType: 'referral_program',
  description: 'The referral program was created, changed, activated or paused.',
  data: z.object({ id: z.string(), status: z.string(), changed: z.array(z.string()) }),
  sample: { id: 'rfp_2KqX7mQ2nWc9RtYb1KzLpE', status: 'active', changed: ['status'] },
  requiredPermission: 'loyalty:read',
});

export const referralCreated = eventRegistry.define({
  type: 'referral.created',
  emitterModule: 'F20',
  subjectType: 'referral',
  description: 'A friend used a referral code.',
  data: z.object({
    referral_id: z.string(),
    referrer_customer_id: z.string(),
    referee_customer_id: z.string().nullable(),
    referee_email_masked: z.string().nullable(),
    source: z.string(),
    code: z.string(),
    fraud_score: z.number().int(),
  }),
  sample: {
    referral_id: SAMPLE,
    referrer_customer_id: 'cus_2Lm9',
    referee_customer_id: 'cus_7Hk2',
    referee_email_masked: 'j***@example.ba',
    source: 'code_at_signup',
    code: 'ANNA7KQ2',
    fraud_score: 0,
  },
  requiredPermission: 'loyalty:read',
});

export const referralQualified = eventRegistry.define({
  type: 'referral.qualified',
  emitterModule: 'F20',
  subjectType: 'referral',
  description: "The friend's first order qualified the referral.",
  data: z.object({
    referral_id: z.string(),
    referrer_customer_id: z.string(),
    referee_customer_id: z.string().nullable(),
    order_id: z.string().nullable(),
  }),
  sample: {
    referral_id: SAMPLE,
    referrer_customer_id: 'cus_2Lm9',
    referee_customer_id: 'cus_7Hk2',
    order_id: 'ord_2KqX7mQ2nWc9RtYb1KzLpE',
  },
  requiredPermission: 'loyalty:read',
});

export const referralRewarded = eventRegistry.define({
  type: 'referral.rewarded',
  emitterModule: 'F20',
  subjectType: 'referral',
  description: 'A party of a referral got its reward (the friend on signup, the referrer later).',
  data: z.object({
    referral_id: z.string(),
    party: z.enum(['referrer', 'referee']),
    customer_id: z.string(),
    reward_type: z.enum(['points', 'voucher', 'store_credit']),
    points: z.number().int().nullable(),
    voucher_code_id: z.string().nullable(),
    store_credit_amount: z.object({ amount: z.string(), currency: z.string() }).nullable(),
  }),
  sample: {
    referral_id: SAMPLE,
    party: 'referrer',
    customer_id: 'cus_2Lm9',
    reward_type: 'points',
    points: 500,
    voucher_code_id: null,
    store_credit_amount: null,
  },
  requiredPermission: 'loyalty:read',
});

const RejectedData = z.object({
  referral_id: z.string(),
  referrer_customer_id: z.string(),
  referee_customer_id: z.string().nullable(),
  reason: z.string(),
  fraud_score: z.number().int(),
  fraud_signals: z.array(FraudSignalSchema),
});

export const referralRejected = eventRegistry.define({
  type: 'referral.rejected',
  emitterModule: 'F20',
  subjectType: 'referral',
  description: 'A referral was rejected (order, minimum, cap, fraud or by staff).',
  data: RejectedData,
  sample: {
    referral_id: SAMPLE,
    referrer_customer_id: 'cus_2Lm9',
    referee_customer_id: 'cus_7Hk2',
    reason: 'cap_reached',
    fraud_score: 0,
    fraud_signals: [],
  },
  requiredPermission: 'loyalty:read',
});

export const referralOnHold = eventRegistry.define({
  type: 'referral.on_hold',
  emitterModule: 'F20',
  subjectType: 'referral',
  description: 'A referral waits for review because of its fraud score.',
  data: z.object({
    referral_id: z.string(),
    fraud_score: z.number().int(),
    fraud_signals: z.array(FraudSignalSchema),
  }),
  sample: {
    referral_id: SAMPLE,
    fraud_score: 45,
    fraud_signals: [{ signal: 'referee_email_similar', weight: 25, detail: null }],
  },
  requiredPermission: 'loyalty:read',
});

export const referralExpired = eventRegistry.define({
  type: 'referral.expired',
  emitterModule: 'F20',
  subjectType: 'referral',
  description: 'The friend did not order within the qualification window.',
  data: z.object({ referral_id: z.string() }),
  sample: { referral_id: SAMPLE },
  requiredPermission: 'loyalty:read',
});
