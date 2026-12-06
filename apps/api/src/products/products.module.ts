import { DatabaseCategoryTree } from '../categories/category-tree.js';
import {
  productActivate,
  productAddMedia,
  productArchive,
  productBulkCreate,
  productBulkDelete,
  productBulkPublish,
  productBulkUnpublish,
  productBulkUpdate,
  productChangeType,
  productDuplicate,
  productPurge,
  productVariantsGenerate,
  variantBulkCreate,
  variantBulkDelete,
  variantBulkUpdate,
  variantChannelListingBulkUpdate,
  productCreate,
  productDelete,
  productGet,
  productList,
  storefrontProductAvailability,
  storefrontProductGet,
  storefrontProductList,
  storefrontVariantGet,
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
  variantList,
  variantSetMedia,
  variantUpdate,
  variantUpdateChannelListings,
} from '@commerce/contracts';
import { Inject, Module, type DynamicModule, type OnModuleInit } from '@nestjs/common';
import { AUDIT_WRITER, type AuditWriter } from '../audit/ports.js';
import { DatabaseAuditWriter } from '../audit/writer.js';
import { OperationHandlers } from '../gateway/handlers.js';
import {
  DatabaseAssetDelivery,
  DatabaseCatalogSettings,
  KeyChannelAccess,
  NoAssetUsages,
  NoAttributeFilters,
  NoStockAvailability,
  NoPublishChecks,
  PendingAttributeAssignments,
  UnavailableBulkOperations,
  UnavailableStock,
  type ProductDependencies,
} from './ports.js';
import { bulkHandlers } from './bulk.js';
import { typeChanger } from './change-type.js';
import { productDuplicator } from './duplicate.js';
import { variantGenerator } from './generator.js';
import { productHandlers } from './product.handlers.js';
import { productListHandlers } from './product-list.js';
import { storefrontHandlers } from './storefront.js';
import { variantHandlers } from './variant.handlers.js';
import { variantListHandlers } from './variant-list.js';

const PRODUCT_DEPENDENCIES = Symbol('PRODUCT_DEPENDENCIES');

export type ProductsModuleOptions = Partial<ProductDependencies>;

/** The options with the real adapters (or stubs, for modules not built yet) filled in. */
export function resolveProductDependencies(
  options: ProductsModuleOptions = {},
): ProductDependencies {
  const audit: AuditWriter = options.audit ?? new DatabaseAuditWriter();
  return {
    bulk: options.bulk ?? new UnavailableBulkOperations(),
    stock: options.stock ?? new UnavailableStock(),
    assetUsages: options.assetUsages ?? new NoAssetUsages(),
    settings: options.settings ?? new DatabaseCatalogSettings(),
    channels: options.channels ?? new KeyChannelAccess(),
    assignments: options.assignments ?? new PendingAttributeAssignments(),
    categories: options.categories ?? new DatabaseCategoryTree(),
    delivery: options.delivery ?? new DatabaseAssetDelivery(),
    availability: options.availability ?? new NoStockAvailability(),
    attributeFilters: options.attributeFilters ?? new NoAttributeFilters(),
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
    // F07.8 and F07.9
    const bulk = bulkHandlers(this.deps, p, v, p.listings);
    this.handlers.implement(
      productVariantsGenerate,
      variantGenerator(this.deps, p.service, p.listings).generate,
    );
    this.handlers.implement(
      productDuplicate,
      productDuplicator(this.deps, p.service, p.listings).duplicate,
    );
    this.handlers.implement(productChangeType, typeChanger(this.deps, p.service).change);
    this.handlers.implement(productBulkUpdate, bulk.productUpdate);
    this.handlers.implement(productBulkCreate, bulk.productCreate);
    this.handlers.implement(productBulkDelete, bulk.productDelete);
    this.handlers.implement(productBulkPublish, bulk.productPublish);
    this.handlers.implement(productBulkUnpublish, bulk.productUnpublish);
    this.handlers.implement(productPurge, bulk.purge);
    this.handlers.implement(variantBulkCreate, bulk.variantCreate);
    this.handlers.implement(variantBulkUpdate, bulk.variantUpdate);
    this.handlers.implement(variantBulkDelete, bulk.variantDelete);
    this.handlers.implement(variantChannelListingBulkUpdate, bulk.listingBulkUpdate);
    this.handlers.implement(productList, productListHandlers(this.deps).list);
    this.handlers.implement(variantList, variantListHandlers(this.deps).list);
    const sf = storefrontHandlers(this.deps);
    this.handlers.implement(storefrontProductGet, sf.get);
    this.handlers.implement(storefrontProductList, sf.list);
    this.handlers.implement(storefrontVariantGet, sf.variantGet);
    this.handlers.implement(storefrontProductAvailability, sf.availability);
  }
}
