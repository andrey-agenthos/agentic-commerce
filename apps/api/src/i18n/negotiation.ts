// F26 §8.1: RFC 4647 "lookup" of an Accept-Language header against the usable locales.

export type LanguageRange = { tag: string; quality: number };

/** Parses `pl-PL,pl;q=0.8,en;q=0.5` into ranges ordered by quality (stable for equal weights). */
export function parseAcceptLanguage(header: string | undefined): LanguageRange[] {
  if (header === undefined || header.trim() === '' || header.length > 1000) return [];
  const ranges: (LanguageRange & { index: number })[] = [];
  header.split(',').forEach((part, index) => {
    const [tag, ...params] = part.trim().split(';');
    if (tag === undefined || !/^([A-Za-z]{1,8}(-[A-Za-z0-9]{1,8})*|\*)$/.test(tag.trim())) return;
    let quality = 1;
    for (const param of params) {
      const match = /^\s*q\s*=\s*(\d(?:\.\d{0,3})?)\s*$/i.exec(param);
      if (match?.[1] !== undefined) quality = Number(match[1]);
    }
    if (quality > 0 && quality <= 1) ranges.push({ tag: tag.trim(), quality, index });
  });
  return ranges
    .sort((a, b) => b.quality - a.quality || a.index - b.index)
    .map(({ tag, quality }) => ({ tag, quality }));
}

/**
 * The first range that matches a usable locale, truncating subtags from the right (`pt-BR-x` →
 * `pt-BR` → `pt`) and comparing case-insensitively. `*` and no match give `undefined`.
 */
export function lookupLocale(
  ranges: readonly LanguageRange[],
  usable: readonly string[],
): string | undefined {
  const byLower = new Map(usable.map((code) => [code.toLowerCase(), code]));
  for (const { tag } of ranges) {
    if (tag === '*') continue;
    const parts = tag.toLowerCase().split('-');
    while (parts.length > 0) {
      const hit = byLower.get(parts.join('-'));
      if (hit !== undefined) return hit;
      parts.pop();
    }
  }
  return undefined;
}
