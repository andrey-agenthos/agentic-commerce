// F22 §8.2 text analysis on the built-in engine: each analyzer id maps to a Postgres text search
// configuration (Snowball stemmers ship with Postgres); folding is `unaccent`, applied to both the
// document and the query so "lozko" and "łóżko" meet. Analyzers Postgres has no stemmer for
// (Morfologik, Stempel, Czech, decompounding, Slovak, Ukrainian) run as `standard_folding`.

export const BUILT_IN_ANALYZERS = [
  'english',
  'polish_morfologik',
  'polish_stempel',
  'german',
  'german_decompound',
  'french',
  'spanish',
  'italian',
  'dutch',
  'portuguese',
  'czech',
  'swedish',
  'danish',
  'norwegian',
  'finnish',
  'romanian',
  'hungarian',
  'turkish',
  'russian',
  'ukrainian',
  'slovak',
  'standard_folding',
] as const;
export type AnalyzerId = (typeof BUILT_IN_ANALYZERS)[number];

const CONFIGS: Partial<Record<AnalyzerId, string>> = {
  english: 'english',
  german: 'german',
  german_decompound: 'german',
  french: 'french',
  spanish: 'spanish',
  italian: 'italian',
  dutch: 'dutch',
  portuguese: 'portuguese',
  swedish: 'swedish',
  danish: 'danish',
  norwegian: 'norwegian',
  finnish: 'finnish',
  romanian: 'romanian',
  hungarian: 'hungarian',
  turkish: 'turkish',
  russian: 'russian',
};

/** The Postgres configuration of an analyzer: `simple` (lowercase only) when none fits. */
export function textSearchConfig(analyzer: string): string {
  return CONFIGS[analyzer as AnalyzerId] ?? 'simple';
}

const BY_LANGUAGE: Record<string, AnalyzerId> = {
  en: 'english',
  pl: 'polish_morfologik',
  de: 'german',
  fr: 'french',
  es: 'spanish',
  it: 'italian',
  nl: 'dutch',
  pt: 'portuguese',
  cs: 'czech',
  sv: 'swedish',
  da: 'danish',
  nb: 'norwegian',
  no: 'norwegian',
  fi: 'finnish',
  ro: 'romanian',
  hu: 'hungarian',
  tr: 'turkish',
  ru: 'russian',
  uk: 'ukrainian',
  sk: 'slovak',
};

/** §8.2: the analyzer of a locale, an `analyzer_overrides` entry first; else `standard_folding`. */
export function analyzerFor(locale: string, overrides: Record<string, string> = {}): AnalyzerId {
  const override = overrides[locale] ?? overrides[locale.split('-')[0] ?? ''];
  if (override && (BUILT_IN_ANALYZERS as readonly string[]).includes(override)) {
    return override as AnalyzerId;
  }
  return BY_LANGUAGE[(locale.split('-')[0] ?? '').toLowerCase()] ?? 'standard_folding';
}

/** Accents off, lower case: the folding both sides of a match get (like Postgres `unaccent`). */
export function fold(text: string): string {
  return text
    .normalize('NFKD')
    .replace(/\p{M}/gu, '')
    .replaceAll('ł', 'l')
    .replaceAll('Ł', 'L')
    .replaceAll('đ', 'd')
    .replaceAll('Đ', 'D')
    .replaceAll('ß', 'ss')
    .toLowerCase();
}

/** §8.2 `identifier`: lower case, `-`, `_`, spaces and `.` stripped. */
export function identifierForm(value: string): string {
  return value.toLowerCase().replaceAll(/[-_.\s]/g, '');
}
