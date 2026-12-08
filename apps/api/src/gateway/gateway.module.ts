import { registry as platformRegistry, type OperationRegistry } from '@commerce/contracts';
import { Module, type DynamicModule } from '@nestjs/common';
import { DeveloperSettingsReader } from '../developer-settings/settings.js';
import { DenyAllAuthenticator, NoEnvironmentResolver, StarterEntitlements } from './defaults.js';
import { Gateway } from './gateway.js';
import { OperationHandlers } from './handlers.js';
import type { Authenticator, EntitlementReader, EnvironmentResolver } from './ports.js';
import { MemoryRateLimitStore, type RateLimitStore } from './rate-limit.js';
import {
  AUTHENTICATOR,
  DEVELOPER_SETTINGS_READER,
  ENTITLEMENT_READER,
  ENVIRONMENT_RESOLVER,
  GATEWAY_CONFIG,
  OPERATION_REGISTRY,
  RATE_LIMIT_STORE,
  type GatewayConfig,
} from './tokens.js';

export type GatewayOptions = {
  /** Defaults to the platform registry. Tests pass their own. */
  registry?: OperationRegistry;
  /** Defaults to refusing every credential until F04.2. */
  authenticator?: Authenticator;
  /** Defaults to knowing no environment until F02.13. */
  environments?: EnvironmentResolver;
  /** Where the rate-limit buckets live. Defaults to memory (one process); production passes Redis. */
  rateLimitStore?: RateLimitStore;
  /** Plan entitlements (F03). Defaults to the Starter plan for everyone. */
  entitlements?: EntitlementReader;
  /** Developer settings as the request path reads them (F04.15). Defaults to the database, cached 30 s. */
  developerSettings?: DeveloperSettingsReader;
};

@Module({})
export class GatewayModule {
  static forRoot(config: GatewayConfig, options: GatewayOptions = {}): DynamicModule {
    return {
      module: GatewayModule,
      global: true,
      providers: [
        { provide: GATEWAY_CONFIG, useValue: config },
        { provide: OPERATION_REGISTRY, useValue: options.registry ?? platformRegistry },
        { provide: AUTHENTICATOR, useValue: options.authenticator ?? new DenyAllAuthenticator() },
        {
          provide: ENVIRONMENT_RESOLVER,
          useValue: options.environments ?? new NoEnvironmentResolver(),
        },
        {
          provide: ENTITLEMENT_READER,
          useValue: options.entitlements ?? new StarterEntitlements(),
        },
        {
          provide: RATE_LIMIT_STORE,
          useValue: options.rateLimitStore ?? new MemoryRateLimitStore(),
        },
        {
          provide: DEVELOPER_SETTINGS_READER,
          useValue: options.developerSettings ?? new DeveloperSettingsReader(),
        },
        OperationHandlers,
        Gateway,
      ],
      // The MCP server (F04.16) takes the same collaborators as the gateway.
      exports: [
        OperationHandlers,
        Gateway,
        GATEWAY_CONFIG,
        OPERATION_REGISTRY,
        AUTHENTICATOR,
        ENVIRONMENT_RESOLVER,
        ENTITLEMENT_READER,
        RATE_LIMIT_STORE,
        DEVELOPER_SETTINGS_READER,
      ],
    };
  }
}
