// F26 §6.4 formatting library (BR-F26-30): the one place text-bearing numbers, money, dates and
// lists are formatted. A thin layer over CLDR through `Intl`; no dependency.

export interface FormatOptions {
  /** BCP 47 tag of the formatting locale (BR-F26-12), may carry `-u-nu-latn`. */
  readonly locale: string;
  /** IANA zone the viewer sees dates in. Defaults to UTC. */
  readonly timeZone?: string;
}

export type MoneyDisplay = 'symbol' | 'code' | 'narrow';
export type DateStyle = 'short' | 'medium' | 'long' | 'full';

const MAX_CACHE = 200;

function cached<T>(cache: Map<string, T>, key: string, make: () => T): T {
  const hit = cache.get(key);
  if (hit !== undefined) return hit;
  const created = make();
  if (cache.size >= MAX_CACHE) cache.clear();
  cache.set(key, created);
  return created;
}

const numberFormats = new Map<string, Intl.NumberFormat>();
const dateFormats = new Map<string, Intl.DateTimeFormat>();
const listFormats = new Map<string, Intl.ListFormat>();
const relativeFormats = new Map<string, Intl.RelativeTimeFormat>();

function numberFormat(locale: string, options: Intl.NumberFormatOptions): Intl.NumberFormat {
  return cached(
    numberFormats,
    `${locale}|${JSON.stringify(options)}`,
    () => new Intl.NumberFormat(locale, options),
  );
}

function dateFormat(
  locale: string,
  timeZone: string,
  options: Intl.DateTimeFormatOptions,
): Intl.DateTimeFormat {
  return cached(
    dateFormats,
    `${locale}|${timeZone}|${JSON.stringify(options)}`,
    () => new Intl.DateTimeFormat(locale, { ...options, timeZone }),
  );
}

const toDate = (value: Date | string | number): Date =>
  value instanceof Date ? value : new Date(value);

/** BR-F26-30 `format_number`. A decimal string keeps its precision. */
export function formatNumber(
  value: number | string,
  { locale }: FormatOptions,
  options: Intl.NumberFormatOptions = {},
): string {
  return numberFormat(locale, options).format(value as number);
}

export function formatPercent(
  fraction: number,
  { locale }: FormatOptions,
  maximumFractionDigits = 1,
): string {
  return numberFormat(locale, { style: 'percent', maximumFractionDigits }).format(fraction);
}

/** BR-F26-32: always with its own currency; symbol placement and spacing follow the locale. */
export function formatMoney(
  amount: number | string,
  currency: string,
  { locale }: FormatOptions,
  display: MoneyDisplay = 'symbol',
): string {
  const currencyDisplay =
    display === 'code' ? 'code' : display === 'narrow' ? 'narrowSymbol' : 'symbol';
  return numberFormat(locale, { style: 'currency', currency, currencyDisplay }).format(
    amount as number,
  );
}

const DATE_STYLES: Record<
  'date' | 'time' | 'datetime',
  (s: DateStyle) => Intl.DateTimeFormatOptions
> = {
  date: (dateStyle) => ({ dateStyle }),
  time: (timeStyle) => ({ timeStyle }),
  datetime: (style) => ({ dateStyle: style, timeStyle: 'short' }),
};

/** BR-F26-30 `format_date`, `format_time`, `format_datetime`, in the viewer's time zone. */
export function formatDate(
  value: Date | string | number,
  { locale, timeZone = 'UTC' }: FormatOptions,
  kind: 'date' | 'time' | 'datetime' = 'date',
  style: DateStyle = 'medium',
): string {
  return dateFormat(locale, timeZone, DATE_STYLES[kind](style)).format(toDate(value));
}

const RELATIVE_UNITS: readonly [Intl.RelativeTimeFormatUnit, number][] = [
  ['year', 365 * 24 * 3600],
  ['month', 30 * 24 * 3600],
  ['week', 7 * 24 * 3600],
  ['day', 24 * 3600],
  ['hour', 3600],
  ['minute', 60],
  ['second', 1],
];

/** BR-F26-30 `format_relative`: "3 days ago", "in 2 hours". */
export function formatRelative(
  value: Date | string | number,
  { locale }: FormatOptions,
  now: Date = new Date(),
): string {
  const seconds = Math.round((toDate(value).getTime() - now.getTime()) / 1000);
  const formatter = cached(
    relativeFormats,
    locale,
    () => new Intl.RelativeTimeFormat(locale, { numeric: 'auto' }),
  );
  for (const [unit, size] of RELATIVE_UNITS) {
    if (Math.abs(seconds) >= size || unit === 'second') {
      return formatter.format(Math.trunc(seconds / size), unit);
    }
  }
  return formatter.format(0, 'second');
}

/** BR-F26-30 `format_list`: "a, b and c" in the locale's own conjunction. */
export function formatList(
  items: readonly string[],
  { locale }: FormatOptions,
  type: 'conjunction' | 'disjunction' = 'conjunction',
): string {
  const formatter = cached(
    listFormats,
    `${locale}|${type}`,
    () => new Intl.ListFormat(locale, { style: 'long', type }),
  );
  return formatter.format(items);
}

/** BR-F26-30 `format_unit` for CLDR sanctioned units (`kilogram`, `centimeter`, …). */
export function formatUnit(
  value: number,
  unit: string,
  { locale }: FormatOptions,
  unitDisplay: 'short' | 'long' | 'narrow' = 'short',
): string {
  return numberFormat(locale, { style: 'unit', unit, unitDisplay }).format(value);
}

const BYTE_UNITS = ['byte', 'kilobyte', 'megabyte', 'gigabyte', 'terabyte', 'petabyte'] as const;

/** BR-F26-30 `format_bytes`, decimal multiples (1 kB = 1000 B). */
export function formatBytes(bytes: number, { locale }: FormatOptions): string {
  let size = Math.abs(bytes);
  let index = 0;
  while (size >= 1000 && index < BYTE_UNITS.length - 1) {
    size /= 1000;
    index += 1;
  }
  const signed = bytes < 0 ? -size : size;
  return numberFormat(locale, {
    style: 'unit',
    unit: BYTE_UNITS[index] ?? 'byte',
    unitDisplay: 'short',
    maximumFractionDigits: index === 0 ? 0 : 1,
  }).format(signed);
}

/** BR-F26-30 `format_duration` for a number of seconds: "1 hr, 2 min". */
export function formatDuration(
  totalSeconds: number,
  { locale }: FormatOptions,
  style: 'long' | 'short' | 'narrow' = 'short',
): string {
  const rest = Math.max(0, Math.round(totalSeconds));
  const parts = [
    { unit: 'hour', value: Math.floor(rest / 3600) },
    { unit: 'minute', value: Math.floor((rest % 3600) / 60) },
    { unit: 'second', value: rest % 60 },
  ].filter((p) => p.value > 0);
  if (parts.length === 0) parts.push({ unit: 'second', value: 0 });
  const rendered = parts.map((p) =>
    numberFormat(locale, { style: 'unit', unit: p.unit, unitDisplay: style }).format(p.value),
  );
  return formatList(rendered, { locale }, 'conjunction');
}

/**
 * BR-F26-31: parses what a user typed in a number field with the locale's own separators
 * (`1 249,50` in pl, `1.249,50` in de, `1,249.50` in en) into the canonical `.` decimal string.
 * Returns `undefined` for input that is not a number.
 */
export function parseDecimal(input: string, { locale }: FormatOptions): string | undefined {
  const parts = new Intl.NumberFormat(locale, { useGrouping: true }).formatToParts(-12345.6);
  const decimal = parts.find((p) => p.type === 'decimal')?.value ?? '.';
  const group = parts.find((p) => p.type === 'group')?.value ?? ',';
  const digits = new Map<string, string>();
  const latin = new Intl.NumberFormat(locale, { useGrouping: false });
  for (let d = 0; d < 10; d += 1) digits.set(latin.format(d), String(d));

  let text = input.trim().replaceAll(/[\s\u00a0\u202f]/g, '');
  text = text.replaceAll('\u2212', '-');
  let out = '';
  for (const ch of text) {
    const digit = digits.get(ch);
    if (digit !== undefined) out += digit;
    else if (ch === decimal) out += '.';
    else if (ch === group || ch === "'" || ch === '’') continue;
    else if ((ch === '-' || ch === '+') && out === '') out += ch === '-' ? '-' : '';
    else return undefined;
  }
  return /^-?(\d+(\.\d*)?|\.\d+)$/.test(out) ? out : undefined;
}
