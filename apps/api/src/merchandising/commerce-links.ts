import {
  ApiError,
  decodePublicId,
  discountSimulate,
  encodePublicId,
  orderGet,
  orderList,
  promotionOffersForProduct,
  shippingFreeShippingThreshold,
  type DiscountSimulation,
  type PromotionOffer,
} from '@commerce/contracts';
import type { z } from 'zod';
import type { OperationContext, OperationHandlers } from '../gateway/handlers.js';
import { invoke } from '../gateway/invoke.js';
import type { StorefrontChannel } from '../storefront/channel.js';
import type { MerchandisingPurchases, Purchase } from './ports.js';

// F11.15 / F11.16: what the read path asks of other modules, always through their operations
// (03 C-27, 91 rule 3), never their tables. F13 `promotion.offers_for_product` (offers of a
// product) and `discount.simulate` (the engine's price of a set of lines: the bundle preview,
// which F13 has no `promotion.preview_bundle` for, and the near-miss hints of §8.13); F17
// `shipping.free_shipping_threshold`; F18 `order.list` / `order.get` (past purchases). A failing
// call answers "nothing" (fail-open): a recommendation never fails because a nudge cannot load.

const swallow = <T>(fallback: T) => {
  return (error: unknown): T => {
    if (error instanceof ApiError) return fallback;
    throw error;
  };
};

/** F13 §9.5 the live public offers of a product in the channel; [] when none or not visible. */
export function offersOf(
  handlers: OperationHandlers,
  context: OperationContext,
  channel: StorefrontChannel,
  productId: string,
  variantId: string | null,
): Promise<PromotionOffer[]> {
  return invoke(
    handlers,
    promotionOffersForProduct,
    {
      product_id: encodePublicId('prd', productId),
      ...(variantId === null ? {} : { variant_id: encodePublicId('var', variantId) }),
      channel: channel.slug,
      locale: channel.locale,
    },
    context,
  )
    .then((answer) => answer.items)
    .catch(swallow<PromotionOffer[]>([]));
}

/**
 * The F13 engine on hypothetical lines in the channel (listing prices, every live promotion, no
 * customer, no shipping): the discounts the cart would get and the near-miss hints.
 */
export function simulateLines(
  handlers: OperationHandlers,
  context: OperationContext,
  channel: StorefrontChannel,
  lines: readonly { variantId: string; quantity: number }[],
): Promise<DiscountSimulation | null> {
  if (lines.length === 0) return Promise.resolve(null);
  return invoke(
    handlers,
    discountSimulate,
    {
      channel: encodePublicId('chn', channel.id),
      lines: lines.map((line) => ({
        variant_id: encodePublicId('var', line.variantId),
        quantity: line.quantity,
      })),
      locale: channel.locale,
    },
    context,
  ).catch(swallow<DiscountSimulation | null>(null));
}

type FreeShipping = z.output<(typeof shippingFreeShippingThreshold)['output']>['free_shipping'];

/** F17 §8.12 the nearest free-shipping threshold for a subtotal after discounts. */
export function freeShippingOf(
  handlers: OperationHandlers,
  context: OperationContext,
  channel: StorefrontChannel,
  subtotal: string,
): Promise<FreeShipping> {
  return invoke(
    handlers,
    shippingFreeShippingThreshold,
    { channel: channel.slug, locale: channel.locale, subtotal },
    context,
  )
    .then((answer) => answer.free_shipping)
    .catch(swallow<FreeShipping>(null));
}

/** Orders of the customer read for `buy_again` (the newest). */
const ORDERS_READ = 10;

/** F18 orders through `order.list` (by customer, newest placed first) and `order.get`. */
export class F18MerchandisingPurchases implements MerchandisingPurchases {
  constructor(private readonly handlers: OperationHandlers) {}

  async recent(customerId: string, context: OperationContext): Promise<Purchase[]> {
    const page = await invoke(
      this.handlers,
      orderList,
      { filter: { customer_id: { eq: encodePublicId('cus', customerId) } }, first: ORDERS_READ },
      context,
    ).catch(swallow(null));
    if (page === null) return [];
    const latest = new Map<string, Date>();
    for (const summary of page.items) {
      if (summary.placed_at === null || summary.status === 'cancelled') continue;
      const order = await invoke(this.handlers, orderGet, { id: summary.id }, context).catch(
        swallow(null),
      );
      if (order === null) continue;
      const placed = new Date(summary.placed_at);
      for (const line of order.lines) {
        const productId =
          line.product_id === null ? undefined : decodePublicId('prd', line.product_id);
        if (productId === undefined) continue;
        const known = latest.get(productId);
        if (known === undefined || known < placed) latest.set(productId, placed);
      }
    }
    return [...latest.entries()]
      .map(([productId, purchasedAt]) => ({ productId, purchasedAt }))
      .sort(
        (a, b) =>
          b.purchasedAt.getTime() - a.purchasedAt.getTime() || (a.productId < b.productId ? -1 : 1),
      );
  }
}
