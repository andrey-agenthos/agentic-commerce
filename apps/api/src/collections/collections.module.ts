import {
  collectionAddProducts,
  collectionBulkDelete,
  collectionBulkPublish,
  collectionConvertKind,
  collectionCreate,
  collectionDelete,
  collectionDuplicate,
  collectionExcludeProducts,
  collectionGet,
  collectionIncludeProducts,
  collectionList,
  collectionPinProducts,
  collectionPreviewRules,
  collectionProducts,
  collectionRematerialize,
  collectionRemoveProducts,
  collectionReorderProducts,
  collectionUnpinProducts,
  collectionUpdate,
  collectionUpdateChannelListings,
  storefrontBrandGet,
  storefrontBrandList,
  storefrontBrandProducts,
  storefrontCollectionGet,
  storefrontCollectionList,
  storefrontCollectionProducts,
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
import { AUDIT_WRITER, type AuditWriter } from '../audit/ports.js';
import { OperationHandlers } from '../gateway/handlers.js';
import { collectionHandlers } from './collection.handlers.js';
import { memberHandlers } from './members.handlers.js';
import { collectionMaterializer } from './materializer.js';
import {
  resolveCollectionDependencies,
  type CollectionDependencies,
  type CollectionsModuleOptions,
} from './ports.js';
import { collectionVisibilityScheduler } from './scheduler.js';
import { storefrontCollectionHandlers } from './storefront.js';

const COLLECTION_DEPENDENCIES = Symbol('COLLECTION_DEPENDENCIES');
const COLLECTION_OPTIONS = Symbol('COLLECTION_OPTIONS');

/** The worker schedules this job every minute (apps/worker/src/jobs); the API runs it. */
export const COLLECTIONS_TICK_JOB = 'collections.tick';

export type CollectionsModuleConfig = CollectionsModuleOptions & {
  /** The Redis connection of the scheduled jobs; without it the materializer and scheduler do not run. */
  jobsConnection?: Redis;
};

/**
 * Binds the collection operations (F08.8 - F08.10) and the storefront operations of collections and
 * brands, and runs the materializer and the visibility scheduler on the worker's minute tick.
 */
@Module({})
export class CollectionsModule
  implements OnModuleInit, OnApplicationBootstrap, OnApplicationShutdown
{
  readonly #log = new Logger(CollectionsModule.name);
  #running: RunningJobs | undefined;

  constructor(
    @Inject(OperationHandlers) private readonly handlers: OperationHandlers,
    @Inject(COLLECTION_DEPENDENCIES) private readonly deps: CollectionDependencies,
    @Inject(COLLECTION_OPTIONS) private readonly config: CollectionsModuleConfig,
  ) {}

  static forRoot(options: CollectionsModuleConfig = {}): DynamicModule {
    const deps = resolveCollectionDependencies(options);
    const audit: AuditWriter = deps.audit;
    return {
      module: CollectionsModule,
      providers: [
        { provide: COLLECTION_DEPENDENCIES, useValue: deps },
        { provide: COLLECTION_OPTIONS, useValue: options },
        { provide: AUDIT_WRITER, useValue: audit },
      ],
    };
  }

  onApplicationBootstrap(): void {
    const connection = this.config.jobsConnection;
    if (!connection) return;
    const materializer = collectionMaterializer();
    const scheduler = collectionVisibilityScheduler();
    this.#running = startJobProcessor(
      COLLECTIONS_TICK_JOB,
      async () => {
        const at = new Date();
        await scheduler.tick();
        await materializer.tick({
          hourly: at.getUTCMinutes() === 0,
          nightly: at.getUTCHours() === 3,
        });
      },
      {
        connection,
        onError: (error) => {
          this.#log.error(error instanceof Error ? error.stack : String(error));
        },
      },
    );
  }

  async onApplicationShutdown(): Promise<void> {
    await this.#running?.stop();
  }

  onModuleInit(): void {
    const c = collectionHandlers(this.deps);
    const m = memberHandlers(this.deps);
    const sf = storefrontCollectionHandlers(this.handlers);
    this.handlers.implement(collectionCreate, c.create);
    this.handlers.implement(collectionUpdate, c.update);
    this.handlers.implement(collectionGet, c.get);
    this.handlers.implement(collectionList, c.list);
    this.handlers.implement(collectionDelete, c.delete);
    this.handlers.implement(collectionBulkDelete, c.bulkDelete);
    this.handlers.implement(collectionConvertKind, c.convertKind);
    this.handlers.implement(collectionDuplicate, c.duplicate);
    this.handlers.implement(collectionUpdateChannelListings, c.updateChannelListings);
    this.handlers.implement(collectionBulkPublish, c.bulkPublish);
    this.handlers.implement(collectionProducts, m.products);
    this.handlers.implement(collectionAddProducts, m.addProducts);
    this.handlers.implement(collectionRemoveProducts, m.removeProducts);
    this.handlers.implement(collectionReorderProducts, m.reorderProducts);
    this.handlers.implement(collectionPinProducts, m.pinProducts);
    this.handlers.implement(collectionUnpinProducts, m.unpinProducts);
    this.handlers.implement(collectionExcludeProducts, m.excludeProducts);
    this.handlers.implement(collectionIncludeProducts, m.includeProducts);
    this.handlers.implement(collectionPreviewRules, m.previewRules);
    this.handlers.implement(collectionRematerialize, m.rematerialize);
    this.handlers.implement(storefrontCollectionGet, sf.get);
    this.handlers.implement(storefrontCollectionList, sf.list);
    this.handlers.implement(storefrontCollectionProducts, sf.products);
    this.handlers.implement(storefrontBrandGet, sf.brandGet);
    this.handlers.implement(storefrontBrandList, sf.brandList);
    this.handlers.implement(storefrontBrandProducts, sf.brandProducts);
  }
}
