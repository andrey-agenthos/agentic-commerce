import {
  translationBulkUpsert,
  translationCoverage,
  translationDelete,
  translationGet,
  translationList,
  translationMarkUpToDate,
  translationPublish,
  translationUnpublish,
  translationUpsert,
} from '@commerce/contracts';
import { Inject, Module, type DynamicModule, type OnModuleInit } from '@nestjs/common';
import { DatabaseAuditWriter } from '../audit/writer.js';
import { OperationHandlers } from '../gateway/handlers.js';
import type { TranslationsDependencies } from './ports.js';
import { translationsHandlers } from './translations.handlers.js';

const TRANSLATIONS_DEPENDENCIES = Symbol('TRANSLATIONS_DEPENDENCIES');

/** Binds the generic `translation.*` operations (F05.9). */
@Module({})
export class TranslationsModule implements OnModuleInit {
  constructor(
    @Inject(OperationHandlers) private readonly handlers: OperationHandlers,
    @Inject(TRANSLATIONS_DEPENDENCIES) private readonly deps: TranslationsDependencies,
  ) {}

  static forRoot(deps: Partial<TranslationsDependencies> = {}): DynamicModule {
    const resolved: TranslationsDependencies = { audit: deps.audit ?? new DatabaseAuditWriter() };
    return {
      module: TranslationsModule,
      providers: [{ provide: TRANSLATIONS_DEPENDENCIES, useValue: resolved }],
    };
  }

  onModuleInit(): void {
    const h = translationsHandlers(this.deps);
    this.handlers.implement(translationGet, h.get);
    this.handlers.implement(translationList, h.list);
    this.handlers.implement(translationUpsert, h.upsert);
    this.handlers.implement(translationBulkUpsert, h.bulkUpsert);
    this.handlers.implement(translationPublish, h.publish);
    this.handlers.implement(translationUnpublish, h.unpublish);
    this.handlers.implement(translationDelete, h.remove);
    this.handlers.implement(translationMarkUpToDate, h.markUpToDate);
    this.handlers.implement(translationCoverage, h.coverage);
  }
}
