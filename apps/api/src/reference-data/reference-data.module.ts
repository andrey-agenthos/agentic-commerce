import {
  addressFormat,
  addressValidate,
  countryGet,
  countryList,
  countrySubdivisionList,
  currencyGet,
  currencyList,
  storefrontAddressFormat,
  storefrontAddressValidate,
  storefrontCountryGet,
  storefrontCountryList,
  storefrontCountrySubdivisionList,
  storefrontCurrencyGet,
  storefrontCurrencyList,
} from '@commerce/contracts';
import { Inject, Module, type DynamicModule, type OnModuleInit } from '@nestjs/common';
import { OperationHandlers } from '../gateway/handlers.js';
import { CHANNEL_COUNTRIES, NoChannelCountries, type ChannelCountries } from './ports.js';
import { referenceDataHandlers } from './reference-data.handlers.js';
import { ReferenceData } from './repository.js';

export type ReferenceDataModuleOptions = {
  /** F05.3 supplies the channel lookup; until then every channel is unknown. */
  channels?: ChannelCountries;
  /** Tests pass one they can `clear()`. */
  data?: ReferenceData;
};

/** Binds the reference-data operations of both surfaces (F05.1). */
@Module({})
export class ReferenceDataModule implements OnModuleInit {
  constructor(
    @Inject(OperationHandlers) private readonly handlers: OperationHandlers,
    @Inject(CHANNEL_COUNTRIES) private readonly channels: ChannelCountries,
    @Inject(ReferenceData) private readonly data: ReferenceData,
  ) {}

  static forRoot(options: ReferenceDataModuleOptions = {}): DynamicModule {
    return {
      module: ReferenceDataModule,
      providers: [
        { provide: CHANNEL_COUNTRIES, useValue: options.channels ?? new NoChannelCountries() },
        { provide: ReferenceData, useValue: options.data ?? new ReferenceData() },
      ],
    };
  }

  onModuleInit(): void {
    const h = referenceDataHandlers({ data: this.data, channels: this.channels });
    this.handlers.implement(countryList, h.countryList);
    this.handlers.implement(countryGet, h.countryGet);
    this.handlers.implement(countrySubdivisionList, h.countrySubdivisionList);
    this.handlers.implement(currencyList, h.currencyList);
    this.handlers.implement(currencyGet, h.currencyGet);
    this.handlers.implement(addressValidate, h.addressValidate);
    this.handlers.implement(addressFormat, h.addressFormat);
    this.handlers.implement(storefrontCountryList, h.storefrontCountryList);
    this.handlers.implement(storefrontCountryGet, h.countryGet);
    this.handlers.implement(storefrontCountrySubdivisionList, h.countrySubdivisionList);
    this.handlers.implement(storefrontCurrencyList, h.currencyList);
    this.handlers.implement(storefrontCurrencyGet, h.currencyGet);
    this.handlers.implement(storefrontAddressValidate, h.storefrontAddressValidate);
    this.handlers.implement(storefrontAddressFormat, h.addressFormat);
  }
}
