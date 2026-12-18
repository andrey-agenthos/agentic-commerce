import type { Checkout } from '@commerce/contracts';
import { cookies } from 'next/headers';
import { storefront, type ApiResult, type Caller } from './api';
import { apiUrlFor, keyFor, readConfig } from './config';
import { cookieName, unseal } from './session';

// What every page and action of one checkout starts from: the environment's managed key and the
// redeemed context of the cookie.

export async function callerFor(environment: string, checkoutId: string): Promise<Caller | null> {
  const config = readConfig();
  const key = keyFor(config, environment);
  if (key === null) return null;
  const jar = await cookies();
  const context = unseal(config.cookieSecret, jar.get(cookieName(checkoutId))?.value);
  return {
    config,
    apiUrl: apiUrlFor(config, environment),
    key,
    context: context?.checkout_id === checkoutId ? context : null,
  };
}

export function getCheckout(caller: Caller, id: string): Promise<ApiResult<Checkout>> {
  return storefront<Checkout>(caller, 'GET', `/checkout/${encodeURIComponent(id)}`);
}
