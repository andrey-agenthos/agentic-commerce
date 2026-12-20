import { randomUUID } from 'node:crypto';
import { storefront, type Caller } from './api';
import { apiUrlFor, keyFor, readConfig } from './config';
import { CallFailed, type Call } from './payment';

// Routes that start a checkout (permalinks §8.7, recovery §8.10) call with the managed key only.

export function keyCaller(environment: string): Caller | null {
  const config = readConfig();
  const key = keyFor(config, environment);
  return key === null
    ? null
    : { config, apiUrl: apiUrlFor(config, environment), key, context: null };
}

/** Storefront calls that throw CallFailed with the first error code. */
export function callWith(caller: Caller): Call {
  return async <T>(method: 'GET' | 'POST' | 'PATCH' | 'PUT', path: string, body: unknown) => {
    const result = await storefront<T>(caller, method, path, body);
    if (!result.ok) throw new CallFailed(result.errors[0]?.code ?? 'INTERNAL');
    return result.data;
  };
}

export const VISITOR_COOKIE = 'hco_vid';
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** The visitor id of the host cookie (F19 `X-Visitor-Id`), a new one when absent. */
export function visitorOf(cookie: string | undefined): { id: string; fresh: boolean } {
  return cookie !== undefined && UUID.test(cookie)
    ? { id: cookie, fresh: false }
    : { id: randomUUID(), fresh: true };
}
