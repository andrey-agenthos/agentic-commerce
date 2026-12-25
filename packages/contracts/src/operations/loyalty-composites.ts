// F20 §9.7 MCP composites (slice F20.14): `loyalty_program_simulate`, `loyalty_setup_from_template`
// and `loyalty_member_explain_balance`. MCP tools are generated from the registry, so each is one
// operation (`loyalty_program.simulate` → tool `loyalty_program_simulate`). Handlers:
// apps/api/src/loyalty/composites.ts.
import { z } from 'zod';
import {
  LoyaltyLedgerEntrySchema,
  LoyaltyLotSchema,
  LoyaltyMemberSchema,
  LoyaltyProgramSchema,
} from './loyalty.js';
import { registry } from './registry.js';

const Ref = z.string().min(1).max(100);
const Timestamp = z.iso.datetime({ offset: true });
const Money = z.string().regex(/^\d{1,15}(\.\d{1,4})?$/);
const Decimal = z.string().regex(/^\d{1,8}(\.\d{1,4})?$/);
const Currency = z.string().regex(/^[A-Z]{3}$/);
const MoneySchema = z.object({ amount: z.string(), currency: z.string() });

// ---------------------------------------------------------------------------------------------
// Templates (§9.7, §12.1): the source of truth of what each template creates.

export const LOYALTY_SETUP_TEMPLATE_VALUES = ['simple_points', 'tiered_club', 'vip_spend'] as const;
export type LoyaltySetupTemplate = (typeof LOYALTY_SETUP_TEMPLATE_VALUES)[number];

export type LoyaltyTemplateDefinition = {
  /** Program settings of the template on top of the §5.1 defaults. */
  program: {
    pending_mode: 'immediate' | 'fixed_days' | 'return_window';
    expiry_policy: 'none' | 'fixed_lot' | 'inactivity';
    expiry_months: number | null;
    expiry_warning_days: number[];
    tier_metric: 'points' | 'spend' | 'orders';
    tier_period: 'rolling_12_months' | 'calendar_year' | 'lifetime';
  };
  /** The tier ladder (the first is the base tier at threshold 0). */
  tiers: { threshold_value: string; earn_multiplier: string; free_shipping: boolean }[];
  /** `fixed_amount_off` rewards, by their value in the program currency. */
  reward_values: string[];
  /** Non-purchase earn rules (fixed points, available at once). */
  rules: { rule_type: 'signup' | 'newsletter_opt_in' | 'review'; points: number }[];
};

const STANDARD_RULES: LoyaltyTemplateDefinition['rules'] = [
  { rule_type: 'signup', points: 100 },
  { rule_type: 'newsletter_opt_in', points: 50 },
  { rule_type: 'review', points: 50 },
];
const STANDARD_REWARDS = ['5', '10', '20', '50'];

export const LOYALTY_SETUP_TEMPLATES: Readonly<
  Record<LoyaltySetupTemplate, LoyaltyTemplateDefinition>
> = {
  simple_points: {
    program: {
      pending_mode: 'return_window',
      expiry_policy: 'fixed_lot',
      expiry_months: 12,
      expiry_warning_days: [30, 7],
      tier_metric: 'points',
      tier_period: 'rolling_12_months',
    },
    tiers: [],
    reward_values: STANDARD_REWARDS,
    rules: STANDARD_RULES,
  },
  tiered_club: {
    program: {
      pending_mode: 'return_window',
      expiry_policy: 'fixed_lot',
      expiry_months: 12,
      expiry_warning_days: [30, 7],
      tier_metric: 'points',
      tier_period: 'rolling_12_months',
    },
    tiers: [
      { threshold_value: '0', earn_multiplier: '1', free_shipping: false },
      { threshold_value: '1000', earn_multiplier: '1.25', free_shipping: false },
      { threshold_value: '3000', earn_multiplier: '1.5', free_shipping: true },
    ],
    reward_values: STANDARD_REWARDS,
    rules: STANDARD_RULES,
  },
  vip_spend: {
    program: {
      pending_mode: 'return_window',
      expiry_policy: 'fixed_lot',
      expiry_months: 12,
      expiry_warning_days: [30, 7],
      tier_metric: 'spend',
      tier_period: 'rolling_12_months',
    },
    tiers: [
      { threshold_value: '0', earn_multiplier: '1', free_shipping: false },
      { threshold_value: '500', earn_multiplier: '1.25', free_shipping: false },
      { threshold_value: '1000', earn_multiplier: '1.5', free_shipping: true },
    ],
    reward_values: STANDARD_REWARDS,
    rules: STANDARD_RULES,
  },
};

/** The point value of template programs: 1 point = 0.01 of the currency. */
export const LOYALTY_TEMPLATE_POINT_VALUE = '0.01';

export const loyaltySetupFromTemplate = registry.define({
  name: 'loyalty.setup_from_template',
  surface: 'admin',
  kind: 'action',
  title: 'Set up loyalty from a template',
  summary:
    'Creates a draft loyalty program from a template (`simple_points`, `tiered_club`, `vip_spend`): program settings, the channels of `channel_ids` (default: every channel in `currency`, active or not yet) earning `target_return_percent` of the order value (1 point = 0.01), the tier ladder (3 tiers for `tiered_club` and `vip_spend`, named by `tier_names`), 4 `fixed_amount_off` rewards (5, 10, 20 and 50 in `currency`) and the signup, newsletter and review earn rules. Never activates. Idempotent: called again with the same template it answers the program it made (`created: false`); a program made otherwise fails with LOYALTY_PROGRAM_EXISTS.',
  input: z.object({
    template: z.enum(LOYALTY_SETUP_TEMPLATE_VALUES),
    currency: Currency,
    target_return_percent: Decimal.default('5'),
    name: z.string().trim().min(1).max(120),
    points_name: z.string().trim().min(1).max(32).optional(),
    points_name_singular: z.string().trim().min(1).max(32).optional(),
    /** Names of the tiers from the base tier up; required for templates with tiers. */
    tier_names: z.array(z.string().trim().min(1).max(64)).length(3).optional(),
    channel_ids: z.array(Ref).max(50).optional(),
  }),
  output: z.object({
    created: z.boolean(),
    template: z.enum(LOYALTY_SETUP_TEMPLATE_VALUES),
    program: LoyaltyProgramSchema,
    tier_ids: z.array(z.string()),
    reward_ids: z.array(z.string()),
    earn_rule_ids: z.array(z.string()),
  }),
  permissions: ['loyalty:write'],
  http: { method: 'POST', path: '/loyalty/setup-from-template', success: 200 },
});

// ---------------------------------------------------------------------------------------------
// Simulation (§9.2 `loyalty.program.simulate`)

export const LOYALTY_SIMULATE_MAX_ORDERS = 50_000;

const TierCount = z.object({
  tier_id: z.string().nullable(),
  name: z.string().nullable(),
  members: z.number().int(),
});

export const LoyaltySimulationSchema = z.object({
  from: Timestamp,
  to: Timestamp,
  days: z.number().int(),
  /**
   * Where the orders come from: the purchase earn entries of the ledger in the period, or without
   * any (a program not live yet) the store's orders of the period.
   */
  source: z.enum(['earn_history', 'order_history']),
  orders_evaluated: z.number().int(),
  /** More than 50 000 orders: only the newest 50 000 were evaluated. */
  truncated: z.boolean(),
  points_issued_current: z.number().int(),
  points_issued_proposed: z.number().int(),
  /** Points at the liability point value of the current and the proposed program. */
  est_cost_current: MoneySchema,
  est_cost_proposed: MoneySchema,
  /** The cost scaled to 30 days. */
  est_monthly_cost_current: MoneySchema,
  est_monthly_cost_proposed: MoneySchema,
  tier_distribution_current: z.array(TierCount),
  tier_distribution_proposed: z.array(TierCount),
  /** Codes of the simplifications the estimate makes (see the operation summary). */
  assumptions: z.array(z.string()),
});
export type LoyaltySimulation = z.infer<typeof LoyaltySimulationSchema>;

export const loyaltyProgramSimulate = registry.define({
  name: 'loyalty_program.simulate',
  surface: 'admin',
  kind: 'read_action',
  title: 'Simulate loyalty program changes',
  summary:
    'Estimates points issued, their cost and the tier distribution if the proposed `changes` had applied to the purchase earnings of the last `last_n_days` (≤ 365), against what was actually issued. Changes: program rounding, `max_points_per_order` and liability point value; per channel the earn rate and point value; per tier the earn multiplier and threshold; per earn rule on or off, fixed points, multiplier and per-unit rate (new rules and changed conditions are not simulated). A program without purchase earnings in the period is estimated from the orders of the store (`source: order_history`). Never writes. Assumptions (codes in `assumptions`): bonus rules award what they did (`bonus_rules_unchanged`), a channel’s new rate applies to the orders in its currency (`channel_by_currency`), line rate overrides scale with the channel rate (`line_overrides_scaled`), reversals are not subtracted (`gross_of_reversals`), and with `points` as the tier metric each member’s qualifying points scale with the change of points issued (`tier_points_scaled`); from the order history every order earns (`all_orders_earn`) on its gross total (`order_total_as_basis`) without bonus rules (`bonus_rules_not_counted`).',
  input: z.object({
    changes: z
      .object({
        program: z
          .object({
            rounding_mode: z.enum(['floor', 'round_half_up', 'ceil']).optional(),
            max_points_per_order: z.number().int().positive().nullable().optional(),
            liability_point_value_amount: Money.optional(),
          })
          .strict()
          .optional(),
        channels: z
          .array(
            z
              .object({
                channel_id: Ref,
                earn_points_per_unit: Decimal.optional(),
                point_value_amount: Money.optional(),
              })
              .strict(),
          )
          .max(50)
          .optional(),
        tiers: z
          .array(
            z
              .object({
                tier_id: Ref,
                earn_multiplier: Decimal.optional(),
                threshold_value: Money.optional(),
              })
              .strict(),
          )
          .max(20)
          .optional(),
        rules: z
          .array(
            z
              .object({
                rule_id: Ref,
                is_active: z.boolean().optional(),
                points_fixed: z.number().int().positive().optional(),
                multiplier: Decimal.optional(),
                points_per_unit_override: Decimal.optional(),
              })
              .strict(),
          )
          .max(50)
          .optional(),
      })
      .strict()
      .default({}),
    sample: z
      .object({ last_n_days: z.number().int().min(1).max(365).default(90) })
      .default({ last_n_days: 90 }),
  }),
  output: LoyaltySimulationSchema,
  permissions: ['loyalty:read'],
  http: { method: 'POST', path: '/loyalty/program/simulate', success: 200 },
});

// ---------------------------------------------------------------------------------------------
// Member balance explained

/**
 * What a ledger entry means, as a code and its values (the dashboard or agent words it, 01 §17):
 * `earn.purchase`, `earn.<rule_type>`, `earn_reversal.order`, `redeem.<redemption_type>`,
 * `redeem_reversal`, `expire`, `adjust.<reason_code>`, `import`, `debt_settlement`.
 */
export const LoyaltyExplanationSchema = z.object({
  code: z.string(),
  params: z.record(z.string(), z.union([z.string(), z.number(), z.null()])),
});

export const LoyaltyBalanceExplanationSchema = z.object({
  member: LoyaltyMemberSchema,
  tier: z.object({ id: z.string(), name: z.string() }).nullable(),
  /** What the member can redeem now: `available − held`, 0 while there is debt (§8.5). */
  spendable_points: z.number().int(),
  /** Available and pending lots with points left, soonest expiry first. */
  lots: z.array(LoyaltyLotSchema),
  /** Pending points by the day they become available (null: when the order is delivered). */
  pending_schedule: z.array(
    z.object({ available_on: z.string().nullable(), points: z.number().int() }),
  ),
  /** Available points by the day they expire. */
  expiries: z.array(z.object({ expires_on: z.string(), points: z.number().int() })),
  debt_points: z.number().int(),
  recent_entries: z.array(
    LoyaltyLedgerEntrySchema.extend({ explanation: LoyaltyExplanationSchema }),
  ),
});
export type LoyaltyBalanceExplanation = z.infer<typeof LoyaltyBalanceExplanationSchema>;

export const loyaltyMemberExplainBalance = registry.define({
  name: 'loyalty_member.explain_balance',
  surface: 'admin',
  kind: 'read_action',
  title: 'Explain a member’s points balance',
  summary:
    'Why a member (`id` `lmb_…` or `customer_id`) has the balance they have: balances, tier, the open lots (soonest expiry first), pending points by availability day, available points by expiry day, debt, and the last 20 ledger entries each with an explanation code (`earn.purchase`, `adjust.goodwill`, `expire`, …) and its values.',
  input: z.object({ id: Ref.optional(), customer_id: Ref.optional() }),
  output: LoyaltyBalanceExplanationSchema,
  permissions: ['loyalty:read'],
  http: { method: 'POST', path: '/loyalty/member/explain-balance', success: 200 },
});
