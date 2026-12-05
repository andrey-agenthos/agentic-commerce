import {
  apiKeyCreate,
  apiKeyGet,
  apiKeyList,
  apiKeyRevoke,
  apiKeyUpdate,
  type OperationRegistry,
} from '@commerce/contracts';
import { Inject, Module, type DynamicModule, type OnModuleInit } from '@nestjs/common';
import { OperationHandlers } from '../gateway/handlers.js';
import { apiKeyHandlers } from './api-keys.handlers.js';
import {
  API_KEY_EVENTS,
  API_KEY_OPTIONS,
  NoopApiKeyEvents,
  PERMISSION_CATALOG,
  registryPermissionCatalog,
  type ApiKeyEvents,
  type ApiKeyOptions,
  type PermissionCatalog,
} from './ports.js';

export type ApiKeysModuleOptions = {
  keys: ApiKeyOptions;
  registry: OperationRegistry;
  /** F04.8 supplies the outbox-backed emitter; until then events are dropped. */
  events?: ApiKeyEvents;
  catalog?: PermissionCatalog;
};

/** Binds the `api_key.*` operations (F04.2). */
@Module({})
export class ApiKeysModule implements OnModuleInit {
  constructor(
    @Inject(OperationHandlers) private readonly handlers: OperationHandlers,
    @Inject(API_KEY_OPTIONS) private readonly options: ApiKeyOptions,
    @Inject(PERMISSION_CATALOG) private readonly catalog: PermissionCatalog,
    @Inject(API_KEY_EVENTS) private readonly events: ApiKeyEvents,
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
        { provide: API_KEY_EVENTS, useValue: options.events ?? new NoopApiKeyEvents() },
      ],
    };
  }

  onModuleInit(): void {
    const keys = apiKeyHandlers({
      options: this.options,
      catalog: this.catalog,
      events: this.events,
    });
    this.handlers.implement(apiKeyList, keys.list);
    this.handlers.implement(apiKeyGet, keys.get);
    this.handlers.implement(apiKeyCreate, keys.create);
    this.handlers.implement(apiKeyUpdate, keys.update);
    this.handlers.implement(apiKeyRevoke, keys.revoke);
  }
}
