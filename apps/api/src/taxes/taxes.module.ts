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
  taxExemptionApprove,
  taxExemptionCreate,
  taxExemptionGet,
  taxExemptionList,
  taxExemptionListMine,
  taxExemptionReject,
  taxExemptionRevoke,
  taxExemptionSubmit,
  taxExemptionUpdate,
  vatCheckNumber,
  vatOverride,
  vatValidate,
  vatValidationHistory,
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
import { CustomerGroupPricingContext } from '../customers/groups.js';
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
import {
  exemptionExpiryTick,
  exemptionHandlers,
  TAXES_EXEMPTION_EXPIRY_JOB,
} from './exemptions.js';
import { ListingTaxModeConversion } from './mode-conversion.js';
import { taxesHandlers } from './taxes.handlers.js';
import { vatHandlers, VatValidator, ViesRestRegistry, type VatRegistry } from './vat.js';

const TAXES_DEPENDENCIES = Symbol('TAXES_DEPENDENCIES');
const TAXES_CONFIG = Symbol('TAXES_CONFIG');

export type TaxesModuleConfig = {
  /** BullMQ connection of the exemption expiry job (F12.5); no processor without it. */
  jobsConnection?: Redis | undefined;
  /** F12.4: the VAT registry (VIES by default); tests inject a fake. */
  vat?: VatRegistry | undefined;
};

/** Binds the `tax_class.*`, `tax_rate.*` and `tax_configuration.*` operations (F12.1). */
@Module({})
export class TaxesModule implements OnModuleInit, OnApplicationBootstrap, OnApplicationShutdown {
  readonly #log = new Logger(TaxesModule.name);
  #running: RunningJobs | undefined;

  constructor(
    @Inject(OperationHandlers) private readonly handlers: OperationHandlers,
    @Inject(TAXES_DEPENDENCIES) private readonly deps: TaxesDependencies,
    @Inject(TAXES_CONFIG) private readonly config: TaxesModuleConfig,
  ) {}

  /** F06, F07 and F17 pass the reference port that counts and repoints their `tax_class_id`. */
  static forRoot(
    deps: Partial<TaxesDependencies> = {},
    config: TaxesModuleConfig = {},
  ): DynamicModule {
    const resolved: TaxesDependencies = {
      audit: deps.audit ?? new DatabaseAuditWriter(),
      references: deps.references ?? new NoTaxClassReferences(),
      providers: deps.providers ?? new NoTaxProviders(),
      listings: deps.listings ?? new NoChannelPriceListings(),
      conversion:
        deps.conversion ??
        new ListingTaxModeConversion(new NoChannelPriceBulk(), new NoOpenCheckoutPrices()),
      classes: deps.classes ?? new NoTaxClassResolver(),
      customers: deps.customers ?? new CustomerGroupPricingContext(),
      vat: deps.vat ?? config.vat ?? new ViesRestRegistry(),
    };
    return {
      module: TaxesModule,
      providers: [
        { provide: TAXES_DEPENDENCIES, useValue: resolved },
        { provide: TAXES_CONFIG, useValue: config },
      ],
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
    const x = exemptionHandlers(this.deps);
    this.handlers.implement(taxExemptionList, x.list);
    this.handlers.implement(taxExemptionGet, x.get);
    this.handlers.implement(taxExemptionCreate, x.create);
    this.handlers.implement(taxExemptionUpdate, x.update);
    this.handlers.implement(taxExemptionApprove, x.approve);
    this.handlers.implement(taxExemptionReject, x.reject);
    this.handlers.implement(taxExemptionRevoke, x.revoke);
    this.handlers.implement(taxExemptionSubmit, x.submit);
    this.handlers.implement(taxExemptionListMine, x.listMine);
    const v = vatHandlers(new VatValidator(this.deps.vat ?? new ViesRestRegistry()));
    this.handlers.implement(vatValidate, v.validate);
    this.handlers.implement(vatOverride, v.override);
    this.handlers.implement(vatValidationHistory, v.history);
    this.handlers.implement(vatCheckNumber, v.check);
  }

  onApplicationBootstrap(): void {
    const connection = this.config.jobsConnection;
    if (!connection) return;
    this.#running = startJobProcessor(
      TAXES_EXEMPTION_EXPIRY_JOB,
      async () => {
        await exemptionExpiryTick();
      },
      {
        connection,
        onError: (error) => {
          this.#log.error(error instanceof Error ? error.stack : String(error));
        },
      },
    );
  }

  async onApplicationShutdown(): Promise<void> {
    await this.#running?.stop();
  }
}
