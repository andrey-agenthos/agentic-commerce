import { NestFactory } from '@nestjs/core';
import { FastifyAdapter, type NestFastifyApplication } from '@nestjs/platform-fastify';
import { AppModule } from './app.module.js';
import type { ApiConfig } from './config.js';

/**
 * Builds the Nest application on Fastify without listening, so tests can use `inject`.
 * The F04.1 gateway (request ids, error envelope, scope resolution, registry routes) plugs in here.
 */
export async function createApp(
  config: Pick<ApiConfig, 'logLevel'>,
): Promise<NestFastifyApplication> {
  const silent = config.logLevel === 'silent';
  const adapter = new FastifyAdapter({ logger: silent ? false : { level: config.logLevel } });
  const app = await NestFactory.create<NestFastifyApplication>(AppModule, adapter, {
    logger: silent ? false : ['fatal', 'error', 'warn', 'log'],
  });
  app.enableShutdownHooks();
  return app;
}
