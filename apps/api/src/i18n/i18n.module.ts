import { uiI18nLocales } from '@commerce/contracts';
import { Inject, Module, type DynamicModule, type OnModuleInit } from '@nestjs/common';
import { OperationHandlers } from '../gateway/handlers.js';
import { CatalogService } from './catalog-service.js';
import { MemoryCatalogStorage, type CatalogStorage } from './catalog-storage.js';

export type I18nModuleOptions = {
  /** Where compiled catalogs are written. Defaults to memory: the API only reads the registry. */
  storage?: CatalogStorage;
};

/** Binds the UI localization operations of the dashboard (F26.2: `ui_i18n.locales`). */
@Module({})
export class I18nModule implements OnModuleInit {
  constructor(
    @Inject(OperationHandlers) private readonly handlers: OperationHandlers,
    @Inject(CatalogService) private readonly catalogs: CatalogService,
  ) {}

  static forRoot(options: I18nModuleOptions = {}): DynamicModule {
    return {
      module: I18nModule,
      providers: [
        {
          provide: CatalogService,
          useValue: new CatalogService(options.storage ?? new MemoryCatalogStorage()),
        },
      ],
    };
  }

  onModuleInit(): void {
    this.handlers.implement(uiI18nLocales, async (input) => {
      const rows = await this.catalogs.usableLocales(input.surface);
      return {
        items: rows.map((row) => ({
          code: row.code,
          native_name: row.native_name,
          english_name: row.english_name,
          direction: row.direction,
          // Only beta and ga locales are offered (usableLocales).
          status: row.status as 'beta' | 'ga',
          is_beta: row.status === 'beta',
          completeness_dashboard: row.completeness['_dashboard'] ?? 0,
          is_pseudo: row.is_pseudo,
        })),
      };
    });
  }
}
