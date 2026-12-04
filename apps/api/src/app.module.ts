import { Module, type OnApplicationShutdown } from '@nestjs/common';
import { closeDatabase } from '@commerce/db';
import { HealthController } from './health/health.controller.js';

@Module({
  controllers: [HealthController],
})
export class AppModule implements OnApplicationShutdown {
  async onApplicationShutdown(): Promise<void> {
    await closeDatabase();
  }
}
