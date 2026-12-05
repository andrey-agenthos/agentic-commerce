import { newRequestId, registry as platformRegistry } from '@commerce/contracts';
import { NestFactory } from '@nestjs/core';
import { FastifyAdapter, type NestFastifyApplication } from '@nestjs/platform-fastify';
import { AppModule } from './app.module.js';
import { ApiKeyAuthenticator } from './api-keys/authenticator.js';
import { registryPermissionCatalog } from './api-keys/ports.js';
import { DEVELOPMENT_API_KEY_PEPPER, DEVELOPMENT_CURSOR_KEY, type ApiConfig } from './config.js';
import { ApiExceptionFilter } from './gateway/errors.js';
import { Gateway } from './gateway/gateway.js';
import type { GatewayOptions } from './gateway/gateway.module.js';

/** JSON bodies are capped at 1 MB; file uploads go through F09 upload sessions (BR-F04-50). */
export const BODY_LIMIT_BYTES = 1_048_576;

/**
 * Builds the Nest application on Fastify without listening, so tests can use `inject`.
 * The gateway (F04.1) owns request ids, the error envelope and every registry route.
 */
export async function createApp(
  config: Pick<ApiConfig, 'logLevel' | 'platformDomain'> &
    Partial<Pick<ApiConfig, 'cursorSigningKey' | 'apiKeyPepper' | 'dashboardOrigins'>>,
  options: GatewayOptions = {},
): Promise<NestFastifyApplication> {
  const keys = {
    pepper: config.apiKeyPepper ?? { id: 'v1', secret: DEVELOPMENT_API_KEY_PEPPER },
    dashboardOrigins: config.dashboardOrigins ?? [],
  };
  // Environment API keys authenticate every request unless a test supplies its own authenticator.
  const authenticator =
    options.authenticator ??
    (options.registry === undefined
      ? new ApiKeyAuthenticator(keys, registryPermissionCatalog(platformRegistry))
      : undefined);
  const gatewayOptions: GatewayOptions = { ...options, ...(authenticator && { authenticator }) };
  const silent = config.logLevel === 'silent';
  const documentationBaseUrl = `https://docs.${config.platformDomain}`;
  const adapter = new FastifyAdapter({
    logger: silent ? false : { level: config.logLevel },
    // Our own ids (BR-F04-40); a client's X-Request-Id never becomes the request id.
    genReqId: () => newRequestId(),
    requestIdHeader: false,
    bodyLimit: BODY_LIMIT_BYTES,
  });
  const app = await NestFactory.create<NestFastifyApplication>(
    AppModule.register(
      {
        platformDomain: config.platformDomain,
        documentationBaseUrl,
        cursorSigningKey: config.cursorSigningKey ?? DEVELOPMENT_CURSOR_KEY,
      },
      gatewayOptions,
      keys,
    ),
    adapter,
    { logger: silent ? false : ['fatal', 'error', 'warn', 'log'] },
  );
  app.useGlobalFilters(new ApiExceptionFilter(documentationBaseUrl));
  app.get(Gateway).register(adapter.getInstance());
  app.enableShutdownHooks();
  return app;
}
