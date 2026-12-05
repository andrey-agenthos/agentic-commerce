// Exact decimal arithmetic on bigints (F06 §5.13.7). Unit conversion and range checks must not
// go through floating point: "39.6 cm" is 15.6 in, and 396.24 mm, to the last digit.

export type Decimal = { readonly n: bigint; readonly s: number };

const TEN = 10n;
const pow10 = (exponent: number): bigint => TEN ** BigInt(exponent);

const DECIMAL_TEXT = /^([+-])?(\d+)(?:\.(\d+))?(?:[eE]([+-]?\d+))?$/;

/** Parses decimal text (`15.6`, `-0.5`, `1e-7`); undefined for anything else, including NaN and Infinity. */
export function parseDecimal(text: string): Decimal | undefined {
  const match = DECIMAL_TEXT.exec(text.trim());
  if (!match) return undefined;
  const [, sign, whole = '0', fraction = '', exponentText] = match;
  const exponent = exponentText === undefined ? 0 : Number(exponentText);
  if (!Number.isSafeInteger(exponent) || Math.abs(exponent) > 60) return undefined;
  let n = BigInt(whole + fraction);
  let s = fraction.length - exponent;
  if (s < 0) {
    n *= pow10(-s);
    s = 0;
  }
  return { n: sign === '-' ? -n : n, s };
}

export function decimal(value: string | number | bigint): Decimal {
  const parsed = parseDecimal(String(value));
  if (!parsed) throw new TypeError(`Not a decimal: ${String(value)}`);
  return parsed;
}

function align(a: Decimal, b: Decimal): [bigint, bigint, number] {
  const s = Math.max(a.s, b.s);
  return [a.n * pow10(s - a.s), b.n * pow10(s - b.s), s];
}

export const add = (a: Decimal, b: Decimal): Decimal => {
  const [x, y, s] = align(a, b);
  return { n: x + y, s };
};
export const sub = (a: Decimal, b: Decimal): Decimal => {
  const [x, y, s] = align(a, b);
  return { n: x - y, s };
};
export const mul = (a: Decimal, b: Decimal): Decimal => ({ n: a.n * b.n, s: a.s + b.s });

export function cmp(a: Decimal, b: Decimal): -1 | 0 | 1 {
  const [x, y] = align(a, b);
  return x < y ? -1 : x > y ? 1 : 0;
}

/** Rounds to `scale` places, half away from zero (HALF_UP as the spec uses it). */
export function round(value: Decimal, scale: number): Decimal {
  if (value.s <= scale) return { n: value.n * pow10(scale - value.s), s: scale };
  const divisor = pow10(value.s - scale);
  const negative = value.n < 0n;
  const magnitude = negative ? -value.n : value.n;
  let quotient = magnitude / divisor;
  if ((magnitude % divisor) * 2n >= divisor) quotient += 1n;
  return { n: negative ? -quotient : quotient, s: scale };
}

/** `a / b` rounded to `scale` places, half away from zero. */
export function div(a: Decimal, b: Decimal, scale: number): Decimal {
  if (b.n === 0n) throw new RangeError('Division by zero.');
  // a/b = (a.n * 10^b.s) / (b.n * 10^a.s); scale the numerator by one extra place to round.
  let numerator = a.n * pow10(b.s) * pow10(scale + 1);
  let denominator = b.n * pow10(a.s);
  if (denominator < 0n) {
    numerator = -numerator;
    denominator = -denominator;
  }
  const negative = numerator < 0n;
  const magnitude = negative ? -numerator : numerator;
  const quotient = magnitude / denominator; // already carries scale + 1 places
  const rounded = (quotient + 5n) / TEN;
  return { n: negative ? -rounded : rounded, s: scale };
}

/** Without trailing zeros in the fraction: 15.60 → "15.6", 2.000 → "2". */
export function canonical(value: Decimal): string {
  const text = toFixed(value, value.s);
  if (!text.includes('.')) return text === '-0' ? '0' : text;
  const trimmed = text.replace(/0+$/, '').replace(/\.$/, '');
  return trimmed === '-0' ? '0' : trimmed;
}

/** Exactly `scale` places; the value must not need more than that (round first). */
export function toFixed(value: Decimal, scale: number): string {
  const rounded = value.s === scale ? value : round(value, scale);
  const negative = rounded.n < 0n;
  const digits = (negative ? -rounded.n : rounded.n).toString().padStart(scale + 1, '0');
  const whole = digits.slice(0, digits.length - scale);
  const fraction = digits.slice(digits.length - scale);
  const text = scale === 0 ? whole : `${whole}.${fraction}`;
  return negative && /[1-9]/.test(text) ? `-${text}` : text;
}

/** Number of fraction digits once trailing zeros are dropped. */
export function scaleOf(value: Decimal): number {
  const text = canonical(value);
  const dot = text.indexOf('.');
  return dot === -1 ? 0 : text.length - dot - 1;
}

export const isInteger = (value: Decimal): boolean => scaleOf(value) === 0;

/** Digits left of the decimal point. */
export function wholeDigits(value: Decimal): number {
  const text = canonical(value).replace('-', '');
  const dot = text.indexOf('.');
  return dot === -1 ? text.length : dot;
}
