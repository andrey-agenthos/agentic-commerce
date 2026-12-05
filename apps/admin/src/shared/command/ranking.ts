/** Lower case, without diacritics (č → c) and with đ → d, so "dj" typists and "đ" typists meet. */
export function normalizeText(text: string): string {
  return text
    .normalize('NFD')
    .replace(/\p{Diacritic}/gu, '')
    .replace(/đ/gi, 'd')
    .toLowerCase()
    .trim();
}

/**
 * How well a query matches one text (F25 §8.4): prefix 1.0, word prefix 0.8, subsequence 0.5, else 0.
 * A single character matches by prefix only, so one key does not match every label.
 */
export function fuzzyScore(query: string, text: string): number {
  const needle = normalizeText(query);
  if (needle === '') return 0;
  const haystack = normalizeText(text);
  if (haystack.startsWith(needle)) return 1;
  if (haystack.split(/[\s\-_/·.,:;()]+/).some((word) => word.startsWith(needle))) return 0.8;
  if (haystack.includes(` ${needle}`)) return 0.8;
  if (needle.length < 2) return 0;
  let at = 0;
  for (const char of haystack) {
    if (char === needle[at]) at += 1;
    if (at === needle.length) return 0.5;
  }
  return 0;
}

/** The best score of a label and its aliases (for example English names next to a translated label). */
export function bestScore(query: string, texts: readonly string[]): number {
  return texts.reduce((best, text) => Math.max(best, fuzzyScore(query, text)), 0);
}
