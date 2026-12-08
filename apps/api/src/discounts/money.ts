import {
  HUNDRED_PERCENT,
  divRoundHalfUp,
  formatDecimal,
  parseDecimal,
  roundCurrency,
} from '../taxes/engine/money.js';

// Exact money arithmetic of the discount engine (01 §5, §6.1). Amounts and percentages are integers
// scaled by 10^4 (the internal precision); every derived amount is rounded ROUND_HALF_UP to the
// currency's minor unit, once, at the points 01 §6.1 names: the unit price after each discount
// step, the line total, and each allocation.

export { HUNDRED_PERCENT, formatDecimal, parseDecimal };

/** 4-decimal units of a decimal string; `null` stays `null`. */
export const units = (value: string | null | undefined): bigint | null =>
  value === null || value === undefined ? null : parseDecimal(trimDecimal(value));

/** `12.340000` (numeric(20,6) or a long input) → at most four places; extra places must be zeros. */
function trimDecimal(value: string): string {
  const match = /^(-?\d+)(?:\.(\d*))?$/.exec(value);
  if (!match) return value;
  const [, whole = '0', fraction = ''] = match;
  const kept = fraction.slice(0, 4);
  return kept.length > 0 ? `${whole}.${kept}` : whole;
}

/** A number of units rounded to the minor unit of a currency with `decimals` places. */
export const roundMinor = (amount: bigint, decimals: number): bigint =>
  roundCurrency(amount, 1n, decimals);

/** `amount × percent / 100` rounded to the minor unit (`percent` in 4-decimal units: 20 % = 200000n). */
export const percentOf = (amount: bigint, percent: bigint, decimals: number): bigint =>
  roundCurrency(amount * percent, HUNDRED_PERCENT, decimals);

/** Units as text with the currency's places (the API shape of an amount). */
export const money = (amount: bigint, decimals: number): string =>
  formatDecimal(roundMinor(amount, decimals), decimals);

/** Units as numeric(19,4) text (the database shape). */
export const numeric = (amount: bigint): string => formatDecimal(amount, 4);

export const min = (a: bigint, b: bigint): bigint => (a < b ? a : b);
export const max = (a: bigint, b: bigint): bigint => (a > b ? a : b);
export const sum = (values: readonly bigint[]): bigint =>
  values.reduce((acc, value) => acc + value, 0n);

export { divRoundHalfUp };

/**
 * 01 §6.1 / F13 §8.6.5 allocation: `amount` over `weights` proportionally, each share rounded half
 * up to the minor unit; the remainder goes to the largest weight (ties: the earlier index, i.e. the
 * lower `sort_index`). A share never exceeds its weight: the excess moves to the next largest weight
 * that still has room, deterministically. Σ shares = amount exactly (amount ≤ Σ weights).
 */
export function allocate(amount: bigint, weights: readonly bigint[], decimals: number): bigint[] {
  const total = sum(weights);
  if (total === 0n || amount === 0n) return weights.map(() => 0n);
  if (amount > total) throw new RangeError('allocation exceeds the weights');
  const shares = weights.map((weight) => roundCurrency(amount * weight, total, decimals));
  const order = weights
    .map((weight, index) => ({ weight, index }))
    .sort((a, b) => (a.weight === b.weight ? a.index - b.index : a.weight > b.weight ? -1 : 1))
    .map((entry) => entry.index);
  const largest = order[0] ?? 0;
  shares[largest] = (shares[largest] ?? 0n) + (amount - sum(shares));
  // Overflow (a share above its weight, or a negative share after a negative remainder) moves along
  // the order of weights until every share fits.
  for (let pass = 0; pass < weights.length; pass += 1) {
    let moved = false;
    for (const index of order) {
      const weight = weights[index] ?? 0n;
      const share = shares[index] ?? 0n;
      if (share > weight) {
        const excess = share - weight;
        shares[index] = weight;
        const target = order.find((other) => (shares[other] ?? 0n) < (weights[other] ?? 0n));
        if (target === undefined) throw new RangeError('allocation exceeds the weights');
        shares[target] = (shares[target] ?? 0n) + excess;
        moved = true;
      } else if (share < 0n) {
        shares[index] = 0n;
        const target = order.find(
          (other) => (shares[other] ?? 0n) + share >= 0n && other !== index,
        );
        if (target === undefined) throw new RangeError('allocation below zero');
        shares[target] = (shares[target] ?? 0n) + share;
        moved = true;
      }
    }
    if (!moved) break;
  }
  return shares;
}
