import {
  ApiError,
  COMPLEMENT_RELATION_TYPES,
  DEFAULT_PLACEMENTS,
  decodePublicId,
  encodePublicId,
  MAX_RECOMMENDATIONS,
  NUDGE_MESSAGES,
  PlacementDiversitySchema,
  PlacementExperimentSchema,
  PlacementFiltersSchema,
  PlacementStrategySchema,
  REASON_LABELS,
  RecommendationContextSchema,
  recommendationError,
  storefrontProductList,
  type ErrorItem,
  type PlacementDefaults,
  type PlacementDiversity,
  type PlacementExperiment,
  type PlacementFilters,
  type PlacementStrategy,
  type placementPreview,
  type RecommendationBundleOffer,
  type RecommendationBundleOfferCard,
  type RecommendationComparison,
  type RecommendationFilterReason,
  type RecommendationProgress,
  type RecommendationReasonCode,
  type RecommendationResponse,
  type RecommendationSource,
  type RelationTypeValue,
  type StorefrontProductSummary,
  type recommendationsGet,
  type recommendationsGetBatch,
} from '@commerce/contracts';
import { db, inArray, newId, schema, sql } from '@commerce/db';
import type { MessageDescriptor } from '@commerce/messages';
import { formatMoney } from '@commerce/messages/runtime';
import type { z } from 'zod';
import { environmentOf } from '../attributes/support.js';
import type { OperationContext, OperationHandler, OperationHandlers } from '../gateway/handlers.js';
import { invoke } from '../gateway/invoke.js';
import { resolveStorefrontChannel, type StorefrontChannel } from '../storefront/channel.js';
import { bundleOfferCards, itemBundleOffers, type OfferTools } from './bundle-offers.js';
import { F18MerchandisingPurchases, freeShippingOf, simulateLines } from './commerce-links.js';
import {
  bestsellerScore,
  buyAgainScore,
  cartNudgesOf,
  cents,
  compareAttributes,
  conditionAttributes,
  decimal,
  fillerScore,
  fillerWindow,
  nearestGap,
  replenishDays,
  type CartNudges,
  type Gap,
} from './nudges.js';
import { assignVariant, type AssignmentSubjects } from './placement-assign.js';
import type {
  CatalogueVariant,
  MerchandisingDependencies,
  MerchandisingPurchases,
  Purchase,
} from './ports.js';
import { RecommendationCache } from './recommend-cache.js';
import {
  boostOf,
  chooseReason,
  chooseVariant,
  compareRanked,
  diversify,
  RELATION_SOURCES,
  rawScore,
  renderLabel,
  sourceMatches,
  stepWeight,
  type DiversityDecision,
} from './recommend-rank.js';

// F11 §8.8 read path (slice F11.7): `recommendations.get`, `recommendations.get_batch` and the
// admin `placement.preview` with `explain`. The strategy chain (weighted blend or chain fill,
// fallback-only steps) over the relation-backed sources, blended by step weight (default the
// environment's `origin_weights`) with the evidence F11.4 and F11.6 write; filters (§8.8.3),
// diversity (§8.8.4), display variant (§8.8.5), reason codes (§8.9.3) and the response cache.
// Visibility, prices, kinds and ratings come from F07 `storefront_product.list`, stock from F10
// through `MerchandisingStock`, variant attributes from the F13 catalogue facts port; never from
// their tables. F11.8 adds the A/B variant (assignment in placement-assign.ts) and the include /
// exclude selectors (F13 catalogue predicates). F11.15 adds the bundle offer cards of
// `promotion_offers` and `item.bundle_offer` (bundle-offers.ts); F11.16 the `threshold_fillers`
// source with `progress`, `buy_again` and the customer context, the upgrade `comparison` and the
// add-on `attachment` (nudges.ts; other modules through commerce-links.ts).

type RelationRow = schema.ProductRelationRow;
type Ask = z.output<typeof RecommendationContextSchema>;
type Item = RecommendationResponse['items'][number];
type Explain = z.output<typeof placementPreview.output>['items'][number]['explain'];
type Body = Omit<RecommendationResponse, 'request_id' | 'cache'>;

export type ResolvedPlacement = {
  /** The row's id (the A/B assignment hashes it); null for a built-in default. */
  id: string | null;
  /** The row's id and version, or `default` for a built-in placement: part of the cache key. */
  version: string;
  key: string;
  title: string | null;
  subtitle: string | null;
  surface: PlacementDefaults['surface'];
  context_type: PlacementDefaults['context_type'];
  status: 'active' | 'paused';
  relation_types: readonly RelationTypeValue[];
  strategy: PlacementStrategy;
  filters: PlacementFilters;
  diversity: PlacementDiversity;
  min_items: number;
  max_items: number;
  channel_ids: readonly string[];
  include_reason_labels: boolean;
  /** F11.15 §8.8.1 `r.bundle_offer` on the items of product placements. */
  include_bundle_offers: boolean;
  cache_ttl_seconds: number;
  experiment: PlacementExperiment | null;
};

type Settings = {
  version: string;
  reasonLabels: Record<string, Record<string, string> | undefined>;
  originWeights: Record<string, number>;
  defaultTtl: number;
  cartNudges: CartNudges;
};

const COMPLEMENT = new Set<string>(COMPLEMENT_RELATION_TYPES);
/** §8.13: at most this many candidates per request. */
const CANDIDATE_CAP = 500;
const LIST_PAGE = 100;
/** §8.8.2 products of the anchors' categories whose complements name the complementary ones. */
const SIBLING_CAP = 500;
const COMPLEMENT_CATEGORY_CAP = 10;
/** §8.11.3 a bestseller filler's relation score, scaled so that a related filler goes first. */
const FILLER_BESTSELLER_SHARE = 0.5;
/** §8.8.5: anchor attribute matching looks at this many eligible candidates. */
const VARIANT_MATCH_CAP = 100;

type Parser<T> = {
  safeParse: (value: unknown) => {
    success: boolean;
    data?: T;
    error?: { issues: { path: PropertyKey[] }[] };
  };
};

/** A stored jsonb value with the schema's defaults; an unreadable one reads as the defaults. */
function lenient<T>(parser: Parser<T>, value: unknown): T {
  const result = parser.safeParse(value ?? {});
  return (result.success ? result.data : parser.safeParse({}).data) as T;
}

/** An unsaved value from the caller: `INVALID` with the path of the first problem. */
function strict<T>(parser: Parser<T>, value: unknown, field: string): T {
  const result = parser.safeParse(value);
  if (result.success) return result.data as T;
  const path = result.error?.issues[0]?.path.map(String).join('.') ?? '';
  throw new ApiError({ code: 'INVALID', field: path === '' ? field : `${field}.${path}` });
}

const round = (value: number) => Math.round(value * 10000) / 10000;
const byId = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

function parseContext(value: unknown): Ask {
  let raw: unknown = value ?? {};
  if (typeof raw === 'string') {
    try {
      raw = JSON.parse(raw) as unknown;
    } catch {
      throw new ApiError({
        code: 'INVALID',
        field: 'context',
        details: { reason: 'invalid_json' },
      });
    }
  }
  const result = RecommendationContextSchema.safeParse(raw);
  if (!result.success) {
    throw new ApiError({
      code: 'INVALID',
      field: 'context',
      details: { reason: 'invalid_context' },
    });
  }
  return result.data;
}

async function loadSettings(environmentId: string): Promise<Settings> {
  const [row] = await db
    .select()
    .from(schema.merchandisingSettings)
    .where(sql`environment_id = ${environmentId}`)
    .limit(1);
  return {
    version:
      row === undefined ? 'none' : `${String(row.version)}:${String(row.updated_at.getTime())}`,
    reasonLabels: row?.reason_labels ?? {},
    originWeights: row?.origin_weights ?? {},
    defaultTtl: row?.default_cache_ttl_seconds ?? 300,
    cartNudges: cartNudgesOf(row?.cart_nudges),
  };
}

/** The placement's row, else the §8.11.1 default of its key (placement CRUD is F11.8). */
async function placementOf(
  environmentId: string,
  key: string,
  locale: string,
  settings: Settings,
): Promise<ResolvedPlacement> {
  const [row] = await db
    .select()
    .from(schema.recommendationPlacement)
    .where(sql`environment_id = ${environmentId} and key = ${key}`)
    .limit(1);
  if (!row) {
    const defaults = (DEFAULT_PLACEMENTS as Record<string, PlacementDefaults>)[key];
    if (defaults === undefined) throw recommendationError('PLACEMENT_NOT_FOUND', 'placement');
    return {
      id: null,
      version: 'default',
      key,
      title: null,
      subtitle: null,
      surface: defaults.surface,
      context_type: defaults.context_type,
      status: 'active',
      relation_types: defaults.relation_types,
      strategy: lenient(PlacementStrategySchema, {
        steps: defaults.steps.map((step) => ({ ...step })),
      }),
      filters: lenient(PlacementFiltersSchema, {}),
      diversity: lenient(PlacementDiversitySchema, {}),
      min_items: defaults.min_items,
      max_items: defaults.max_items,
      channel_ids: [],
      include_reason_labels: true,
      include_bundle_offers: true,
      cache_ttl_seconds: settings.defaultTtl,
      experiment: null,
    };
  }
  const [translation] = await db
    .select()
    .from(schema.recommendationPlacementTranslation)
    .where(
      sql`recommendation_placement_id = ${row.id} and locale = ${locale} and status = 'published'`,
    )
    .limit(1);
  const experiment =
    row.experiment === null ? null : PlacementExperimentSchema.safeParse(row.experiment);
  return {
    id: row.id,
    version: `${row.id}:${String(row.version)}:${String(row.updated_at.getTime())}`,
    key: row.key,
    title: translation?.title ?? row.title,
    subtitle: translation?.subtitle ?? row.subtitle,
    surface: row.surface,
    context_type: row.context_type,
    status: row.status,
    relation_types: row.relation_types,
    strategy: lenient(PlacementStrategySchema, row.strategy),
    filters: lenient(PlacementFiltersSchema, row.filters),
    diversity: lenient(PlacementDiversitySchema, row.diversity),
    min_items: row.min_items,
    max_items: row.max_items,
    channel_ids: row.channel_ids,
    include_reason_labels: row.include_reason_labels,
    include_bundle_offers: row.include_bundle_offers,
    cache_ttl_seconds: row.cache_ttl_seconds,
    experiment: experiment?.success === true ? experiment.data : null,
  };
}

type Anchor = {
  productId: string;
  variantId: string | null;
  quantity: number;
  /** F11.16 the cart line (`context.lines[].line_id`), for add-on attachment. */
  lineId: string | null;
};

/** §8.8.1 customer anchors: the last purchased products. */
const CUSTOMER_ANCHORS = 5;

/**
 * §8.8.1 derive_anchors: the product (and its variant), the cart lines by product, or (F11.16)
 * the signed-in customer's last purchased products.
 */
async function anchorsOf(
  deps: MerchandisingDependencies,
  environmentId: string,
  placement: ResolvedPlacement,
  ask: Ask,
  purchases: (() => Promise<Purchase[]>) | null,
): Promise<{ anchors: Anchor[]; cart: Set<string> } | 'invalid_context'> {
  const linesOf = async () => {
    const lines = (ask.lines ?? []).flatMap((line) => {
      const id = decodePublicId('var', line.variant_id);
      return id === undefined
        ? []
        : [{ id, quantity: line.quantity, lineId: line.line_id ?? null }];
    });
    if (lines.length === 0) return [];
    const owners = await deps.products.variantOwners(
      environmentId,
      lines.map((line) => line.id),
    );
    const byProduct = new Map<string, Anchor>();
    for (const line of lines) {
      const productId = owners.get(line.id);
      if (productId === undefined) continue;
      const known = byProduct.get(productId);
      if (known) known.quantity += line.quantity;
      else {
        byProduct.set(productId, {
          productId,
          variantId: line.id,
          quantity: line.quantity,
          lineId: line.lineId,
        });
      }
    }
    return [...byProduct.values()];
  };
  if (placement.context_type === 'product') {
    const productId =
      ask.product_id === undefined ? undefined : decodePublicId('prd', ask.product_id);
    if (productId === undefined) throw recommendationError('INVALID_CONTEXT', 'context.product_id');
    let variantId =
      ask.variant_id === undefined ? null : (decodePublicId('var', ask.variant_id) ?? null);
    if (variantId !== null) {
      const owner = await deps.products.variantOwners(environmentId, [variantId]);
      if (owner.get(variantId) !== productId) variantId = null;
    }
    // Cart lines sent with a product context only feed `exclude_in_cart`.
    const cart = new Set((await linesOf()).map((line) => line.productId));
    return { anchors: [{ productId, variantId, quantity: 1, lineId: null }], cart };
  }
  if (placement.context_type === 'cart') {
    if ((ask.lines ?? []).length === 0) {
      throw recommendationError('INVALID_CONTEXT', 'context.lines');
    }
    const anchors = await linesOf();
    if (anchors.length === 0) return 'invalid_context';
    return { anchors, cart: new Set(anchors.map((anchor) => anchor.productId)) };
  }
  if (placement.context_type === 'customer') {
    if (purchases === null) {
      throw recommendationError('INVALID_CONTEXT', 'context', { reason: 'customer_required' });
    }
    const bought = (await purchases()).slice(0, CUSTOMER_ANCHORS);
    return {
      anchors: bought.map((entry) => ({
        productId: entry.productId,
        variantId: null,
        quantity: 1,
        lineId: null,
      })),
      cart: new Set(),
    };
  }
  throw recommendationError('INVALID_CONTEXT', 'placement', {
    reason: 'context_type_not_supported',
  });
}

const uuids = (ids: Iterable<string>) =>
  sql.join(
    [...ids].map((id) => sql`${id}::uuid`),
    sql`, `,
  );

/** The version of the anchors' edges (both directions): any edge change makes a new cache key. */
async function edgeFingerprint(environmentId: string, anchorIds: readonly string[]) {
  const result = await db.execute<{ n: number; at: string; v: string }>(sql`
    select count(*)::int as n, coalesce(max(updated_at)::text, '') as at,
      coalesce(sum(version), 0)::text as v
    from product_relation
    where environment_id = ${environmentId}
      and (source_product_id in (${uuids(anchorIds)}) or target_product_id in (${uuids(anchorIds)}))`);
  const row = result.rows[0];
  return row === undefined ? '' : `${String(row.n)}|${row.at}|${row.v}`;
}

function priceOf(summary: StorefrontProductSummary): number | null {
  const money = summary.pricing_range.discounted_min ?? summary.pricing_range.min;
  return money === null ? null : Number(money.amount);
}

type Candidate = {
  productId: string;
  signals: Map<RecommendationSource, number>;
  rows: RelationRow[];
  /** Its best edge; null for a bestseller without one. */
  best: RelationRow | null;
  pinned: boolean;
  manualRank: number | null;
  /** Target variants of its edges, those made for the anchor's variant first. */
  relationVariants: string[];
};

type Evaluation =
  | { ok: true; summary: StorefrontProductSummary; variants: string[] }
  | { ok: false; reason: RecommendationFilterReason };

type StepReport = {
  source: RecommendationSource;
  weight: number;
  candidates: number;
  skipped:
    | 'fallback_not_needed'
    | 'chain_filled'
    | 'source_not_available'
    | 'no_gap'
    | 'no_customer'
    | null;
};

type Computed = {
  items: (Item & { explain: Explain })[];
  empty_reason: 'insufficient_candidates' | null;
  filtered_out: {
    product_id: string;
    reason: RecommendationFilterReason;
    relation_ids: string[];
  }[];
  steps: StepReport[];
  bundle_offers: RecommendationBundleOfferCard[];
  comparison: RecommendationComparison | null;
  progress: RecommendationProgress | null;
};

type RunInput = {
  environmentId: string;
  channel: StorefrontChannel;
  placement: ResolvedPlacement;
  settings: Settings;
  anchors: Anchor[];
  cart: Set<string>;
  ask: Ask;
  limit: number | undefined;
  explain: boolean;
  context: OperationContext;
  /** The signed-in customer's purchases (memoized); null without a customer. */
  purchases: (() => Promise<Purchase[]>) | null;
};

type Prepared = { placement: ResolvedPlacement; settings: Settings; ask: Ask };

/** §8.8.1 the variant's strategy and max_items over the placement's (no variant: unchanged). */
export function withVariant(
  placement: ResolvedPlacement,
  variant: PlacementExperiment['variants'][number] | undefined,
): ResolvedPlacement {
  if (variant === undefined) return placement;
  return {
    ...placement,
    ...(variant.strategy === null ? {} : { strategy: variant.strategy }),
    ...(variant.max_items === null ? {} : { max_items: variant.max_items }),
  };
}

/**
 * F11.8 the include / exclude selectors of filters as F13 validates them, public ids replaced by
 * raw ones (the form they are stored and evaluated in); `INVALID` at the first problem.
 */
export async function normalizeSelectors(
  deps: MerchandisingDependencies,
  filters: PlacementFilters,
  field: string,
): Promise<PlacementFilters> {
  const out = { ...filters };
  for (const name of ['exclude_selector', 'include_selector'] as const) {
    const value = filters[name];
    if (value === null) continue;
    const checked = await deps.catalogue.validateSelector(value, `${field}.${name}`);
    if (checked.normalized === null) {
      const first = checked.errors[0];
      throw new ApiError({
        code: 'INVALID',
        field: first?.path ?? `${field}.${name}`,
        details: { reason: first?.reason ?? 'invalid_predicate', issues: checked.errors },
      });
    }
    out[name] = checked.normalized;
  }
  return out;
}

/** §8.11.3 the reward of a threshold: the promotion's label, else the F26 message. */
function rewardOf(gap: Gap): { label: string; key: string | null } {
  if (gap.rewardLabel !== null) return { label: gap.rewardLabel, key: null };
  const message =
    gap.kind === 'free_shipping_threshold'
      ? NUDGE_MESSAGES.free_shipping
      : NUDGE_MESSAGES.a_discount;
  return { label: message.source, key: message.key };
}

export function recommendHandlers(handlers: OperationHandlers, deps: MerchandisingDependencies) {
  const cache = new RecommendationCache();
  const purchasesPort: MerchandisingPurchases =
    deps.purchases ?? new F18MerchandisingPurchases(handlers);

  /** The signed-in shopper's purchases, read once per request; null without a customer. */
  function purchasesOf(context: OperationContext): (() => Promise<Purchase[]>) | null {
    const customerId = context.customer?.customerId;
    if (customerId === undefined) return null;
    let loaded: Promise<Purchase[]> | undefined;
    return () => (loaded ??= purchasesPort.recent(customerId, context));
  }

  /**
   * §8.11.3 the thresholds of the cart: F13 spend hints (`discount.simulate` on the lines) and
   * the F17 free-shipping threshold for the subtotal after discounts (`fallback` cents, at the
   * storefront prices, when the engine cannot price the lines).
   */
  async function gapsOf(
    channel: StorefrontChannel,
    ask: Ask,
    context: OperationContext,
    fallback: number,
  ): Promise<Gap[]> {
    const lines = (ask.lines ?? []).flatMap((line) => {
      const id = decodePublicId('var', line.variant_id);
      return id === undefined ? [] : [{ variantId: id, quantity: line.quantity }];
    });
    const simulation = await simulateLines(handlers, context, channel, lines);
    const gaps: Gap[] = [];
    for (const hint of simulation?.hints ?? []) {
      if (hint.kind !== 'subtotal_threshold' && hint.kind !== 'free_shipping_threshold') continue;
      if (hint.threshold === null || hint.current === null || hint.missing_amount === null)
        continue;
      gaps.push({
        kind: hint.kind,
        sourceId: hint.source.id,
        threshold: cents(hint.threshold.amount),
        current: cents(hint.current.amount),
        missing: cents(hint.missing_amount.amount),
        rewardLabel: hint.reward_preview?.label ?? null,
      });
    }
    const subtotal = simulation === null ? fallback : cents(simulation.discounted_subtotal);
    const free = await freeShippingOf(handlers, context, channel, decimal(subtotal));
    if (free !== null && !free.is_qualified) {
      gaps.push({
        kind: 'free_shipping_threshold',
        sourceId: free.method_id,
        threshold: cents(free.threshold.amount),
        current: subtotal,
        missing: cents(free.remaining.amount),
        rewardLabel: null,
      });
    }
    return gaps;
  }

  /** F07's storefront view of products in the channel (BR-F11-26), by raw id. */
  async function summariesOf(
    channel: StorefrontChannel,
    ids: readonly string[],
    context: OperationContext,
  ): Promise<Map<string, StorefrontProductSummary>> {
    const out = new Map<string, StorefrontProductSummary>();
    for (let at = 0; at < ids.length; at += LIST_PAGE) {
      const chunk = ids.slice(at, at + LIST_PAGE);
      const page = await invoke(
        handlers,
        storefrontProductList,
        {
          channel: channel.slug,
          locale: channel.locale,
          first: LIST_PAGE,
          filter: { ids: chunk.map((id) => encodePublicId('prd', id)) },
        },
        context,
      );
      for (const product of page.items) {
        const id = decodePublicId('prd', product.id);
        if (id !== undefined) out.set(id, product);
      }
    }
    return out;
  }

  /** The §8.8 pipeline for one placement and context. */
  async function run(input: RunInput): Promise<Computed> {
    const { environmentId, channel, placement, settings, anchors, cart, ask, context } = input;
    const { filters, strategy } = placement;
    let maxItems = Math.min(input.limit ?? placement.max_items, MAX_RECOMMENDATIONS);
    const anchorIds = new Set(anchors.map((anchor) => anchor.productId));
    const anchorVariant = new Map(anchors.map((anchor) => [anchor.productId, anchor.variantId]));
    const excluded = new Set(
      (ask.exclude_product_ids ?? []).flatMap((ref) => decodePublicId('prd', ref) ?? []),
    );
    const filteredOut = new Map<
      string,
      { reason: RecommendationFilterReason; relations: Set<string> }
    >();
    const drop = (productId: string, reason: RecommendationFilterReason, row?: RelationRow) => {
      const entry = filteredOut.get(productId) ?? { reason, relations: new Set<string>() };
      if (row !== undefined) entry.relations.add(row.id);
      filteredOut.set(productId, entry);
    };
    const steps: StepReport[] = [];
    const weights = strategy.steps.map((step) => stepWeight(step, settings.originWeights));

    // Anchors as the storefront shows them: names and categories for reasons, prices for the
    // price band (§8.8.3: PDP the product's price, cart the highest line price) and line weights
    // (§8.8.1: line total / Σ line totals; by quantity when an anchor has no price).
    const anchorSummaries = await summariesOf(channel, [...anchorIds], context);
    const anchorPrices = anchors.map((anchor) => {
      const summary = anchorSummaries.get(anchor.productId);
      return summary === undefined ? null : priceOf(summary);
    });
    const priced = anchorPrices.every((price) => price !== null && price > 0);
    const lineTotal = (index: number) =>
      (anchors[index]?.quantity ?? 0) * (priced ? (anchorPrices[index] ?? 0) : 1);
    const total = anchors.reduce((sum, _, index) => sum + lineTotal(index), 0) || 1;
    const anchorWeight = new Map(
      anchors.map((anchor, index) => [
        anchor.productId,
        anchors.length === 1 ? 1 : lineTotal(index) / total,
      ]),
    );
    const knownPrices = anchorPrices.filter((price): price is number => price !== null);
    const anchorRef = knownPrices.length === 0 ? null : Math.max(...knownPrices);
    const hasStep = (source: RecommendationSource) =>
      strategy.steps.some((step) => step.source === source);

    // F11.16 §8.11.3: the nearest threshold of the cart; fillers must cost between the missing
    // amount and the missing amount × `filler_price_slack`, at most `max_fillers` of them.
    let gap: Gap | null = null;
    if (
      hasStep('threshold_fillers') &&
      placement.context_type === 'cart' &&
      settings.cartNudges.enabled
    ) {
      const fallback = anchors.reduce(
        (sum, anchor, index) =>
          sum + anchor.quantity * Math.round((anchorPrices[index] ?? 0) * 100),
        0,
      );
      gap = nearestGap(await gapsOf(channel, ask, context, fallback));
    }
    const priceWindow =
      gap === null ? null : fillerWindow(gap, settings.cartNudges.fillerPriceSlack);
    if (priceWindow !== null) maxItems = Math.min(maxItems, settings.cartNudges.maxFillers);

    // Candidate edges: active, of the placement's types, in the channel and the validity window.
    const types = placement.relation_types;
    const rows =
      types.length === 0 || anchorIds.size === 0
        ? []
        : await db
            .select()
            .from(schema.productRelation)
            .where(
              sql`environment_id = ${environmentId} and status = 'active'
                and source_product_id in (${uuids(anchorIds)})
                and relation_type in (${sql.join(
                  types.map((type) => sql`${type}`),
                  sql`, `,
                )})
                and (cardinality(channel_ids) = 0 or ${channel.id}::uuid = any(channel_ids))
                and (valid_from is null or valid_from <= now())
                and (valid_until is null or valid_until > now())`,
            );
    // BR-F11-10: in cart placements a complement on a pair that is also an active alternative is
    // suppressed (substitutes are never cross-sold in the cart).
    let suppressed = new Set<string>();
    if (placement.context_type === 'cart' && anchorIds.size > 0) {
      const alternatives = await db.execute<{ a: string; b: string }>(sql`
        select source_product_id::text as a, target_product_id::text as b from product_relation
        where environment_id = ${environmentId} and status = 'active' and relation_type = 'alternative'
          and (source_product_id in (${uuids(anchorIds)}) or target_product_id in (${uuids(anchorIds)}))`);
      suppressed = new Set(
        alternatives.rows.flatMap((row) => [`${row.a}:${row.b}`, `${row.b}:${row.a}`]),
      );
    }

    // §8.8.3 `exclude_purchased_within_days` (also `personalize.exclude_purchased_days`): what the
    // signed-in customer bought within that time, except spare parts and add-ons.
    const personalDays = strategy.personalize?.['exclude_purchased_days'];
    const purchasedDays = Math.max(
      filters.exclude_purchased_within_days ?? 0,
      typeof personalDays === 'number' ? personalDays : 0,
    );
    const purchased = new Set<string>();
    if (purchasedDays > 0 && input.purchases !== null) {
      const since = Date.now() - purchasedDays * 86_400_000;
      for (const entry of await input.purchases()) {
        if (entry.purchasedAt.getTime() >= since) purchased.add(entry.productId);
      }
    }

    const candidates = new Map<string, Candidate>();
    const evaluations = new Map<string, Evaluation>();
    const checkStock = filters.in_stock !== 'ignore';
    const stockOf = new Map<string, boolean>();
    const absolute = filters.absolute_price?.by_currency[channel.currency];
    // F11.8: `exclude_selector` / `include_selector` are F13 catalogue predicates (stored with raw
    // ids), evaluated on the candidate's live variants: excluded when any variant matches the
    // exclude selector, kept only when some variant matches the include selector.
    const bySelector = new Set<string>();
    const belowMargin = new Set<string>();
    /** §8.8.3 `margin_floor_percent`; a product without a cost passes unless `require_cost`. */
    const applyMargins = async (ids: readonly string[]) => {
      const { margin_floor_percent: floor, require_cost: required } = filters;
      if ((floor === null && !required) || ids.length === 0) return;
      const margins = await deps.products.margins(environmentId, ids, channel.id);
      for (const id of ids) {
        const margin = margins.get(id);
        if (margin === undefined ? required : floor !== null && margin < floor) {
          belowMargin.add(id);
        }
      }
    };
    const applySelectors = async (ids: readonly string[]) => {
      const { exclude_selector: exclude, include_selector: include } = filters;
      if ((exclude === null && include === null) || ids.length === 0) return;
      const facts = new Map<string, CatalogueVariant[]>();
      for (const variant of await deps.catalogue.forProducts(ids)) {
        facts.set(variant.product_id, [...(facts.get(variant.product_id) ?? []), variant]);
      }
      const scope = { id: channel.id, currency: channel.currency };
      const matches = (selector: Record<string, unknown>, id: string) =>
        (facts.get(id) ?? []).some(
          (variant) => deps.catalogue.evaluate(selector, variant, scope) === 'true',
        );
      for (const id of ids) {
        if (
          (exclude !== null && matches(exclude, id)) ||
          (include !== null && !matches(include, id))
        ) {
          bySelector.add(id);
        }
      }
    };

    /** §8.8.3 checks that need F07 (visibility, kind, rating, price) and F10 (stock), memoized. */
    const evaluate = async (ids: readonly string[]) => {
      const todo = ids.filter((id) => !evaluations.has(id));
      if (todo.length === 0) return;
      const summaries = await summariesOf(channel, todo, context);
      const visible = todo.filter((id) => summaries.has(id));
      await applySelectors(visible);
      await applyMargins(visible);
      const variants =
        visible.length === 0
          ? new Map<string, string[]>()
          : await deps.products.variantsOf(environmentId, visible);
      if (checkStock) {
        const all = visible.flatMap((id) => variants.get(id) ?? []);
        const stock =
          all.length === 0
            ? new Map<string, { is_available: boolean }>()
            : await deps.stock.describe(all, channel.id, undefined);
        for (const id of all) stockOf.set(id, stock.get(id)?.is_available === true);
      }
      for (const id of todo) {
        evaluations.set(
          id,
          bySelector.has(id)
            ? { ok: false, reason: 'selector' }
            : belowMargin.has(id)
              ? { ok: false, reason: 'margin' }
              : check(summaries.get(id), variants.get(id) ?? []),
        );
      }
    };
    const check = (
      summary: StorefrontProductSummary | undefined,
      variants: string[],
    ): Evaluation => {
      const fail = (reason: RecommendationFilterReason): Evaluation => ({ ok: false, reason });
      if (summary === undefined) return fail('not_visible');
      const kind = summary.product_type.kind;
      if (kind === 'gift_card' && filters.exclude_gift_cards) return fail('gift_card');
      if (filters.product_kinds !== null && !filters.product_kinds.includes(kind)) {
        return fail('product_kind');
      }
      if (summary.availability !== 'available') return fail('not_available_yet');
      if (filters.min_rating !== null) {
        const average = summary.rating.average === null ? null : Number(summary.rating.average);
        if (average === null || average < filters.min_rating) return fail('min_rating');
      }
      const price = priceOf(summary);
      if (absolute !== undefined) {
        const [min, max] = absolute;
        if (
          price === null ||
          (min !== null && price < Number(min)) ||
          (max !== null && price > Number(max))
        ) {
          return fail('absolute_price');
        }
      }
      if (priceWindow !== null) {
        const amount = price === null ? null : Math.round(price * 100);
        if (amount === null || amount < priceWindow.min || amount > priceWindow.max) {
          return fail('threshold_price');
        }
      }
      if (filters.price_band !== null && anchorRef !== null && anchorRef > 0) {
        const ratio = price === null ? null : price / anchorRef;
        const { min_ratio: min, max_ratio: max } = filters.price_band;
        if (ratio === null || (min !== null && ratio < min) || (max !== null && ratio > max)) {
          return fail('price_band');
        }
      }
      if (checkStock && !variants.some((variant) => stockOf.get(variant) === true)) {
        return fail('out_of_stock');
      }
      return { ok: true, summary, variants };
    };
    const eligibleCount = async () => {
      await evaluate([...candidates.keys()]);
      let count = 0;
      for (const id of candidates.keys()) if (evaluations.get(id)?.ok === true) count += 1;
      return count;
    };

    type Edge = { row: RelationRow; raw: number };
    const ranked = (edges: Edge[], cap: number) =>
      edges
        .sort(
          (a, b) =>
            Number(b.row.is_pinned) - Number(a.row.is_pinned) ||
            (a.row.sort_order ?? Number.MAX_SAFE_INTEGER) -
              (b.row.sort_order ?? Number.MAX_SAFE_INTEGER) ||
            b.raw - a.raw ||
            byId(a.row.target_product_id, b.row.target_product_id),
        )
        .slice(0, cap);

    /** F11.16 `buy_again`: the `spare_part` edges of the customer's purchases (§8.8.2). */
    const buyAgainEdges = async (): Promise<Map<string, Edge[]>> => {
      const out = new Map<string, Edge[]>();
      const bought = input.purchases === null ? [] : await input.purchases();
      if (bought.length === 0) return out;
      const purchasedAt = new Map(bought.map((entry) => [entry.productId, entry.purchasedAt]));
      const found = await db
        .select()
        .from(schema.productRelation)
        .where(
          sql`environment_id = ${environmentId} and status = 'active' and relation_type = 'spare_part'
            and source_product_id in (${uuids(purchasedAt.keys())})
            and (cardinality(channel_ids) = 0 or ${channel.id}::uuid = any(channel_ids))
            and (valid_from is null or valid_from <= now())
            and (valid_until is null or valid_until > now())`,
        );
      const facts = new Map<string, CatalogueVariant[]>();
      const targets = [...new Set(found.map((row) => row.target_product_id))];
      for (const variant of targets.length === 0 ? [] : await deps.catalogue.forProducts(targets)) {
        facts.set(variant.product_id, [...(facts.get(variant.product_id) ?? []), variant]);
      }
      const intervals = new Map(
        targets.length === 0
          ? []
          : (
              await db
                .select()
                .from(schema.productRepurchase)
                .where(sql`environment_id = ${environmentId} and product_id in (${uuids(targets)})`)
            ).map((row) => [row.product_id, row.median_days]),
      );
      const now = new Date();
      for (const row of found) {
        const at = purchasedAt.get(row.source_product_id);
        if (at === undefined) continue;
        const cycle =
          replenishDays(facts.get(row.target_product_id) ?? []) ??
          intervals.get(row.target_product_id) ??
          null;
        const list = out.get(row.source_product_id) ?? [];
        list.push({ row, raw: buyAgainScore(at, now, cycle) });
        out.set(row.source_product_id, list);
      }
      return out;
    };

    /** The leaf categories a bestsellers source reads: the anchors' own, or those that go with them. */
    const bestsellerCategories = async (complementary: boolean): Promise<string[]> => {
      const own = [
        ...new Set(
          [...(await deps.products.kinds(environmentId, [...anchorIds])).values()].flatMap(
            (kind) => kind.category_id ?? [],
          ),
        ),
      ];
      if (!complementary || own.length === 0) return own;
      // The categories the complements of the anchors' category siblings are in, the strongest first.
      const siblings = await deps.products.inCategories(environmentId, own, SIBLING_CAP);
      const linked = await db.execute<{ id: string; score: number }>(sql`
        select target_product_id::text as id, sum(score)::float8 as score from product_relation
        where environment_id = ${environmentId} and status = 'active'
          and source_product_id in (${uuids([...anchorIds, ...siblings])})
          and relation_type in (${sql.join(
            [...COMPLEMENT].map((type) => sql`${type}`),
            sql`, `,
          )})
        group by target_product_id order by 2 desc, 1 limit ${CANDIDATE_CAP}`);
      const kinds = await deps.products.kinds(
        environmentId,
        linked.rows.map((row) => row.id),
      );
      const totals = new Map<string, number>();
      for (const row of linked.rows) {
        const category = kinds.get(row.id)?.category_id ?? null;
        if (category === null || own.includes(category)) continue;
        totals.set(category, (totals.get(category) ?? 0) + row.score);
      }
      return [...totals.entries()]
        .sort((a, b) => b[1] - a[1] || byId(a[0], b[0]))
        .slice(0, COMPLEMENT_CATEGORY_CAP)
        .map(([id]) => id);
    };

    /**
     * §8.8.2 bestsellers of the last 30 days as candidates: F07's `best_selling` order in the
     * categories, kept to the products that sold (F22). `share` scales their raw score.
     */
    const collectBestsellers = async (
      source: RecommendationSource,
      complementary: boolean,
      cap: number,
      share = 1,
    ) => {
      const categories = await bestsellerCategories(complementary);
      if (categories.length === 0) return 0;
      const page = await invoke(
        handlers,
        storefrontProductList,
        {
          channel: channel.slug,
          locale: channel.locale,
          first: Math.min(cap, LIST_PAGE),
          sort: 'best_selling',
          filter: {
            categories: { ids: categories.map((id) => encodePublicId('cat', id)) },
            ...(priceWindow === null
              ? {}
              : { price: { gte: decimal(priceWindow.min), lte: decimal(priceWindow.max) } }),
          },
        },
        context,
      );
      const listed = page.items.flatMap((product) => decodePublicId('prd', product.id) ?? []);
      const sales = await deps.sales.recent(listed, channel.id);
      const sold = listed.filter((id) => sales.has(id));
      let touched = 0;
      for (const [index, id] of sold.entries()) {
        const reason = excluded.has(id)
          ? 'excluded'
          : anchorIds.has(id)
            ? 'anchor'
            : filters.exclude_in_cart && cart.has(id)
              ? 'in_cart'
              : [...anchorIds].some((anchor) => suppressed.has(`${anchor}:${id}`))
                ? 'substitute_in_cart'
                : purchased.has(id)
                  ? 'purchased'
                  : null;
        if (reason !== null) {
          drop(id, reason);
          continue;
        }
        let candidate = candidates.get(id);
        if (candidate === undefined) {
          if (candidates.size >= CANDIDATE_CAP) break;
          candidate = {
            productId: id,
            signals: new Map(),
            rows: [],
            best: null,
            pinned: false,
            manualRank: null,
            relationVariants: [],
          };
          candidates.set(id, candidate);
        }
        touched += 1;
        const signal = share * bestsellerScore(index + 1, sold.length);
        if (signal > (candidate.signals.get(source) ?? -1)) candidate.signals.set(source, signal);
      }
      return touched;
    };

    const collect = async (step: PlacementStrategy['steps'][number], cap: number) => {
      const stepTypes = new Set(
        step.relation_types === undefined
          ? types
          : step.relation_types.filter((type) => types.includes(type)),
      );
      const touched = new Set<string>();
      // Each source reads the edges of every anchor; `buy_again` those of every purchase.
      const sources: { productId: string; own: string | null; share: number; edges: Edge[] }[] = [];
      if (step.source === 'buy_again') {
        for (const [productId, edges] of await buyAgainEdges()) {
          sources.push({ productId, own: null, share: 1, edges });
        }
      } else {
        for (const anchor of anchors) {
          const own = anchorVariant.get(anchor.productId) ?? null;
          sources.push({
            productId: anchor.productId,
            own,
            share: anchorWeight.get(anchor.productId) ?? 0,
            edges: rows
              .filter(
                (row) =>
                  row.source_product_id === anchor.productId &&
                  stepTypes.has(row.relation_type) &&
                  (row.source_variant_id === null ||
                    own === null ||
                    row.source_variant_id === own) &&
                  sourceMatches(step.source, row),
              )
              .map((row) => ({ row, raw: rawScore(step.source, row) })),
          });
        }
      }
      for (const source of sources) {
        const own = source.own;
        const edges = ranked(source.edges, cap);
        const share = source.share;
        for (const { row, raw } of edges) {
          const target = row.target_product_id;
          if (excluded.has(target)) {
            drop(target, 'excluded', row);
            continue;
          }
          if (filters.exclude_in_cart && cart.has(target)) {
            drop(target, 'in_cart', row);
            continue;
          }
          // A variant upgrade stays: the same product in another variant than the shopper's (§8.3.1).
          const upgrade =
            row.source_product_id === target &&
            row.source_variant_id !== null &&
            row.source_variant_id === own;
          if (filters.exclude_anchor_product && anchorIds.has(target) && !upgrade) {
            drop(target, 'anchor', row);
            continue;
          }
          if (
            purchased.has(target) &&
            row.relation_type !== 'spare_part' &&
            row.relation_type !== 'add_on'
          ) {
            drop(target, 'purchased', row);
            continue;
          }
          if (
            COMPLEMENT.has(row.relation_type) &&
            suppressed.has(`${row.source_product_id}:${target}`)
          ) {
            drop(target, 'substitute_in_cart', row);
            continue;
          }
          let candidate = candidates.get(target);
          if (candidate === undefined) {
            if (candidates.size >= CANDIDATE_CAP) continue;
            candidate = {
              productId: target,
              signals: new Map(),
              rows: [],
              best: row,
              pinned: false,
              manualRank: null,
              relationVariants: [],
            };
            candidates.set(target, candidate);
          }
          touched.add(target);
          const signal = share * raw;
          if (signal > (candidate.signals.get(step.source) ?? -1)) {
            candidate.signals.set(step.source, signal);
          }
          if (candidate.rows.includes(row)) continue;
          candidate.rows.push(row);
          if (row.is_pinned) candidate.pinned = true;
          if (row.sort_order !== null) {
            candidate.manualRank =
              candidate.manualRank === null
                ? row.sort_order
                : Math.min(candidate.manualRank, row.sort_order);
          }
          const best = candidate.best;
          if (
            best === null ||
            (row.origin === 'manual' && best.origin !== 'manual') ||
            ((row.origin === 'manual') === (best.origin === 'manual') &&
              Number(row.score) > Number(best.score))
          ) {
            candidate.best = row;
          }
          if (row.target_variant_id !== null) {
            if (row.source_variant_id !== null && row.source_variant_id === own) {
              candidate.relationVariants.unshift(row.target_variant_id);
            } else {
              candidate.relationVariants.push(row.target_variant_id);
            }
          }
        }
      }
      return touched.size;
    };

    // The strategy chain (§8.8.1): each step reads its source's edges from every anchor.
    let filled = false;
    for (const [index, step] of strategy.steps.entries()) {
      const weight = weights[index] ?? 0;
      const report = (candidatesTouched: number, skipped: StepReport['skipped']) => {
        steps.push({ source: step.source, weight, candidates: candidatesTouched, skipped });
      };
      // F11.15: the offers are cards of their own (`bundle_offers`), built after the items.
      if (step.source === 'promotion_offers' && placement.context_type === 'product') {
        report(0, null);
        continue;
      }
      if (step.source === 'threshold_fillers' && gap === null) {
        report(0, 'no_gap');
        continue;
      }
      if (step.source === 'buy_again' && input.purchases === null) {
        report(0, 'no_customer');
        continue;
      }
      const bestsellers =
        step.source === 'bestsellers_in_category' ||
        step.source === 'bestsellers_in_complementary_categories';
      if (!bestsellers && !RELATION_SOURCES.has(step.source)) {
        report(0, 'source_not_available');
        continue;
      }
      if (filled) {
        report(0, 'chain_filled');
        continue;
      }
      if (step.fallback_only === true && (await eligibleCount()) >= maxItems) {
        report(0, 'fallback_not_needed');
        continue;
      }
      const cap = (step.max ?? maxItems) * strategy.overfetch;
      let count = bestsellers
        ? await collectBestsellers(
            step.source,
            step.source === 'bestsellers_in_complementary_categories',
            cap,
          )
        : await collect(step, cap);
      // §8.11.3: with too few related fillers, bestsellers of the complementary categories.
      if (step.source === 'threshold_fillers' && (await eligibleCount()) < maxItems) {
        count += await collectBestsellers(step.source, true, cap, FILLER_BESTSELLER_SHARE);
      }
      report(count, null);
      if (
        strategy.mode === 'chain_fill' &&
        (await eligibleCount()) >= maxItems * strategy.overfetch
      ) {
        filled = true;
      }
    }

    // Scores (§8.8.1): Σ weight × signal / Σ weights, × the best edge's performance factor.
    const totalWeight = weights.reduce((sum, weight) => sum + weight, 0) || 1;
    const weightOf = new Map<RecommendationSource, number>();
    strategy.steps.forEach((step, index) => {
      weightOf.set(step.source, Math.max(weightOf.get(step.source) ?? 0, weights[index] ?? 0));
    });
    const byBase = [...candidates.values()]
      .map((candidate) => {
        let sum = 0;
        for (const [source, signal] of candidate.signals) {
          sum += (weightOf.get(source) ?? 0) * signal;
        }
        const base = sum / totalWeight;
        const performance = Number(candidate.best?.performance_factor ?? 1);
        return { candidate, base, performance, score: base * performance };
      })
      .sort((a, b) =>
        compareRanked({ ...a.candidate, score: a.score }, { ...b.candidate, score: b.score }),
      );
    // Filters: every candidate when boosts reorder or when explaining, else page by page in
    // order until enough survive for the overfetch.
    if (strategy.boosts.length > 0 || input.explain) {
      await evaluate(byBase.map((entry) => entry.candidate.productId));
    } else {
      const wanted = maxItems * strategy.overfetch;
      for (let at = 0; at < byBase.length; at += LIST_PAGE) {
        await evaluate(byBase.slice(at, at + LIST_PAGE).map((entry) => entry.candidate.productId));
        const ok = byBase.filter(
          (entry) => evaluations.get(entry.candidate.productId)?.ok === true,
        );
        if (ok.length >= wanted) break;
      }
    }
    const eligible = byBase.flatMap((entry) => {
      const evaluation = evaluations.get(entry.candidate.productId);
      if (evaluation === undefined) return [];
      if (!evaluation.ok) {
        for (const row of entry.candidate.rows) {
          drop(entry.candidate.productId, evaluation.reason, row);
        }
        return [];
      }
      const boost = boostOf(strategy.boosts, {
        on_sale: evaluation.summary.pricing_range.is_on_sale,
        brand: evaluation.summary.brand?.id ?? null,
        category: evaluation.summary.category?.id ?? null,
      });
      // §8.11.3 a filler's raw score: 0.6 × relation score + 0.4 × closeness to the missing amount.
      let base = entry.base;
      const relation = entry.candidate.signals.get('threshold_fillers');
      const price = priceOf(evaluation.summary);
      if (priceWindow !== null && relation !== undefined && price !== null) {
        entry.candidate.signals.set(
          'threshold_fillers',
          fillerScore(relation, Math.round(price * 100), priceWindow.min),
        );
        let sum = 0;
        for (const [source, signal] of entry.candidate.signals) {
          sum += (weightOf.get(source) ?? 0) * signal;
        }
        base = sum / totalWeight;
      }
      return [
        {
          ...entry,
          base,
          summary: evaluation.summary,
          variants: evaluation.variants,
          boost,
          score: base * entry.performance * (1 + boost),
        },
      ];
    });
    eligible.sort((a, b) =>
      compareRanked({ ...a.candidate, score: a.score }, { ...b.candidate, score: b.score }),
    );

    // §8.8.5 display variants; the anchor variant's attributes come from the F13 facts port.
    const matches = new Map<string, Map<string, number>>();
    const withVariant = anchors.filter((anchor) => anchor.variantId !== null);
    if (withVariant.length > 0 && eligible.length > 0) {
      const head = eligible.slice(0, VARIANT_MATCH_CAP).map((entry) => entry.candidate.productId);
      const facts = await deps.catalogue.forProducts([
        ...withVariant.map((anchor) => anchor.productId),
        ...head,
      ]);
      const valuesOf = (variantId: string) => {
        const out = new Map<string, Set<string>>();
        const fact = facts.find((entry) => entry.variant_id === variantId);
        for (const attribute of fact?.attributes ?? []) {
          if (attribute.level === 'variant' && attribute.value_slugs.length > 0) {
            out.set(attribute.attribute_slug, new Set(attribute.value_slugs));
          }
        }
        return out;
      };
      const anchorValues = new Map(
        withVariant.map((anchor) => [anchor.productId, valuesOf(anchor.variantId as string)]),
      );
      for (const productId of head) {
        const source = candidates.get(productId)?.best?.source_product_id;
        const wanted = source === undefined ? undefined : anchorValues.get(source);
        if (wanted === undefined || wanted.size === 0) continue;
        const scores = new Map<string, number>();
        for (const fact of facts) {
          if (fact.product_id !== productId) continue;
          let score = 0;
          for (const attribute of fact.attributes) {
            const values =
              attribute.level === 'variant' ? wanted.get(attribute.attribute_slug) : undefined;
            if (values !== undefined && attribute.value_slugs.some((value) => values.has(value))) {
              score += 1;
            }
          }
          if (score > 0) scores.set(fact.variant_id, score);
        }
        matches.set(productId, scores);
      }
    }
    const available = (variantId: string) => !checkStock || stockOf.get(variantId) === true;
    const shown = eligible.flatMap((entry) => {
      const choice = chooseVariant({
        variants: entry.variants,
        relationVariants: entry.candidate.relationVariants,
        anchorMatch: matches.get(entry.candidate.productId),
        available,
        strict: filters.in_stock === 'anchor_matching_variant',
      });
      if (choice === null) {
        for (const row of entry.candidate.rows) {
          drop(entry.candidate.productId, 'out_of_stock', row);
        }
        return [];
      }
      return [
        {
          ...entry,
          choice,
          pinned: entry.candidate.pinned,
          category: entry.summary.category?.id ?? null,
          brand: entry.summary.brand?.id ?? null,
        },
      ];
    });
    const { chosen, dropped } = diversify(shown, placement.diversity, maxItems);
    for (const entry of dropped) {
      for (const row of entry.candidate.rows) drop(entry.candidate.productId, 'diversity', row);
    }

    const filteredOutList = [...filteredOut.entries()]
      .sort(([a], [b]) => byId(a, b))
      .map(([productId, entry]) => ({
        product_id: encodePublicId('prd', productId),
        reason: entry.reason,
        relation_ids: [...entry.relations].sort(byId).map((id) => encodePublicId('rel', id)),
      }));

    /** §8.9.3 render_reason: the store's label, else the F26 source, with its parameters. */
    const reasonOf = (candidate: Candidate): Item['reason'] => {
      const found =
        candidate.best === null
          ? { code: 'bestseller' as const, row: null }
          : chooseReason(candidate.rows, candidate.pinned);
      if (found === null) return null;
      const params: Record<string, string | number> = {};
      for (const [name, value] of Object.entries(found.row?.reason_params ?? {})) {
        if (typeof value === 'string' || typeof value === 'number') params[name] = value;
      }
      const anchor =
        found.row === null ? undefined : anchorSummaries.get(found.row.source_product_id);
      if (anchor !== undefined) {
        params['anchor_name'] = anchor.name;
        if (anchor.category !== null) params['anchor_type'] = anchor.category.name;
      }
      let code: RecommendationReasonCode = found.code;
      const orders = params['orders'];
      if (typeof orders === 'number') {
        const rounded = Math.floor(orders / 10) * 10;
        if (code === 'frequently_bought_together' && rounded < 20) delete params['orders'];
        else params['orders'] = rounded;
      }
      const descriptors = REASON_LABELS as Partial<
        Record<RecommendationReasonCode, MessageDescriptor>
      >;
      const labelFor = (reason: RecommendationReasonCode) => {
        const own =
          settings.reasonLabels[reason]?.[channel.locale] ??
          settings.reasonLabels[reason]?.[channel.defaultLocale];
        const ownText = own === undefined ? null : renderLabel(own, params);
        if (ownText !== null) return { label: ownText, message_key: null };
        const descriptor = descriptors[reason];
        const text = descriptor === undefined ? null : renderLabel(descriptor.source, params);
        return text === null || descriptor === undefined
          ? null
          : { label: text, message_key: descriptor.key };
      };
      let label = labelFor(code);
      // A parametric label without its values falls back to the generic one.
      if (label === null && (code === 'color_match' || code === 'compatible_with')) {
        code = 'completes_the_look';
        label = labelFor(code);
      }
      if (label === null) return null;
      return {
        code,
        label: label.label,
        message_key: label.message_key,
        ...(Object.keys(params).length === 0 ? {} : { params }),
      };
    };

    const filtersPassed = [
      'visible',
      'available_for_purchase',
      ...(filters.exclude_gift_cards ? ['exclude_gift_cards'] : []),
      ...(filters.product_kinds === null ? [] : ['product_kinds']),
      ...(filters.min_rating === null ? [] : ['min_rating']),
      ...(absolute === undefined ? [] : ['absolute_price']),
      ...(filters.price_band === null || anchorRef === null ? [] : ['price_band']),
      ...(checkStock ? [filters.in_stock] : []),
      ...(filters.exclude_in_cart ? ['exclude_in_cart'] : []),
      ...(filters.exclude_anchor_product ? ['exclude_anchor_product'] : []),
      ...(priceWindow === null ? [] : ['threshold_price']),
      ...(purchasedDays === 0 || input.purchases === null ? [] : ['purchased']),
      ...(filters.margin_floor_percent === null && !filters.require_cost ? [] : ['margin']),
    ];

    // F11.16 §8.11.3 the filler reason "Add {missing} for {reward}" and the progress bar.
    const reward = gap === null ? null : rewardOf(gap);
    const fillerReason = (): Item['reason'] => {
      if (gap === null || reward === null) return null;
      const params = {
        missing: formatMoney(decimal(gap.missing), channel.currency, { locale: channel.locale }),
        reward: reward.label,
      };
      const own =
        settings.reasonLabels['threshold_filler']?.[channel.locale] ??
        settings.reasonLabels['threshold_filler']?.[channel.defaultLocale];
      const ownText = own === undefined ? null : renderLabel(own, params);
      const descriptor = REASON_LABELS.threshold_filler;
      return {
        code: 'threshold_filler',
        label: ownText ?? renderLabel(descriptor.source, params) ?? descriptor.source,
        message_key: ownText === null ? descriptor.key : null,
        params,
      };
    };
    const money = (value: number) => ({ amount: decimal(value), currency: channel.currency });

    // F11.16 §8.9.2 upgrades: price, attribute and rating differences against the anchor.
    const upsells = chosen
      .map(({ item }) => item)
      .filter((entry) => entry.candidate.best?.relation_type === 'upsell');
    const comparisonFacts = new Map<string, CatalogueVariant[]>();
    if (upsells.length > 0) {
      const wanted = new Set<string>([
        ...upsells.map((entry) => entry.candidate.productId),
        ...upsells.flatMap((entry) => entry.candidate.best?.source_product_id ?? []),
      ]);
      for (const variant of await deps.catalogue.forProducts([...wanted])) {
        comparisonFacts.set(variant.product_id, [
          ...(comparisonFacts.get(variant.product_id) ?? []),
          variant,
        ]);
      }
    }
    const comparable = await deps.products.storefrontAttributes(
      [...comparisonFacts.values()].flat().map((variant) => variant.product_type_id),
    );
    const upsellRuleIds = [
      ...new Set(upsells.flatMap((entry) => entry.candidate.best?.rule_id ?? [])),
    ];
    const ruleKeys = new Map(
      (upsellRuleIds.length === 0
        ? []
        : await db
            .select({
              id: schema.relationRule.id,
              conditions: schema.relationRule.match_conditions,
            })
            .from(schema.relationRule)
            .where(inArray(schema.relationRule.id, upsellRuleIds))
      ).map((rule) => [rule.id, new Set(conditionAttributes(rule.conditions))]),
    );
    const comparisonOf = (
      entry: (typeof shown)[number],
      row: RelationRow,
    ): RecommendationComparison => {
      const anchorId = row.source_product_id;
      const anchor = anchorSummaries.get(anchorId);
      const anchorPrice = anchor === undefined ? null : priceOf(anchor);
      const targetPrice = priceOf(entry.summary);
      const anchorFacts = comparisonFacts.get(anchorId) ?? [];
      const ownVariant = anchorVariant.get(anchorId) ?? null;
      const anchorAverage = anchor?.rating.average ?? null;
      const targetAverage = entry.summary.rating.average;
      return {
        target_product_id: encodePublicId('prd', entry.candidate.productId),
        price_delta:
          anchorPrice === null || targetPrice === null
            ? null
            : money(Math.round(targetPrice * 100) - Math.round(anchorPrice * 100)),
        attributes: compareAttributes(
          anchorFacts.find((fact) => fact.variant_id === ownVariant) ?? anchorFacts[0],
          (comparisonFacts.get(entry.candidate.productId) ?? []).find(
            (fact) => fact.variant_id === entry.choice.variantId,
          ),
          {
            attributes: comparable,
            ruleKeys: (row.rule_id === null ? undefined : ruleKeys.get(row.rule_id)) ?? new Set(),
          },
        ),
        rating_delta:
          anchorAverage === null || targetAverage === null
            ? null
            : Math.round((Number(targetAverage) - Number(anchorAverage)) * 100) / 100,
      };
    };
    /** F11.16 §8.9.1 an add-on attaches to the cart line of the anchor it was suggested for. */
    const attachmentOf = (row: RelationRow) => {
      const anchor = anchors.find((own) => own.productId === row.source_product_id);
      return {
        anchor_product_id: encodePublicId('prd', row.source_product_id),
        anchor_variant_id:
          anchor?.variantId === null || anchor === undefined
            ? null
            : encodePublicId('var', anchor.variantId),
        anchor_line_id: anchor?.lineId ?? null,
        quantity_per_anchor_unit: row.suggested_quantity ?? 1,
        line_metadata:
          anchor?.lineId === null || anchor === undefined
            ? {}
            : { _attached_to_line_id: anchor.lineId },
      };
    };
    const present = (
      entry: (typeof shown)[number],
      decision: DiversityDecision,
      position: number,
    ): Item & { explain: Explain } => {
      const { candidate } = entry;
      const row = candidate.best;
      let top: { source: RecommendationSource; value: number } | undefined;
      for (const [source, signal] of candidate.signals) {
        const value = (weightOf.get(source) ?? 0) * signal;
        if (top === undefined || value > top.value) top = { source, value };
      }
      return {
        position,
        kind: 'product',
        product: entry.summary,
        variant_id: encodePublicId('var', entry.choice.variantId),
        relation:
          row === null
            ? null
            : {
                type: row.relation_type,
                origin: row.origin,
                relation_id: encodePublicId('rel', row.id),
              },
        reason: placement.include_reason_labels
          ? priceWindow !== null && candidate.signals.has('threshold_fillers')
            ? fillerReason()
            : reasonOf(candidate)
          : null,
        suggested_quantity: row?.suggested_quantity ?? null,
        score: round(entry.score),
        ...(top === undefined ? {} : { source: top.source }),
        ...(row?.relation_type === 'upsell' ? { comparison: comparisonOf(entry, row) } : {}),
        ...(row?.relation_type === 'add_on' ? { attachment: attachmentOf(row) } : {}),
        explain: input.explain
          ? {
              signals: Object.fromEntries(
                [...candidate.signals].map(([source, signal]) => [source, round(signal)]),
              ),
              base_score: round(entry.base),
              performance_factor: entry.performance,
              boost: round(entry.boost),
              final_score: round(entry.score),
              pinned: candidate.pinned,
              manual_rank: candidate.manualRank,
              relation_ids: candidate.rows.map((own) => encodePublicId('rel', own.id)),
              filters_passed: filtersPassed,
              diversity: decision,
              variant_choice: entry.choice.choice,
            }
          : null,
      };
    };

    const progress: RecommendationProgress | null =
      gap === null || reward === null
        ? null
        : {
            kind: gap.kind,
            source_id: gap.sourceId,
            threshold: money(gap.threshold),
            current: money(gap.current),
            missing: money(gap.missing),
            ratio: gap.threshold <= 0 ? 1 : round(Math.min(1, gap.current / gap.threshold)),
            reward_label: reward.label,
            message_key: reward.key,
          };

    // F11.15: the bundle offer cards of `promotion_offers` and the items' own offers.
    const productAnchor = placement.context_type === 'product' ? anchors[0] : undefined;
    const tools: OfferTools = {
      handlers,
      context,
      channel,
      summariesOf: (ids) => summariesOf(channel, ids, context),
      displayVariants: async (ids) => {
        const out = new Map<string, string>();
        if (ids.length === 0) return out;
        const variants = await deps.products.variantsOf(environmentId, ids);
        const all = [...variants.values()].flat();
        const stock = checkStock
          ? await deps.stock.describe(all, channel.id, undefined)
          : new Map<string, { is_available: boolean }>();
        for (const [productId, list] of variants) {
          const first = list.find((id) => !checkStock || stock.get(id)?.is_available === true);
          if (first !== undefined) out.set(productId, first);
        }
        return out;
      },
    };
    let cards: RecommendationBundleOfferCard[] = [];
    if (productAnchor !== undefined && hasStep('promotion_offers')) {
      const complements = await db
        .select({
          target: schema.productRelation.target_product_id,
          score: schema.productRelation.score,
        })
        .from(schema.productRelation)
        .where(
          sql`environment_id = ${environmentId} and status = 'active'
            and source_product_id = ${productAnchor.productId}::uuid
            and relation_type in (${sql.join(
              [...COMPLEMENT].map((type) => sql`${type}`),
              sql`, `,
            )})`,
        );
      const scores = new Map<string, number>();
      for (const row of complements) {
        scores.set(row.target, Math.max(scores.get(row.target) ?? 0, Number(row.score)));
      }
      cards = await bundleOfferCards(tools, productAnchor, scores, maxItems);
    }
    const ok = chosen.length > 0 && chosen.length >= placement.min_items;
    let itemOffers = new Map<string, RecommendationBundleOffer>();
    if (ok && productAnchor !== undefined && placement.include_bundle_offers) {
      itemOffers = await itemBundleOffers(
        tools,
        productAnchor,
        chosen.map(({ item }) => ({
          productId: item.candidate.productId,
          variantId: item.choice.variantId,
        })),
      );
    }
    const items = ok
      ? chosen.map(({ item, decision }, position) => {
          const presented = present(item, decision, position);
          const offer = itemOffers.get(item.candidate.productId);
          return offer === undefined ? presented : { ...presented, bundle_offer: offer };
        })
      : [];
    return {
      items,
      empty_reason: !ok && chosen.length < placement.min_items ? 'insufficient_candidates' : null,
      filtered_out: filteredOutList,
      steps,
      bundle_offers: cards,
      comparison: items.find((item) => item.comparison !== undefined)?.comparison ?? null,
      progress,
    };
  }

  function bodyBase(placement: ResolvedPlacement, abVariant: string | null = null) {
    return {
      placement: {
        key: placement.key,
        title: placement.title,
        subtitle: placement.subtitle,
        surface: placement.surface,
      },
      ab_variant: abVariant,
      bundle_offers: [] as RecommendationBundleOfferCard[],
      comparison: null,
      progress: null,
    };
  }

  async function respond(
    channel: StorefrontChannel,
    prepared: Prepared,
    limit: number | undefined,
    context: OperationContext,
    visitorId: string | undefined,
  ): Promise<RecommendationResponse> {
    const environmentId = environmentOf(context).id;
    const { settings, ask } = prepared;
    // §8.8.1 assign_ab: a running experiment gives the shopper one variant, always the same.
    const subjects: AssignmentSubjects = {
      visitorId,
      customerId: context.customer?.customerId,
      sessionId: context.customer?.sessionId,
    };
    const variant =
      prepared.placement.id === null
        ? undefined
        : assignVariant(prepared.placement.id, prepared.placement.experiment, subjects);
    const placement = withVariant(prepared.placement, variant);
    const base = bodyBase(placement, variant?.key ?? null);
    const answer = (body: Body, hit: boolean): RecommendationResponse => ({
      ...body,
      request_id: encodePublicId('rrq', newId()),
      cache: { hit, ttl_seconds: placement.cache_ttl_seconds },
    });
    if (
      placement.status === 'paused' ||
      (placement.channel_ids.length > 0 && !placement.channel_ids.includes(channel.id))
    ) {
      return answer({ ...base, items: [], empty_reason: 'paused' }, false);
    }
    const purchases = purchasesOf(context);
    const resolved = await anchorsOf(deps, environmentId, placement, ask, purchases);
    if (resolved === 'invalid_context') {
      return answer({ ...base, items: [], empty_reason: 'invalid_context' }, false);
    }
    if (resolved.anchors.length === 0) {
      context.cache?.private();
      return answer({ ...base, items: [], empty_reason: 'insufficient_candidates' }, false);
    }
    // BR-F11-30: a signed-in shopper's answer is never shared; a TTL of 0 turns caching off.
    const cacheable = placement.cache_ttl_seconds > 0 && context.customer === undefined;
    if (!cacheable) context.cache?.private();
    const now = Date.now();
    let key: string | undefined;
    if (cacheable) {
      key = RecommendationCache.key([
        environmentId,
        placement.key,
        placement.version,
        settings.version,
        variant?.key ?? null,
        channel.id,
        channel.locale,
        ask.product_id ?? null,
        ask.variant_id ?? null,
        (ask.lines ?? [])
          .map((line) => `${line.variant_id}*${String(line.quantity)}*${line.line_id ?? ''}`)
          .sort(),
        [...(ask.exclude_product_ids ?? [])].sort(),
        limit ?? null,
        await edgeFingerprint(
          environmentId,
          resolved.anchors.map((anchor) => anchor.productId),
        ),
        Math.floor(now / 60_000),
      ]);
      const hit = cache.get(key, now);
      if (hit !== undefined) {
        context.cache?.tag(...hit.tags).maxAge(placement.cache_ttl_seconds);
        return answer(hit.response, true);
      }
    }
    const computed = await run({
      environmentId,
      channel,
      placement,
      settings,
      anchors: resolved.anchors,
      cart: resolved.cart,
      ask,
      limit,
      explain: false,
      context,
      purchases,
    });
    const body: Body = {
      ...base,
      items: computed.items.map(
        (item) =>
          Object.fromEntries(Object.entries(item).filter(([name]) => name !== 'explain')) as Item,
      ),
      empty_reason: computed.empty_reason,
      bundle_offers: computed.bundle_offers,
      comparison: computed.comparison,
      progress: computed.progress,
    };
    if (key !== undefined) {
      context.cache?.maxAge(placement.cache_ttl_seconds);
      cache.set(key, {
        response: body,
        tags: [...(context.cache?.tags ?? [])],
        expires: now + placement.cache_ttl_seconds * 1000,
      });
    }
    return answer(body, false);
  }

  async function prepare(
    environmentId: string,
    channel: StorefrontChannel,
    key: string,
    contextValue: unknown,
  ): Promise<Prepared> {
    const settings = await loadSettings(environmentId);
    const placement = await placementOf(environmentId, key, channel.locale, settings);
    return { placement, settings, ask: parseContext(contextValue) };
  }

  const get: OperationHandler<typeof recommendationsGet> = async (input, context) => {
    const environment = environmentOf(context);
    const channel = await resolveStorefrontChannel(context, {
      channel: input.channel,
      locale: input.locale,
    });
    const prepared = await prepare(environment.id, channel, input.placement, input.context);
    return respond(channel, prepared, input.limit, context, input.visitor_id);
  };

  const getBatch: OperationHandler<typeof recommendationsGetBatch> = async (input, context) => {
    const environment = environmentOf(context);
    const channel = await resolveStorefrontChannel(context, {
      channel: input.channel,
      locale: input.locale,
    });
    const responses: {
      placement: string;
      response: RecommendationResponse | null;
      error: ErrorItem | null;
    }[] = [];
    for (const request of input.requests) {
      try {
        const prepared = await prepare(environment.id, channel, request.placement, request.context);
        responses.push({
          placement: request.placement,
          response: await respond(channel, prepared, request.limit, context, input.visitor_id),
          error: null,
        });
      } catch (error) {
        const item = error instanceof ApiError ? error.items[0] : undefined;
        if (item === undefined) throw error;
        responses.push({ placement: request.placement, response: null, error: item });
      }
    }
    return { responses };
  };

  const preview: OperationHandler<typeof placementPreview> = async (input, context) => {
    const environment = environmentOf(context);
    const channel = await resolveStorefrontChannel(context, {
      channel: input.channel_id,
      locale: input.locale,
      restriction: null,
    });
    const prepared = await prepare(environment.id, channel, input.placement, input.context);
    // `ab_variant` runs that variant of the stored experiment, whatever its status.
    let variant: PlacementExperiment['variants'][number] | undefined;
    if (input.ab_variant !== undefined) {
      variant = prepared.placement.experiment?.variants.find(
        (entry) => entry.key === input.ab_variant,
      );
      if (variant === undefined) {
        throw new ApiError({
          code: 'INVALID',
          field: 'ab_variant',
          details: { reason: 'unknown' },
        });
      }
    }
    const filters =
      input.filters === undefined
        ? undefined
        : await normalizeSelectors(
            deps,
            strict(PlacementFiltersSchema, input.filters, 'filters'),
            'filters',
          );
    // An unsaved edit (the F11.8 editor) overrides the stored placement.
    const placement: ResolvedPlacement = {
      ...withVariant(prepared.placement, variant),
      ...(input.relation_types === undefined ? {} : { relation_types: input.relation_types }),
      ...(input.strategy === undefined
        ? {}
        : { strategy: strict(PlacementStrategySchema, input.strategy, 'strategy') }),
      ...(filters === undefined ? {} : { filters }),
      ...(input.diversity === undefined
        ? {}
        : { diversity: strict(PlacementDiversitySchema, input.diversity, 'diversity') }),
      ...(input.min_items === undefined ? {} : { min_items: input.min_items }),
      ...(input.max_items === undefined ? {} : { max_items: input.max_items }),
    };
    const head = {
      ...bodyBase(placement, variant?.key ?? null),
      request_id: encodePublicId('rrq', newId()),
      cache: { hit: false, ttl_seconds: placement.cache_ttl_seconds },
    };
    const purchases = purchasesOf(context);
    const resolved = await anchorsOf(deps, environment.id, placement, prepared.ask, purchases);
    if (resolved === 'invalid_context') {
      return { ...head, items: [], empty_reason: 'invalid_context', filtered_out: [], steps: [] };
    }
    if (resolved.anchors.length === 0) {
      return {
        ...head,
        items: [],
        empty_reason: 'insufficient_candidates',
        filtered_out: [],
        steps: [],
      };
    }
    // Never cached and never shared: the preview is the admin's own answer.
    const own: OperationContext = { ...context };
    delete own.cache;
    const computed = await run({
      environmentId: environment.id,
      channel,
      placement,
      settings: prepared.settings,
      anchors: resolved.anchors,
      cart: resolved.cart,
      ask: prepared.ask,
      limit: input.limit,
      explain: input.explain,
      context: own,
      purchases,
    });
    return { ...head, ...computed };
  };

  return { get, getBatch, preview };
}
