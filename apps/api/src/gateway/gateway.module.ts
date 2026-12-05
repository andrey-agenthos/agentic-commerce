import { registry as platformRegistry, type OperationRegistry } from '@commerce/contracts';
import { Module, type DynamicModule } from '@nestjs/common';
import { DenyAllAuthenticator, NoEnvironmentResolver } from './defaults.js';
import { Gateway } from './gateway.js';
import { OperationHandlers } from './handlers.js';
import type { Authenticator, EnvironmentResolver } from './ports.js';
import {
  AUTHENTICATOR,
  ENVIRONMENT_RESOLVER,
  GATEWAY_CONFIG,
  OPERATION_REGISTRY,
  type GatewayConfig,
} from './tokens.js';

export type GatewayOptions = {
  /** Defaults to the platform registry. Tests pass their own. */
  registry?: OperationRegistry;
  /** Defaults to refusing every credential until F04.2. */
  authenticator?: Authenticator;
  /** Defaults to knowing no environment until F02.13. */
  environments?: EnvironmentResolver;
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
        OperationHandlers,
        Gateway,
      ],
      exports: [OperationHandlers, Gateway],
    };
  }
}
