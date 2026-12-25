import {
  ApiError,
  assetPreviewUrls,
  channelInventorySettingsGet,
  channelInventorySettingsUpdate,
  channelWarehouseAssign,
  channelWarehouseList,
  channelWarehouseReorder,
  channelWarehouseUnassign,
  inventoryAdjust,
  inventoryAllocateLines,
  inventoryAllocateOrder,
  inventoryAllocations,
  inventoryDeallocate,
  inventoryDeductForFulfillment,
  inventoryHoldForPayment,
  inventoryReallocate,
  inventoryReconcile,
  inventoryRestock,
  inventoryAdjustmentReasonCreate,
  inventoryAdjustmentReasonDelete,
  inventoryAdjustmentReasonList,
  inventoryAdjustmentReasonUpdate,
  inventoryAvailability,
  inventoryBulkSet,
  inventoryLowStockReport,
  inventoryMove,
  inventorySetBySku,
  inventorySyncLevels,
  inventoryConvertPreorders,
  stockNotificationListMine,
  stockNotificationRequestCancel,
  stockNotificationRequestCreate,
  stockNotificationRequestDispatchNow,
  stockNotificationRequestList,
  stockNotificationRequestSummary,
  stockNotificationSubscribe,
  stockNotificationUnsubscribe,
  inventoryValuationSummary,
  inventoryCheckLines,
  inventoryExplainAvailability,
  inventoryFulfillableWarehouses,
  inventoryPickupPoints,
  inventoryRefreshReservations,
  inventoryReleaseCheckout,
  inventoryReserveCheckout,
  stockCreate,
  stockDelete,
  stockGet,
  stockGrid,
  stockList,
  stockMovementList,
  stockUpdateSettings,
  stockTransferCancel,
  stocktakeCancel,
  stocktakeComplete,
  stocktakeCreate,
  stocktakeGet,
  stocktakeList,
  stocktakePreviewVariances,
  stocktakeRecordCounts,
  stocktakeReopen,
  stocktakeRequestRecount,
  stocktakeStart,
  stocktakeSubmit,
  stocktakeUpdate,
  stockTransferClose,
  stockTransferCreate,
  stockTransferGet,
  stockTransferList,
  stockTransferReceive,
  stockTransferReceiveAll,
  stockTransferShip,
  stockTransferUpdate,
  variantAvailabilityByStore,
  decodePublicId,
  encodePublicId,
} from '@commerce/contracts';
import { currentScope } from '@commerce/db';
import { startJobProcessor, type RunningJobs } from '@commerce/events';
import {
  Inject,
  Logger,
  Module,
  type DynamicModule,
  type OnApplicationBootstrap,
  type OnApplicationShutdown,
  type OnModuleInit,
} from '@nestjs/common';
import { systemOperationContext } from '../automations/sending.js';
import { OperationHandlers } from '../gateway/handlers.js';
import { invoke } from '../gateway/invoke.js';
import { availabilityHandlers } from './availability.handlers.js';
import { AVAILABILITY_RECOMPUTE_JOB, availabilityRecomputer } from './availability-queue.js';
import { channelInventoryHandlers } from './channel-inventory.js';
import {
  NoProductImages,
  resolveInventoryDependencies,
  type InventoryDependencies,
  type InventoryModuleOptions,
  type ProductImages,
} from './ports.js';
import { pickupHandlers } from './pickup.handlers.js';
import { reasonHandlers } from './reasons.js';
import { reportHandlers } from './reports.handlers.js';
import { syncHandlers } from './sync.handlers.js';
import { stocktakeHandlers } from './stocktakes.handlers.js';
import { transferHandlers } from './transfers.handlers.js';
import { allocationHandlers } from './allocation.handlers.js';
import { reservationHandlers } from './reservation.handlers.js';
import {
  notificationService,
  STOCK_NOTIFICATION_JOB,
  type NotificationService,
} from './notifications.js';
import { PREORDER_CONVERT_JOB, preorderConverter } from './preorders.js';
import { RECONCILE_JOB, reconcileTick } from './reconciliation.js';
import { reconciliationHandlers } from './reconciliation.handlers.js';
import { RESERVATION_SWEEP_JOB, sweepTick } from './reservations.js';
import { stockHandlers } from './stock.handlers.js';

const INVENTORY_DEPENDENCIES = Symbol('INVENTORY_DEPENDENCIES');
const INVENTORY_OPTIONS = Symbol('INVENTORY_OPTIONS');

/** F09 owns the delivery URLs: read through its operation, in batches of its limit of 100. */
class OperationImages implements ProductImages {
  constructor(private readonly handlers: OperationHandlers) {}

  async urls(assetIds: readonly string[], preset: string): Promise<Map<string, string>> {
    const out = new Map<string, string>();
    const scope = currentScope();
    // An app without F09 (some tests) has no image URLs.
    if (scope?.kind !== 'environment' || !this.handlers.get(assetPreviewUrls.name)) return out;
    const context = systemOperationContext({
      id: scope.environmentId,
      organizationId: scope.organizationId,
      kind: 'production',
    });
    const ids = [...new Set(assetIds)].map((id) => encodePublicId('ast', id));
    for (let start = 0; start < ids.length; start += 100) {
      const input = { ids: ids.slice(start, start + 100), preset };
      // A picture never holds a message back: without media settings or the preset there is none.
      const answer = await invoke(this.handlers, assetPreviewUrls, input, context).catch(
        (error: unknown) => {
          if (error instanceof ApiError) return { items: [] };
          throw error;
        },
      );
      for (const item of answer.items) {
        const id = decodePublicId('ast', item.id);
        if (id && item.url) out.set(id, item.url);
      }
    }
    return out;
  }
}

/** Binds the operations of F10.2–F10.7, F10.11 and F10.13: channel assignment, settings, stock, ledger, reasons, availability, reservations, allocations and click & collect. */
@Module({})
export class InventoryModule
  implements OnModuleInit, OnApplicationBootstrap, OnApplicationShutdown
{
  readonly #log = new Logger(InventoryModule.name);
  /** F10.12: the notify-me operations and the dispatch job. */
  readonly notifications: NotificationService;
  #recompute: RunningJobs | undefined;
  #sweep: RunningJobs | undefined;
  #reconcile: RunningJobs | undefined;
  #preorders: RunningJobs | undefined;
  #notifications: RunningJobs | undefined;
  private readonly deps: InventoryDependencies;

  constructor(
    @Inject(OperationHandlers) private readonly handlers: OperationHandlers,
    @Inject(INVENTORY_DEPENDENCIES) deps: InventoryDependencies,
    @Inject(INVENTORY_OPTIONS) private readonly options: InventoryModuleOptions,
  ) {
    this.deps =
      deps.images instanceof NoProductImages
        ? { ...deps, images: new OperationImages(handlers) }
        : deps;
    this.notifications = notificationService(this.deps);
  }

  /** F10.5 §8.12: the worker's tick drains the recompute queue of every environment. */
  onApplicationBootstrap(): void {
    const connection = this.options.jobsConnection;
    if (!connection) return;
    const recomputer = availabilityRecomputer(this.deps);
    this.#recompute = startJobProcessor(AVAILABILITY_RECOMPUTE_JOB, () => recomputer.tick(), {
      connection,
      onError: (error) => {
        this.#log.error(error instanceof Error ? error.stack : String(error));
      },
    });
    // F10.6 §8.17: expired checkout reservations are deleted and their units given back.
    this.#sweep = startJobProcessor(RESERVATION_SWEEP_JOB, () => sweepTick(), {
      connection,
      onError: (error) => {
        this.#log.error(error instanceof Error ? error.stack : String(error));
      },
    });
    // F10.11 §8.19: nightly reconciliation of the cached stock quantities.
    // F10.8 §8.11: preorder allocations of variants whose preorder ended become stock allocations.
    const preorders = preorderConverter(this.deps);
    this.#preorders = startJobProcessor(PREORDER_CONVERT_JOB, () => preorders.tick(), {
      connection,
      onError: (error) => {
        this.#log.error(error instanceof Error ? error.stack : String(error));
      },
    });
    // F10.12 §8.14: back-in-stock dispatch waves and the expiry of old requests.
    this.#notifications = startJobProcessor(
      STOCK_NOTIFICATION_JOB,
      () => this.notifications.tick(),
      {
        connection,
        onError: (error) => {
          this.#log.error(error instanceof Error ? error.stack : String(error));
        },
      },
    );
    this.#reconcile = startJobProcessor(RECONCILE_JOB, () => reconcileTick(), {
      connection,
      onError: (error) => {
        this.#log.error(error instanceof Error ? error.stack : String(error));
      },
    });
  }

  async onApplicationShutdown(): Promise<void> {
    await this.#recompute?.stop();
    await this.#sweep?.stop();
    await this.#reconcile?.stop();
    await this.#preorders?.stop();
    await this.#notifications?.stop();
  }

  static forRoot(options: InventoryModuleOptions = {}): DynamicModule {
    return {
      module: InventoryModule,
      providers: [
        { provide: INVENTORY_DEPENDENCIES, useValue: resolveInventoryDependencies(options) },
        { provide: INVENTORY_OPTIONS, useValue: options },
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

    this.handlers.implement(inventorySyncLevels, syncHandlers(this.deps).syncLevels);
    const notify = this.notifications.handlers;
    this.handlers.implement(stockNotificationSubscribe, notify.subscribe);
    this.handlers.implement(stockNotificationUnsubscribe, notify.unsubscribe);
    this.handlers.implement(stockNotificationListMine, notify.listMine);
    this.handlers.implement(stockNotificationRequestList, notify.list);
    this.handlers.implement(stockNotificationRequestSummary, notify.summary);
    this.handlers.implement(stockNotificationRequestCreate, notify.create);
    this.handlers.implement(stockNotificationRequestCancel, notify.cancelMany);
    this.handlers.implement(stockNotificationRequestDispatchNow, notify.dispatchNow);
    this.handlers.implement(
      inventoryConvertPreorders,
      preorderConverter(this.deps).convertPreorders,
    );
    const reports = reportHandlers(this.deps);
    this.handlers.implement(inventoryValuationSummary, reports.valuationSummary);
    this.handlers.implement(inventoryLowStockReport, reports.lowStockReport);
    this.handlers.implement(inventorySetBySku, reports.setBySku);
    this.handlers.implement(inventoryMove, reports.move);

    const takes = stocktakeHandlers(this.deps);
    this.handlers.implement(stocktakeList, takes.list);
    this.handlers.implement(stocktakeGet, takes.get);
    this.handlers.implement(stocktakeCreate, takes.create);
    this.handlers.implement(stocktakeUpdate, takes.update);
    this.handlers.implement(stocktakeStart, takes.start);
    this.handlers.implement(stocktakeRecordCounts, takes.recordCounts);
    this.handlers.implement(stocktakeRequestRecount, takes.requestRecount);
    this.handlers.implement(stocktakeSubmit, takes.submit);
    this.handlers.implement(stocktakeReopen, takes.reopen);
    this.handlers.implement(stocktakePreviewVariances, takes.previewVariances);
    this.handlers.implement(stocktakeComplete, takes.complete);
    this.handlers.implement(stocktakeCancel, takes.cancel);

    const transfers = transferHandlers(this.deps);
    this.handlers.implement(stockTransferList, transfers.list);
    this.handlers.implement(stockTransferGet, transfers.get);
    this.handlers.implement(stockTransferCreate, transfers.create);
    this.handlers.implement(stockTransferUpdate, transfers.update);
    this.handlers.implement(stockTransferShip, transfers.ship);
    this.handlers.implement(stockTransferReceive, transfers.receive);
    this.handlers.implement(stockTransferReceiveAll, transfers.receiveAll);
    this.handlers.implement(stockTransferClose, transfers.close);
    this.handlers.implement(stockTransferCancel, transfers.cancel);

    const stock = stockHandlers(this.deps);
    this.handlers.implement(stockList, stock.list);
    this.handlers.implement(stockGet, stock.get);
    this.handlers.implement(stockCreate, stock.create);
    this.handlers.implement(stockUpdateSettings, stock.updateSettings);
    this.handlers.implement(stockDelete, stock.delete);
    this.handlers.implement(inventoryAdjust, stock.adjust);
    this.handlers.implement(inventoryBulkSet, stock.bulkSet);
    this.handlers.implement(stockMovementList, stock.movements);

    const availability = availabilityHandlers(this.deps);
    this.handlers.implement(stockGrid, availability.grid);
    this.handlers.implement(inventoryAvailability, availability.availability);
    this.handlers.implement(inventoryExplainAvailability, availability.explain);

    const reservations = reservationHandlers(this.deps);
    this.handlers.implement(inventoryCheckLines, reservations.checkLines);
    this.handlers.implement(inventoryReserveCheckout, reservations.reserve);
    this.handlers.implement(inventoryRefreshReservations, reservations.refresh);
    this.handlers.implement(inventoryReleaseCheckout, reservations.release);

    const allocations = allocationHandlers(this.deps);
    this.handlers.implement(inventoryAllocateOrder, allocations.allocateOrder);
    this.handlers.implement(inventoryAllocateLines, allocations.allocateLines);
    this.handlers.implement(inventoryHoldForPayment, allocations.holdForPayment);
    this.handlers.implement(inventoryDeallocate, allocations.deallocate);
    this.handlers.implement(inventoryReallocate, allocations.reallocate);
    this.handlers.implement(inventoryDeductForFulfillment, allocations.deductForFulfillment);
    this.handlers.implement(inventoryRestock, allocations.restock);
    this.handlers.implement(inventoryAllocations, allocations.allocations);

    this.handlers.implement(inventoryReconcile, reconciliationHandlers(this.deps).reconcile);

    const pickup = pickupHandlers(this.deps);
    this.handlers.implement(inventoryPickupPoints, pickup.pickupPoints);
    this.handlers.implement(inventoryFulfillableWarehouses, pickup.fulfillableWarehouses);
    this.handlers.implement(variantAvailabilityByStore, pickup.availabilityByStore);
  }
}
