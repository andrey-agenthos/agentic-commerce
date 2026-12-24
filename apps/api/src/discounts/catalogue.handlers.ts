import {
  ApiError,
  decodePublicId,
  encodePublicId,
  resolveList,
  type ListSpec,
  type PromotionMatchedVariant,
  type PromotionOffer,
  type promotionMatchedVariants,
  type promotionOffersForProduct,
  type promotionPreviewMatches,
} from '@commerce/contracts';
import { and, db, eq, inArray, schema, sql } from '@commerce/db';
import { environmentOf, invalid } from '../attributes/support.js';
import { catalogueFacts, needsRuntimeCheck } from './facts.js';
import { evaluatePredicate, validatePredicate, type PredicateNode } from './predicate.js';
import type { OperationContext, OperationHandler } from '../gateway/handlers.js';
import { buildPage, keysetWhere, orderBy, type SortColumns } from '../lists/index.js';
import { KeyChannelAccess } from '../products/ports.js';
import { classOf, isLive } from './engine/engine.js';
import { isPublic, loadPromotions } from './engine/loader.js';
import type { PromotionConfig } from './engine/types.js';
import { instanceRewards, type InstanceUnit } from './engine/line-offers.js';
import { money, parseDecimal, sum, units } from './money.js';
import type { DiscountDependencies, ProductPreview } from './ports.js';
import { findPromotion } from './promotion.handlers.js';

// F13.4: `promotion.matched_variants` (admin) and `promotion.offers_for_product` (storefront).

const MATCH_LIST: ListSpec = { sortable: [] };
const MATCH_COLUMNS: SortColumns = {
  id: sql`(m.promotion_rule_id::text || coalesce(m.bundle_group_id::text, '') || m.variant_id::text)`,
};

/** Offers of these types are shown on product pages (§9.5). */
const OFFER_TYPES = ['bundle', 'buy_x_get_y', 'tiered'] as const;
const PREVIEWS = 6;
const PREVIEW_PAGE = 200;
const PREVIEW_SCAN_LIMIT = 20_000;

type Channel = { id: string; currency: string; decimals: number; locale: string };

async function storefrontChannel(
  context: OperationContext,
  ref: string | undefined,
  askedLocale: string | undefined,
): Promise<Channel> {
  const environment = environmentOf(context);
  const allowed = await new KeyChannelAccess().allowed(context);
  let wanted = ref;
  if (wanted === undefined) {
    const only = allowed?.size === 1 ? [...allowed][0] : undefined;
    if (only === undefined) throw new ApiError({ code: 'REQUIRED', field: 'channel' });
    wanted = encodePublicId('chn', only);
  }
  const id = decodePublicId('chn', wanted);
  const [row] = await db
    .select()
    .from(schema.channel)
    .where(
      and(
        eq(schema.channel.environment_id, environment.id),
        id === undefined ? eq(schema.channel.slug, wanted) : eq(schema.channel.id, id),
      ),
    )
    .limit(1);
  if (!row || row.status !== 'active' || (allowed && !allowed.has(row.id))) {
    throw new ApiError({ code: 'NOT_FOUND', field: 'channel' });
  }
  const [currency] = await db
    .select({ decimals: schema.currency.decimals })
    .from(schema.currency)
    .where(eq(schema.currency.code, row.currency_code))
    .limit(1);
  return {
    id: row.id,
    currency: row.currency_code,
    decimals: currency?.decimals ?? 2,
    locale: askedLocale ?? row.default_locale,
  };
}

/** The role of the product in an offer from the roles of the groups it belongs to. */
function roleOf(roles: readonly string[]): 'qualifier' | 'reward' | 'both' {
  if (roles.includes('both')) return 'both';
  if (roles.includes('qualifier') && roles.includes('reward')) return 'both';
  return roles.includes('reward') ? 'reward' : roles.includes('qualifier') ? 'qualifier' : 'both';
}

export function catalogueHandlers(deps: DiscountDependencies) {
  const matchedVariants = (async (input, context) => {
    const environment = environmentOf(context);
    const promotion = await findPromotion(environment.id, input.id, { field: 'id' });
    const resolved = resolveList(input, MATCH_LIST);
    const ruleId = input.rule_id ? decodePublicId('prr', input.rule_id) : undefined;
    const groupId = input.group_id ? decodePublicId('bgr', input.group_id) : undefined;
    if (input.rule_id && !ruleId) throw new ApiError({ code: 'NOT_FOUND', field: 'rule_id' });
    if (input.group_id && !groupId) throw new ApiError({ code: 'NOT_FOUND', field: 'group_id' });
    const cursorQuery = {
      op: 'promotion.matched_variants',
      filter: { id: promotion.id, rule_id: ruleId ?? null, group_id: groupId ?? null },
      sort: resolved.sort,
    };
    const after = resolved.after ? context.cursors.verify(resolved.after, cursorQuery) : undefined;
    const found = await db.execute<{
      id: string;
      variant_id: string;
      product_id: string;
      promotion_rule_id: string;
      bundle_group_id: string | null;
      is_excluded: boolean;
      matched_at: Date | string;
    }>(sql`
      select ${MATCH_COLUMNS['id']} as id, m.variant_id, m.product_id, m.promotion_rule_id,
             m.bundle_group_id, m.is_excluded, m.matched_at
      from promotion_rule_variant m
      where m.promotion_id = ${promotion.id}
        ${ruleId ? sql`and m.promotion_rule_id = ${ruleId}` : sql``}
        ${groupId ? sql`and m.bundle_group_id = ${groupId}` : sql``}
        ${after ? sql`and ${keysetWhere(resolved.sort, after, MATCH_COLUMNS)}` : sql``}
      order by ${orderBy(resolved.sort, MATCH_COLUMNS)}
      limit ${resolved.first + 1}`);
    const page = buildPage(found.rows, resolved, cursorQuery, context.cursors);
    const items: PromotionMatchedVariant[] = page.items.map((row) => ({
      variant_id: encodePublicId('var', row.variant_id),
      product_id: encodePublicId('prd', row.product_id),
      rule_id: encodePublicId('prr', row.promotion_rule_id),
      group_id: row.bundle_group_id ? encodePublicId('bgr', row.bundle_group_id) : null,
      is_excluded: row.is_excluded,
      matched_at: new Date(row.matched_at).toISOString(),
    }));
    let total: number | undefined;
    if (resolved.includeTotal) {
      const counted = await db.execute<{ n: string }>(
        sql`select count(*)::text as n from promotion_rule_variant m where m.promotion_id = ${promotion.id}
          ${ruleId ? sql`and m.promotion_rule_id = ${ruleId}` : sql``}
          ${groupId ? sql`and m.bundle_group_id = ${groupId}` : sql``}`,
      );
      total = Number(counted.rows[0]?.n ?? 0);
    }
    return {
      items,
      page_info: page.page_info,
      ...(total === undefined ? {} : { total_count: total }),
    };
  }) satisfies OperationHandler<typeof promotionMatchedVariants>;

  const offersForProduct = (async (input, context) => {
    const channel = await storefrontChannel(context, input.channel, input.locale);
    const productId = decodePublicId('prd', input.product_id);
    if (!productId) throw new ApiError({ code: 'NOT_FOUND', field: 'product_id' });
    const variantId = input.variant_id ? decodePublicId('var', input.variant_id) : undefined;
    if (input.variant_id && !variantId)
      throw new ApiError({ code: 'NOT_FOUND', field: 'variant_id' });
    const own = await deps.offerProducts.previews([productId], channel.id, channel.locale);
    if (!own.has(productId)) throw new ApiError({ code: 'NOT_FOUND', field: 'product_id' });
    const memberships = await db.execute<{
      promotion_id: string;
      promotion_rule_id: string;
      bundle_group_id: string | null;
    }>(sql`
      select distinct promotion_id, promotion_rule_id, bundle_group_id from promotion_rule_variant
      where product_id = ${productId}::uuid and not is_excluded
        ${variantId ? sql`and variant_id = ${variantId}::uuid` : sql``}`);
    const promotionIds = [...new Set(memberships.rows.map((row) => row.promotion_id))];
    if (promotionIds.length === 0) return { items: [] };
    const now = deps.now();
    const promotions = (
      await loadPromotions(
        and(
          inArray(schema.promotion.id, promotionIds),
          inArray(schema.promotion.type, [...OFFER_TYPES]),
        ),
        { channelId: channel.id },
      )
    )
      .filter((p) => isPublic(p) && p.show_on_storefront && isLive(p, now) && classOf(p) === 'line')
      .sort(
        (a, b) =>
          b.priority - a.priority ||
          a.created_at.getTime() - b.created_at.getTime() ||
          a.id.localeCompare(b.id),
      );
    const items: PromotionOffer[] = [];
    for (const p of promotions) {
      const offer = await offerOf(p, productId, channel, memberships.rows, own);
      if (offer) items.push(offer);
    }
    return { items };
  }) satisfies OperationHandler<typeof promotionOffersForProduct>;

  async function offerOf(
    p: PromotionConfig,
    productId: string,
    channel: Channel,
    memberships: readonly { promotion_rule_id: string; bundle_group_id: string | null }[],
    own: Map<string, ProductPreview>,
  ): Promise<PromotionOffer | null> {
    const rule = p.rules.find((entry) =>
      memberships.some((row) => row.promotion_rule_id === entry.id),
    );
    if (!rule) return null;
    const values = rule.channels[channel.id];
    if (!values) return null;
    const mine = new Set(
      memberships
        .filter((row) => row.promotion_rule_id === rule.id)
        .map((row) => row.bundle_group_id ?? ''),
    );
    const format = (amount: bigint) => ({
      amount: money(amount, channel.decimals),
      currency: channel.currency,
    });
    const previewOf = (preview: ProductPreview) => ({
      product_id: encodePublicId('prd', preview.product_id),
      name: preview.name,
      price: preview.price === null ? null : format(parseDecimal(preview.price)),
      discounted_price:
        preview.discounted_price === null ? null : format(parseDecimal(preview.discounted_price)),
      thumbnail: null,
    });
    const groups: PromotionOffer['groups'] = [];
    const roles: string[] = [];
    /** One instance of the offer: each group's units at its representative's price. */
    const instance: InstanceUnit[] = [];
    const sorted = [...rule.groups].sort(
      (a, b) => a.sort_order - b.sort_order || a.id.localeCompare(b.id),
    );
    for (const group of sorted) {
      const isThis = mine.has(group.id);
      if (isThis) roles.push(group.role);
      const members = await db.execute<{ product_id: string }>(sql`
        select product_id from promotion_rule_variant
        where bundle_group_id = ${group.id}::uuid and not is_excluded
        group by product_id order by min(matched_at), product_id limit 50`);
      const ids = members.rows.map((row) => row.product_id);
      const visible = await deps.offerProducts.previews(ids, channel.id, channel.locale);
      const ordered = [...(isThis ? [productId] : []), ...ids.filter((id) => id !== productId)]
        .map((id) => (id === productId ? own.get(id) : visible.get(id)))
        .filter((entry): entry is ProductPreview => entry !== undefined)
        .slice(0, PREVIEWS);
      const representative = ordered[0];
      const unit = units(representative?.discounted_price ?? representative?.price ?? null);
      if (unit !== null) {
        const slot = {
          key: groups.length,
          lineId: String(groups.length),
          sortIndex: groups.length,
          price: unit,
          available: group.quantity,
        };
        for (let at = 0; at < group.quantity; at += 1) {
          instance.push({ slot, group: groups.length });
        }
      }
      groups.push({
        group_id: encodePublicId('bgr', group.id),
        label: group.label,
        quantity: group.quantity,
        is_this_product: isThis,
        product_preview: ordered.map(previewOf),
      });
    }
    if (rule.groups.length === 0) {
      const preview = own.get(productId);
      groups.push({
        group_id: null,
        label: p.storefront_label ?? p.name,
        quantity: 1,
        is_this_product: true,
        product_preview: preview ? [previewOf(preview)] : [],
      });
    } else if (roles.length === 0) {
      return null;
    }
    const value = values.reward_value ?? rule.reward_value;
    let example: PromotionOffer['example'] = null;
    const priced = new Set(instance.map((entry) => entry.group));
    if (
      (p.type === 'bundle' || p.type === 'buy_x_get_y') &&
      rule.groups.length > 0 &&
      priced.size === rule.groups.length
    ) {
      // The engine's own reward of one instance (§8.5.4), so the example is what checkout gives.
      const rewards = instanceRewards([instance], {
        mode: rule.bundle_reward_mode ?? 'per_item',
        valueType: rule.reward_value_type ?? 'percentage',
        value: units(value),
        overrides: sorted.map((group) => units(group.reward_value_override)),
        roles: sorted.map((group) => group.role),
        bundlePrice: units(values.bundle_price_amount),
        decimals: channel.decimals,
      });
      const total = sum(instance.map((entry) => entry.slot.price));
      const discount = sum(rewards.units.map((entry) => entry.discount));
      example = {
        items_total: format(total),
        discount: format(discount),
        total: format(total - discount),
      };
    }
    return {
      promotion_id: encodePublicId('prm', p.id),
      type: p.type,
      storefront_label: p.storefront_label,
      reward_summary: {
        value_type: rule.reward_value_type,
        value: value ?? values.bundle_price_amount,
      },
      role_of_product: rule.groups.length === 0 ? 'both' : roleOf(roles),
      groups,
      example,
      ends_at: p.ends_at ? p.ends_at.toISOString() : null,
    };
  }

  /** Validates a catalogue predicate and returns it normalized (ids → uuids). */
  async function normalized(
    value: unknown,
    field: string,
    channels: { id: string; currency: string }[],
  ): Promise<PredicateNode> {
    const result = validatePredicate(value, { kind: 'catalogue', fieldPath: field, channels });
    if (!result.valid || result.normalized === null) {
      const first = result.errors[0];
      throw invalid(first?.path ?? field, first?.reason ?? 'invalid_predicate', {
        issues: result.errors,
      });
    }
    for (const [prefix, ids] of Object.entries(result.referenced)) {
      const missing = await deps.references.missing(prefix, ids);
      if (missing.length > 0) {
        throw invalid(field, 'unknown_ids', {
          missing_ids: missing.map((id) => encodePublicId(prefix, id)),
        });
      }
    }
    return result.normalized;
  }

  /**
   * F13.2 `promotion.preview_matches`: the products and variants an unsaved catalogue predicate
   * matches, with the evaluator and catalogue facts of materialization (so the counter and the
   * saved promotion cannot disagree). Scans at most `PREVIEW_SCAN_LIMIT` products.
   */
  const previewMatches = (async (input, context) => {
    environmentOf(context);
    let channel: { id: string; currency: string } | undefined;
    if (input.channel_id !== undefined) {
      const id = decodePublicId('chn', input.channel_id);
      const [found] = id === undefined ? [] : await deps.references.channels([id]);
      if (!found) throw new ApiError({ code: 'NOT_FOUND', field: 'channel_id' });
      channel = { id: found.id, currency: found.currency };
    }
    const channels = channel ? [channel] : [];
    const predicate = await normalized(input.predicate, 'predicate', channels);
    const exclude =
      input.exclude_predicate === undefined
        ? null
        : await normalized(input.exclude_predicate, 'exclude_predicate', channels);
    const warnings: {
      code: 'CHANNEL_REQUIRED_FOR_PRICE' | 'PREVIEW_TRUNCATED';
      scanned_products?: number;
    }[] = [];
    if (!channel && (needsRuntimeCheck(predicate) || needsRuntimeCheck(exclude))) {
      warnings.push({ code: 'CHANNEL_REQUIRED_FOR_PRICE' });
    }
    type Match = { variants: number; prices: bigint[] };
    const matched = new Map<string, Match>();
    let variantCount = 0;
    let scanned = 0;
    let after: string | null = null;
    for (;;) {
      const ids = await deps.facts.productIds(after, PREVIEW_PAGE);
      if (ids.length === 0) break;
      for (const facts of await deps.facts.forProducts(ids)) {
        const view = catalogueFacts(facts, channel);
        if (evaluatePredicate(predicate, view) !== 'true') continue;
        if (exclude && evaluatePredicate(exclude, view) === 'true') continue;
        variantCount += 1;
        const entry = matched.get(facts.product_id) ?? { variants: 0, prices: [] };
        entry.variants += 1;
        const price = channel ? facts.channels[channel.id]?.price : null;
        if (price !== null && price !== undefined) entry.prices.push(parseDecimal(price));
        matched.set(facts.product_id, entry);
      }
      scanned += ids.length;
      after = ids[ids.length - 1] ?? null;
      if (ids.length < PREVIEW_PAGE) break;
      if (scanned >= PREVIEW_SCAN_LIMIT) {
        warnings.push({ code: 'PREVIEW_TRUNCATED', scanned_products: scanned });
        break;
      }
    }
    const sampleIds = [...matched.keys()].slice(0, input.sample_size);
    const summaries = await deps.facts.summaries(sampleIds);
    const decimal = (value: bigint) => money(value, 2);
    return {
      product_count: matched.size,
      variant_count: variantCount,
      sample: sampleIds.map((id) => {
        const entry = matched.get(id) as Match;
        const summary = summaries.get(id);
        const thumb = summary?.thumbnailAssetId ?? null;
        const sorted = [...entry.prices].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
        const low = sorted[0];
        const high = sorted[sorted.length - 1];
        return {
          product_id: encodePublicId('prd', id),
          name: summary?.name ?? '',
          thumbnail: thumb === null ? null : encodePublicId('ast', thumb),
          variant_count: entry.variants,
          price_range:
            channel && low !== undefined && high !== undefined
              ? { min: decimal(low), max: decimal(high), currency: channel.currency }
              : null,
        };
      }),
      warnings,
    };
  }) satisfies OperationHandler<typeof promotionPreviewMatches>;

  return { matchedVariants, offersForProduct, previewMatches };
}
