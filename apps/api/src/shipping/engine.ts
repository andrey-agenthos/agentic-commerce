import {
  matchesAnyPostal,
  matchesPostal,
  normalizePostal,
  parsePostalPattern,
  type DELIVERY_REASON_CODES,
} from '@commerce/contracts';
import { ceilDiv, mul, ONE, roundCurrency } from './money.js';

// F17 §8.3–8.6 as pure functions: the shipment profile of a cart, the eligibility checks 1–7 of
// §8.4.1 and the price of a method per rate type. No database access here.

export type ReasonCode = (typeof DELIVERY_REASON_CODES)[number];

export type ProfileItem = {
  product_id: string;
  variant_id: string;
  quantity: number;
  /** Grams, 4-decimal units (0 when unknown, E7). */
  weight: bigint;
  /** Longest, middle, shortest side in mm (4-decimal units), or null when unknown. */
  dims: [bigint, bigint, bigint] | null;
};

export type Profile = {
  requires_shipping: boolean;
  items: ProfileItem[];
  actual_weight: bigint;
  /** Subtotal after discounts in the channel's entered basis, 4-decimal units. */
  subtotal: bigint;
  unit_count: number;
  line_count: number;
  dimensions_unknown: boolean;
};

export function buildProfile(items: readonly ProfileItem[], subtotal: bigint): Profile {
  if (items.length === 0) {
    return {
      requires_shipping: false,
      items: [],
      actual_weight: 0n,
      subtotal,
      unit_count: 0,
      line_count: 0,
      dimensions_unknown: false,
    };
  }
  return {
    requires_shipping: true,
    items: [...items],
    actual_weight: items.reduce((sum, item) => sum + item.weight * BigInt(item.quantity), 0n),
    subtotal,
    unit_count: items.reduce((sum, item) => sum + item.quantity, 0),
    line_count: items.length,
    dimensions_unknown: items.some((item) => item.dims === null),
  };
}

export type ListingCfg = {
  channel_id: string;
  currency: string;
  price: bigint | null;
  additional_item: bigint | null;
  min_order_value: bigint | null;
  max_order_value: bigint | null;
  free_above: bigint | null;
  handling_fee: bigint | null;
  fallback_price: bigint | null;
  is_enabled: boolean;
};

export type TierCfg = {
  basis: 'weight' | 'price' | 'quantity';
  min: bigint;
  max: bigint | null;
  country: string | null;
  subdivision: string | null;
  postal: string | null;
  price: bigint;
  per_unit_amount: bigint | null;
  per_unit_size: bigint | null;
  sort: number;
};

export type PostalRuleCfg = {
  country: string | null;
  inclusion: 'include' | 'exclude';
  pattern: string;
};

export type MethodCfg = {
  id: string;
  rate_type: string;
  fulfillment_type: string;
  rate_config: Record<string, unknown>;
  min_weight: bigint | null;
  max_weight: bigint | null;
  max_parcel: [bigint | null, bigint | null, bigint | null];
  use_dimensional_weight: boolean;
  dim_divisor: number | null;
  excluded_product_ids: ReadonlySet<string>;
  postal_rules: PostalRuleCfg[];
  /** The channel's listing, tiers of this channel. */
  listing: ListingCfg | undefined;
  tiers: TierCfg[];
};

export type Destination = {
  country: string;
  country_area?: string | null | undefined;
  postal_code?: string | null | undefined;
};

export type Reason = { code: ReasonCode; details?: Record<string, unknown> };

/** 4-decimal units of the divisor-based default of §3 when neither method nor carrier gives one. */
const DEFAULT_DIM_DIVISOR = 5000;

/**
 * §8.6 billable weight, without packing (F17.5 adds boxes and tare): the actual weight, or per unit
 * `max(actual, L×W×H cm³ / divisor kg)` when the method uses dimensional weight and the unit has dimensions.
 */
export function billableWeight(method: MethodCfg, profile: Profile): bigint {
  if (!method.use_dimensional_weight) return profile.actual_weight;
  const divisor = BigInt(method.dim_divisor ?? DEFAULT_DIM_DIVISOR);
  let total = 0n;
  for (const item of profile.items) {
    let unit = item.weight;
    if (item.dims) {
      // mm³ → cm³ is /1000, kg → g is ×1000: grams = L×W×H (mm³) / divisor; dims are 4-decimal units.
      const volume = (item.dims[0] * item.dims[1] * item.dims[2]) / (ONE * ONE);
      const volumetric = volume / divisor;
      // carriers round volumetric weight up to whole grams
      const rounded = ceilDiv(volumetric, ONE) * ONE;
      if (rounded > unit) unit = rounded;
    }
    total += unit * BigInt(item.quantity);
  }
  return total;
}

/** The first tier of a basis whose range holds `value` (min inclusive, max exclusive). */
export function pickTier(tiers: readonly TierCfg[], basis: TierCfg['basis'], value: bigint) {
  return [...tiers]
    .filter((tier) => tier.basis === basis)
    .sort((a, b) => (a.min < b.min ? -1 : a.min > b.min ? 1 : 0))
    .find((tier) => tier.min <= value && (tier.max === null || value < tier.max));
}

function tierMatchesDestination(tier: TierCfg, destination: Destination): boolean {
  if (tier.country !== null && tier.country !== destination.country.toUpperCase()) return false;
  if (tier.subdivision !== null) {
    const area = destination.country_area ?? '';
    if (
      tier.subdivision !== area &&
      tier.subdivision !== `${destination.country.toUpperCase()}-${area}`
    ) {
      return false;
    }
  }
  if (tier.postal !== null) {
    if (!destination.postal_code) return false;
    if (!matchesAnyPostal([tier.postal], destination.postal_code)) return false;
  }
  return true;
}

/** §8.5 `table_tier`: the most specific destination first (postal > region > country > any). */
export function pickTableTier(
  tiers: readonly TierCfg[],
  basis: TierCfg['basis'],
  destination: Destination,
  value: bigint,
) {
  const candidates = tiers.filter(
    (tier) =>
      tier.basis === basis &&
      tier.min <= value &&
      (tier.max === null || value < tier.max) &&
      tierMatchesDestination(tier, destination),
  );
  const rank = (tier: TierCfg) =>
    (tier.postal === null ? 0 : 4) +
    (tier.subdivision === null ? 0 : 2) +
    (tier.country === null ? 0 : 1);
  return candidates.sort((a, b) => rank(b) - rank(a) || a.sort - b.sort)[0];
}

/** §8.5 `tier_price`: the base price plus the increment above `min_value`. */
export function tierPrice(tier: TierCfg, value: bigint): bigint {
  if (tier.per_unit_amount === null || tier.per_unit_size === null) return tier.price;
  const units = ceilDiv(value - tier.min, tier.per_unit_size);
  return tier.price + units * tier.per_unit_amount;
}

export function tierBasisOf(method: MethodCfg): TierCfg['basis'] | undefined {
  switch (method.rate_type) {
    case 'weight_based':
      return 'weight';
    case 'price_based':
      return 'price';
    case 'table': {
      const dimension = method.rate_config['dimension'];
      return dimension === 'price' || dimension === 'quantity' ? dimension : 'weight';
    }
    default:
      return undefined;
  }
}

/** §8.4.1 checks 1–7; the first failing check is returned. Checks 8–10 belong to F17.3, F17.4, F17.12 and F17.8. */
export function eligibility(
  method: MethodCfg,
  destination: Destination,
  profile: Profile,
): Reason | null {
  const listing = method.listing;
  // 1
  if (!listing?.is_enabled) return { code: 'NOT_IN_CHANNEL' };
  // 2 (BR-F17-10)
  switch (method.rate_type) {
    case 'flat':
    case 'per_item':
      if (listing.price === null) return { code: 'MISCONFIGURED', details: { missing: 'price' } };
      break;
    case 'weight_based':
    case 'price_based':
    case 'table': {
      const basis = tierBasisOf(method);
      if (!method.tiers.some((tier) => tier.basis === basis)) {
        return { code: 'MISCONFIGURED', details: { missing: 'tiers' } };
      }
      break;
    }
    case 'free':
      break;
    default:
      // carrier_calculated and external_app arrive with F17.8 and F17.6
      return { code: 'MISCONFIGURED', details: { missing: 'rate_type_not_available' } };
  }
  // 3 (BR-F17-17): excludes win; include rules need a matching postal code
  const postal = destination.postal_code ? normalizePostal(destination.postal_code) : '';
  const applicable = method.postal_rules.filter(
    (rule) => rule.country === null || rule.country === destination.country.toUpperCase(),
  );
  const excludes = applicable
    .filter((rule) => rule.inclusion === 'exclude')
    .map((rule) => rule.pattern);
  const includes = applicable
    .filter((rule) => rule.inclusion === 'include')
    .map((rule) => rule.pattern);
  if (postal !== '' && matchesAnyPostal(excludes, postal)) return { code: 'POSTAL_EXCLUDED' };
  if (includes.length > 0 && (postal === '' || !matchesAnyPostal(includes, postal))) {
    return { code: 'POSTAL_NOT_INCLUDED' };
  }
  // 4 (BR-F17-16)
  const excluded = profile.items.filter((item) => method.excluded_product_ids.has(item.product_id));
  if (excluded.length > 0) {
    return {
      code: 'PRODUCT_EXCLUDED',
      details: { product_ids: [...new Set(excluded.map((item) => item.product_id))] },
    };
  }
  // 5 (BR-F17-14): inclusive limits
  if (listing.min_order_value !== null && profile.subtotal < listing.min_order_value) {
    return {
      code: 'ORDER_VALUE_TOO_LOW',
      details: { minimum: listing.min_order_value.toString() },
    };
  }
  if (listing.max_order_value !== null && profile.subtotal > listing.max_order_value) {
    return {
      code: 'ORDER_VALUE_TOO_HIGH',
      details: { maximum: listing.max_order_value.toString() },
    };
  }
  // 6 (BR-F17-15)
  const weight = billableWeight(method, profile);
  if (
    (method.min_weight !== null && weight < method.min_weight) ||
    (method.max_weight !== null && weight > method.max_weight)
  ) {
    return { code: 'WEIGHT_OUT_OF_RANGE', details: { billable_weight: weight.toString() } };
  }
  // 7 (BR-F17-19): every unit with known dimensions must fit the parcel limits
  const [maxL, maxW, maxH] = method.max_parcel;
  if (maxL !== null || maxW !== null || maxH !== null) {
    for (const item of profile.items) {
      if (!item.dims) continue;
      const [l, w, h] = item.dims;
      if (
        (maxL !== null && l > maxL) ||
        (maxW !== null && w > maxW) ||
        (maxH !== null && h > maxH)
      ) {
        return { code: 'PARCEL_TOO_LARGE', details: { variant_id: item.variant_id } };
      }
    }
  }
  return null;
}

export type PriceResult =
  | {
      ok: true;
      amount: bigint;
      amount_before_free: bigint;
      free_applied: boolean;
    }
  | { ok: false; code: 'NO_TIER' };

/** §8.5 for the simple rate types, in the channel currency's `decimals`. */
export function computePrice(
  method: MethodCfg,
  destination: Destination,
  profile: Profile,
  decimals: number,
): PriceResult {
  const listing = method.listing;
  if (!listing) return { ok: false, code: 'NO_TIER' };
  const weight = billableWeight(method, profile);
  let base: bigint;
  switch (method.rate_type) {
    case 'free':
      return { ok: true, amount: 0n, amount_before_free: 0n, free_applied: false };
    case 'flat':
      base = listing.price ?? 0n;
      break;
    case 'per_item': {
      const count =
        method.rate_config['count_mode'] === 'lines' ? profile.line_count : profile.unit_count;
      const first = listing.price ?? 0n;
      const extra = listing.additional_item ?? first;
      base = first + BigInt(Math.max(0, count - 1)) * extra;
      break;
    }
    case 'weight_based': {
      const tier = pickTier(method.tiers, 'weight', weight);
      if (!tier) return { ok: false, code: 'NO_TIER' };
      base = tierPrice(tier, weight);
      break;
    }
    case 'price_based': {
      const tier = pickTier(method.tiers, 'price', profile.subtotal);
      if (!tier) return { ok: false, code: 'NO_TIER' };
      base = tierPrice(tier, profile.subtotal);
      break;
    }
    case 'table': {
      const basis = tierBasisOf(method) ?? 'weight';
      const value =
        basis === 'weight'
          ? weight
          : basis === 'price'
            ? profile.subtotal
            : BigInt(profile.unit_count) * ONE;
      const tier = pickTableTier(method.tiers, basis, destination, value);
      if (!tier) return { ok: false, code: 'NO_TIER' };
      base = tierPrice(tier, value);
      break;
    }
    default:
      return { ok: false, code: 'NO_TIER' };
  }
  const amount = base + (listing.handling_fee ?? 0n);
  const before = roundCurrency(amount, decimals);
  const free = listing.free_above !== null && profile.subtotal >= listing.free_above;
  return {
    ok: true,
    amount: free ? 0n : before,
    amount_before_free: before,
    free_applied: free,
  };
}

/** Does the pattern of a tier or rule compile (guards stored data against hand edits)? */
export function validPattern(text: string): boolean {
  return parsePostalPattern(text).ok;
}

export { matchesPostal, mul };
