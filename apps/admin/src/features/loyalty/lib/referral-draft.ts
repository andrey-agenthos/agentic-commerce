import type { ReferralProgram, ReferralReward } from '@commerce/contracts';

// The referral program form of F20 §12.9: what the merchant types, and the request it becomes.

/** The §8.11 signals the store scores, each with its points. */
export const FRAUD_SIGNALS = [
  'same_address',
  'disposable_email',
  'referee_email_similar',
  'velocity',
  'gift_card_only_payment',
] as const;
export type FraudSignalKey = (typeof FRAUD_SIGNALS)[number];
const DEFAULT_WEIGHTS: Record<FraudSignalKey, number> = {
  same_address: 40,
  disposable_email: 30,
  referee_email_similar: 25,
  velocity: 20,
  gift_card_only_payment: 10,
};

export type RewardDraft = {
  type: ReferralReward['type'];
  points: string;
  voucherId: string;
  validityDays: string;
  amounts: Record<string, string>;
};

export type ReferralDraft = {
  referrer: RewardDraft;
  referee: RewardDraft;
  timing: ReferralProgram['referee_reward_timing'];
  minOrder: Record<string, string>;
  waitForReturns: boolean;
  windowDays: string;
  newCustomersOnly: boolean;
  cap: string;
  capPeriod: NonNullable<ReferralProgram['cap_period']>;
  codePrefix: string;
  codeLength: string;
  shareUrl: string;
  shareMessage: string;
  termsUrl: string;
  invites: boolean;
  weights: Record<FraudSignalKey, string>;
  perDay: string;
  holdAt: string;
  rejectAt: string;
  autoReject: boolean;
};

function rewardDraft(reward: ReferralReward | undefined, fallback: Partial<RewardDraft>) {
  return {
    type: reward?.type ?? 'none',
    points: reward?.type === 'points' ? String(reward.points) : '',
    voucherId: reward?.type === 'voucher' ? reward.voucher_template_id : '',
    validityDays: reward?.type === 'voucher' ? String(reward.validity_days) : '30',
    amounts: reward?.type === 'store_credit' ? { ...reward.amount_by_currency } : {},
    ...(reward === undefined ? fallback : {}),
  } satisfies RewardDraft;
}

export function referralDraftOf(program: ReferralProgram | null): ReferralDraft {
  const fraud = program?.fraud_settings;
  const weight = (signal: FraudSignalKey) =>
    String(fraud ? (fraud.weights[signal] ?? 0) : DEFAULT_WEIGHTS[signal]);
  return {
    referrer: rewardDraft(program?.referrer_reward, { type: 'points', points: '500' }),
    referee: rewardDraft(program?.referee_reward, {}),
    timing: program?.referee_reward_timing ?? 'on_signup',
    minOrder: { ...program?.min_order_by_currency },
    waitForReturns: program?.require_return_window_passed ?? true,
    windowDays: String(program?.qualification_window_days ?? 60),
    newCustomersOnly: program?.new_customers_only ?? true,
    cap: String(program?.max_rewards_per_referrer ?? ''),
    capPeriod: program?.cap_period ?? 'year',
    codePrefix: program?.code_prefix ?? '',
    codeLength: String(program?.code_length ?? 8),
    shareUrl: program?.share_url_template ?? '{storefront_url}/?ref={code}',
    shareMessage: program?.share_message ?? '',
    termsUrl: program?.terms_url ?? '',
    invites: program?.allow_invites_by_email ?? false,
    weights: {
      same_address: weight('same_address'),
      disposable_email: weight('disposable_email'),
      referee_email_similar: weight('referee_email_similar'),
      velocity: weight('velocity'),
      gift_card_only_payment: weight('gift_card_only_payment'),
    },
    perDay: String(fraud?.velocity.max_referrals_per_referrer_per_day ?? 10),
    holdAt: String(fraud?.hold_threshold ?? 40),
    rejectAt: String(fraud?.reject_threshold ?? 80),
    autoReject: fraud?.auto_reject ?? false,
  };
}

const whole = (text: string) => Math.trunc(Number(text));
const textOrNull = (text: string) => (text.trim() === '' ? null : text.trim());

/** The amounts that were typed; an empty field leaves its currency out. */
function amountsOf(amounts: Record<string, string>): Record<string, string> {
  return Object.fromEntries(
    Object.entries(amounts)
      .map(([currency, amount]) => [currency, amount.trim()] as const)
      .filter(([, amount]) => amount !== ''),
  );
}

function rewardOf(draft: RewardDraft): ReferralReward {
  switch (draft.type) {
    case 'points':
      return { type: 'points', points: whole(draft.points) };
    case 'voucher':
      return {
        type: 'voucher',
        voucher_template_id: draft.voucherId,
        validity_days: whole(draft.validityDays),
      };
    case 'store_credit':
      return { type: 'store_credit', amount_by_currency: amountsOf(draft.amounts) };
    case 'none':
      return { type: 'none' };
  }
}

/** The create or update input; signals the form does not show keep their settings. */
export function referralBody(draft: ReferralDraft, program: ReferralProgram | null) {
  const minOrder = amountsOf(draft.minOrder);
  const cap = draft.cap.trim();
  const fraud = program?.fraud_settings;
  return {
    referrer_reward: rewardOf(draft.referrer),
    referee_reward: rewardOf(draft.referee),
    referee_reward_timing: draft.timing,
    min_order_by_currency: Object.keys(minOrder).length === 0 ? null : minOrder,
    require_return_window_passed: draft.waitForReturns,
    qualification_window_days: whole(draft.windowDays),
    new_customers_only: draft.newCustomersOnly,
    max_rewards_per_referrer: cap === '' ? null : whole(cap),
    cap_period: cap === '' ? null : draft.capPeriod,
    code_prefix: textOrNull(draft.codePrefix.toUpperCase()),
    code_length: whole(draft.codeLength),
    share_url_template: draft.shareUrl.trim(),
    share_message: textOrNull(draft.shareMessage),
    terms_url: textOrNull(draft.termsUrl),
    allow_invites_by_email: draft.invites,
    fraud_settings: {
      block_disposable_email: whole(draft.weights.disposable_email) > 0,
      normalize_email: fraud?.normalize_email ?? true,
      checks: {
        ...fraud?.checks,
        same_address: whole(draft.weights.same_address) > 0,
        velocity: whole(draft.weights.velocity) > 0,
        gift_card_only_payment: whole(draft.weights.gift_card_only_payment) > 0,
      },
      velocity: { max_referrals_per_referrer_per_day: whole(draft.perDay) },
      weights: {
        ...fraud?.weights,
        ...Object.fromEntries(FRAUD_SIGNALS.map((key) => [key, whole(draft.weights[key])])),
      },
      hold_threshold: whole(draft.holdAt),
      reject_threshold: whole(draft.rejectAt),
      auto_reject: draft.autoReject,
    },
  };
}
