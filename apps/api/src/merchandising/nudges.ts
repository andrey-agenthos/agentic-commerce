import { decodePublicId } from '@commerce/contracts';
import type { CatalogueVariant } from './ports.js';

// F11.16 cart nudges and upsell flavors, the pure part: the nearest threshold (§8.11.3), the
// filler price window and score, the buy-again score (§8.8.2) and the upgrade comparison
// (§8.9.2). No database, no ports.

/** A cart threshold: an F13 spend hint or the F17 free-shipping threshold, amounts in cents. */
export type Gap = {
  kind: 'subtotal_threshold' | 'free_shipping_threshold';
  sourceId: string;
  threshold: number;
  current: number;
  missing: number;
  /** The promotion's own reward label; null for free shipping or a promotion without one. */
  rewardLabel: string | null;
};

/** §8.11.3: the gap with the smallest missing amount (ties: free shipping, then source id). */
export function nearestGap(gaps: readonly Gap[]): Gap | null {
  const open = gaps.filter((gap) => gap.missing > 0);
  open.sort(
    (a, b) =>
      a.missing - b.missing ||
      (a.kind === b.kind ? 0 : a.kind === 'free_shipping_threshold' ? -1 : 1) ||
      (a.sourceId < b.sourceId ? -1 : a.sourceId > b.sourceId ? 1 : 0),
  );
  return open[0] ?? null;
}

/** §5.14 `cart_nudges` with its defaults. */
export type CartNudges = { enabled: boolean; fillerPriceSlack: number; maxFillers: number };

export function cartNudgesOf(value: Record<string, unknown> | undefined): CartNudges {
  const number = (key: string, fallback: number, min: number) => {
    const own = value?.[key];
    return typeof own === 'number' && Number.isFinite(own) && own >= min ? own : fallback;
  };
  return {
    enabled: value?.['enabled'] !== false,
    fillerPriceSlack: number('filler_price_slack', 1.5, 1),
    maxFillers: Math.floor(number('max_fillers', 6, 1)),
  };
}

/** §8.11.3 the price window of a filler: [missing, missing × slack], in cents. */
export function fillerWindow(gap: Gap, slack: number): { min: number; max: number } {
  return { min: gap.missing, max: Math.round(gap.missing * slack) };
}

const clamp01 = (value: number) => Math.max(0, Math.min(1, value));

/**
 * §8.11.3 `raw_score = 0.6 × relation_score + 0.4 × (1 − |price − target_min| / target_min)`:
 * the closer to the missing amount, the better.
 */
export function fillerScore(relationScore: number, price: number, targetMin: number): number {
  const closeness = targetMin <= 0 ? 0 : clamp01(1 - Math.abs(price - targetMin) / targetMin);
  return 0.6 * clamp01(relationScore) + 0.4 * closeness;
}

/** Days a spare part lasts without a `replenish_days` attribute and a repurchase interval. */
export const DEFAULT_REPLENISH_DAYS = 30;

/**
 * §8.8.2 `buy_again`: `min(1, days_since_purchase / expected_cycle_days)`, the cycle from the
 * target's `replenish_days` attribute, else its median repurchase interval, else
 * `DEFAULT_REPLENISH_DAYS`.
 */
export function buyAgainScore(purchasedAt: Date, now: Date, cycleDays: number | null): number {
  const days = Math.max(0, (now.getTime() - purchasedAt.getTime()) / 86_400_000);
  const cycle = cycleDays !== null && cycleDays > 0 ? cycleDays : DEFAULT_REPLENISH_DAYS;
  return clamp01(days / cycle);
}

/** §8.8.2 raw score of a bestseller: `1 − rank / (k + 1)`, `rank` from 1. */
export function bestsellerScore(rank: number, count: number): number {
  return clamp01(1 - rank / (count + 1));
}

/** The `replenish_days` of a product (first variant that has it), from F13 catalogue facts. */
export function replenishDays(facts: readonly CatalogueVariant[]): number | null {
  for (const variant of facts) {
    const attribute = variant.attributes.find((entry) => entry.attribute_slug === 'replenish_days');
    const value = attribute?.numbers[0];
    if (value !== undefined && value > 0) return value;
  }
  return null;
}

/** An attribute value as text: value slugs, numbers or booleans, comma-separated. */
function valueText(attribute: CatalogueVariant['attributes'][number] | undefined): string | null {
  if (attribute === undefined) return null;
  const parts = [
    ...attribute.value_slugs,
    ...attribute.numbers.map(String),
    ...attribute.booleans.map(String),
  ];
  return parts.length === 0 ? null : parts.join(', ');
}

/**
 * §8.9.2 what may be compared: the storefront attributes of the two product types (true for a key
 * specification) and the attributes the edge's relation rule matches on (slug or raw id).
 */
export type Comparable = {
  attributes: ReadonlyMap<string, boolean>;
  ruleKeys: ReadonlySet<string>;
};

/** The attributes the conditions of a relation rule read: slugs, and ids as raw ids. */
export function conditionAttributes(
  conditions: readonly Readonly<Record<string, unknown>>[],
): string[] {
  return conditions.flatMap((condition) =>
    [condition['attribute'], condition['source_attribute'], condition['target_attribute']]
      .filter((key) => typeof key === 'string')
      .map((key) => decodePublicId('atr', key) ?? key),
  );
}

/**
 * §8.9.2 the attributes of an upgrade against the anchor (≤ `limit`): those both products have,
 * the differing ones first, then those only one has, each group by attribute slug. Key
 * specifications and the rule's attributes count; when the two variants have none of them, every
 * storefront attribute does. An attribute hidden from the storefront never appears.
 */
export function compareAttributes(
  anchor: CatalogueVariant | undefined,
  target: CatalogueVariant | undefined,
  comparable: Comparable,
  limit = 6,
): { attribute: string; anchor_value: string | null; target_value: string | null }[] {
  if (anchor === undefined || target === undefined) return [];
  type Entry = CatalogueVariant['attributes'][number];
  const visible = (entry: Entry) => comparable.attributes.has(entry.attribute_id);
  const chosen = (entry: Entry) =>
    visible(entry) &&
    (comparable.attributes.get(entry.attribute_id) === true ||
      comparable.ruleKeys.has(entry.attribute_slug) ||
      comparable.ruleKeys.has(entry.attribute_id));
  const counts = [...anchor.attributes, ...target.attributes].some(chosen) ? chosen : visible;
  const bySlug = (variant: CatalogueVariant) =>
    new Map(variant.attributes.filter(counts).map((entry) => [entry.attribute_slug, entry]));
  const own = bySlug(anchor);
  const theirs = bySlug(target);
  const slugs = [...new Set([...own.keys(), ...theirs.keys()])].sort();
  const rows = slugs.map((slug) => ({
    attribute: slug,
    anchor_value: valueText(own.get(slug)),
    target_value: valueText(theirs.get(slug)),
  }));
  const rank = (row: (typeof rows)[number]) => {
    if (row.anchor_value === null || row.target_value === null) return 2;
    return row.anchor_value === row.target_value ? 1 : 0;
  };
  return rows
    .filter((row) => row.anchor_value !== null || row.target_value !== null)
    .sort((a, b) => rank(a) - rank(b))
    .slice(0, limit);
}

/** A decimal money string → cents (rounded half away from zero). */
export function cents(amount: string): number {
  const value = Number(amount);
  return Math.sign(value) * Math.round(Math.abs(value) * 100);
}

export function decimal(value: number): string {
  const sign = value < 0 ? '-' : '';
  const abs = Math.abs(value);
  return `${sign}${String(Math.floor(abs / 100))}.${String(abs % 100).padStart(2, '0')}`;
}

/** discount / total × 100 with two decimals; 0 for an empty total. */
export function savingsPercent(discount: number, total: number): number {
  return total <= 0 ? 0 : Math.round((discount / total) * 10_000) / 100;
}
