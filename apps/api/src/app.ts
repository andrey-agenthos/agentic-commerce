import { createAuthRuntime, type AuthRuntime } from '@commerce/auth';
import { newRequestId } from '@commerce/contracts';
import { NestFactory } from '@nestjs/core';
import { FastifyAdapter, type NestFastifyApplication } from '@nestjs/platform-fastify';
import { AppModule } from './app.module.js';
import type { ApiConfig } from './config.js';
import { ApiExceptionFilter } from './gateway/errors.js';
import { DenyAllAuthenticator } from './gateway/defaults.js';
import { Gateway } from './gateway/gateway.js';
import type { GatewayOptions } from './gateway/gateway.module.js';
import { SessionAuthenticator } from './identity/session-authenticator.js';
import { randomBytes } from 'node:crypto';

/** JSON bodies are capped at 1 MB; file uploads go through F09 upload sessions (BR-F04-50). */
export const BODY_LIMIT_BYTES = 1_048_576;

/**
 * Builds the Nest application on Fastify without listening, so tests can use `inject`.
 * The gateway (F04.1) owns request ids, the error envelope and every registry route.
 */
export async function createApp(
  config: Pick<ApiConfig, 'logLevel' | 'platformDomain'> & Partial<Pick<ApiConfig, 'auth'>>,
  options: GatewayOptions & { authRuntime?: AuthRuntime } = {},
): Promise<NestFastifyApplication> {
  const silent = config.logLevel === 'silent';
  const documentationBaseUrl = `https://docs.${config.platformDomain}`;
  const adapter = new FastifyAdapter({
    logger: silent ? false : { level: config.logLevel },
    // Our own ids (BR-F04-40); a client's X-Request-Id never becomes the request id.
    genReqId: () => newRequestId(),
    requestIdHeader: false,
    bodyLimit: BODY_LIMIT_BYTES,
  });
  // The identity operations belong to the platform registry; a test registry has none of them.
  const auth =
    options.registry === undefined
      ? (options.authRuntime ??
        createAuthRuntime({
          // Without configuration (tests, bare local runs) the secret is ephemeral: sessions die with the process.
          secret: config.auth?.secret ?? randomBytes(32).toString('hex'),
          apiBaseUrl: config.auth?.apiBaseUrl ?? `http://${config.platformDomain}`,
          dashboardBaseUrl: config.auth?.dashboardBaseUrl ?? 'http://localhost:3000',
          secureCookies: config.auth?.secureCookies ?? false,
          allowedOrigins: config.auth?.allowedOrigins ?? ['http://localhost:3000'],
        }))
      : undefined;
  const gatewayOptions: GatewayOptions = { ...options };
  delete (gatewayOptions as { authRuntime?: AuthRuntime }).authRuntime;
  const app = await NestFactory.create<NestFastifyApplication>(
    AppModule.register(
      { platformDomain: config.platformDomain, documentationBaseUrl },
      auth === undefined
        ? gatewayOptions
        : {
            ...gatewayOptions,
            authenticator:
              gatewayOptions.authenticator ??
              new SessionAuthenticator(auth, new DenyAllAuthenticator()),
          },
      auth,
    ),
    adapter,
    { logger: silent ? false : ['fatal', 'error', 'warn', 'log'] },
  );
  app.useGlobalFilters(new ApiExceptionFilter(documentationBaseUrl));
  app.get(Gateway).register(adapter.getInstance());
  app.enableShutdownHooks();
  return app;
}
