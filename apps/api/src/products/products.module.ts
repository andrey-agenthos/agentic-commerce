import {
  productActivate,
  productAddMedia,
  productArchive,
  productCreate,
  productDelete,
  productGet,
  productRemoveMedia,
  productReorderMedia,
  productReorderVariants,
  productRestore,
  productSetDefaultVariant,
  productUnarchive,
  productUpdate,
  productUpdateChannelListings,
  productUpdateMedia,
  variantCreate,
  variantDelete,
  variantGet,
  variantSetMedia,
  variantUpdate,
  variantUpdateChannelListings,
} from '@commerce/contracts';
import { Inject, Module, type DynamicModule, type OnModuleInit } from '@nestjs/common';
import { AUDIT_WRITER, type AuditWriter } from '../audit/ports.js';
import { DatabaseAuditWriter } from '../audit/writer.js';
import { OperationHandlers } from '../gateway/handlers.js';
import {
  DatabaseCatalogSettings,
  KeyChannelAccess,
  NoAssetUsages,
  NoPublishChecks,
  PendingAttributeAssignments,
  type ProductDependencies,
} from './ports.js';
import { productHandlers } from './product.handlers.js';
import { variantHandlers } from './variant.handlers.js';

const PRODUCT_DEPENDENCIES = Symbol('PRODUCT_DEPENDENCIES');

export type ProductsModuleOptions = Partial<ProductDependencies>;

/** The options with the real adapters (or stubs, for modules not built yet) filled in. */
export function resolveProductDependencies(
  options: ProductsModuleOptions = {},
): ProductDependencies {
  const audit: AuditWriter = options.audit ?? new DatabaseAuditWriter();
  return {
    assetUsages: options.assetUsages ?? new NoAssetUsages(),
    settings: options.settings ?? new DatabaseCatalogSettings(),
    channels: options.channels ?? new KeyChannelAccess(),
    assignments: options.assignments ?? new PendingAttributeAssignments(),
    checks: options.checks ?? new NoPublishChecks(),
    audit,
    now: options.now ?? (() => new Date()),
  };
}

/**
 * Binds the `product.*` and `variant.*` operations (F07). Ports of modules that are not merged
 * yet (F06 assignment service, F08, F10) come in through `forRoot`; until then stubs stand in.
 */
@Module({})
export class ProductsModule implements OnModuleInit {
  constructor(
    @Inject(OperationHandlers) private readonly handlers: OperationHandlers,
    @Inject(PRODUCT_DEPENDENCIES) private readonly deps: ProductDependencies,
  ) {}

  static forRoot(options: ProductsModuleOptions = {}): DynamicModule {
    const deps = resolveProductDependencies(options);
    const audit = deps.audit;
    return {
      module: ProductsModule,
      providers: [
        { provide: PRODUCT_DEPENDENCIES, useValue: deps },
        { provide: AUDIT_WRITER, useValue: audit },
      ],
    };
  }

  onModuleInit(): void {
    const p = productHandlers(this.deps);
    const v = variantHandlers(this.deps, p.service, p.listings, p.media);
    this.handlers.implement(productCreate, p.create);
    this.handlers.implement(productGet, p.get);
    this.handlers.implement(productUpdate, p.update);
    this.handlers.implement(productDelete, p.delete);
    this.handlers.implement(productRestore, p.restore);
    this.handlers.implement(productSetDefaultVariant, p.setDefaultVariant);
    this.handlers.implement(productUpdateChannelListings, p.updateChannelListings);
    this.handlers.implement(variantUpdateChannelListings, v.updateChannelListings);
    this.handlers.implement(productActivate, p.activate);
    this.handlers.implement(productArchive, p.archive);
    this.handlers.implement(productUnarchive, p.unarchive);
    this.handlers.implement(productReorderVariants, p.reorderVariants);
    this.handlers.implement(productAddMedia, p.addMedia);
    this.handlers.implement(productUpdateMedia, p.updateMedia);
    this.handlers.implement(productRemoveMedia, p.removeMedia);
    this.handlers.implement(productReorderMedia, p.reorderMedia);
    this.handlers.implement(variantSetMedia, v.setMedia);
    this.handlers.implement(variantGet, v.get);
    this.handlers.implement(variantCreate, v.create);
    this.handlers.implement(variantUpdate, v.update);
    this.handlers.implement(variantDelete, v.delete);
  }
}
