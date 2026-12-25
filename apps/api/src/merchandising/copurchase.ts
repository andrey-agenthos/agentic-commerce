import { DEFAULT_MERCHANDISING_SETTINGS } from '@commerce/contracts';
import type { schema } from '@commerce/db';

// F11 §8.4–8.5 layers 3–4 as pure functions: baskets from stored order facts, time-decayed pair
// counts, support/confidence/lift, the §8.4.3 score and the §8.5.2 complement vs substitute
// classification. The job (`mining.ts`) loads the inputs and writes the results.

export type CopurchaseSettings = {
  window_days: number;
  recent_window_days: number;
  /** 0 = no decay. */
  half_life_days: number;
  min_pair_orders: number;
  min_confidence: number;
  min_lift: number;
  max_basket_size: number;
  /** 0 = every order is its own basket. */
  merge_customer_orders_hours: number;
  top_k: number;
  auto_status: 'active' | 'suggested';
  schedule: 'daily' | 'weekly' | 'manual';
};

export type CoviewSettings = {
  enabled: boolean;
  window_days: number;
  session_gap_minutes: number;
  max_views_per_session: number;
  min_pair_sessions: number;
  /** Status of mined `alternative` edges (§8.5.2: per settings, default suggested). */
  auto_status: 'active' | 'suggested';
};

/** §5.14 defaults, from the settings contract (`merchandising_settings.get` shows the same). */
export const COPURCHASE_DEFAULTS: CopurchaseSettings = DEFAULT_MERCHANDISING_SETTINGS.copurchase;
export const COVIEW_DEFAULTS: CoviewSettings = DEFAULT_MERCHANDISING_SETTINGS.coview;
export const ORIGIN_WEIGHT_DEFAULTS: Record<string, number> =
  DEFAULT_MERCHANDISING_SETTINGS.origin_weights;

/** Stored settings over the defaults; values of the wrong type fall back to the default. */
export function withDefaults<T extends Record<string, unknown>>(
  defaults: T,
  stored: Record<string, unknown> | null | undefined,
): T {
  const out: Record<string, unknown> = { ...defaults };
  for (const [key, fallback] of Object.entries(defaults)) {
    const value = stored?.[key];
    if (value !== undefined && value !== null && typeof value === typeof fallback) out[key] = value;
  }
  return out as T;
}

/** Only the top 200 consequents per antecedent per signal/window are stored (§5.4). */
export const MAX_STORED_CONSEQUENTS = 200;
/** §8.5.2: substitution index and view-then-buy thresholds of a substitute; the smoothing term. */
export const SUBSTITUTION_INDEX_MIN = 5;
export const VIEW_THEN_BUY_MIN = 0.05;
const SI_SMOOTHING = 0.01;

const DAY_MS = 86_400_000;
const HOUR_MS = 3_600_000;

export type StoredOrder = Pick<
  schema.CopurchaseOrderRow,
  'order_id' | 'customer_key' | 'placed_at' | 'lines' | 'corrections'
>;

/**
 * §8.4.1 items of one order: distinct products of lines that are not gifts, gift cards or bundle
 * children, with units left after cancellations and returns. A refund counts as a return for the
 * units it refunds beyond the cancelled ones (a refund of cancelled units removes nothing twice).
 */
export function orderItems(order: StoredOrder): string[] {
  const corrected = new Map<string, { cancelled: number; refunded: number; returned: number }>();
  for (const correction of Object.values(order.corrections)) {
    for (const [lineId, quantity] of Object.entries(correction.lines)) {
      const entry = corrected.get(lineId) ?? { cancelled: 0, refunded: 0, returned: 0 };
      entry[correction.kind] += quantity;
      corrected.set(lineId, entry);
    }
  }
  const items = new Set<string>();
  for (const line of order.lines) {
    if (line.excluded || line.product_id === null) continue;
    const delta = corrected.get(line.line_id);
    const cancelled = Math.max(line.cancelled, delta?.cancelled ?? 0);
    const returned = Math.max(line.returned, delta?.returned ?? 0);
    const refunded = Math.max(line.refunded, delta?.refunded ?? 0);
    const removed = cancelled + Math.max(returned, Math.max(0, refunded - cancelled));
    if (line.quantity - removed > 0) items.add(line.product_id);
  }
  return [...items];
}

/** A product needs this many repeat purchases before its median counts. */
export const MIN_REPURCHASE_INTERVALS = 5;

/**
 * §8.8.2 the median repurchase interval per product: the days between consecutive orders of one
 * customer that hold it (at least a day apart), for products with enough intervals.
 */
export function repurchaseIntervals(
  orders: readonly StoredOrder[],
): { productId: string; medianDays: number; intervals: number }[] {
  const bought = new Map<string, number[]>();
  for (const order of orders) {
    if (order.customer_key === null) continue;
    for (const productId of orderItems(order)) {
      const key = `${productId}|${order.customer_key}`;
      const times = bought.get(key) ?? [];
      times.push(new Date(order.placed_at).getTime());
      bought.set(key, times);
    }
  }
  const days = new Map<string, number[]>();
  for (const [key, times] of bought) {
    const productId = key.slice(0, key.indexOf('|'));
    times.sort((a, b) => a - b);
    let last: number | undefined;
    for (const time of times) {
      if (last !== undefined) {
        if (time - last < DAY_MS) continue;
        days.set(productId, [...(days.get(productId) ?? []), (time - last) / DAY_MS]);
      }
      last = time;
    }
  }
  return [...days].flatMap(([productId, list]) => {
    if (list.length < MIN_REPURCHASE_INTERVALS) return [];
    list.sort((a, b) => a - b);
    const middle = Math.floor(list.length / 2);
    const upper = list[middle] ?? 0;
    const median = list.length % 2 === 1 ? upper : ((list[middle - 1] ?? upper) + upper) / 2;
    return [{ productId, medianDays: Math.max(1, Math.round(median)), intervals: list.length }];
  });
}

export type Basket = { items: string[]; at: Date };

/**
 * §8.4.1 baskets: orders of one customer placed within `merge_customer_orders_hours` of the
 * basket's first order are one basket; baskets with fewer than 2 or more than `max_basket_size`
 * items are dropped. `at` is the time of the basket's latest order.
 */
export function buildBaskets(
  orders: readonly StoredOrder[],
  settings: CopurchaseSettings,
): Basket[] {
  const sorted = [...orders].sort(
    (a, b) =>
      new Date(a.placed_at).getTime() - new Date(b.placed_at).getTime() ||
      (a.order_id < b.order_id ? -1 : 1),
  );
  const out: Basket[] = [];
  const open = new Map<string, { items: Set<string>; first: number; at: Date }>();
  const mergeMs = settings.merge_customer_orders_hours * HOUR_MS;
  const close = (basket: { items: Set<string>; at: Date }) => {
    if (basket.items.size >= 2 && basket.items.size <= settings.max_basket_size) {
      out.push({ items: [...basket.items].sort(), at: basket.at });
    }
  };
  for (const order of sorted) {
    const at = new Date(order.placed_at);
    const items = orderItems(order);
    if (mergeMs <= 0 || order.customer_key === null) {
      close({ items: new Set(items), at });
      continue;
    }
    const current = open.get(order.customer_key);
    if (current && at.getTime() - current.first <= mergeMs) {
      for (const item of items) current.items.add(item);
      current.at = at;
      continue;
    }
    if (current) close(current);
    open.set(order.customer_key, { items: new Set(items), first: at.getTime(), at });
  }
  for (const basket of open.values()) close(basket);
  return out;
}

/** §8.4.1 `w(b) = 0.5 ^ (age_days / half_life_days)`; a half-life of 0 means no decay. */
export function decayWeight(at: Date, now: Date, halfLifeDays: number): number {
  if (halfLifeDays <= 0) return 1;
  const ageDays = Math.max(0, (now.getTime() - at.getTime()) / DAY_MS);
  return 0.5 ** (ageDays / halfLifeDays);
}

export type WeightedSet = { items: readonly string[]; weight: number };

export type PairCounts = {
  total: number;
  sets: number;
  single: Map<string, number>;
  /** Unordered pair `a|b` (a < b) → decayed weight and raw count. */
  pairs: Map<string, { weight: number; raw: number }>;
};

const pairKey = (a: string, b: string) => (a < b ? `${a}|${b}` : `${b}|${a}`);

/** §8.4.2 `N`, `n(A)` and `n(A,B)` by pair enumeration per set (O(Σ |b|²)). */
export function countPairs(sets: Iterable<WeightedSet>): PairCounts {
  const counts: PairCounts = { total: 0, sets: 0, single: new Map(), pairs: new Map() };
  for (const set of sets) {
    counts.total += set.weight;
    counts.sets += 1;
    const items = [...new Set(set.items)];
    for (const item of items) counts.single.set(item, (counts.single.get(item) ?? 0) + set.weight);
    for (let i = 0; i < items.length; i += 1) {
      for (let j = i + 1; j < items.length; j += 1) {
        const key = pairKey(items[i] as string, items[j] as string);
        const entry = counts.pairs.get(key) ?? { weight: 0, raw: 0 };
        entry.weight += set.weight;
        entry.raw += 1;
        counts.pairs.set(key, entry);
      }
    }
  }
  return counts;
}

export type PairStat = {
  antecedent: string;
  consequent: string;
  pairCount: number;
  raw: number;
  antecedentCount: number;
  consequentCount: number;
  total: number;
  support: number;
  confidence: number;
  lift: number;
};

function stat(
  a: string,
  b: string,
  pair: { weight: number; raw: number },
  nA: number,
  nB: number,
  total: number,
): PairStat {
  const confidence = nA > 0 ? pair.weight / nA : 0;
  const base = total > 0 ? nB / total : 0;
  return {
    antecedent: a,
    consequent: b,
    pairCount: pair.weight,
    raw: pair.raw,
    antecedentCount: nA,
    consequentCount: nB,
    total,
    support: total > 0 ? pair.weight / total : 0,
    confidence,
    lift: base > 0 ? confidence / base : 0,
  };
}

/** §8.4.2 statistics of every ordered pair (A,B), A ≠ B, with `raw(A,B) ≥ minRaw`. */
export function pairStats(counts: PairCounts, minRaw: number): PairStat[] {
  const out: PairStat[] = [];
  for (const [key, pair] of counts.pairs) {
    if (pair.raw < minRaw) continue;
    const [a, b] = key.split('|') as [string, string];
    const nA = counts.single.get(a) ?? 0;
    const nB = counts.single.get(b) ?? 0;
    out.push(stat(a, b, pair, nA, nB, counts.total), stat(b, a, pair, nB, nA, counts.total));
  }
  return out;
}

/** `P(B | A)` from the counts whatever the raw count (0 when never together). */
export function conditional(counts: PairCounts | undefined, a: string, b: string): number {
  if (!counts) return 0;
  const nA = counts.single.get(a) ?? 0;
  const pair = counts.pairs.get(pairKey(a, b));
  return nA > 0 && pair ? pair.weight / nA : 0;
}

/**
 * §8.5.1 view-then-buy: per session, each viewed product A not bought, paired with each product
 * B bought within 24 h after the session. Directed: `n(A)` = sessions viewing A.
 */
export function viewThenBuyStats(
  sessions: readonly BrowsingSession[],
  minRaw: number,
): { stats: PairStat[]; total: number } {
  const viewed = new Map<string, number>();
  const bought = new Map<string, number>();
  const pairs = new Map<string, number>();
  for (const session of sessions) {
    const views = new Set(session.viewed);
    const purchases = new Set(session.purchased_after);
    for (const product of views) viewed.set(product, (viewed.get(product) ?? 0) + 1);
    for (const product of purchases) bought.set(product, (bought.get(product) ?? 0) + 1);
    for (const a of views) {
      if (purchases.has(a)) continue;
      for (const b of purchases) {
        if (a === b) continue;
        const key = `${a}>${b}`;
        pairs.set(key, (pairs.get(key) ?? 0) + 1);
      }
    }
  }
  const total = sessions.length;
  const stats: PairStat[] = [];
  for (const [key, raw] of pairs) {
    if (raw < minRaw) continue;
    const [a, b] = key.split('>') as [string, string];
    stats.push(stat(a, b, { weight: raw, raw }, viewed.get(a) ?? 0, bought.get(b) ?? 0, total));
  }
  return { stats, total };
}

const clamp01 = (value: number) => Math.min(1, Math.max(0, value));

/** §8.4.3 `score = clamp01(confidence_norm × lift_norm × reliability)`. */
export function pairScore(confidence: number, lift: number, raw: number): number {
  const confidenceNorm = Math.min(1, confidence / 0.25);
  const liftNorm = lift > 1 ? Math.min(1, Math.log(lift) / Math.log(10)) : 0;
  const reliability = 1 - Math.exp(-raw / 10);
  return clamp01(confidenceNorm * liftNorm * reliability);
}

/** §8.4.3 `clip(lift_30d / lift_365d, 0.5, 2.0)` when both windows have the pair. */
export function seasonalFactor(recentLift: number | undefined, longLift: number): number | null {
  if (recentLift === undefined || longLift <= 0) return null;
  return Math.min(2, Math.max(0.5, recentLift / longLift));
}

export type Classification = schema.CopurchaseClassification;

export type ClassifyInput = {
  /** The co-purchase pair passed `min_pair_orders` and `min_confidence`. */
  copurchaseKept: boolean;
  copurchaseLift: number;
  copurchaseConfidence: number;
  coviewConfidence: number;
  viewThenBuyConfidence: number;
  sameKind: boolean;
  minLift: number;
};

/** §8.5.2 substitution index `SI = conf_coview / (conf_copurchase + 0.01)`. */
export function substitutionIndex(input: ClassifyInput): number {
  return input.coviewConfidence / (input.copurchaseConfidence + SI_SMOOTHING);
}

/** §8.5.2 classification of an ordered pair; whatever matches no rule is noise. */
export function classify(input: ClassifyInput): Classification {
  const bought = input.copurchaseKept && input.copurchaseLift >= input.minLift;
  if (bought) return input.sameKind ? 'ambiguous' : 'complement';
  const si = substitutionIndex(input);
  if (
    input.sameKind &&
    (si >= SUBSTITUTION_INDEX_MIN || input.viewThenBuyConfidence >= VIEW_THEN_BUY_MIN)
  ) {
    return 'substitute';
  }
  if (!input.sameKind && si >= SUBSTITUTION_INDEX_MIN) return 'ambiguous';
  return 'noise';
}

/** §8.8.2 stored edge score: `Σ w_o × origin_scores[o] / Σ w_o` over the present origins. */
export function blendScore(
  originScores: Record<string, number>,
  weights: Record<string, number>,
): number {
  let weighted = 0;
  let sum = 0;
  for (const [origin, value] of Object.entries(originScores)) {
    const weight = weights[origin] ?? 0;
    weighted += weight * value;
    sum += weight;
  }
  return sum > 0 ? clamp01(weighted / sum) : 0;
}

/** One browsing session of the F19 co-view source (raw product ids). */
export type BrowsingSession = {
  viewed: readonly string[];
  carted: readonly string[];
  /** Products of orders created within 24 h after the session (§8.5.1 view-then-buy). */
  purchased_after: readonly string[];
};

/** The top `limit` stats per antecedent by score (ties: consequent id). */
export function topPerAntecedent<T extends { antecedent: string; consequent: string }>(
  rows: readonly T[],
  score: (row: T) => number,
  limit: number,
): T[] {
  const groups = new Map<string, T[]>();
  for (const row of rows) {
    const list = groups.get(row.antecedent) ?? [];
    list.push(row);
    groups.set(row.antecedent, list);
  }
  const out: T[] = [];
  for (const list of groups.values()) {
    list.sort((a, b) => score(b) - score(a) || (a.consequent < b.consequent ? -1 : 1));
    out.push(...list.slice(0, limit));
  }
  return out;
}
