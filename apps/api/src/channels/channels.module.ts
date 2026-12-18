import {
  channelActivate,
  channelCreate,
  channelDuplicate,
  channelSettingsDefaults,
  channelDeactivate,
  channelDelete,
  channelDeletePreflight,
  channelGet,
  channelList,
  channelReadiness,
  channelRenderUrl,
  channelReorder,
  channelSetCountries,
  channelSetDefault,
  channelSetLocales,
  channelUpdate,
  storefrontChannelGet,
  storefrontChannelList,
  storefrontShopGet,
} from '@commerce/contracts';
import { Inject, Module, type DynamicModule, type OnModuleInit } from '@nestjs/common';
import { DatabaseAuditWriter } from '../audit/writer.js';
import { OperationHandlers } from '../gateway/handlers.js';
import { channelsHandlers } from './channels.handlers.js';
import { ChannelSettingsRegistry, NoListingCopier } from './providers.js';
import { NoChannelUsage, UnlimitedChannels, type ChannelsDependencies } from './ports.js';
import { storefrontChannelHandlers } from './storefront.handlers.js';

const CHANNELS_DEPENDENCIES = Symbol('CHANNELS_DEPENDENCIES');

/** Fills what a caller leaves out with the stubs of 91 rule 3. */
export function resolveChannelsDependencies(
  deps: Partial<ChannelsDependencies> = {},
): ChannelsDependencies {
  const providers = deps.providers ?? new ChannelSettingsRegistry();
  return {
    audit: deps.audit ?? new DatabaseAuditWriter(),
    limits: deps.limits ?? new UnlimitedChannels(),
    usage: deps.usage ?? new NoChannelUsage(),
    readiness: [...(deps.readiness ?? []), providers.readiness()],
    providers,
    assignments: deps.assignments ?? {},
    copier: deps.copier ?? new NoListingCopier(),
  };
}

/** Binds the `channel.*` operations and the Storefront channel and shop reads (F05.3). */
@Module({})
export class ChannelsModule implements OnModuleInit {
  constructor(
    @Inject(OperationHandlers) private readonly handlers: OperationHandlers,
    @Inject(CHANNELS_DEPENDENCIES) private readonly deps: ChannelsDependencies,
  ) {}

  /** Later slices pass the plan limit (F03), usage (F18…), the settings providers of F10/F12/F15/F16/F18 and the assignment ports. */
  static forRoot(deps: Partial<ChannelsDependencies> = {}): DynamicModule {
    const resolved = resolveChannelsDependencies(deps);
    return {
      module: ChannelsModule,
      providers: [{ provide: CHANNELS_DEPENDENCIES, useValue: resolved }],
    };
  }

  onModuleInit(): void {
    const h = channelsHandlers(this.deps);
    this.handlers.implement(channelList, h.list);
    this.handlers.implement(channelGet, h.get);
    this.handlers.implement(channelCreate, h.create);
    this.handlers.implement(channelDuplicate, h.duplicate);
    this.handlers.implement(channelSettingsDefaults, h.settingsDefaults);
    this.handlers.implement(channelUpdate, h.update);
    this.handlers.implement(channelSetCountries, h.setCountries);
    this.handlers.implement(channelSetLocales, h.setLocales);
    this.handlers.implement(channelActivate, h.activate);
    this.handlers.implement(channelDeactivate, h.deactivate);
    this.handlers.implement(channelDeletePreflight, h.deletePreflight);
    this.handlers.implement(channelDelete, h.remove);
    this.handlers.implement(channelReadiness, h.readiness);
    this.handlers.implement(channelSetDefault, h.setDefault);
    this.handlers.implement(channelReorder, h.reorder);
    this.handlers.implement(channelRenderUrl, h.renderUrl);
    const s = storefrontChannelHandlers();
    this.handlers.implement(storefrontChannelGet, s.get);
    this.handlers.implement(storefrontChannelList, s.list);
    this.handlers.implement(storefrontShopGet, s.shop);
  }
}
