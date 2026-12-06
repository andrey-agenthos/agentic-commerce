import {
  brandAssignProducts,
  brandCreate,
  brandDelete,
  brandGet,
  brandList,
  brandMerge,
  brandReorder,
  brandUpdate,
  tagBulkAssign,
  tagBulkDelete,
  tagBulkUnassign,
  tagCreate,
  tagDelete,
  tagGet,
  tagList,
  tagMerge,
  tagUpdate,
} from '@commerce/contracts';
import { Inject, Module, type DynamicModule, type OnModuleInit } from '@nestjs/common';
import { AUDIT_WRITER } from '../audit/ports.js';
import { OperationHandlers } from '../gateway/handlers.js';
import { brandHandlers } from './brand.handlers.js';
import {
  resolveBrandDependencies,
  type BrandDependencies,
  type BrandsModuleOptions,
} from './ports.js';
import { tagHandlers } from './tag.handlers.js';

const BRAND_DEPENDENCIES = Symbol('BRAND_DEPENDENCIES');

/** Binds the `brand.*` (F08.6) and `tag.*` (F08.7) operations. */
@Module({})
export class BrandsModule implements OnModuleInit {
  constructor(
    @Inject(OperationHandlers) private readonly handlers: OperationHandlers,
    @Inject(BRAND_DEPENDENCIES) private readonly deps: BrandDependencies,
  ) {}

  static forRoot(options: BrandsModuleOptions = {}): DynamicModule {
    const deps = resolveBrandDependencies(options);
    return {
      module: BrandsModule,
      providers: [
        { provide: BRAND_DEPENDENCIES, useValue: deps },
        { provide: AUDIT_WRITER, useValue: deps.audit },
      ],
    };
  }

  onModuleInit(): void {
    const b = brandHandlers(this.deps);
    const t = tagHandlers(this.deps);
    this.handlers.implement(brandCreate, b.create);
    this.handlers.implement(brandUpdate, b.update);
    this.handlers.implement(brandGet, b.get);
    this.handlers.implement(brandList, b.list);
    this.handlers.implement(brandDelete, b.delete);
    this.handlers.implement(brandMerge, b.merge);
    this.handlers.implement(brandReorder, b.reorder);
    this.handlers.implement(brandAssignProducts, b.assignProducts);
    this.handlers.implement(tagCreate, t.create);
    this.handlers.implement(tagUpdate, t.update);
    this.handlers.implement(tagGet, t.get);
    this.handlers.implement(tagList, t.list);
    this.handlers.implement(tagDelete, t.delete);
    this.handlers.implement(tagBulkDelete, t.bulkDelete);
    this.handlers.implement(tagMerge, t.merge);
    this.handlers.implement(tagBulkAssign, t.bulkAssign);
    this.handlers.implement(tagBulkUnassign, t.bulkUnassign);
  }
}
