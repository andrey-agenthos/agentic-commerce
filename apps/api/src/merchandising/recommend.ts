import {
  ApiError,
  COMPLEMENT_RELATION_TYPES,
  DEFAULT_PLACEMENTS,
  decodePublicId,
  encodePublicId,
  MAX_RECOMMENDATIONS,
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
  type RecommendationFilterReason,
  type RecommendationResponse,
  type RecommendationSource,
  type RelationTypeValue,
  type StorefrontProductSummary,
  type recommendationsGet,
  type recommendationsGetBatch,
} from '@commerce/contracts';
import { db, newId, schema, sql } from '@commerce/db';
import type { MessageDescriptor } from '@commerce/messages';
import type { z } from 'zod';
import { environmentOf } from '../attributes/support.js';
import type { OperationContext, OperationHandler, OperationHandlers } from '../gateway/handlers.js';
import { invoke } from '../gateway/invoke.js';
import { resolveStorefrontChannel, type StorefrontChannel } from '../storefront/channel.js';
import { assignVariant, type AssignmentSubjects } from './placement-assign.js';
import type { CatalogueVariant, MerchandisingDependencies } from './ports.js';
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
  type ReasonCode,
} from './recommend-rank.js';

// F11 §8.8 read path (slice F11.7): `recommendations.get`, `recommendations.get_batch` and the
// admin `placement.preview` with `explain`. The strategy chain (weighted blend or chain fill,
// fallback-only steps) over the relation-backed sources, blended by step weight (default the
// environment's `origin_weights`) with the evidence F11.4 and F11.6 write; filters (§8.8.3),
// diversity (§8.8.4), display variant (§8.8.5), reason codes (§8.9.3) and the response cache.
// Visibility, prices, kinds and ratings come from F07 `storefront_product.list`, stock from F10
// through `MerchandisingStock`, variant attributes from the F13 catalogue facts port; never from
// their tables. F11.8 adds the A/B variant (assignment in placement-assign.ts) and the include /
// exclude selectors (F13 catalogue predicates); bundle offers, comparison, progress and the
// non-relation sources arrive with F11.15–F11.16.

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
  cache_ttl_seconds: number;
  experiment: PlacementExperiment | null;
};

type Settings = {
  version: string;
  reasonLabels: Record<string, Record<string, string> | undefined>;
  originWeights: Record<string, number>;
  defaultTtl: number;
};

const COMPLEMENT = new Set<string>(COMPLEMENT_RELATION_TYPES);
/** §8.13: at most this many candidates per request. */
const CANDIDATE_CAP = 500;
const LIST_PAGE = 100;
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
        steps: defaults.steps.map((step) => ({ source: step.source, weight: step.weight })),
      }),
      filters: lenient(PlacementFiltersSchema, {}),
      diversity: lenient(PlacementDiversitySchema, {}),
      min_items: defaults.min_items,
      max_items: defaults.max_items,
      channel_ids: [],
      include_reason_labels: true,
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
    cache_ttl_seconds: row.cache_ttl_seconds,
    experiment: experiment?.success === true ? experiment.data : null,
  };
}

type Anchor = { productId: string; variantId: string | null; quantity: number };

/** §8.8.1 derive_anchors: the product (and its variant), or the cart lines by product. */
async function anchorsOf(
  deps: MerchandisingDependencies,
  environmentId: string,
  placement: ResolvedPlacement,
  ask: Ask,
): Promise<{ anchors: Anchor[]; cart: Set<string> } | 'invalid_context'> {
  const linesOf = async () => {
    const lines = (ask.lines ?? []).flatMap((line) => {
      const id = decodePublicId('var', line.variant_id);
      return id === undefined ? [] : [{ id, quantity: line.quantity }];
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
      else byProduct.set(productId, { productId, variantId: line.id, quantity: line.quantity });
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
    return { anchors: [{ productId, variantId, quantity: 1 }], cart };
  }
  if (placement.context_type === 'cart') {
    if ((ask.lines ?? []).length === 0) {
      throw recommendationError('INVALID_CONTEXT', 'context.lines');
    }
    const anchors = await linesOf();
    if (anchors.length === 0) return 'invalid_context';
    return { anchors, cart: new Set(anchors.map((anchor) => anchor.productId)) };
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
  best: RelationRow;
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
  skipped: 'fallback_not_needed' | 'chain_filled' | 'source_not_available' | null;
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

export function recommendHandlers(handlers: OperationHandlers, deps: MerchandisingDependencies) {
  const cache = new RecommendationCache();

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
    const maxItems = Math.min(input.limit ?? placement.max_items, MAX_RECOMMENDATIONS);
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

    // Candidate edges: active, of the placement's types, in the channel and the validity window.
    const types = placement.relation_types;
    const rows =
      types.length === 0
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
    if (placement.context_type === 'cart') {
      const alternatives = await db.execute<{ a: string; b: string }>(sql`
        select source_product_id::text as a, target_product_id::text as b from product_relation
        where environment_id = ${environmentId} and status = 'active' and relation_type = 'alternative'
          and (source_product_id in (${uuids(anchorIds)}) or target_product_id in (${uuids(anchorIds)}))`);
      suppressed = new Set(
        alternatives.rows.flatMap((row) => [`${row.a}:${row.b}`, `${row.b}:${row.a}`]),
      );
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

    const collect = (step: PlacementStrategy['steps'][number], cap: number) => {
      const stepTypes = new Set(
        step.relation_types === undefined
          ? types
          : step.relation_types.filter((type) => types.includes(type)),
      );
      const touched = new Set<string>();
      for (const anchor of anchors) {
        const own = anchorVariant.get(anchor.productId) ?? null;
        const edges = rows
          .filter(
            (row) =>
              row.source_product_id === anchor.productId &&
              stepTypes.has(row.relation_type) &&
              (row.source_variant_id === null || own === null || row.source_variant_id === own) &&
              sourceMatches(step.source, row),
          )
          .map((row) => ({ row, raw: rawScore(step.source, row) }))
          .sort(
            (a, b) =>
              Number(b.row.is_pinned) - Number(a.row.is_pinned) ||
              (a.row.sort_order ?? Number.MAX_SAFE_INTEGER) -
                (b.row.sort_order ?? Number.MAX_SAFE_INTEGER) ||
              b.raw - a.raw ||
              byId(a.row.target_product_id, b.row.target_product_id),
          )
          .slice(0, cap);
        const share = anchorWeight.get(anchor.productId) ?? 0;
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
          if (filters.exclude_anchor_product && anchorIds.has(target)) {
            drop(target, 'anchor', row);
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
      if (!RELATION_SOURCES.has(step.source)) {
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
      report(collect(step, (step.max ?? maxItems) * strategy.overfetch), null);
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
        const performance = Number(candidate.best.performance_factor);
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
      return [
        {
          ...entry,
          summary: evaluation.summary,
          variants: evaluation.variants,
          boost,
          score: entry.base * entry.performance * (1 + boost),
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
        const source = candidates.get(productId)?.best.source_product_id;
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
      const found = chooseReason(candidate.rows, candidate.pinned);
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
      let code: ReasonCode = found.code;
      const orders = params['orders'];
      if (typeof orders === 'number') {
        const rounded = Math.floor(orders / 10) * 10;
        if (code === 'frequently_bought_together' && rounded < 20) delete params['orders'];
        else params['orders'] = rounded;
      }
      const descriptors = REASON_LABELS as Partial<Record<ReasonCode, MessageDescriptor>>;
      const labelFor = (reason: ReasonCode) => {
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
    ];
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
        relation: {
          type: row.relation_type,
          origin: row.origin,
          relation_id: encodePublicId('rel', row.id),
        },
        reason: placement.include_reason_labels ? reasonOf(candidate) : null,
        suggested_quantity: row.suggested_quantity,
        score: round(entry.score),
        ...(top === undefined ? {} : { source: top.source }),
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

    if (chosen.length === 0 || chosen.length < placement.min_items) {
      return {
        items: [],
        empty_reason: chosen.length < placement.min_items ? 'insufficient_candidates' : null,
        filtered_out: filteredOutList,
        steps,
      };
    }
    return {
      items: chosen.map(({ item, decision }, position) => present(item, decision, position)),
      empty_reason: null,
      filtered_out: filteredOutList,
      steps,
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
      bundle_offers: [] as never[],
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
    const resolved = await anchorsOf(deps, environmentId, placement, ask);
    if (resolved === 'invalid_context') {
      return answer({ ...base, items: [], empty_reason: 'invalid_context' }, false);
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
        (ask.lines ?? []).map((line) => `${line.variant_id}*${String(line.quantity)}`).sort(),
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
    });
    const body: Body = {
      ...base,
      items: computed.items.map(
        (item) =>
          Object.fromEntries(Object.entries(item).filter(([name]) => name !== 'explain')) as Item,
      ),
      empty_reason: computed.empty_reason,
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
    const resolved = await anchorsOf(deps, environment.id, placement, prepared.ask);
    if (resolved === 'invalid_context') {
      return { ...head, items: [], empty_reason: 'invalid_context', filtered_out: [], steps: [] };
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
    });
    return { ...head, ...computed };
  };

  return { get, getBatch, preview };
}
