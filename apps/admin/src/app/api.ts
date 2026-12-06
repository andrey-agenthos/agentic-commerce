import type { ApiClientOptions } from '@commerce/api-client';
import { withStepUp } from '../features/security';
import { csrfStore } from '../shared/session/csrf';

/**
 * After a page reload the in-memory CSRF token is gone; the first write reads it again from
 * `me.get` (06 AU-13) so the session keeps working.
 */
function requestUrl(input: Parameters<typeof fetch>[0]): string {
  if (typeof input === 'string') return input;
  return input instanceof URL ? input.href : input.url;
}

export function withCsrfRecovery(next: typeof fetch, baseUrl: string): typeof fetch {
  let pending: Promise<void> | undefined;
  const recover = async (): Promise<void> => {
    const response = await next(`${baseUrl}/org/api/me`, {
      method: 'GET',
      headers: { accept: 'application/json' },
      credentials: 'include',
    });
    if (!response.ok) return;
    const body = (await response.json()) as { csrf_token?: string | null };
    if (body.csrf_token) csrfStore.set(body.csrf_token);
  };
  return async (input, init) => {
    const method = (init?.method ?? 'GET').toUpperCase();
    if (method !== 'GET' && !csrfStore.get() && !requestUrl(input).includes('/auth/')) {
      pending ??= recover().finally(() => {
        pending = undefined;
      });
      await pending;
      const token = csrfStore.get();
      if (token) {
        const headers = new Headers(init?.headers);
        headers.set('X-CSRF-Token', token);
        return next(input, { ...init, headers });
      }
    }
    return next(input, init);
  };
}

/**
 * Where the dashboard reaches the API. Same origin by default (the dev server proxies `/org/api`
 * and `/env/api`); `VITE_API_BASE_URL` points a build at another org host.
 *
 * The session is the cookie of F01; writes carry its CSRF token (06 AU-13) and a request that
 * needs a recent confirmation opens the step-up dialog and is sent again (F01 §12.8).
 * `VITE_DEV_API_TOKEN` stays as a development API key (91 rule 3).
 */
export function createApiOptions(
  env: {
    VITE_API_BASE_URL?: string | undefined;
    VITE_DEV_API_TOKEN?: string | undefined;
  } = import.meta.env,
): ApiClientOptions {
  const token = env.VITE_DEV_API_TOKEN;
  return {
    baseUrl: env.VITE_API_BASE_URL ?? '',
    ...(token ? { headers: { authorization: `Bearer ${token}` } } : {}),
    csrfToken: csrfStore.get,
    fetch: withCsrfRecovery(withStepUp(), env.VITE_API_BASE_URL ?? ''),
  };
}
