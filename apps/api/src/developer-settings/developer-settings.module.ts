import {
  developerSettingsGet,
  developerSettingsUpdate,
  storefrontCachePurge,
} from '@commerce/contracts';
import { NoopCachePurger } from '@commerce/events';
import { Inject, Module, type DynamicModule, type OnModuleInit } from '@nestjs/common';
import { DatabaseAuditWriter } from '../audit/writer.js';
import { OperationHandlers } from '../gateway/handlers.js';
import { DEVELOPER_SETTINGS_READER } from '../gateway/tokens.js';
import {
  developerSettingsHandlers,
  type DeveloperSettingsDependencies,
} from './developer-settings.handlers.js';
import type { DeveloperSettingsReader } from './settings.js';

const DEVELOPER_SETTINGS_OPTIONS = Symbol('DEVELOPER_SETTINGS_OPTIONS');

export type DeveloperSettingsModuleOptions = Partial<Omit<DeveloperSettingsDependencies, 'reader'>>;

/** `developer_settings.*` and `storefront_cache.purge` (F04.15). The reader is the gateway's. */
@Module({})
export class DeveloperSettingsModule implements OnModuleInit {
  constructor(
    @Inject(OperationHandlers) private readonly handlers: OperationHandlers,
    @Inject(DEVELOPER_SETTINGS_READER) private readonly reader: DeveloperSettingsReader,
    @Inject(DEVELOPER_SETTINGS_OPTIONS) private readonly options: DeveloperSettingsModuleOptions,
  ) {}

  static forRoot(options: DeveloperSettingsModuleOptions = {}): DynamicModule {
    return {
      module: DeveloperSettingsModule,
      providers: [{ provide: DEVELOPER_SETTINGS_OPTIONS, useValue: options }],
    };
  }

  onModuleInit(): void {
    const h = developerSettingsHandlers({
      reader: this.reader,
      purger: this.options.purger ?? new NoopCachePurger(),
      audit: this.options.audit ?? new DatabaseAuditWriter(),
      now: this.options.now ?? (() => new Date()),
    });
    this.handlers.implement(developerSettingsGet, h.get);
    this.handlers.implement(developerSettingsUpdate, h.update);
    this.handlers.implement(storefrontCachePurge, h.purge);
  }
}
