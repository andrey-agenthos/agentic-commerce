import type { Order } from '@commerce/contracts';
import { and, db, eq, schema } from '@commerce/db';

// F20.4 §8.2: purchase rules on top of the channel rate. Rules limited to tiers apply to members
// of those tiers (F20.6); `order_number_in_lifetime` compares the customer's order number (F18
// `order.list`); product selectors read the F13 catalogue facts of the line (category with its
// descendants, brand, collection, tag). Rules that need segments do not apply (F19).

type RuleRow = schema.LoyaltyEarnRuleRow;
type Selector = Partial<Record<string, string[]>>;
type Conditions = {
  channel_ids?: string[];
  tier_ids?: string[];
  segment_ids?: string[];
  min_order_amount?: Record<string, string>;
  order_number_in_lifetime?: unknown;
  products?: { include?: Selector; exclude?: Selector };
};
/** A line with its catalogue facts (public ids; `category_ids` hold every ancestor too). */
export type Line = {
  product_id: string | null;
  variant_id: string | null;
  category_ids?: string[];
  brand_id?: string | null;
  collection_ids?: string[];
  tag_ids?: string[];
};
type NumberCondition = { op?: string; value?: unknown };

/**
 * The lines whose money counts: a bundle's parent line repeats the sum of its component lines
 * (F18 "bundle money contract"), so adding both would count a bundle twice.
 */
export function moneyLines<T extends { id: string; bundle_parent_line_id: string | null }>(
  lines: readonly T[],
): T[] {
  const parents = new Set(lines.flatMap((line) => line.bundle_parent_line_id ?? []));
  return lines.filter((line) => !parents.has(line.id));
}

function lineValues(key: string, line: Line): (string | null | undefined)[] | null {
  switch (key) {
    case 'product_ids':
      return [line.product_id];
    case 'variant_ids':
      return [line.variant_id];
    case 'category_ids':
      return line.category_ids ?? [];
    case 'brand_ids':
      return [line.brand_id];
    case 'collection_ids':
      return line.collection_ids ?? [];
    case 'tag_ids':
      return line.tag_ids ?? [];
    default:
      return null;
  }
}

/** `order_number_in_lifetime` ({ op, value }) against the order's number (1 = first order). */
export function orderNumberMatches(condition: unknown, orderNumber: number | null): boolean {
  if (condition === undefined || condition === null) return true;
  const { op = 'eq', value } = condition as NumberCondition;
  if (orderNumber === null || typeof value !== 'number') return false;
  switch (op) {
    case 'eq':
      return orderNumber === value;
    case 'neq':
      return orderNumber !== value;
    case 'lt':
      return orderNumber < value;
    case 'lte':
      return orderNumber <= value;
    case 'gt':
      return orderNumber > value;
    case 'gte':
      return orderNumber >= value;
    default:
      return false;
  }
}

/** Whether a rule needs catalogue facts of the lines (a selector beyond product and variant). */
export function needsLineFacts(rule: RuleRow): boolean {
  const products = (rule.conditions as Conditions).products;
  return [products?.include, products?.exclude].some((selector) =>
    Object.entries(selector ?? {}).some(
      ([key, ids]) => (ids?.length ?? 0) > 0 && key !== 'product_ids' && key !== 'variant_ids',
    ),
  );
}
/** Scaled integers: rate × 10⁴, multipliers × 10³, money in minor units (× 10²). */
const RATE = 10_000n;
export const MULT = 1_000n;
const MAX_CAMPAIGN = 10n * MULT;

export const scaled = (value: string, scale: bigint) =>
  BigInt(Math.round(Number(value) * Number(scale)));

export async function purchaseRules(programId: string) {
  const rows = await db
    .select()
    .from(schema.loyaltyEarnRule)
    .where(
      and(
        eq(schema.loyaltyEarnRule.program_id, programId),
        eq(schema.loyaltyEarnRule.rule_type, 'purchase'),
      ),
    );
  return {
    system: rows.find((rule) => rule.is_system) ?? null,
    rules: rows.filter((rule) => !rule.is_system && rule.is_active),
  };
}

/** Whether a rule applies to the order (window at placement, channel, minimum basis). */
export function ruleMatchesOrder(
  rule: RuleRow,
  order: Pick<Order, 'channel' | 'currency'>,
  basisTotalMinor: number,
  placedAt: Date,
  /** The member's tier (`ltr_…`) for `conditions.tier_ids` (F20.6). */
  tierId: string | null = null,
  /** The customer's order number of this order (1 = first), null when unknown. */
  orderNumber: number | null = null,
): boolean {
  if (rule.starts_at && rule.starts_at > placedAt) return false;
  if (rule.ends_at && rule.ends_at <= placedAt) return false;
  if (rule.budget_points_total !== null && rule.awarded_points_total >= rule.budget_points_total) {
    return false;
  }
  const conditions = rule.conditions as Conditions;
  if (conditions.channel_ids?.length && !conditions.channel_ids.includes(order.channel.id)) {
    return false;
  }
  if (conditions.tier_ids?.length && (tierId === null || !conditions.tier_ids.includes(tierId))) {
    return false;
  }
  if ((conditions.segment_ids?.length ?? 0) > 0) return false;
  if (!orderNumberMatches(conditions.order_number_in_lifetime, orderNumber)) return false;
  const minimum = conditions.min_order_amount?.[order.currency];
  if (minimum !== undefined && basisTotalMinor < Math.round(Number(minimum) * 100)) return false;
  return true;
}

/** The product selector of a rule: any listed product, variant, category, brand, collection or tag. */
export function ruleMatchesLine(rule: RuleRow, line: Line): boolean {
  const products = (rule.conditions as Conditions).products;
  const matches = (selector: Selector | undefined): boolean | null => {
    const keys = Object.entries(selector ?? {}).filter(([, ids]) => (ids?.length ?? 0) > 0);
    if (keys.length === 0) return null;
    return keys.some(([key, ids]) => {
      const values = lineValues(key, line);
      if (values === null) return false;
      return values.some((value) => typeof value === 'string' && (ids ?? []).includes(value));
    });
  };
  if (matches(products?.exclude) === true) return false;
  return matches(products?.include) ?? true;
}

export type RatedLine = {
  line_id: string;
  basis: string;
  basis_minor: number;
  quantity: number;
  rate: string;
  line_mult: string;
  points: string;
  rule_ids?: string[];
};

/**
 * §8.2 base points of the purchase rule: per line the best per-unit override and line multiplier,
 * shipping at the channel rate, then the order campaign multiplier (max ⨯ Π multiply, ≤ 10).
 * Returns the product in points × 10¹² for exact rounding.
 */
export function ratePurchase(
  rules: RuleRow[],
  channelRate: string,
  lines: { line_id: string; basis: string; basis_minor: number; quantity: number; line: Line }[],
  shippingMinor: number,
  publicId: (id: string) => string,
) {
  const baseRate = scaled(channelRate, RATE);
  let raw = 0n; // points × 10⁹ (minor × rate⁴ × mult³)
  const rated: RatedLine[] = lines.map((entry) => {
    const matching = rules.filter(
      (rule) => rule.scope === 'line' && ruleMatchesLine(rule, entry.line),
    );
    const perUnit = matching.filter(
      (rule) => rule.award_mode === 'per_currency_unit' && rule.points_per_unit_override !== null,
    );
    const multipliers = matching.filter(
      (rule) => rule.award_mode === 'multiplier' && rule.multiplier !== null,
    );
    const rate = perUnit.reduce(
      (best, rule) => {
        const value = scaled(rule.points_per_unit_override ?? '0', RATE);
        return value > best ? value : best;
      },
      perUnit.length > 0 ? 0n : baseRate,
    );
    const lineMult = multipliers.reduce((best, rule) => {
      const value = scaled(rule.multiplier ?? '1', MULT);
      return value > best ? value : best;
    }, MULT);
    const points = BigInt(entry.basis_minor) * rate * lineMult;
    raw += points;
    const ruleIds = [...perUnit, ...multipliers].map((rule) => publicId(rule.id));
    return {
      line_id: entry.line_id,
      basis: entry.basis,
      basis_minor: entry.basis_minor,
      quantity: entry.quantity,
      rate: (Number(rate) / Number(RATE)).toFixed(4),
      line_mult: (Number(lineMult) / Number(MULT)).toFixed(3),
      points: (Number(points) / 1e9).toFixed(4),
      ...(ruleIds.length > 0 ? { rule_ids: ruleIds } : {}),
    };
  });
  raw += BigInt(shippingMinor) * baseRate * MULT;

  const campaign = rules.filter(
    (rule) =>
      rule.scope === 'order' && rule.award_mode === 'multiplier' && rule.multiplier !== null,
  );
  const best = campaign
    .filter((rule) => rule.stacking === 'max')
    .reduce((top, rule) => {
      const value = scaled(rule.multiplier ?? '1', MULT);
      return value > top ? value : top;
    }, MULT);
  let campaignMult = campaign
    .filter((rule) => rule.stacking === 'multiply')
    .reduce((product, rule) => (product * scaled(rule.multiplier ?? '1', MULT)) / MULT, best);
  if (campaignMult > MAX_CAMPAIGN) campaignMult = MAX_CAMPAIGN;
  const applied = [
    ...new Set([
      ...rated.flatMap((line) => line.rule_ids ?? []),
      ...campaign.map((rule) => publicId(rule.id)),
    ]),
  ];
  return {
    lines: rated,
    product: raw * campaignMult, // points × 10¹²
    raw: (Number(raw) / 1e9).toFixed(4),
    campaign_mult: (Number(campaignMult) / Number(MULT)).toFixed(3),
    applied_rule_ids: applied,
  };
}

/** Rounds `product / unit` with the program's rounding mode. */
export function roundScaled(product: bigint, unit: bigint, mode: string): number {
  const whole = product / unit;
  const rest = product % unit;
  if (mode === 'ceil' && rest > 0n) return Number(whole + 1n);
  if (mode === 'round_half_up' && rest * 2n >= unit) return Number(whole + 1n);
  return Number(whole);
}
