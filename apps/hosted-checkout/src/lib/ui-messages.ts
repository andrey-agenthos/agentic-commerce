import {
  CHECKOUT_ERRORS,
  HOSTED_CHECKOUT_ERRORS,
  PAYMENT_ERRORS,
  STANDARD_ERROR_CODES,
} from '@commerce/contracts';
import bs from '@commerce/messages/translations/bs.json';
import hr from '@commerce/messages/translations/hr.json';
import sr from '@commerce/messages/translations/sr.json';
import { headers } from 'next/headers';
import { storefront, type Caller } from './api';
import { firstLanguage, type UiMessages } from './translate';

// §8.9 UI messages of the page through F26 `storefront_messages.get` (a Storefront operation,
// BR-F30-04). Catalogs change only with a platform release, so a short in-process cache keeps
// one request per locale and environment every few minutes.

const TTL_MS = 5 * 60_000;
const cache = new Map<string, { value: UiMessages; expires: number }>();

type Response = { locale_resolved: string; messages: Record<string, string> };

/** The error texts the page can show: checkout problems and the codes its calls can fail with. */
const ERROR_KEYS = [
  ...new Set([
    ...Object.keys(STANDARD_ERROR_CODES).map((code) => `errors.${code}`),
    ...[CHECKOUT_ERRORS, PAYMENT_ERRORS, HOSTED_CHECKOUT_ERRORS].flatMap((group) =>
      Object.values(group as Record<string, { message: { key: string } }>).map(
        (entry) => entry.message.key,
      ),
    ),
  ]),
].slice(0, 500);

/** The texts this release was built with, for the page when F26 does not answer or lacks a key. */
const BUNDLED: Readonly<Record<string, Readonly<Record<string, string>>>> = { bs, hr, sr };

function bundled(locale: string): Record<string, string> {
  const texts = BUNDLED[locale.split('-')[0] ?? ''] ?? {};
  const shown = new Set(ERROR_KEYS);
  return Object.fromEntries(
    Object.entries(texts).filter(([key]) => key.startsWith('hosted_checkout.') || shown.has(key)),
  );
}

/**
 * The texts for `locale`; without one (a page shown before the checkout is read) the visitor's
 * `Accept-Language` decides. What F26 does not answer comes from the bundled texts, and what those
 * lack is the English source.
 */
export async function uiMessages(
  caller: Pick<Caller, 'config' | 'apiUrl' | 'key'>,
  locale: string | null | undefined,
  now: () => number = Date.now,
): Promise<UiMessages> {
  const wanted = (locale ?? firstLanguage((await headers()).get('accept-language'))).slice(0, 35);
  const cacheKey = `${caller.apiUrl}\u0000${caller.key.slice(-12)}\u0000${wanted}`;
  const hit = cache.get(cacheKey);
  if (hit !== undefined && hit.expires > now()) return hit.value;
  const anonymous = { ...caller, context: null };
  const [page, errors] = await Promise.all([
    storefront<Response>(anonymous, 'POST', '/storefront-messages/get', {
      locale: wanted,
      namespace: 'hosted_checkout',
    }),
    storefront<Response>(anonymous, 'POST', '/storefront-messages/get', {
      locale: wanted,
      namespace: 'errors',
      keys: ERROR_KEYS,
    }),
  ]);
  if (!page.ok) return { locale: wanted, messages: bundled(wanted) };
  const value = {
    locale: page.data.locale_resolved,
    messages: {
      ...bundled(page.data.locale_resolved),
      ...(errors.ok ? errors.data.messages : {}),
      ...page.data.messages,
    },
  };
  // A half of the answer is not kept.
  if (!errors.ok) return value;
  if (cache.size > 200) cache.clear();
  cache.set(cacheKey, { value, expires: now() + TTL_MS });
  return value;
}
