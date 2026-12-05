/**
 * Locale resolution shared by every module that reads translated content (F05 §8.5). Pure: the
 * caller loads the environment's locales (`apps/api/src/locales` does) and passes them in.
 */

export type LocaleRef = {
  locale: string;
  fallback_locale: string | null;
  is_active: boolean;
  is_default: boolean;
  sort_order: number;
};

/** `pl-PL` → `pl`, `zh-Hant-TW` → `zh`. */
export function languageSubtag(tag: string): string {
  return (tag.split('-')[0] ?? tag).toLowerCase();
}

/** BCP-47 canonical form (`pl-pl` → `pl-PL`); `null` for something that is not a language tag. */
export function canonicalLocaleTag(tag: string): string | null {
  try {
    return Intl.getCanonicalLocales(tag)[0] ?? null;
  } catch {
    return null;
  }
}

/**
 * The locales to try for `requested`, best first, ending with the environment default whose value
 * is the base column of the entity (§8.5). Only active environment locales appear.
 */
export function fallbackChain(
  requested: string,
  locales: readonly LocaleRef[],
  channelDefault?: string | null,
): string[] {
  const active = new Map(locales.filter((l) => l.is_active).map((l) => [l.locale, l]));
  const chain: string[] = [];
  const add = (locale: string | null | undefined) => {
    if (locale && active.has(locale) && !chain.includes(locale)) chain.push(locale);
  };
  const canonical = canonicalLocaleTag(requested) ?? requested;
  add(canonical);
  // Explicit fallbacks: follow `fallback_locale` while it leads somewhere new.
  let current = locales.find((l) => l.locale === canonical);
  const seen = new Set<string>([canonical]);
  while (current?.fallback_locale && !seen.has(current.fallback_locale)) {
    seen.add(current.fallback_locale);
    add(current.fallback_locale);
    current = locales.find((l) => l.locale === current?.fallback_locale);
  }
  const base = languageSubtag(canonical);
  add(base);
  [...active.values()]
    .filter((l) => languageSubtag(l.locale) === base)
    .sort((a, b) => a.sort_order - b.sort_order || a.locale.localeCompare(b.locale))
    .forEach((l) => {
      add(l.locale);
    });
  add(channelDefault);
  add(locales.find((l) => l.is_default)?.locale);
  return chain;
}

export type Translated<T> = { value: T; locale: string; is_fallback: boolean };

/**
 * One field in the first locale of the chain that has it. `translations` holds the field's value
 * per locale with the publish state; drafts count only with `includeDrafts`. The default locale
 * answers with `source` (the base column). A field without a translation falls through (per field).
 */
export function resolveTranslated<T>(options: {
  chain: readonly string[];
  requested: string;
  defaultLocale: string;
  source: T;
  translations: ReadonlyMap<string, { value: T | null; published: boolean }>;
  includeDrafts?: boolean;
}): Translated<T> {
  const { chain, requested, defaultLocale, source, translations, includeDrafts = false } = options;
  for (const locale of chain) {
    if (locale === defaultLocale) {
      return { value: source, locale, is_fallback: locale !== requested };
    }
    const found = translations.get(locale);
    if (found && found.value !== null && (found.published || includeDrafts)) {
      return { value: found.value, locale, is_fallback: locale !== requested };
    }
  }
  return { value: source, locale: defaultLocale, is_fallback: defaultLocale !== requested };
}
