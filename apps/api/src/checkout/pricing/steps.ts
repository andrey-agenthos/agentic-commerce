import type { NearMissHint } from '@commerce/contracts';
import type { schema } from '@commerce/db';
import type { CheckoutBundles, CheckoutVariant } from '../ports.js';

// F15 §8.1 the pluggable steps of the pricing pipeline (01 §6.3). Each step is a port onto the
// module that owns it: step 1 F12 price lists (else the F07 listing), steps 2–5 F13 discounts,
// step 5 F17 delivery quotes, step 6 F12 taxes, step 8 F13 tenders. Until a module's slice binds
// its adapter, the identity adapter below answers (91 rule 3): listing price, no discount, no
// delivery, no tax, no tender. Amounts are 4-decimal units (bigint); ids raw uuids.

export type CheckoutAddressSnapshot = schema.CheckoutAddress;

/** What every step may know about the checkout being priced. */
export type PricingContext = {
  environmentId: string;
  checkoutId: string;
  channelId: string;
  currency: string;
  decimals: number;
  customerId: string | null;
  email: string | null;
  shippingAddress: CheckoutAddressSnapshot | null;
  billingAddress: CheckoutAddressSnapshot | null;
  locale: string | null;
  /** Attached voucher codes in attach order (§5.1.1, F13 ctx `voucher_codes`). */
  promoCodes: readonly string[];
  declinedGiftRuleIds: readonly string[];
  /** Rule id → variant id (raw uuids). */
  selectedGiftVariants: Readonly<Record<string, string>>;
  metadata: Readonly<Record<string, unknown>>;
  /** §5.5 attached gift cards (raw ids) in attach order, with their last stored status. */
  giftCards: readonly { id: string; last4: string; status: 'applied' | 'inactive' }[];
  /** §5.1 `store_credit_requested(_amount)`; amount null = as much as possible. */
  storeCredit: { requested: boolean; amount: bigint | null };
  /** The selected delivery (F15.6): the F17 option id, raw method id, kind and last quote. */
  delivery: {
    optionId: string;
    methodId: string | null;
    kind: DeliveryKind;
    pickupPointId: string | null;
    quotedPrice: bigint;
    taxClassId: string | null;
    /** Click & collect: the pickup warehouse (raw id) and its address (BR-F12-43 tax address). */
    pickupWarehouseId: string | null;
    pickupAddress: CheckoutAddressSnapshot | null;
  } | null;
  now: Date;
  /**
   * F15.15 documents of F18 (draft orders, order edits): the F13 sales surface and the staff
   * discounts (F13 §8.6.4). A checkout leaves both out (`storefront`, none).
   */
  surface?: 'storefront' | 'draft_order' | 'order_edit';
  manualDiscounts?: readonly ManualDiscountInput[];
};

/** A staff discount of a draft order or an order edit (F13 §8.6.4, F18 BR-F18-21). */
export type ManualDiscountInput = {
  scope: 'line' | 'order';
  /** The document's line id (raw) for a line discount. */
  lineId: string | null;
  valueType: 'fixed' | 'percentage';
  /** Decimal text: an amount or a percentage. */
  value: string;
  reason: string;
};

export type DeliveryKind = 'shipping' | 'click_and_collect' | 'pickup_point';

/** F13 `voucher_code_states` of one evaluation, in attach order (§8.8.3). */
export type CodeStateOutput = {
  code: string;
  status: 'applied' | 'inactive' | 'invalid';
  errorCode: string | null;
  params: Record<string, string>;
  voucherCodeId: string | null;
};

export type BasePriceLine = {
  lineId: string;
  variantId: string;
  /** Aggregated quantity of the variant in the checkout (quantity tiers, §8.1 step 1). */
  quantity: number;
  listing: CheckoutVariant;
};

export type BasePrice = {
  /** Entered basis, unrounded; null when there is no price at all (`PRICE_UNAVAILABLE`). */
  amount: bigint | null;
  source: 'listing' | 'price_list';
  priceListId: string | null;
};

/** Step 1 (F12 `price.resolve` ?? F07 listing). */
export interface BasePrices {
  resolve(ctx: PricingContext, lines: readonly BasePriceLine[]): Promise<Map<string, BasePrice>>;
  /** Hash input: the price list version for the channel and customer (§8.2). */
  version(ctx: PricingContext): Promise<string>;
}

export type DiscountLine = {
  lineId: string;
  variantId: string | null;
  productId: string | null;
  quantity: number;
  /** Rounded base unit price (entered basis). */
  baseUnit: bigint;
  /** Price overrides take no catalogue promotion (BR-F15-08). */
  hasOverride: boolean;
  /** A gift line (BR-F15-05): the engine binds its gift reward to it. */
  isGift: boolean;
};

/** The choice of a `customer_choice` gift rule (raw ids). */
export type GiftChoice = { promotionRuleId: string; selected: string; variantIds: string[] };

/** A gift line the engine asks for (F13 `gift_lines`): from a promotion rule or a voucher. */
export type GiftLineWanted = {
  promotionRuleId: string | null;
  voucherId: string | null;
  /** The held redemption of a loyalty free product reward (F20 BR-F20-32). */
  loyaltyRedemptionId?: string | null;
  variantId: string;
  quantity: number;
};

/** An AppliedDiscount (F13 §8.1.3, 01 §6.3) with raw line ids and unit amounts. */
export type AppliedDiscountInput = {
  scope: 'line' | 'order' | 'shipping';
  lineId: string | null;
  source: 'promotion' | 'voucher' | 'bundle_offer' | 'loyalty' | 'manual' | 'price_list';
  sourceId: string | null;
  promotionRuleId: string | null;
  voucherCode: string | null;
  voucherCodeId: string | null;
  discountClass: 'catalogue' | 'line' | 'order' | 'shipping' | null;
  promotionType: string | null;
  name: string;
  reason: string | null;
  valueType: 'fixed' | 'percentage' | 'fixed_price';
  value: bigint;
  amount: bigint;
  /** Σ = amount for order-scope discounts (01 §6.1). */
  allocations: { lineId: string; amount: bigint }[];
  quantityAffected: number | null;
  applicationCount: number | null;
  isGiftReward: boolean;
};

/** Step 8 output: what the tenders pay (4-decimal units). */
export type TenderResult = {
  giftCardApplied: bigint;
  storeCreditApplied: bigint;
  /** Why requested store credit pays nothing (F13 `inactive_reason`); null otherwise. */
  storeCreditInactiveReason?: string | null;
  /** Per attached gift card (§5.5), in attach order; absent when no adapter prices them. */
  giftCards?: GiftCardTenderResult[];
};

export type GiftCardTenderResult = {
  giftCardId: string;
  applied: bigint;
  status: 'applied' | 'inactive';
  inactiveReason: schema.CheckoutGiftCardInactiveReason | null;
  balance: bigint;
};

/** What step 8 needs besides the total: Σ gift-card product lines (BR-F13-38). */
export type TenderFacts = { giftCardProductTotal: bigint };

export type DiscountResult = {
  /** Per line: unit price after the catalogue step (2) and line offers (3) as an amount. */
  lines: Map<string, { catalogueUnit: bigint; lineOfferAmount: bigint }>;
  /** Line-, order- and shipping-scope discounts in application order. */
  applied: AppliedDiscountInput[];
  /** The state of every attached code (F13 `voucher_code_states`); empty without codes. */
  codeStates?: CodeStateOutput[];
  /** BR-F15-05: the gift lines the checkout should have; the pipeline syncs them. */
  giftLines?: GiftLineWanted[];
  /** Opaque engine state the adapter needs again in `evaluateShipping`. */
  state?: unknown;
};

/** Steps 2–4 and the shipping part of step 5 (F13 `evaluate_items_and_order`, `evaluate_shipping`). */
export interface DiscountEngine {
  evaluate(ctx: PricingContext, lines: readonly DiscountLine[]): Promise<DiscountResult>;
  evaluateShipping(
    ctx: PricingContext,
    result: DiscountResult,
    shippingPrice: bigint,
  ): Promise<AppliedDiscountInput | null>;
  /** Hash input: F13 `config_version` (§8.2). */
  version(ctx: PricingContext): Promise<string>;
  /**
   * The gifts of the `customer_choice` rules the cart gets now (`checkout.gift_options`), with the
   * one it gets and every one it may choose. Read-only.
   */
  giftChoices?(ctx: PricingContext, lines: readonly DiscountLine[]): Promise<GiftChoice[]>;
  /**
   * F13.11 near-miss hints (F13 §8.13) of the cart, in `ctx.locale`; read-only. `shippingPrice`
   * is the selected delivery's undiscounted price (shipping promotions), null without one.
   */
  hints?(
    ctx: PricingContext,
    lines: readonly DiscountLine[],
    shippingPrice: bigint | null,
  ): Promise<NearMissHint[]>;
}

/** Step 5 output: the undiscounted price of the selection and whether it is still offered. */
export type DeliveryQuote = {
  price: bigint;
  taxClassId: string | null;
  valid: boolean;
  /** §5.4 `invalid_reason` (F17 reason code) when not valid. */
  invalidReason: string | null;
};

/** Step 5: the undiscounted price of the selected delivery method (F17). */
export interface DeliveryQuotes {
  quote(
    ctx: PricingContext,
    facts: {
      discountedSubtotal: bigint;
      weightGrams: number;
      lines: readonly { variantId: string; quantity: number }[];
    },
  ): Promise<DeliveryQuote | null>;
  version(ctx: PricingContext): Promise<string>;
}

export type TaxLineInput = {
  lineId: string;
  variantId: string | null;
  sku: string | null;
  taxClassId: string | null;
  quantity: number;
  /** Line total after steps 2–4, entered basis. */
  amount: bigint;
  undiscountedAmount: bigint;
  isShippingRequired: boolean;
};

export type TaxedAmount = {
  net: bigint;
  gross: bigint;
  tax: bigint;
  /** Percent in 4-decimal units (23 % = 230000n). */
  rate: bigint;
  undiscountedNet: bigint;
  undiscountedGross: bigint;
};

export type TaxResult = {
  status: 'not_calculated' | 'calculated' | 'estimated' | 'error';
  displayGrossPrices: boolean;
  lines: Map<string, TaxedAmount>;
  shipping: TaxedAmount;
  error: { code: string; message: string; app_id?: string } | null;
  taxExemptionId: string | null;
};

/** Step 6 (F12 `tax.calculate`, flat rates or the `checkout.calculate_taxes` app). */
export interface TaxCalculator {
  calculate(
    ctx: PricingContext,
    doc: {
      lines: readonly TaxLineInput[];
      shipping: { amount: bigint; undiscounted: bigint; taxClassId: string | null } | null;
    },
  ): Promise<TaxResult>;
  /** Hash input: F12 tax config version of the channel (§8.2). */
  version(ctx: PricingContext): Promise<string>;
}

/** Step 8 (F13 `apply_tenders`): gift cards, then store credit. */
export interface Tenders {
  apply(ctx: PricingContext, totalGross: bigint, facts?: TenderFacts): Promise<TenderResult>;
}

/** Step 1 of a bundle parent with stored choices (F11 §8.10.2; F15 build notes, BR-F15-06). */
export type BundleChoicePrices = Pick<CheckoutBundles, 'unitPrice'>;

/** F20 points at checkout (F20 §8.9, BR-F15-24): the checkout's hold as an order discount. */
export type LoyaltyDiscount = {
  /** The held `loyalty_redemption` (raw id): the discount's `source_id`. */
  redemptionId: string;
  points: number;
  /** 4-decimal units, rounded to the minor unit. */
  amount: bigint;
  /** The loyalty program's name (merchant text). */
  name: string;
};

/** A held loyalty reward as the pricing applies it (BR-F20-32). */
export type LoyaltyRewardDiscount = {
  /** The held `loyalty_redemption` (raw id): the discount's `source_id`. */
  redemptionId: string;
  /** The reward's name (merchant text). */
  name: string;
  valueType: 'fixed' | 'percentage';
  /** 4-decimal units: money, or the percentage. */
  value: bigint;
} & (
  | { kind: 'order'; /** Money off the merchandise, at most what is left of it. */ amount: bigint }
  | { kind: 'shipping' }
  | { kind: 'gift'; variantId: string }
);

export type LoyaltyRewards = {
  rewards: LoyaltyRewardDiscount[];
  /** Names of rewards that stopped applying and were released now. */
  released: string[];
};

/** What became of the points hold (F20 §8.9 requote). */
export type LoyaltyRequote = {
  /** Null when the hold was released. */
  discount: LoyaltyDiscount | null;
  /** The points held before; more than the discount's when the cap lowered them. */
  previousPoints: number;
};

/** Step 4b (F15 §8.1 loyalty pass): what F20 discounts after the F13 discounts. */
export interface LoyaltyStep {
  /** §8.2 hash input `loyalty`: the checkout's holds (ids and points); '' without one. */
  version(ctx: PricingContext): Promise<string>;
  /**
   * F20 `loyalty.checkout_requote`: the hold against the discountable subtotal (after F13, loyalty
   * excluded). Lowers the hold when the cap fell; never raises it. Null without a hold.
   */
  requote(ctx: PricingContext, discountable: bigint): Promise<LoyaltyRequote | null>;
  /**
   * BR-F20-32: the checkout's held rewards against the same subtotal, before the points. A reward
   * that no longer applies (customer, program, tier, minimum order) is released.
   */
  rewards(ctx: PricingContext, discountable: bigint): Promise<LoyaltyRewards>;
}

export type PricingSteps = {
  basePrices: BasePrices;
  /** F20 points; absent without the loyalty module (no loyalty discount). */
  loyalty?: LoyaltyStep;
  /** Absent: a parent with choices keeps its step-1 base. */
  bundles?: BundleChoicePrices;
  discounts: DiscountEngine;
  delivery: DeliveryQuotes;
  taxes: TaxCalculator;
  tenders: Tenders;
};

// ---------------------------------------------------------------------------------------------
// Identity adapters

/** Step 1 without F12: the F07 channel listing price. */
export class ListingBasePrices implements BasePrices {
  resolve(_ctx: PricingContext, lines: readonly BasePriceLine[]): Promise<Map<string, BasePrice>> {
    const out = new Map<string, BasePrice>();
    for (const line of lines) {
      out.set(line.lineId, {
        amount: line.listing.price === null ? null : unitsOf(line.listing.price),
        source: 'listing',
        priceListId: null,
      });
    }
    return Promise.resolve(out);
  }
  version(): Promise<string> {
    return Promise.resolve('listing');
  }
}

export class NoDiscounts implements DiscountEngine {
  evaluate(_ctx: PricingContext, lines: readonly DiscountLine[]): Promise<DiscountResult> {
    return Promise.resolve({
      lines: new Map(
        lines.map((line) => [line.lineId, { catalogueUnit: line.baseUnit, lineOfferAmount: 0n }]),
      ),
      applied: [],
    });
  }
  evaluateShipping(): Promise<AppliedDiscountInput | null> {
    return Promise.resolve(null);
  }
  version(): Promise<string> {
    return Promise.resolve('none');
  }
}

/** No delivery engine: the stored selection keeps its last quote. */
export class NoDelivery implements DeliveryQuotes {
  quote(ctx: PricingContext): Promise<DeliveryQuote | null> {
    return Promise.resolve(
      ctx.delivery === null
        ? null
        : {
            price: ctx.delivery.quotedPrice,
            taxClassId: ctx.delivery.taxClassId,
            valid: true,
            invalidReason: null,
          },
    );
  }
  version(): Promise<string> {
    return Promise.resolve('none');
  }
}

const untaxed = (amount: bigint, undiscounted: bigint): TaxedAmount => ({
  net: amount,
  gross: amount,
  tax: 0n,
  rate: 0n,
  undiscountedNet: undiscounted,
  undiscountedGross: undiscounted,
});

/** No tax engine: net = gross = the entered amount. */
export class NoTaxes implements TaxCalculator {
  calculate(
    _ctx: PricingContext,
    doc: Parameters<TaxCalculator['calculate']>[1],
  ): Promise<TaxResult> {
    return Promise.resolve({
      status: 'not_calculated',
      displayGrossPrices: true,
      lines: new Map(
        doc.lines.map((line) => [line.lineId, untaxed(line.amount, line.undiscountedAmount)]),
      ),
      shipping: untaxed(doc.shipping?.amount ?? 0n, doc.shipping?.undiscounted ?? 0n),
      error: null,
      taxExemptionId: null,
    });
  }
  version(): Promise<string> {
    return Promise.resolve('none');
  }
}

export class NoTenders implements Tenders {
  apply(): Promise<TenderResult> {
    return Promise.resolve({ giftCardApplied: 0n, storeCreditApplied: 0n });
  }
}

const SCALE = 10_000n;

/** numeric(19,4) text → 4-decimal units. */
export function unitsOf(value: string): bigint {
  const negative = value.startsWith('-');
  const [whole = '0', fraction = ''] = (negative ? value.slice(1) : value).split('.');
  const units = BigInt(whole) * SCALE + BigInt((fraction + '0000').slice(0, 4));
  return negative ? -units : units;
}

export function defaultPricingSteps(overrides: Partial<PricingSteps> = {}): PricingSteps {
  return {
    basePrices: overrides.basePrices ?? new ListingBasePrices(),
    discounts: overrides.discounts ?? new NoDiscounts(),
    delivery: overrides.delivery ?? new NoDelivery(),
    taxes: overrides.taxes ?? new NoTaxes(),
    tenders: overrides.tenders ?? new NoTenders(),
    ...(overrides.bundles ? { bundles: overrides.bundles } : {}),
    ...(overrides.loyalty ? { loyalty: overrides.loyalty } : {}),
  };
}
