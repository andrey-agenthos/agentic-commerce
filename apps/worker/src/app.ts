import { NestFactory } from '@nestjs/core';
import type { INestApplicationContext } from '@nestjs/common';
import { AppModule } from './app.module.js';
import type { WorkerConfig } from './config.js';
import { consumers } from './consumers/index.js';
import { jobs } from './jobs/index.js';
import type { WorkerOptions } from './tokens.js';

/** The worker is a Nest application context: no HTTP server, only providers with lifecycles. */
export async function createWorker(
  config: WorkerConfig,
  options: Partial<WorkerOptions> = {},
): Promise<INestApplicationContext> {
  const context = await NestFactory.createApplicationContext(
    AppModule.register(config, { consumers, jobs, ...options }),
    { logger: config.logLevel === 'silent' ? false : ['error', 'warn', 'log'] },
  );
  context.enableShutdownHooks();
  return context;
}
