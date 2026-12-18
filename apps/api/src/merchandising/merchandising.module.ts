import {
  recommendationsGet,
  relationApprove,
  relationBulkCreate,
  relationCreate,
  relationDelete,
  relationGet,
  relationList,
  relationListForProduct,
  relationReject,
  relationReorder,
  relationUnreject,
  relationUpdate,
} from '@commerce/contracts';
import { Inject, Module, type DynamicModule, type OnModuleInit } from '@nestjs/common';
import { AUDIT_WRITER } from '../audit/ports.js';
import { OperationHandlers } from '../gateway/handlers.js';
import {
  resolveMerchandisingDependencies,
  type MerchandisingDependencies,
  type MerchandisingModuleOptions,
} from './ports.js';
import { recommendHandler } from './recommend.js';
import { relationHandlers } from './relation.handlers.js';

const MERCHANDISING_DEPENDENCIES = Symbol('MERCHANDISING_DEPENDENCIES');

/** F11 relations (F11.2) and the recommendation read path (F11.7, MVP part). */
@Module({})
export class MerchandisingModule implements OnModuleInit {
  constructor(
    @Inject(OperationHandlers) private readonly handlers: OperationHandlers,
    @Inject(MERCHANDISING_DEPENDENCIES) private readonly deps: MerchandisingDependencies,
  ) {}

  static forRoot(options: MerchandisingModuleOptions = {}): DynamicModule {
    const deps = resolveMerchandisingDependencies(options);
    return {
      module: MerchandisingModule,
      providers: [
        { provide: MERCHANDISING_DEPENDENCIES, useValue: deps },
        { provide: AUDIT_WRITER, useValue: deps.audit },
      ],
    };
  }

  onModuleInit(): void {
    const r = relationHandlers(this.deps);
    this.handlers.implement(relationList, r.list);
    this.handlers.implement(relationGet, r.get);
    this.handlers.implement(relationListForProduct, r.listForProduct);
    this.handlers.implement(relationCreate, r.create);
    this.handlers.implement(relationBulkCreate, r.bulkCreate);
    this.handlers.implement(relationUpdate, r.update);
    this.handlers.implement(relationReorder, r.reorder);
    this.handlers.implement(relationDelete, r.delete);
    this.handlers.implement(relationApprove, r.approve);
    this.handlers.implement(relationReject, r.reject);
    this.handlers.implement(relationUnreject, r.unreject);
    this.handlers.implement(recommendationsGet, recommendHandler(this.handlers, this.deps));
  }
}
