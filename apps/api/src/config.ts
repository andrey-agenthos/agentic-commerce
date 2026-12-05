import { z } from 'zod';

const ApiEnv = z.object({
  DATABASE_URL_APP: z.string().min(1),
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
  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent']).default('info'),
});

export type ApiConfig = {
  databaseUrlApp: string;
  port: number;
  host: string;
  platformDomain: string;
  logLevel: z.infer<typeof ApiEnv>['LOG_LEVEL'];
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
  const platformDomain = parsed.PLATFORM_DOMAIN.toLowerCase();
  const local = platformDomain === 'localhost';
  const dashboardBaseUrl =
    parsed.DASHBOARD_BASE_URL ??
    (local ? 'http://localhost:3000' : `https://app.${platformDomain}`);
  const secret = parsed.BETTER_AUTH_SECRET;
  if (secret === undefined && !local) {
    throw new Error('BETTER_AUTH_SECRET is required outside local development.');
  }
  return {
    databaseUrlApp: parsed.DATABASE_URL_APP,
    port: parsed.API_PORT ?? parsed.PORT ?? 4000,
    host: parsed.API_HOST,
    platformDomain,
    logLevel: parsed.LOG_LEVEL,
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
