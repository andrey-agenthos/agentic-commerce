import {
  decodePublicId,
  encodePublicId,
  type PromotionOffer,
  type RecommendationBundleOffer,
  type RecommendationBundleOfferCard,
  type StorefrontProductSummary,
} from '@commerce/contracts';
import type { OperationContext, OperationHandlers } from '../gateway/handlers.js';
import type { StorefrontChannel } from '../storefront/channel.js';
import { offersOf, simulateLines } from './commerce-links.js';
import { cents, decimal, savingsPercent } from './nudges.js';

// F11.15 §8.10.7 `pdp_bundle_offer`: the live F13 bundle offers of the anchor product, each with
// a partner per other group (an active complement of the anchor first, else the group's preview
// order; visible and in stock), priced by the F13 engine (`discount.simulate`) on exactly the
// lines "Add all" puts in the cart, so the card shows the discount checkout gives (F13.6 line
// offers: the offer's `scope = line` discounts on those lines). An offer the engine does not apply
// to them (an excluded or price-list item, a used-up budget, units another offer takes) shows no
// card. Also the `bundle_offer` of a recommended item that completes a two-group offer with the
// anchor.

/** Line offers a card shows: bundles and buy-x-get-y (quantity tiers are cart-line hints). */
const CARD_TYPES = new Set<PromotionOffer['type']>(['bundle', 'buy_x_get_y']);

export type OfferTools = {
  handlers: OperationHandlers;
  context: OperationContext;
  channel: StorefrontChannel;
  /** F07 storefront summaries of visible products (raw ids). */
  summariesOf: (ids: readonly string[]) => Promise<Map<string, StorefrontProductSummary>>;
  /** The variant to show and add of each product: the first available one (raw ids). */
  displayVariants: (ids: readonly string[]) => Promise<Map<string, string>>;
};

type Line = {
  productId: string;
  variantId: string;
  quantity: number;
  role: 'anchor' | 'partner';
  groupId: string | null;
};

/** The engine's price of the offer on these lines; null when the offer does not apply to them. */
async function priced(
  tools: OfferTools,
  offer: PromotionOffer,
  lines: Line[],
): Promise<RecommendationBundleOffer | null> {
  const simulation = await simulateLines(tools.handlers, tools.context, tools.channel, lines);
  if (simulation === null) return null;
  const mine = simulation.applied_discounts.filter(
    (entry) => entry.source_id === offer.promotion_id && entry.scope === 'line',
  );
  const off = new Map<string, number>();
  for (const entry of mine) {
    for (const allocation of entry.allocations) {
      off.set(allocation.line_id, (off.get(allocation.line_id) ?? 0) + cents(allocation.amount));
    }
  }
  const money = (value: number) => ({
    amount: decimal(value),
    currency: simulation.currency,
  });
  let itemsTotal = 0;
  let discount = 0;
  const items: RecommendationBundleOffer['items'] = [];
  for (const [index, line] of lines.entries()) {
    const result = simulation.lines.find((entry) => entry.line_id === `l${String(index + 1)}`);
    if (result === undefined) return null;
    const unit = cents(result.catalogue_unit_price);
    const lineOff = off.get(result.line_id) ?? 0;
    itemsTotal += unit * line.quantity;
    discount += lineOff;
    items.push({
      product_id: encodePublicId('prd', line.productId),
      variant_id: encodePublicId('var', line.variantId),
      quantity: line.quantity,
      role: line.role,
      group_id: line.groupId,
      unit_price: money(unit),
      discounted_unit_price: money(Math.round((unit * line.quantity - lineOff) / line.quantity)),
    });
  }
  if (discount <= 0) return null;
  return {
    promotion_id: offer.promotion_id,
    type: offer.type === 'buy_x_get_y' ? 'buy_x_get_y' : 'bundle',
    label: offer.storefront_label,
    items,
    items_total: money(itemsTotal),
    discount: money(discount),
    total: money(itemsTotal - discount),
    savings_percent: savingsPercent(discount, itemsTotal),
    ends_at: offer.ends_at,
  };
}

/**
 * §8.10.7 the `bundle_offers` cards of the anchor: per live offer, a partner for each other
 * group; `complementScore` ranks the anchor's active complements (raw product id → best score).
 */
export async function bundleOfferCards(
  tools: OfferTools,
  anchor: { productId: string; variantId: string | null },
  complementScore: ReadonlyMap<string, number>,
  limit: number,
): Promise<RecommendationBundleOfferCard[]> {
  const offers = (
    await offersOf(tools.handlers, tools.context, tools.channel, anchor.productId, anchor.variantId)
  ).filter((offer) => CARD_TYPES.has(offer.type));
  if (offers.length === 0) return [];
  const anchorVariant =
    anchor.variantId ?? (await tools.displayVariants([anchor.productId])).get(anchor.productId);
  if (anchorVariant === undefined) return [];
  const cards: RecommendationBundleOfferCard[] = [];
  for (const offer of offers) {
    if (cards.length >= limit) break;
    const own = offer.groups.find((group) => group.is_this_product);
    const others = offer.groups.filter((group) => !group.is_this_product);
    if (own === undefined || others.length === 0) continue;
    const lines: Line[] = [
      {
        productId: anchor.productId,
        variantId: anchorVariant,
        quantity: own.quantity,
        role: 'anchor',
        groupId: own.group_id,
      },
    ];
    const partners: RecommendationBundleOfferCard['partner_items'] = [];
    for (const group of others) {
      const ids = group.product_preview
        .map((entry) => decodePublicId('prd', entry.product_id))
        .filter((id): id is string => id !== undefined && id !== anchor.productId);
      const ranked = ids
        .map((id, order) => ({ id, order, score: complementScore.get(id) ?? -1 }))
        .sort((a, b) => b.score - a.score || a.order - b.order)
        .map((entry) => entry.id);
      const summaries = await tools.summariesOf(ranked);
      const variants = await tools.displayVariants(ranked.filter((id) => summaries.has(id)));
      const chosen = ranked.find(
        (id) =>
          summaries.get(id)?.availability === 'available' &&
          variants.has(id) &&
          !lines.some((line) => line.productId === id),
      );
      const summary = chosen === undefined ? undefined : summaries.get(chosen);
      const variantId = chosen === undefined ? undefined : variants.get(chosen);
      if (chosen === undefined || summary === undefined || variantId === undefined) break;
      lines.push({
        productId: chosen,
        variantId,
        quantity: group.quantity,
        role: 'partner',
        groupId: group.group_id,
      });
      partners.push({
        product: summary,
        variant_id: encodePublicId('var', variantId),
        quantity: group.quantity,
        group_id: group.group_id,
        group_label: group.label,
      });
    }
    if (partners.length !== others.length) continue;
    const price = await priced(tools, offer, lines);
    if (price !== null) cards.push({ ...price, kind: 'bundle_offer', partner_items: partners });
  }
  return cards;
}

/**
 * §8.8.1 `r.bundle_offer`: for each recommended item, the first two-group offer of the anchor
 * whose other group the item belongs to, priced on anchor + item (raw product id → offer).
 */
export async function itemBundleOffers(
  tools: OfferTools,
  anchor: { productId: string; variantId: string | null },
  items: readonly { productId: string; variantId: string }[],
): Promise<Map<string, RecommendationBundleOffer>> {
  const out = new Map<string, RecommendationBundleOffer>();
  if (items.length === 0) return out;
  const offers = (
    await offersOf(tools.handlers, tools.context, tools.channel, anchor.productId, anchor.variantId)
  ).filter((offer) => CARD_TYPES.has(offer.type) && offer.groups.length === 2);
  if (offers.length === 0) return out;
  const anchorVariant =
    anchor.variantId ?? (await tools.displayVariants([anchor.productId])).get(anchor.productId);
  if (anchorVariant === undefined) return out;
  for (const item of items) {
    const theirs = await offersOf(
      tools.handlers,
      tools.context,
      tools.channel,
      item.productId,
      item.variantId,
    );
    for (const offer of offers) {
      const own = offer.groups.find((group) => group.is_this_product);
      const other = offer.groups.find((group) => !group.is_this_product);
      const match = theirs
        .find((entry) => entry.promotion_id === offer.promotion_id)
        ?.groups.find((group) => group.is_this_product);
      if (own === undefined || other === undefined || match?.group_id !== other.group_id) continue;
      const price = await priced(tools, offer, [
        {
          productId: anchor.productId,
          variantId: anchorVariant,
          quantity: own.quantity,
          role: 'anchor',
          groupId: own.group_id,
        },
        {
          productId: item.productId,
          variantId: item.variantId,
          quantity: other.quantity,
          role: 'partner',
          groupId: other.group_id,
        },
      ]);
      if (price !== null) {
        out.set(item.productId, price);
        break;
      }
    }
  }
  return out;
}
