// F22 §9.2.3 index management (slice F22.3): the blue/green index versions of the storefront
// product indexes (§5.1.6, §7.1, §8.9) and their events (§10). Handlers: apps/api/src/search.
// Not in this slice: `search_index.reindex_entities` (F22.4, it enqueues incremental tasks) and the
// admin index (F22.11).
import { z } from 'zod';
import { eventRegistry } from '../events.js';
import { listInput, listOutput } from '../list.js';
import { registry } from './registry.js';

const Reference = z.string().min(1).max(100);

export const SEARCH_INDEX_KINDS = ['storefront_products', 'admin'] as const;
export const SEARCH_INDEX_STATUSES = [
  'building',
  'catching_up',
  'validating',
  'live',
  'retired',
  'failed',
  'deleted',
] as const;
export const SEARCH_INDEX_REASONS = [
  'initial',
  'settings_change',
  'schema_change',
  'engine_change',
  'manual',
  'recovery',
  'channel_added',
] as const;

const Actor = z.object({ type: z.string(), id: z.string().nullable() }).nullable();

export const SearchIndexSchema = z.object({
  id: z.string(),
  kind: z.enum(SEARCH_INDEX_KINDS),
  channel_id: z.string().nullable(),
  locale: z.string(),
  alias: z.string(),
  physical_name: z.string(),
  /** The index version (1, 2, …) of the alias. */
  index_version: z.number().int(),
  engine: z.string(),
  status: z.enum(SEARCH_INDEX_STATUSES),
  reason: z.enum(SEARCH_INDEX_REASONS),
  schema_hash: z.string(),
  settings_hash: z.string(),
  expected_document_count: z.number().int().nullable(),
  document_count: z.number().int(),
  progress_pct: z.number(),
  watermark_at: z.iso.datetime().nullable(),
  build_started_at: z.iso.datetime().nullable(),
  build_completed_at: z.iso.datetime().nullable(),
  promoted_at: z.iso.datetime().nullable(),
  retired_at: z.iso.datetime().nullable(),
  /** Until when a retired version can be rolled back to (24 h after retirement). */
  rollback_until: z.iso.datetime().nullable(),
  error: z
    .object({
      code: z.string(),
      message: z.string(),
      details: z.record(z.string(), z.unknown()).optional(),
    })
    .nullable(),
  triggered_by: Actor,
  created_at: z.iso.datetime(),
  updated_at: z.iso.datetime(),
  version: z.number().int(),
});
export type SearchIndex = z.infer<typeof SearchIndexSchema>;

/** One alias: its live version, the version being built and the health of the pair. */
export const SearchIndexAliasSchema = z.object({
  alias: z.string(),
  kind: z.enum(SEARCH_INDEX_KINDS),
  channel_id: z.string().nullable(),
  locale: z.string(),
  live: SearchIndexSchema.nullable(),
  building: SearchIndexSchema.nullable(),
  /** The newest retired version still within its rollback window. */
  rollback: SearchIndexSchema.nullable(),
  /** Age in seconds of the oldest pending incremental task (F22.4; 0 until then). */
  lag_seconds: z.number(),
  pending_tasks: z.number().int(),
  health: z.enum(['ok', 'degraded', 'down', 'building']),
});

export const searchIndexList = registry.define({
  name: 'search_index.list',
  surface: 'admin',
  kind: 'list',
  title: 'List search indexes',
  summary:
    'The search indexes of the environment, one entry per alias (channel and locale) with its live, building and rollback versions. Filters: kind, channel, locale, status.',
  input: listInput(),
  output: listOutput(SearchIndexAliasSchema),
  permissions: ['search_settings:read'],
});

export const searchIndexGet = registry.define({
  name: 'search_index.get',
  surface: 'admin',
  kind: 'get',
  title: 'Get a search index version',
  summary: 'One index version with its build progress and error.',
  input: z.object({ id: Reference }),
  output: SearchIndexSchema,
  permissions: ['search_settings:read'],
});

export const searchIndexReindex = registry.define({
  name: 'search_index.reindex',
  surface: 'admin',
  kind: 'action',
  title: 'Rebuild search indexes',
  summary:
    'Starts a blue/green rebuild (reason manual) of every storefront index, one channel, or one alias; the live version keeps serving until the new one is promoted. An alias already building more than 80 % is SEARCH_REINDEX_IN_PROGRESS; a smaller build in progress is superseded.',
  input: z.object({
    scope: z.enum(['all', 'channel', 'alias']),
    channel: Reference.optional(),
    alias: z.string().min(1).max(200).optional(),
    locale: z.string().min(2).max(35).optional(),
    kind: z.enum(SEARCH_INDEX_KINDS).optional(),
  }),
  output: z.object({ data: z.array(SearchIndexSchema) }),
  permissions: ['search_settings:reindex'],
  http: { method: 'POST', path: '/search-index/reindex' },
});

export const searchIndexCancelBuild = registry.define({
  name: 'search_index.cancel_build',
  surface: 'admin',
  kind: 'action',
  title: 'Cancel a search index build',
  summary:
    'Stops a version that is building, catching up or validating; it ends failed with error SUPERSEDED. Any other status is STATE_TRANSITION.',
  input: z.object({ id: Reference }),
  output: SearchIndexSchema,
  permissions: ['search_settings:reindex'],
});

export const searchIndexRollback = registry.define({
  name: 'search_index.rollback',
  surface: 'admin',
  kind: 'action',
  title: 'Roll back a search index',
  summary:
    'Makes the newest retired version of the alias live again (within 24 h of its retirement) and retires the current one. SEARCH_ROLLBACK_UNAVAILABLE when there is none.',
  input: z.object({ alias: z.string().min(1).max(200) }),
  output: SearchIndexSchema,
  permissions: ['search_settings:reindex'],
  http: { method: 'POST', path: '/search-index/rollback' },
});

export const searchIndexDocument = registry.define({
  name: 'search_index.document',
  surface: 'admin',
  kind: 'action',
  title: 'Show an indexed search document',
  summary:
    'The document a product has in the live version of an alias (for debugging what search sees); NOT_FOUND when the product is not indexed there.',
  input: z.object({ alias: z.string().min(1).max(200), product: Reference }),
  output: z.object({
    alias: z.string(),
    index_id: z.string(),
    index_version: z.number().int(),
    document: z.record(z.string(), z.unknown()),
  }),
  permissions: ['search_settings:read'],
  http: { method: 'POST', path: '/search-index/document' },
});

// ---------------------------------------------------------------------------------------------
// Events (§10)

const SAMPLE_INDEX = {
  index_id: 'sxi_2KqX7mQ2nWc9RtYb1KzLpE',
  alias: 'e2kqx7mq2_c3hbw8rpa_bs_products',
};

export const searchIndexReindexEntities = registry.define({
  name: 'search_index.reindex_entities',
  surface: 'admin',
  kind: 'action',
  title: 'Reindex products',
  summary:
    'Queues the products for the incremental indexer (§8.11): their documents are rebuilt from the current data in every channel within seconds. At most 1 000 ids.',
  input: z.object({
    entity_type: z.literal('product'),
    ids: z.array(Reference).min(1).max(1000),
  }),
  output: z.object({ enqueued: z.number().int() }),
  permissions: ['search_settings:reindex'],
  http: { method: 'POST', path: '/search-index/reindex-entities' },
});

export const searchIndexBuildStarted = eventRegistry.define({
  type: 'search.index.build_started',
  emitterModule: 'F22',
  subjectType: 'search_index',
  description: 'A blue/green rebuild of a search index began.',
  data: z.object({
    index_id: z.string(),
    alias: z.string(),
    kind: z.enum(SEARCH_INDEX_KINDS),
    channel_id: z.string().nullable(),
    locale: z.string(),
    version: z.number().int(),
    reason: z.enum(SEARCH_INDEX_REASONS),
  }),
  sample: {
    ...SAMPLE_INDEX,
    kind: 'storefront_products',
    channel_id: 'chn_3HbW8rPa2nWc9RtYb1KzLp',
    locale: 'bs',
    version: 2,
    reason: 'manual',
  },
  requiredPermission: 'search_settings:read',
});

export const searchIndexPromoted = eventRegistry.define({
  type: 'search.index.promoted',
  emitterModule: 'F22',
  subjectType: 'search_index',
  description: 'An index version went live (its alias was swapped), by a build or a rollback.',
  data: z.object({
    index_id: z.string(),
    alias: z.string(),
    version: z.number().int(),
    previous_version: z.number().int().nullable(),
    rollback: z.boolean(),
    document_count: z.number().int(),
    build_seconds: z.number().nullable(),
  }),
  sample: {
    ...SAMPLE_INDEX,
    version: 2,
    previous_version: 1,
    rollback: false,
    document_count: 1240,
    build_seconds: 42,
  },
  requiredPermission: 'search_settings:read',
});

export const searchIndexBuildFailed = eventRegistry.define({
  type: 'search.index.build_failed',
  emitterModule: 'F22',
  subjectType: 'search_index',
  description: 'An index build failed or was superseded; the live version keeps serving.',
  data: z.object({
    index_id: z.string(),
    alias: z.string(),
    error: z.object({ code: z.string(), message: z.string() }),
  }),
  sample: { ...SAMPLE_INDEX, error: { code: 'SUPERSEDED', message: 'A newer build replaced it.' } },
  requiredPermission: 'search_settings:read',
});

export const searchIndexDegraded = eventRegistry.define({
  type: 'search.index.degraded',
  emitterModule: 'F22',
  subjectType: 'search_index',
  description:
    'Incremental indexing of an alias is stuck: a task exhausted its retries (it stays queued for a manual retry).',
  data: z.object({
    alias: z.string(),
    pending_tasks: z.number().int(),
    oldest_task_age_s: z.number().int(),
    engine_health: z.string(),
  }),
  sample: {
    alias: SAMPLE_INDEX.alias,
    pending_tasks: 12,
    oldest_task_age_s: 840,
    engine_health: 'ok',
  },
  requiredPermission: 'search_settings:read',
});
