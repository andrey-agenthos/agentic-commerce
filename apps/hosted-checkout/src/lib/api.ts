import type { HostedConfig } from './config';
import type { PageContext } from './session';

// Storefront API calls of the page (BR-F30-04: public Storefront operations only), made from the
// server with the managed key, the customer token of the cookie (if any) and the carried context.

export type ApiError = { code: string; message: string; field?: string; details?: unknown };
export type ApiResult<T> =
  { ok: true; data: T } | { ok: false; status: number; errors: ApiError[] };

export type Caller = {
  config: HostedConfig;
  /** The environment's API host (apiUrlFor). */
  apiUrl: string;
  key: string;
  context: PageContext | null;
};

export async function storefront<T>(
  caller: Caller,
  method: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE',
  path: string,
  body?: unknown,
  extraHeaders: Record<string, string> = {},
): Promise<ApiResult<T>> {
  const headers: Record<string, string> = {
    authorization: `Bearer ${caller.key}`,
    'x-sdk': 'hosted-checkout/0.1.0',
    ...extraHeaders,
  };
  const context = caller.context;
  if (context?.customer_token) headers['x-customer-token'] = context.customer_token;
  if (context?.visitor_id) headers['x-visitor-id'] = context.visitor_id;
  if (context?.session_id) headers['x-session-id'] = context.session_id;
  if (context?.consent) headers['x-consent'] = context.consent;
  if (context?.locale) headers['x-locale'] = context.locale;
  if (body !== undefined) headers['content-type'] = 'application/json';
  const response = await fetch(`${caller.apiUrl}/storefront/api${path}`, {
    method,
    headers,
    cache: 'no-store',
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const text = await response.text();
  const parsed = (text === '' ? {} : JSON.parse(text)) as Record<string, unknown>;
  if (!response.ok) {
    return {
      ok: false,
      status: response.status,
      errors: (parsed['errors'] as ApiError[] | undefined) ?? [
        { code: 'INTERNAL', message: response.statusText },
      ],
    };
  }
  return { ok: true, data: parsed as T };
}
