import {
  shipmentLabelBulkPurchase,
  shipmentList,
  shipmentTrackingAddEvent,
  shipmentTrackingIngest,
  shipmentTrackingListEvents,
  shipmentTrackingRefresh,
  shipmentLabelDownload,
  shipmentLabelGet,
  shipmentLabelList,
  shipmentLabelPurchase,
  shipmentLabelQuote,
  shipmentLabelVoid,
  carrierAccountCreate,
  carrierAccountDelete,
  carrierAccountSyncPickupPoints,
  pickupPointSearch,
  pickupPointsGet,
  pickupPointsSearch,
  carrierAccountGet,
  carrierAccountList,
  carrierAccountTest,
  carrierAccountUpdate,
  deliveryListOptions,
  deliveryPackPreview,
  shippingPackageCreate,
  shippingPackageDelete,
  shippingPackageGet,
  shippingPackageList,
  shippingPackageSetDefault,
  shippingPackageUpdate,
  deliveryQuote,
  deliverySimulate,
  deliveryValidateSelection,
  shippingEstimate,
  shippingFreeShippingThreshold,
  shippingMethodBulkUpdateListings,
  shippingMethodCreate,
  shippingMethodDelete,
  shippingMethodExcludeProducts,
  shippingMethodGet,
  shippingMethodIncludeProducts,
  shippingMethodList,
  shippingMethodReorder,
  shippingMethodSetChannelListings,
  shippingMethodSetPostalRules,
  shippingMethodSetTiers,
  shippingMethodTranslate,
  shippingMethodUpdate,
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
import type { Redis } from 'ioredis';
import { ModuleRef } from '@nestjs/core';
import { IntegrationService } from '../integrations/service.js';
import { carrierHandlers } from './carriers/carrier.handlers.js';
import { pickupPointHandlers } from './pickup-points/pickup-point.handlers.js';
import { labelHandlers } from './labels/label.handlers.js';
import { F09LabelFiles, HandlerLabelOrders } from './labels/ports.js';
import { HandlerTrackingOrders } from './tracking/ports.js';
import { shipmentListHandler } from './tracking/shipments.js';
import { TRACKING_POLL_JOB, trackingService } from './tracking/tracking.js';
import { packageHandlers } from './packages/package.handlers.js';
import { LateBoundCarrierConnectors } from './carriers/runtime.js';
import { AUDIT_WRITER } from '../audit/ports.js';
import { OperationHandlers } from '../gateway/handlers.js';
import {
  resolveShippingDependencies,
  type ShippingDependencies,
  type ShippingModuleOptions,
} from './ports.js';
import { deliveryOptionHandlers } from './delivery-options.handlers.js';
import { deliveryHandlers } from './delivery.handlers.js';
import { methodHandlers } from './method.handlers.js';
import { zoneHandlers } from './zone.handlers.js';

const SHIPPING_DEPENDENCIES = Symbol('SHIPPING_DEPENDENCIES');
const SHIPPING_JOBS = Symbol('SHIPPING_JOBS');

/** Binds the `shipping_zone.*` operations of F17.1 (and the methods of F17.2). */
@Module({})
export class ShippingModule implements OnModuleInit, OnApplicationBootstrap, OnApplicationShutdown {
  readonly #log = new Logger(ShippingModule.name);
  #tracking: ReturnType<typeof trackingService> | null = null;
  #poll: RunningJobs | null = null;

  constructor(
    @Inject(OperationHandlers) private readonly handlers: OperationHandlers,
    @Inject(SHIPPING_DEPENDENCIES) private readonly deps: ShippingDependencies,
    @Inject(ModuleRef) private readonly moduleRef: ModuleRef,
    @Inject(SHIPPING_JOBS) private readonly jobs: { connection: Redis | undefined },
  ) {}

  /** Binds connection-bound carriers to the F24 runtime when the integrations module is loaded. */
  private bindCarrierConnectors(): void {
    const connectors = this.deps.carriers.connectors;
    if (!(connectors instanceof LateBoundCarrierConnectors) || connectors.bound) return;
    let service: IntegrationService;
    try {
      service = this.moduleRef.get(IntegrationService, { strict: false });
    } catch {
      return;
    }
    connectors.bind({
      invoke: (connectionId, method, input, options) =>
        service.invoke(connectionId, method, input, options),
      describe: async (connectionId) => {
        const info = await service.findConnectionInfo(connectionId);
        if (!info) return null;
        return { ...info, capabilities: await service.capabilities(connectionId) };
      },
    });
  }

  static forRoot(options: ShippingModuleOptions = {}): DynamicModule {
    const { jobsConnection, ...rest } = options;
    const deps = resolveShippingDependencies(rest);
    return {
      module: ShippingModule,
      providers: [
        { provide: SHIPPING_DEPENDENCIES, useValue: deps },
        { provide: SHIPPING_JOBS, useValue: { connection: jobsConnection } },
        { provide: AUDIT_WRITER, useValue: deps.audit },
      ],
    };
  }

  onModuleInit(): void {
    this.bindCarrierConnectors();
    const c = carrierHandlers(this.deps);
    this.handlers.implement(carrierAccountList, c.list);
    this.handlers.implement(carrierAccountGet, c.get);
    this.handlers.implement(carrierAccountCreate, c.create);
    this.handlers.implement(carrierAccountUpdate, c.update);
    this.handlers.implement(carrierAccountTest, c.test);
    this.handlers.implement(carrierAccountDelete, c.delete);
    const p = pickupPointHandlers(this.deps);
    this.handlers.implement(pickupPointsSearch, p.storefrontSearch);
    this.handlers.implement(pickupPointsGet, p.get);
    this.handlers.implement(pickupPointSearch, p.adminSearch);
    this.handlers.implement(carrierAccountSyncPickupPoints, p.sync);
    const l = labelHandlers(
      this.deps,
      this.deps.labelOrders ?? new HandlerLabelOrders(this.handlers),
      this.deps.labelFiles ?? new F09LabelFiles(this.handlers),
    );
    this.handlers.implement(shipmentLabelQuote, l.quote);
    this.handlers.implement(shipmentLabelPurchase, l.purchaseHandler);
    this.handlers.implement(shipmentLabelBulkPurchase, l.bulkPurchase);
    this.handlers.implement(shipmentLabelVoid, l.void);
    this.handlers.implement(shipmentLabelGet, l.get);
    this.handlers.implement(shipmentLabelList, l.list);
    this.handlers.implement(shipmentLabelDownload, l.download);
    const t = trackingService(
      this.deps,
      this.deps.trackingOrders ?? new HandlerTrackingOrders(this.handlers),
    );
    this.#tracking = t;
    this.handlers.implement(shipmentList, shipmentListHandler(this.deps));
    this.handlers.implement(shipmentTrackingListEvents, t.handlers.listEvents);
    this.handlers.implement(shipmentTrackingAddEvent, t.handlers.addEvent);
    this.handlers.implement(shipmentTrackingRefresh, t.handlers.refresh);
    this.handlers.implement(shipmentTrackingIngest, t.handlers.ingest);
    const k = packageHandlers(this.deps);
    this.handlers.implement(shippingPackageList, k.list);
    this.handlers.implement(shippingPackageGet, k.get);
    this.handlers.implement(shippingPackageCreate, k.create);
    this.handlers.implement(shippingPackageUpdate, k.update);
    this.handlers.implement(shippingPackageSetDefault, k.setDefault);
    this.handlers.implement(shippingPackageDelete, k.delete);
    this.handlers.implement(deliveryPackPreview, k.packPreview);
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
    const m = methodHandlers(this.deps);
    this.handlers.implement(shippingMethodCreate, m.create);
    this.handlers.implement(shippingMethodUpdate, m.update);
    this.handlers.implement(shippingMethodGet, m.get);
    this.handlers.implement(shippingMethodList, m.list);
    this.handlers.implement(shippingMethodDelete, m.delete);
    this.handlers.implement(shippingMethodSetChannelListings, m.setChannelListings);
    this.handlers.implement(shippingMethodSetTiers, m.setTiers);
    this.handlers.implement(shippingMethodSetPostalRules, m.setPostalRules);
    this.handlers.implement(shippingMethodExcludeProducts, m.excludeProducts);
    this.handlers.implement(shippingMethodIncludeProducts, m.includeProducts);
    this.handlers.implement(shippingMethodTranslate, m.translate);
    this.handlers.implement(shippingMethodReorder, m.reorder);
    this.handlers.implement(shippingMethodBulkUpdateListings, m.bulkUpdateListings);
    this.handlers.implement(deliverySimulate, deliveryHandlers(this.deps).simulate);
    const d = deliveryOptionHandlers(this.deps);
    this.handlers.implement(deliveryListOptions, d.listOptions);
    this.handlers.implement(deliveryQuote, d.quote);
    this.handlers.implement(deliveryValidateSelection, d.validateSelection);
    this.handlers.implement(shippingEstimate, d.estimate);
    this.handlers.implement(shippingFreeShippingThreshold, d.freeShippingThreshold);
  }

  /** F17.11 §8.11: the worker's `shipping.tracking_poll` tick. */
  onApplicationBootstrap(): void {
    const connection = this.jobs.connection;
    const tracking = this.#tracking;
    if (!connection || !tracking) return;
    this.#poll = startJobProcessor(
      TRACKING_POLL_JOB,
      async () => {
        await tracking.tick();
      },
      {
        connection,
        onError: (error: unknown) => {
          this.#log.error(error instanceof Error ? error.stack : String(error));
        },
      },
    );
  }

  async onApplicationShutdown(): Promise<void> {
    await this.#poll?.stop();
  }
}
