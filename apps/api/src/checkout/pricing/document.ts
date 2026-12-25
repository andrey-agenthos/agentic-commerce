import {
  ApiError,
  decodePublicId,
  type DeliveryOption,
  type DeliverySnapshot,
} from '@commerce/contracts';
import type { schema } from '@commerce/db';
import { formatDecimal } from '../../taxes/engine/money.js';
import type { CheckoutDeliveryOptions } from '../../shipping/checkout-delivery.js';
import type { CheckoutCatalog, CheckoutVariant, UnpurchasableReason } from '../ports.js';
import { roundMinor } from './pipeline.js';
import {
  unitsOf,
  type AppliedDiscountInput,
  type CodeStateOutput,
  type DiscountResult,
  type ManualDiscountInput,
  type PricingContext,
  type PricingSteps,
  type TaxedAmount,
  type TaxResult,
} from './steps.js';

// F15.15 `pricing.calculate_document` (§9.3): steps 1–7 of the §8.1 pipeline for an order-shaped
// document of F18 (draft orders, order edits). No checkout row, nothing persisted, no F10
// reservations and no tenders: the same steps as a checkout (F12 price lists, F13 with the
// document's surface and the staff discounts, F17 delivery, F12 taxes) price it, and F18 stores
// the result in its own tables. Amounts are 4-decimal units; ids raw uuids.

const ZERO = 0n;
const sum = (values: Iterable<bigint>): bigint => {
  let total = ZERO;
  for (const value of values) total += value;
  return total;
};
const max0 = (value: bigint) => (value < ZERO ? ZERO : value);

/** One line of the document (entered basis). */
export type DocumentLine = {
  /** The caller's line id (F18 `order_line.id`), echoed in the result and the discounts. */
  lineId: string;
  /** Null when the variant was deleted: the line keeps its snapshot price below. */
  variantId: string | null;
  quantity: number;
  /** Staff price (F18 BR-F18-21), numeric text; wins over everything else. */
  priceOverride: string | null;
  /** A price still frozen for the line (F18 `draft_line_price_freeze_hours`). */
  frozenUnitPrice: string | null;
  /** The last known unit price, used when the variant has none any more. */
  snapshotUnitPrice: string | null;
  /** The stored facts of the line when the catalogue no longer knows the variant. */
  snapshot?: {
    productId: string | null;
    productName: string;
    variantName: string;
    sku: string | null;
    taxClassId: string | null;
    isShippingRequired: boolean;
  };
};

export type PricingDocument = {
  surface: 'draft_order' | 'order_edit';
  environmentId: string;
  /** The F18 order the document belongs to (stands in for the checkout id of the steps). */
  documentId: string;
  channelId: string;
  currency: string;
  decimals: number;
  customerId: string | null;
  email: string | null;
  locale: string | null;
  shippingAddress: schema.CheckoutAddress | null;
  /** Staff hand the goods over themselves (F18 BR-F18-23): nothing is shipped or asked for. */
  noShipping?: boolean;
  billingAddress: schema.CheckoutAddress | null;
  lines: readonly DocumentLine[];
  /** Attached codes in attach order. */
  voucherCodes: readonly string[];
  manualDiscounts: readonly ManualDiscountInput[];
  /** The chosen F17 option (`option_id`, raw method id) and an optional staff price for it. */
  delivery: {
    optionId: string;
    methodId: string | null;
    priceOverride: string | null;
    /** `<provider>:<external_id>` for an option that needs a pickup point (BR-F17-28). */
    pickupPointId?: string | null;
  } | null;
  /** For an option that needs a phone (BR-F17-18). */
  phone?: string | null;
  /** False: no F13 promotions, codes or staff discounts at all (F18.12 exchange orders, §8.13). */
  promotions?: boolean;
  metadata: Record<string, unknown>;
  now: Date;
};

export type DocumentLinePrices = {
  lineId: string;
  variantId: string | null;
  productId: string | null;
  productName: string | null;
  variantName: string | null;
  sku: string | null;
  productKind: CheckoutVariant['productKind'] | null;
  taxClassId: string | null;
  isShippingRequired: boolean;
  unitWeightGrams: string | null;
  /** False when the variant can no longer be sold in the channel (with the reason). */
  purchasable: boolean;
  reason: UnpurchasableReason | null;
  priceSource: 'override' | 'frozen' | 'price_list' | 'listing';
  priceListId: string | null;
  baseUnit: bigint;
  catalogueUnit: bigint;
  lineDiscount: bigint;
  orderAllocated: bigint;
  /** Line total after steps 2–4 (entered basis). */
  amount: bigint;
  undiscounted: bigint;
  taxed: TaxedAmount;
};

export type DocumentDelivery =
  | { status: 'not_required' }
  | { status: 'missing' }
  | { status: 'invalid'; reason: string }
  | {
      status: 'valid';
      option: DeliveryOption;
      snapshot: DeliverySnapshot;
      price: bigint;
      overridden: boolean;
      taxClassId: string | null;
    };

export type DocumentResult = {
  lines: DocumentLinePrices[];
  discounts: AppliedDiscountInput[];
  codeStates: CodeStateOutput[];
  delivery: DocumentDelivery;
  tax: Pick<TaxResult, 'status' | 'error' | 'displayGrossPrices'>;
  totals: {
    requiresShipping: boolean;
    linesCount: number;
    itemsQuantity: number;
    weightGrams: number;
    subtotalNet: bigint;
    subtotalGross: bigint;
    subtotalUndiscountedNet: bigint;
    subtotalUndiscountedGross: bigint;
    lineDiscount: bigint;
    orderDiscount: bigint;
    shippingDiscount: bigint;
    shipping: TaxedAmount;
    totalNet: bigint;
    totalGross: bigint;
    taxTotal: bigint;
  };
};

export type DocumentDeps = {
  catalog: CheckoutCatalog;
  steps: PricingSteps;
  delivery: CheckoutDeliveryOptions;
};

/** The pricing context of a document; `delivery` is the stored choice (its price comes later). */
export function documentContext(doc: PricingDocument): PricingContext {
  return {
    environmentId: doc.environmentId,
    checkoutId: doc.documentId,
    channelId: doc.channelId,
    currency: doc.currency,
    decimals: doc.decimals,
    customerId: doc.customerId,
    email: doc.email,
    shippingAddress: doc.shippingAddress,
    billingAddress: doc.billingAddress,
    locale: doc.locale,
    promoCodes: doc.voucherCodes,
    declinedGiftRuleIds: [],
    selectedGiftVariants: {},
    metadata: doc.metadata,
    storeCredit: { requested: false, amount: null },
    giftCards: [],
    delivery: doc.delivery
      ? {
          optionId: doc.delivery.optionId,
          methodId: doc.delivery.methodId,
          kind: 'shipping',
          pickupPointId: null,
          quotedPrice: ZERO,
          taxClassId: null,
          pickupWarehouseId: null,
          pickupAddress: null,
        }
      : null,
    now: doc.now,
    surface: doc.surface,
    manualDiscounts: doc.manualDiscounts,
  };
}

/** The shippable lines of a document as F17 wants them. */
export const shippableLines = (lines: readonly DocumentLinePrices[], doc: PricingDocument) =>
  lines.flatMap((line) => {
    const quantity = doc.lines.find((entry) => entry.lineId === line.lineId)?.quantity ?? 0;
    return line.variantId && line.isShippingRequired && quantity > 0
      ? [{ variantId: line.variantId, quantity }]
      : [];
  });

/** §9.3 `pricing.calculate_document`: steps 1–7 of §8.1 for an F18 document. */
export async function calculateDocument(
  deps: DocumentDeps,
  doc: PricingDocument,
): Promise<DocumentResult> {
  const { decimals, now } = doc;
  const ctx = documentContext(doc);
  const steps = deps.steps;
  const variantIds = [
    ...new Set(doc.lines.flatMap((line) => (line.variantId ? [line.variantId] : []))),
  ];
  const variants = await deps.catalog.variants(doc.channelId, variantIds, now, doc.customerId);

  // ---- Step 1: base unit prices (override, frozen price, F12 price list / F07 listing).
  const quantityOfVariant = new Map<string, number>();
  for (const line of doc.lines) {
    if (line.variantId) {
      quantityOfVariant.set(
        line.variantId,
        (quantityOfVariant.get(line.variantId) ?? 0) + line.quantity,
      );
    }
  }
  const priceable = doc.lines.flatMap((line) => {
    const listing = line.variantId ? variants.get(line.variantId) : undefined;
    return line.priceOverride === null && line.frozenUnitPrice === null && line.variantId && listing
      ? [
          {
            lineId: line.lineId,
            variantId: line.variantId,
            quantity: quantityOfVariant.get(line.variantId) ?? line.quantity,
            listing,
          },
        ]
      : [];
  });
  const bases = await steps.basePrices.resolve(ctx, priceable);
  const priced: DocumentLinePrices[] = doc.lines.map((line) => {
    const variant = line.variantId ? variants.get(line.variantId) : undefined;
    let base: bigint;
    let source: DocumentLinePrices['priceSource'] = 'listing';
    let priceListId: string | null = null;
    if (line.priceOverride !== null) {
      base = unitsOf(line.priceOverride);
      source = 'override';
    } else if (line.frozenUnitPrice !== null) {
      base = unitsOf(line.frozenUnitPrice);
      source = 'frozen';
    } else {
      const resolved = bases.get(line.lineId);
      if (resolved?.amount === null || resolved?.amount === undefined) {
        base = unitsOf(line.snapshotUnitPrice ?? '0');
      } else {
        base = resolved.amount;
        source = resolved.source;
        priceListId = resolved.priceListId;
      }
    }
    base = roundMinor(base, decimals);
    const snapshot = line.snapshot;
    return {
      lineId: line.lineId,
      variantId: line.variantId,
      productId: variant?.productId ?? snapshot?.productId ?? null,
      productName: variant?.productName ?? snapshot?.productName ?? null,
      variantName: variant ? variant.variantName : (snapshot?.variantName ?? null),
      sku: variant ? variant.sku : (snapshot?.sku ?? null),
      productKind: variant?.productKind ?? null,
      taxClassId: variant ? variant.taxClassId : (snapshot?.taxClassId ?? null),
      isShippingRequired: variant?.isShippingRequired ?? snapshot?.isShippingRequired ?? true,
      unitWeightGrams: variant?.weightGrams ?? null,
      purchasable: variant?.purchasable ?? false,
      reason: variant ? variant.reason : 'deleted',
      priceSource: source,
      priceListId,
      baseUnit: base,
      catalogueUnit: base,
      lineDiscount: ZERO,
      orderAllocated: ZERO,
      amount: ZERO,
      undiscounted: base * BigInt(line.quantity),
      taxed: {
        net: ZERO,
        gross: ZERO,
        tax: ZERO,
        rate: ZERO,
        undiscountedNet: ZERO,
        undiscountedGross: ZERO,
      },
    };
  });
  const byId = new Map(priced.map((line) => [line.lineId, line]));
  const quantityOf = (lineId: string) =>
    doc.lines.find((line) => line.lineId === lineId)?.quantity ?? 0;

  // ---- Steps 2–4: F13 with the document's surface and the staff discounts (F13 §8.6.4);
  // skipped for a document without promotions (F18.12 exchange orders).
  const promotions = doc.promotions !== false;
  const r1: DiscountResult = promotions
    ? await steps.discounts.evaluate(
        ctx,
        priced.map((line) => ({
          lineId: line.lineId,
          variantId: line.variantId,
          productId: line.productId,
          quantity: quantityOf(line.lineId),
          baseUnit: line.baseUnit,
          hasOverride: line.priceSource === 'override',
          isGift: false,
        })),
      )
    : { lines: new Map(), applied: [] };
  for (const line of priced) {
    const result = r1.lines.get(line.lineId);
    if (!result) continue;
    line.catalogueUnit = roundMinor(result.catalogueUnit, decimals);
    line.lineDiscount =
      (line.baseUnit - line.catalogueUnit) * BigInt(quantityOf(line.lineId)) +
      roundMinor(result.lineOfferAmount, decimals);
  }
  const applied: AppliedDiscountInput[] = [...r1.applied];
  for (const discount of applied) {
    if (discount.scope !== 'order') continue;
    for (const allocation of discount.allocations) {
      const line = byId.get(allocation.lineId);
      if (line) line.orderAllocated += allocation.amount;
    }
  }
  for (const line of priced) {
    line.amount = max0(line.undiscounted - line.lineDiscount - line.orderAllocated);
  }
  const discountedSubtotal = sum(priced.map((line) => line.amount));

  // ---- Step 5: the chosen delivery (F17 re-quotes it), then F13 shipping discounts.
  const requiresShipping =
    doc.noShipping !== true &&
    priced.some((line) => line.isShippingRequired && quantityOf(line.lineId) > 0);
  let delivery: DocumentDelivery = { status: 'not_required' };
  let shippingPrice = ZERO;
  if (requiresShipping) {
    if (!doc.delivery) delivery = { status: 'missing' };
    else if (!doc.shippingAddress) delivery = { status: 'invalid', reason: 'address_missing' };
    else {
      try {
        const { option, snapshot } = await deps.delivery.validate(
          ctx,
          { lines: shippableLines(priced, doc), subtotal: discountedSubtotal },
          {
            optionId: doc.delivery.optionId,
            ...(doc.delivery.pickupPointId ? { pickupPointId: doc.delivery.pickupPointId } : {}),
            ...(doc.phone ? { phone: doc.phone } : {}),
          },
        );
        const overridden = doc.delivery.priceOverride !== null;
        shippingPrice = roundMinor(
          unitsOf(overridden ? (doc.delivery.priceOverride ?? '0') : (option.price?.amount ?? '0')),
          decimals,
        );
        delivery = {
          status: 'valid',
          option,
          snapshot,
          price: shippingPrice,
          overridden,
          taxClassId: snapshot.tax_class_id,
        };
      } catch (error) {
        if (!(error instanceof ApiError)) throw error;
        const item = error.items[0];
        const reason = item?.details?.['reason'];
        delivery = {
          status: 'invalid',
          reason: typeof reason === 'string' ? reason : (item?.code ?? 'method_unavailable'),
        };
      }
    }
  }
  const shippingDiscount =
    promotions && delivery.status === 'valid' && shippingPrice > ZERO
      ? await steps.discounts.evaluateShipping(ctx, r1, shippingPrice)
      : null;
  if (shippingDiscount) applied.push(shippingDiscount);
  const shippingDiscountAmount =
    shippingDiscount === null
      ? ZERO
      : shippingDiscount.amount > shippingPrice
        ? shippingPrice
        : shippingDiscount.amount;
  const shippingAfter = shippingPrice - shippingDiscountAmount;

  // ---- Step 6: taxes (F12) over the line totals after discounts.
  const shippingTaxClass =
    delivery.status === 'valid' && delivery.taxClassId
      ? (decodePublicId('txc', delivery.taxClassId) ?? null)
      : null;
  const tax = await steps.taxes.calculate(ctx, {
    lines: priced.map((line) => ({
      lineId: line.lineId,
      variantId: line.variantId,
      sku: line.sku,
      taxClassId: line.taxClassId,
      quantity: quantityOf(line.lineId),
      amount: line.amount,
      undiscountedAmount: line.undiscounted,
      isShippingRequired: line.isShippingRequired,
    })),
    shipping:
      delivery.status === 'valid'
        ? { amount: shippingAfter, undiscounted: shippingPrice, taxClassId: shippingTaxClass }
        : null,
  });
  const failed = tax.status === 'error';

  // ---- Step 7: totals.
  for (const line of priced) {
    const result = failed ? undefined : tax.lines.get(line.lineId);
    line.taxed = result ?? {
      net: line.amount,
      gross: line.amount,
      tax: ZERO,
      rate: ZERO,
      undiscountedNet: line.undiscounted,
      undiscountedGross: line.undiscounted,
    };
  }
  const shipping: TaxedAmount =
    failed || delivery.status !== 'valid'
      ? {
          net: shippingAfter,
          gross: shippingAfter,
          tax: ZERO,
          rate: ZERO,
          undiscountedNet: shippingPrice,
          undiscountedGross: shippingPrice,
        }
      : tax.shipping;
  const subtotalNet = sum(priced.map((line) => line.taxed.net));
  const subtotalGross = sum(priced.map((line) => line.taxed.gross));
  return {
    lines: priced,
    discounts: applied,
    codeStates: r1.codeStates ?? [],
    delivery,
    tax: {
      status: tax.status,
      error: tax.error,
      displayGrossPrices: tax.displayGrossPrices,
    },
    totals: {
      requiresShipping,
      linesCount: doc.lines.length,
      itemsQuantity: doc.lines.reduce((total, line) => total + line.quantity, 0),
      weightGrams: priced.reduce(
        (total, line) =>
          total +
          (line.unitWeightGrams ? Number(line.unitWeightGrams) : 0) * quantityOf(line.lineId),
        0,
      ),
      subtotalNet,
      subtotalGross,
      subtotalUndiscountedNet: sum(priced.map((line) => line.taxed.undiscountedNet)),
      subtotalUndiscountedGross: sum(priced.map((line) => line.taxed.undiscountedGross)),
      lineDiscount: sum(priced.map((line) => line.lineDiscount)),
      orderDiscount: sum(applied.filter((d) => d.scope === 'order').map((d) => d.amount)),
      shippingDiscount: shippingDiscountAmount,
      shipping,
      totalNet: subtotalNet + shipping.net,
      totalGross: subtotalGross + shipping.gross,
      taxTotal: sum(priced.map((line) => line.taxed.tax)) + shipping.tax,
    },
  };
}

/** 4-decimal text of document units. */
export const documentAmount = (units: bigint) => formatDecimal(units, 4);
