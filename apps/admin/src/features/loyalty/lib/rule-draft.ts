import type { LOYALTY_EARN_RULE_TYPE_VALUES, LoyaltyEarnRule } from '@commerce/contracts';

/** The earn rule editor (F20 §12.5) as text fields, and the operation body they stand for. */

export type RuleType = (typeof LOYALTY_EARN_RULE_TYPE_VALUES)[number];
export type RuleMode = LoyaltyEarnRule['award_mode'];
export type CapPeriod = NonNullable<LoyaltyEarnRule['cap_period']>;
type NumberOp = 'eq' | 'gte' | 'lte';

export const SELECTOR_KEYS = [
  'product_ids',
  'category_ids',
  'brand_ids',
  'collection_ids',
  'tag_ids',
] as const;
export type SelectorKey = (typeof SELECTOR_KEYS)[number];
export type SelectorDraft = Record<SelectorKey, string[]>;

type Selector = Partial<Record<string, string[]>>;
type Conditions = LoyaltyEarnRule['conditions'];

export type RuleDraft = {
  name: string;
  description: string;
  type: RuleType;
  mode: RuleMode;
  points: string;
  multiplier: string;
  rate: string;
  scope: 'order' | 'line';
  stacking: 'max' | 'multiply';
  include: SelectorDraft;
  exclude: SelectorDraft;
  channels: string[];
  tiers: string[];
  minOrder: string;
  orderOp: NumberOp;
  orderNumber: string;
  minRating: string;
  minLength: string;
  verified: boolean;
  daysBefore: string;
  minMembership: string;
  birthDateStable: string;
  network: string;
  url: string;
  cta: string;
  startsAt: string;
  endsAt: string;
  capCount: string;
  capPoints: string;
  capPeriod: CapPeriod;
  budget: string;
  priority: string;
  immediate: boolean;
  expiry: string;
  storefront: boolean;
};

const selector = (value: unknown): SelectorDraft => {
  const source = (value ?? {}) as Selector;
  const of = (key: SelectorKey) => [...(source[key] ?? [])];
  return {
    product_ids: of('product_ids'),
    category_ids: of('category_ids'),
    brand_ids: of('brand_ids'),
    collection_ids: of('collection_ids'),
    tag_ids: of('tag_ids'),
  };
};
const text = (value: unknown) =>
  typeof value === 'string' || typeof value === 'number' ? String(value) : '';

export const isReviewRule = (type: RuleType) => type === 'review' || type === 'photo_review';
/** Rules an order earns; the others award on an event of the customer. */
export const isOrderRule = (type: RuleType) => type === 'purchase' || type === 'first_order';
/** Rules a member can earn many times, so a cap per period makes sense (BR-F20-15/17). */
export const isRepeatable = (type: RuleType) =>
  type === 'purchase' || isReviewRule(type) || type === 'custom_event';

export function draftFromRule(rule: LoyaltyEarnRule | null, currency: string): RuleDraft {
  const conditions: Conditions = rule?.conditions ?? {};
  const review = conditions.review ?? {};
  const birthday = conditions.birthday ?? {};
  const action = rule?.storefront_action ?? {};
  const type = rule?.rule_type ?? 'purchase';
  return {
    name: rule?.name ?? '',
    description: rule?.description ?? '',
    type,
    mode: rule?.award_mode ?? 'multiplier',
    points: text(rule?.points_fixed),
    multiplier: rule?.multiplier ?? '2',
    rate: rule?.points_per_unit_override ?? '',
    scope: rule?.scope ?? 'order',
    stacking: rule?.stacking ?? 'max',
    include: selector(conditions.products?.include),
    exclude: selector(conditions.products?.exclude),
    channels: [...(conditions.channel_ids ?? [])],
    tiers: [...(conditions.tier_ids ?? [])],
    minOrder: conditions.min_order_amount?.[currency] ?? '',
    orderOp: conditions.order_number_in_lifetime?.op ?? 'eq',
    orderNumber: text(conditions.order_number_in_lifetime?.value),
    minRating: text(review['min_rating']),
    minLength: text(review['min_body_length']),
    verified: review['require_verified_purchase'] === true,
    daysBefore: text(birthday['days_before']),
    minMembership: text(birthday['min_membership_days']),
    birthDateStable: text(birthday['birth_date_stable_days']),
    network: text(action['network']) || 'instagram',
    url: text(action['url']),
    cta: text(action['cta']),
    startsAt: rule?.starts_at ?? '',
    endsAt: rule?.ends_at ?? '',
    capCount: text(rule?.cap_count_per_member),
    capPoints: text(rule?.cap_points_per_member),
    capPeriod: rule?.cap_period ?? 'month',
    budget: text(rule?.budget_points_total),
    priority: text(rule?.priority ?? 100),
    immediate: rule?.pending_override === 'immediate',
    expiry: text(rule?.expiry_months_override),
    storefront: rule?.show_in_storefront ?? true,
  };
}

/** What the rule really uses: only purchase rules have modes and lines. */
export function effective(draft: RuleDraft): { mode: RuleMode; scope: 'order' | 'line' } {
  const mode = draft.type === 'purchase' ? draft.mode : 'fixed';
  if (mode === 'per_currency_unit') return { mode, scope: 'line' };
  return { mode, scope: mode === 'fixed' ? 'order' : draft.scope };
}

const optionalInt = (value: string) => (value.trim() === '' ? null : Math.trunc(Number(value)));
const optionalText = (value: string) => (value.trim() === '' ? null : value.trim());
const filled = (source: SelectorDraft): Selector =>
  Object.fromEntries(Object.entries(source).filter(([, ids]) => ids.length > 0));
const numbers = (entries: [string, string][]) =>
  Object.fromEntries(
    entries.flatMap(([key, value]) => {
      const number = optionalInt(value);
      return number === null ? [] : [[key, number]];
    }),
  );

/** The conditions of the draft; those the editor does not show (segments, events) are kept. */
function conditionsOf(draft: RuleDraft, saved: Conditions, currency: string): Conditions {
  const { scope } = effective(draft);
  const next: Conditions = {};
  if (saved.segment_ids) next.segment_ids = saved.segment_ids;
  if (saved.event) next.event = saved.event;
  if (saved.anniversary) next.anniversary = saved.anniversary;
  if (isOrderRule(draft.type)) {
    if (draft.channels.length > 0) next.channel_ids = draft.channels;
    if (draft.tiers.length > 0) next.tier_ids = draft.tiers;
    const minimum = optionalText(draft.minOrder);
    const amounts = {
      ...Object.fromEntries(
        Object.entries(saved.min_order_amount ?? {}).filter(([code]) => code !== currency),
      ),
      ...(minimum ? { [currency]: minimum } : {}),
    };
    if (Object.keys(amounts).length > 0) next.min_order_amount = amounts;
  }
  const orderNumber = optionalInt(draft.orderNumber);
  if (draft.type === 'purchase' && orderNumber !== null) {
    next.order_number_in_lifetime = { op: draft.orderOp, value: orderNumber };
  }
  if (scope === 'line') {
    // Variants are chosen through the API only; a saved choice stays.
    const kept = (source: { variant_ids?: string[] | undefined } | undefined) =>
      source?.variant_ids ? { variant_ids: source.variant_ids } : {};
    const include = { ...filled(draft.include), ...kept(saved.products?.include) };
    const exclude = { ...filled(draft.exclude), ...kept(saved.products?.exclude) };
    next.products = {
      ...(Object.keys(include).length > 0 ? { include } : {}),
      ...(Object.keys(exclude).length > 0 ? { exclude } : {}),
    };
  }
  if (isReviewRule(draft.type)) {
    next.review = {
      ...numbers([
        ['min_rating', draft.minRating],
        ['min_body_length', draft.minLength],
      ]),
      ...(draft.verified ? { require_verified_purchase: true } : {}),
    };
  }
  if (draft.type === 'birthday') {
    next.birthday = numbers([
      ['days_before', draft.daysBefore],
      ['min_membership_days', draft.minMembership],
      ['birth_date_stable_days', draft.birthDateStable],
    ]);
  }
  if (draft.type === 'social_follow') next.social = { network: draft.network };
  return next;
}

/** The body of `loyalty_earn_rule.create` / `.update` / `.preview` (without `rule_type`). */
export function ruleBody(draft: RuleDraft, rule: LoyaltyEarnRule | null, currency: string) {
  const { mode, scope } = effective(draft);
  const repeatable = isRepeatable(draft.type);
  const capCount = repeatable ? optionalInt(draft.capCount) : null;
  const capPoints = repeatable ? optionalInt(draft.capPoints) : null;
  return {
    name: draft.name.trim(),
    description: optionalText(draft.description),
    award_mode: mode,
    points_fixed: mode === 'fixed' ? optionalInt(draft.points) : null,
    multiplier: mode === 'multiplier' ? draft.multiplier.trim() : null,
    points_per_unit_override: mode === 'per_currency_unit' ? draft.rate.trim() : null,
    scope,
    stacking: draft.stacking,
    conditions: conditionsOf(draft, rule?.conditions ?? {}, currency),
    cap_count_per_member: capCount,
    cap_points_per_member: capPoints,
    cap_period: capCount === null && capPoints === null ? null : draft.capPeriod,
    starts_at: draft.startsAt === '' ? null : draft.startsAt,
    ends_at: draft.endsAt === '' ? null : draft.endsAt,
    budget_points_total: optionalInt(draft.budget),
    priority: optionalInt(draft.priority) ?? 100,
    pending_override: draft.immediate ? ('immediate' as const) : ('program_default' as const),
    expiry_months_override: optionalInt(draft.expiry),
    show_in_storefront: draft.storefront,
    storefront_action:
      draft.type === 'social_follow'
        ? { network: draft.network, url: optionalText(draft.url), cta: optionalText(draft.cta) }
        : (rule?.storefront_action ?? null),
  };
}

/** Whether the draft has enough to compute points (the live preview waits for it). */
export function isPreviewable(draft: RuleDraft): boolean {
  if (!isOrderRule(draft.type)) return false;
  const { mode } = effective(draft);
  if (mode === 'fixed') return Number(draft.points) >= 1;
  if (mode === 'multiplier') {
    return Number(draft.multiplier) >= 1.001 && Number(draft.multiplier) <= 10;
  }
  return Number(draft.rate) > 0;
}
