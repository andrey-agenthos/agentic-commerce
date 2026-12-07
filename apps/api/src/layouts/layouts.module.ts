import {
  layoutDefinitionGet,
  layoutDefinitionList,
  layoutDefinitionPush,
  storefrontClientCreate,
  storefrontClientDelete,
  storefrontClientGet,
  storefrontClientList,
  storefrontClientUpdate,
} from '@commerce/contracts';
import { Inject, Module, type DynamicModule, type OnModuleInit } from '@nestjs/common';
import { DatabaseAuditWriter } from '../audit/writer.js';
import { OperationHandlers } from '../gateway/handlers.js';
import { NoStepUp } from '../members/ports.js';
import { layoutsHandlers } from './layouts.handlers.js';
import { DbChannelDirectory, NoLayouts, type LayoutsDependencies } from './ports.js';

const LAYOUTS_DEPENDENCIES = Symbol('LAYOUTS_DEPENDENCIES');

/** Fills what a caller leaves out with the stubs of 91 rule 3. */
export function resolveLayoutsDependencies(
  deps: Partial<LayoutsDependencies> = {},
): LayoutsDependencies {
  return {
    audit: deps.audit ?? new DatabaseAuditWriter(),
    stepUp: deps.stepUp ?? new NoStepUp(),
    layouts: deps.layouts ?? new NoLayouts(),
    channels: deps.channels ?? new DbChannelDirectory(),
  };
}

/** Binds the `storefront_client.*` and `layout_definition.*` operations (F27.2). */
@Module({})
export class LayoutsModule implements OnModuleInit {
  constructor(
    @Inject(OperationHandlers) private readonly handlers: OperationHandlers,
    @Inject(LAYOUTS_DEPENDENCIES) private readonly deps: LayoutsDependencies,
  ) {}

  /** F27.3 passes the `layouts` port over `storefront_layout`; the step-up comes from the F01 session. */
  static forRoot(deps: Partial<LayoutsDependencies> = {}): DynamicModule {
    return {
      module: LayoutsModule,
      providers: [{ provide: LAYOUTS_DEPENDENCIES, useValue: resolveLayoutsDependencies(deps) }],
    };
  }

  onModuleInit(): void {
    const h = layoutsHandlers(this.deps);
    this.handlers.implement(storefrontClientList, h.list);
    this.handlers.implement(storefrontClientGet, h.get);
    this.handlers.implement(storefrontClientCreate, h.create);
    this.handlers.implement(storefrontClientUpdate, h.update);
    this.handlers.implement(storefrontClientDelete, h.remove);
    this.handlers.implement(layoutDefinitionPush, h.push);
    this.handlers.implement(layoutDefinitionList, h.versionList);
    this.handlers.implement(layoutDefinitionGet, h.versionGet);
  }
}
