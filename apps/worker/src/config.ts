import { z } from 'zod';

const WorkerEnv = z.object({
  DATABASE_URL_APP: z.string().min(1),
  // The relay, the partition job and the purge cross environments (06 TN-07).
  DATABASE_URL_PLATFORM: z.string().min(1),
  REDIS_URL: z.string().min(1),
  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent']).default('info'),
});

export type WorkerConfig = {
  databaseUrlApp: string;
  databaseUrlPlatform: string;
  redisUrl: string;
  logLevel: z.infer<typeof WorkerEnv>['LOG_LEVEL'];
};

export function loadConfig(env: NodeJS.ProcessEnv = process.env): WorkerConfig {
  const parsed = WorkerEnv.parse(env);
  return {
    databaseUrlApp: parsed.DATABASE_URL_APP,
    databaseUrlPlatform: parsed.DATABASE_URL_PLATFORM,
    redisUrl: parsed.REDIS_URL,
    logLevel: parsed.LOG_LEVEL,
  };
}
