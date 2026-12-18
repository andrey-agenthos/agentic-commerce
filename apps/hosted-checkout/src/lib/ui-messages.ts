import {
  CHECKOUT_ERRORS,
  HOSTED_CHECKOUT_ERRORS,
  PAYMENT_ERRORS,
  STANDARD_ERROR_CODES,
} from '@commerce/contracts';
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

/**
 * The texts for `locale`; without one (a page shown before the checkout is read) the visitor's
 * `Accept-Language` decides. Falls back to English sources when the call fails.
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
  if (!page.ok) return { locale: locale ?? 'en', messages: {} };
  const value = {
    locale: page.data.locale_resolved,
    messages: { ...(errors.ok ? errors.data.messages : {}), ...page.data.messages },
  };
  if (cache.size > 200) cache.clear();
  cache.set(cacheKey, { value, expires: now() + TTL_MS });
  return value;
}
