// Exact decimal arithmetic for the tax engine (F12 §8, 01 §6.1): amounts and rates are integers
// scaled by 10^4 (the internal precision of 01 §6.1), every division rounds ROUND_HALF_UP at the
// currency's minor unit and nowhere else.

/** 10^4: `1.0000` is `10000n`. */
export const SCALE = 4;
const ONE = 10n ** BigInt(SCALE);
/** 100 percent in the scale of a rate. */
export const HUNDRED_PERCENT = 100n * ONE;

/** Parses `-12.3400` into 4-decimal units. Throws on more than four decimals. */
export function parseDecimal(value: string): bigint {
  const match = /^(-?)(\d+)(?:\.(\d{1,4}))?$/.exec(value);
  if (!match) throw new Error(`Not a decimal with at most four places: ${value}`);
  const [, sign, whole, fraction = ''] = match;
  const units = BigInt(whole as string) * ONE + BigInt(fraction.padEnd(SCALE, '0'));
  return sign === '-' ? -units : units;
}

/** `decimals` places of an amount already rounded to that many places. */
export function formatDecimal(units: bigint, places: number): string {
  const negative = units < 0n;
  const abs = negative ? -units : units;
  const whole = abs / ONE;
  const text = (abs % ONE).toString().padStart(SCALE, '0').slice(0, places);
  return `${negative ? '-' : ''}${whole.toString()}${places > 0 ? `.${text}` : ''}`;
}

/** Rates are shown with their four places (`19.0000`). */
export const formatRate = (units: bigint) => formatDecimal(units, SCALE);

/** `num / den` rounded half up (away from zero on a tie), den > 0. */
export function divRoundHalfUp(num: bigint, den: bigint): bigint {
  const negative = num < 0n;
  const abs = negative ? -num : num;
  const quotient = (2n * abs + den) / (2n * den);
  return negative ? -quotient : quotient;
}

/** `num / den` (4-decimal units) rounded to the currency's minor unit, as 4-decimal units. */
export function roundCurrency(num: bigint, den: bigint, decimals: number): bigint {
  const unit = 10n ** BigInt(SCALE - decimals);
  return divRoundHalfUp(num, den * unit) * unit;
}

/** Splits `total` over `weights` proportionally; the rounding remainder goes to the largest weight. */
export function allocate(total: bigint, weights: readonly bigint[], decimals: number): bigint[] {
  const sum = weights.reduce((acc, weight) => acc + weight, 0n);
  if (sum === 0n) return weights.map(() => 0n);
  const shares = weights.map((weight) => roundCurrency(total * weight, sum, decimals));
  const remainder = total - shares.reduce((acc, share) => acc + share, 0n);
  if (remainder !== 0n) {
    let largest = 0;
    for (const [index, weight] of weights.entries()) {
      if (weight > (weights[largest] ?? 0n)) largest = index;
    }
    shares[largest] = (shares[largest] ?? 0n) + remainder;
  }
  return shares;
}

/** Gross → net at `rate`: `round_c(amount × 100 / (100 + rate))` (F12 §8.3, BR-F12-12). */
export function grossToNet(amount: bigint, rate: bigint, decimals: number): bigint {
  return roundCurrency(amount * HUNDRED_PERCENT, HUNDRED_PERCENT + rate, decimals);
}

/** Net → gross at `rate`: `round_c(amount × (100 + rate) / 100)`. */
export function netToGross(amount: bigint, rate: bigint, decimals: number): bigint {
  return roundCurrency(amount * (HUNDRED_PERCENT + rate), HUNDRED_PERCENT, decimals);
}
