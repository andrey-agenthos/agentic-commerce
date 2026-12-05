/** Parsing and display of decimal money strings; pure, so the rules are unit-testable. */

export type MoneyParse = { ok: true; canonical: string } | { ok: false };

/** The decimal separator of the viewer's locale, found by formatting 1.1. */
export function decimalSeparator(formatted: string): string {
  return /[^\d]/.exec(formatted)?.[0] ?? '.';
}

/**
 * Reads what the user typed into a canonical decimal string ("12.5", always a dot). Rejects more
 * decimals than the currency has, and a minus sign when negatives are not allowed. An empty field
 * is the empty amount.
 */
export function parseMoney(
  raw: string,
  options: { separator: string; decimals: number; allowNegative: boolean },
): MoneyParse {
  const text = raw.replace(/\s/g, '');
  if (text === '') return { ok: true, canonical: '' };
  const negative = text.startsWith('-');
  if (negative && !options.allowNegative) return { ok: false };
  const body = negative ? text.slice(1) : text;
  const parts = body.split(options.separator);
  if (parts.length > 2) return { ok: false };
  const [whole = '', fraction = ''] = parts;
  if (!/^\d*$/.test(whole) || !/^\d*$/.test(fraction)) return { ok: false };
  if (fraction.length > options.decimals) return { ok: false };
  if (whole === '' && fraction === '') return { ok: true, canonical: negative ? '-' : '' };
  const canonicalWhole = whole.replace(/^0+(?=\d)/, '') || '0';
  const canonical = `${negative ? '-' : ''}${canonicalWhole}${fraction === '' ? '' : `.${fraction}`}`;
  return { ok: true, canonical };
}

/** Shows a canonical amount with the locale's separator and no more digits than were typed. */
export function displayMoney(canonical: string, separator: string): string {
  return canonical.replace('.', separator);
}

/** Pads to the currency's decimals once the user leaves the field ("12.5" → "12.50"). */
export function padMoney(canonical: string, decimals: number): string {
  if (canonical === '' || canonical === '-') return '';
  const [whole = '0', fraction = ''] = canonical.split('.');
  return decimals === 0 ? whole : `${whole}.${fraction.padEnd(decimals, '0')}`;
}
