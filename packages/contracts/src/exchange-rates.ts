/**
 * Exchange-rate arithmetic and lookup (F05 §8.7, BR-F05-52). Rates are decimal strings with ten
 * decimals; the maths runs on BigInt so no precision is lost to floating point.
 */

const SCALE = 10;
const ONE = 10n ** BigInt(SCALE);

export type RateSettings = {
  base_currency: string | null;
  derive_inverse: boolean;
  derive_cross_via_base: boolean;
};

/** `'4.3'` → 43000000000n (ten decimals). */
export function parseRate(value: string): bigint {
  const match = /^(\d+)(?:\.(\d+))?$/.exec(value.trim());
  if (!match) throw new TypeError(`Not a decimal rate: ${value}`);
  const fraction = (match[2] ?? '').padEnd(SCALE, '0').slice(0, SCALE);
  return BigInt(match[1] as string) * ONE + BigInt(fraction);
}

export function formatRate(value: bigint): string {
  const whole = value / ONE;
  const fraction = (value % ONE).toString().padStart(SCALE, '0');
  return `${whole.toString()}.${fraction}`;
}

function divideRounded(numerator: bigint, denominator: bigint): bigint {
  return (numerator * 2n + denominator) / (denominator * 2n);
}

/** `1 / rate`, rounded to ten decimals. */
export function invertRate(rate: string): string {
  return formatRate(divideRounded(ONE * ONE, parseRate(rate)));
}

/** `a / b` for cross rates through a base currency: quote/base ÷ ... see `lookupRate`. */
export function divideRates(a: string, b: string): string {
  return formatRate(divideRounded(parseRate(a) * ONE, parseRate(b)));
}

export type RateHit = { rate: string; effective_from: Date };

/** Finds the stored rate of a pair at an instant: the latest row with `effective_from <= at`. */
export type FindRate = (base: string, quote: string, at: Date) => Promise<RateHit | null>;

export type RateLookup = { rate: string; effective_from: Date | null; derived: boolean };

export class ExchangeRateNotFoundError extends Error {
  constructor(
    readonly base: string,
    readonly quote: string,
    readonly at: Date,
  ) {
    super(`No exchange rate from ${base} to ${quote} at ${at.toISOString()}.`);
    this.name = 'ExchangeRateNotFoundError';
  }
}

/**
 * `rate(base, quote, at)`: same currency is 1; then the stored row; then the inverse of the
 * opposite pair; then the cross through the settings' base currency. Throws
 * `ExchangeRateNotFoundError` when nothing works.
 */
export async function lookupRate(
  find: FindRate,
  settings: RateSettings,
  base: string,
  quote: string,
  at: Date = new Date(),
): Promise<RateLookup> {
  if (base === quote) return { rate: formatRate(ONE), effective_from: null, derived: false };
  const direct = await find(base, quote, at);
  if (direct) return { rate: direct.rate, effective_from: direct.effective_from, derived: false };
  if (settings.derive_inverse) {
    const opposite = await find(quote, base, at);
    if (opposite) {
      return {
        rate: invertRate(opposite.rate),
        effective_from: opposite.effective_from,
        derived: true,
      };
    }
  }
  const via = settings.base_currency;
  if (settings.derive_cross_via_base && via && via !== base && via !== quote) {
    // base→quote = (via→quote) / (via→base)
    const [viaQuote, viaBase] = await Promise.all([
      lookupRate(find, { ...settings, derive_cross_via_base: false }, via, quote, at).catch(
        () => null,
      ),
      lookupRate(find, { ...settings, derive_cross_via_base: false }, via, base, at).catch(
        () => null,
      ),
    ]);
    if (viaQuote && viaBase) {
      const from =
        viaQuote.effective_from && viaBase.effective_from
          ? viaQuote.effective_from < viaBase.effective_from
            ? viaQuote.effective_from
            : viaBase.effective_from
          : (viaQuote.effective_from ?? viaBase.effective_from);
      return {
        rate: divideRates(viaQuote.rate, viaBase.rate),
        effective_from: from,
        derived: true,
      };
    }
  }
  throw new ExchangeRateNotFoundError(base, quote, at);
}

/** BR-F05-54: a rate more than 10 % away from the previous one for the pair. */
export function isAnomaly(previous: string | null, next: string): boolean {
  if (previous === null) return false;
  const before = parseRate(previous);
  const after = parseRate(next);
  const difference = after > before ? after - before : before - after;
  return difference * 10n > before;
}
