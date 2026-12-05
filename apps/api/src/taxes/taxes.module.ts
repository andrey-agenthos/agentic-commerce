import {
  taxClassCreate,
  taxClassDelete,
  taxClassGet,
  taxClassList,
  taxClassSetDefault,
  taxCalculate,
  taxEstimateDisplayPrice,
  taxSimulate,
  taxClassUpdate,
  channelTaxConfigGet,
  channelTaxConfigUpdate,
  taxAppListAvailable,
  taxConfigurationGet,
  taxConfigurationUpdate,
  taxRateDelete,
  taxRateEuReference,
  taxRateList,
  taxRatePrefillEu,
  taxRateUpsert,
} from '@commerce/contracts';
import { Inject, Module, type DynamicModule, type OnModuleInit } from '@nestjs/common';
import { DatabaseAuditWriter } from '../audit/writer.js';
import { OperationHandlers } from '../gateway/handlers.js';
import {
  NoChannelPriceListings,
  NoTaxClassReferences,
  NoTaxClassResolver,
  NoChannelPriceBulk,
  NoOpenCheckoutPrices,
  NoTaxProviders,
  type TaxesDependencies,
} from './ports.js';
import { calculationHandlers } from './calculation.js';
import { channelTaxHandlers } from './channel-tax.js';
import { ListingTaxModeConversion } from './mode-conversion.js';
import { taxesHandlers } from './taxes.handlers.js';

const TAXES_DEPENDENCIES = Symbol('TAXES_DEPENDENCIES');

/** Binds the `tax_class.*`, `tax_rate.*` and `tax_configuration.*` operations (F12.1). */
@Module({})
export class TaxesModule implements OnModuleInit {
  constructor(
    @Inject(OperationHandlers) private readonly handlers: OperationHandlers,
    @Inject(TAXES_DEPENDENCIES) private readonly deps: TaxesDependencies,
  ) {}

  /** F06, F07 and F17 pass the reference port that counts and repoints their `tax_class_id`. */
  static forRoot(deps: Partial<TaxesDependencies> = {}): DynamicModule {
    const resolved: TaxesDependencies = {
      audit: deps.audit ?? new DatabaseAuditWriter(),
      references: deps.references ?? new NoTaxClassReferences(),
      providers: deps.providers ?? new NoTaxProviders(),
      listings: deps.listings ?? new NoChannelPriceListings(),
      conversion:
        deps.conversion ??
        new ListingTaxModeConversion(new NoChannelPriceBulk(), new NoOpenCheckoutPrices()),
      classes: deps.classes ?? new NoTaxClassResolver(),
    };
    return {
      module: TaxesModule,
      providers: [{ provide: TAXES_DEPENDENCIES, useValue: resolved }],
    };
  }

  onModuleInit(): void {
    const h = taxesHandlers(this.deps);
    this.handlers.implement(taxClassList, h.list);
    this.handlers.implement(taxClassGet, h.get);
    this.handlers.implement(taxClassCreate, h.create);
    this.handlers.implement(taxClassUpdate, h.update);
    this.handlers.implement(taxClassSetDefault, h.setDefault);
    this.handlers.implement(taxClassDelete, h.remove);
    this.handlers.implement(taxRateList, h.rateList);
    this.handlers.implement(taxRateUpsert, h.rateUpsert);
    this.handlers.implement(taxRateDelete, h.rateDelete);
    this.handlers.implement(taxRatePrefillEu, h.prefillEu);
    this.handlers.implement(taxRateEuReference, h.euReference);
    this.handlers.implement(taxConfigurationGet, h.configurationGet);
    this.handlers.implement(taxConfigurationUpdate, h.configurationUpdate);
    const c = channelTaxHandlers(this.deps);
    this.handlers.implement(channelTaxConfigGet, c.get);
    this.handlers.implement(channelTaxConfigUpdate, c.update);
    this.handlers.implement(taxAppListAvailable, c.availableApps);
    const calc = calculationHandlers(this.deps);
    this.handlers.implement(taxCalculate, calc.calculate);
    this.handlers.implement(taxSimulate, calc.simulate);
    this.handlers.implement(taxEstimateDisplayPrice, calc.estimate);
  }
}
