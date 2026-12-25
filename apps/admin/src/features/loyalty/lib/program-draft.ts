import type {
  loyaltyProgramUpdate,
  LoyaltyProgram,
  LoyaltyProgramChannel,
  LoyaltyTier,
} from '@commerce/contracts';
import type { z } from 'zod';

// F20 §12.1 setup wizard and the Settings sections: the program settings as form text, the
// templates the empty state offers, the checks of each step and the patches they save.

type Program = LoyaltyProgram;
export type ProgramPatch = Omit<z.input<typeof loyaltyProgramUpdate.input>, 'expected_version'>;

export const SETUP_TEMPLATES = ['simple', 'tiered', 'vip_spend', 'scratch'] as const;
export type SetupTemplate = (typeof SETUP_TEMPLATES)[number];
export const WIZARD_STEPS = [1, 2, 3, 4, 5] as const;
export type WizardStep = (typeof WIZARD_STEPS)[number];
/** §12.1 step 3 warning offsets, in days before a lot expires. */
export const WARNING_DAY_CHOICES = [60, 30, 14, 7, 1] as const;

/** The program settings the wizard and the Settings sections edit, numbers as typed text. */
export type ProgramDraft = {
  name: string;
  points_name: string;
  points_name_singular: string;
  enrollment_mode: Program['enrollment_mode'];
  allow_guest_earning_claim: boolean;
  guest_claim_lookback_days: string;
  terms_url: string;
  earn_basis_tax_mode: Program['earn_basis_tax_mode'];
  earn_include_shipping: boolean;
  earn_exclude_gift_card_tender: boolean;
  earn_exclude_store_credit_tender: boolean;
  earn_trigger: Program['earn_trigger'];
  rounding_mode: Program['rounding_mode'];
  max_points_per_order: string;
  max_balance: string;
  pending_mode: Program['pending_mode'];
  pending_days: string;
  expiry_policy: Program['expiry_policy'];
  expiry_months: string;
  inactivity_months: string;
  expiry_warning_days: number[];
  negative_balance_policy: Program['negative_balance_policy'];
  restore_points_on_order_cancel: boolean;
  restore_points_on_refund: boolean;
  liability_currency: string;
  liability_point_value_amount: string;
  expected_breakage_percent: string;
  tier_metric: Program['tier_metric'];
  tier_period: Program['tier_period'];
  tier_retention_months: string;
  tier_grace_days: string;
  tier_downgrade_mode: Program['tier_downgrade_mode'];
};

/** One channel row of §12.1 step 2. */
export type ChannelDraft = {
  channel_id: string;
  name: string;
  currency: string;
  enabled: boolean;
  redemption: boolean;
  earn: string;
  value: string;
  min_redeem: string;
  step: string;
  max_percent: string;
  /** The program already has this channel (so turning it off saves `is_enabled: false`). */
  saved: boolean;
};

/** A tier row of §12.1 step 4 that is not created yet. */
export type TierDraft = {
  key: string;
  name: string;
  threshold: string;
  multiplier: string;
  free_shipping: boolean;
};

const text = (value: number | string | null | undefined) =>
  value === null || value === undefined ? '' : String(value);

export function draftOf(program: Program): ProgramDraft {
  return {
    name: program.name,
    points_name: program.points_name,
    points_name_singular: program.points_name_singular,
    enrollment_mode: program.enrollment_mode,
    allow_guest_earning_claim: program.allow_guest_earning_claim,
    guest_claim_lookback_days: text(program.guest_claim_lookback_days),
    terms_url: program.terms_url ?? '',
    earn_basis_tax_mode: program.earn_basis_tax_mode,
    earn_include_shipping: program.earn_include_shipping,
    earn_exclude_gift_card_tender: program.earn_exclude_gift_card_tender,
    earn_exclude_store_credit_tender: program.earn_exclude_store_credit_tender,
    earn_trigger: program.earn_trigger,
    rounding_mode: program.rounding_mode,
    max_points_per_order: text(program.max_points_per_order),
    max_balance: text(program.max_balance),
    pending_mode: program.pending_mode,
    pending_days: text(program.pending_days),
    expiry_policy: program.expiry_policy,
    expiry_months: text(program.expiry_months ?? 12),
    inactivity_months: text(program.inactivity_months ?? 12),
    expiry_warning_days: [...program.expiry_warning_days],
    negative_balance_policy: program.negative_balance_policy,
    restore_points_on_order_cancel: program.restore_points_on_order_cancel,
    restore_points_on_refund: program.restore_points_on_refund,
    liability_currency: program.liability_currency,
    liability_point_value_amount: program.liability_point_value_amount,
    expected_breakage_percent: program.expected_breakage_percent ?? '',
    tier_metric: program.tier_metric,
    tier_period: program.tier_period,
    tier_retention_months: text(program.tier_retention_months),
    tier_grace_days: text(program.tier_grace_days),
    tier_downgrade_mode: program.tier_downgrade_mode,
  };
}

/** The §5.1 defaults with a template's choices (§12.1 template cards). */
export function templateDraft(
  template: SetupTemplate,
  currency: string,
  pointsName: { plural: string; singular: string },
): ProgramDraft {
  return {
    name: '',
    points_name: pointsName.plural,
    points_name_singular: pointsName.singular,
    enrollment_mode: 'automatic',
    allow_guest_earning_claim: true,
    guest_claim_lookback_days: '90',
    terms_url: '',
    earn_basis_tax_mode: 'net',
    earn_include_shipping: false,
    earn_exclude_gift_card_tender: true,
    earn_exclude_store_credit_tender: false,
    earn_trigger: 'order_paid',
    rounding_mode: 'floor',
    max_points_per_order: '',
    max_balance: '',
    pending_mode: template === 'scratch' ? 'immediate' : 'return_window',
    pending_days: '0',
    expiry_policy: template === 'scratch' ? 'none' : 'fixed_lot',
    expiry_months: '12',
    inactivity_months: '12',
    expiry_warning_days: template === 'scratch' ? [] : [30, 7],
    negative_balance_policy: 'allow_debt',
    restore_points_on_order_cancel: true,
    restore_points_on_refund: true,
    liability_currency: currency,
    liability_point_value_amount: '0.01',
    expected_breakage_percent: '',
    tier_metric: template === 'vip_spend' ? 'spend' : 'points',
    tier_period: 'rolling_12_months',
    tier_retention_months: '12',
    tier_grace_days: '30',
    tier_downgrade_mode: 'to_qualified',
  };
}

let tierKey = 0;
export function newTierDraft(name = '', threshold = '', multiplier = '1'): TierDraft {
  tierKey += 1;
  return { key: `t${String(tierKey)}`, name, threshold, multiplier, free_shipping: false };
}

/** The tier rows a template starts with (§12.1 step 4), named in the dashboard language. */
export function templateTiers(
  template: SetupTemplate,
  names: { base: string; silver: string; gold: string; vip: string },
): TierDraft[] {
  if (template === 'tiered') {
    return [
      newTierDraft(names.base, '0', '1'),
      newTierDraft(names.silver, '1000', '1.25'),
      newTierDraft(names.gold, '3000', '1.5'),
    ];
  }
  if (template === 'vip_spend') {
    const vip = newTierDraft(names.vip, '1000', '1.5');
    return [newTierDraft(names.base, '0', '1'), { ...vip, free_shipping: true }];
  }
  return [];
}

export function channelDrafts(
  channels: readonly { id: string; name: string; currency: string }[],
  saved: readonly LoyaltyProgramChannel[],
  pointValue: string,
): ChannelDraft[] {
  return channels.map((channel, index) => {
    const row = saved.find((entry) => entry.channel_id === channel.id);
    return {
      channel_id: channel.id,
      name: channel.name,
      currency: channel.currency,
      enabled: row ? row.is_enabled : saved.length === 0 && index === 0,
      redemption: row?.is_redemption_enabled ?? true,
      earn: row?.earn_points_per_unit ?? '1',
      value: row?.point_value_amount ?? pointValue,
      min_redeem: text(row?.min_redeem_points ?? 0),
      step: text(row?.redeem_step_points ?? 1),
      max_percent: row?.max_redeem_percent_of_order ?? '100',
      saved: row !== undefined,
    };
  });
}

/** `earn × value` as a percentage of the order (§5.2 note), null when not numbers. */
export function returnPercent(earn: string, value: string): number | null {
  const rate = Number(earn) * Number(value) * 100;
  return Number.isFinite(rate) && earn.trim() !== '' && value.trim() !== '' ? rate : null;
}

const isWhole = (value: string, min: number, max: number) => {
  const number = Number(value);
  return value.trim() !== '' && Number.isInteger(number) && number >= min && number <= max;
};
const isPositive = (value: string) => value.trim() !== '' && Number(value) > 0;
const optionalWhole = (value: string) => (value.trim() === '' ? null : Number(value));

/** Problems that block a step, as message keys of `loyaltyMessages.wizard.problem`. */
export type DraftProblem =
  | 'name_required'
  | 'points_names_required'
  | 'lookback_days'
  | 'terms_url'
  | 'channel_required'
  | 'point_value'
  | 'earn_rate'
  | 'redeem_limits'
  | 'pending_days'
  | 'expiry_months'
  | 'tier_numbers'
  | 'tier_thresholds'
  | 'tier_names'
  | 'caps'
  | 'breakage';

export function basicsProblems(draft: ProgramDraft): DraftProblem[] {
  const problems: DraftProblem[] = [];
  if (draft.name.trim() === '') problems.push('name_required');
  if (draft.points_name.trim() === '' || draft.points_name_singular.trim() === '') {
    problems.push('points_names_required');
  }
  if (draft.allow_guest_earning_claim && !isWhole(draft.guest_claim_lookback_days, 0, 365)) {
    problems.push('lookback_days');
  }
  if (draft.terms_url.trim() !== '' && !URL.canParse(draft.terms_url.trim())) {
    problems.push('terms_url');
  }
  return problems;
}

export function earningProblems(
  draft: ProgramDraft,
  rows: readonly ChannelDraft[],
): DraftProblem[] {
  const problems: DraftProblem[] = [];
  const enabled = rows.filter((row) => row.enabled);
  if (rows.length > 0 && enabled.length === 0) problems.push('channel_required');
  if (enabled.some((row) => !isPositive(row.value))) problems.push('point_value');
  if (enabled.some((row) => row.earn.trim() === '' || Number(row.earn) < 0)) {
    problems.push('earn_rate');
  }
  if (
    enabled.some(
      (row) =>
        !isWhole(row.min_redeem, 0, 10_000_000) ||
        !isWhole(row.step, 1, 10_000_000) ||
        !(Number(row.max_percent) > 0 && Number(row.max_percent) <= 100),
    )
  ) {
    problems.push('redeem_limits');
  }
  if (
    (draft.max_points_per_order.trim() !== '' &&
      !isWhole(draft.max_points_per_order, 1, 1_000_000_000)) ||
    (draft.max_balance.trim() !== '' && !isWhole(draft.max_balance, 1, 1_000_000_000))
  ) {
    problems.push('caps');
  }
  return problems;
}

/** §12.1 step 2 warning: the return % of the enabled channels differs more than 2×. */
export function returnSpreadWarning(rows: readonly ChannelDraft[]): boolean {
  const rates = rows
    .filter((row) => row.enabled)
    .map((row) => returnPercent(row.earn, row.value))
    .filter((rate): rate is number => rate !== null && rate > 0);
  if (rates.length < 2) return false;
  return Math.max(...rates) > 2 * Math.min(...rates);
}

export function availabilityProblems(draft: ProgramDraft): DraftProblem[] {
  const problems: DraftProblem[] = [];
  if (draft.pending_mode !== 'immediate' && !isWhole(draft.pending_days, 0, 365)) {
    problems.push('pending_days');
  }
  if (draft.expiry_policy === 'fixed_lot' && !isWhole(draft.expiry_months, 1, 120)) {
    problems.push('expiry_months');
  }
  if (draft.expiry_policy === 'inactivity' && !isWhole(draft.inactivity_months, 1, 60)) {
    problems.push('expiry_months');
  }
  return problems;
}

export function balanceProblems(draft: ProgramDraft): DraftProblem[] {
  const problems: DraftProblem[] = [];
  if (!isPositive(draft.liability_point_value_amount)) problems.push('point_value');
  const breakage = draft.expected_breakage_percent.trim();
  if (breakage !== '' && !(Number(breakage) >= 0 && Number(breakage) <= 100)) {
    problems.push('breakage');
  }
  return problems;
}

/** §12.1 step 4: base tier at 0, thresholds increasing over the existing ladder. */
export function tierProblems(
  draft: ProgramDraft,
  rows: readonly TierDraft[],
  existing: readonly LoyaltyTier[],
): DraftProblem[] {
  const problems: DraftProblem[] = [];
  if (!isWhole(draft.tier_retention_months, 1, 36) || !isWhole(draft.tier_grace_days, 0, 365)) {
    problems.push('tier_numbers');
  }
  if (rows.some((row) => row.name.trim() === '')) problems.push('tier_names');
  const names = [...existing.map((tier) => tier.name), ...rows.map((row) => row.name.trim())];
  if (new Set(names.map((name) => name.toLowerCase())).size !== names.length) {
    problems.push('tier_names');
  }
  if (rows.some((row) => !(Number(row.multiplier) >= 1 && Number(row.multiplier) <= 10))) {
    problems.push('tier_numbers');
  }
  const thresholds = [
    ...existing.map((tier) => Number(tier.threshold_value)),
    ...rows.map((row) => (row.threshold.trim() === '' ? Number.NaN : Number(row.threshold))),
  ];
  const increasing = thresholds.every(
    (value, index) =>
      Number.isFinite(value) && (index === 0 ? value === 0 : value > (thresholds[index - 1] ?? 0)),
  );
  if (thresholds.length > 0 && !increasing) problems.push('tier_thresholds');
  return [...new Set(problems)];
}

export function basicsPatch(draft: ProgramDraft): ProgramPatch {
  return {
    name: draft.name.trim(),
    points_name: draft.points_name.trim(),
    points_name_singular: draft.points_name_singular.trim(),
    enrollment_mode: draft.enrollment_mode,
    allow_guest_earning_claim: draft.allow_guest_earning_claim,
    ...(draft.allow_guest_earning_claim
      ? { guest_claim_lookback_days: Number(draft.guest_claim_lookback_days) }
      : {}),
    terms_url: draft.terms_url.trim() === '' ? null : draft.terms_url.trim(),
  };
}

export function earningPatch(draft: ProgramDraft): ProgramPatch {
  return {
    earn_basis_tax_mode: draft.earn_basis_tax_mode,
    earn_include_shipping: draft.earn_include_shipping,
    earn_exclude_gift_card_tender: draft.earn_exclude_gift_card_tender,
    earn_exclude_store_credit_tender: draft.earn_exclude_store_credit_tender,
    earn_trigger: draft.earn_trigger,
    rounding_mode: draft.rounding_mode,
    max_points_per_order: optionalWhole(draft.max_points_per_order),
    max_balance: optionalWhole(draft.max_balance),
  };
}

export function availabilityPatch(draft: ProgramDraft): ProgramPatch {
  return {
    pending_mode: draft.pending_mode,
    ...(draft.pending_mode === 'immediate' ? {} : { pending_days: Number(draft.pending_days) }),
    expiry_policy: draft.expiry_policy,
    ...(draft.expiry_policy === 'fixed_lot' ? { expiry_months: Number(draft.expiry_months) } : {}),
    ...(draft.expiry_policy === 'inactivity'
      ? { inactivity_months: Number(draft.inactivity_months) }
      : {}),
    expiry_warning_days: [...draft.expiry_warning_days].sort((a, b) => b - a),
  };
}

export function balancePatch(draft: ProgramDraft): ProgramPatch {
  return {
    negative_balance_policy: draft.negative_balance_policy,
    restore_points_on_order_cancel: draft.restore_points_on_order_cancel,
    restore_points_on_refund: draft.restore_points_on_refund,
    liability_point_value_amount: draft.liability_point_value_amount.trim(),
    expected_breakage_percent:
      draft.expected_breakage_percent.trim() === '' ? null : draft.expected_breakage_percent.trim(),
  };
}

export function tierSettingsPatch(draft: ProgramDraft): ProgramPatch {
  return {
    tier_metric: draft.tier_metric,
    tier_period: draft.tier_period,
    tier_retention_months: Number(draft.tier_retention_months),
    tier_grace_days: Number(draft.tier_grace_days),
    tier_downgrade_mode: draft.tier_downgrade_mode,
    ...(draft.tier_metric === 'spend' ? { tier_spend_currency: draft.liability_currency } : {}),
  };
}

/**
 * The liability value follows the first enabled channel in the liability currency (or the first
 * enabled channel, whose currency becomes the liability currency) when the wizard saves step 2.
 */
export function liabilityFromChannels(
  draft: ProgramDraft,
  rows: readonly ChannelDraft[],
): Pick<ProgramPatch, 'liability_currency' | 'liability_point_value_amount'> {
  const enabled = rows.filter((row) => row.enabled);
  const row = enabled.find((entry) => entry.currency === draft.liability_currency) ?? enabled[0];
  if (!row) return {};
  return { liability_currency: row.currency, liability_point_value_amount: row.value.trim() };
}

/** §12.1 step 5 suggested rewards: amounts off worth whole points at the liability value. */
export function suggestedRewards(
  pointValue: string,
): { key: string; amount: string; points: number }[] {
  const value = Number(pointValue);
  if (!(value > 0)) return [];
  return [5, 10, 20].map((amount) => ({
    key: `off_${String(amount)}`,
    amount: amount.toFixed(2),
    points: Math.max(1, Math.round(amount / value)),
  }));
}

/** §12.1 step 5 earn rule quick toggles that F20.4 awards today. */
export const QUICK_RULES = [
  { key: 'signup', rule_type: 'signup', points: 100 },
  { key: 'newsletter_opt_in', rule_type: 'newsletter_opt_in', points: 50 },
  { key: 'review', rule_type: 'review', points: 50 },
] as const;
export type QuickRule = (typeof QUICK_RULES)[number];

/** The days of past orders to credit at activation (BR-F20-03, 0–365); empty is none. */
export const historyDaysOf = (value: string): number =>
  Math.min(365, Math.max(0, Math.trunc(Number(value)) || 0));
