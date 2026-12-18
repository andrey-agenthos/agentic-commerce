import { z } from 'zod';

const ApiEnv = z.object({
  DATABASE_URL_APP: z.string().min(1),
  // Cross-environment platform work (06 TN-07): the provisioning engine (F02.13) claims jobs across environments.
  DATABASE_URL_PLATFORM: z.string().min(1).optional(),
  // Railway sets PORT; API_PORT wins locally.
  API_PORT: z.coerce.number().int().positive().optional(),
  PORT: z.coerce.number().int().positive().optional(),
  API_HOST: z.string().default('0.0.0.0'),
  // `{platform}` of spec F04 9.1: the organization API host is api.{platform}.
  PLATFORM_DOMAIN: z.string().min(1).default('localhost'),
  // F01.1: signs the session cookie and the CSRF token (06 AU-01). Required in production.
  BETTER_AUTH_SECRET: z.string().min(32).optional(),
  // Where the auth screens live; emailed links point here (F01 §14).
  DASHBOARD_BASE_URL: z.url().optional(),
  // Comma separated origins allowed to send state-changing cookie requests (06 AU-13).
  AUTH_ALLOWED_ORIGINS: z.string().optional(),
  NODE_ENV: z.string().default('development'),
  // Signs pagination cursors (F04 8.7). Required in production; development has a fixed key.
  CURSOR_SIGNING_KEY: z.string().min(32).optional(),
  // Derives each environment's preview key for layout (F27) and page (F21) preview tokens.
  PREVIEW_SIGNING_KEY: z.string().min(32).optional(),
  // F30: origin of the hosted checkout app; checkout URLs are `{origin}/{environment id}/c/{id}`
  // until the F02 checkout hosts exist (C-26 a). Default http://localhost:3300.
  HOSTED_CHECKOUT_URL: z.url().optional(),
  // Peppers the API key hashes (F04 §8.3). Required in production; development has a fixed value.
  API_KEY_PEPPER: z.string().min(32).optional(),
  API_KEY_PEPPER_ID: z.string().min(1).max(32).default('v1'),
  // F13.12: derives each environment's gift card code pepper (HMAC lookup) and encryption key.
  // Required in production; changing it makes existing gift card codes unreadable.
  GIFT_CARD_SECRET_KEY: z.string().min(32).optional(),
  // Comma-separated origins of the dashboard, where secret keys may be used from a browser (BR-F04-11).
  DASHBOARD_ORIGINS: z.string().default(''),
  // Holds the rate-limit buckets (F04 §8.4). Unset: buckets live in memory, per process.
  REDIS_URL: z.string().min(1).optional(),
  // Cloudflare Turnstile secret for the CAPTCHA of challenge mode (F01.2). Unset: no token is accepted.
  TURNSTILE_SECRET_KEY: z.string().min(1).optional(),
  // F01.5: the SMS second factor stays off unless the platform enables it (BR-F01-33).
  PLATFORM_SMS_MFA_ENABLED: z.enum(['true', 'false']).optional(),
  // F01.5: the WebAuthn relying party. Defaults to the host of the dashboard (BR-F01-31).
  WEBAUTHN_RP_ID: z.string().min(1).optional(),
  WEBAUTHN_RP_NAME: z.string().min(1).optional(),
  // Breached-password check against Have I Been Pwned (F01 §8.4). On by default in production.
  HIBP_ENABLED: z.enum(['true', 'false']).optional(),
  // F26.4: where published UI catalogs are read from (the directory `pnpm i18n build` writes, served
  // at I18N_CATALOG_BASE_URL) and the platform version they belong to. Unset: English sources only.
  I18N_CATALOG_DIR: z.string().min(1).optional(),
  I18N_CATALOG_BASE_URL: z.url().optional(),
  PLATFORM_VERSION: z
    .string()
    .regex(/^\d+\.\d+\.\d+$/)
    .optional(),
  // F09.3: how often this process runs the media ingestion pipeline (ms); 0 turns it off. It runs
  // in the API until the worker has an object-store adapter (F09 implementation notes).
  MEDIA_PIPELINE_INTERVAL_MS: z.coerce.number().int().min(0).default(2000),
  // B1A.19: where media objects live. `memory` (default) loses them on restart; `fs` keeps them in
  // MEDIA_STORAGE_DIR for development and the local E2E. R2 needs its S3 client approved (04 §9).
  MEDIA_STORAGE: z.enum(['memory', 'fs']).default('memory'),
  MEDIA_STORAGE_DIR: z.string().min(1).optional(),
  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent']).default('info'),
});

/** Used when CURSOR_SIGNING_KEY is unset; production refuses to start without a real key. */
export const DEVELOPMENT_CURSOR_KEY = 'development-only-cursor-signing-key!';

/** Used when API_KEY_PEPPER is unset; production refuses to start without a real one. */
export const DEVELOPMENT_API_KEY_PEPPER = 'development-only-api-key-pepper-value!';

export type ApiConfig = {
  databaseUrlApp: string;
  databaseUrlPlatform?: string;
  port: number;
  host: string;
  platformDomain: string;
  cursorSigningKey: string;
  /** F27/F21 preview tokens; unset outside production: a development key. */
  previewSigningKey?: string;
  /** F30: origin of the hosted checkout app (path-based environments until F02 checkout hosts). */
  hostedCheckoutUrl?: string;
  apiKeyPepper: { id: string; secret: string };
  /** F13.12 gift card code keys; unset outside production: a development key. */
  giftCardSecretKey?: string;
  dashboardOrigins: string[];
  redisUrl: string | undefined;
  turnstileSecretKey: string | undefined;
  hibpEnabled: boolean;
  smsMfaEnabled: boolean;
  webauthn: { rpId?: string; rpName?: string };
  /** F02.13: how often this process looks for environment operations to run (ms); 0 turns the poller off. */
  provisioningPollMs: number;
  /** F09.3: the media ingestion pipeline's interval (ms); unset or 0: it does not run (tests run it themselves). */
  mediaPipelineIntervalMs?: number;
  /** B1A.19: the directory of the file-system media store; unset: in memory. */
  mediaStorageDir?: string;
  logLevel: z.infer<typeof ApiEnv>['LOG_LEVEL'];
  i18n?: { catalogDir: string; catalogBaseUrl: string; version: string };
  auth?: {
    secret: string;
    dashboardBaseUrl: string;
    allowedOrigins: string[];
    secureCookies: boolean;
    apiBaseUrl: string;
  };
};

export function loadConfig(env: NodeJS.ProcessEnv = process.env): ApiConfig {
  const parsed = ApiEnv.parse(env);
  if (parsed.NODE_ENV === 'production' && !parsed.CURSOR_SIGNING_KEY) {
    throw new Error('CURSOR_SIGNING_KEY is required in production (32+ characters).');
  }
  if (parsed.NODE_ENV === 'production' && !parsed.PREVIEW_SIGNING_KEY) {
    throw new Error('PREVIEW_SIGNING_KEY is required in production (32+ characters).');
  }
  if (parsed.NODE_ENV === 'production' && !parsed.REDIS_URL) {
    throw new Error(
      'REDIS_URL is required in production (rate limits are shared across instances).',
    );
  }
  if (parsed.NODE_ENV === 'production' && !parsed.API_KEY_PEPPER) {
    throw new Error('API_KEY_PEPPER is required in production (32+ characters).');
  }
  if (parsed.NODE_ENV === 'production' && !parsed.GIFT_CARD_SECRET_KEY) {
    throw new Error('GIFT_CARD_SECRET_KEY is required in production (32+ characters).');
  }
  if (parsed.MEDIA_STORAGE === 'fs' && parsed.MEDIA_STORAGE_DIR === undefined) {
    throw new Error('MEDIA_STORAGE_DIR is required with MEDIA_STORAGE=fs.');
  }
  if (parsed.MEDIA_STORAGE === 'fs' && parsed.NODE_ENV === 'production') {
    throw new Error('MEDIA_STORAGE=fs is for development; production needs an object store.');
  }
  const platformDomain = parsed.PLATFORM_DOMAIN.toLowerCase();
  const local = platformDomain === 'localhost';
  const dashboardBaseUrl =
    parsed.DASHBOARD_BASE_URL ??
    (local ? 'http://localhost:5173' : `https://app.${platformDomain}`);
  const secret = parsed.BETTER_AUTH_SECRET;
  if (secret === undefined && parsed.NODE_ENV === 'production') {
    throw new Error('BETTER_AUTH_SECRET is required in production (32+ characters).');
  }
  return {
    databaseUrlApp: parsed.DATABASE_URL_APP,
    ...(parsed.DATABASE_URL_PLATFORM !== undefined && {
      databaseUrlPlatform: parsed.DATABASE_URL_PLATFORM,
    }),
    port: parsed.API_PORT ?? parsed.PORT ?? 4000,
    host: parsed.API_HOST,
    platformDomain,
    cursorSigningKey: parsed.CURSOR_SIGNING_KEY ?? DEVELOPMENT_CURSOR_KEY,
    ...(parsed.PREVIEW_SIGNING_KEY !== undefined && {
      previewSigningKey: parsed.PREVIEW_SIGNING_KEY,
    }),
    ...(parsed.HOSTED_CHECKOUT_URL !== undefined && {
      hostedCheckoutUrl: parsed.HOSTED_CHECKOUT_URL.replace(/\/+$/, ''),
    }),
    apiKeyPepper: {
      id: parsed.API_KEY_PEPPER_ID,
      secret: parsed.API_KEY_PEPPER ?? DEVELOPMENT_API_KEY_PEPPER,
    },
    ...(parsed.GIFT_CARD_SECRET_KEY !== undefined && {
      giftCardSecretKey: parsed.GIFT_CARD_SECRET_KEY,
    }),
    dashboardOrigins: parsed.DASHBOARD_ORIGINS.split(',')
      .map((origin) => origin.trim())
      .filter((origin) => origin !== ''),
    redisUrl: parsed.REDIS_URL,
    turnstileSecretKey: parsed.TURNSTILE_SECRET_KEY,
    hibpEnabled:
      (parsed.HIBP_ENABLED ?? (parsed.NODE_ENV === 'production' ? 'true' : 'false')) === 'true',
    smsMfaEnabled: parsed.PLATFORM_SMS_MFA_ENABLED === 'true',
    webauthn: {
      ...(parsed.WEBAUTHN_RP_ID && { rpId: parsed.WEBAUTHN_RP_ID }),
      ...(parsed.WEBAUTHN_RP_NAME && { rpName: parsed.WEBAUTHN_RP_NAME }),
    },
    provisioningPollMs: 2000,
    mediaPipelineIntervalMs: parsed.MEDIA_PIPELINE_INTERVAL_MS,
    ...(parsed.MEDIA_STORAGE === 'fs' &&
      parsed.MEDIA_STORAGE_DIR !== undefined && { mediaStorageDir: parsed.MEDIA_STORAGE_DIR }),
    logLevel: parsed.LOG_LEVEL,
    ...(parsed.I18N_CATALOG_DIR && parsed.I18N_CATALOG_BASE_URL && parsed.PLATFORM_VERSION
      ? {
          i18n: {
            catalogDir: parsed.I18N_CATALOG_DIR,
            catalogBaseUrl: parsed.I18N_CATALOG_BASE_URL,
            version: parsed.PLATFORM_VERSION,
          },
        }
      : {}),
    ...(secret === undefined
      ? {}
      : {
          auth: {
            secret,
            dashboardBaseUrl,
            allowedOrigins: (parsed.AUTH_ALLOWED_ORIGINS ?? new URL(dashboardBaseUrl).origin)
              .split(',')
              .map((origin) => origin.trim())
              .filter((origin) => origin !== ''),
            secureCookies: !local,
            apiBaseUrl: local
              ? `http://localhost:${parsed.API_PORT ?? parsed.PORT ?? 4000}`
              : `https://api.${platformDomain}`,
          },
        }),
  };
}
