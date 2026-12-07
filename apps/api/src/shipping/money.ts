// Exact decimal arithmetic for shipping prices (01 §6.1): amounts, weights and quantities are
// integers scaled by 10^4; a price is rounded ROUND_HALF_UP at the currency's minor unit.

export const SCALE = 4;
export const ONE = 10n ** BigInt(SCALE);

/** Parses `12.3400` into 4-decimal units. Throws on more than four places or a bad shape. */
export function parseDecimal(value: string): bigint {
  const match = /^(-?)(\d+)(?:\.(\d{1,4})?0*)?$/.exec(value);
  if (!match) throw new Error(`Not a decimal with at most four places: ${value}`);
  const [, sign, whole, fraction = ''] = match;
  const units = BigInt(whole as string) * ONE + BigInt(fraction.padEnd(SCALE, '0'));
  return sign === '-' ? -units : units;
}

/** The units as text with exactly `places` decimals (the value must already be rounded to them). */
export function formatDecimal(units: bigint, places: number): string {
  const negative = units < 0n;
  const abs = negative ? -units : units;
  const whole = abs / ONE;
  const text = (abs % ONE).toString().padStart(SCALE, '0').slice(0, places);
  return `${negative ? '-' : ''}${whole.toString()}${places > 0 ? `.${text}` : ''}`;
}

/** `num / den` rounded half up (away from zero on a tie), den > 0. */
export function divRoundHalfUp(num: bigint, den: bigint): bigint {
  const negative = num < 0n;
  const abs = negative ? -num : num;
  const quotient = (2n * abs + den) / (2n * den);
  return negative ? -quotient : quotient;
}

/** Rounds 4-decimal units to `decimals` places (ROUND_HALF_UP). */
export function roundCurrency(units: bigint, decimals: number): bigint {
  const step = 10n ** BigInt(SCALE - decimals);
  return divRoundHalfUp(units, step) * step;
}

/** `a × b` of two 4-decimal values, as 4-decimal units rounded half up. */
export function mul(a: bigint, b: bigint): bigint {
  return divRoundHalfUp(a * b, ONE);
}

/** ⌈a / b⌉ for a ≥ 0, b > 0. */
export function ceilDiv(a: bigint, b: bigint): bigint {
  return (a + b - 1n) / b;
}

/** More decimals than the currency allows (`13.999` in PLN)? */
export function exceedsDecimals(units: bigint, decimals: number): boolean {
  return units % 10n ** BigInt(SCALE - decimals) !== 0n;
}
