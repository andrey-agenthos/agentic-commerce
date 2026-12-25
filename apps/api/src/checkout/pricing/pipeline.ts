import { createHash } from 'node:crypto';
import { and, db, eq, inArray, schema, sql } from '@commerce/db';
import { openAmountOf } from '../../discounts/gift-card-line.js';
import { formatDecimal, roundCurrency } from '../../taxes/engine/money.js';
import { selectionOf } from '../delivery.js';
import type { CheckoutCatalog, CheckoutStock, CheckoutVariant } from '../ports.js';
import { carrySince, makeProblem, type StoredProblem } from '../problems.js';
import { loadCheckoutSettings, type CheckoutSettings } from '../settings.js';
import type { CheckoutRow, LineRow } from '../store.js';
import {
  unitsOf,
  type AppliedDiscountInput,
  type BundleChoicePrices,
  type DeliveryQuote,
  type DiscountResult,
  type GiftLineWanted,
  type PricingContext,
  type PricingSteps,
  type TaxedAmount,
} from './steps.js';

// F15 §8.1 the pricing pipeline (01 §6.3) and §8.2 the price hash. One function from the stored
// checkout to prices, discounts, taxes, totals, tenders and problems; deterministic for the same
// inputs, so an unchanged hash within `prices_expire_at` skips the work (BR-F15-20).

export type PipelineDeps = {
  catalog: CheckoutCatalog;
  steps: PricingSteps;
  now: () => Date;
  /**
   * Extra checkout-level problems computed from the stored checkout (addresses, identity).
   * Problems that depend only on hashed inputs belong here.
   */
  checkoutProblems?: (
    row: CheckoutRow,
    settings: CheckoutSettings,
    facts: { requiresShipping: boolean; collect?: boolean },
    now: Date,
  ) => Promise<StoredProblem[]>;
  /** F10 reservations (§8.5): re-synced on every run; none in unit-level tests. */
  stock?: CheckoutStock;
};

export type RecalcOutcome = {
  row: CheckoutRow;
  lines: LineRow[];
  /** The pipeline ran (false: the stored prices were still valid). */
  recalculated: boolean;
  /** The run changed outputs (`pricing_version` was incremented). */
  changed: boolean;
};

/** §8.1 hash version: bump when the algorithm changes. */
const PIPELINE_VERSION = 8;

const ZERO = 0n;
const sum = (values: Iterable<bigint>): bigint => {
  let total = ZERO;
  for (const value of values) total += value;
  return total;
};
const max0 = (value: bigint) => (value < ZERO ? ZERO : value);
const numeric = (units: bigint) => formatDecimal(units, 4);

/** ROUND_HALF_UP of 4-decimal units to `decimals` places (01 §6.1). */
export const roundMinor = (units: bigint, decimals: number): bigint =>
  roundCurrency(units, 1n, decimals);

/** `amount / quantity` rounded to the minor unit (unit prices are display values, §5.2). */
const perUnit = (amount: bigint, quantity: number, decimals: number): bigint =>
  quantity <= 0 ? ZERO : roundCurrency(amount, BigInt(quantity), decimals);

/**
 * `total` split by `weights` (01 §6.1): each part rounded to the minor unit, the remainder to the
 * largest weight; all of it to the first part when every weight is 0.
 */
export function allocateByWeight(total: bigint, weights: readonly bigint[], decimals: number) {
  const whole = sum(weights);
  const parts =
    whole <= ZERO
      ? weights.map((_, index) => (index === 0 ? total : ZERO))
      : weights.map((weight) => roundCurrency(total * weight, whole, decimals));
  let largest = 0;
  weights.forEach((weight, index) => {
    if (weight > (weights[largest] ?? ZERO)) largest = index;
  });
  if (parts.length > 0) parts[largest] = (parts[largest] ?? ZERO) + total - sum(parts);
  return parts;
}

/**
 * §8.1 step 5b (BR-F15-06, 03 C-01): each bundle parent's final and undiscounted totals go to its
 * children by their `allocation_weight`; the children carry the money into taxes and subtotals.
 */
function allocateBundles(priced: readonly PricedLine[], decimals: number): void {
  const childrenOf = new Map<string, PricedLine[]>();
  for (const line of priced) {
    const parent = line.row.bundle_parent_line_id;
    if (parent !== null) childrenOf.set(parent, [...(childrenOf.get(parent) ?? []), line]);
  }
  for (const parent of priced) {
    const children = childrenOf.get(parent.row.id);
    if (parent.row.line_kind !== 'bundle_parent' || children === undefined) continue;
    const weights = children.map((child) => {
      const weight = child.row.bundle_component_ref?.['allocation_weight'];
      return unitsOf(
        typeof weight === 'string' || typeof weight === 'number' ? String(weight) : '0',
      );
    });
    const amounts = allocateByWeight(parent.amount, weights, decimals);
    const undiscounted = allocateByWeight(parent.undiscounted, weights, decimals);
    children.forEach((child, index) => {
      child.amount = amounts[index] ?? ZERO;
      child.undiscounted = undiscounted[index] ?? ZERO;
    });
  }
}

/** The fields every loyalty discount leaves empty. */
const LOYALTY_DISCOUNT = {
  lineId: null,
  source: 'loyalty',
  promotionRuleId: null,
  voucherCode: null,
  voucherCodeId: null,
  promotionType: null,
  reason: null,
  allocations: [],
  quantityAffected: null,
  applicationCount: null,
  isGiftReward: false,
} satisfies Partial<AppliedDiscountInput>;

/**
 * Step 4b: the lines loyalty points discount (F20 §8.9 `discountable`): merchandise the engine
 * priced (no bundle components, gift lines or gift card products).
 */
function loyaltyBasisLines(priced: readonly PricedLine[]): PricedLine[] {
  return priced.filter(
    (line) =>
      line.row.line_kind !== 'bundle_component' &&
      !line.row.is_gift &&
      line.variant?.productKind !== 'gift_card',
  );
}

/**
 * F20 §8.9 `discountable` from the stored prices (the `checkout.loyalty_quote` read): what F13 left
 * of the merchandise, the loyalty discounts (`added: 'points'`: only the points) added back. Same
 * lines as step 4b.
 */
export async function loyaltyDiscountable(
  deps: Pick<PipelineDeps, 'catalog'>,
  row: CheckoutRow,
  now: Date,
  added: 'points' | 'all' = 'points',
): Promise<bigint> {
  const lines = await linesOf(row.id);
  const variantIds = [...new Set(lines.flatMap((l) => (l.variant_id ? [l.variant_id] : [])))];
  const variants = await deps.catalog.variants(row.channel_id, variantIds, now, row.customer_id);
  const loyaltyShare = new Map<string, bigint>();
  for (const d of await discountsOf(row.id)) {
    if (d.source !== 'loyalty' || (added === 'points' && d.application_count === null)) continue;
    for (const a of d.allocations) {
      loyaltyShare.set(a.line_id, (loyaltyShare.get(a.line_id) ?? ZERO) + unitsOf(a.amount));
    }
  }
  return sum(
    lines
      .filter(
        (line) =>
          line.line_kind !== 'bundle_component' &&
          !line.is_gift &&
          (line.variant_id ? variants.get(line.variant_id)?.productKind : undefined) !==
            'gift_card',
      )
      .map((line) =>
        max0(
          unitsOf(line.base_unit_price_amount) * BigInt(line.quantity) -
            unitsOf(line.line_discount_amount) -
            unitsOf(line.order_discount_allocated_amount) +
            (loyaltyShare.get(line.id) ?? ZERO),
        ),
      ),
  );
}

/** A parent shows the sums of its children after step 6 (display only, never summed again). */
function sumBundleParents(priced: readonly PricedLine[]): void {
  for (const parent of priced) {
    if (parent.row.line_kind !== 'bundle_parent') continue;
    const children = priced.filter((line) => line.row.bundle_parent_line_id === parent.row.id);
    if (children.length === 0) continue;
    const rates = new Set(children.map((child) => child.taxed.rate));
    parent.taxed = {
      net: sum(children.map((child) => child.taxed.net)),
      gross: sum(children.map((child) => child.taxed.gross)),
      tax: sum(children.map((child) => child.taxed.tax)),
      rate: rates.size === 1 ? (children[0]?.taxed.rate ?? ZERO) : ZERO,
      undiscountedNet: sum(children.map((child) => child.taxed.undiscountedNet)),
      undiscountedGross: sum(children.map((child) => child.taxed.undiscountedGross)),
    };
  }
}

export async function currencyDecimals(code: string): Promise<number> {
  const [row] = await db
    .select({ decimals: schema.currency.decimals })
    .from(schema.currency)
    .where(eq(schema.currency.code, code))
    .limit(1);
  return row?.decimals ?? 2;
}

/** §5.5 the attached gift cards in attach (tender) order. */
export async function giftCardsOf(checkoutId: string): Promise<schema.CheckoutGiftCardRow[]> {
  return db
    .select()
    .from(schema.checkoutGiftCard)
    .where(eq(schema.checkoutGiftCard.checkout_id, checkoutId))
    .orderBy(schema.checkoutGiftCard.sort);
}

export async function linesOf(checkoutId: string): Promise<LineRow[]> {
  return db
    .select()
    .from(schema.checkoutLine)
    .where(eq(schema.checkoutLine.checkout_id, checkoutId))
    .orderBy(schema.checkoutLine.sort_index, schema.checkoutLine.id);
}

/** Canonical JSON: object keys sorted, so equal inputs hash equally. */
function canonical(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value ?? null);
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([, v]) => v !== undefined)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonical(v)}`).join(',')}}`;
}

const sha = (algorithm: 'sha1' | 'sha256', text: string) =>
  createHash(algorithm).update(text).digest('hex');

/** §8.2 `price_hash` over everything that can change a price, at an hourly time bucket. */
export function priceHash(input: {
  row: CheckoutRow;
  settings: CheckoutSettings;
  lines: readonly LineRow[];
  variants: ReadonlyMap<string, CheckoutVariant>;
  versions: readonly string[];
  now: Date;
}): string {
  const { row, settings, lines, variants, versions, now } = input;
  const bucket = new Date(now);
  bucket.setUTCMinutes(0, 0, 0);
  const listingUpdatedAt = lines
    .map((line) => (line.variant_id ? variants.get(line.variant_id)?.listingUpdatedAt : null))
    .filter((value): value is string => typeof value === 'string')
    .sort()
    .at(-1);
  const ship = row.shipping_address;
  const bill = row.billing_address;
  return sha(
    'sha256',
    canonical({
      v: PIPELINE_VERSION,
      channel: [row.channel_id, settings.version],
      now_bucket: bucket.toISOString(),
      customer: [row.customer_id, row.email, row.tax_exemption_id],
      extras: [
        row.terms_accepted_at?.toISOString() ?? null,
        row.terms_version,
        row.purchase_order_number,
      ],
      lines: [...lines]
        .sort((a, b) => a.sort_index - b.sort_index || (a.id < b.id ? -1 : 1))
        .map((line) => [
          line.id,
          line.line_kind,
          line.variant_id,
          line.quantity,
          sha('sha1', canonical(line.metadata)),
          line.price_override_amount,
          line.bundle_parent_line_id,
          line.gift_promotion_rule_id,
          line.gift_voucher_id,
          line.gift_loyalty_redemption_id,
        ]),
      addresses: [
        ship?.country ?? null,
        ship?.country_area ?? null,
        ship?.postal_code ?? null,
        ship?.city ?? null,
        ship?.is_partial ?? null,
        ship?.street_address_1 ?? null,
        ship?.phone ?? null,
        bill?.country ?? null,
        bill?.vat_id ?? null,
        bill?.street_address_1 ?? null,
      ],
      codes: [
        row.promo_codes.map((code) => code.code),
        [...row.declined_gift_rule_ids].sort(),
        row.selected_gift_variants,
      ],
      store_credit: [row.store_credit_requested, row.store_credit_requested_amount],
      versions: [...versions, listingUpdatedAt ?? null],
    }),
  );
}

/**
 * §7.3: the attached codes after an evaluation. A code the engine now refuses statically
 * (`invalid`: expired, used up, paused) is removed; one that stops applying becomes `inactive`;
 * both raise `VOUCHER_INVALIDATED` (warning). `discount_amount` is what the code's discounts gave.
 */
function promoCodeStates(
  row: CheckoutRow,
  result: DiscountResult,
  applied: readonly AppliedDiscountInput[],
  decimals: number,
  now: Date,
  problems: StoredProblem[],
): CheckoutRow['promo_codes'] {
  if (row.promo_codes.length === 0) return [];
  const states = new Map((result.codeStates ?? []).map((state) => [state.code, state]));
  const next: CheckoutRow['promo_codes'] = [];
  for (const code of row.promo_codes) {
    const state = states.get(code.code);
    if (!state) {
      // The engine did not see the code (no discount adapter): it keeps its stored state.
      next.push(code);
      continue;
    }
    if (state.status === 'invalid') {
      problems.push(
        makeProblem('VOUCHER_INVALIDATED', now, {
          details: { code: code.code, error_code: state.errorCode, removed: true },
        }),
      );
      continue;
    }
    const amount = sum(
      applied
        .filter(
          (d) =>
            d.voucherCode === code.code ||
            (state.voucherCodeId !== null && d.voucherCodeId === state.voucherCodeId),
        )
        .map((d) => d.amount),
    );
    if (state.status === 'inactive' && code.status === 'applied') {
      problems.push(
        makeProblem('VOUCHER_INVALIDATED', now, {
          details: { code: code.code, error_code: state.errorCode, removed: false },
        }),
      );
    }
    next.push({
      ...code,
      voucher_code_id: state.voucherCodeId ?? code.voucher_code_id,
      status: state.status,
      error_code: state.status === 'applied' ? null : state.errorCode,
      discount_amount: numeric(roundMinor(amount, decimals)),
    });
  }
  return next;
}

type PricedLine = {
  row: LineRow;
  variant: CheckoutVariant | undefined;
  base: bigint;
  source: LineRow['price_source'];
  priceListId: string | null;
  catalogueUnit: bigint;
  lineDiscount: bigint;
  orderAllocated: bigint;
  amount: bigint;
  undiscounted: bigint;
  taxed: TaxedAmount;
  problems: StoredProblem[];
};

/** Treats numeric text from the database and from code alike ("99.0000" vs "99"). */
const num = (value: string | null): string | null =>
  value === null ? null : numeric(unitsOf(value));

type DiscountKey = [string, string | null, string, string | null, string | null];

const storedKey = (d: schema.CheckoutDiscountRow): DiscountKey => [
  d.scope,
  d.line_id,
  d.source,
  d.source_id,
  num(d.amount),
];
const appliedKey = (d: AppliedDiscountInput): DiscountKey => [
  d.scope,
  d.lineId,
  d.source,
  d.sourceId,
  numeric(d.amount),
];

/** §5.3: the AppliedDiscounts of the last calculation, in application order. */
export async function discountsOf(checkoutId: string): Promise<schema.CheckoutDiscountRow[]> {
  return db
    .select()
    .from(schema.checkoutDiscount)
    .where(eq(schema.checkoutDiscount.checkout_id, checkoutId))
    .orderBy(schema.checkoutDiscount.sort);
}

/** Outputs whose change counts as a change (`pricing_version`, `checkout.updated`). */
function fingerprint(
  row: CheckoutRow,
  lines: readonly LineRow[],
  discounts: readonly DiscountKey[],
): string {
  return canonical({
    discounts,
    totals: [
      num(row.subtotal_net_amount),
      num(row.subtotal_gross_amount),
      num(row.shipping_gross_amount),
      num(row.discount_total_amount),
      num(row.tax_total_amount),
      num(row.total_gross_amount),
      num(row.amount_due_amount),
      row.tax_status,
    ],
    lines: lines.map((line) => [
      line.id,
      line.quantity,
      num(line.unit_price_gross_amount),
      num(line.total_net_amount),
      num(line.total_gross_amount),
    ]),
    problems: row.problems.map((p) => [p.code, p.line_id ?? null]),
    codes: row.promo_codes.map((c) => [c.code, c.status, c.error_code, num(c.discount_amount)]),
    tenders: [num(row.gift_card_applied_amount), num(row.store_credit_applied_amount)],
  });
}

/**
 * BR-F15-26: `PRICE_CHANGED` when a line's catalogue unit price (step 1 with catalogue promotions,
 * before order-level discounts: an order promotion or code is not a price change) moved from
 * `prior_unit_price_amount`, the price the shopper last saw, by more than the channel threshold.
 * A warning under `warn`, blocking under `require_acknowledgement`, nothing under `silent`.
 */
function priceChanged(
  line: PricedLine,
  settings: CheckoutSettings,
  decimals: number,
  now: Date,
): StoredProblem | null {
  const prior = line.row.prior_unit_price_amount;
  if (
    settings.price_change_policy === 'silent' ||
    prior === null ||
    line.row.is_gift ||
    line.row.line_kind === 'bundle_component' ||
    line.row.price_override_amount !== null
  ) {
    return null;
  }
  const before = roundMinor(unitsOf(prior), decimals);
  const current = line.catalogueUnit;
  const moved = current > before ? current - before : before - current;
  // |Δ| / prior × 100 > threshold (both in 4-decimal units).
  const threshold = unitsOf(settings.price_change_threshold_percent);
  if (moved === ZERO || moved * 100n * 10_000n <= threshold * before) return null;
  const problem = makeProblem('PRICE_CHANGED', now, {
    lineId: line.row.id,
    variantId: line.row.variant_id,
    details: {
      old_unit_price: formatDecimal(before, decimals),
      new_unit_price: formatDecimal(current, decimals),
    },
  });
  return settings.price_change_policy === 'require_acknowledgement'
    ? { ...problem, severity: 'blocking' }
    : problem;
}

/**
 * BR-F15-05: makes the checkout's gift lines match F13's `gift_lines` (one line per source and
 * variant, quantity from the reward; the source is the promotion rule, or the `free_gift` voucher).
 * A gift variant the channel does not list gets no line. Returns whether anything changed.
 */
async function syncGiftLines(
  deps: PipelineDeps,
  row: CheckoutRow,
  lines: readonly LineRow[],
  wanted: readonly GiftLineWanted[],
  now: Date,
): Promise<boolean> {
  const key = (
    ruleId: string | null,
    voucherId: string | null,
    redemptionId: string | null,
    variantId: string | null,
  ) => `${ruleId ?? ''}:${voucherId ?? ''}:${redemptionId ?? ''}:${variantId ?? ''}`;
  const lineKey = (line: LineRow) =>
    key(
      line.gift_promotion_rule_id,
      line.gift_voucher_id,
      line.gift_loyalty_redemption_id,
      line.variant_id,
    );
  const want = new Map<string, GiftLineWanted>();
  for (const gift of wanted) {
    const voucherId = gift.promotionRuleId === null ? gift.voucherId : null;
    const redemptionId = gift.loyaltyRedemptionId ?? null;
    if (gift.promotionRuleId === null && voucherId === null && redemptionId === null) continue;
    want.set(key(gift.promotionRuleId, voucherId, redemptionId, gift.variantId), {
      ...gift,
      voucherId,
    });
  }
  const gifts = lines.filter((line) => line.is_gift);
  const unchanged =
    gifts.length === want.size &&
    gifts.every((line) => want.get(lineKey(line))?.quantity === line.quantity);
  if (unchanged) return false;

  const existing = new Map(gifts.map((line) => [lineKey(line), line]));
  const stale = gifts.filter((line) => !want.has(lineKey(line))).map((line) => line.id);
  if (stale.length > 0) {
    await db.delete(schema.checkoutLine).where(inArray(schema.checkoutLine.id, stale));
  }
  const missing = [...want.entries()].filter(([giftKey]) => !existing.has(giftKey));
  const facts = await deps.catalog.variants(
    row.channel_id,
    missing.map(([, gift]) => gift.variantId),
    now,
    row.customer_id,
  );
  let sort = lines.reduce((top, line) => Math.max(top, line.sort_index + 1), 0);
  let changed = stale.length > 0;
  for (const [giftKey, gift] of want) {
    const current = existing.get(giftKey);
    if (current) {
      if (current.quantity === gift.quantity) continue;
      await db
        .update(schema.checkoutLine)
        .set({ quantity: gift.quantity })
        .where(eq(schema.checkoutLine.id, current.id));
      changed = true;
      continue;
    }
    const variant = facts.get(gift.variantId);
    if (!variant) continue;
    await db.insert(schema.checkoutLine).values({
      environment_id: row.environment_id,
      checkout_id: row.id,
      line_kind: 'gift',
      is_gift: true,
      gift_promotion_rule_id: gift.promotionRuleId,
      gift_voucher_id: gift.voucherId,
      gift_loyalty_redemption_id: gift.loyaltyRedemptionId ?? null,
      variant_id: variant.variantId,
      product_id: variant.productId,
      product_name: variant.productName,
      variant_name: variant.variantName,
      sku: variant.sku,
      is_shipping_required: variant.isShippingRequired,
      unit_weight_grams: variant.weightGrams,
      tax_class_id: variant.taxClassId,
      thumbnail_asset_id: variant.thumbnailAssetId,
      compare_at_unit_price_amount: variant.compareAt,
      base_unit_price_amount: variant.price ?? '0',
      quantity: gift.quantity,
      sort_index: sort++,
      metadata: {},
    });
    changed = true;
  }
  return changed;
}

/** §8.1 the context every pipeline step sees, from the stored checkout. */
export async function pricingContextOf(
  row: CheckoutRow,
  decimals: number,
  now: Date,
): Promise<PricingContext> {
  return {
    environmentId: row.environment_id,
    checkoutId: row.id,
    channelId: row.channel_id,
    currency: row.currency,
    decimals,
    customerId: row.customer_id,
    email: row.email,
    shippingAddress: row.shipping_address,
    billingAddress: row.billing_address,
    locale: row.locale,
    promoCodes: row.promo_codes.map((code) => code.code),
    declinedGiftRuleIds: row.declined_gift_rule_ids,
    selectedGiftVariants: row.selected_gift_variants,
    metadata: row.metadata,
    giftCards: (await giftCardsOf(row.id)).map((card) => ({
      id: card.gift_card_id,
      last4: card.last4,
      status: card.status,
    })),
    storeCredit: {
      requested: row.store_credit_requested,
      amount:
        row.store_credit_requested_amount === null
          ? null
          : unitsOf(row.store_credit_requested_amount),
    },
    delivery: await selectionOf(row),
    now,
  };
}

/**
 * §8.5 the F10 re-sync: every line with a variant (bundle components carry their parent), the
 * shipping destination or the click & collect warehouse. F10 problems become line problems 1:1.
 */
async function reserveStock(
  stock: CheckoutStock,
  row: CheckoutRow,
  ctx: PricingContext,
  priced: readonly PricedLine[],
): Promise<StoredProblem[]> {
  const ship = row.shipping_address;
  const outcome = await stock.reserve({
    checkoutId: row.id,
    channelId: row.channel_id,
    destination: ship
      ? {
          country: ship.country,
          ...(ship.country_area ? { country_area: ship.country_area } : {}),
          ...(ship.postal_code ? { postal_code: ship.postal_code } : {}),
        }
      : null,
    pickupWarehouseId: ctx.delivery?.pickupWarehouseId ?? null,
    authenticated: row.customer_id !== null,
    hasEmail: row.email !== null,
    lines: priced.flatMap((line) =>
      line.row.variant_id
        ? [
            {
              lineId: line.row.id,
              variantId: line.row.variant_id,
              quantity: line.row.quantity,
              parentLineId: line.row.bundle_parent_line_id,
            },
          ]
        : [],
    ),
  });
  return outcome.problems.flatMap((problem) =>
    problem.lineIds.map((lineId) =>
      makeProblem(problem.code, ctx.now, {
        lineId,
        variantId: problem.variantId,
        details: { required_quantity: problem.required, available_quantity: problem.available },
      }),
    ),
  );
}

/**
 * §8.1 `recalculate`. The caller holds the checkout row lock (mutations) or accepts a read of the
 * stored values. `force` bypasses the hash (completion, admin `checkout.recalculate`).
 */
export async function recalculate(
  deps: PipelineDeps,
  row: CheckoutRow,
  options: {
    force?: boolean;
    giftLinesSynced?: boolean;
    /** Loyalty warnings of the pass before the gift lines were synced. */
    loyaltyProblems?: StoredProblem[];
  } = {},
): Promise<RecalcOutcome> {
  const now = deps.now();
  const settings = await loadCheckoutSettings(row.channel_id);
  const lines = await linesOf(row.id);
  const decimals = await currencyDecimals(row.currency);
  const variantIds = [
    ...new Set(lines.flatMap((line) => (line.variant_id ? [line.variant_id] : []))),
  ];
  const variants = await deps.catalog.variants(row.channel_id, variantIds, now, row.customer_id);
  const ctx = await pricingContextOf(row, decimals, now);
  const steps = deps.steps;
  const versions = await Promise.all([
    steps.basePrices.version(ctx),
    steps.discounts.version(ctx),
    steps.delivery.version(ctx),
    steps.taxes.version(ctx),
    // §8.2 the selected delivery (whatever the adapter's own version says).
    Promise.resolve(
      ctx.delivery ? `delivery:${ctx.delivery.optionId}:${ctx.delivery.pickupPointId ?? ''}` : '',
    ),
    // §8.2 `gift_cards`: the attached cards in tender order.
    Promise.resolve(`gift_cards:${ctx.giftCards.map((card) => card.id).join(',')}`),
    // §8.2 `loyalty`: the F20 hold (id and points).
    steps.loyalty ? steps.loyalty.version(ctx).then((v) => `loyalty:${v}`) : Promise.resolve(''),
  ]);
  const hash = priceHash({ row, settings, lines, variants, versions, now });
  if (
    options.force !== true &&
    row.price_hash === hash &&
    row.prices_expire_at !== null &&
    row.prices_expire_at > now
  ) {
    return { row, lines, recalculated: false, changed: false };
  }

  // ---- Step 1: base unit prices ---------------------------------------------------------
  const quantityOfVariant = new Map<string, number>();
  for (const line of lines) {
    if (line.variant_id) {
      quantityOfVariant.set(
        line.variant_id,
        (quantityOfVariant.get(line.variant_id) ?? 0) + line.quantity,
      );
    }
  }
  const priceable = lines.flatMap((line) => {
    const listing = line.variant_id ? variants.get(line.variant_id) : undefined;
    return line.line_kind !== 'bundle_component' &&
      line.price_override_amount === null &&
      line.variant_id &&
      listing
      ? [
          {
            lineId: line.id,
            variantId: line.variant_id,
            quantity: quantityOfVariant.get(line.variant_id) ?? line.quantity,
            listing,
          },
        ]
      : [];
  });
  const bases = await steps.basePrices.resolve(ctx, priceable);
  // A bundle parent with stored choices (BR-F15-06): F11 prices the chosen composition from its
  // component lines' listing prices and, for a fixed price, the parent's own base.
  const choicePrices = new Map<string, bigint>();
  for (const line of lines) {
    const ref = line.bundle_component_ref as { bundle_choices?: unknown[] } | null;
    const choices = line.line_kind === 'bundle_parent' ? ref?.bundle_choices : undefined;
    const variant = line.variant_id ? variants.get(line.variant_id) : undefined;
    if (!choices || !variant || !steps.bundles || line.price_override_amount !== null) continue;
    const prices = new Map<string, string | null>();
    for (const child of lines) {
      if (child.bundle_parent_line_id !== line.id || !child.variant_id) continue;
      prices.set(child.variant_id, variants.get(child.variant_id)?.price ?? null);
    }
    const resolved = bases.get(line.id)?.amount;
    const unit = await steps.bundles.unitPrice(
      ctx.environmentId,
      { variantId: variant.variantId, productId: variant.productId },
      {
        channelId: ctx.channelId,
        choices: choices as Parameters<BundleChoicePrices['unitPrice']>[2]['choices'],
        fixed: resolved === null || resolved === undefined ? variant.price : numeric(resolved),
        prices,
      },
    );
    if (unit !== null) choicePrices.set(line.id, unitsOf(unit));
  }
  const maxPerLine = settings.max_quantity_per_line ?? 100_000;

  const priced: PricedLine[] = lines.map((line) => {
    const variant = line.variant_id ? variants.get(line.variant_id) : undefined;
    const problems: StoredProblem[] = [];
    const refs = { lineId: line.id, variantId: line.variant_id };
    let base: bigint;
    let source: LineRow['price_source'] = line.price_source;
    let priceListId: string | null = line.price_list_id;
    if (line.line_kind === 'bundle_component') {
      base = ZERO;
    } else if (line.price_override_amount !== null) {
      base = unitsOf(line.price_override_amount);
      source = 'override';
      priceListId = null;
    } else if (choicePrices.has(line.id)) {
      base = choicePrices.get(line.id) as bigint;
      source = 'listing';
      priceListId = null;
    } else if (variant?.isOpenAmount && line.line_kind === 'standard') {
      // An open-amount gift card costs the amount the shopper entered (F13 §8.11.5), checked by
      // F13 `validate_gift_card_line` when the line was added or changed.
      const amount = openAmountOf(line.metadata);
      base = amount === null ? ZERO : unitsOf(amount);
      source = 'listing';
      priceListId = null;
      if (amount === null) problems.push(makeProblem('PRICE_UNAVAILABLE', now, refs));
    } else {
      const resolved = bases.get(line.id);
      if (resolved?.amount === null || resolved?.amount === undefined) {
        base = unitsOf(line.base_unit_price_amount);
        if (variant) problems.push(makeProblem('PRICE_UNAVAILABLE', now, refs));
      } else {
        base = resolved.amount;
        source = resolved.source;
        priceListId = resolved.priceListId;
      }
    }
    if (!line.variant_id || !variant) {
      problems.push(makeProblem('VARIANT_DELETED', now, refs));
    } else if (variant.reason === 'early_access') {
      problems.push(
        makeProblem('EARLY_ACCESS_REQUIRED', now, {
          ...refs,
          details: {
            tier: variant.earlyAccess?.tierName ?? null,
            opens_at: variant.earlyAccess?.opensAt ?? null,
          },
        }),
      );
    } else if (!variant.purchasable && variant.reason !== 'no_price') {
      problems.push(
        makeProblem('VARIANT_NOT_AVAILABLE', now, { ...refs, details: { reason: variant.reason } }),
      );
    }
    if (variant && !line.is_gift) {
      const allowed = Math.min(maxPerLine, variant.maxQuantity ?? Number.MAX_SAFE_INTEGER);
      if (line.quantity > allowed) {
        problems.push(
          makeProblem('QUANTITY_LIMIT_EXCEEDED', now, {
            ...refs,
            details: { max_quantity: allowed, reason: 'per_checkout' },
          }),
        );
      }
    }
    base = roundMinor(base, decimals);
    return {
      row: line,
      variant,
      base,
      source,
      priceListId,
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
      problems,
    };
  });
  const byId = new Map(priced.map((line) => [line.row.id, line]));

  // ---- Steps 2–4: discounts (F13) ---------------------------------------------------------
  const discountable = priced.filter((line) => line.row.line_kind !== 'bundle_component');
  const engineLines = discountable.filter((line) => line.row.gift_loyalty_redemption_id === null);
  const r1 = await steps.discounts.evaluate(
    ctx,
    // A loyalty gift is F20's, so it counts toward nothing in F13.
    engineLines.map((line) => ({
      lineId: line.row.id,
      variantId: line.row.variant_id,
      productId: line.row.product_id,
      quantity: line.row.quantity,
      baseUnit: line.base,
      hasOverride: line.row.price_override_amount !== null,
      isGift: line.row.is_gift,
    })),
  );
  for (const line of discountable) {
    const result = r1.lines.get(line.row.id);
    if (!result) continue;
    line.catalogueUnit = roundMinor(result.catalogueUnit, decimals);
    line.lineDiscount =
      (line.base - line.catalogueUnit) * BigInt(line.row.quantity) +
      roundMinor(result.lineOfferAmount, decimals);
  }
  const applied: AppliedDiscountInput[] = [...r1.applied];
  for (const discount of applied) {
    // A gift reward is a line discount of its gift line: 100 % of what is left of it.
    if (discount.isGiftReward && discount.lineId !== null) {
      const gift = byId.get(discount.lineId);
      if (gift) gift.lineDiscount += discount.amount;
      continue;
    }
    if (discount.scope !== 'order') continue;
    const allocated = sum(discount.allocations.map((a) => a.amount));
    if (allocated !== discount.amount) {
      throw new Error(
        `Order discount allocations (${numeric(allocated)}) differ from its amount (${numeric(discount.amount)}).`,
      );
    }
    for (const allocation of discount.allocations) {
      const line = byId.get(allocation.lineId);
      if (line) line.orderAllocated += allocation.amount;
    }
  }
  // ---- Step 4b: loyalty rewards, then points (F20, BR-F15-24, BR-F20-32) -------------------
  // Applied last among the order discounts, on what F13 left of the merchandise (gift lines and
  // gift card products excluded), spread over those lines by their amounts.
  const loyaltyBasis = loyaltyBasisLines(priced);
  const loyaltyWeights = () =>
    loyaltyBasis.map((line) => max0(line.undiscounted - line.lineDiscount - line.orderAllocated));
  const loyaltyDiscount = (discount: {
    sourceId: string;
    name: string;
    amount: bigint;
    valueType: 'fixed' | 'percentage';
    value: bigint;
    points: number | null;
  }) => {
    const weights = loyaltyWeights();
    const left = sum(weights);
    const amount = discount.amount > left ? left : discount.amount;
    if (amount <= ZERO) return;
    const parts = allocateByWeight(amount, weights, decimals);
    const allocations = loyaltyBasis.map((line, index) => ({
      lineId: line.row.id,
      amount: parts[index] ?? ZERO,
    }));
    for (const allocation of allocations) {
      const line = byId.get(allocation.lineId);
      if (line) line.orderAllocated += allocation.amount;
    }
    applied.push({
      ...LOYALTY_DISCOUNT,
      scope: 'order',
      sourceId: discount.sourceId,
      discountClass: 'order',
      name: discount.name,
      valueType: discount.valueType,
      value: discount.valueType === 'fixed' ? amount : discount.value,
      amount,
      allocations: allocations.filter((a) => a.amount > ZERO),
      applicationCount: discount.points,
    });
  };
  const loyaltyProblems: StoredProblem[] = [];
  const rewards = steps.loyalty
    ? await steps.loyalty.rewards(ctx, sum(loyaltyWeights()))
    : { rewards: [], released: [] };
  for (const name of rewards.released) {
    loyaltyProblems.push(makeProblem('LOYALTY_REWARD_REMOVED', now, { details: { name } }));
  }
  // BR-F15-05: gift lines follow F13's `gift_lines` and the loyalty free products; a changed set
  // is priced once more.
  const loyaltyGifts = rewards.rewards.flatMap((reward) =>
    reward.kind === 'gift'
      ? [
          {
            promotionRuleId: null,
            voucherId: null,
            loyaltyRedemptionId: reward.redemptionId,
            variantId: reward.variantId,
            quantity: 1,
          },
        ]
      : [],
  );
  if (
    options.giftLinesSynced !== true &&
    (await syncGiftLines(deps, row, lines, [...(r1.giftLines ?? []), ...loyaltyGifts], now))
  ) {
    return recalculate(deps, row, {
      force: true,
      giftLinesSynced: true,
      loyaltyProblems: [...(options.loyaltyProblems ?? []), ...loyaltyProblems],
    });
  }
  for (const reward of rewards.rewards) {
    if (reward.kind === 'order') {
      loyaltyDiscount({ ...reward, sourceId: reward.redemptionId, points: null });
    } else if (reward.kind === 'gift') {
      const gift = priced.find(
        (line) => line.row.gift_loyalty_redemption_id === reward.redemptionId,
      );
      if (!gift) continue;
      const amount = max0(gift.undiscounted - gift.lineDiscount);
      gift.lineDiscount += amount;
      applied.push({
        ...LOYALTY_DISCOUNT,
        scope: 'line',
        lineId: gift.row.id,
        sourceId: reward.redemptionId,
        discountClass: 'line',
        name: reward.name,
        valueType: 'percentage',
        value: unitsOf('100'),
        amount,
        quantityAffected: gift.row.quantity,
        isGiftReward: true,
      });
    }
  }
  if (steps.loyalty) {
    const points = await steps.loyalty.requote(ctx, sum(loyaltyWeights()));
    if (points?.discount) {
      loyaltyDiscount({
        sourceId: points.discount.redemptionId,
        name: points.discount.name,
        amount: points.discount.amount,
        valueType: 'fixed',
        value: points.discount.amount,
        points: points.discount.points,
      });
    }
    const left = points?.discount?.points ?? 0;
    if (points && left < points.previousPoints) {
      loyaltyProblems.push(
        makeProblem('LOYALTY_POINTS_REDUCED', now, {
          details: { points: left, previous_points: points.previousPoints },
        }),
      );
    }
  }
  for (const line of priced) {
    line.amount = max0(line.undiscounted - line.lineDiscount - line.orderAllocated);
    const changed = priceChanged(line, settings, decimals, now);
    if (changed) line.problems.push(changed);
  }
  const discountedSubtotal = sum(priced.map((line) => line.amount));

  // ---- Step 5: delivery -----------------------------------------------------------------
  const requiresShipping = lines.some((line) => line.is_shipping_required);
  // A bundle parent's goods are its children (BR-F15-06).
  const goods = priced.filter((line) => line.row.line_kind !== 'bundle_parent');
  const weightGrams = goods.reduce(
    (total, line) =>
      total +
      (line.variant?.weightGrams ? Number(line.variant.weightGrams) : 0) * line.row.quantity,
    0,
  );
  const deliveryProblems: StoredProblem[] = [];
  let quote: DeliveryQuote | null = null;
  if (ctx.delivery !== null && !requiresShipping) {
    // §7.4 valid → none: nothing left to ship.
    await db.delete(schema.checkoutDelivery).where(eq(schema.checkoutDelivery.checkout_id, row.id));
    ctx.delivery = null;
  } else if (ctx.delivery !== null) {
    quote = await steps.delivery.quote(ctx, {
      discountedSubtotal,
      weightGrams,
      lines: goods.flatMap((line) =>
        line.row.variant_id && line.row.is_shipping_required
          ? [{ variantId: line.row.variant_id, quantity: line.row.quantity }]
          : [],
      ),
    });
    if (quote) {
      await db
        .update(schema.checkoutDelivery)
        .set({
          quoted_price_amount: numeric(quote.price),
          is_valid: quote.valid,
          invalid_reason: quote.valid ? null : quote.invalidReason,
          quoted_at: now,
        })
        .where(eq(schema.checkoutDelivery.checkout_id, row.id));
      if (!quote.valid) {
        deliveryProblems.push(
          makeProblem('DELIVERY_METHOD_INVALID', now, {
            details: { reason: quote.invalidReason },
          }),
        );
      }
    }
  } else if (requiresShipping) {
    deliveryProblems.push(makeProblem('DELIVERY_METHOD_REQUIRED', now));
  }
  const shippingPrice = roundMinor(quote?.price ?? ZERO, decimals);
  const shippingDiscount = quote
    ? await steps.discounts.evaluateShipping(ctx, r1, shippingPrice)
    : null;
  if (shippingDiscount) applied.push(shippingDiscount);
  const f13ShippingDiscount =
    shippingDiscount === null
      ? ZERO
      : shippingDiscount.amount > shippingPrice
        ? shippingPrice
        : shippingDiscount.amount;
  // BR-F20-32: a free delivery reward pays what F13 left of the shipping price.
  const freeDelivery = rewards.rewards.find((reward) => reward.kind === 'shipping');
  const loyaltyShipping = freeDelivery ? shippingPrice - f13ShippingDiscount : ZERO;
  if (freeDelivery && loyaltyShipping > ZERO) {
    applied.push({
      ...LOYALTY_DISCOUNT,
      scope: 'shipping',
      sourceId: freeDelivery.redemptionId,
      discountClass: 'shipping',
      name: freeDelivery.name,
      valueType: 'percentage',
      value: unitsOf('100'),
      amount: loyaltyShipping,
    });
  }
  const shippingDiscountAmount = f13ShippingDiscount + loyaltyShipping;
  const shippingAfter = shippingPrice - shippingDiscountAmount;

  // ---- Step 5b: bundle allocation --------------------------------------------------------
  allocateBundles(priced, decimals);

  // ---- Reservations (F10, §8.5) -------------------------------------------------------------
  if (deps.stock) {
    for (const problem of await reserveStock(deps.stock, row, ctx, priced)) {
      byId.get(problem.line_id ?? '')?.problems.push(problem);
    }
  }

  // ---- Step 6: taxes (F12) ----------------------------------------------------------------
  const taxable = priced.filter((line) => line.row.line_kind !== 'bundle_parent');
  const tax = await steps.taxes.calculate(ctx, {
    lines: taxable.map((line) => ({
      lineId: line.row.id,
      variantId: line.row.variant_id,
      sku: line.row.sku,
      taxClassId: line.variant?.taxClassId ?? line.row.tax_class_id,
      quantity: line.row.quantity,
      amount: line.amount,
      undiscountedAmount: line.undiscounted,
      isShippingRequired: line.row.is_shipping_required,
    })),
    shipping: quote
      ? { amount: shippingAfter, undiscounted: shippingPrice, taxClassId: quote.taxClassId }
      : null,
  });
  const checkoutProblems: StoredProblem[] = [];
  const failed = tax.status === 'error';
  if (failed) checkoutProblems.push(makeProblem('TAX_CALCULATION_FAILED', now));
  if (tax.status === 'estimated') checkoutProblems.push(makeProblem('TAX_ESTIMATED', now));

  // ---- Step 7: totals ---------------------------------------------------------------------
  for (const line of priced) {
    const result = failed ? undefined : tax.lines.get(line.row.id);
    line.taxed = result ?? {
      net: line.amount,
      gross: line.amount,
      tax: ZERO,
      rate: ZERO,
      undiscountedNet: line.undiscounted,
      undiscountedGross: line.undiscounted,
    };
  }
  sumBundleParents(priced);
  const leaves = priced.filter((line) => line.row.line_kind !== 'bundle_parent');
  const subtotalNet = sum(leaves.map((line) => line.taxed.net));
  const subtotalGross = sum(leaves.map((line) => line.taxed.gross));
  const subtotalUndiscountedNet = sum(leaves.map((line) => line.taxed.undiscountedNet));
  const subtotalUndiscountedGross = sum(leaves.map((line) => line.taxed.undiscountedGross));
  const shipping: TaxedAmount =
    failed || !quote
      ? {
          net: shippingAfter,
          gross: shippingAfter,
          tax: ZERO,
          rate: ZERO,
          undiscountedNet: shippingPrice,
          undiscountedGross: shippingPrice,
        }
      : tax.shipping;
  const totalNet = subtotalNet + shipping.net;
  const totalGross = subtotalGross + shipping.gross;
  // BR-F15-22: tax_total = total_gross − total_net exactly; components are the truth.
  const taxTotal = sum(leaves.map((line) => line.taxed.tax)) + shipping.tax;
  if (taxTotal !== totalGross - totalNet) {
    throw new Error(
      `Tax components (${numeric(taxTotal)}) differ from gross − net (${numeric(totalGross - totalNet)}).`,
    );
  }
  const lineDiscountTotal = sum(priced.map((line) => line.lineDiscount));
  const orderDiscountTotal = sum(applied.filter((d) => d.scope === 'order').map((d) => d.amount));

  // ---- Step 8: tenders --------------------------------------------------------------------
  const giftCardProductTotal = sum(
    priced.filter((line) => line.variant?.productKind === 'gift_card').map((l) => l.taxed.gross),
  );
  const tenders = await steps.tenders.apply(ctx, totalGross, { giftCardProductTotal });
  // §8.6 GIFT_CARD_INVALIDATED: a card that paid before pays nothing now (not just not needed).
  const cardStates = tenders.giftCards ?? [];
  for (const card of ctx.giftCards) {
    const state = cardStates.find((entry) => entry.giftCardId === card.id);
    if (
      card.status === 'applied' &&
      state?.status === 'inactive' &&
      state.inactiveReason !== 'not_needed'
    ) {
      checkoutProblems.push(
        makeProblem('GIFT_CARD_INVALIDATED', now, {
          details: { last4: card.last4, reason: state.inactiveReason },
        }),
      );
    }
  }
  const tendered = tenders.giftCardApplied + tenders.storeCreditApplied;
  const amountDue = max0(totalGross - tendered);
  if (ctx.storeCredit.requested && tenders.storeCreditApplied === ZERO) {
    const reason = tenders.storeCreditInactiveReason ?? null;
    if (reason !== null && reason !== 'no_balance') {
      checkoutProblems.push(makeProblem('STORE_CREDIT_UNAVAILABLE', now, { details: { reason } }));
    }
  }

  // ---- Promo code states (§5.1.1, §7.3) ---------------------------------------------------
  const promoCodes = promoCodeStates(row, r1, applied, decimals, now, checkoutProblems);

  // ---- Problems ---------------------------------------------------------------------------
  const nonGift = lines.filter((line) => !line.is_gift);
  if (nonGift.length === 0) checkoutProblems.push(makeProblem('EMPTY_CHECKOUT', now));
  if (row.email === null && row.customer_id === null) {
    checkoutProblems.push(makeProblem('EMAIL_REQUIRED', now));
  }
  // §8.6 settings limits (F15.12): subtotal per `minimum_order_basis`, gross amounts. A free gift
  // line (BR-F15-05) is 0 after discounts; before discounts its list price does not count either.
  const giftUndiscountedGross = sum(
    leaves.filter((line) => line.row.is_gift).map((line) => line.taxed.undiscountedGross),
  );
  const basis =
    settings.minimum_order_basis === 'subtotal_before_discounts'
      ? subtotalUndiscountedGross - giftUndiscountedGross
      : subtotalGross;
  if (nonGift.length > 0 && settings.minimum_order_amount !== null) {
    const minimum = unitsOf(settings.minimum_order_amount);
    if (basis < minimum) {
      checkoutProblems.push(
        makeProblem('MINIMUM_ORDER_AMOUNT_NOT_REACHED', now, {
          details: {
            minimum: formatDecimal(minimum, decimals),
            missing: formatDecimal(minimum - basis, decimals),
          },
        }),
      );
    }
  }
  if (settings.maximum_order_amount !== null) {
    const maximum = unitsOf(settings.maximum_order_amount);
    if (subtotalGross > maximum) {
      checkoutProblems.push(
        makeProblem('MAXIMUM_ORDER_AMOUNT_EXCEEDED', now, {
          details: { maximum: formatDecimal(maximum, decimals) },
        }),
      );
    }
  }
  if (
    settings.terms_mode === 'checkbox_required' &&
    (row.terms_accepted_at === null || row.terms_version !== settings.terms_version)
  ) {
    checkoutProblems.push(
      makeProblem('TERMS_NOT_ACCEPTED', now, {
        details: { terms_url: settings.terms_url, terms_version: settings.terms_version },
      }),
    );
  }
  if (settings.po_number_mode === 'required' && (row.purchase_order_number ?? '') === '') {
    checkoutProblems.push(makeProblem('PO_NUMBER_REQUIRED', now));
  }
  if (deps.checkoutProblems) {
    checkoutProblems.push(
      ...(await deps.checkoutProblems(
        row,
        settings,
        { requiresShipping, collect: ctx.delivery?.kind === 'click_and_collect' },
        now,
      )),
    );
  }
  checkoutProblems.push(
    ...(options.loyaltyProblems ?? []),
    ...loyaltyProblems,
    ...deliveryProblems,
  );
  const problems = carrySince(row.problems, [
    ...priced.flatMap((line) => line.problems),
    ...checkoutProblems,
  ]);

  // ---- Persist ----------------------------------------------------------------------------
  const persistedLines: LineRow[] = [];
  for (const line of priced) {
    const q = line.row.quantity;
    const values = {
      price_source: line.source,
      price_list_id: line.priceListId,
      base_unit_price_amount: numeric(line.base),
      catalogue_unit_price_amount: numeric(line.catalogueUnit),
      prior_unit_price_amount: line.row.prior_unit_price_amount ?? numeric(line.catalogueUnit),
      undiscounted_unit_price_net_amount: numeric(perUnit(line.taxed.undiscountedNet, q, decimals)),
      undiscounted_unit_price_gross_amount: numeric(
        perUnit(line.taxed.undiscountedGross, q, decimals),
      ),
      unit_price_net_amount: numeric(perUnit(line.taxed.net, q, decimals)),
      unit_price_gross_amount: numeric(perUnit(line.taxed.gross, q, decimals)),
      undiscounted_total_net_amount: numeric(line.taxed.undiscountedNet),
      undiscounted_total_gross_amount: numeric(line.taxed.undiscountedGross),
      line_discount_amount: numeric(line.lineDiscount),
      order_discount_allocated_amount: numeric(line.orderAllocated),
      total_net_amount: numeric(line.taxed.net),
      total_gross_amount: numeric(line.taxed.gross),
      tax_amount: numeric(line.taxed.tax),
      tax_rate: numeric(line.taxed.rate),
      ...(line.variant
        ? {
            product_name: line.variant.productName,
            variant_name: line.variant.variantName,
            sku: line.variant.sku,
            thumbnail_asset_id: line.variant.thumbnailAssetId,
            tax_class_id: line.variant.taxClassId,
            compare_at_unit_price_amount: line.variant.compareAt,
            unit_weight_grams: line.variant.weightGrams,
          }
        : {}),
    };
    const [updated] = await db
      .update(schema.checkoutLine)
      .set(values)
      .where(eq(schema.checkoutLine.id, line.row.id))
      .returning();
    persistedLines.push(updated ?? { ...line.row, ...values });
  }

  const ttlMs = settings.price_ttl_minutes * 60_000;
  const totals = {
    subtotal_undiscounted_net_amount: numeric(subtotalUndiscountedNet),
    subtotal_undiscounted_gross_amount: numeric(subtotalUndiscountedGross),
    subtotal_net_amount: numeric(subtotalNet),
    subtotal_gross_amount: numeric(subtotalGross),
    line_discount_amount: numeric(lineDiscountTotal),
    order_discount_amount: numeric(orderDiscountTotal),
    shipping_undiscounted_net_amount: numeric(shipping.undiscountedNet),
    shipping_undiscounted_gross_amount: numeric(shipping.undiscountedGross),
    shipping_discount_amount: numeric(shippingDiscountAmount),
    shipping_net_amount: numeric(shipping.net),
    shipping_gross_amount: numeric(shipping.gross),
    shipping_tax_amount: numeric(shipping.tax),
    shipping_tax_rate: numeric(shipping.rate),
    discount_total_amount: numeric(lineDiscountTotal + orderDiscountTotal + shippingDiscountAmount),
    tax_total_amount: numeric(taxTotal),
    total_net_amount: numeric(totalNet),
    total_gross_amount: numeric(totalGross),
    undiscounted_total_net_amount: numeric(subtotalUndiscountedNet + shipping.undiscountedNet),
    undiscounted_total_gross_amount: numeric(
      subtotalUndiscountedGross + shipping.undiscountedGross,
    ),
    gift_card_applied_amount: numeric(tenders.giftCardApplied),
    store_credit_applied_amount: numeric(tenders.storeCreditApplied),
    amount_due_amount: numeric(amountDue),
    tax_status: tax.status,
    tax_error: tax.error ? { ...tax.error, at: now.toISOString() } : null,
    tax_exemption_id: tax.taxExemptionId,
    problems,
    has_blocking_problems: problems.some((p) => p.severity === 'blocking'),
    requires_shipping: requiresShipping,
    total_weight_grams: String(weightGrams),
    line_count: lines.length,
    quantity_total: lines.reduce((total, line) => total + line.quantity, 0),
    is_gift_wrapped: lines.some((line) => line.line_kind === 'gift_wrap'),
    promo_codes: promoCodes,
  };
  for (const card of cardStates) {
    await db
      .update(schema.checkoutGiftCard)
      .set({
        applied_amount: numeric(card.applied),
        status: card.status,
        inactive_reason: card.inactiveReason,
        balance_snapshot_amount: numeric(card.balance),
      })
      .where(
        and(
          eq(schema.checkoutGiftCard.checkout_id, row.id),
          eq(schema.checkoutGiftCard.gift_card_id, card.giftCardId),
        ),
      );
  }
  const stored = await discountsOf(row.id);
  const before = fingerprint(row, lines, stored.map(storedKey));
  const after = fingerprint({ ...row, ...totals }, persistedLines, applied.map(appliedKey));
  const changed = before !== after || row.prices_calculated_at === null;
  if (changed) {
    // §5.3: replaced atomically (same transaction) when outputs change.
    await db.delete(schema.checkoutDiscount).where(eq(schema.checkoutDiscount.checkout_id, row.id));
    if (applied.length > 0) {
      await db.insert(schema.checkoutDiscount).values(
        applied.map((d, index) => ({
          checkout_id: row.id,
          engine_ref: `ad_${String(index + 1)}`,
          sort: index,
          scope: d.scope,
          line_id: d.scope === 'line' ? d.lineId : null,
          source: d.source,
          source_id: d.sourceId,
          promotion_rule_id: d.promotionRuleId,
          voucher_code: d.voucherCode,
          voucher_code_id: d.voucherCodeId,
          discount_class: d.discountClass,
          promotion_type: d.promotionType,
          name: d.name,
          reason: d.reason,
          value_type: d.valueType,
          value: numeric(d.value),
          amount: numeric(d.amount),
          currency: row.currency,
          allocations: d.allocations.map((a) => ({ line_id: a.lineId, amount: numeric(a.amount) })),
          quantity_affected: d.quantityAffected,
          application_count: d.applicationCount,
          is_gift_reward: d.isGiftReward,
        })),
      );
    }
  }
  const [saved] = await db
    .update(schema.checkout)
    .set({
      ...totals,
      price_hash: hash,
      prices_calculated_at: now,
      prices_expire_at: new Date(now.getTime() + ttlMs),
      pricing_version: changed ? sql`${schema.checkout.pricing_version} + 1` : row.pricing_version,
    })
    .where(eq(schema.checkout.id, row.id))
    .returning();
  return {
    row: saved ?? row,
    lines: await linesOf(row.id),
    recalculated: true,
    changed,
  };
}
