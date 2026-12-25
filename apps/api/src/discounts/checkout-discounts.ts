import { encodePublicId, type NearMissHint, type ValidateCodeResult } from '@commerce/contracts';
import { db, sql } from '@commerce/db';
import type { OperationContext } from '../gateway/handlers.js';
import type {
  AppliedDiscountInput,
  DiscountEngine,
  DiscountLine,
  DiscountResult,
  GiftChoice,
  PricingContext,
  TenderFacts,
  TenderResult,
  Tenders,
} from '../checkout/pricing/steps.js';
import {
  findAttachableGiftCard,
  giftCardTendersOf,
  type AttachableGiftCard,
} from './checkout-gift-cards.js';
import { loadDiscountConfig } from './engine/config.js';
import { evaluateItemsAndOrder, evaluateShipping } from './engine/engine.js';
import { presentHints } from './engine/hints.js';
import type {
  AppliedDiscount,
  DiscountConfig,
  EngineContext,
  EngineResult,
} from './engine/types.js';
import { engineContextOf } from './evaluate.handlers.js';
import { formatDecimal, parseDecimal } from './money.js';
import { resolveDiscountDependencies, type DiscountDependencies } from './ports.js';
import { redemptionHandlers } from './redemption.handlers.js';
import {
  commitDiscounts,
  releaseCheckout,
  reserveDiscounts,
  type RedeemedDiscount,
  type RedemptionTarget,
} from './redemptions.js';
import { applyStoreCreditTender } from './store-credit.js';

// F13's adapters of the F15 checkout ports (F15.5, F15.8): pipeline steps 2–5 through the pure
// engine (`evaluate_items_and_order`, `evaluate_shipping`), step 8 gift cards then store credit
// (`applyGiftCardTenders`, `applyStoreCreditTender`), promo code and gift card entry
// (`discount.validate_code`, the gift card lookup) and the redemption services (reserve at
// payment, commit at order creation with the tender debits, release on code removal).
// Gift rewards come back as `giftLines`; the pipeline keeps the gift lines in step (BR-F15-05).

const num4 = (units: bigint) => formatDecimal(units, 4);

type EngineState = { ctx: EngineContext; config: DiscountConfig; r1: EngineResult };

function appliedOf(d: AppliedDiscount): AppliedDiscountInput {
  return {
    scope: d.scope,
    lineId: d.line_id,
    source: d.source,
    sourceId: d.source_id,
    promotionRuleId: d.promotion_rule_id,
    voucherCode: d.voucher_code,
    voucherCodeId: d.voucher_code_id,
    discountClass: d.discount_class,
    promotionType: d.promotion_type,
    name: d.name,
    reason: d.reason,
    valueType: d.value_type,
    value: parseDecimal(d.value),
    amount: d.amount,
    allocations: d.allocations.map((a) => ({ lineId: a.line_id, amount: a.amount })),
    quantityAffected: d.quantity_affected,
    applicationCount: d.application_count,
    isGiftReward: d.is_gift_reward,
  };
}

const codeStatesOf = (result: EngineResult) =>
  result.voucher_code_states.map((state) => ({
    code: state.code,
    status: state.status,
    errorCode: state.error_code,
    params: state.params,
    voucherCodeId: state.voucher_code_id,
  }));

/** F15 `DiscountEngine` (§8.1 steps 2–5) over the F13 engine. */
export class EngineCheckoutDiscounts implements DiscountEngine {
  constructor(private readonly deps: DiscountDependencies = resolveDiscountDependencies()) {}

  /** The engine context of a checkout, built like a `discount.evaluate` input. */
  async contextOf(
    ctx: PricingContext,
    lines: readonly DiscountLine[],
    options: { hints?: boolean } = {},
  ): Promise<EngineContext> {
    const shipping = ctx.shippingAddress;
    const methodId = ctx.delivery?.methodId ?? null;
    return engineContextOf(
      this.deps,
      { id: ctx.environmentId },
      {
        channel: encodePublicId('chn', ctx.channelId),
        now: ctx.now.toISOString(),
        checkout_id: encodePublicId('chk', ctx.checkoutId),
        surface: ctx.surface ?? 'storefront',
        ...(ctx.locale ? { locale: ctx.locale } : {}),
        customer: {
          id: ctx.customerId === null ? null : encodePublicId('cus', ctx.customerId),
          email: ctx.email,
          is_authenticated: ctx.customerId !== null,
        },
        lines: lines.flatMap((line) =>
          line.variantId === null
            ? []
            : [
                {
                  line_id: line.lineId,
                  variant_id: encodePublicId('var', line.variantId),
                  quantity: line.quantity,
                  base_unit_price: num4(line.baseUnit),
                  price_source: line.hasOverride ? 'override' : 'listing',
                  is_gift: line.isGift,
                },
              ],
        ),
        shipping: {
          country: shipping?.country ?? null,
          country_area: shipping?.country_area ?? null,
          method_id: methodId === null ? null : encodePublicId('shm', methodId),
        },
        voucher_codes: [...ctx.promoCodes],
        loyalty_discounts: [],
        // F15.15 (F13 §8.6.4): staff discounts of a draft order or an order edit.
        manual_discounts: (ctx.manualDiscounts ?? []).map((entry) => ({
          scope: entry.scope,
          line_id: entry.lineId,
          value_type: entry.valueType,
          value: entry.value,
          reason: entry.reason,
        })),
        declined_gift_rule_ids: ctx.declinedGiftRuleIds.map((id) => encodePublicId('prr', id)),
        selected_gift_variants: Object.fromEntries(
          Object.entries(ctx.selectedGiftVariants).map(([rule, variant]) => [
            encodePublicId('prr', rule),
            encodePublicId('var', variant),
          ]),
        ),
        checkout_metadata: { ...ctx.metadata },
        trace: false,
        hints: options.hints === true,
      },
    );
  }

  async evaluate(ctx: PricingContext, lines: readonly DiscountLine[]): Promise<DiscountResult> {
    const priced = lines.filter((line) => line.variantId !== null && line.quantity > 0);
    if (priced.length === 0 && ctx.promoCodes.length === 0) {
      return { lines: new Map(), applied: [], codeStates: [] };
    }
    const engineCtx = await this.contextOf(ctx, priced);
    const config = await loadDiscountConfig(ctx.environmentId, engineCtx, {
      facts: this.deps.facts,
      gifts: this.deps.gifts,
    });
    const r1 = evaluateItemsAndOrder(engineCtx, config);
    const state: EngineState = { ctx: engineCtx, config, r1 };
    return {
      lines: new Map(
        r1.lines.map((line) => [
          line.line_id,
          { catalogueUnit: line.catalogue_unit_price, lineOfferAmount: line.line_offer_amount },
        ]),
      ),
      // A gift reward counts once its gift line exists (the pipeline adds it and runs again).
      applied: r1.applied_discounts
        .filter((d) => !d.is_gift_reward || d.line_id !== null)
        .map(appliedOf),
      codeStates: codeStatesOf(r1),
      giftLines: r1.gift_lines.map((gift) => ({
        promotionRuleId: gift.promotion_rule_id,
        voucherId: gift.source === 'voucher' ? gift.source_id : null,
        variantId: gift.variant_id,
        quantity: gift.quantity,
      })),
      state,
    };
  }

  /** Step 5. Updates `result.codeStates` too: a shipping code applies only here. */
  evaluateShipping(
    _ctx: PricingContext,
    result: DiscountResult,
    shippingPrice: bigint,
  ): Promise<AppliedDiscountInput | null> {
    const state = result.state as EngineState | undefined;
    if (!state) return Promise.resolve(null);
    const r2 = evaluateShipping(state.ctx, state.config, state.r1, num4(shippingPrice));
    result.codeStates = codeStatesOf(r2);
    return Promise.resolve(r2.shipping_discount ? appliedOf(r2.shipping_discount) : null);
  }

  /**
   * F13.11: the §8.13 near-miss hints of the cart (order and shipping promotions, attached codes)
   * at the checkout locale, filtered and capped by the discount settings. Writes nothing.
   */
  async hints(
    ctx: PricingContext,
    lines: readonly DiscountLine[],
    shippingPrice: bigint | null,
  ): Promise<NearMissHint[]> {
    const priced = lines.filter((line) => line.variantId !== null && line.quantity > 0);
    if (priced.length === 0) return [];
    const engineCtx = await this.contextOf(ctx, priced, { hints: true });
    const config = await loadDiscountConfig(ctx.environmentId, engineCtx, {
      facts: this.deps.facts,
      gifts: this.deps.gifts,
    });
    const r1 = evaluateItemsAndOrder(engineCtx, config);
    const result =
      shippingPrice === null ? r1 : evaluateShipping(engineCtx, config, r1, num4(shippingPrice));
    return presentHints(result.gaps, {
      currency: result.currency,
      decimals: result.decimals,
      locale: engineCtx.locale,
      maxGapPercent: config.settings.near_miss_max_gap_percent,
      maxHints: config.settings.near_miss_max_hints,
    });
  }

  /** F15 `checkout.gift_options`: what the shopper may choose in the gift rules the cart meets. */
  async giftChoices(ctx: PricingContext, lines: readonly DiscountLine[]): Promise<GiftChoice[]> {
    const priced = lines.filter((line) => line.variantId !== null && line.quantity > 0);
    if (priced.length === 0) return [];
    const engineCtx = await this.contextOf(ctx, priced);
    const config = await loadDiscountConfig(ctx.environmentId, engineCtx, {
      facts: this.deps.facts,
      gifts: this.deps.gifts,
    });
    return evaluateItemsAndOrder(engineCtx, config).gift_lines.flatMap((gift) =>
      gift.promotion_rule_id === null || gift.choices === undefined
        ? []
        : [
            {
              promotionRuleId: gift.promotion_rule_id,
              selected: gift.variant_id,
              variantIds: gift.choices,
            },
          ],
    );
  }

  /**
   * §8.2 hash input: the last change of promotions, vouchers and settings. Usage by other
   * checkouts is not part of it; the price TTL and the forced recalculation at completion catch it.
   */
  async version(): Promise<string> {
    const found = await db.execute<{ stamp: string }>(sql`
      select concat_ws('|',
        (select concat(max(updated_at)::text, ':', count(*)) from promotion),
        (select concat(max(updated_at)::text, ':', count(*)) from voucher),
        (select concat(max(updated_at)::text, ':', count(*)) from voucher_code),
        (select max(updated_at)::text from discount_settings)) as stamp`);
    return `f13:${found.rows[0]?.stamp ?? ''}`;
  }
}

/** F15 step 8 (§8.11.3): gift cards in attach order, then store credit on what is left. */
export class CheckoutTenders implements Tenders {
  async apply(
    ctx: PricingContext,
    totalGross: bigint,
    facts: TenderFacts = { giftCardProductTotal: 0n },
  ): Promise<TenderResult> {
    const cards = await giftCardTendersOf({
      giftCardIds: ctx.giftCards.map((card) => card.id),
      currency: ctx.currency,
      channelId: ctx.channelId,
      total: totalGross,
      giftCardProductTotal: facts.giftCardProductTotal,
      now: ctx.now,
    });
    const result: TenderResult = {
      giftCardApplied: cards.applied,
      storeCreditApplied: 0n,
      giftCards: cards.cards,
    };
    if (!ctx.storeCredit.requested) return result;
    const tender = await applyStoreCreditTender({
      customerId: ctx.customerId,
      currency: ctx.currency,
      due: totalGross - cards.applied,
      requested: ctx.storeCredit.amount,
      now: ctx.now,
    });
    return {
      ...result,
      storeCreditApplied: tender.amount,
      storeCreditInactiveReason: tender.inactive_reason,
    };
  }
}

/** The checkout facts F13's redemption services need (raw ids, 4-decimal units). */
export type CheckoutRedemptionFacts = {
  checkoutId: string;
  channelId: string;
  currency: string;
  customerId: string | null;
  email: string | null;
  /** The stored applied discounts (`checkout_discount`). */
  applied: readonly RedeemedDiscount[];
  /** The `applied` attached codes (`voucher_code_id`). */
  codeIds: readonly string[];
  now: Date;
};

const targetOf = (facts: CheckoutRedemptionFacts): RedemptionTarget => ({
  checkoutId: facts.checkoutId,
  channelId: facts.channelId,
  currency: facts.currency,
  customer:
    facts.customerId === null && facts.email === null
      ? null
      : { id: facts.customerId, email: facts.email },
  applied: facts.applied,
  codeIds: facts.codeIds,
  now: facts.now,
});

/** F15's view of F13 code entry and redemptions (§8.7, §8.8 steps 6–7). */
export interface CheckoutDiscountServices {
  /** `discount.validate_code` with the checkout's context (attempt limits included). */
  validateCode(
    context: OperationContext,
    ctx: PricingContext,
    lines: readonly DiscountLine[],
    code: string,
  ): Promise<ValidateCodeResult>;
  /** F15 `gift_card_add`: the card of a typed code that can pay for this checkout (BR-F15-36). */
  findGiftCard(
    context: OperationContext,
    ctx: PricingContext,
    code: string,
    pin: string | undefined,
  ): Promise<AttachableGiftCard>;
  /** Releases the reservations of removed codes (`discount_removed`). */
  releaseCodes(checkoutId: string, codeIds: readonly string[]): Promise<void>;
  /** §8.12 expiry: every reservation of the checkout (`checkout_expired`). */
  releaseExpired?(checkoutId: string): Promise<void>;
  /** §8.16 `reserve`, soft check (payment initialization, completion). */
  reserve(facts: CheckoutRedemptionFacts): Promise<{ reservedUntil: Date }>;
  /** §8.16 `commit_discounts` inside order creation, with the store credit debit. */
  commit(
    facts: CheckoutRedemptionFacts & {
      orderId: string;
      /** Gift card tenders (raw card ids, 4-decimal units), debited after the discounts. */
      giftCards?: readonly { giftCardId: string; amount: bigint }[];
      storeCredit: { customerId: string; amount: bigint } | null;
    },
  ): Promise<void>;
}

export class F13CheckoutDiscountServices implements CheckoutDiscountServices {
  readonly #engine: EngineCheckoutDiscounts;
  readonly #handlers: ReturnType<typeof redemptionHandlers>;

  constructor(private readonly deps: DiscountDependencies = resolveDiscountDependencies()) {
    this.#engine = new EngineCheckoutDiscounts(deps);
    this.#handlers = redemptionHandlers(deps);
  }

  async validateCode(
    context: OperationContext,
    ctx: PricingContext,
    lines: readonly DiscountLine[],
    code: string,
  ): Promise<ValidateCodeResult> {
    const engineCtx = await this.#engine.contextOf(ctx, lines);
    return this.#handlers.validateCode(
      {
        channel: encodePublicId('chn', ctx.channelId),
        checkout_id: encodePublicId('chk', ctx.checkoutId),
        surface: 'storefront',
        customer: {
          id: ctx.customerId === null ? null : encodePublicId('cus', ctx.customerId),
          email: ctx.email,
          is_authenticated: ctx.customerId !== null,
        },
        lines: engineCtx.lines.map((line) => ({
          line_id: line.line_id,
          variant_id: encodePublicId('var', line.variant_id),
          quantity: line.quantity,
          base_unit_price: line.base_unit_price,
          price_source: line.price_source,
          is_gift: false,
        })),
        shipping: {
          country: engineCtx.shipping?.country ?? null,
          country_area: engineCtx.shipping?.country_area ?? null,
          method_id: engineCtx.shipping?.method_id
            ? encodePublicId('shm', engineCtx.shipping.method_id)
            : null,
        },
        voucher_codes: [...ctx.promoCodes],
        loyalty_discounts: [],
        declined_gift_rule_ids: [],
        selected_gift_variants: {},
        checkout_metadata: { ...ctx.metadata },
        trace: false,
        hints: false,
        code,
      },
      context,
    );
  }

  findGiftCard(
    context: OperationContext,
    ctx: PricingContext,
    code: string,
    pin: string | undefined,
  ): Promise<AttachableGiftCard> {
    return findAttachableGiftCard(this.deps, context, {
      code,
      pin,
      checkoutId: ctx.checkoutId,
      channelId: ctx.channelId,
      currency: ctx.currency,
      now: ctx.now,
    });
  }

  async releaseCodes(checkoutId: string, codeIds: readonly string[]): Promise<void> {
    if (codeIds.length === 0) return;
    await releaseCheckout(checkoutId, 'discount_removed', { codeIds });
  }

  async releaseExpired(checkoutId: string): Promise<void> {
    await releaseCheckout(checkoutId, 'checkout_expired');
  }

  async reserve(facts: CheckoutRedemptionFacts): Promise<{ reservedUntil: Date }> {
    const { reserved_until } = await reserveDiscounts(targetOf(facts));
    return { reservedUntil: reserved_until };
  }

  async commit(
    facts: CheckoutRedemptionFacts & {
      orderId: string;
      giftCards?: readonly { giftCardId: string; amount: bigint }[];
      storeCredit: { customerId: string; amount: bigint } | null;
    },
  ): Promise<void> {
    await commitDiscounts({
      ...targetOf(facts),
      orderId: facts.orderId,
      giftCards: facts.giftCards ?? [],
      storeCredit: facts.storeCredit,
    });
  }
}
