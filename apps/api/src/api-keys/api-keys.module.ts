import {
  apiKeyCreate,
  apiKeyGet,
  apiKeyList,
  apiKeyRevoke,
  apiKeyRotate,
  apiKeyUpdate,
  type OperationRegistry,
} from '@commerce/contracts';
import { startJobProcessor, type RunningJobs } from '@commerce/events';
import {
  Inject,
  Logger,
  Module,
  type DynamicModule,
  type OnApplicationBootstrap,
  type OnApplicationShutdown,
  type OnModuleInit,
} from '@nestjs/common';
import type { Redis } from 'ioredis';
import { API_KEY_SWEEP_JOB, apiKeySweeper } from './sweeper.js';
import { DatabaseAuditWriter } from '../audit/writer.js';
import { OperationHandlers } from '../gateway/handlers.js';
import { apiKeyHandlers } from './api-keys.handlers.js';
import {
  API_KEY_EVENTS,
  API_KEY_OPTIONS,
  OutboxApiKeyEvents,
  PERMISSION_CATALOG,
  registryPermissionCatalog,
  NoopApiKeyNotifier,
  API_KEY_NOTIFIER,
  type ApiKeyEvents,
  type ApiKeyNotifier,
  type ApiKeyOptions,
  type PermissionCatalog,
} from './ports.js';

const API_KEY_JOBS = Symbol('API_KEY_JOBS');

export type ApiKeysModuleOptions = {
  keys: ApiKeyOptions;
  registry: OperationRegistry;
  /** Default: the outbox (F04.8). */
  events?: ApiKeyEvents;
  catalog?: PermissionCatalog;
  notifier?: ApiKeyNotifier;
  /** A BullMQ connection (`createRedis`): when set, this process runs the `api_keys.sweep` job the worker schedules. */
  jobsConnection?: Redis;
};

/** Binds the `api_key.*` operations (F04.2). */
@Module({})
export class ApiKeysModule implements OnModuleInit, OnApplicationBootstrap, OnApplicationShutdown {
  readonly #log = new Logger('api-keys');
  #sweeper: RunningJobs | undefined;

  constructor(
    @Inject(OperationHandlers) private readonly handlers: OperationHandlers,
    @Inject(API_KEY_OPTIONS) private readonly options: ApiKeyOptions,
    @Inject(PERMISSION_CATALOG) private readonly catalog: PermissionCatalog,
    @Inject(API_KEY_EVENTS) private readonly events: ApiKeyEvents,
    @Inject(API_KEY_NOTIFIER) private readonly notifier: ApiKeyNotifier,
    @Inject(API_KEY_JOBS) private readonly jobs: Redis | null,
  ) {}

  static forRoot(options: ApiKeysModuleOptions): DynamicModule {
    return {
      module: ApiKeysModule,
      providers: [
        { provide: API_KEY_OPTIONS, useValue: options.keys },
        {
          provide: PERMISSION_CATALOG,
          useValue: options.catalog ?? registryPermissionCatalog(options.registry),
        },
        { provide: API_KEY_NOTIFIER, useValue: options.notifier ?? new NoopApiKeyNotifier() },
        { provide: API_KEY_JOBS, useValue: options.jobsConnection ?? null },
        { provide: API_KEY_EVENTS, useValue: options.events ?? new OutboxApiKeyEvents() },
      ],
    };
  }

  onApplicationBootstrap(): void {
    if (!this.jobs) return;
    const sweeper = apiKeySweeper({ events: this.events, notifier: this.notifier });
    this.#sweeper = startJobProcessor(API_KEY_SWEEP_JOB, () => sweeper.tick(), {
      connection: this.jobs,
      onError: (error) => {
        this.#log.error(error instanceof Error ? error.stack : String(error));
      },
    });
  }

  async onApplicationShutdown(): Promise<void> {
    await this.#sweeper?.stop();
  }

  onModuleInit(): void {
    const keys = apiKeyHandlers({
      options: this.options,
      catalog: this.catalog,
      events: this.events,
      audit: new DatabaseAuditWriter(),
    });
    this.handlers.implement(apiKeyList, keys.list);
    this.handlers.implement(apiKeyGet, keys.get);
    this.handlers.implement(apiKeyCreate, keys.create);
    this.handlers.implement(apiKeyUpdate, keys.update);
    this.handlers.implement(apiKeyRotate, keys.rotate);
    this.handlers.implement(apiKeyRevoke, keys.revoke);
  }
}
