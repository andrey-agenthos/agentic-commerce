import {
  navRecordVisit,
  savedViewCreate,
  savedViewDelete,
  savedViewDuplicate,
  savedViewGet,
  savedViewList,
  savedViewReorder,
  savedViewSetDefault,
  savedViewUpdate,
  userPreferenceDelete,
  userPreferenceGet,
  userPreferenceSet,
} from '@commerce/contracts';
import { Inject, Module, type DynamicModule, type OnModuleInit } from '@nestjs/common';
import { DatabaseAuditWriter } from '../audit/writer.js';
import { OperationHandlers } from '../gateway/handlers.js';
import { savedViewsHandlers, type SavedViewsDependencies } from './saved-views.handlers.js';

const SAVED_VIEWS_DEPENDENCIES = Symbol('SAVED_VIEWS_DEPENDENCIES');

/** Binds the `saved_view.*`, `user_preference.*` and `nav.record_visit` operations (F25.5). */
@Module({})
export class SavedViewsModule implements OnModuleInit {
  constructor(
    @Inject(OperationHandlers) private readonly handlers: OperationHandlers,
    @Inject(SAVED_VIEWS_DEPENDENCIES) private readonly deps: SavedViewsDependencies,
  ) {}

  static forRoot(deps: Partial<SavedViewsDependencies> = {}): DynamicModule {
    const resolved: SavedViewsDependencies = { audit: deps.audit ?? new DatabaseAuditWriter() };
    return {
      module: SavedViewsModule,
      providers: [{ provide: SAVED_VIEWS_DEPENDENCIES, useValue: resolved }],
    };
  }

  onModuleInit(): void {
    const h = savedViewsHandlers(this.deps);
    this.handlers.implement(savedViewList, h.list);
    this.handlers.implement(savedViewGet, h.get);
    this.handlers.implement(savedViewCreate, h.create);
    this.handlers.implement(savedViewUpdate, h.update);
    this.handlers.implement(savedViewDelete, h.remove);
    this.handlers.implement(savedViewReorder, h.reorder);
    this.handlers.implement(savedViewSetDefault, h.setDefault);
    this.handlers.implement(savedViewDuplicate, h.duplicate);
    this.handlers.implement(userPreferenceGet, h.preferenceGet);
    this.handlers.implement(userPreferenceSet, h.preferenceSet);
    this.handlers.implement(userPreferenceDelete, h.preferenceDelete);
    this.handlers.implement(navRecordVisit, h.recordVisit);
  }
}
