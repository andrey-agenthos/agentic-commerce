import {
  ApiError,
  COMPLEMENT_RELATION_TYPES,
  DEFAULT_PLACEMENTS,
  decodePublicId,
  encodePublicId,
  MAX_RECOMMENDATIONS,
  REASON_LABELS,
  RecommendationContextSchema,
  type RELATION_REASON_CODE_VALUES,
  recommendationError,
  storefrontProductList,
  type PlacementDefaults,
  type RecommendationSource,
  type StorefrontProductSummary,
  type recommendationsGet,
} from '@commerce/contracts';
import { db, newId, schema, sql } from '@commerce/db';
import { invoke } from '../gateway/invoke.js';
import type { OperationHandler, OperationHandlers } from '../gateway/handlers.js';
import { resolveStorefrontChannel } from '../storefront/channel.js';
import { environmentOf } from '../attributes/support.js';
import type { MerchandisingDependencies } from './ports.js';

// F11 §8.8 read path, MVP part of slice F11.7: the relation-backed sources (manual, rules,
// copurchase, coview, ai_complements, ai_similarity, relations_any) blended by step weight;
// visibility, stock and kinds through F07 `storefront_product.list` (BR-F11-26), never F07's
// tables. A/B variants, caching, diversity, display-variant choice, price bands, bundle offers
// and the non-relation sources arrive with F11.7–F11.16.

type RelationRow = schema.ProductRelationRow;
type Placement = PlacementDefaults & {
  key: string;
  title: string | null;
  subtitle: string | null;
  status: 'active' | 'paused';
  channel_ids: readonly string[];
  filters: { in_stock?: string; exclude_anchor_product?: boolean; exclude_gift_cards?: boolean };
  cache_ttl_seconds: number;
};

const COMPLEMENT = new Set<string>(COMPLEMENT_RELATION_TYPES);
const SUBSTITUTE = new Set<string>(['alternative', 'replacement']);

/** Which stored edges a source reads (§8.8.2). */
function sourceMatches(source: RecommendationSource, row: RelationRow): boolean {
  switch (source) {
    case 'manual':
      return row.origin === 'manual';
    case 'rules':
      return row.origin === 'rule';
    case 'copurchase':
      return row.origin_detail === 'copurchase';
    case 'coview':
      return row.origin_detail === 'coview';
    case 'ai_complements':
      return row.origin_detail === 'llm';
    case 'ai_similarity':
      return row.origin_detail === 'embedding_similarity';
    case 'relations_any':
      return true;
    // Sources that do not read relations arrive with F11.15–F11.16 and F11.9.
    case 'bestsellers_in_category':
    case 'bestsellers_in_complementary_categories':
    case 'buy_again':
    case 'external_app':
    case 'manual_list':
    case 'promotion_offers':
    case 'recently_viewed':
    case 'threshold_fillers':
    case 'trending':
      return false;
  }
}

/** §8.8.2 raw score of an edge for a source. */
function rawScore(source: RecommendationSource, row: RelationRow): number {
  if (source === 'manual') return 1;
  const key =
    source === 'rules'
      ? 'rule'
      : source === 'ai_complements'
        ? 'llm'
        : source === 'ai_similarity'
          ? 'embedding_similarity'
          : source;
  const own = row.origin_scores[key];
  return Math.max(0, Math.min(1, typeof own === 'number' ? own : Number(row.score)));
}

function defaultReason(row: RelationRow): string | null {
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
      return 'similar_style';
    case 'accessory':
    case 'complementary':
    case 'cross_sell':
    case 'replacement':
      return row.origin === 'manual' ? 'merchant_pick' : null;
  }
}

function parseContext(value: unknown) {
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
  const parsed = RecommendationContextSchema.safeParse(raw);
  if (!parsed.success) {
    throw new ApiError({
      code: 'INVALID',
      field: 'context',
      details: { reason: 'invalid_context' },
    });
  }
  return parsed.data;
}

export function recommendHandler(
  handlers: OperationHandlers,
  deps: MerchandisingDependencies,
): OperationHandler<typeof recommendationsGet> {
  async function placementOf(
    environmentId: string,
    key: string,
    locale: string,
  ): Promise<Placement> {
    const [row] = await db
      .select()
      .from(schema.recommendationPlacement)
      .where(sql`environment_id = ${environmentId} and key = ${key}`)
      .limit(1);
    if (!row) {
      const defaults = (DEFAULT_PLACEMENTS as Record<string, PlacementDefaults>)[key];
      if (defaults === undefined) throw recommendationError('PLACEMENT_NOT_FOUND', 'placement');
      return {
        ...defaults,
        key,
        title: null,
        subtitle: null,
        status: 'active',
        channel_ids: [],
        filters: {
          in_stock: 'any_variant',
          exclude_anchor_product: true,
          exclude_gift_cards: true,
        },
        cache_ttl_seconds: 300,
      };
    }
    const [translation] = await db
      .select()
      .from(schema.recommendationPlacementTranslation)
      .where(
        sql`recommendation_placement_id = ${row.id} and locale = ${locale} and status = 'published'`,
      )
      .limit(1);
    const strategy = row.strategy as { steps?: { source?: string; weight?: number }[] };
    return {
      key: row.key,
      title: translation?.title ?? row.title,
      subtitle: translation?.subtitle ?? row.subtitle,
      surface: row.surface,
      context_type: row.context_type,
      status: row.status,
      relation_types: row.relation_types,
      steps: (strategy.steps ?? []).flatMap((step) =>
        typeof step.source === 'string'
          ? [{ source: step.source as RecommendationSource, weight: step.weight ?? 1 }]
          : [],
      ),
      min_items: row.min_items,
      max_items: row.max_items,
      channel_ids: row.channel_ids,
      filters: row.filters,
      cache_ttl_seconds: row.cache_ttl_seconds,
    };
  }

  return async (input, context) => {
    const environment = environmentOf(context);
    const channel = await resolveStorefrontChannel(context, {
      channel: input.channel,
      locale: input.locale,
    });
    const placement = await placementOf(environment.id, input.placement, channel.locale);
    const ask = parseContext(input.context);
    const base = {
      request_id: encodePublicId('rrq', newId()),
      placement: {
        key: placement.key,
        title: placement.title,
        subtitle: placement.subtitle,
        surface: placement.surface,
      },
      ab_variant: null,
      bundle_offers: [] as never[],
      comparison: null,
      progress: null,
      cache: { hit: false, ttl_seconds: placement.cache_ttl_seconds },
    };
    const empty = (reason: 'paused' | 'insufficient_candidates' | 'invalid_context') => ({
      ...base,
      items: [],
      empty_reason: reason,
    });
    if (
      placement.status === 'paused' ||
      (placement.channel_ids.length > 0 && !placement.channel_ids.includes(channel.id))
    ) {
      return empty('paused');
    }

    // Anchors (§8.8.1 derive_anchors): the product, or the cart lines weighted by quantity.
    const anchors = new Map<string, number>();
    if (placement.context_type === 'product') {
      const id = ask.product_id === undefined ? undefined : decodePublicId('prd', ask.product_id);
      if (id === undefined) throw recommendationError('INVALID_CONTEXT', 'context.product_id');
      anchors.set(id, 1);
    } else if (placement.context_type === 'cart') {
      const lines = ask.lines ?? [];
      if (lines.length === 0) throw recommendationError('INVALID_CONTEXT', 'context.lines');
      const ids = lines.flatMap((line) => {
        const id = decodePublicId('var', line.variant_id);
        return id === undefined ? [] : [{ id, quantity: line.quantity }];
      });
      const owners = await deps.products.variantOwners(
        environment.id,
        ids.map((line) => line.id),
      );
      const total = ids.reduce((sum, line) => sum + line.quantity, 0);
      for (const line of ids) {
        const product = owners.get(line.id);
        if (product !== undefined) {
          anchors.set(product, (anchors.get(product) ?? 0) + line.quantity / total);
        }
      }
      if (anchors.size === 0) return empty('invalid_context');
    } else {
      throw recommendationError('INVALID_CONTEXT', 'placement', {
        reason: 'context_type_not_supported',
      });
    }
    const excluded = new Set<string>(
      (ask.exclude_product_ids ?? []).flatMap((ref) => decodePublicId('prd', ref) ?? []),
    );
    if (placement.filters.exclude_anchor_product !== false || placement.context_type === 'cart') {
      for (const anchor of anchors.keys()) excluded.add(anchor);
    }

    // Candidates: active edges from the anchors of the allowed types, in channel and window.
    const types = placement.relation_types;
    if (types.length === 0) return empty('insufficient_candidates');
    const rows = await db.select().from(schema.productRelation)
      .where(sql`environment_id = ${environment.id} and status = 'active'
        and source_product_id in (${sql.join(
          [...anchors.keys()].map((id) => sql`${id}::uuid`),
          sql`, `,
        )})
        and relation_type in (${sql.join(
          types.map((type) => sql`${type}`),
          sql`, `,
        )})
        and (cardinality(channel_ids) = 0 or ${channel.id}::uuid = any(channel_ids))
        and (valid_from is null or valid_from <= now())
        and (valid_until is null or valid_until > now())`);

    // BR-F11-10: in cart placements a complement edge on a pair that is also an active
    // alternative is suppressed (substitutes are never cross-sold in the cart).
    let suppressed = new Set<string>();
    if (placement.context_type === 'cart') {
      const alternatives = await db.execute<{ a: string; b: string }>(sql`
        select source_product_id::text as a, target_product_id::text as b from product_relation
        where environment_id = ${environment.id} and status = 'active' and relation_type = 'alternative'
          and (source_product_id in (${sql.join(
            [...anchors.keys()].map((id) => sql`${id}::uuid`),
            sql`, `,
          )}) or target_product_id in (${sql.join(
            [...anchors.keys()].map((id) => sql`${id}::uuid`),
            sql`, `,
          )}))`);
      suppressed = new Set(
        alternatives.rows.flatMap((row) => [`${row.a}:${row.b}`, `${row.b}:${row.a}`]),
      );
    }

    type Candidate = {
      productId: string;
      signals: Map<RecommendationSource, number>;
      best: RelationRow;
      pinned: boolean;
      manualRank: number | null;
    };
    const candidates = new Map<string, Candidate>();
    const weightOf = new Map(placement.steps.map((step) => [step.source, step.weight]));
    for (const row of rows) {
      if (excluded.has(row.target_product_id)) continue;
      if (
        COMPLEMENT.has(row.relation_type) &&
        suppressed.has(`${row.source_product_id}:${row.target_product_id}`)
      ) {
        continue;
      }
      // BR-F11-27: substitutes only where the placement allows them (already by type).
      if (SUBSTITUTE.has(row.relation_type) && !types.includes(row.relation_type)) {
        continue;
      }
      const weight = anchors.get(row.source_product_id) ?? 0;
      for (const step of placement.steps) {
        if (!sourceMatches(step.source, row)) continue;
        const candidate = candidates.get(row.target_product_id) ?? {
          productId: row.target_product_id,
          signals: new Map(),
          best: row,
          pinned: false,
          manualRank: null,
        };
        const signal = weight * rawScore(step.source, row);
        if (signal > (candidate.signals.get(step.source) ?? -1)) {
          candidate.signals.set(step.source, signal);
        }
        if (row.is_pinned) candidate.pinned = true;
        if (row.sort_order !== null) {
          candidate.manualRank =
            candidate.manualRank === null
              ? row.sort_order
              : Math.min(candidate.manualRank, row.sort_order);
        }
        if (row.origin === 'manual' && candidate.best.origin !== 'manual') candidate.best = row;
        candidates.set(row.target_product_id, candidate);
      }
    }
    const totalWeight = placement.steps.reduce((sum, step) => sum + step.weight, 0) || 1;
    const scored = [...candidates.values()].map((candidate) => {
      let sum = 0;
      for (const [source, signal] of candidate.signals) sum += (weightOf.get(source) ?? 0) * signal;
      return {
        ...candidate,
        score: (sum / totalWeight) * Number(candidate.best.performance_factor),
      };
    });
    scored.sort(
      (a, b) =>
        Number(b.pinned) - Number(a.pinned) ||
        (a.manualRank ?? Number.MAX_SAFE_INTEGER) - (b.manualRank ?? Number.MAX_SAFE_INTEGER) ||
        b.score - a.score ||
        (a.productId < b.productId ? -1 : a.productId > b.productId ? 1 : 0),
    );

    // Visibility and kind through F07, stock through F10 (BR-F11-26): ids of the channel only.
    const limit = Math.min(input.limit ?? placement.max_items, MAX_RECOMMENDATIONS);
    const wanted = scored.slice(0, 100);
    const visible = new Map<string, StorefrontProductSummary>();
    if (wanted.length > 0) {
      const page = await invoke(
        handlers,
        storefrontProductList,
        {
          channel: channel.slug,
          locale: channel.locale,
          first: 100,
          filter: {
            ids: wanted.map((candidate) => encodePublicId('prd', candidate.productId)),
            ...(placement.filters.exclude_gift_cards === false
              ? {}
              : { kinds: ['standard', 'bundle', 'digital', 'service'] }),
          },
        },
        context,
      );
      for (const product of page.items) visible.set(product.id, product);
    }
    const shown = wanted.flatMap((candidate) => {
      const product = visible.get(encodePublicId('prd', candidate.productId));
      return product === undefined ? [] : [{ candidate, product }];
    });
    // §8.8.5: the edge's variant, else the default, else the first by sort; with the stock filter
    // only an available one, and a product without one is left out.
    const variants = await deps.products.variantsOf(
      environment.id,
      shown.map(({ candidate }) => candidate.productId),
    );
    const checkStock = placement.filters.in_stock !== 'ignore';
    const stock = checkStock
      ? await deps.stock.describe([...variants.values()].flat(), channel.id, undefined)
      : undefined;
    const available = (id: string) => stock === undefined || stock.get(id)?.is_available === true;
    const items = shown
      .flatMap(({ candidate, product }) => {
        const own = candidate.best.target_variant_id;
        const variantId =
          own === null
            ? (variants.get(candidate.productId) ?? []).find(available)
            : available(own)
              ? own
              : undefined;
        return variantId === undefined ? [] : [{ candidate, product, variantId }];
      })
      .slice(0, limit);
    if (items.length < placement.min_items) return empty('insufficient_candidates');
    const [settings] = await db
      .select({ labels: schema.merchandisingSettings.reason_labels })
      .from(schema.merchandisingSettings)
      .where(sql`environment_id = ${environment.id}`)
      .limit(1);
    const labels: Record<string, Record<string, string> | undefined> = settings?.labels ?? {};
    return {
      ...base,
      items: items.map(({ candidate, product, variantId }, position) => {
        const row = candidate.best;
        const code =
          candidate.pinned && row.reason_code === null ? 'merchant_pick' : defaultReason(row);
        const descriptor =
          code === null
            ? undefined
            : (REASON_LABELS as Record<string, { key: string; source: string }>)[code];
        const own =
          code === null
            ? undefined
            : (labels[code]?.[channel.locale] ?? labels[code]?.[channel.defaultLocale]);
        return {
          position,
          kind: 'product' as const,
          product,
          variant_id: encodePublicId('var', variantId),
          relation: {
            type: row.relation_type,
            origin: row.origin,
            relation_id: encodePublicId('rel', row.id),
          },
          reason:
            code === null || (own === undefined && descriptor === undefined)
              ? null
              : {
                  code: code as (typeof RELATION_REASON_CODE_VALUES)[number],
                  label: own ?? descriptor?.source ?? '',
                  message_key: own === undefined ? (descriptor?.key ?? null) : null,
                },
          suggested_quantity: row.suggested_quantity,
          score: Math.round(candidate.score * 10000) / 10000,
        };
      }),
      empty_reason: null,
    };
  };
}
