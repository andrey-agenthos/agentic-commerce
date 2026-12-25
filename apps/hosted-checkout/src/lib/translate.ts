import { Translator } from '@commerce/messages/runtime';
import { problemMessages } from './messages';

// UI text of the page (§8.9): the F26 catalog of namespace `hosted_checkout` in the page's
// locale, loaded on the server with `storefront_messages.get` (lib/ui-messages.ts) and handed to
// client components as plain data; a key the catalog lacks shows its English source (BR-F26-21).

export type UiMessages = { locale: string; messages: Readonly<Record<string, string>> };

/**
 * The locale numbers, money, dates and country names are formatted in. Browsers ship ICU without
 * some languages and silently fall back to English for them: Chromium has no Bosnian data
 * (`bs` formats `69` BAM as `BAM 69.00`), while Node has it, so the server and the browser would
 * disagree. Bosnian borrows the Croatian rules of Bosnia and Herzegovina (`1.234,50 KM`,
 * `Bosna i Hercegovina`); Serbian without a script is Latin, as the bs/hr/sr catalogs are.
 */
export function formattingLocale(locale: string | null | undefined): string {
  if (!locale) return 'en';
  let parsed: Intl.Locale;
  try {
    parsed = new Intl.Locale(locale);
  } catch {
    return 'en';
  }
  if (parsed.language === 'bs' && parsed.script !== 'Cyrl') {
    return `hr-${parsed.region ?? 'BA'}`;
  }
  if (parsed.language === 'sr' && parsed.script === undefined) {
    return parsed.region === undefined ? 'sr-Latn' : `sr-Latn-${parsed.region}`;
  }
  return parsed.toString();
}

export function translator(ui: UiMessages | null | undefined): Translator {
  const messages = ui?.messages ?? {};
  const locale = ui?.locale ?? 'en';
  return new Translator({
    locale,
    formattingLocale: formattingLocale(locale),
    lookup: (key) => messages[key],
  });
}

export function money(amount: string, currency: string, locale: string | null | undefined): string {
  return new Intl.NumberFormat(formattingLocale(locale), { style: 'currency', currency }).format(
    Number(amount),
  );
}

/** Country names in the page's locale; null when the runtime has none. */
export function countryNames(locale: string | null | undefined): Intl.DisplayNames | null {
  try {
    return new Intl.DisplayNames([formattingLocale(locale)], { type: 'region' });
  } catch {
    return null;
  }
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

/**
 * A checkout problem in the shopper's language: the page's own text of the code, else the error
 * catalog's (`errors.<CODE>`), else the API's English message.
 */
export function problemText(
  t: Translator,
  problem: { code: string; message: string; details?: Readonly<Record<string, unknown>> },
): string {
  const own = problemMessages[problem.code];
  if (own !== undefined && t.has(own.key)) return t.t(own);
  return errorText(t, problem.code, problem.message, problem.details ?? {});
}

/** The visitor's first preferred language tag (the operation matches it to the usable locales). */
export function firstLanguage(header: string | null): string {
  const tag = header?.split(',')[0]?.split(';')[0]?.trim();
  return tag === undefined || tag === '' || tag === '*' ? 'en' : tag;
}
