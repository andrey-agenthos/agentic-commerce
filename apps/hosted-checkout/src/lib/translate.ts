import { Translator } from '@commerce/messages/runtime';

// UI text of the page (§8.9): the F26 catalog of namespace `hosted_checkout` in the page's
// locale, loaded on the server with `storefront_messages.get` (lib/ui-messages.ts) and handed to
// client components as plain data; a key the catalog lacks shows its English source (BR-F26-21).

export type UiMessages = { locale: string; messages: Readonly<Record<string, string>> };

export function translator(ui: UiMessages | null | undefined): Translator {
  const messages = ui?.messages ?? {};
  return new Translator({ locale: ui?.locale ?? 'en', lookup: (key) => messages[key] });
}

export function money(amount: string, currency: string, locale: string | null | undefined): string {
  return new Intl.NumberFormat(locale ?? 'en', { style: 'currency', currency }).format(
    Number(amount),
  );
}

/**
 * The shopper-language text of an error code or checkout problem (`errors.<CODE>`), `fallback`
 * (the server's message) when the catalog has none or its params are missing.
 */
export function errorText(
  t: Translator,
  code: string,
  fallback: string,
  params: Readonly<Record<string, unknown>> = {},
): string {
  const key = `errors.${code}`;
  if (!t.has(key)) return fallback;
  try {
    return t.key(key, params as Parameters<Translator['key']>[1], fallback);
  } catch {
    return fallback;
  }
}

/** The visitor's first preferred language tag (the operation matches it to the usable locales). */
export function firstLanguage(header: string | null): string {
  const tag = header?.split(',')[0]?.split(';')[0]?.trim();
  return tag === undefined || tag === '' || tag === '*' ? 'en' : tag;
}
