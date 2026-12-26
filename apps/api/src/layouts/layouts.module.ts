import {
  layoutDefinitionGet,
  layoutDefinitionList,
  layoutDefinitionPush,
  storefrontClientCreate,
  storefrontClientDelete,
  storefrontClientGet,
  storefrontClientList,
  storefrontClientUpdate,
  storefrontLayoutAddSection,
  storefrontLayoutAllowedActions,
  storefrontLayoutCreate,
  storefrontLayoutDelete,
  storefrontLayoutDiscardDraft,
  storefrontLayoutGet,
  storefrontLayoutList,
  storefrontLayoutMoveSection,
  storefrontLayoutPreviewToken,
  storefrontLayoutPublish,
  storefrontLayoutRemoveSection,
  storefrontLayoutResolve,
  storefrontLayoutRestoreRevision,
  storefrontLayoutRevisions,
  storefrontLayoutRotatePreviewSecret,
  storefrontLayoutSetFields,
  storefrontLayoutSetSectionLayout,
  storefrontLayoutSetSlotBlock,
  storefrontLayoutTargets,
  storefrontLayoutTranslate,
  storefrontLayoutUpdate,
  storefrontLayoutValidate,
} from '@commerce/contracts';
import { Inject, Module, type DynamicModule, type OnModuleInit } from '@nestjs/common';
import { DatabaseAuditWriter } from '../audit/writer.js';
import { OperationHandlers } from '../gateway/handlers.js';
import { registerUsageEntity } from '../media/usages.js';
import { NoStepUp } from '../members/ports.js';
import { KeyChannelAccess } from '../products/ports.js';
import { layoutRevisionHandlers } from './layout-revisions.handlers.js';
import { DbLayoutAttention } from './layout-store.js';
import { layoutTranslationHandlers } from './layout-translations.js';
import { layoutsHandlers } from './layouts.handlers.js';
import {
  CatalogReferenceDirectory,
  DbChannelDirectory,
  DbLayoutLocales,
  LAYOUT_USAGE_ENTITY,
  MediaLayoutUsages,
  type LayoutsDependencies,
} from './ports.js';
import { DerivedPreviewKeys } from './preview.js';
import { storefrontLayoutHandlers } from './storefront-layouts.handlers.js';
import { OperationStorefrontReads } from './storefront-reads.js';
import { storefrontLayoutResolveHandler } from './storefront-resolve.js';

const LAYOUTS_DEPENDENCIES = Symbol('LAYOUTS_DEPENDENCIES');

/** Fills what a caller leaves out with the stubs of 91 rule 3. */
export function resolveLayoutsDependencies(
  deps: Partial<LayoutsDependencies> = {},
): LayoutsDependencies {
  return {
    audit: deps.audit ?? new DatabaseAuditWriter(),
    stepUp: deps.stepUp ?? new NoStepUp(),
    layouts: deps.layouts ?? new DbLayoutAttention(),
    channels: deps.channels ?? new DbChannelDirectory(),
    references: deps.references ?? new CatalogReferenceDirectory(),
    assets: deps.assets ?? new MediaLayoutUsages(),
    channelAccess: deps.channelAccess ?? new KeyChannelAccess(),
    previewKeys: deps.previewKeys ?? new DerivedPreviewKeys(),
    locales: deps.locales ?? new DbLayoutLocales(),
    ...(deps.storefront ? { storefront: deps.storefront } : {}),
    ...(deps.now ? { now: deps.now } : {}),
  };
}

/**
 * Binds the `storefront_client.*`, `layout_definition.*` (F27.2) and `storefront_layout.*`
 * (F27.3–F27.5) operations, and the Storefront read `storefront_layout.resolve` (F27.6).
 */
@Module({})
export class LayoutsModule implements OnModuleInit {
  constructor(
    @Inject(OperationHandlers) private readonly handlers: OperationHandlers,
    @Inject(LAYOUTS_DEPENDENCIES) private readonly deps: LayoutsDependencies,
  ) {}

  /** Tests replace ports; the step-up comes from the F01 session. */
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

    // S-06: layouts reference assets in their draft and their current revision (03 C-24 c).
    registerUsageEntity(LAYOUT_USAGE_ENTITY, {
      prefix: 'lay',
      owner: 'F27',
      detachable: false,
      dashboardPath: '/layouts/{id}',
    });
    const l = storefrontLayoutHandlers(this.deps);
    this.handlers.implement(storefrontLayoutList, l.list);
    this.handlers.implement(storefrontLayoutGet, l.get);
    this.handlers.implement(storefrontLayoutCreate, l.create);
    this.handlers.implement(storefrontLayoutUpdate, l.update);
    this.handlers.implement(storefrontLayoutAddSection, l.addSection);
    this.handlers.implement(storefrontLayoutMoveSection, l.moveSection);
    this.handlers.implement(storefrontLayoutRemoveSection, l.removeSection);
    this.handlers.implement(storefrontLayoutSetSectionLayout, l.setSectionLayout);
    this.handlers.implement(storefrontLayoutSetSlotBlock, l.setSlotBlock);
    this.handlers.implement(storefrontLayoutSetFields, l.setFields);
    this.handlers.implement(storefrontLayoutAllowedActions, l.allowed);
    this.handlers.implement(storefrontLayoutTargets, l.targets);
    this.handlers.implement(storefrontLayoutValidate, l.validate);
    this.handlers.implement(storefrontLayoutDelete, l.remove);
    const r = layoutRevisionHandlers(this.deps, l.core);
    this.handlers.implement(storefrontLayoutPublish, r.publish);
    this.handlers.implement(storefrontLayoutDiscardDraft, r.discardDraft);
    this.handlers.implement(storefrontLayoutRevisions, r.revisions);
    this.handlers.implement(storefrontLayoutRestoreRevision, r.restoreRevision);
    this.handlers.implement(storefrontLayoutPreviewToken, r.previewToken);
    this.handlers.implement(storefrontLayoutRotatePreviewSecret, r.rotatePreviewSecret);
    const t = layoutTranslationHandlers(this.deps, l.core);
    this.handlers.implement(storefrontLayoutTranslate, t.translate);
    this.handlers.implement(
      storefrontLayoutResolve,
      storefrontLayoutResolveHandler(
        this.deps,
        this.deps.storefront ?? new OperationStorefrontReads(this.handlers),
        this.deps.now,
      ),
    );
  }
}
