import {
  priceExplain,
  priceListActivate,
  priceListArchive,
  priceListBulkAdjust,
  priceListDuplicate,
  priceListExportEntries,
  priceListImportEntries,
  priceListCreate,
  priceListDeactivate,
  priceListDelete,
  priceListEntryDelete,
  priceListEntryList,
  priceListEntryUpsert,
  priceListGet,
  priceListList,
  priceListSetAssignments,
  priceListUnarchive,
  priceListUpdate,
  priceResolve,
  storefrontPriceForVariants,
  storefrontPriceTiers,
  channelPriceLockList,
  channelPriceLockRemove,
  channelPriceLockSet,
  channelPriceRuleActivate,
  channelPriceRuleCreate,
  channelPriceRuleDeactivate,
  channelPriceRuleDelete,
  channelPriceRuleGet,
  channelPriceRuleList,
  channelPriceRulePause,
  channelPriceRulePreview,
  channelPriceRuleResume,
  channelPriceRuleRun,
  channelPriceRuleRunDiff,
  channelPriceRuleRunGet,
  channelPriceRuleRunList,
  channelPriceRuleUpdate,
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
import { OperationHandlers } from '../gateway/handlers.js';
import { entryHandlers } from './entry.handlers.js';
import { priceListHandlers } from './list.handlers.js';
import {
  resolvePriceListDependencies,
  type PriceListDependencies,
  type PriceListsModuleOptions,
} from './ports.js';
import { priceHandlers } from './price.handlers.js';
import { priceResolver } from './resolver.js';
import { omnibusHook } from './omnibus.js';
import { priceListScheduler } from './scheduler.js';
import { PRICE_RULES_TICK_JOB, priceRulesTick } from './rule-signals.js';
import { channelPriceRuleHandlers } from './rules.handlers.js';
import { storefrontPriceHandlers } from './storefront.handlers.js';
import { transferHandlers } from './transfer.handlers.js';

const PRICE_LIST_DEPENDENCIES = Symbol('PRICE_LIST_DEPENDENCIES');
const PRICE_LIST_OPTIONS = Symbol('PRICE_LIST_OPTIONS');

/** The worker schedules this job every minute (apps/worker/src/jobs); the API runs it. */
export const PRICE_LISTS_TICK_JOB = 'price_lists.tick';

export type PriceListsModuleConfig = PriceListsModuleOptions & {
  /** The Redis connection of the scheduled jobs; without it the scheduler does not run. */
  jobsConnection?: Redis;
};

/** Binds the price list operations of F12: lists, entries, assignments, resolution (F12.7); transfer (F12.8). */
@Module({})
export class PriceListsModule
  implements OnModuleInit, OnApplicationBootstrap, OnApplicationShutdown
{
  readonly #log = new Logger(PriceListsModule.name);
  #running: RunningJobs | undefined;
  #rules: RunningJobs | undefined;

  constructor(
    @Inject(OperationHandlers) private readonly handlers: OperationHandlers,
    @Inject(PRICE_LIST_DEPENDENCIES) private readonly deps: PriceListDependencies,
    @Inject(PRICE_LIST_OPTIONS) private readonly config: PriceListsModuleConfig,
  ) {}

  static forRoot(options: PriceListsModuleConfig = {}): DynamicModule {
    const deps = resolvePriceListDependencies(options);
    return {
      module: PriceListsModule,
      providers: [
        { provide: PRICE_LIST_DEPENDENCIES, useValue: deps },
        { provide: PRICE_LIST_OPTIONS, useValue: options },
      ],
    };
  }

  onApplicationBootstrap(): void {
    const connection = this.config.jobsConnection;
    if (!connection) return;
    const scheduler = priceListScheduler(this.deps.now, omnibusHook(this.deps));
    this.#running = startJobProcessor(
      PRICE_LISTS_TICK_JOB,
      async () => {
        await scheduler.tick();
      },
      {
        connection,
        onError: (error) => {
          this.#log.error(error instanceof Error ? error.stack : String(error));
        },
      },
    );
    const rules = priceRulesTick(this.deps);
    this.#rules = startJobProcessor(
      PRICE_RULES_TICK_JOB,
      async () => {
        await rules.tick();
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
    await this.#rules?.stop();
  }

  onModuleInit(): void {
    const resolver = priceResolver(this.deps);
    const l = priceListHandlers(this.deps);
    const e = entryHandlers(this.deps, resolver);
    const p = priceHandlers(this.deps, resolver);
    this.handlers.implement(priceListList, l.list);
    this.handlers.implement(priceListGet, l.get);
    this.handlers.implement(priceListCreate, l.create);
    this.handlers.implement(priceListUpdate, l.update);
    this.handlers.implement(priceListActivate, l.activate);
    this.handlers.implement(priceListDeactivate, l.deactivate);
    this.handlers.implement(priceListArchive, l.archive);
    this.handlers.implement(priceListUnarchive, l.unarchive);
    this.handlers.implement(priceListDelete, l.remove);
    this.handlers.implement(priceListSetAssignments, l.setAssignments);
    this.handlers.implement(priceListEntryList, e.list);
    this.handlers.implement(priceListEntryUpsert, e.upsert);
    this.handlers.implement(priceListEntryDelete, e.remove);
    this.handlers.implement(priceResolve, p.resolve);
    this.handlers.implement(priceExplain, p.explain);
    // F12.8: duplicate, CSV import/export, bulk adjust.
    const x = transferHandlers(this.deps);
    this.handlers.implement(priceListDuplicate, x.duplicate);
    this.handlers.implement(priceListImportEntries, x.importEntries);
    this.handlers.implement(priceListExportEntries, x.exportEntries);
    this.handlers.implement(priceListBulkAdjust, x.bulkAdjust);
    // F12.9: the shopper's price on the Storefront API.
    const s = storefrontPriceHandlers(this.deps, resolver);
    this.handlers.implement(storefrontPriceForVariants, s.forVariants);
    this.handlers.implement(storefrontPriceTiers, s.tiers);
    // F12.10: channel price rules, runs and locks.
    const r = channelPriceRuleHandlers(this.deps);
    this.handlers.implement(channelPriceRuleList, r.list);
    this.handlers.implement(channelPriceRuleGet, r.get);
    this.handlers.implement(channelPriceRuleCreate, r.create);
    this.handlers.implement(channelPriceRuleUpdate, r.update);
    this.handlers.implement(channelPriceRuleActivate, r.activate);
    this.handlers.implement(channelPriceRuleDeactivate, r.deactivate);
    this.handlers.implement(channelPriceRulePause, r.pause);
    this.handlers.implement(channelPriceRuleResume, r.resume);
    this.handlers.implement(channelPriceRuleDelete, r.remove);
    this.handlers.implement(channelPriceRuleRun, r.run);
    this.handlers.implement(channelPriceRulePreview, r.preview);
    this.handlers.implement(channelPriceRuleRunList, r.runList);
    this.handlers.implement(channelPriceRuleRunGet, r.runGet);
    this.handlers.implement(channelPriceRuleRunDiff, r.runDiff);
    this.handlers.implement(channelPriceLockList, r.lockList);
    this.handlers.implement(channelPriceLockSet, r.lockSet);
    this.handlers.implement(channelPriceLockRemove, r.lockRemove);
  }
}
