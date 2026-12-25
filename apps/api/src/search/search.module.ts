import {
  searchMerchandisingRuleActivate,
  searchMerchandisingRuleArchive,
  searchMerchandisingRuleCreate,
  searchMerchandisingRuleDelete,
  searchMerchandisingRuleDuplicate,
  searchMerchandisingRuleGet,
  searchMerchandisingRuleList,
  searchMerchandisingRulePause,
  searchMerchandisingRuleReorder,
  searchMerchandisingRuleRestore,
  searchMerchandisingRuleUpdate,
  searchRedirectCreate,
  searchRedirectDelete,
  searchRedirectGet,
  searchRedirectList,
  searchRedirectUpdate,
  searchSettingsGet,
  searchSettingsResetChannelOverride,
  searchSettingsUpdate,
  searchIndexCancelBuild,
  searchIndexDocument,
  searchIndexGet,
  searchIndexList,
  searchIndexReindex,
  searchIndexReindexEntities,
  searchAnalyticsBrowse,
  searchAnalyticsQuery,
  searchAnalyticsSummary,
  searchIndexRollback,
  searchSuggest,
  searchPreview,
  productsSearch,
  productsFacets,
  productsList,
  searchSynonymBulkImport,
  searchSynonymCreate,
  searchSynonymDelete,
  searchSynonymGet,
  searchSynonymList,
  searchSynonymUpdate,
} from '@commerce/contracts';
import {
  Inject,
  Logger,
  Module,
  type DynamicModule,
  type OnApplicationBootstrap,
  type OnApplicationShutdown,
  type OnModuleInit,
} from '@nestjs/common';
import { startJobProcessor, type RunningJobs } from '@commerce/events';
import type { Redis } from 'ioredis';
import { OperationHandlers } from '../gateway/handlers.js';
import { searchAnalyticsHandlers } from './analytics.handlers.js';
import { searchIndexHandlers } from './index.handlers.js';
import {
  SEARCH_BOOST_TAGS_JOB,
  SEARCH_INDEX_DRIFT_JOB,
  SEARCH_INDEX_TASKS_JOB,
  SEARCH_INDEX_TICK_JOB,
  searchIndexBuilder,
  type SearchIndexOptions,
} from './index-builder.js';
import { merchRuleHandlers } from './merch-rule.handlers.js';
import {
  resolveSearchDependencies,
  type SearchDependencies,
  type SearchModuleOptions,
} from './ports.js';
import { redirectHandlers } from './redirect.handlers.js';
import { settingsHandlers } from './settings.handlers.js';
import { suggestHandler } from './suggest.js';
import {
  purgeSearchQueryLog,
  queryLogWriter,
  rollupSearchQueries,
  type QueryLogWriter,
} from './query-log.js';
import { databaseFacetLabels, storeTimezone } from './storefront-labels.js';
import { storefrontSearchHandlers } from './storefront-search.js';
import { engineFor } from './engine/postgres-engine.js';
import { synonymHandlers } from './synonym.handlers.js';

const SEARCH_DEPENDENCIES = Symbol('SEARCH_DEPENDENCIES');
const SEARCH_CONFIG = Symbol('SEARCH_CONFIG');

export type SearchModuleConfig = SearchModuleOptions & {
  /** F22.3: ports of the index builds (engine, projection sources, clock). */
  index?: SearchIndexOptions;
  /** The Redis connection of the scheduled jobs; without it index builds only run on demand. */
  jobsConnection?: Redis;
};
/** Every this many ticks the builder also starts the indexes missing anywhere (BR-F22-004). */
const ENSURE_EVERY_TICKS = 30;

/** F22.10: the worker job that rebuilds `analytics_daily_search` and purges the log. */
export const SEARCH_QUERY_ROLLUP_JOB = 'search.query_rollup';
const PURGE_EVERY_MS = 24 * 60 * 60 * 1000;
const queryLogLogger = new Logger('SearchQueryLog');

/** F22.10: the one query log writer of the process (BR-F22-026); tests flush it. */
export const searchQueryLog: QueryLogWriter = queryLogWriter({
  timezone: storeTimezone,
  onError: (error) => {
    queryLogLogger.warn(error instanceof Error ? error.message : String(error));
  },
});

/**
 * F22 search: suggestions over the database fallback (B1A.10) and the configuration of F22.1
 * (settings, synonyms, query redirects, merchandising rules).
 */
@Module({})
export class SearchModule implements OnModuleInit, OnApplicationBootstrap, OnApplicationShutdown {
  readonly #log = new Logger(SearchModule.name);
  #running: RunningJobs[] = [];

  constructor(
    @Inject(OperationHandlers) private readonly handlers: OperationHandlers,
    @Inject(SEARCH_DEPENDENCIES) private readonly deps: SearchDependencies,
    @Inject(SEARCH_CONFIG) private readonly config: SearchModuleConfig,
  ) {}

  static forRoot(options: SearchModuleConfig = {}): DynamicModule {
    return {
      module: SearchModule,
      providers: [
        { provide: SEARCH_DEPENDENCIES, useValue: resolveSearchDependencies(options) },
        { provide: SEARCH_CONFIG, useValue: options },
      ],
    };
  }

  /** F22.3: the worker's `search.index_tick` advances the index builds (§8.9). */
  onApplicationBootstrap(): void {
    const connection = this.config.jobsConnection;
    if (!connection) return;
    const builder = searchIndexBuilder(this.config.index);
    let ticks = 0;
    let lastPurge = 0;
    const onError = (error: unknown) => {
      this.#log.error(error instanceof Error ? error.stack : String(error));
    };
    this.#running = [
      startJobProcessor(
        SEARCH_INDEX_TICK_JOB,
        async () => {
          ticks += 1;
          await builder.tick({ ensure: ticks % ENSURE_EVERY_TICKS === 1 });
        },
        { connection, onError },
      ),
      // F22.4 §8.11: the incremental tasks (BR-F22-005: visible within seconds).
      startJobProcessor(
        SEARCH_INDEX_TASKS_JOB,
        async () => {
          await builder.tasks();
        },
        { connection, onError },
      ),
      // F22.4 §8.9: the weekly drift check.
      startJobProcessor(
        SEARCH_INDEX_DRIFT_JOB,
        async () => {
          await builder.drift();
        },
        { connection, onError },
      ),
      // F22.10 §5.2.8: the daily search rollup, and once a day the log's retention.
      startJobProcessor(
        SEARCH_QUERY_ROLLUP_JOB,
        async () => {
          await rollupSearchQueries({ timezone: storeTimezone });
          if (Date.now() - lastPurge >= PURGE_EVERY_MS) {
            lastPurge = Date.now();
            await purgeSearchQueryLog();
          }
        },
        { connection, onError },
      ),
      // F22.7 §8.6: the nightly boost_tags refresh.
      startJobProcessor(
        SEARCH_BOOST_TAGS_JOB,
        async () => {
          await builder.boostTags();
        },
        { connection, onError },
      ),
    ];
  }

  async onApplicationShutdown(): Promise<void> {
    await Promise.all(this.#running.map((running) => running.stop()));
  }

  onModuleInit(): void {
    const h = this.handlers;
    h.implement(searchSuggest, suggestHandler(h, { now: this.config.index?.now }));
    const rules = merchRuleHandlers(this.deps);
    // F22.5 §9.1.1 / §9.1.2: storefront search and browse over the live index; F22.7 preview.
    const storefront = storefrontSearchHandlers(h, {
      engine: this.config.index?.engine ?? engineFor,
      labels: databaseFacetLabels,
      now: this.config.index?.now ?? (() => new Date()),
      segments: this.deps.segments,
      draftRule: rules.draftRow,
      queryLog: searchQueryLog,
    });
    h.implement(productsSearch, storefront.search);
    h.implement(productsList, storefront.list);
    h.implement(productsFacets, storefront.facets);
    h.implement(searchPreview, storefront.preview);

    const settings = settingsHandlers(this.deps);
    h.implement(searchSettingsGet, settings.get);
    h.implement(searchSettingsUpdate, settings.update);
    h.implement(searchSettingsResetChannelOverride, settings.resetChannelOverride);

    const synonyms = synonymHandlers(this.deps);
    h.implement(searchSynonymList, synonyms.list);
    h.implement(searchSynonymGet, synonyms.get);
    h.implement(searchSynonymCreate, synonyms.create);
    h.implement(searchSynonymUpdate, synonyms.update);
    h.implement(searchSynonymDelete, synonyms.delete);
    h.implement(searchSynonymBulkImport, synonyms.bulkImport);

    const redirects = redirectHandlers(this.deps);
    h.implement(searchRedirectList, redirects.list);
    h.implement(searchRedirectGet, redirects.get);
    h.implement(searchRedirectCreate, redirects.create);
    h.implement(searchRedirectUpdate, redirects.update);
    h.implement(searchRedirectDelete, redirects.delete);

    h.implement(searchMerchandisingRuleList, rules.list);
    h.implement(searchMerchandisingRuleGet, rules.get);
    h.implement(searchMerchandisingRuleCreate, rules.create);
    h.implement(searchMerchandisingRuleUpdate, rules.update);
    h.implement(searchMerchandisingRuleActivate, rules.activate);
    h.implement(searchMerchandisingRulePause, rules.pause);
    h.implement(searchMerchandisingRuleArchive, rules.archive);
    h.implement(searchMerchandisingRuleRestore, rules.restore);
    h.implement(searchMerchandisingRuleReorder, rules.reorder);
    h.implement(searchMerchandisingRuleDuplicate, rules.duplicate);
    h.implement(searchMerchandisingRuleDelete, rules.delete);

    const indexes = searchIndexHandlers(this.deps, this.config.index);
    h.implement(searchIndexList, indexes.list);
    h.implement(searchIndexGet, indexes.get);
    h.implement(searchIndexReindex, indexes.reindex);
    h.implement(searchIndexCancelBuild, indexes.cancelBuild);
    h.implement(searchIndexRollback, indexes.rollback);
    h.implement(searchIndexDocument, indexes.document);
    h.implement(searchIndexReindexEntities, indexes.reindexEntities);

    const analytics = searchAnalyticsHandlers(this.deps);
    h.implement(searchAnalyticsSummary, analytics.summary);
    h.implement(searchAnalyticsQuery, analytics.query);
    h.implement(searchAnalyticsBrowse, analytics.browse);
  }
}
