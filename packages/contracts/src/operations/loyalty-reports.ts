// F20 §8.13, §9.3 and §12.2/§12.10 loyalty reports (slice F20.13): liability, points flow,
// tier distribution and the overview KPIs, all computed from the F20 ledger, lots, members, tiers,
// redemptions and referrals. Operation names have two parts (`loyalty_report.liability` for the
// spec's `loyalty.report.liability`). Days are UTC days. Handlers: apps/api/src/loyalty/reports.ts.
import { z } from 'zod';
import { LOYALTY_REDEMPTION_TYPE_VALUES } from './loyalty.js';
import { registry } from './registry.js';

const ReportDate = z.iso.date();
const Timestamp = z.iso.datetime({ offset: true });
const Points = z.number().int();
/** A decimal amount with 2 places (ROUND_HALF_UP). */
const MoneySchema = z.object({ amount: z.string(), currency: z.string() });
/** A percentage with 2 places, or null when the denominator is 0. */
const Rate = z.string().nullable();

export const LOYALTY_REPORT_GRANULARITY_VALUES = ['day', 'week', 'month'] as const;
export const LOYALTY_LIABILITY_GROUP_VALUES = ['none', 'channel', 'tier'] as const;
export const LOYALTY_OVERVIEW_PERIOD_VALUES = ['7d', '30d', '90d', '12m'] as const;

const Balances = {
  /** `available_points + pending_points − debt_points`. */
  outstanding_points: Points,
  /** Remaining points of lots not yet available at `as_of`. */
  pending_points: Points,
  /** Remaining points of available lots at `as_of` (before debt). */
  available_points: Points,
  /** Reversal debt not yet repaid at `as_of`. */
  debt_points: Points,
};

export const LoyaltyLiabilityGroupSchema = z.object({
  /** Tier id (`ltr_…`) or currency of the members' last purchase; null for no tier / no purchase. */
  key: z.string().nullable(),
  /** Tier name; null for the other groupings. */
  label: z.string().nullable(),
  /** Program channels valued in this group's currency (channel grouping only). */
  channel_ids: z.array(z.string()),
  members: z.number().int(),
  ...Balances,
  point_value: MoneySchema,
  liability: MoneySchema,
  expected_liability: MoneySchema.nullable(),
});
export type LoyaltyLiabilityGroup = z.infer<typeof LoyaltyLiabilityGroupSchema>;

export const LoyaltyLiabilityReportSchema = z.object({
  as_of: ReportDate,
  /** The instant the balances are taken at: the end of the `as_of` UTC day, or now for today. */
  as_of_time: Timestamp,
  ...Balances,
  point_value: MoneySchema,
  liability: MoneySchema,
  expected_breakage_percent: z.string().nullable(),
  /** `liability × (1 − expected_breakage_percent / 100)`; null without an expected breakage. */
  expected_liability: MoneySchema.nullable(),
  /** Available points by the UTC month they expire in, the 12 months from `as_of`. */
  expiring: z.array(z.object({ month: z.string(), points: Points, amount: z.string() })),
  /** Available points expiring after those 12 months. */
  expiring_later_points: Points,
  /** Available points without an expiry date. */
  never_expiring_points: Points,
  by_group: z.array(LoyaltyLiabilityGroupSchema),
  /** Non-production environment: points have no monetary value (§14). */
  is_test_data: z.boolean(),
});
export type LoyaltyLiabilityReport = z.infer<typeof LoyaltyLiabilityReportSchema>;

export const loyaltyReportLiability = registry.define({
  name: 'loyalty_report.liability',
  surface: 'admin',
  kind: 'read_action',
  title: 'Loyalty points liability',
  summary:
    'Outstanding points at the end of the `as_of` UTC day (default today), rebuilt from the ledger and lots (§8.13): pending, available, debt, their value at the program liability point value, the expected liability after `expected_breakage_percent`, and the available points by expiry month. `group_by=tier` splits by the tier each member held at `as_of`; `group_by=channel` by the currency of the member’s last purchase, valued at that program channel’s point value (members without a purchase in the liability currency).',
  input: z.object({
    as_of: ReportDate.optional(),
    group_by: z.enum(LOYALTY_LIABILITY_GROUP_VALUES).default('none'),
  }),
  output: LoyaltyLiabilityReportSchema,
  permissions: ['loyalty:read', 'analytics:read'],
  http: { method: 'GET', path: '/loyalty/reports/liability' },
});

const FlowShape = {
  /** Σ `earn` entries. */
  earned: Points,
  earned_by_rule_type: z.record(z.string(), Points),
  /** Σ `earn_reversal` entries (as a positive number). */
  reversed: Points,
  /** Points redeemed less those given back (`redeem` − `redeem_reversal`). */
  redeemed: Points,
  redeemed_by_type: z.record(z.enum(LOYALTY_REDEMPTION_TYPE_VALUES), Points),
  /** Σ `expire` entries (as a positive number). */
  expired: Points,
  /** Σ `adjust` and `import` entries (signed). */
  adjusted: Points,
  /** Debit points neither taken from lots nor kept as debt (`clamp_to_zero`). */
  written_off: Points,
  /** `earned − reversed − redeemed − expired + adjusted + written_off`: the change of outstanding points. */
  net_change: Points,
  /** `expired / (expired + redeemed)` in percent (§8.13). */
  breakage_rate: Rate,
  /** `redeemed / earned` in percent (§8.13). */
  redemption_rate: Rate,
  members_enrolled: z.number().int(),
  /** Members who earned or redeemed. */
  active_members: z.number().int(),
};

export const LoyaltyFlowSchema = z.object(FlowShape);
export type LoyaltyFlow = z.infer<typeof LoyaltyFlowSchema>;

export const LoyaltyBreakdownReportSchema = z.object({
  from: ReportDate,
  to: ReportDate,
  granularity: z.enum(LOYALTY_REPORT_GRANULARITY_VALUES),
  /** One bucket per day, ISO week (Monday) or month; `start` is the bucket’s first UTC day. */
  series: z.array(z.object({ start: ReportDate, ...FlowShape })),
  totals: LoyaltyFlowSchema,
});
export type LoyaltyBreakdownReport = z.infer<typeof LoyaltyBreakdownReportSchema>;

export const loyaltyReportBreakdown = registry.define({
  name: 'loyalty_report.breakdown',
  surface: 'admin',
  kind: 'read_action',
  title: 'Loyalty points flow',
  summary:
    'Points earned (by rule type), reversed, redeemed net of restores (by redemption type), expired, adjusted and written off per day, week or month between `from` and `to` (UTC days, inclusive; at most 400 days by day, 3 years otherwise), with breakage rate, redemption rate, members enrolled and active members, and the totals of the period. `net_change` of the totals equals the change of outstanding points of the liability report.',
  input: z.object({
    from: ReportDate,
    to: ReportDate,
    granularity: z.enum(LOYALTY_REPORT_GRANULARITY_VALUES).default('month'),
  }),
  output: LoyaltyBreakdownReportSchema,
  permissions: ['loyalty:read'],
  http: { method: 'GET', path: '/loyalty/reports/breakdown' },
});

const TierMovementSchema = z.object({
  days: z.number().int(),
  upgrades: z.number().int(),
  downgrades: z.number().int(),
  /** Changes from → to (from null: the member’s first tier). */
  matrix: z.array(
    z.object({
      from_tier_id: z.string().nullable(),
      to_tier_id: z.string(),
      count: z.number().int(),
    }),
  ),
});

export const LoyaltyTierDistributionSchema = z.object({
  as_of: ReportDate,
  tiers: z.array(
    z.object({
      tier_id: z.string(),
      name: z.string(),
      rank: z.number().int(),
      status: z.enum(['active', 'archived']),
      members: z.number().int(),
    }),
  ),
  /** Members enrolled by `as_of` without a tier then. */
  members_without_tier: z.number().int(),
  movements: z.array(TierMovementSchema),
});
export type LoyaltyTierDistribution = z.infer<typeof LoyaltyTierDistributionSchema>;

export const loyaltyReportTierDistribution = registry.define({
  name: 'loyalty_report.tier_distribution',
  surface: 'admin',
  kind: 'read_action',
  title: 'Loyalty tier distribution',
  summary:
    'Members per tier at the end of the `as_of` UTC day (default today) from the tier history, active and archived tiers by rank, and the tier movements (from → to counts, upgrades, downgrades) of the 30 and 90 days up to `as_of`. Members who are not active today are not counted.',
  input: z.object({ as_of: ReportDate.optional() }),
  output: LoyaltyTierDistributionSchema,
  permissions: ['loyalty:read'],
  http: { method: 'GET', path: '/loyalty/reports/tiers' },
});

const KpiSchema = z.object({
  from: ReportDate,
  to: ReportDate,
  /** Members enrolled by `to` and not closed. */
  members_total: z.number().int(),
  members_new: z.number().int(),
  active_members: z.number().int(),
  points_earned: Points,
  points_redeemed: Points,
  redemption_rate: Rate,
  breakage_rate: Rate,
  /** Points earned at the liability point value. */
  points_cost: MoneySchema,
  /** Orders customers placed as members (F18 counted orders). */
  member_orders: z.number().int(),
  /** Their gross total less refunds, in the liability currency. */
  member_revenue: MoneySchema,
  /** The same of all orders, guests included. */
  total_revenue: MoneySchema,
  /** `member_revenue / total_revenue` in percent. */
  member_revenue_share: Rate,
  /** Of the customers who ordered in the period: percent with at least 2 orders up to its end. */
  repeat_rate_members: Rate,
  repeat_rate_others: Rate,
  /** Currencies left out of the amounts for want of an exchange rate. */
  currencies_without_rate: z.array(z.string()),
});

export const LoyaltyOverviewSchema = z.object({
  period: z.enum(LOYALTY_OVERVIEW_PERIOD_VALUES),
  current: KpiSchema,
  /** The period of the same length just before. */
  previous: KpiSchema,
  /** Null without `analytics:read`. */
  liability: z
    .object({
      outstanding_points: Points,
      liability: MoneySchema,
      expected_liability: MoneySchema.nullable(),
    })
    .nullable(),
  alerts: z.object({
    referrals_on_hold: z.number().int(),
    custom_rewards_pending: z.number().int(),
    members_with_debt: z.number().int(),
    rules_budget_exhausted: z.number().int(),
  }),
  /** The 5 rules that gave the most points in the period (net of reversals). */
  top_rules: z.array(
    z.object({
      rule_id: z.string().nullable(),
      name: z.string().nullable(),
      rule_type: z.string().nullable(),
      points: Points,
    }),
  ),
  /** The 5 rewards redeemed most in the period. */
  top_rewards: z.array(
    z.object({
      reward_id: z.string(),
      name: z.string(),
      redemptions: z.number().int(),
      points: Points,
    }),
  ),
  /** Since the referral program started: code clicks, friends who signed up, qualified, rewarded. */
  referral_funnel: z
    .object({
      clicks: z.number().int(),
      signups: z.number().int(),
      qualified: z.number().int(),
      rewarded: z.number().int(),
    })
    .nullable(),
  is_test_data: z.boolean(),
});
export type LoyaltyOverview = z.infer<typeof LoyaltyOverviewSchema>;

export const loyaltyReportOverview = registry.define({
  name: 'loyalty_report.overview',
  surface: 'admin',
  kind: 'read_action',
  title: 'Loyalty overview',
  summary:
    'The §12.2 KPIs of the last 7, 30 or 90 days or 12 months up to today (UTC days) and of the period before: members (total, new, active), points earned and redeemed, redemption and breakage rates; outstanding liability (with `analytics:read`), the alerts (referrals on hold, custom rewards waiting, members with debt, rules out of budget), the top earn rules and rewards of the period and the referral funnel. Revenue counts F18 orders (gross less refunds) in the liability currency; `repeat_rate_members` and `repeat_rate_others` compare how many of the customers who ordered came back.',
  input: z.object({ period: z.enum(LOYALTY_OVERVIEW_PERIOD_VALUES).default('30d') }),
  output: LoyaltyOverviewSchema,
  permissions: ['loyalty:read'],
  http: { method: 'GET', path: '/loyalty/reports/overview' },
});

export const LOYALTY_RULE_REPORT_WINDOW_DAYS = 30;

export const LoyaltyRuleReportSchema = z.object({
  from: ReportDate,
  to: ReportDate,
  rules: z.array(
    z.object({
      /** Null for earnings without an earn rule. */
      rule_id: z.string().nullable(),
      name: z.string().nullable(),
      rule_type: z.string(),
      /** Times the rule gave points. */
      awards: z.number().int(),
      members: z.number().int(),
      /** Points issued, before reversals. */
      points: Points,
      /** At the liability point value. */
      cost: MoneySchema,
      /** `order`: the orders the points were for; `after_award`: those placed in the 30 days after. */
      attribution: z.enum(['order', 'after_award']),
      orders: z.number().int(),
      /** Gross less refunds of those orders, in the liability currency. */
      revenue: MoneySchema,
      /** `revenue / cost` with 2 places; null without a cost. */
      revenue_per_cost: z.string().nullable(),
    }),
  ),
  currencies_without_rate: z.array(z.string()),
  is_test_data: z.boolean(),
});
export type LoyaltyRuleReport = z.infer<typeof LoyaltyRuleReportSchema>;

export const loyaltyReportRules = registry.define({
  name: 'loyalty_report.rules',
  surface: 'admin',
  kind: 'read_action',
  title: 'Loyalty earn rule return',
  summary:
    'Per earn rule with earnings between `from` and `to` (UTC days, inclusive, at most 400 days): awards, members, points issued, their cost at the liability point value, and the orders and revenue influenced (§12.10): the orders the points were given for, or for rules without an order (sign-up, review, …) the orders of the member in the 30 days after the award. The extra points of multiplier and per-unit rules are taken off the purchase rule, split evenly when several applied. One order can count for several rules.',
  input: z.object({ from: ReportDate, to: ReportDate }),
  output: LoyaltyRuleReportSchema,
  permissions: ['loyalty:read'],
  http: { method: 'GET', path: '/loyalty/reports/rules' },
});
