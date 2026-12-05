import {
  exchangeRateCreate,
  exchangeRateDelete,
  exchangeRateLatest,
  exchangeRateList,
  exchangeRateSettingsGet,
  exchangeRateSettingsUpdate,
  exchangeRateSyncNow,
} from '@commerce/contracts';
import { Inject, Module, type DynamicModule, type OnModuleInit } from '@nestjs/common';
import { DatabaseAuditWriter } from '../audit/writer.js';
import { OperationHandlers } from '../gateway/handlers.js';
import { exchangeRatesHandlers } from './exchange-rates.handlers.js';
import { NoExchangeRateUsage, type ExchangeRatesDependencies } from './ports.js';
import { RateProviders } from './providers.js';

const EXCHANGE_RATES_DEPENDENCIES = Symbol('EXCHANGE_RATES_DEPENDENCIES');

/** Binds the `exchange_rate.*` operations (F05.8). */
@Module({})
export class ExchangeRatesModule implements OnModuleInit {
  constructor(
    @Inject(OperationHandlers) private readonly handlers: OperationHandlers,
    @Inject(EXCHANGE_RATES_DEPENDENCIES) private readonly deps: ExchangeRatesDependencies,
  ) {}

  static forRoot(deps: Partial<ExchangeRatesDependencies> = {}): DynamicModule {
    const resolved: ExchangeRatesDependencies = {
      audit: deps.audit ?? new DatabaseAuditWriter(),
      providers: deps.providers ?? new RateProviders(),
      usage: deps.usage ?? new NoExchangeRateUsage(),
    };
    return {
      module: ExchangeRatesModule,
      providers: [{ provide: EXCHANGE_RATES_DEPENDENCIES, useValue: resolved }],
    };
  }

  onModuleInit(): void {
    const h = exchangeRatesHandlers(this.deps);
    this.handlers.implement(exchangeRateSettingsGet, h.settingsGet);
    this.handlers.implement(exchangeRateSettingsUpdate, h.settingsUpdate);
    this.handlers.implement(exchangeRateList, h.list);
    this.handlers.implement(exchangeRateLatest, h.latest);
    this.handlers.implement(exchangeRateCreate, h.create);
    this.handlers.implement(exchangeRateDelete, h.remove);
    this.handlers.implement(exchangeRateSyncNow, h.syncNow);
  }
}
