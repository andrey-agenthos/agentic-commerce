import { Module, type DynamicModule, type OnApplicationShutdown } from '@nestjs/common';
import { closeDatabase } from '@commerce/db';
import { GatewayModule, type GatewayOptions } from './gateway/gateway.module.js';
import type { GatewayConfig } from './gateway/tokens.js';
import { HealthController } from './health/health.controller.js';

@Module({})
export class AppModule implements OnApplicationShutdown {
  static register(config: GatewayConfig, options: GatewayOptions = {}): DynamicModule {
    return {
      module: AppModule,
      imports: [GatewayModule.forRoot(config, options)],
      controllers: [HealthController],
    };
  }

  async onApplicationShutdown(): Promise<void> {
    await closeDatabase();
  }
}
