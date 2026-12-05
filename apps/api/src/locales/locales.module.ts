import {
  environmentLocaleAdd,
  environmentLocaleChangeDefault,
  environmentLocaleList,
  environmentLocaleRemove,
  environmentLocaleUpdate,
} from '@commerce/contracts';
import { Inject, Module, type DynamicModule, type OnModuleInit } from '@nestjs/common';
import { DatabaseAuditWriter } from '../audit/writer.js';
import { OperationHandlers } from '../gateway/handlers.js';
import { localesHandlers } from './locales.handlers.js';
import { NoDefaultLocaleSwap, UnlimitedLocales, type LocalesDependencies } from './ports.js';

const LOCALES_DEPENDENCIES = Symbol('LOCALES_DEPENDENCIES');

/** Binds the `environment_locale.*` operations (F05.7). */
@Module({})
export class LocalesModule implements OnModuleInit {
  constructor(
    @Inject(OperationHandlers) private readonly handlers: OperationHandlers,
    @Inject(LOCALES_DEPENDENCIES) private readonly deps: LocalesDependencies,
  ) {}

  static forRoot(deps: Partial<LocalesDependencies> = {}): DynamicModule {
    const resolved: LocalesDependencies = {
      audit: deps.audit ?? new DatabaseAuditWriter(),
      limits: deps.limits ?? new UnlimitedLocales(),
      swap: deps.swap ?? new NoDefaultLocaleSwap(),
    };
    return {
      module: LocalesModule,
      providers: [{ provide: LOCALES_DEPENDENCIES, useValue: resolved }],
    };
  }

  onModuleInit(): void {
    const h = localesHandlers(this.deps);
    this.handlers.implement(environmentLocaleList, h.list);
    this.handlers.implement(environmentLocaleAdd, h.add);
    this.handlers.implement(environmentLocaleUpdate, h.update);
    this.handlers.implement(environmentLocaleRemove, h.remove);
    this.handlers.implement(environmentLocaleChangeDefault, h.changeDefault);
  }
}
