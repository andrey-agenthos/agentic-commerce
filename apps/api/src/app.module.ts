import { Module, type DynamicModule, type OnApplicationShutdown } from '@nestjs/common';
import { closeDatabase } from '@commerce/db';
import type { AuthRuntime } from '@commerce/auth';
import { GatewayModule, type GatewayOptions } from './gateway/gateway.module.js';
import type { GatewayConfig } from './gateway/tokens.js';
import { HealthController } from './health/health.controller.js';
import { IdentityModule } from './identity/identity.module.js';

@Module({})
export class AppModule implements OnApplicationShutdown {
  static register(
    config: GatewayConfig,
    options: GatewayOptions = {},
    auth?: AuthRuntime,
  ): DynamicModule {
    return {
      module: AppModule,
      imports: [
        GatewayModule.forRoot(config, options),
        ...(auth === undefined ? [] : [IdentityModule.forRoot(auth)]),
      ],
      controllers: [HealthController],
    };
  }

  async onApplicationShutdown(): Promise<void> {
    await closeDatabase();
  }
}
