import {
  matchesAnyPostal,
  matchesPostal,
  normalizePostal,
  parsePostalPattern,
  type DELIVERY_REASON_CODES,
} from '@commerce/contracts';
import { ceilDiv, divRoundHalfUp, mul, ONE, parseDecimal, roundCurrency } from './money.js';
import { pack, volumeOf, volumetricGrams, type PackageCfg, type PackResult } from './packing.js';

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
  /** The environment's active shipping packages the cart is packed into (§8.7, F17.5). */
  packages: readonly PackageCfg[];
};

export function buildProfile(
  items: readonly ProfileItem[],
  subtotal: bigint,
  packages: readonly PackageCfg[] = [],
): Profile {
  if (items.length === 0) {
    return {
      requires_shipping: false,
      items: [],
      actual_weight: 0n,
      subtotal,
      unit_count: 0,
      line_count: 0,
      dimensions_unknown: false,
      packages,
    };
  }
  return {
    packages,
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
  /** Max parcels per shipment (1–50), or null. */
  max_parcels?: number | null | undefined;
  use_dimensional_weight: boolean;
  dim_divisor: number | null;
  /** The carrier account's divisor, used when the method has none (§8.6). */
  carrier_dim_divisor?: number | null | undefined;
  /** The app of an `external_app` method (F17.6), raw uuid. */
  external_app_id?: string | null | undefined;
  /** The method's carrier account (F17.8): active, and able to quote rates. */
  carrier?: { active: boolean; rates: boolean } | null | undefined;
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

/** The divisor (cm³/kg) of §8.6 when neither the method nor its carrier account gives one. */
const DEFAULT_DIM_DIVISOR = 5000;

const hasParcelLimits = (method: MethodCfg) =>
  method.max_parcel.some((side) => side !== null) || (method.max_parcels ?? null) !== null;

/**
 * §8.6 `m.needs_packing`: parcel limits, dimensional weight, or carrier rates with
 * `package_strategy = pack` (the default).
 */
export function needsPacking(method: MethodCfg): boolean {
  return (
    hasParcelLimits(method) ||
    method.use_dimensional_weight ||
    (method.rate_type === 'carrier_calculated' &&
      (method.rate_config['package_strategy'] ?? 'pack') === 'pack')
  );
}

const packed = new WeakMap<Profile, WeakMap<MethodCfg, PackResult>>();

/** The units of the cart, one per quantity. */
export function unitsOf(profile: Profile) {
  return profile.items.flatMap((item) =>
    Array.from({ length: item.quantity }, () => ({
      variant_id: item.variant_id,
      weight: item.weight,
      dims: item.dims,
    })),
  );
}

/** §8.7 the packing of the cart for a method (its parcel limits), memoized per profile. */
export function packFor(method: MethodCfg, profile: Profile): PackResult {
  let byMethod = packed.get(profile);
  if (!byMethod) {
    byMethod = new WeakMap();
    packed.set(profile, byMethod);
  }
  const cached = byMethod.get(method);
  if (cached) return cached;
  const result = pack(unitsOf(profile), profile.packages, method.max_parcel);
  byMethod.set(method, result);
  return result;
}

export const divisorOf = (method: MethodCfg) =>
  method.dim_divisor ?? method.carrier_dim_divisor ?? DEFAULT_DIM_DIVISOR;

/** §8.6 the dimensional weight of one parcel: its package's outer volume, else its contents. */
export function parcelVolumetric(
  parcel: Extract<PackResult, { ok: true }>['parcels'][number],
  divisor: number,
): bigint {
  const volume = parcel.package ? volumeOf(parcel.package.outer) : parcel.content_volume;
  return volumetricGrams(volume, divisor);
}

/**
 * §8.6 billable weight: the actual weight (plus the tare of the packages when the method packs),
 * or with dimensional weight Σ per parcel `max(gross, outer L×W×H cm³ / divisor kg)`.
 */
export function billableWeight(method: MethodCfg, profile: Profile): bigint {
  if (!needsPacking(method)) return profile.actual_weight;
  const packing = packFor(method, profile);
  // A unit beyond the parcel limits: check 7 refuses the method; weight stays the actual one.
  if (!packing.ok) return profile.actual_weight;
  if (!method.use_dimensional_weight) return profile.actual_weight + packing.tare;
  const divisor = divisorOf(method);
  let total = 0n;
  for (const parcel of packing.parcels) {
    const volumetric = parcelVolumetric(parcel, divisor);
    total += volumetric > parcel.gross_weight ? volumetric : parcel.gross_weight;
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
    case 'carrier_calculated':
      // An inactive account or one without rates is check 10 (the fallback price may stand in).
      if (!method.carrier)
        return { code: 'MISCONFIGURED', details: { missing: 'carrier_account' } };
      break;
    case 'external_app':
      // The app prices its own methods (§8.4 C); the method gates and configures them.
      if (!method.external_app_id) {
        return { code: 'MISCONFIGURED', details: { missing: 'external_app_id' } };
      }
      break;
    default:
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
  // 7 (BR-F17-19): the packing (§8.7) fits the parcel limits and the number of parcels
  if (hasParcelLimits(method)) {
    const packing = packFor(method, profile);
    if (!packing.ok) {
      return { code: 'PARCEL_TOO_LARGE', details: { variant_id: packing.variant_id } };
    }
    const max = method.max_parcels ?? null;
    if (max !== null && packing.parcels.length > max) {
      return {
        code: 'TOO_MANY_PARCELS',
        details: { parcel_count: packing.parcels.length, max_parcels: max },
      };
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
      /** The fallback price stood in for a live carrier rate (BR-F17-24). */
      estimated: boolean;
    }
  | { ok: false; code: 'NO_TIER' | 'CARRIER_UNAVAILABLE' };

const configText = (config: Record<string, unknown>, key: string, fallback: string) => {
  const value = config[key];
  return typeof value === 'string' && /^\d+(\.\d{1,4})?$/.test(value) ? value : fallback;
};

/**
 * §8.5 `apply_markup_rounding`: `a × (1 + markup_percent / 100) + markup_fixed`, then the rounding
 * policy (4-decimal units in, out). `up_to_99` is `⌈a + 0.01⌉ − 0.01`; currencies without minor
 * units round `up_to_99` and `up_to_49_99` up to whole.
 */
export function applyMarkupRounding(
  carrierAmount: bigint,
  config: Record<string, unknown>,
  decimals: number,
): bigint {
  const percent = parseDecimal(configText(config, 'markup_percent', '0'));
  const fixed = parseDecimal(configText(config, 'markup_fixed', '0'));
  let a = carrierAmount + divRoundHalfUp(carrierAmount * percent, 100n * ONE) + fixed;
  if (a < 0n) a = 0n;
  const whole = (units: bigint) => ceilDiv(units, ONE) * ONE;
  const cent = ONE / 100n;
  switch (config['rounding']) {
    case 'up_to_whole':
      return whole(a);
    case 'up_to_99':
      return decimals === 0 ? whole(a) : whole(a + cent) - cent;
    case 'up_to_49_99': {
      if (decimals === 0) return whole(a);
      const base = (a / ONE) * ONE;
      const half = base + ONE / 2n - cent;
      if (a <= half) return half;
      if (a <= base + ONE - cent) return base + ONE - cent;
      return base + ONE + ONE / 2n - cent;
    }
    case 'nearest_whole':
      return divRoundHalfUp(a, ONE) * ONE;
    case 'nearest_0_10':
      return divRoundHalfUp(a, ONE / 10n) * (ONE / 10n);
    default:
      return roundCurrency(a, decimals);
  }
}

/**
 * §8.5 per rate type, in the channel currency's `decimals`. `carrierRate` is the live rate of a
 * `carrier_calculated` method in the channel currency (null when the carrier did not answer).
 */
export function computePrice(
  method: MethodCfg,
  destination: Destination,
  profile: Profile,
  decimals: number,
  carrierRate: bigint | null = null,
): PriceResult {
  const listing = method.listing;
  if (!listing) return { ok: false, code: 'NO_TIER' };
  const weight = billableWeight(method, profile);
  let base: bigint;
  let estimated = false;
  switch (method.rate_type) {
    case 'free':
      return {
        ok: true,
        amount: 0n,
        amount_before_free: 0n,
        free_applied: false,
        estimated: false,
      };
    case 'carrier_calculated': {
      if (carrierRate !== null) {
        base = applyMarkupRounding(carrierRate, method.rate_config, decimals);
        break;
      }
      const onFailure = method.rate_config['on_failure'] ?? 'fallback_price';
      if (onFailure !== 'fallback_price' || listing.fallback_price === null) {
        return { ok: false, code: 'CARRIER_UNAVAILABLE' };
      }
      base = listing.fallback_price;
      estimated = true;
      break;
    }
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
    estimated,
  };
}

/** Does the pattern of a tier or rule compile (guards stored data against hand edits)? */
export function validPattern(text: string): boolean {
  return parsePostalPattern(text).ok;
}

export { matchesPostal, mul };
