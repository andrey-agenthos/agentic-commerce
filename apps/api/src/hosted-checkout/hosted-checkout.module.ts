import {
  hostedCheckoutChannelSettingsList,
  hostedCheckoutChannelSettingsUpdate,
  hostedCheckoutConfigGet,
  hostedCheckoutDisable,
  hostedCheckoutEnable,
  hostedCheckoutHandoffRedeem,
  hostedCheckoutPermalinkBuild,
  hostedCheckoutReadiness,
  hostedCheckoutSettingsGet,
  hostedCheckoutSettingsTranslationUpdate,
  hostedCheckoutSettingsUpdate,
  hostedCheckoutUrlCreate,
  hostedCheckoutUrlCreateAdmin,
} from '@commerce/contracts';
import { Inject, Module, type DynamicModule, type OnModuleInit } from '@nestjs/common';
import { AUDIT_WRITER } from '../audit/ports.js';
import { DEVELOPMENT_CURSOR_KEY } from '../config.js';
import { OperationHandlers } from '../gateway/handlers.js';
import { hostedCheckoutHandlers } from './hosted-checkout.handlers.js';
import {
  resolveHostedCheckoutDependencies,
  type HostedCheckoutDependencies,
  type HostedCheckoutModuleOptions,
} from './ports.js';

const HOSTED_CHECKOUT_DEPENDENCIES = Symbol('HOSTED_CHECKOUT_DEPENDENCIES');

/** Binds the F30 hosted checkout settings, readiness and handoff operations (F30.1, F30.2, F30.4). */
@Module({})
export class HostedCheckoutModule implements OnModuleInit {
  constructor(
    @Inject(OperationHandlers) private readonly handlers: OperationHandlers,
    @Inject(HOSTED_CHECKOUT_DEPENDENCIES) private readonly deps: HostedCheckoutDependencies,
  ) {}

  static forRoot(options: HostedCheckoutModuleOptions = {}): DynamicModule {
    const deps = resolveHostedCheckoutDependencies({
      ...options,
      secret: options.secret ?? DEVELOPMENT_CURSOR_KEY,
    });
    return {
      module: HostedCheckoutModule,
      providers: [
        { provide: HOSTED_CHECKOUT_DEPENDENCIES, useValue: deps },
        { provide: AUDIT_WRITER, useValue: deps.audit },
      ],
    };
  }

  onModuleInit(): void {
    const h = hostedCheckoutHandlers(this.deps, this.handlers);
    this.handlers.implement(hostedCheckoutSettingsGet, h.settingsGet);
    this.handlers.implement(hostedCheckoutSettingsUpdate, h.settingsUpdate);
    this.handlers.implement(hostedCheckoutSettingsTranslationUpdate, h.translationUpdate);
    this.handlers.implement(hostedCheckoutChannelSettingsList, h.channelSettingsList);
    this.handlers.implement(hostedCheckoutChannelSettingsUpdate, h.channelSettingsUpdate);
    this.handlers.implement(hostedCheckoutReadiness, h.readiness);
    this.handlers.implement(hostedCheckoutEnable, h.enable);
    this.handlers.implement(hostedCheckoutDisable, h.disable);
    this.handlers.implement(hostedCheckoutConfigGet, h.configGet);
    this.handlers.implement(hostedCheckoutUrlCreate, h.urlCreate);
    this.handlers.implement(hostedCheckoutUrlCreateAdmin, h.urlCreateAdmin);
    this.handlers.implement(hostedCheckoutHandoffRedeem, h.handoffRedeem);
    this.handlers.implement(hostedCheckoutPermalinkBuild, h.permalinkBuild);
  }
}
