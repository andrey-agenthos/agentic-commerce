import type { ApiClientOptions } from '@commerce/api-client';

/**
 * Where the dashboard reaches the API. Same origin by default (the dev server proxies `/org/api`
 * and `/env/api`); `VITE_API_BASE_URL` points a build at another org host.
 *
 * Sessions come with F01. Until then a development API key can be set in `VITE_DEV_API_TOKEN`
 * (91 rule 3: stub against the spec'd interface).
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
  };
}
