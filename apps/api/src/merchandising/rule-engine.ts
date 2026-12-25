import { createHash } from 'node:crypto';
import { decodePublicId, type MatchCondition, type MatchConditionKind } from '@commerce/contracts';
import { db, sql } from '@commerce/db';
import type { CatalogueVariant, MerchandisingDependencies } from './ports.js';

// F11 §8.3.2 rule evaluation (slice F11.4): which products a rule's selectors match, how a source
// and a target compare under the §5.2.1 conditions, the §5.2.2 ranking, the per-category and
// per-source caps and the target variant (`choose_target_variant`). Pure apart from loading the
// catalogue through the ports; materialization (rule-runs.ts) and preview share it.

/** The evaluation form of a rule: stored values with raw ids. */
export type RuleSpec = {
  id: string | null;
  name: string;
  relation_type: string;
  priority: number;
  source_selector: Record<string, unknown>;
  target_selector: Record<string, unknown>;
  match_conditions: MatchCondition[];
  match_mode: 'all_required' | 'weighted';
  min_match_score: number;
  ranking: { order_by: { key: string; dir?: 'asc' | 'desc'; target_ratio?: number }[] };
  max_targets_per_source: number;
  max_targets_per_category: number | null;
  target_variant_strategy: string;
  variant_match_attributes: string[];
  apply_per_source_variant: boolean;
  bidirectional: boolean;
  output_status: 'active' | 'suggested';
  channel_ids: string[];
  reason_code: string | null;
};

type Tokens = { values: Set<string>; numbers: number[] };

/** A source or target: a product (all its matching variants) or one variant of it. */
export type Unit = {
  productId: string;
  /** Set for variant-level sources (`apply_per_source_variant`) and narrowed targets. */
  variantId: string | null;
  variants: CatalogueVariant[];
  /** The channel prices are read in (§5.2.1 `price`, `price_ratio`). */
  channelId: string | null;
  brandId: string | null;
  productTypeId: string;
  collectionIds: string[];
  /** The leaf category of BR-F11-14 / `not_same_leaf_category`: the primary category. */
  leafCategoryId: string | null;
};

export type ConditionResult = { kind: MatchConditionKind; result: boolean; required: boolean };

export type Candidate = {
  target: Unit;
  score: number;
  params: Record<string, unknown>;
  conditions: ConditionResult[];
};

/** The ranking data outside the catalogue facts, loaded only for the keys a rule uses. */
export type RankingMetrics = {
  sales: Map<string, { units: number; revenue: number }>;
  ratings: Map<string, number>;
  margins: Map<string, number>;
  /** `<source product>:<target product>` → co-purchase lift. */
  lifts: Map<string, number>;
};

export const NO_METRICS: RankingMetrics = {
  sales: new Map(),
  ratings: new Map(),
  margins: new Map(),
  lifts: new Map(),
};

export type Catalogue = {
  sources: Unit[];
  targets: Unit[];
  /** product id → order of its variants (default first, then sort order). */
  variantOrder: Map<string, string[]>;
  publishedAt: Map<string, Date>;
  metrics: RankingMetrics;
  /** The scan stopped at its limit (preview only). */
  truncated: boolean;
};

const PAGE = 500;
const METRICS_PAGE = 5000;
const COMPLEMENT_TYPES = new Set([
  'complementary',
  'accessory',
  'add_on',
  'spare_part',
  'cross_sell',
]);

export const isComplementRule = (relationType: string) => COMPLEMENT_TYPES.has(relationType);

/** Whether a complement-class rule lets targets share the source's leaf category (BR-F11-14). */
export function sameLeafAllowed(rule: Pick<RuleSpec, 'relation_type' | 'match_conditions'>) {
  return (
    isComplementRule(rule.relation_type) &&
    rule.match_conditions.some(
      (condition) => condition.kind === 'not_same_leaf_category' && condition.disabled === true,
    )
  );
}

type NextValue = Extract<MatchCondition, { kind: 'next_value' }>;

/** §5.2.1 `next_value`: the rule links variants of one product (variant upgrade), not products. */
export const nextValueOf = (rule: Pick<RuleSpec, 'match_conditions'>): NextValue | undefined =>
  rule.match_conditions.find(
    (condition): condition is NextValue => condition.kind === 'next_value',
  );

// ---------------------------------------------------------------------------------------------
// Facts of a unit

function attributeTokens(unit: Unit, key: string): Tokens {
  const id = decodePublicId('atr', key);
  const values = new Set<string>();
  const numbers: number[] = [];
  for (const variant of unit.variants) {
    for (const entry of variant.attributes) {
      if (entry.attribute_slug !== key && entry.attribute_id !== key && entry.attribute_id !== id) {
        continue;
      }
      for (const slug of entry.value_slugs) values.add(slug);
      for (const number of entry.numbers) {
        values.add(String(number));
        numbers.push(number);
      }
    }
  }
  return { values, numbers };
}

/** The lowest listing price of the unit's variants in its channel. */
export function priceOf(unit: Unit): number | undefined {
  if (unit.channelId === null) return undefined;
  let best: number | undefined;
  for (const variant of unit.variants) {
    const price = variant.channels[unit.channelId]?.price;
    if (price === null || price === undefined) continue;
    const value = Number(price);
    if (best === undefined || value < best) best = value;
  }
  return best;
}

const narrow = (unit: Unit, variant: CatalogueVariant): Unit => ({
  ...unit,
  variantId: variant.variant_id,
  variants: [variant],
});

/** The position of the unit's value in a `next_value` list; undefined when it has none of them. */
function valueRank(condition: NextValue, unit: Unit): number | undefined {
  const { values } = attributeTokens(unit, condition.attribute);
  const found = condition.values.findIndex((value) => values.has(value));
  return found < 0 ? undefined : found;
}

// ---------------------------------------------------------------------------------------------
// Conditions (§5.2.1)

const firstShared = (a: Set<string>, b: Set<string>) => [...a].find((value) => b.has(value));

function compatible(map: Record<string, string[]>, source: Set<string>, target: Set<string>) {
  for (const value of source) {
    if ((map[value] ?? []).some((candidate) => target.has(candidate))) return value;
  }
  return undefined;
}

function compare(op: string, left: number, right: number): boolean {
  switch (op) {
    case 'eq':
      return left === right;
    case 'gt':
      return left > right;
    case 'gte':
      return left >= right;
    case 'lt':
      return left < right;
    case 'lte':
      return left <= right;
    default:
      return false;
  }
}

/** One condition for one pair, with the matched values that become `reason_params`. */
export function evaluateCondition(
  condition: MatchCondition,
  source: Unit,
  target: Unit,
): { ok: boolean; params: Record<string, unknown> } {
  const no = { ok: false, params: {} };
  switch (condition.kind) {
    case 'attribute_equal': {
      const shared = firstShared(
        attributeTokens(source, condition.source_attribute).values,
        attributeTokens(target, condition.target_attribute).values,
      );
      return shared === undefined
        ? no
        : { ok: true, params: { [condition.source_attribute]: shared } };
    }
    case 'attribute_compatible':
    case 'size_compatible': {
      const map = condition.kind === 'attribute_compatible' ? condition.map : condition.table;
      const matched = compatible(
        map,
        attributeTokens(source, condition.source_attribute).values,
        attributeTokens(target, condition.target_attribute).values,
      );
      return matched === undefined
        ? no
        : { ok: true, params: { [condition.source_attribute]: matched } };
    }
    case 'attribute_contains': {
      const shared = firstShared(
        attributeTokens(source, condition.source_attribute).values,
        attributeTokens(target, condition.target_attribute).values,
      );
      return shared === undefined
        ? no
        : { ok: true, params: { [condition.source_attribute]: shared } };
    }
    case 'numeric_compare': {
      const sourceValues =
        condition.source === 'price'
          ? [priceOf(source)].filter((value): value is number => value !== undefined)
          : attributeTokens(source, condition.source_attribute ?? '').numbers;
      const targetValues = attributeTokens(target, condition.target_attribute).numbers;
      const ok = targetValues.some((value) =>
        sourceValues.some((sourceValue) => compare(condition.op, value, sourceValue)),
      );
      return { ok, params: {} };
    }
    case 'price_ratio': {
      const sourcePrice = priceOf(source);
      const targetPrice = priceOf(target);
      if (sourcePrice === undefined || targetPrice === undefined || sourcePrice <= 0) return no;
      const ratio = targetPrice / sourcePrice;
      return { ok: ratio >= condition.min && ratio <= condition.max, params: {} };
    }
    case 'same_brand':
      return source.brandId !== null && source.brandId === target.brandId
        ? { ok: true, params: { brand_id: source.brandId } }
        : no;
    case 'different_brand':
      return { ok: source.brandId === null || source.brandId !== target.brandId, params: {} };
    case 'same_collection': {
      const wanted = condition.collection_ids ?? [];
      const targets = new Set(target.collectionIds);
      const shared = source.collectionIds.find(
        (id) => targets.has(id) && (wanted.length === 0 || wanted.includes(id)),
      );
      return shared === undefined ? no : { ok: true, params: { collection_id: shared } };
    }
    case 'same_attribute_group_value': {
      const shared = firstShared(
        attributeTokens(source, condition.attribute).values,
        attributeTokens(target, condition.attribute).values,
      );
      return shared === undefined ? no : { ok: true, params: { [condition.attribute]: shared } };
    }
    case 'not_same_leaf_category':
      return {
        ok:
          source.leafCategoryId === null ||
          target.leafCategoryId === null ||
          source.leafCategoryId !== target.leafCategoryId,
        params: {},
      };
    case 'same_leaf_category':
      return {
        ok: source.leafCategoryId !== null && source.leafCategoryId === target.leafCategoryId,
        params: {},
      };
    case 'same_product_type':
      return { ok: source.productTypeId === target.productTypeId, params: {} };
    case 'next_value': {
      const from = valueRank(condition, source);
      const to = valueRank(condition, target);
      return from !== undefined && to !== undefined && to > from
        ? { ok: true, params: { [condition.attribute]: condition.values[to] } }
        : no;
    }
  }
}

/**
 * The pair's match: every required condition holds (all of them in `all_required` mode) and, in
 * `weighted` mode, `Σ weight × [true] / Σ weight ≥ min_match_score`. A weight left out counts 1
 * for an optional condition and 0 for a required one; with no weight at all the score is 1.
 */
export function scorePair(
  rule: RuleSpec,
  source: Unit,
  target: Unit,
): { pass: boolean; score: number; params: Record<string, unknown>; results: ConditionResult[] } {
  let pass = true;
  let weights = 0;
  let earned = 0;
  const params: Record<string, unknown> = {};
  const results: ConditionResult[] = [];
  for (const condition of rule.match_conditions) {
    if (condition.kind === 'not_same_leaf_category' && condition.disabled === true) continue;
    const required = rule.match_mode === 'all_required' || condition.required === true;
    const outcome = evaluateCondition(condition, source, target);
    results.push({ kind: condition.kind, result: outcome.ok, required });
    if (outcome.ok) Object.assign(params, outcome.params);
    else if (required) pass = false;
    const weight = condition.weight ?? (required ? 0 : 1);
    weights += weight;
    if (outcome.ok) earned += weight;
  }
  const score =
    rule.match_mode === 'weighted' && weights > 0 ? Math.round((earned / weights) * 1e4) / 1e4 : 1;
  if (rule.match_mode === 'weighted' && score < rule.min_match_score) pass = false;
  return { pass, score, params, results };
}

// ---------------------------------------------------------------------------------------------
// Ranking (§5.2.2) and caps

const seeded = (sourceKey: string, targetId: string) =>
  createHash('sha1').update(`${sourceKey}:${targetId}`).digest('hex');

/**
 * Orders candidates by the rule's keys, then by target product id. A target without the data of a
 * key (no sales, rating, cost or co-purchase statistic) goes last whatever the direction.
 */
export function rank(
  rule: RuleSpec,
  source: Unit,
  candidates: Candidate[],
  publishedAt: Map<string, Date>,
  metrics: RankingMetrics = NO_METRICS,
): Candidate[] {
  const sourcePrice = priceOf(source);
  const sourceKey = `${source.productId}:${source.variantId ?? ''}`;
  const prices = new Map(candidates.map((entry) => [entry, priceOf(entry.target)]));
  const missingLast = (a: number | undefined, b: number | undefined, dir: number) => {
    if (a === undefined && b === undefined) return 0;
    if (a === undefined) return 1;
    if (b === undefined) return -1;
    return (a - b) * dir;
  };
  const keys = rule.ranking.order_by;
  return [...candidates].sort((a, b) => {
    for (const key of keys) {
      let order = 0;
      switch (key.key) {
        case 'match_score':
          order = (a.score - b.score) * (key.dir === 'asc' ? 1 : -1);
          break;
        case 'price':
          order = missingLast(prices.get(a), prices.get(b), key.dir === 'desc' ? -1 : 1);
          break;
        case 'price_proximity': {
          const target = key.target_ratio ?? 1;
          const distance = (price: number | undefined) =>
            price === undefined || sourcePrice === undefined || sourcePrice <= 0
              ? undefined
              : Math.abs(price / sourcePrice - target);
          order = missingLast(
            distance(prices.get(a)),
            distance(prices.get(b)),
            key.dir === 'desc' ? -1 : 1,
          );
          break;
        }
        case 'newest':
          order = missingLast(
            publishedAt.get(a.target.productId)?.getTime(),
            publishedAt.get(b.target.productId)?.getTime(),
            key.dir === 'asc' ? 1 : -1,
          );
          break;
        case 'random_seeded': {
          const left = seeded(sourceKey, a.target.productId);
          const right = seeded(sourceKey, b.target.productId);
          order = (left < right ? -1 : left > right ? 1 : 0) * (key.dir === 'desc' ? -1 : 1);
          break;
        }
        // A rank: ascending puts the product that sold the most units first.
        case 'bestseller_rank_30d':
          order = missingLast(
            metrics.sales.get(a.target.productId)?.units,
            metrics.sales.get(b.target.productId)?.units,
            key.dir === 'desc' ? 1 : -1,
          );
          break;
        case 'revenue_30d':
          order = missingLast(
            metrics.sales.get(a.target.productId)?.revenue,
            metrics.sales.get(b.target.productId)?.revenue,
            key.dir === 'asc' ? 1 : -1,
          );
          break;
        case 'rating':
          order = missingLast(
            metrics.ratings.get(a.target.productId),
            metrics.ratings.get(b.target.productId),
            key.dir === 'asc' ? 1 : -1,
          );
          break;
        case 'margin_pct':
          order = missingLast(
            metrics.margins.get(a.target.productId),
            metrics.margins.get(b.target.productId),
            key.dir === 'asc' ? 1 : -1,
          );
          break;
        case 'copurchase_lift':
          order = missingLast(
            metrics.lifts.get(`${source.productId}:${a.target.productId}`),
            metrics.lifts.get(`${source.productId}:${b.target.productId}`),
            key.dir === 'asc' ? 1 : -1,
          );
          break;
      }
      if (order !== 0) return order;
    }
    return a.target.productId < b.target.productId ? -1 : 1;
  });
}

/** `max_targets_per_category` (by the target's leaf category), then `max_targets_per_source`. */
export function cap(rule: RuleSpec, ranked: Candidate[]): Candidate[] {
  const perCategory = new Map<string, number>();
  const out: Candidate[] = [];
  for (const candidate of ranked) {
    if (out.length >= rule.max_targets_per_source) break;
    if (rule.max_targets_per_category !== null) {
      const key = candidate.target.leafCategoryId ?? '';
      const used = perCategory.get(key) ?? 0;
      if (used >= rule.max_targets_per_category) continue;
      perCategory.set(key, used + 1);
    }
    out.push(candidate);
  }
  return out;
}

/**
 * The variant upgrade of one source variant (§8.3.1 `variant_upgrade`): among the variants of the
 * same product, the one with the closest higher value that shares the most other attribute values
 * (the same color before another one).
 */
function variantUpgrade(
  rule: RuleSpec,
  step: NextValue,
  source: Unit,
  targets: readonly Unit[],
): Candidate[] {
  const own = targets.find((target) => target.productId === source.productId);
  const from = source.variants[0];
  if (own === undefined || from === undefined) return [];
  const values = (variant: CatalogueVariant) =>
    variant.attributes
      .filter((entry) => entry.level === 'variant' && entry.attribute_slug !== step.attribute)
      .flatMap((entry) => entry.value_slugs.map((slug) => `${entry.attribute_id}:${slug}`));
  const mine = new Set(values(from));
  const passing = own.variants
    .filter((variant) => variant.variant_id !== source.variantId)
    .flatMap((variant) => {
      const target = narrow(own, variant);
      const scored = scorePair(rule, source, target);
      if (!scored.pass) return [];
      return [
        {
          candidate: {
            target,
            score: scored.score,
            params: scored.params,
            conditions: scored.results,
          },
          rank: valueRank(step, target) ?? 0,
          shared: values(variant).filter((value) => mine.has(value)).length,
        },
      ];
    })
    .sort((a, b) => a.rank - b.rank || b.shared - a.shared);
  return passing.slice(0, 1).map((entry) => entry.candidate);
}

/** The ranked, capped targets of one source (§8.3.2 inner loop). */
export function targetsFor(
  rule: RuleSpec,
  source: Unit,
  catalogue: Pick<Catalogue, 'targets' | 'publishedAt'> & Partial<Pick<Catalogue, 'metrics'>>,
): { chosen: Candidate[]; candidates: number } {
  const step = nextValueOf(rule);
  if (step !== undefined) {
    const chosen = variantUpgrade(rule, step, source, catalogue.targets);
    return { chosen, candidates: chosen.length };
  }
  const candidates: Candidate[] = [];
  for (const target of catalogue.targets) {
    if (target.productId === source.productId) continue;
    const scored = scorePair(rule, source, target);
    if (!scored.pass) continue;
    candidates.push({
      target,
      score: scored.score,
      params: scored.params,
      conditions: scored.results,
    });
  }
  const ranked = rank(rule, source, candidates, catalogue.publishedAt, catalogue.metrics);
  return { chosen: cap(rule, ranked), candidates: candidates.length };
}

// ---------------------------------------------------------------------------------------------
// choose_target_variant (§8.3.2)

/** Variant ids available in a channel; without a stock source every variant is available. */
export type Availability = (
  variantIds: readonly string[],
  channelId: string,
) => Promise<Set<string>>;

export async function chooseTargetVariants(
  rule: RuleSpec,
  pairs: { source: Unit; candidate: Candidate }[],
  catalogue: Pick<Catalogue, 'variantOrder'>,
  available: Availability,
): Promise<(string | null)[]> {
  // A variant upgrade already names its variant.
  if (nextValueOf(rule) !== undefined)
    return pairs.map(({ candidate }) => candidate.target.variantId);
  const strategy = rule.target_variant_strategy;
  if (strategy === 'product_only') return pairs.map(() => null);
  if (strategy === 'default_variant') {
    return pairs.map(
      ({ candidate }) => catalogue.variantOrder.get(candidate.target.productId)?.[0] ?? null,
    );
  }
  // Stock per channel, asked once for every variant involved.
  const byChannel = new Map<string, Set<string>>();
  for (const { candidate } of pairs) {
    const channelId = candidate.target.channelId;
    if (channelId === null) continue;
    const set = byChannel.get(channelId) ?? new Set<string>();
    for (const variant of candidate.target.variants) set.add(variant.variant_id);
    byChannel.set(channelId, set);
  }
  const inStock = new Set<string>();
  for (const [channelId, ids] of byChannel) {
    for (const id of await available([...ids], channelId)) inStock.add(`${channelId}:${id}`);
  }
  const ordered = (target: Unit) => {
    const order = catalogue.variantOrder.get(target.productId) ?? [];
    const position = (id: string) => {
      const index = order.indexOf(id);
      return index < 0 ? order.length : index;
    };
    const stocked = (id: string) => inStock.has(`${target.channelId ?? ''}:${id}`);
    return [...target.variants].sort(
      (a, b) =>
        Number(stocked(b.variant_id)) - Number(stocked(a.variant_id)) ||
        position(a.variant_id) - position(b.variant_id),
    );
  };
  return pairs.map(({ source, candidate }) => {
    const target = candidate.target;
    if (strategy === 'cheapest_available') {
      const numeric = rule.match_conditions.filter((entry) => entry.kind === 'numeric_compare');
      let best: { id: string; price: number } | undefined;
      for (const variant of ordered(target)) {
        if (!inStock.has(`${target.channelId ?? ''}:${variant.variant_id}`)) continue;
        const single = narrow(target, variant);
        if (!numeric.every((condition) => evaluateCondition(condition, source, single).ok)) {
          continue;
        }
        const price = priceOf(single);
        if (price === undefined) continue;
        if (best === undefined || price < best.price) best = { id: variant.variant_id, price };
      }
      return best?.id ?? null;
    }
    // matching_attributes: the variant with the most attributes equal or compatible with the source.
    const maps = rule.match_conditions.flatMap((condition) =>
      condition.kind === 'attribute_compatible'
        ? [
            {
              attributes: [condition.source_attribute, condition.target_attribute],
              map: condition.map,
            },
          ]
        : condition.kind === 'size_compatible'
          ? [
              {
                attributes: [condition.source_attribute, condition.target_attribute],
                map: condition.table,
              },
            ]
          : [],
    );
    let best: { id: string; count: number } | undefined;
    for (const variant of ordered(target)) {
      const single = narrow(target, variant);
      let count = 0;
      for (const attribute of rule.variant_match_attributes) {
        const mine = attributeTokens(source, attribute).values;
        const theirs = attributeTokens(single, attribute).values;
        if (firstShared(mine, theirs) !== undefined) count += 1;
        else if (
          maps.some(
            (entry) =>
              entry.attributes.includes(attribute) &&
              compatible(entry.map, mine, theirs) !== undefined,
          )
        ) {
          count += 1;
        }
      }
      if (count > 0 && (best === undefined || count > best.count)) {
        best = { id: variant.variant_id, count };
      }
    }
    return best?.id ?? null;
  });
}

// ---------------------------------------------------------------------------------------------
// Loading the catalogue

/**
 * The channel a product is evaluated in: the rule's first channel, else the first channel (by id)
 * where one of its variants is listed and published, else the first where it is listed.
 */
function channelOf(rule: RuleSpec, variants: CatalogueVariant[], override?: string) {
  if (override !== undefined) return override;
  if (rule.channel_ids.length > 0) return rule.channel_ids[0] ?? null;
  const listed = [...new Set(variants.flatMap((variant) => Object.keys(variant.channels)))].sort();
  const published = listed.find((id) =>
    variants.some((variant) => variant.channels[id]?.is_published === true),
  );
  return published ?? listed[0] ?? null;
}

function publishedIn(rule: RuleSpec, variants: CatalogueVariant[]) {
  return variants.some((variant) =>
    Object.entries(variant.channels).some(
      ([id, listing]) =>
        listing.is_published && (rule.channel_ids.length === 0 || rule.channel_ids.includes(id)),
    ),
  );
}

export type LoadOptions = {
  /** Only these products are sources (scoped runs, preview samples). */
  sourceIds?: readonly string[];
  /** Products scanned at most (preview); unlimited when left out. */
  scanLimit?: number;
  /** Evaluate in this channel instead of the rule's (preview `channel_id`). */
  channelId?: string;
  /** Load only `sourceIds`, without scanning for targets (preview samples). */
  sourcesOnly?: boolean;
};

/** Scans the catalogue once: the rule's sources and its candidate targets (§8.3.2 S and T). */
export async function loadCatalogue(
  deps: Pick<MerchandisingDependencies, 'catalogue' | 'products' | 'sales'>,
  environmentId: string,
  rule: RuleSpec,
  options: LoadOptions = {},
): Promise<Catalogue> {
  const sources: Unit[] = [];
  const targets: Unit[] = [];
  const onlySources = options.sourceIds === undefined ? null : new Set(options.sourceIds);
  const seen = new Set<string>();
  const take = async (ids: readonly string[], asTarget: boolean) => {
    const facts = await deps.catalogue.forProducts(ids);
    const byProduct = new Map<string, CatalogueVariant[]>();
    for (const variant of facts) {
      const list = byProduct.get(variant.product_id) ?? [];
      list.push(variant);
      byProduct.set(variant.product_id, list);
    }
    for (const [productId, variants] of byProduct) {
      const first = variants[0];
      if (first === undefined) continue;
      seen.add(productId);
      const channelId = channelOf(rule, variants, options.channelId);
      const matching = (selector: Record<string, unknown>) =>
        variants.filter((variant) => {
          const listing = channelId === null ? undefined : variant.channels[channelId];
          const channel =
            channelId !== null && listing
              ? { id: channelId, currency: listing.currency }
              : undefined;
          return deps.catalogue.evaluate(selector, variant, channel) === 'true';
        });
      const base = {
        productId,
        variantId: null,
        channelId,
        brandId: first.brand_id,
        productTypeId: first.product_type_id,
        collectionIds: first.collection_ids,
        leafCategoryId: first.primary_category_id,
      };
      if (onlySources === null || onlySources.has(productId)) {
        const matched = matching(rule.source_selector);
        if (matched.length > 0) {
          if (rule.apply_per_source_variant) {
            for (const variant of matched) {
              sources.push({ ...base, variantId: variant.variant_id, variants: [variant] });
            }
          } else sources.push({ ...base, variants: matched });
        }
      }
      if (asTarget && publishedIn(rule, variants)) {
        const matched = matching(rule.target_selector);
        if (matched.length > 0) targets.push({ ...base, variants: matched });
      }
    }
  };
  let after: string | null = null;
  let scanned = 0;
  let truncated = false;
  while (options.sourcesOnly !== true) {
    const ids = await deps.catalogue.productIds(after, PAGE);
    if (ids.length === 0) break;
    after = ids[ids.length - 1] ?? null;
    await take(ids, true);
    scanned += ids.length;
    if (ids.length < PAGE) break;
    if (options.scanLimit !== undefined && scanned >= options.scanLimit) {
      truncated = true;
      break;
    }
  }
  // Sample sources past a truncated scan are still evaluated as sources.
  const unseen = onlySources === null ? [] : [...onlySources].filter((id) => !seen.has(id));
  if (unseen.length > 0) await take(unseen, false);
  const targetIds = targets.map((target) => target.productId);
  const metrics = await loadMetrics(deps, environmentId, rule, targetIds, options.channelId);
  const [variantOrder, publishedAt] = await Promise.all([
    deps.products.variantsOf(environmentId, targetIds),
    rule.ranking.order_by.some((key) => key.key === 'newest')
      ? deps.products.publishedAt(environmentId, targetIds)
      : Promise.resolve(new Map<string, Date>()),
  ]);
  return { sources, targets, variantOrder, publishedAt, metrics, truncated };
}

/** §5.2.2 the data of the rule's ranking keys, in its first channel (all when it has none). */
async function loadMetrics(
  deps: Pick<MerchandisingDependencies, 'products' | 'sales'>,
  environmentId: string,
  rule: RuleSpec,
  targetIds: readonly string[],
  channel: string | undefined,
): Promise<RankingMetrics> {
  const keys = new Set(rule.ranking.order_by.map((key) => key.key));
  const channelId = channel ?? rule.channel_ids[0] ?? null;
  const out: RankingMetrics = {
    sales: new Map(),
    ratings: new Map(),
    margins: new Map(),
    lifts: new Map(),
  };
  const into = <T>(target: Map<string, T>, part: Map<string, T>) => {
    for (const [id, value] of part) target.set(id, value);
  };
  for (let at = 0; at < targetIds.length; at += METRICS_PAGE) {
    const ids = targetIds.slice(at, at + METRICS_PAGE);
    if (keys.has('bestseller_rank_30d') || keys.has('revenue_30d')) {
      into(out.sales, await deps.sales.recent(ids, channelId));
    }
    if (keys.has('rating')) into(out.ratings, await deps.products.ratings(environmentId, ids));
    if (keys.has('margin_pct')) {
      into(out.margins, await deps.products.margins(environmentId, ids, channelId));
    }
  }
  if (keys.has('copurchase_lift')) {
    const stats = await db.execute<{ pair: string; lift: number }>(sql`
      select distinct on (antecedent_id, consequent_id)
             antecedent_id::text || ':' || consequent_id::text as pair, lift::float8 as lift
        from copurchase_stat
       where signal = 'co_purchase' and level = 'product'
       order by antecedent_id, consequent_id, window_days desc`);
    for (const row of stats.rows) out.lifts.set(row.pair, row.lift);
  }
  return out;
}
