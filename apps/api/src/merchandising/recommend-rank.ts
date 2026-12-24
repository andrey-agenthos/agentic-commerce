import type {
  PlacementDiversity,
  PlacementStrategy,
  RecommendationSource,
  RELATION_REASON_CODE_VALUES,
} from '@commerce/contracts';
import type { schema } from '@commerce/db';

// F11 §8.8 read path, the pure part (slice F11.7): which edges a strategy source reads and their
// raw score (§8.8.2), the order of candidates (BR-F11-28), diversity (§8.8.4), boosts, display
// variant choice (§8.8.5) and reason codes (§8.9.3). No database, no ports.

type RelationRow = schema.ProductRelationRow;
export type ReasonCode = (typeof RELATION_REASON_CODE_VALUES)[number];

/**
 * The sources served from `product_relation`. `threshold_fillers` (F11.16, §8.11.3) reads every
 * edge of the anchors and is then priced against the cart's nearest threshold; `buy_again` reads
 * the `spare_part` edges of the customer's past purchases instead of the anchors'.
 * `promotion_offers` (F11.15) answers `bundle_offers` cards, not items; the others yield nothing.
 */
export const RELATION_SOURCES: ReadonlySet<RecommendationSource> = new Set<RecommendationSource>([
  'manual',
  'rules',
  'copurchase',
  'coview',
  'ai_complements',
  'ai_similarity',
  'relations_any',
  'threshold_fillers',
  'buy_again',
]);

/** The `origin_scores` / `origin_weights` key of a relation-backed source. */
const ORIGIN_KEY: Partial<Record<RecommendationSource, string>> = {
  manual: 'manual',
  rules: 'rule',
  copurchase: 'copurchase',
  coview: 'coview',
  ai_complements: 'llm',
  ai_similarity: 'embedding_similarity',
};

/** §5.14 default `origin_weights`. */
export const DEFAULT_ORIGIN_WEIGHTS: Readonly<Record<string, number>> = {
  manual: 1,
  rule: 0.85,
  copurchase: 0.75,
  llm: 0.6,
  embedding_similarity: 0.4,
  coview: 0.35,
};

/** A step without its own weight takes the environment's origin weight of its source. */
export function stepWeight(
  step: { source: RecommendationSource; weight?: number | undefined },
  originWeights: Readonly<Record<string, number>>,
): number {
  if (step.weight !== undefined) return step.weight;
  const key = ORIGIN_KEY[step.source];
  const own = key === undefined ? undefined : originWeights[key];
  if (typeof own === 'number') return own;
  return key === undefined ? 0.5 : (DEFAULT_ORIGIN_WEIGHTS[key] ?? 0.5);
}

const evidence = (row: RelationRow, key: string) => typeof row.origin_scores[key] === 'number';

/**
 * Which stored edges a source reads (§8.8.2). Besides the edges it created, a mined or rule source
 * also reads the evidence F11.4 and F11.6 add to other edges (`origin_scores.rule`,
 * `origin_scores.copurchase`): a manual complement that customers also buy together scores on both.
 */
export function sourceMatches(source: RecommendationSource, row: RelationRow): boolean {
  switch (source) {
    case 'manual':
      return row.origin === 'manual';
    case 'rules':
      return row.origin === 'rule' || evidence(row, 'rule');
    case 'copurchase':
      return row.origin_detail === 'copurchase' || evidence(row, 'copurchase');
    case 'coview':
      return row.origin_detail === 'coview' || evidence(row, 'coview');
    case 'ai_complements':
      return row.origin_detail === 'llm' || evidence(row, 'llm');
    case 'ai_similarity':
      return row.origin_detail === 'embedding_similarity' || evidence(row, 'embedding_similarity');
    case 'relations_any':
    case 'threshold_fillers':
      return true;
    case 'buy_again':
      return row.relation_type === 'spare_part';
    case 'bestsellers_in_category':
    case 'bestsellers_in_complementary_categories':
    case 'external_app':
    case 'manual_list':
    case 'promotion_offers':
    case 'recently_viewed':
    case 'trending':
      return false;
  }
}

const clamp01 = (value: number) => Math.max(0, Math.min(1, value));

/**
 * §8.8.2 raw score of an edge for a source: manual 1, `relations_any` the stored blended score,
 * the others their own `origin_scores` entry (co-purchase already includes the seasonal factor,
 * §8.4.3), else the stored score.
 */
export function rawScore(source: RecommendationSource, row: RelationRow): number {
  if (source === 'manual') return 1;
  const key = ORIGIN_KEY[source];
  const own = key === undefined ? undefined : row.origin_scores[key];
  return clamp01(typeof own === 'number' ? own : Number(row.score));
}

/** The reason code of an edge: its own, else the default of its type (§8.9.3). */
export function edgeReason(row: RelationRow): ReasonCode | null {
  if (row.reason_code !== null) return row.reason_code;
  switch (row.relation_type) {
    case 'frequently_bought_together':
      return 'frequently_bought_together';
    case 'spare_part':
      return 'refill';
    case 'add_on':
      return 'service';
    case 'upsell':
      return 'upgrade';
    case 'alternative':
      return row.origin_detail === 'coview' ? 'customers_also_viewed' : 'similar_style';
    case 'accessory':
    case 'complementary':
    case 'cross_sell':
    case 'replacement':
      return row.origin === 'manual'
        ? 'merchant_pick'
        : row.origin === 'ai'
          ? 'ai_suggested'
          : null;
  }
}

/** §8.9.3 priority of reason codes: the first one a candidate has wins. */
const REASON_PRIORITY: readonly ReasonCode[] = [
  'merchant_pick',
  'completes_the_look',
  'color_match',
  'same_collection',
  'compatible_with',
  'frequently_bought_together',
  'upgrade',
  'premium_version',
  'newer_model',
  'size_compatible',
  'same_brand',
  'refill',
  'protection',
  'service',
  'similar_style',
  'customers_also_viewed',
  'ai_suggested',
];

/** The best reason of a candidate and the edge it comes from. */
export function chooseReason(
  rows: readonly RelationRow[],
  pinned: boolean,
): { code: ReasonCode; row: RelationRow | null } | null {
  let best: { code: ReasonCode; row: RelationRow | null; rank: number } | null = null;
  const consider = (code: ReasonCode | null, row: RelationRow | null) => {
    if (code === null) return;
    const rank = REASON_PRIORITY.indexOf(code);
    const at = rank < 0 ? REASON_PRIORITY.length : rank;
    if (best === null || at < best.rank) best = { code, row, rank: at };
  };
  // A pinned edge without its own reason is the merchant's pick.
  for (const row of rows) {
    consider(row.is_pinned && row.reason_code === null ? 'merchant_pick' : edgeReason(row), row);
  }
  if (pinned) consider('merchant_pick', rows.find((row) => row.is_pinned) ?? null);
  const found = best as { code: ReasonCode; row: RelationRow | null } | null;
  return found === null ? null : { code: found.code, row: found.row };
}

/** Fills `{{name}}` (store templates, §5.14) and `{name}` (F26 sources); null when one is missing. */
export function renderLabel(
  template: string,
  params: Readonly<Record<string, string | number>>,
): string | null {
  const missing: string[] = [];
  const text = template.replace(/\{\{\s*(\w+)\s*\}\}|\{(\w+)\}/g, (_, a?: string, b?: string) => {
    const name = (a ?? b) as string;
    const value = params[name];
    if (value === undefined) {
      missing.push(name);
      return '';
    }
    return String(value);
  });
  return missing.length > 0 ? null : text;
}

export type Ranked = {
  productId: string;
  pinned: boolean;
  manualRank: number | null;
  score: number;
};

/** BR-F11-28: pinned, manual order (nulls last), score, then product id, so ties are stable. */
export function compareRanked(a: Ranked, b: Ranked): number {
  return (
    Number(b.pinned) - Number(a.pinned) ||
    (a.manualRank ?? Number.MAX_SAFE_INTEGER) - (b.manualRank ?? Number.MAX_SAFE_INTEGER) ||
    b.score - a.score ||
    (a.productId < b.productId ? -1 : a.productId > b.productId ? 1 : 0)
  );
}

export type DiversityDecision = 'pinned' | 'kept' | 'relaxed';

/**
 * §8.8.4: walks the ordered candidates, deferring one whose category or brand is at its cap;
 * pinned ones ignore the caps. When fewer than `n` remain, deferred ones fill up (relaxed) rather
 * than return too few. Returns the chosen in order and the deferred ones that were not needed.
 */
export function diversify<
  T extends { pinned: boolean; category: string | null; brand: string | null },
>(
  ordered: readonly T[],
  caps: PlacementDiversity,
  n: number,
): { chosen: { item: T; decision: DiversityDecision }[]; dropped: T[] } {
  const chosen: { item: T; decision: DiversityDecision }[] = [];
  const deferred: T[] = [];
  const perCategory = new Map<string, number>();
  const perBrand = new Map<string, number>();
  for (const item of ordered) {
    if (chosen.length >= n) break;
    if (item.pinned) {
      chosen.push({ item, decision: 'pinned' });
      continue;
    }
    const categoryFull =
      caps.max_per_category !== null &&
      item.category !== null &&
      (perCategory.get(item.category) ?? 0) >= caps.max_per_category;
    const brandFull =
      caps.max_per_brand !== null &&
      item.brand !== null &&
      (perBrand.get(item.brand) ?? 0) >= caps.max_per_brand;
    if (categoryFull || brandFull) {
      deferred.push(item);
      continue;
    }
    chosen.push({ item, decision: 'kept' });
    if (item.category !== null)
      perCategory.set(item.category, (perCategory.get(item.category) ?? 0) + 1);
    if (item.brand !== null) perBrand.set(item.brand, (perBrand.get(item.brand) ?? 0) + 1);
  }
  const room = Math.max(0, n - chosen.length);
  for (const item of deferred.slice(0, room)) chosen.push({ item, decision: 'relaxed' });
  return { chosen, dropped: deferred.slice(room) };
}

export type BoostFacts = { on_sale: boolean; brand: string | null; category: string | null };

/**
 * §5.10.1 boosts: the sum of `add` over the matched ones. Fields `on_sale` (eq), `brand` and
 * `category` (eq / any_of, public ids); other fields (tags, F11.8) match nothing yet.
 */
export function boostOf(boosts: PlacementStrategy['boosts'], facts: BoostFacts): number {
  let sum = 0;
  for (const boost of boosts) {
    const { field, op, value } = boost.if;
    const actual =
      field === 'on_sale'
        ? facts.on_sale
        : field === 'brand'
          ? facts.brand
          : field === 'category'
            ? facts.category
            : undefined;
    if (actual === undefined || actual === null) continue;
    const hit =
      op === 'eq'
        ? actual === value
        : Array.isArray(value) && (value as unknown[]).includes(actual);
    if (hit) sum += boost.add;
  }
  return sum;
}

export type VariantChoice = 'relation' | 'anchor_match' | 'default' | 'first_available';

/**
 * §8.8.5 display variant: the relation's target variant (one made for the anchor's variant first)
 * when available; else the variant sharing the most variant attribute values with the anchor's
 * variant; else the default; else the first available. `strict` (`anchor_matching_variant`)
 * refuses a product whose matching variant is not available. Null: nothing to show.
 */
export function chooseVariant(input: {
  variants: readonly string[];
  relationVariants: readonly string[];
  anchorMatch: ReadonlyMap<string, number> | undefined;
  available: (variantId: string) => boolean;
  strict: boolean;
}): { variantId: string; choice: VariantChoice } | null {
  const { variants, available } = input;
  for (const id of input.relationVariants) {
    if (variants.includes(id) && available(id)) return { variantId: id, choice: 'relation' };
  }
  if (input.anchorMatch !== undefined && input.anchorMatch.size > 0) {
    let best: { id: string; score: number } | null = null;
    let bestAny = 0;
    for (const id of variants) {
      const score = input.anchorMatch.get(id) ?? 0;
      bestAny = Math.max(bestAny, score);
      if (score > 0 && available(id) && (best === null || score > best.score)) best = { id, score };
    }
    if (best !== null && best.score >= bestAny)
      return { variantId: best.id, choice: 'anchor_match' };
    if (input.strict && bestAny > 0) return null;
    if (best !== null) return { variantId: best.id, choice: 'anchor_match' };
  }
  const first = variants[0];
  if (first !== undefined && available(first)) return { variantId: first, choice: 'default' };
  const any = variants.find(available);
  return any === undefined ? null : { variantId: any, choice: 'first_available' };
}
