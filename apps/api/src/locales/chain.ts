import { fallbackChain, type LocaleRef } from '@commerce/contracts';
import { db, schema } from '@commerce/db';

/** The environment's locales as the resolver wants them; call inside `runInScope`. */
export async function loadLocaleRefs(): Promise<LocaleRef[]> {
  const rows = await db
    .select({
      locale: schema.environmentLocale.locale,
      fallback_locale: schema.environmentLocale.fallback_locale,
      is_active: schema.environmentLocale.is_active,
      is_default: schema.environmentLocale.is_default,
      sort_order: schema.environmentLocale.sort_order,
    })
    .from(schema.environmentLocale);
  return rows;
}

/** `fallback_chain(requested, channel)` of F05 §8.5 over the stored locales. */
export async function loadFallbackChain(
  requested: string,
  channelDefaultLocale?: string | null,
): Promise<string[]> {
  return fallbackChain(requested, await loadLocaleRefs(), channelDefaultLocale);
}
