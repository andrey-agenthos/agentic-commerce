import {
  ApiError,
  decodePublicId,
  type DeliveryOption,
  type DeliverySnapshot,
} from '@commerce/contracts';
import { db, sql } from '@commerce/db';
import type { DeliveryQuote, DeliveryQuotes, PricingContext } from '../checkout/pricing/steps.js';
import {
  deliveryOptionsService,
  type DeliveryContext,
  type DeliveryOptions,
} from './delivery-options.js';
import { resolveShippingDependencies, type ShippingDependencies } from './ports.js';
import { parseDecimal } from './money.js';

// F17's adapter of the F15 checkout (F15.6, F17 §16 contract names): `checkout.delivery_methods`
// lists through `list`, the pricing pipeline's step 5 re-quotes the selection through `quote`, and
// `checkout.delivery_method_update` / completion validate it through `validateSelection`, whose
// `snapshot` F15 stores on `checkout_delivery` and hands to F18.

export type CheckoutDeliveryFacts = {
  /** Shippable lines (raw variant ids). */
  lines: readonly { variantId: string; quantity: number }[];
  /** Subtotal after discounts, 4-decimal units. */
  subtotal: bigint;
};

/** What F15 needs from F17 besides the pipeline step. */
export interface CheckoutDeliveryOptions extends DeliveryQuotes {
  list(ctx: PricingContext, facts: CheckoutDeliveryFacts): Promise<DeliveryOptions>;
  validate(
    ctx: PricingContext,
    facts: CheckoutDeliveryFacts,
    selection: { optionId: string; pickupPointId?: string | undefined; phone?: string | undefined },
  ): Promise<{ option: DeliveryOption; snapshot: DeliverySnapshot }>;
}

const units = (value: string | null | undefined) => (value ? parseDecimal(value) : 0n);

export class F17CheckoutDelivery implements CheckoutDeliveryOptions {
  readonly #service: ReturnType<typeof deliveryOptionsService>;

  constructor(deps: ShippingDependencies = resolveShippingDependencies()) {
    this.#service = deliveryOptionsService(deps);
  }

  /** §8.4 context of a checkout: the shipping address (partial ok) as the destination. */
  contextOf(ctx: PricingContext, facts: CheckoutDeliveryFacts): DeliveryContext {
    const ship = ctx.shippingAddress;
    return {
      channelId: ctx.channelId,
      currency: ctx.currency,
      decimals: ctx.decimals,
      destination: ship
        ? {
            country: ship.country,
            country_area: ship.country_area,
            postal_code: ship.postal_code,
          }
        : null,
      lines: facts.lines,
      subtotal: facts.subtotal,
      checkoutId: ctx.checkoutId,
      locale: ctx.locale,
      now: ctx.now,
      purpose: 'checkout',
    };
  }

  list(ctx: PricingContext, facts: CheckoutDeliveryFacts): Promise<DeliveryOptions> {
    return this.#service.list(this.contextOf(ctx, facts));
  }

  validate(
    ctx: PricingContext,
    facts: CheckoutDeliveryFacts,
    selection: { optionId: string; pickupPointId?: string | undefined; phone?: string | undefined },
  ) {
    return this.#service.validateSelection(selection, this.contextOf(ctx, facts));
  }

  /**
   * Step 5: the selection now. An option that is no longer offered keeps its last price and is
   * reported invalid with F17's reason (§7.4).
   */
  async quote(
    ctx: PricingContext,
    facts: {
      discountedSubtotal: bigint;
      lines: readonly { variantId: string; quantity: number }[];
    },
  ): Promise<DeliveryQuote | null> {
    const selection = ctx.delivery;
    if (selection === null) return null;
    try {
      const option = await this.#service.quote(
        selection.optionId,
        this.contextOf(ctx, { lines: facts.lines, subtotal: facts.discountedSubtotal }),
      );
      const taxClass = option.tax_class_id ? decodePublicId('txc', option.tax_class_id) : null;
      return {
        price: units(option.price?.amount),
        taxClassId: taxClass ?? selection.taxClassId,
        valid: true,
        invalidReason: null,
      };
    } catch (error) {
      if (!(error instanceof ApiError)) throw error;
      const item = error.items[0];
      const reason = item?.details?.['reason'];
      return {
        price: selection.quotedPrice,
        taxClassId: selection.taxClassId,
        valid: false,
        invalidReason: typeof reason === 'string' ? reason : (item?.code ?? 'method_unavailable'),
      };
    }
  }

  /** Hash input (§8.2): the last change of zones, methods and their listings. */
  async version(): Promise<string> {
    const found = await db.execute<{ stamp: string }>(sql`
      select concat_ws('|',
        (select concat(max(updated_at)::text, ':', count(*)) from shipping_zone),
        (select concat(max(updated_at)::text, ':', count(*)) from shipping_method),
        (select concat(max(updated_at)::text, ':', count(*)) from shipping_method_channel_listing)
      ) as stamp`);
    return `f17:${found.rows[0]?.stamp ?? ''}`;
  }
}
