import {
  warehouseApplyHolidayTemplate,
  warehouseBulkDelete,
  warehouseCreate,
  warehouseDelete,
  warehouseGeocode,
  warehouseGet,
  warehouseList,
  warehouseSetActive,
  warehouseTranslate,
  warehouseUpdate,
} from '@commerce/contracts';
import { Inject, Module, type DynamicModule, type OnModuleInit } from '@nestjs/common';
import { AUDIT_WRITER } from '../audit/ports.js';
import { OperationHandlers } from '../gateway/handlers.js';
import {
  resolveWarehouseDependencies,
  type WarehouseDependencies,
  type WarehousesModuleOptions,
} from './ports.js';
import { warehouseHandlers } from './warehouse.handlers.js';

const WAREHOUSE_DEPENDENCIES = Symbol('WAREHOUSE_DEPENDENCIES');

/** Binds the `warehouse.*` operations of F10.1. */
@Module({})
export class WarehousesModule implements OnModuleInit {
  constructor(
    @Inject(OperationHandlers) private readonly handlers: OperationHandlers,
    @Inject(WAREHOUSE_DEPENDENCIES) private readonly deps: WarehouseDependencies,
  ) {}

  static forRoot(options: WarehousesModuleOptions = {}): DynamicModule {
    const deps = resolveWarehouseDependencies(options);
    return {
      module: WarehousesModule,
      providers: [
        { provide: WAREHOUSE_DEPENDENCIES, useValue: deps },
        { provide: AUDIT_WRITER, useValue: deps.audit },
      ],
    };
  }

  onModuleInit(): void {
    const w = warehouseHandlers(this.deps);
    this.handlers.implement(warehouseCreate, w.create);
    this.handlers.implement(warehouseUpdate, w.update);
    this.handlers.implement(warehouseGet, w.get);
    this.handlers.implement(warehouseList, w.list);
    this.handlers.implement(warehouseSetActive, w.setActive);
    this.handlers.implement(warehouseDelete, w.delete);
    this.handlers.implement(warehouseBulkDelete, w.bulkDelete);
    this.handlers.implement(warehouseTranslate, w.translate);
    this.handlers.implement(warehouseApplyHolidayTemplate, w.applyHolidayTemplate);
    this.handlers.implement(warehouseGeocode, w.geocode);
  }
}
