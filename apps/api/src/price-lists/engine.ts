// F12 §8.6 price resolution (pipeline step 1) and §8.7.3 psychological rounding, as pure functions
// over loaded rows. Amounts are 4-decimal integer units (01 §6.1, `taxes/engine/money.ts`); every
// derived price is rounded once, at the currency's minor unit.
import type { PriceListEffectiveState, PriceResolution } from '@commerce/contracts';
import {
  HUNDRED_PERCENT,
  divRoundHalfUp,
  formatDecimal,
  parseDecimal,
  roundCurrency,
} from '../taxes/engine/money.js';

const ONE = 10_000n;

export type Rounding =
  | 'none'
  | 'nearest_unit'
  | 'up_to_99'
  | 'up_to_95'
  | 'up_to_90'
  | 'up_to_00'
  | 'nearest_5'
  | 'nearest_10';

/** The major unit endings apply to: 1, or 100 for currencies without decimals (§8.7.3). */
const majorUnit = (decimals: number): bigint => (decimals === 0 ? 100n * ONE : ONE);

const ceilDiv = (num: bigint, den: bigint): bigint => {
  const q = num / den;
  return num % den === 0n || num < 0n ? q : q + 1n;
};

/** `psychological_round(x, mode, ccy)` of §8.7.3; `x` and the result in 4-decimal units. */
export function psychologicalRound(x: bigint, mode: Rounding, decimals: number): bigint {
  const unit = majorUnit(decimals);
  const ending = (percent: bigint) => {
    const fraction = (unit * percent) / 100n;
    return ceilDiv(x - fraction, unit) * unit + fraction;
  };
  let out: bigint;
  switch (mode) {
    case 'none':
      out = roundCurrency(x, 1n, decimals);
      break;
    case 'nearest_unit':
      out = divRoundHalfUp(x, unit) * unit;
      break;
    case 'up_to_99':
      out = ending(99n);
      break;
    case 'up_to_95':
      out = ending(95n);
      break;
    case 'up_to_90':
      out = ending(90n);
      break;
    case 'up_to_00':
      out = ceilDiv(x, unit) * unit;
      break;
    case 'nearest_5':
      out = divRoundHalfUp(x, 5n * unit) * 5n * unit;
      break;
    case 'nearest_10':
      out = divRoundHalfUp(x, 10n * unit) * 10n * unit;
      break;
  }
  return out < 0n ? 0n : out;
}

/** `basis × (1 + pct/100)`, held at 4 decimals (the internal precision), not yet rounded. */
export function applyPercent(basis: bigint, percent: bigint): bigint {
  return divRoundHalfUp(basis * (HUNDRED_PERCENT + percent), HUNDRED_PERCENT);
}

// ---- rows ------------------------------------------------------------------------------------

export type ListScope = {
  all: boolean;
  category_ids?: string[] | undefined;
  include_subcategories?: boolean | undefined;
  collection_ids?: string[] | undefined;
  product_type_ids?: string[] | undefined;
  brand_ids?: string[] | undefined;
  product_ids?: string[] | undefined;
  variant_ids?: string[] | undefined;
  exclude?:
    | {
        brand_ids?: string[] | undefined;
        product_ids?: string[] | undefined;
        variant_ids?: string[] | undefined;
        collection_ids?: string[] | undefined;
      }
    | undefined;
};

export type ListRow = {
  id: string;
  name: string;
  code: string;
  storefront_label: string | null;
  is_consumer_facing: boolean;
  channel_id: string | null;
  currency: string;
  type: 'override' | 'percent_adjust';
  adjust_percent: string | null;
  adjust_basis: 'price' | 'compare_at' | 'cost';
  adjust_scope: ListScope;
  rounding: Rounding;
  tier_quantity_basis: 'variant' | 'product';
  priority: number;
  cap_at_base_price: boolean;
  allow_catalogue_promotions: boolean;
  promotion_policy: 'exclusive' | 'stack' | 'best_of';
  allow_order_discounts: boolean;
  report_as_discount: boolean;
  compare_at_mode: 'none' | 'base_price' | 'entry';
  status: 'draft' | 'active' | 'archived';
  valid_from: Date | null;
  valid_until: Date | null;
};

export type AssignmentRow = {
  price_list_id: string;
  assignee_type: 'customer_group' | 'customer' | 'channel_audience';
  customer_group_id: string | null;
  customer_id: string | null;
  audience_scope: 'everyone' | 'logged_in' | null;
};

export type EntryRow = {
  id: string;
  price_list_id: string;
  variant_id: string | null;
  product_id: string | null;
  min_quantity: number;
  price_amount: string | null;
  adjust_percent: string | null;
  compare_at_amount: string | null;
};

export type VariantInput = {
  variant_id: string;
  product_id: string;
  is_gift_card: boolean;
  product_type_id: string;
  brand_id: string | null;
  scope?:
    { category_ids: string[]; category_paths: string[]; collection_ids: string[] } | undefined;
};

export type ListingInput = {
  price: string | null;
  compare_at: string | null;
  /** Cost already converted into the channel's entered basis (gross channels: × (1 + rate)). */
  cost: string | null;
};

export type Shopper = {
  customer_id: string | null;
  group_ids: readonly string[];
};

/** F12 §7.2: what the UI shows for a list at `at`. */
export function effectiveState(
  list: Pick<ListRow, 'status' | 'valid_from' | 'valid_until'>,
  at: Date,
): PriceListEffectiveState {
  if (list.status === 'draft') return 'draft';
  if (list.status === 'archived') return 'archived';
  if (list.valid_from && at < list.valid_from) return 'scheduled';
  if (list.valid_until && at >= list.valid_until) return 'ended';
  return 'live';
}

/** BR-F12-54: how a shopper matches a list, or null. */
export function matchAssignment(
  assignments: readonly AssignmentRow[],
  shopper: Shopper,
): 'customer' | 'customer_group' | 'channel_audience' | null {
  if (shopper.customer_id) {
    if (
      assignments.some(
        (a) => a.assignee_type === 'customer' && a.customer_id === shopper.customer_id,
      )
    )
      return 'customer';
    const groups = new Set(shopper.group_ids);
    if (
      assignments.some(
        (a) =>
          a.assignee_type === 'customer_group' &&
          a.customer_group_id &&
          groups.has(a.customer_group_id),
      )
    )
      return 'customer_group';
  }
  const audience = assignments.find((a) => a.assignee_type === 'channel_audience');
  if (audience?.audience_scope === 'everyone') return 'channel_audience';
  if (audience?.audience_scope === 'logged_in' && shopper.customer_id) return 'channel_audience';
  return null;
}

/** §5.7.1: `all` or the union of the include lists, minus `exclude`. */
export function inScope(scope: ListScope, variant: VariantInput): boolean {
  const facts = variant.scope ?? { category_ids: [], category_paths: [], collection_ids: [] };
  const has = (list: string[] | undefined, value: string | null) =>
    value !== null && (list ?? []).includes(value);
  const any = (list: string[] | undefined, values: readonly string[]) =>
    (list ?? []).some((value) => values.includes(value));
  const exclude = scope.exclude ?? {};
  if (
    has(exclude.variant_ids, variant.variant_id) ||
    has(exclude.product_ids, variant.product_id) ||
    has(exclude.brand_ids, variant.brand_id) ||
    any(exclude.collection_ids, facts.collection_ids)
  )
    return false;
  if (scope.all) return true;
  return (
    has(scope.variant_ids, variant.variant_id) ||
    has(scope.product_ids, variant.product_id) ||
    has(scope.brand_ids, variant.brand_id) ||
    has(scope.product_type_ids, variant.product_type_id) ||
    any(scope.collection_ids, facts.collection_ids) ||
    any(
      scope.category_ids,
      scope.include_subcategories === false ? facts.category_ids : facts.category_paths,
    )
  );
}

/** Whether a list needs the F08 scope facts of a variant to decide membership. */
export const needsScopeFacts = (list: ListRow): boolean =>
  list.type === 'percent_adjust' &&
  ((list.adjust_scope.category_ids?.length ?? 0) > 0 ||
    (list.adjust_scope.collection_ids?.length ?? 0) > 0 ||
    (list.adjust_scope.exclude?.collection_ids?.length ?? 0) > 0);

export type ListPrice = {
  amount: bigint;
  entry: EntryRow | null;
  level: 'variant' | 'product' | null;
  min_quantity: number;
};

function basisOf(list: ListRow, listing: ListingInput): bigint | null {
  switch (list.adjust_basis) {
    case 'price':
      return listing.price === null ? null : parseDecimal(listing.price);
    case 'compare_at': {
      const value = listing.compare_at ?? listing.price;
      return value === null ? null : parseDecimal(value);
    }
    case 'cost':
      return listing.cost === null ? null : parseDecimal(listing.cost);
  }
}

const roundList = (x: bigint, list: ListRow, decimals: number) =>
  psychologicalRound(x, list.rounding, decimals);

/** `best_entry`: the entry with the largest `min_quantity` ≤ q. */
function bestEntry(entries: readonly EntryRow[], q: number): EntryRow | null {
  let best: EntryRow | null = null;
  for (const entry of entries) {
    if (entry.min_quantity <= q && (best === null || entry.min_quantity > best.min_quantity))
      best = entry;
  }
  return best;
}

/** The unit price of one entry: its fixed price, or its percent of the basis rounded per list. */
export function entryPrice(
  list: ListRow,
  entry: EntryRow,
  listing: ListingInput,
  decimals: number,
): bigint | null {
  if (entry.price_amount !== null) return parseDecimal(entry.price_amount);
  const basis = basisOf(list, listing);
  if (basis === null || entry.adjust_percent === null) return null;
  return roundList(applyPercent(basis, parseDecimal(entry.adjust_percent)), list, decimals);
}

export type VariantEntries = { variant: EntryRow[]; product: EntryRow[] };

/** `list_price(l, variant, listing, q)` of §8.6; null when the list does not price the variant. */
export function listPrice(
  list: ListRow,
  variant: VariantInput,
  entries: VariantEntries,
  listing: ListingInput,
  q: number,
  decimals: number,
): ListPrice | null {
  const byVariant = bestEntry(entries.variant, q);
  const entry = byVariant ?? bestEntry(entries.product, q);
  if (entry) {
    const amount = entryPrice(list, entry, listing, decimals);
    if (amount === null) return null;
    return {
      amount,
      entry,
      level: byVariant ? 'variant' : 'product',
      min_quantity: entry.min_quantity,
    };
  }
  if (
    list.type === 'percent_adjust' &&
    list.adjust_percent !== null &&
    inScope(list.adjust_scope, variant)
  ) {
    const basis = basisOf(list, listing);
    if (basis === null) return null;
    return {
      amount: roundList(applyPercent(basis, parseDecimal(list.adjust_percent)), list, decimals),
      entry: null,
      level: null,
      min_quantity: 1,
    };
  }
  return null;
}

export type Candidate = {
  list: ListRow;
  price: ListPrice;
  capped: boolean;
  matched_by: 'customer' | 'customer_group' | 'channel_audience';
};

export type ResolveInput = {
  variant: VariantInput;
  listing: ListingInput | null;
  currency: string;
  decimals: number;
  /** Effective, matching lists in priority order (the caller filtered validity, currency, channel, assignment). */
  lists: readonly { list: ListRow; matched_by: Candidate['matched_by'] }[];
  entries: ReadonlyMap<string, VariantEntries>;
  quantity: number;
  /** Units of the variant's product in the cart, for product-basis tiers. */
  productQuantity: number | null;
};

export type ResolveOutcome = {
  resolution: PriceResolution;
  candidates: Candidate[];
  winner: Candidate | null;
};

const fmt = (units: bigint | null, decimals: number) =>
  units === null ? null : formatDecimal(units, decimals);

const EMPTY: VariantEntries = { variant: [], product: [] };

/** Resolves one variant (`price.resolve` of §8.6). `variant_id` is filled by the caller. */
export function resolvePrice(input: ResolveInput): ResolveOutcome {
  const { listing, decimals } = input;
  const unavailable = (): ResolveOutcome => ({
    resolution: {
      variant_id: input.variant.variant_id,
      available: false,
      reason: 'NO_CHANNEL_PRICE',
      currency: input.currency,
      base_unit_price: null,
      list_unit_price: null,
      listing_price: null,
      source: 'channel_listing',
      price_list_id: null,
      price_list_name: null,
      entry_id: null,
      tier_min_quantity: null,
      capped: false,
      report_as_discount: false,
      compare_at: null,
      promotion_policy: null,
      allow_catalogue_promotions: true,
      allow_order_discounts: true,
      next_tier: null,
    },
    candidates: [],
    winner: null,
  });
  if (listing === null || listing.price === null) return unavailable();
  const base = parseDecimal(listing.price);
  const channelPrice = (): PriceResolution => ({
    variant_id: input.variant.variant_id,
    available: true,
    reason: null,
    currency: input.currency,
    base_unit_price: fmt(base, decimals),
    list_unit_price: null,
    listing_price: fmt(base, decimals),
    source: 'channel_listing',
    price_list_id: null,
    price_list_name: null,
    entry_id: null,
    tier_min_quantity: null,
    capped: false,
    report_as_discount: false,
    compare_at:
      listing.compare_at === null ? null : fmt(parseDecimal(listing.compare_at), decimals),
    promotion_policy: null,
    allow_catalogue_promotions: true,
    allow_order_discounts: true,
    next_tier: null,
  });
  // BR-F12-55: gift card denominations are fixed.
  if (input.variant.is_gift_card)
    return { resolution: channelPrice(), candidates: [], winner: null };

  const candidates: Candidate[] = [];
  for (const { list, matched_by } of input.lists.slice(0, 50)) {
    const q =
      list.tier_quantity_basis === 'product' && input.productQuantity !== null
        ? input.productQuantity
        : input.quantity;
    const price = listPrice(
      list,
      input.variant,
      input.entries.get(list.id) ?? EMPTY,
      listing,
      q,
      decimals,
    );
    if (price === null) continue;
    let capped = false;
    if (list.cap_at_base_price && price.amount > base) {
      price.amount = base;
      capped = true;
    }
    candidates.push({ list, price, capped, matched_by });
  }
  const top = candidates[0];
  if (!top) return { resolution: channelPrice(), candidates, winner: null };
  let winner = top;
  for (const candidate of candidates) {
    if (candidate.list.priority !== top.list.priority) break;
    if (
      candidate.price.amount < winner.price.amount ||
      (candidate.price.amount === winner.price.amount && candidate.list.id < winner.list.id)
    )
      winner = candidate;
  }
  const { list, price } = winner;
  const listingPrice = base;
  let compareAt: bigint | null = null;
  if (list.compare_at_mode === 'base_price') {
    compareAt =
      price.amount < listingPrice
        ? listingPrice
        : listing.compare_at === null
          ? null
          : parseDecimal(listing.compare_at);
  } else if (list.compare_at_mode === 'entry') {
    compareAt =
      price.entry?.compare_at_amount === null || price.entry === null
        ? null
        : parseDecimal(price.entry.compare_at_amount);
  }
  const q =
    list.tier_quantity_basis === 'product' && input.productQuantity !== null
      ? input.productQuantity
      : input.quantity;
  const next = nextTier(list, input.entries.get(list.id) ?? EMPTY, listing, q, base, decimals);
  // §8.6.4: markups are never reported as discounts.
  const reportAsDiscount = list.report_as_discount && price.amount < base;
  return {
    resolution: {
      variant_id: input.variant.variant_id,
      available: true,
      reason: null,
      currency: input.currency,
      base_unit_price: fmt(reportAsDiscount ? base : price.amount, decimals),
      list_unit_price: fmt(price.amount, decimals),
      listing_price: fmt(base, decimals),
      source: 'price_list',
      price_list_id: list.id,
      price_list_name: list.storefront_label ?? list.name,
      entry_id: price.entry?.id ?? null,
      tier_min_quantity: price.min_quantity,
      capped: winner.capped,
      report_as_discount: reportAsDiscount,
      compare_at: fmt(compareAt, decimals),
      promotion_policy: list.promotion_policy,
      allow_catalogue_promotions: list.allow_catalogue_promotions,
      allow_order_discounts: list.allow_order_discounts,
      next_tier: next,
    },
    candidates,
    winner,
  };
}

/** The first tier above `q` of the level the list prices the variant at ("buy N more to save"). */
function nextTier(
  list: ListRow,
  entries: VariantEntries,
  listing: ListingInput,
  q: number,
  base: bigint,
  decimals: number,
): { min_quantity: number; unit_price: string } | null {
  const level = entries.variant.length > 0 ? entries.variant : entries.product;
  const above = level
    .filter((entry) => entry.min_quantity > q)
    .sort((a, b) => a.min_quantity - b.min_quantity)[0];
  if (!above) return null;
  let amount = entryPrice(list, above, listing, decimals);
  if (amount === null) return null;
  if (list.cap_at_base_price && amount > base) amount = base;
  return { min_quantity: above.min_quantity, unit_price: formatDecimal(amount, decimals) };
}

/**
 * F12 §8.6.3 – 8.6.4, the contract with F13/F15 (slice F12.9): what a checkout line carries into
 * the discount engine (`DiscountContext.lines[].price_list`) for a list-priced resolution, or null
 * for a channel price. `price_list_id` stays as the resolution gives it (raw or public).
 */
export function discountProvenance(resolution: PriceResolution): {
  price_list_id: string;
  name: string;
  promotion_policy: 'exclusive' | 'stack' | 'best_of';
  allow_order_discounts: boolean;
  report_as_discount: boolean;
  list_unit_price: string;
  listing_unit_price: string;
} | null {
  if (
    resolution.source !== 'price_list' ||
    resolution.price_list_id === null ||
    resolution.promotion_policy === null ||
    resolution.list_unit_price === null ||
    resolution.listing_price === null
  )
    return null;
  return {
    price_list_id: resolution.price_list_id,
    name: resolution.price_list_name ?? '',
    promotion_policy: resolution.promotion_policy,
    allow_order_discounts: resolution.allow_order_discounts,
    report_as_discount: resolution.report_as_discount,
    list_unit_price: resolution.list_unit_price,
    listing_unit_price: resolution.listing_price,
  };
}

/** Decimal places of an amount the caller gave, for the currency check (BR-F12-51). */
export function fitsCurrency(amount: string, decimals: number): boolean {
  const [, fraction = ''] = amount.split('.');
  return fraction.replace(/0+$/, '').length <= decimals;
}

export { ONE as UNIT, parseDecimal, formatDecimal };
