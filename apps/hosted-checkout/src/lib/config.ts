// The hosted checkout service's configuration (F30 §8.1). Until F02 assigns environment handles
// and checkout domains, the environment is the first path segment (`/{env_…}/c/{checkout}`) and
// its managed publishable key comes from HOSTED_CHECKOUT_KEYS, a JSON object of environment id to
// key. Storefront operations answer on the environment's own host (F04 §9.1), so
// HOSTED_CHECKOUT_API_URLS maps environment ids to their API host; COMMERCE_API_URL serves any
// environment it does not name. HOSTED_CHECKOUT_COOKIE_SECRET seals the page cookie;
// HOSTED_CHECKOUT_PUBLIC_URL is this service's https origin, the base of PSP return URLs.

export type HostedConfig = {
  apiUrl: string;
  apiUrls: Readonly<Record<string, string>>;
  keys: Readonly<Record<string, string>>;
  cookieSecret: string;
  secureCookies: boolean;
  /** This service's public origin (HOSTED_CHECKOUT_PUBLIC_URL), for PSP return URLs (§8.5). */
  publicUrl: string | null;
};

const DEVELOPMENT_COOKIE_SECRET = 'development-hosted-checkout-cookie-secret';

function readMap(raw: string | undefined): Record<string, string> {
  try {
    const parsed: unknown = JSON.parse(raw ?? '{}');
    return parsed && typeof parsed === 'object' ? (parsed as Record<string, string>) : {};
  } catch {
    return {};
  }
}

const trimmed = (url: string) => url.replace(/\/+$/, '');

export function readConfig(env: NodeJS.ProcessEnv = process.env): HostedConfig {
  const keys = readMap(env['HOSTED_CHECKOUT_KEYS']);
  const apiUrls = Object.fromEntries(
    Object.entries(readMap(env['HOSTED_CHECKOUT_API_URLS'])).map(([id, url]) => [id, trimmed(url)]),
  );
  const production = env['NODE_ENV'] === 'production';
  const cookieSecret = env['HOSTED_CHECKOUT_COOKIE_SECRET'] ?? '';
  if (production && cookieSecret.length < 32) {
    throw new Error('HOSTED_CHECKOUT_COOKIE_SECRET is required in production (32+ characters).');
  }
  return {
    apiUrl: trimmed(env['COMMERCE_API_URL'] ?? 'http://localhost:3000'),
    apiUrls,
    keys,
    cookieSecret: cookieSecret || DEVELOPMENT_COOKIE_SECRET,
    secureCookies: production,
    publicUrl: env['HOSTED_CHECKOUT_PUBLIC_URL'] ?? null,
  };
}

/** The managed key of an environment, or null when this service does not serve it (404). */
export function keyFor(config: HostedConfig, environment: string): string | null {
  return /^env_[A-Za-z0-9]+$/.test(environment) ? (config.keys[environment] ?? null) : null;
}

/** The API host of an environment: its own host when configured, else COMMERCE_API_URL. */
export function apiUrlFor(config: HostedConfig, environment: string): string {
  return config.apiUrls[environment] ?? config.apiUrl;
}
