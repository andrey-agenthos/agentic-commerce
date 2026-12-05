import { closeDatabase } from '@commerce/db';
import { Module, type DynamicModule, type OnApplicationShutdown } from '@nestjs/common';
import type { WorkerConfig } from './config.js';
import { WORKER_CONFIG, WORKER_OPTIONS, type WorkerOptions } from './tokens.js';
import { WorkerService } from './worker.service.js';

@Module({})
export class AppModule implements OnApplicationShutdown {
  static register(config: WorkerConfig, options: WorkerOptions): DynamicModule {
    return {
      module: AppModule,
      providers: [
        { provide: WORKER_CONFIG, useValue: config },
        { provide: WORKER_OPTIONS, useValue: options },
        WorkerService,
      ],
    };
  }

  async onApplicationShutdown(): Promise<void> {
    await closeDatabase();
  }
}
