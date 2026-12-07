import type { AvailabilityStateValue } from '@commerce/contracts';

// F10 §8.1 row quantities, §8.3 availability and §8.18 storefront display: the pure rules. The
// engine (availability.ts) loads the facts and calls these; nothing here touches the database.

/** An unlimited quantity (backorder without a limit, a preorder without a threshold). */
export const INF = Number.POSITIVE_INFINITY;

export type BackorderPolicy = 'disallow' | 'allow' | 'allow_with_limit';
export type DisplayMode = 'exact' | 'low_stock_hint' | 'in_out_only';

/** The channel settings the rules read. */
export type ChannelRules = {
  backorderPolicy: BackorderPolicy;
  backorderLimitDefault: number | null;
  lowStockThresholdDefault: number;
};

/** One stock row as §8.1 reads it. */
export type RowFacts = {
  onHand: number;
  allocated: number;
  reserved: number;
  safetyStock: number;
  lowStockThreshold: number | null;
  allowBackorder: boolean | null;
  backorderLimit: number | null;
};

/** `available(row)` = on_hand − allocated − reserved. */
export const availableOf = (row: RowFacts) => row.onHand - row.allocated - row.reserved;

/** `sellable(row)` and, for staff, `sellable_for_staff(row)` (may consume safety stock). */
export const sellableOfRow = (row: RowFacts, forStaff = false) =>
  Math.max(0, forStaff ? availableOf(row) : availableOf(row) - row.safetyStock);

/** `backorder_limit(row, channel)`: 0 = none, `INF` = no limit. */
export function backorderLimitOf(row: RowFacts, channel: ChannelRules): number {
  if (row.allowBackorder === false) return 0;
  if (row.allowBackorder === true) return row.backorderLimit ?? INF;
  if (channel.backorderPolicy === 'disallow') return 0;
  if (channel.backorderPolicy === 'allow') return row.backorderLimit ?? INF;
  return row.backorderLimit ?? channel.backorderLimitDefault ?? INF;
}

/** `backorder_headroom(row, channel)` given what is already backordered on the row. */
export function backorderHeadroomOf(
  row: RowFacts,
  channel: ChannelRules,
  backordered: number,
): number {
  const limit = backorderLimitOf(row, channel);
  return limit === INF ? INF : Math.max(0, limit - backordered);
}

/**
 * `threshold(variant, channel)`: the channel default, unless every contributing row has its own
 * threshold, in which case the sum of those.
 */
export function thresholdOf(
  rows: readonly RowFacts[],
  channel: ChannelRules,
): { value: number; source: 'channel_default' | 'row_overrides' } {
  if (rows.length > 0 && rows.every((row) => row.lowStockThreshold !== null)) {
    return {
      value: rows.reduce((sum, row) => sum + (row.lowStockThreshold ?? 0), 0),
      source: 'row_overrides',
    };
  }
  return { value: channel.lowStockThresholdDefault, source: 'channel_default' };
}

/** The state of a stocked variant: sellable beats backorder headroom beats out of stock. */
export function stockState(
  sellable: number,
  headroom: number,
  threshold: number,
): AvailabilityStateValue {
  if (sellable > 0) return sellable <= threshold ? 'low_stock' : 'in_stock';
  return headroom > 0 ? 'backorder' : 'out_of_stock';
}

export type Computed = {
  state: AvailabilityStateValue;
  /** Σ sellable, null where it is not a number (untracked, unlimited preorder). */
  quantity: number | null;
  /** Remaining backorder headroom; `INF` is unlimited. */
  backorder: number;
  isAvailable: boolean;
  /** `INF` is unlimited. */
  maxPurchasable: number;
};

export const finite = (value: number): number | null => (value === INF ? null : value);

export type BundleInput = { quantity: number; computed: Computed };

/**
 * `bundle_availability`: the units of the bundle each required component allows (`floor(max / q)`),
 * the smallest wins; the state follows the components (BR-F10-52, BR-F10-53).
 */
export function bundleComputed(
  components: readonly BundleInput[],
  lowStockThreshold: number,
): Computed {
  let units = INF;
  let sellableUnits = INF;
  for (const { quantity, computed } of components) {
    const perComponent =
      computed.maxPurchasable === INF ? INF : Math.floor(computed.maxPurchasable / quantity);
    units = Math.min(units, perComponent);
    const sellable = computed.quantity === null ? INF : Math.floor(computed.quantity / quantity);
    sellableUnits = Math.min(sellableUnits, sellable);
  }
  const states = components.map((entry) => entry.computed.state);
  let state: AvailabilityStateValue;
  if (components.length === 0 || units === 0) state = 'out_of_stock';
  else if (states.includes('preorder')) state = 'preorder';
  else if (states.includes('backorder') && sellableUnits === 0) state = 'backorder';
  else if (units <= lowStockThreshold) state = 'low_stock';
  else if (states.every((candidate) => candidate === 'not_tracked')) state = 'not_tracked';
  else state = 'in_stock';
  return {
    state,
    quantity: finite(units),
    backorder:
      state === 'backorder' ? Math.max(0, units - (sellableUnits === INF ? 0 : sellableUnits)) : 0,
    isAvailable: units > 0,
    maxPurchasable: units,
  };
}

// ---------------------------------------------------------------------------------------------
// §8.18 storefront display

export const DISPLAY_QUANTITY_CAP = 9999;

export type ShopperStock = {
  stock_status: AvailabilityStateValue;
  is_available: boolean;
  quantity_available: number | null;
  is_low_stock: boolean;
  max_quantity_per_checkout: number | null;
  backorder: boolean;
};

/**
 * What a shopper sees (§8.18): `exact` shows the quantity, `low_stock_hint` only while the state is
 * `low_stock`, `in_out_only` never (low stock reads as in stock, an untracked variant as in stock).
 * `variantMax` is the variant's own per-order maximum (F07).
 */
export function shopperView(
  computed: Computed,
  mode: DisplayMode,
  variantMax: number | null,
): ShopperStock {
  const cap = (value: number | null) =>
    value === null ? null : Math.min(value, DISPLAY_QUANTITY_CAP);
  let status = computed.state;
  let quantity: number | null = null;
  if (mode === 'exact') {
    quantity = cap(computed.quantity);
  } else if (mode === 'low_stock_hint') {
    quantity = computed.state === 'low_stock' ? cap(computed.quantity) : null;
  } else {
    if (status === 'low_stock' || status === 'not_tracked') status = 'in_stock';
  }
  const stockMax = mode === 'exact' ? cap(finite(computed.maxPurchasable)) : null;
  const limits = [stockMax, variantMax].filter((value): value is number => value !== null);
  return {
    stock_status: status,
    is_available: computed.isAvailable,
    quantity_available: quantity,
    is_low_stock: mode !== 'in_out_only' && computed.state === 'low_stock',
    max_quantity_per_checkout: limits.length === 0 ? null : Math.min(...limits),
    backorder: computed.state === 'backorder',
  };
}
