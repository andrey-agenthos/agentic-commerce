import {
  categoryBulkDelete,
  categoryBulkMove,
  categoryCreate,
  categoryAssignProducts,
  categoryDelete,
  categoryGet,
  categoryList,
  categoryMove,
  categoryPinProducts,
  categoryProducts,
  categoryReorder,
  categorySetPins,
  categoryTree,
  categoryTreeImport,
  categorySuggestForProducts,
  catalogFindUncategorized,
  categoryUnassignProducts,
  categoryUnpinProducts,
  categoryUpdate,
  storefrontCategoryBreadcrumbs,
  storefrontCategoryGet,
  storefrontCategoryProducts,
  storefrontCategoryTree,
} from '@commerce/contracts';
import { Inject, Module, type DynamicModule, type OnModuleInit } from '@nestjs/common';
import { AUDIT_WRITER, type AuditWriter } from '../audit/ports.js';
import { DatabaseAuditWriter } from '../audit/writer.js';
import { OperationHandlers } from '../gateway/handlers.js';
import { DatabaseProductCategoryLinks } from '../products/category-links.js';
import { categoryHandlers } from './category.handlers.js';
import { compositeHandlers } from './composites.handlers.js';
import {
  DbCategoryLocales,
  NoCategoryReferences,
  NoRedirects,
  UnavailableCategoryBulk,
  type CategoryDependencies,
} from './ports.js';
import { membershipHandlers } from './membership.handlers.js';
import { pinHandlers } from './pins.handlers.js';
import { storefrontCategoryHandlers } from './storefront.js';
import { treeHandlers } from './tree.handlers.js';

const CATEGORY_DEPENDENCIES = Symbol('CATEGORY_DEPENDENCIES');

export type CategoriesModuleOptions = Partial<CategoryDependencies>;

export function resolveCategoryDependencies(
  options: CategoriesModuleOptions = {},
): CategoryDependencies {
  return {
    audit: options.audit ?? new DatabaseAuditWriter(),
    locales: options.locales ?? new DbCategoryLocales(),
    redirects: options.redirects ?? new NoRedirects(),
    references: options.references ?? new NoCategoryReferences(),
    products: options.products ?? new DatabaseProductCategoryLinks(),
    bulk: options.bulk ?? new UnavailableCategoryBulk(),
  };
}

/**
 * Binds the `category.*` operations (F08.1, F08.2). F21 (redirects), F13 and F11 (references) and
 * F23 (bulk operations) pass their ports to `forRoot` when they land; stubs stand in until then.
 */
@Module({})
export class CategoriesModule implements OnModuleInit {
  constructor(
    @Inject(OperationHandlers) private readonly handlers: OperationHandlers,
    @Inject(CATEGORY_DEPENDENCIES) private readonly deps: CategoryDependencies,
  ) {}

  static forRoot(options: CategoriesModuleOptions = {}): DynamicModule {
    const deps = resolveCategoryDependencies(options);
    const audit: AuditWriter = deps.audit;
    return {
      module: CategoriesModule,
      providers: [
        { provide: CATEGORY_DEPENDENCIES, useValue: deps },
        { provide: AUDIT_WRITER, useValue: audit },
      ],
    };
  }

  onModuleInit(): void {
    const c = categoryHandlers(this.deps);
    const t = treeHandlers(this.deps);
    const m = membershipHandlers(this.deps);
    const pins = pinHandlers(this.deps);
    const comp = compositeHandlers(c);
    const sf = storefrontCategoryHandlers(this.handlers);
    this.handlers.implement(categoryList, c.list);
    this.handlers.implement(categoryGet, c.get);
    this.handlers.implement(categoryTree, c.tree);
    this.handlers.implement(categoryCreate, c.create);
    this.handlers.implement(categoryUpdate, c.update);
    this.handlers.implement(categoryMove, t.move);
    this.handlers.implement(categoryReorder, t.reorder);
    this.handlers.implement(categoryBulkMove, t.bulkMove);
    this.handlers.implement(categoryDelete, t.delete);
    this.handlers.implement(categoryBulkDelete, t.bulkDelete);
    this.handlers.implement(categoryAssignProducts, m.assign);
    this.handlers.implement(categoryUnassignProducts, m.unassign);
    this.handlers.implement(categoryProducts, m.products);
    this.handlers.implement(categoryPinProducts, pins.pin);
    this.handlers.implement(categoryUnpinProducts, pins.unpin);
    this.handlers.implement(categorySetPins, pins.set);
    this.handlers.implement(categoryTreeImport, comp.treeImport);
    this.handlers.implement(categorySuggestForProducts, comp.suggest);
    this.handlers.implement(catalogFindUncategorized, comp.findUncategorized);
    this.handlers.implement(storefrontCategoryGet, sf.get);
    this.handlers.implement(storefrontCategoryTree, sf.tree);
    this.handlers.implement(storefrontCategoryBreadcrumbs, sf.breadcrumbs);
    this.handlers.implement(storefrontCategoryProducts, sf.products);
  }
}
