// F12 §6 BR-F12-06, §9.1 `tax_rate.eu_reference`: the built-in VAT reference rates used to prefill
// country rates, plus the non-EU countries of the first merchants (Bosnia and Herzegovina, 17 %,
// 90 §K2). Dataset versions are `YYYY-MM`; a change to a rate is a new version, never an edit in place.

export const TAX_REFERENCE_VERSION = '2026-12';

/** The categories that have a rate in the reference table. */
export const REFERENCE_CATEGORIES = [
  'standard',
  'reduced',
  'reduced_alt',
  'super_reduced',
  'parking',
  'zero',
] as const;
export type ReferenceCategory = (typeof REFERENCE_CATEGORIES)[number];

export type CountryReference = {
  /** VAT label printed on invoices ("VAT", "MwSt."). */
  label: string;
  standard: string;
  reduced?: string;
  reduced_alt?: string;
  super_reduced?: string;
  parking?: string;
};

/** Percent strings with the four decimals of `tax_class_country_rate.rate`. */
const r = (value: string) => value;

const EU_REFERENCE: Record<string, CountryReference> = {
  AT: {
    label: 'USt.',
    standard: r('20.0000'),
    reduced: r('10.0000'),
    reduced_alt: r('13.0000'),
    parking: r('13.0000'),
  },
  BE: {
    label: 'BTW/TVA',
    standard: r('21.0000'),
    reduced: r('6.0000'),
    reduced_alt: r('12.0000'),
    parking: r('12.0000'),
  },
  BG: { label: 'ДДС', standard: r('20.0000'), reduced: r('9.0000') },
  HR: { label: 'PDV', standard: r('25.0000'), reduced: r('5.0000'), reduced_alt: r('13.0000') },
  CY: { label: 'ΦΠΑ', standard: r('19.0000'), reduced: r('5.0000'), reduced_alt: r('9.0000') },
  CZ: { label: 'DPH', standard: r('21.0000'), reduced: r('12.0000') },
  DK: { label: 'moms', standard: r('25.0000') },
  EE: { label: 'KM', standard: r('24.0000'), reduced: r('9.0000'), reduced_alt: r('13.0000') },
  FI: { label: 'ALV', standard: r('25.5000'), reduced: r('14.0000'), reduced_alt: r('10.0000') },
  FR: {
    label: 'TVA',
    standard: r('20.0000'),
    reduced: r('10.0000'),
    reduced_alt: r('5.5000'),
    super_reduced: r('2.1000'),
  },
  DE: { label: 'MwSt.', standard: r('19.0000'), reduced: r('7.0000') },
  GR: { label: 'ΦΠΑ', standard: r('24.0000'), reduced: r('13.0000'), reduced_alt: r('6.0000') },
  HU: { label: 'ÁFA', standard: r('27.0000'), reduced: r('18.0000'), reduced_alt: r('5.0000') },
  IE: {
    label: 'VAT',
    standard: r('23.0000'),
    reduced: r('13.5000'),
    reduced_alt: r('9.0000'),
    super_reduced: r('4.8000'),
    parking: r('13.5000'),
  },
  IT: {
    label: 'IVA',
    standard: r('22.0000'),
    reduced: r('10.0000'),
    reduced_alt: r('5.0000'),
    super_reduced: r('4.0000'),
  },
  LV: { label: 'PVN', standard: r('21.0000'), reduced: r('12.0000'), reduced_alt: r('5.0000') },
  LT: { label: 'PVM', standard: r('21.0000'), reduced: r('9.0000'), reduced_alt: r('5.0000') },
  LU: {
    label: 'TVA',
    standard: r('17.0000'),
    reduced: r('14.0000'),
    reduced_alt: r('8.0000'),
    super_reduced: r('3.0000'),
    parking: r('14.0000'),
  },
  MT: { label: 'VAT', standard: r('18.0000'), reduced: r('7.0000'), reduced_alt: r('5.0000') },
  NL: { label: 'BTW', standard: r('21.0000'), reduced: r('9.0000') },
  PL: { label: 'VAT', standard: r('23.0000'), reduced: r('8.0000'), reduced_alt: r('5.0000') },
  PT: {
    label: 'IVA',
    standard: r('23.0000'),
    reduced: r('13.0000'),
    reduced_alt: r('6.0000'),
    parking: r('13.0000'),
  },
  RO: { label: 'TVA', standard: r('21.0000'), reduced: r('11.0000') },
  SK: { label: 'DPH', standard: r('23.0000'), reduced: r('19.0000'), reduced_alt: r('5.0000') },
  SI: { label: 'DDV', standard: r('22.0000'), reduced: r('9.5000'), reduced_alt: r('5.0000') },
  ES: { label: 'IVA', standard: r('21.0000'), reduced: r('10.0000'), super_reduced: r('4.0000') },
  SE: { label: 'moms', standard: r('25.0000'), reduced: r('12.0000'), reduced_alt: r('6.0000') },
};

/** First merchant (90 §K2): Bosnia and Herzegovina has one 17 % rate. */
const OTHER_REFERENCE: Record<string, CountryReference> = {
  BA: { label: 'PDV', standard: r('17.0000') },
};

export const TAX_REFERENCE: Readonly<Record<string, CountryReference>> = {
  ...EU_REFERENCE,
  ...OTHER_REFERENCE,
};

export const EU_REFERENCE_COUNTRIES: readonly string[] = Object.keys(EU_REFERENCE);
export const REFERENCE_COUNTRIES: readonly string[] = Object.keys(TAX_REFERENCE);

/** Where a country that lacks a category looks next: the next higher rate (BR-F12-06). */
const FALLBACK_CHAIN: Record<ReferenceCategory, readonly ReferenceCategory[]> = {
  standard: [],
  reduced: ['reduced_alt', 'standard'],
  reduced_alt: ['standard'],
  super_reduced: ['reduced', 'reduced_alt', 'standard'],
  parking: ['reduced_alt', 'standard'],
  zero: [],
};

/** Tax-class categories that map to a reference rate; the others are not prefilled. */
export function isReferenceCategory(category: string): category is ReferenceCategory {
  return (REFERENCE_CATEGORIES as readonly string[]).includes(category);
}

export type ReferenceRate = {
  rate: string;
  label: string;
  /** Set when the country lacks the category and the next higher one was used. */
  used_category: ReferenceCategory;
};

/** The reference rate of a category in a country, or `null` when the country is unknown. */
export function referenceRate(country: string, category: ReferenceCategory): ReferenceRate | null {
  const entry = TAX_REFERENCE[country];
  if (!entry) return null;
  if (category === 'zero') return { rate: '0.0000', label: entry.label, used_category: 'zero' };
  for (const candidate of [category, ...FALLBACK_CHAIN[category]]) {
    const rate = candidate === 'zero' ? undefined : entry[candidate];
    if (rate !== undefined) return { rate, label: entry.label, used_category: candidate };
  }
  return null;
}

/** Rows for `tax_rate.eu_reference`: every category present in the country. */
export function referenceTable(country?: string) {
  const codes = country === undefined ? REFERENCE_COUNTRIES : [country];
  return codes.flatMap((code) => {
    const entry = TAX_REFERENCE[code];
    if (!entry) return [];
    return [
      {
        country: code,
        label: entry.label,
        rates: Object.fromEntries(
          REFERENCE_CATEGORIES.flatMap((category) => {
            const rate = category === 'zero' ? '0.0000' : entry[category];
            return rate === undefined ? [] : [[category, rate]];
          }),
        ),
      },
    ];
  });
}
