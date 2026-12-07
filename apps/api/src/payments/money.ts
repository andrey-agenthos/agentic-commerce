import { paymentError } from '@commerce/contracts';
import { db, sql } from '@commerce/db';

// Exact money arithmetic for payments (01 §5, F16 §8.16): amounts are integers scaled by 10^4
// (numeric(19,4)); minor units follow the currency's exponent, overridable per gateway.

export const SCALE = 4;
export const ONE = 10n ** BigInt(SCALE);

/** Parses `12.3400` into 4-decimal units. Throws on more than four places or a bad shape. */
export function parseAmount(value: string): bigint {
  const match = /^(-?)(\d+)(?:\.(\d{1,4})?0*)?$/.exec(value);
  if (!match) throw new Error(`Not a decimal with at most four places: ${value}`);
  const [, sign, whole, fraction = ''] = match;
  const units = BigInt(whole as string) * ONE + BigInt(fraction.padEnd(SCALE, '0'));
  return sign === '-' ? -units : units;
}

/** 4-decimal units as text with `places` decimals (truncating digits beyond them). */
export function formatAmount(units: bigint, places: number): string {
  const negative = units < 0n;
  const abs = negative ? -units : units;
  const whole = abs / ONE;
  const fraction = (abs % ONE).toString().padStart(SCALE, '0').slice(0, places);
  return `${negative ? '-' : ''}${whole.toString()}${places > 0 ? `.${fraction}` : ''}`;
}

/** Units as numeric(19,4) text for the database. */
export const toNumeric = (units: bigint) => formatAmount(units, SCALE);

/** The number of decimals of a currency (`currency.decimals`, F05); 2 when unknown. */
export async function currencyDecimals(code: string): Promise<number> {
  const rows = await db.execute<{ decimals: number }>(
    sql`select decimals from currency where code = ${code} limit 1`,
  );
  return rows.rows[0]?.decimals ?? 2;
}

/** §8.16 `exponent(currency, gateway)`: a gateway override wins over the currency's decimals. */
export function exponentOf(
  currency: string,
  decimals: number,
  capabilities: Record<string, unknown> | null | undefined,
): number {
  const overrides = capabilities?.['currency_exponent_overrides'];
  if (overrides && typeof overrides === 'object') {
    const value = (overrides as Record<string, unknown>)[currency];
    if (typeof value === 'number' && Number.isInteger(value) && value >= 0 && value <= 4) {
      return value;
    }
  }
  return decimals;
}

/**
 * §8.16 `to_minor`: the amount in minor units of the exponent; an amount with more decimals than
 * the exponent allows is AMOUNT_PRECISION_INVALID (BR-F16-10).
 */
export function toMinor(units: bigint, exponent: number, field = 'amount'): bigint {
  const step = 10n ** BigInt(SCALE - exponent);
  if (units % step !== 0n) {
    throw paymentError('AMOUNT_PRECISION_INVALID', field, { decimals: exponent });
  }
  return units / step;
}

/** §8.16 `from_minor`. */
export function fromMinor(minor: bigint, exponent: number): bigint {
  return minor * 10n ** BigInt(SCALE - exponent);
}

export const minOf = (a: bigint, b: bigint) => (a < b ? a : b);
export const maxOf = (a: bigint, b: bigint) => (a > b ? a : b);
