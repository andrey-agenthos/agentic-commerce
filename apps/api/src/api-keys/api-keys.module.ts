import {
  orgApiKeyCreate,
  orgApiKeyGet,
  orgApiKeyList,
  orgApiKeyRevoke,
  orgApiKeyRotate,
  orgApiKeyUpdate,
  personalAccessTokenCreate,
  personalAccessTokenList,
  personalAccessTokenListForOrg,
  personalAccessTokenRevoke,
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
import type { AccessResolver } from '../access/resolver.js';
import type { EnvironmentResolver } from '../gateway/ports.js';
import { NoStepUp, type StepUp } from '../members/ports.js';
import { apiKeyHandlers } from './api-keys.handlers.js';
import { orgKeyHandlers } from './org-keys.handlers.js';
import { personalTokenHandlers } from './personal-tokens.js';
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
  /** F04.4: reads what a user holds, for the no-escalation rule of organization keys and token memberships. */
  access?: AccessResolver;
  environments?: EnvironmentResolver;
  /** F01 step-up for creating and rotating organization keys and creating tokens. Default: none. */
  stepUp?: StepUp;
};

const API_KEY_EXTRAS = Symbol('API_KEY_EXTRAS');
type ApiKeyExtras = {
  access?: AccessResolver | undefined;
  environments?: EnvironmentResolver | undefined;
  stepUp?: StepUp | undefined;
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
    @Inject(API_KEY_EXTRAS) private readonly extras: ApiKeyExtras,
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
        {
          provide: API_KEY_EXTRAS,
          useValue: {
            access: options.access,
            environments: options.environments,
            stepUp: options.stepUp,
          } satisfies ApiKeyExtras,
        },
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

    const audit = new DatabaseAuditWriter();
    const stepUp = this.extras.stepUp ?? new NoStepUp();
    const orgKeys = orgKeyHandlers({
      options: this.options,
      audit,
      access: this.extras.access,
      stepUp,
    });
    this.handlers.implement(orgApiKeyList, orgKeys.list);
    this.handlers.implement(orgApiKeyGet, orgKeys.get);
    this.handlers.implement(orgApiKeyCreate, orgKeys.create);
    this.handlers.implement(orgApiKeyUpdate, orgKeys.update);
    this.handlers.implement(orgApiKeyRotate, orgKeys.rotate);
    this.handlers.implement(orgApiKeyRevoke, orgKeys.revoke);
    const tokens = personalTokenHandlers({
      options: this.options,
      access: this.extras.access,
      environments: this.extras.environments,
      stepUp,
    });
    this.handlers.implement(personalAccessTokenList, tokens.list);
    this.handlers.implement(personalAccessTokenCreate, tokens.create);
    this.handlers.implement(personalAccessTokenRevoke, tokens.revoke);
    this.handlers.implement(personalAccessTokenListForOrg, tokens.listForOrg);
  }
}
