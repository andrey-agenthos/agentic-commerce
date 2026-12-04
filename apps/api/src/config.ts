import { z } from 'zod';

const ApiEnv = z.object({
  DATABASE_URL_APP: z.string().min(1),
  // Railway sets PORT; API_PORT wins locally.
  API_PORT: z.coerce.number().int().positive().optional(),
  PORT: z.coerce.number().int().positive().optional(),
  API_HOST: z.string().default('0.0.0.0'),
  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent']).default('info'),
});

export type ApiConfig = {
  databaseUrlApp: string;
  port: number;
  host: string;
  logLevel: z.infer<typeof ApiEnv>['LOG_LEVEL'];
};

export function loadConfig(env: NodeJS.ProcessEnv = process.env): ApiConfig {
  const parsed = ApiEnv.parse(env);
  return {
    databaseUrlApp: parsed.DATABASE_URL_APP,
    port: parsed.API_PORT ?? parsed.PORT ?? 4000,
    host: parsed.API_HOST,
    logLevel: parsed.LOG_LEVEL,
  };
}
