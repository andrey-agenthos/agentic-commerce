import {
  shippingZoneAssignChannels,
  shippingZoneAssignWarehouses,
  shippingZoneCoverageCheck,
  shippingZoneCreate,
  shippingZoneDelete,
  shippingZoneDuplicate,
  shippingZoneGet,
  shippingZoneList,
  shippingZoneUnassignChannels,
  shippingZoneUnassignWarehouses,
  shippingZoneUpdate,
} from '@commerce/contracts';
import { Inject, Module, type DynamicModule, type OnModuleInit } from '@nestjs/common';
import { AUDIT_WRITER } from '../audit/ports.js';
import { OperationHandlers } from '../gateway/handlers.js';
import {
  resolveShippingDependencies,
  type ShippingDependencies,
  type ShippingModuleOptions,
} from './ports.js';
import { zoneHandlers } from './zone.handlers.js';

const SHIPPING_DEPENDENCIES = Symbol('SHIPPING_DEPENDENCIES');

/** Binds the `shipping_zone.*` operations of F17.1 (and the methods of F17.2). */
@Module({})
export class ShippingModule implements OnModuleInit {
  constructor(
    @Inject(OperationHandlers) private readonly handlers: OperationHandlers,
    @Inject(SHIPPING_DEPENDENCIES) private readonly deps: ShippingDependencies,
  ) {}

  static forRoot(options: ShippingModuleOptions = {}): DynamicModule {
    const deps = resolveShippingDependencies(options);
    return {
      module: ShippingModule,
      providers: [
        { provide: SHIPPING_DEPENDENCIES, useValue: deps },
        { provide: AUDIT_WRITER, useValue: deps.audit },
      ],
    };
  }

  onModuleInit(): void {
    const z = zoneHandlers(this.deps);
    this.handlers.implement(shippingZoneCreate, z.create);
    this.handlers.implement(shippingZoneUpdate, z.update);
    this.handlers.implement(shippingZoneGet, z.get);
    this.handlers.implement(shippingZoneList, z.list);
    this.handlers.implement(shippingZoneAssignWarehouses, z.assignWarehouses);
    this.handlers.implement(shippingZoneUnassignWarehouses, z.unassignWarehouses);
    this.handlers.implement(shippingZoneAssignChannels, z.assignChannels);
    this.handlers.implement(shippingZoneUnassignChannels, z.unassignChannels);
    this.handlers.implement(shippingZoneDelete, z.delete);
    this.handlers.implement(shippingZoneDuplicate, z.duplicate);
    this.handlers.implement(shippingZoneCoverageCheck, z.coverageCheck);
  }
}
