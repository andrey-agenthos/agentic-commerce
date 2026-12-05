import { createHash } from 'node:crypto';
import { canonicalLocaleTag } from '@commerce/contracts';

/** The locale list is CLDR as shipped with the runtime's ICU: a tag is known when its language has a name. */
export function cldrName(tag: string, inLocale: string): string | null {
  try {
    const names = new Intl.DisplayNames([inLocale], { type: 'language', fallback: 'none' });
    return names.of(tag) ?? null;
  } catch {
    return null;
  }
}

/** The canonical tag when CLDR knows it (`LOCALE_UNKNOWN` otherwise). */
export function knownLocale(input: string): string | null {
  const tag = canonicalLocaleTag(input);
  if (tag === null) return null;
  // `und` and private-use tags have no name; so do languages ICU does not know.
  return cldrName(tag, 'en') === null ? null : tag;
}

export function nativeName(tag: string): string {
  return cldrName(tag, tag) ?? cldrName(tag, 'en') ?? tag;
}

export function englishName(tag: string): string {
  return cldrName(tag, 'en') ?? tag;
}

const RTL = new Set(['ar', 'he', 'fa', 'ur', 'ps', 'sd', 'yi', 'dv', 'ug', 'ckb']);
export function textDirection(tag: string): 'ltr' | 'rtl' {
  try {
    const info = (
      new Intl.Locale(tag) as unknown as { getTextInfo?: () => { direction: 'ltr' | 'rtl' } }
    ).getTextInfo?.();
    if (info) return info.direction;
  } catch {
    // fall through to the language list
  }
  return RTL.has(tag.split('-')[0]?.toLowerCase() ?? '') ? 'rtl' : 'ltr';
}

/** Events need a UUID subject; a locale has none, so the environment and tag make a stable one. */
export function localeSubjectId(environmentId: string, locale: string): string {
  const hash = createHash('sha1').update(`environment_locale:${environmentId}:${locale}`).digest();
  const bytes = Buffer.from(hash.subarray(0, 16));
  bytes[6] = ((bytes[6] ?? 0) & 0x0f) | 0x50;
  bytes[8] = ((bytes[8] ?? 0) & 0x3f) | 0x80;
  const hex = bytes.toString('hex');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20, 32)}`;
}
