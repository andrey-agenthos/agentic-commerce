import {
  channelInventorySettingsGet,
  channelInventorySettingsUpdate,
  channelWarehouseAssign,
  channelWarehouseList,
  channelWarehouseReorder,
  channelWarehouseUnassign,
  inventoryAdjust,
  inventoryAdjustmentReasonCreate,
  inventoryAdjustmentReasonDelete,
  inventoryAdjustmentReasonList,
  inventoryAdjustmentReasonUpdate,
  inventoryBulkSet,
  stockCreate,
  stockDelete,
  stockGet,
  stockList,
  stockMovementList,
  stockUpdateSettings,
} from '@commerce/contracts';
import { Inject, Module, type DynamicModule, type OnModuleInit } from '@nestjs/common';
import { OperationHandlers } from '../gateway/handlers.js';
import { channelInventoryHandlers } from './channel-inventory.js';
import {
  resolveInventoryDependencies,
  type InventoryDependencies,
  type InventoryModuleOptions,
} from './ports.js';
import { reasonHandlers } from './reasons.js';
import { stockHandlers } from './stock.handlers.js';

const INVENTORY_DEPENDENCIES = Symbol('INVENTORY_DEPENDENCIES');

/** Binds the channel assignment, inventory settings, stock, ledger and reason operations of F10.2/F10.3. */
@Module({})
export class InventoryModule implements OnModuleInit {
  constructor(
    @Inject(OperationHandlers) private readonly handlers: OperationHandlers,
    @Inject(INVENTORY_DEPENDENCIES) private readonly deps: InventoryDependencies,
  ) {}

  static forRoot(options: InventoryModuleOptions = {}): DynamicModule {
    return {
      module: InventoryModule,
      providers: [
        { provide: INVENTORY_DEPENDENCIES, useValue: resolveInventoryDependencies(options) },
      ],
    };
  }

  onModuleInit(): void {
    const channel = channelInventoryHandlers(this.deps);
    this.handlers.implement(channelWarehouseList, channel.list);
    this.handlers.implement(channelWarehouseAssign, channel.assign);
    this.handlers.implement(channelWarehouseUnassign, channel.unassign);
    this.handlers.implement(channelWarehouseReorder, channel.reorder);
    this.handlers.implement(channelInventorySettingsGet, channel.getSettings);
    this.handlers.implement(channelInventorySettingsUpdate, channel.updateSettings);

    const reasons = reasonHandlers(this.deps);
    this.handlers.implement(inventoryAdjustmentReasonList, reasons.list);
    this.handlers.implement(inventoryAdjustmentReasonCreate, reasons.create);
    this.handlers.implement(inventoryAdjustmentReasonUpdate, reasons.update);
    this.handlers.implement(inventoryAdjustmentReasonDelete, reasons.delete);

    const stock = stockHandlers(this.deps);
    this.handlers.implement(stockList, stock.list);
    this.handlers.implement(stockGet, stock.get);
    this.handlers.implement(stockCreate, stock.create);
    this.handlers.implement(stockUpdateSettings, stock.updateSettings);
    this.handlers.implement(stockDelete, stock.delete);
    this.handlers.implement(inventoryAdjust, stock.adjust);
    this.handlers.implement(inventoryBulkSet, stock.bulkSet);
    this.handlers.implement(stockMovementList, stock.movements);
  }
}
