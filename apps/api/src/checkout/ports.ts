import {
  ApiError,
  type BundleSelection,
  type Checkout,
  type StorefrontLoyaltyReward,
} from '@commerce/contracts';
import type { Redis } from 'ioredis';
import type { CheckoutRow } from './store.js';
import { DEVELOPMENT_RECOVERY_KEY } from './recovery.js';
import type { schema } from '@commerce/db';
import type { AuditWriter } from '../audit/ports.js';
import type { OperationContext } from '../gateway/handlers.js';
import { DatabaseAuditWriter } from '../audit/writer.js';
import { LateBoundMarketingOptIn, type MarketingOptIn } from '../automations/marketing-opt-in.js';
import { DbCheckoutCustomers } from '../customers/checkout-customers.js';
import {
  EngineCheckoutDiscounts,
  F13CheckoutDiscountServices,
  CheckoutTenders,
  type CheckoutDiscountServices,
} from '../discounts/checkout-discounts.js';
import { PriceListCheckoutPrices } from '../price-lists/checkout-prices.js';
import { F10CheckoutStock } from '../inventory/checkout-stock.js';
import { DbCheckoutCatalog } from '../products/checkout-catalog.js';
import { F11CheckoutBundles } from '../merchandising/checkout-bundles.js';
import {
  F17CheckoutDelivery,
  type CheckoutDeliveryOptions,
} from '../shipping/checkout-delivery.js';
import { CheckoutTaxes } from '../taxes/checkout-taxes.js';
import type { PipelineDeps } from './pricing/pipeline.js';
import {
  defaultPricingSteps,
  type LoyaltyStep,
  type PricingContext,
  type PricingSteps,
} from './pricing/steps.js';

// Ports of the checkout module (F15). F15 reads other modules only through these: F07 variants and
// listings (`CheckoutCatalog`, implemented by F07 in `products/checkout-catalog.ts`); F14
// customers and their address book (`CheckoutCustomers`, implemented by F14 in
// `customers/checkout-customers.ts`); the pricing steps of F12/F13/F17 (`pricing/steps.ts`): F12
// binds step 1 (`price-lists/checkout-prices.ts`) and step 6 (`taxes/checkout-taxes.ts`), F13
// steps 2–4 and 8 plus code entry and redemptions (`discounts/checkout-discounts.ts`), F17 step 5
// and delivery selection (`shipping/checkout-delivery.ts`).

/** Why a variant cannot be bought in a channel (BR-F15-04). */
export type UnpurchasableReason =
  | 'deleted'
  | 'product_inactive'
  | 'not_listed'
  | 'not_published'
  | 'not_yet_available'
  /** On sale early for a loyalty tier the customer does not have (F20 BR-F20-47). */
  | 'early_access'
  | 'no_price'
  | 'not_available_for_purchase'
  | 'custom_amount_bounds_missing'
  | 'kind_not_supported';

/** One variant as checkout needs it (F07 §5.1–5.6). Ids are raw uuids; amounts numeric(19,4) text. */
export type CheckoutVariant = {
  variantId: string;
  productId: string;
  sku: string | null;
  variantName: string | null;
  productName: string;
  /** F06 `product_type.kind`. */
  productKind: 'standard' | 'gift_card' | 'bundle' | 'digital' | 'service';
  isShippingRequired: boolean;
  /** Variant, else product, else product type default; null when none is set. */
  weightGrams: string | null;
  /** Product, else product type; null = the environment default (F12). */
  taxClassId: string | null;
  minQuantity: number;
  maxQuantity: number | null;
  quantityIncrement: number;
  thumbnailAssetId: string | null;
  /** The channel listing price (entered basis) and compare-at; null when not listed. */
  price: string | null;
  compareAt: string | null;
  /**
   * F07 `is_open_amount` (gift card bought at an amount the shopper enters) and the listing's
   * `open_amount_min`/`open_amount_max`; the line's unit price is its `metadata.gift_card.amount`.
   */
  isOpenAmount: boolean;
  openAmountMin: string | null;
  openAmountMax: string | null;
  /** `variant_channel_listing.updated_at` (ISO), a price hash input (§8.2). */
  listingUpdatedAt: string | null;
  purchasable: boolean;
  reason: UnpurchasableReason | null;
  /** The tier of the early sale and its start, while the product is not on sale for everyone. */
  earlyAccess: { tierName: string; opensAt: string } | null;
};

/** F07's internal read model for F15 (F15 §2.1): variants with their listing in one channel. */
export interface CheckoutCatalog {
  variants(
    channelId: string,
    variantIds: readonly string[],
    now: Date,
    /** The buyer, for early access by loyalty tier (F20 BR-F20-47). */
    customerId: string | null,
  ): Promise<Map<string, CheckoutVariant>>;
}

/** An address of a customer's address book (F14 §5.2) as checkout copies it. Ids are raw uuids. */
/** One child of a bundle unit (F11 §8.10.1): raw ids, quantity per bundle, §8.10.4 weight. */
export type CheckoutBundleChild = {
  variantId: string;
  quantityPerBundle: number;
  componentId: string;
  choiceGroupId: string | null;
  /** Relative weight for step 5b (numeric text, > 0 unless every weight is 0). */
  allocationWeight: string;
};

/** A child variant as the checkout knows it in the channel (raw ids). */
export type CheckoutBundleVariant = { price: string | null; productId: string };

/**
 * F11's bundle composition for checkout lines (BR-F15-06, F11.14; implemented by F11 in
 * `merchandising/checkout-bundles.ts`). `variants` gives the channel price and product of child
 * variants (the `list_price` weights, `product_variants` options). `choices` are the line's
 * `bundle_choices` (public ids); a choice group without them answers BUNDLE_CHOICES_REQUIRED,
 * wrong ones BUNDLE_CHOICES_INVALID. A bundle without components answers no children.
 */
export interface CheckoutBundles {
  composition(
    context: OperationContext,
    bundle: { variantId: string; productId: string },
    variants: (
      variantIds: readonly string[],
    ) => Promise<ReadonlyMap<string, CheckoutBundleVariant | undefined>>,
    choices: readonly BundleSelection[] | null,
    /** The input path the choice errors name (`lines.0.bundle_choices`). */
    field: string,
  ): Promise<{ children: CheckoutBundleChild[]; choices: BundleSelection[] | null }>;
  /**
   * §8.10.2 unit price of a bundle line with stored choices, in `channel` (raw id): the strategy
   * over its components' listing prices (raw variant id → price) and, for `fixed_price`, `fixed`
   * (the bundle's own step-1 base) with the surcharges and deltas of the choices. Null when a
   * price is missing.
   */
  unitPrice(
    environmentId: string,
    bundle: { variantId: string; productId: string },
    input: {
      channelId: string;
      choices: readonly BundleSelection[];
      fixed: string | null;
      prices: ReadonlyMap<string, string | null>;
    },
  ): Promise<string | null>;
}

export type CheckoutAccountAddress = {
  id: string;
  first_name: string | null;
  last_name: string | null;
  company_name: string | null;
  street_address_1: string;
  street_address_2: string | null;
  city: string;
  city_area: string | null;
  postal_code: string | null;
  country: string;
  country_area: string | null;
  phone: string | null;
  vat_id: string | null;
};

/** A customer as checkout needs it (F14 §5.1, BR-F15-11). */
export type CheckoutCustomer = {
  id: string;
  status: 'active' | 'disabled' | 'deleted' | 'merged' | 'erased';
  email: string | null;
  defaultShippingAddressId: string | null;
  defaultBillingAddressId: string | null;
};

/** F14's read model for F15 (F15 §2.1 "F14 address book, customer_account_settings"). */
export interface CheckoutCustomers {
  customer(customerId: string): Promise<CheckoutCustomer | null>;
  /** One address of the customer's book; null when it is not theirs. */
  address(customerId: string, addressId: string): Promise<CheckoutAccountAddress | null>;
  /**
   * §8.8 step 7: the completed checkout's addresses into the customer's book (deduplicated by
   * hash; a kind without a default gets this one as its default). Never fails the completion: a
   * full book or an incomplete address is skipped.
   */
  saveAddresses(
    customerId: string,
    addresses: { shipping: schema.CheckoutAddress | null; billing: schema.CheckoutAddress | null },
    context: OperationContext,
  ): Promise<void>;
}

/** F10 facts of a checkout (§8.5): raw uuids; `parentLineId` marks bundle components. */
export type CheckoutStockFacts = {
  checkoutId: string;
  channelId: string;
  destination: { country: string; country_area?: string; postal_code?: string } | null;
  pickupWarehouseId: string | null;
  authenticated: boolean;
  hasEmail: boolean;
  lines: readonly {
    lineId: string;
    variantId: string;
    quantity: number;
    parentLineId?: string | null;
  }[];
};

/** F10 stock problems (`INSUFFICIENT_STOCK`, `PREORDER_LIMIT_REACHED`, `NOT_DELIVERABLE`). */
export type CheckoutStockProblem = {
  code: 'INSUFFICIENT_STOCK' | 'PREORDER_LIMIT_REACHED' | 'NOT_DELIVERABLE';
  variantId: string;
  required: number;
  available: number;
  lineIds: readonly string[];
};

/** F10 reservations of a checkout (implemented by F10 in `inventory/checkout-stock.ts`). */
export interface CheckoutStock {
  /** Idempotent re-sync with the lines; only checks when the checkout may not reserve. */
  reserve(
    facts: CheckoutStockFacts,
  ): Promise<{ problems: CheckoutStockProblem[]; expiresAt: Date | null }>;
  /** Extends live reservations by their TTL; the latest expiry, null without any. */
  refresh(checkoutId: string): Promise<Date | null>;
  release(checkoutId: string): Promise<void>;
  /** §8.12 purge: whether F10 still holds stock for the checkout (`hold_for_payment`). */
  holdsStock?(checkoutId: string): Promise<boolean>;
}

/**
 * §8.8.2 the order snapshot F15 hands to F18 (raw uuids, numeric text at 4 decimals). Lines carry
 * their final totals; F18 copies them (no re-pricing).
 */
export type CheckoutOrderSnapshot = {
  checkoutId: string;
  channelId: string;
  currency: string;
  locale: string | null;
  customerId: string | null;
  email: string | null;
  shippingAddress: schema.CheckoutAddress | null;
  billingAddress: schema.CheckoutAddress | null;
  customerNote: string | null;
  giftMessage: string | null;
  purchaseOrderNumber: string | null;
  pricesEnteredWithTax: boolean;
  lines: readonly {
    checkoutLineId: string;
    lineKind: string;
    variantId: string | null;
    productId: string | null;
    productName: string;
    variantName: string;
    /** F06 `product_type.kind` of the variant (null when the variant is gone); F13.13, F18 digital lines. */
    productKind: CheckoutVariant['productKind'] | null;
    /** The line's public metadata (line properties, e.g. the gift card recipient, F13 §8.11.5). */
    metadata: Record<string, unknown>;
    sku: string | null;
    quantity: number;
    isShippingRequired: boolean;
    parentLineId: string | null;
    undiscountedUnitPriceNet: string;
    undiscountedUnitPriceGross: string;
    unitPriceNet: string;
    unitPriceGross: string;
    totalNet: string;
    totalGross: string;
    taxRate: string;
  }[];
  delivery: {
    kind: 'shipping' | 'click_and_collect' | 'pickup_point';
    methodName: string;
    shippingMethodId: string | null;
    pickupWarehouseId: string | null;
    priceNet: string;
    priceGross: string;
    /** F17 `DeliverySnapshot`. */
    snapshot: Record<string, unknown>;
  } | null;
  totals: { totalNet: string; totalGross: string; amountDue: string };
  /** F18.2: the checkout's AppliedDiscounts (§5.3 `checkout_discount`), copied to `order_discount`. */
  discounts: readonly schema.CheckoutDiscountRow[];
  /** F13.14 store credit applied, numeric text ("0.0000" when none). */
  storeCreditApplied: string;
  /** F13.12 gift card tenders applied (Σ `checkout_gift_card.applied_amount`), numeric text. */
  giftCardApplied?: string;
  metadata: Record<string, unknown>;
};

export type CheckoutOrderRef = { id: string; number: string; token: string; status: string };

/** F18 `order.create_from_checkout` (implemented by F18 in `orders/from-checkout.ts`). */
export interface CheckoutOrders {
  /** Creates the order in the caller's transaction, allocates or holds stock, emits `order.created`. */
  create(context: OperationContext, snapshot: CheckoutOrderSnapshot): Promise<CheckoutOrderRef>;
  find(orderId: string): Promise<CheckoutOrderRef | null>;
}

/** F18 is not bound: completion fails closed. */
export class NoCheckoutOrders implements CheckoutOrders {
  create(): Promise<CheckoutOrderRef> {
    return Promise.reject(
      new ApiError({ code: 'SERVICE_UNAVAILABLE', details: { module: 'F18' } }),
    );
  }
  find(): Promise<CheckoutOrderRef | null> {
    return Promise.resolve(null);
  }
}

/** §8.8 step 5: what F16 holds for the checkout (4-decimal units). */
export type CheckoutPaymentSummary = {
  authorized: bigint;
  charged: bigint;
  pending: bigint;
  /** Offline transactions (bank transfer, cash on delivery) that allow unpaid completion. */
  offlinePending: bigint;
};

/** F16 as completion needs it (implemented by F16 in `payments/checkout-payments.ts`). */
export interface CheckoutPayments {
  summary(checkoutId: string): Promise<CheckoutPaymentSummary>;
  /** `transactions_reassign_to_order` inside the order-creation transaction. */
  reassignToOrder(checkoutId: string, orderId: string): Promise<void>;
  /** F16 `payment.release_checkout_funds` on expiry: immediate once the TTL has passed. */
  releaseFunds?(context: OperationContext, checkoutId: string): Promise<void>;
}

/** F16 not bound: no payments. */
export class NoCheckoutPayments implements CheckoutPayments {
  summary(): Promise<CheckoutPaymentSummary> {
    return Promise.resolve({ authorized: 0n, charged: 0n, pending: 0n, offlinePending: 0n });
  }
  reassignToOrder(): Promise<void> {
    return Promise.resolve();
  }
}

/** No stock checks (tests of other parts of the checkout). */
export class NoCheckoutStock implements CheckoutStock {
  reserve() {
    return Promise.resolve({ problems: [], expiresAt: null });
  }
  refresh() {
    return Promise.resolve(null);
  }
  release() {
    return Promise.resolve();
  }
}

/**
 * F18 and F16 live in other Nest modules: `CheckoutModule` binds their services at start-up
 * (`bind`); until then (and in unit tests without them) the fail-closed defaults answer.
 */
export class LateBoundCheckoutOrders implements CheckoutOrders {
  #target: CheckoutOrders = new NoCheckoutOrders();
  bind(target: CheckoutOrders) {
    this.#target = target;
  }
  create(context: OperationContext, snapshot: CheckoutOrderSnapshot) {
    return this.#target.create(context, snapshot);
  }
  find(orderId: string) {
    return this.#target.find(orderId);
  }
}

export class LateBoundCheckoutPayments implements CheckoutPayments {
  #target: CheckoutPayments = new NoCheckoutPayments();
  bind(target: CheckoutPayments) {
    this.#target = target;
  }
  summary(checkoutId: string) {
    return this.#target.summary(checkoutId);
  }
  reassignToOrder(checkoutId: string, orderId: string) {
    return this.#target.reassignToOrder(checkoutId, orderId);
  }
  async releaseFunds(context: OperationContext, checkoutId: string) {
    await this.#target.releaseFunds?.(context, checkoutId);
  }
}

/** A loyalty reward as `checkout.loyalty_quote` offers it on a checkout (F20 BR-F20-32). */
export type CheckoutLoyaltyRewardOffer = {
  reward: StorefrontLoyaltyReward;
  /** Already used on this checkout, with the chosen gift (raw variant id). */
  applied: boolean;
  selectedVariantId: string | null;
  eligible: boolean;
  reason: string | null;
  pointsMissing: number;
};

/** F20 `checkout.loyalty_quote` (F20 §8.9). */
export type CheckoutLoyaltyQuote = {
  eligible: boolean;
  /** Why not: not_member, program_inactive, channel_disabled, member_suspended, points_debt, below_minimum_order, not_enough_points; null when eligible. */
  reason: string | null;
  minPoints: number;
  maxPoints: number;
  step: number;
  /** Value of one point in the channel currency (numeric text). */
  pointValue: string;
  /** Spendable points (available − held elsewhere). */
  spendable: number;
  appliedPoints: number;
};

/**
 * F20 points at checkout (implemented by F20 in `loyalty/checkout-points.ts`): the pricing step
 * plus the hold's life (apply, remove, commit with the order, release).
 */
export interface CheckoutLoyalty extends LoyaltyStep {
  /**
   * The points the checkout would bring if it were paid now (`kinds`: product kind per variant
   * id); null when the program does not earn there.
   */
  earnPoints(
    ctx: PricingContext,
    checkout: Checkout,
    kinds: ReadonlyMap<string, CheckoutVariant['productKind']>,
  ): Promise<number | null>;
  quote(ctx: PricingContext, discountable: bigint): Promise<CheckoutLoyaltyQuote>;
  /** Holds `points` for the checkout (replaces its hold); the pipeline caps it next. */
  hold(
    context: OperationContext,
    ctx: PricingContext,
    points: number,
    expiresAt: Date | null,
  ): Promise<void>;
  /** The rewards the shopper can use on the checkout (BR-F20-32); empty without a membership. */
  rewardOffers(
    ctx: PricingContext,
    discountable: bigint,
    locale: string | undefined,
  ): Promise<CheckoutLoyaltyRewardOffer[]>;
  /** Holds a reward for the checkout; the next price calculation applies it. */
  holdReward(
    context: OperationContext,
    ctx: PricingContext,
    /** Public ids of the reward and, for a free product, the chosen variant. */
    input: { rewardId: string; variantId: string | null },
    expiresAt: Date | null,
  ): Promise<void>;
  /** Takes a reward off the checkout; false when it was not on it. */
  releaseReward(checkoutId: string, rewardId: string): Promise<boolean>;
  /** Ends the checkout's points hold; `all` its rewards too (checkout expired). */
  release(context: OperationContext, checkoutId: string, all?: boolean): Promise<void>;
  /** §8.8 step 7: the hold is spent on the order (same transaction; idempotent). */
  commit(context: OperationContext, checkoutId: string, orderId: string): Promise<void>;
}

/** Nest token under which F20 provides its `CheckoutLoyalty` (bound at start-up). */
export const CHECKOUT_LOYALTY = Symbol.for('commerce.checkout.loyalty');

/** F20 not bound: no points at checkout. */
export class NoCheckoutLoyalty implements CheckoutLoyalty {
  earnPoints() {
    return Promise.resolve(null);
  }
  version() {
    return Promise.resolve('');
  }
  requote() {
    return Promise.resolve(null);
  }
  rewards() {
    return Promise.resolve({ rewards: [], released: [] });
  }
  rewardOffers() {
    return Promise.resolve([]);
  }
  holdReward(): Promise<void> {
    return this.hold();
  }
  releaseReward() {
    return Promise.resolve(false);
  }
  quote(): Promise<CheckoutLoyaltyQuote> {
    return Promise.resolve({
      eligible: false,
      reason: 'program_inactive',
      minPoints: 0,
      maxPoints: 0,
      step: 1,
      pointValue: '0',
      spendable: 0,
      appliedPoints: 0,
    });
  }
  hold(): Promise<void> {
    return Promise.reject(
      new ApiError({ code: 'SERVICE_UNAVAILABLE', details: { module: 'F20' } }),
    );
  }
  release() {
    return Promise.resolve();
  }
  commit() {
    return Promise.resolve();
  }
}

export class LateBoundCheckoutLoyalty implements CheckoutLoyalty {
  #target: CheckoutLoyalty = new NoCheckoutLoyalty();
  bind(target: CheckoutLoyalty) {
    this.#target = target;
  }
  version(ctx: PricingContext) {
    return this.#target.version(ctx);
  }
  earnPoints(
    ctx: PricingContext,
    checkout: Checkout,
    kinds: ReadonlyMap<string, CheckoutVariant['productKind']>,
  ) {
    return this.#target.earnPoints(ctx, checkout, kinds);
  }
  requote(ctx: PricingContext, discountable: bigint) {
    return this.#target.requote(ctx, discountable);
  }
  quote(ctx: PricingContext, discountable: bigint) {
    return this.#target.quote(ctx, discountable);
  }
  hold(context: OperationContext, ctx: PricingContext, points: number, expiresAt: Date | null) {
    return this.#target.hold(context, ctx, points, expiresAt);
  }
  rewards(ctx: PricingContext, discountable: bigint) {
    return this.#target.rewards(ctx, discountable);
  }
  rewardOffers(ctx: PricingContext, discountable: bigint, locale: string | undefined) {
    return this.#target.rewardOffers(ctx, discountable, locale);
  }
  holdReward(
    context: OperationContext,
    ctx: PricingContext,
    input: { rewardId: string; variantId: string | null },
    expiresAt: Date | null,
  ) {
    return this.#target.holdReward(context, ctx, input, expiresAt);
  }
  releaseReward(checkoutId: string, rewardId: string) {
    return this.#target.releaseReward(checkoutId, rewardId);
  }
  release(context: OperationContext, checkoutId: string, all?: boolean) {
    return this.#target.release(context, checkoutId, all);
  }
  commit(context: OperationContext, checkoutId: string, orderId: string) {
    return this.#target.commit(context, checkoutId, orderId);
  }
}

export type CheckoutDependencies = {
  audit: AuditWriter;
  catalog: CheckoutCatalog;
  /** F11 bundle compositions (BR-F15-06). */
  bundles: CheckoutBundles;
  customers: CheckoutCustomers;
  /** The pricing pipeline steps (§8.1); identity adapters until F12/F13/F17 bind theirs. */
  steps: PricingSteps;
  /** F13 code entry and redemptions (§8.7, §8.8). */
  discounts: CheckoutDiscountServices;
  /** F17 delivery options, quotes and selection (§8.4); also the pipeline's step 5. */
  delivery: CheckoutDeliveryOptions;
  /** F10 stock reservations (§8.5). */
  stock: CheckoutStock;
  /** F18 order creation (§8.8 step 7). */
  orders: CheckoutOrders;
  /** F16 payment summary and reassignment (§8.8 steps 5 and 7). */
  payments: CheckoutPayments;
  /** F19 `consent.capture` for the marketing box at checkout (03 C-28). */
  marketingOptIn: MarketingOptIn;
  /** F20 points at checkout (also the pipeline's step 4b). */
  loyalty: CheckoutLoyalty;
  now: () => Date;
  /** §8.11: the platform key the per-environment recovery-token keys derive from. */
  recoveryKey: string;
};

export type CheckoutModuleOptions = Partial<Omit<CheckoutDependencies, 'steps'>> & {
  steps?: Partial<PricingSteps>;
  /** F16's view of checkouts (§9.3), bound to these dependencies at start-up (F15.9). */
  paymentBridge?: {
    bind(
      deps: CheckoutDependencies,
      pipeline: PipelineDeps,
      afterPaymentStatus?: (before: CheckoutRow, after: CheckoutRow) => Promise<void>,
    ): void;
  };
  /** Redis of the worker's job queue: the API processes `checkout.auto_complete` (§8.9). */
  jobsConnection?: Redis;
};

export function resolveCheckoutDependencies(
  options: CheckoutModuleOptions = {},
): CheckoutDependencies {
  const delivery = options.delivery ?? new F17CheckoutDelivery();
  const bundles = options.bundles ?? new F11CheckoutBundles();
  const loyalty = options.loyalty ?? new LateBoundCheckoutLoyalty();
  return {
    audit: options.audit ?? new DatabaseAuditWriter(),
    catalog: options.catalog ?? new DbCheckoutCatalog(),
    bundles,
    customers: options.customers ?? new DbCheckoutCustomers(),
    steps: defaultPricingSteps({
      basePrices: new PriceListCheckoutPrices(),
      discounts: new EngineCheckoutDiscounts(),
      taxes: new CheckoutTaxes(),
      tenders: new CheckoutTenders(),
      delivery,
      bundles,
      loyalty,
      ...options.steps,
    }),
    discounts: options.discounts ?? new F13CheckoutDiscountServices(),
    delivery,
    stock: options.stock ?? new F10CheckoutStock(),
    orders: options.orders ?? new LateBoundCheckoutOrders(),
    payments: options.payments ?? new LateBoundCheckoutPayments(),
    marketingOptIn: options.marketingOptIn ?? new LateBoundMarketingOptIn(),
    loyalty,
    now: options.now ?? (() => new Date()),
    recoveryKey:
      options.recoveryKey ?? process.env['CHECKOUT_RECOVERY_KEY'] ?? DEVELOPMENT_RECOVERY_KEY,
  };
}
