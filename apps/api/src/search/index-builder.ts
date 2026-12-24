import { db, runCrossEnv, runInScope, schema, sql } from '@commerce/db';
import { attributeMembers, DatabaseSearchAttributeValues } from '../attributes/search-documents.js';
import { searchBrands, searchTags, tagMembers } from '../brands/search-documents.js';
import {
  categoryMembers,
  categorySubtree,
  searchCategories,
} from '../categories/search-documents.js';
import { DatabaseSearchChannels } from '../channels/search-links.js';
import { collectionMembers, searchCollections } from '../collections/search-documents.js';
import { EngineStockAvailability } from '../inventory/storefront-availability.js';
import { resolveInventoryDependencies } from '../inventory/ports.js';
import {
  brandMembers,
  DatabaseSearchCatalog,
  primaryCategoryMembers,
} from '../products/search-documents.js';
import { engineFor } from './engine/postgres-engine.js';
import {
  FAILED_RETENTION_DAYS,
  ROLLBACK_HOURS,
  searchIndexService,
  type SearchIndexPorts,
} from './indexes.js';
import { mergeSettings, sectionsOf, settingsHash } from './settings.handlers.js';
import type { SearchAvailability, SearchMembership, SearchTaxonomy } from './projection-ports.js';
import { searchTaskService } from './tasks.js';

// F22.3 wiring: the ports of the index builds in one environment, and the worker's tick that
// advances every environment's builds (`search.index_tick`, apps/worker/src/jobs).

export type SearchIndexOptions = Partial<Omit<SearchIndexPorts, 'channelLocales' | 'settingsFor'>>;

const taxonomy: SearchTaxonomy = {
  categories: searchCategories,
  brands: searchBrands,
  tags: searchTags,
  collections: searchCollections,
};

/** Products in the subtree by assignment or as their primary category, merged in id order. */
async function categoryProducts(id: string, after: string | null, limit: number) {
  const [assigned, primary] = await Promise.all([
    categoryMembers(id, after, limit),
    categorySubtree(id).then((ids) => primaryCategoryMembers(ids, after, limit)),
  ]);
  return [...new Set([...assigned, ...primary])].sort().slice(0, limit);
}

const membership: SearchMembership = {
  members: (entity, id, after, limit) => {
    switch (entity) {
      case 'category':
        return categoryProducts(id, after, limit);
      case 'collection':
        return collectionMembers(id, after, limit);
      case 'brand':
        return brandMembers(id, after, limit);
      case 'tag':
        return tagMembers(id, after, limit);
      case 'attribute':
        return attributeMembers(id, after, limit);
    }
  },
};

function defaultAvailability(): SearchAvailability {
  const engine = new EngineStockAvailability(resolveInventoryDependencies());
  return { describe: (variantIds, channelId) => engine.describe(variantIds, channelId, undefined) };
}

/** The merged settings of a channel (default row, then the channel row) and their hash. */
export async function effectiveSearchSettings(channelId: string | null) {
  const rows = await db
    .select()
    .from(schema.searchSettings)
    .where(
      channelId === null
        ? sql`${schema.searchSettings.channel_id} is null`
        : sql`${schema.searchSettings.channel_id} is null or ${schema.searchSettings.channel_id} = ${channelId}`,
    );
  const base = rows.find((row) => row.channel_id === null);
  const own = channelId === null ? undefined : rows.find((row) => row.channel_id === channelId);
  const settings = mergeSettings(sectionsOf(base), sectionsOf(own));
  return { ...settings, settings_hash: settingsHash(settings) };
}

export function searchIndexPorts(
  environmentId: string,
  options: SearchIndexOptions = {},
): SearchIndexPorts {
  const channels = new DatabaseSearchChannels();
  return {
    catalog: options.catalog ?? new DatabaseSearchCatalog(),
    taxonomy: options.taxonomy ?? taxonomy,
    attributes: options.attributes ?? new DatabaseSearchAttributeValues(),
    availability: options.availability ?? defaultAvailability(),
    membership: options.membership ?? membership,
    engine: options.engine ?? engineFor,
    maxDocuments: options.maxDocuments ?? (() => Promise.resolve(null)),
    now: options.now ?? (() => new Date()),
    channelLocales: () => channels.locales(environmentId),
    settingsFor: async (channelId) => {
      const settings = await effectiveSearchSettings(channelId);
      return {
        analyzer_overrides: settings.analyzer_overrides,
        typo_tolerance: settings.typo_tolerance,
        settings_hash: settings.settings_hash,
      };
    },
  };
}

export const SEARCH_INDEX_TICK_JOB = 'search.index_tick';
export const SEARCH_INDEX_TASKS_JOB = 'search.index_tasks';
export const SEARCH_INDEX_DRIFT_JOB = 'search.index_drift';
/** F22.7 §8.6: the nightly `boost_tags` materialization. */
export const SEARCH_BOOST_TAGS_JOB = 'search.boost_tags';
const BOOST_TAGS_LOOKBACK_MS = 25 * 3_600_000;
/** §8.9: the weekly drift check samples 1 % of the products. */
export const DRIFT_SAMPLE_RATIO = 0.01;

export function searchIndexBuilder(options: SearchIndexOptions = {}) {
  return {
    /**
     * Advances the builds of every environment that has one in progress, a settings change to
     * apply, or versions to clean up; with `ensure`, also starts the missing indexes of every
     * environment (BR-F22-004). Returns the number of steps taken.
     */
    async tick(
      tickOptions: { ensure?: boolean; budgetMs?: number; force?: boolean } = {},
    ): Promise<number> {
      const now = (options.now ?? (() => new Date()))();
      const deadline = Date.now() + (tickOptions.budgetMs ?? 20_000);
      const retiredBefore = new Date(now.getTime() - ROLLBACK_HOURS * 3_600_000);
      const failedBefore = new Date(now.getTime() - FAILED_RETENTION_DAYS * 24 * 3_600_000);
      const environments = await runCrossEnv('search_index_tick', async () => {
        const found = await db.execute<{ environment_id: string; organization_id: string }>(sql`
          select distinct w.environment_id, e.organization_id from (
            select environment_id from search_index
            where status in ('building', 'catching_up', 'validating')
               or (status = 'retired' and retired_at < ${retiredBefore})
               or (status = 'failed' and failed_at < ${failedBefore})
            union select environment_id from search_settings where reindex_required
            ${tickOptions.ensure ? sql`union select id from environment` : sql``}
          ) w join environment e on e.id = w.environment_id`);
        return found.rows;
      });
      let steps = 0;
      for (const item of environments) {
        steps += await runInScope(
          {
            kind: 'environment',
            organizationId: item.organization_id,
            environmentId: item.environment_id,
          },
          async () => {
            const service = searchIndexService(searchIndexPorts(item.environment_id, options));
            if (tickOptions.ensure) await service.ensure(item.environment_id);
            await service.settingsRebuilds(item.environment_id, tickOptions.force ?? false);
            const advanced = await service.advance(deadline);
            return advanced + (await service.sweep());
          },
        );
      }
      return steps;
    },

    /** F22.4: processes the due incremental tasks of every environment; returns how many. */
    async tasks(taskOptions: { budgetMs?: number } = {}): Promise<number> {
      const now = (options.now ?? (() => new Date()))();
      const deadline = Date.now() + (taskOptions.budgetMs ?? 5_000);
      const environments = await runCrossEnv('search_index_tasks', async () => {
        const found = await db.execute<{ environment_id: string; organization_id: string }>(sql`
          select distinct t.environment_id, e.organization_id from search_index_task t
          join environment e on e.id = t.environment_id
          where t.not_before <= ${now} and (t.locked_until is null or t.locked_until < ${now})`);
        return found.rows;
      });
      let handled = 0;
      for (const item of environments) {
        handled += await runInScope(
          {
            kind: 'environment',
            organizationId: item.organization_id,
            environmentId: item.environment_id,
          },
          () =>
            searchTaskService(searchIndexPorts(item.environment_id, options)).process(
              item.environment_id,
              deadline,
            ),
        );
      }
      return handled;
    },

    /** F22.4 §8.9: the drift check of every environment with a live index; returns the upserts queued. */
    async drift(ratio = DRIFT_SAMPLE_RATIO): Promise<number> {
      const environments = await runCrossEnv('search_index_drift', async () => {
        const found = await db.execute<{ environment_id: string; organization_id: string }>(sql`
          select distinct i.environment_id, e.organization_id from search_index i
          join environment e on e.id = i.environment_id where i.status = 'live'`);
        return found.rows;
      });
      let queued = 0;
      for (const item of environments) {
        queued += await runInScope(
          {
            kind: 'environment',
            organizationId: item.organization_id,
            environmentId: item.environment_id,
          },
          () =>
            searchTaskService(searchIndexPorts(item.environment_id, options)).drift(
              item.environment_id,
              ratio,
            ),
        );
      }
      return queued;
    },

    /**
     * F22.7 §8.6: the nightly `boost_tags` refresh of every environment with a live index; returns
     * the upserts queued.
     */
    async boostTags(): Promise<number> {
      const now = (options.now ?? (() => new Date()))();
      const since = new Date(now.getTime() - BOOST_TAGS_LOOKBACK_MS);
      const environments = await runCrossEnv('search_boost_tags', async () => {
        const found = await db.execute<{ environment_id: string; organization_id: string }>(sql`
          select distinct i.environment_id, e.organization_id from search_index i
          join environment e on e.id = i.environment_id
          where i.status = 'live' and i.kind = 'storefront_products'`);
        return found.rows;
      });
      let queued = 0;
      for (const item of environments) {
        queued += await runInScope(
          {
            kind: 'environment',
            organizationId: item.organization_id,
            environmentId: item.environment_id,
          },
          () =>
            searchTaskService(searchIndexPorts(item.environment_id, options)).boostTags(
              item.environment_id,
              since,
            ),
        );
      }
      return queued;
    },
  };
}
