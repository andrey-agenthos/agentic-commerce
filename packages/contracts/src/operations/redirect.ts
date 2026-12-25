// F21 §9.4, §9.6 URL redirects (slice F21.5, MVP part) and their events (§10.1). Handlers:
// apps/api/src/content. Bulk create (the dashboard CSV import) and bulk delete/enable/disable by
// ids came with F21.14 (MVP part), hit counting with F21.5; F23 import/export jobs and purge come later;
// route resolution with live entities (`route.resolve`) with F21.6.
import { z } from 'zod';
import { eventRegistry } from '../events.js';
import { listInput, listOutput } from '../list.js';
import { registry } from './registry.js';

export const REDIRECT_MATCH_TYPE_VALUES = ['exact', 'prefix', 'pattern'] as const;
export const REDIRECT_TARGET_TYPE_VALUES = ['path', 'url', 'entity', 'none'] as const;
export const REDIRECT_ENTITY_TYPE_VALUES = [
  'product',
  'category',
  'collection',
  'brand',
  'page',
  'home',
] as const;
export const REDIRECT_STATUS_VALUES = [301, 302, 307, 308, 410] as const;
export const REDIRECT_ORIGIN_VALUES = [
  'manual',
  'auto_slug_change',
  'auto_path_change',
  'auto_delete',
  'import',
  'app',
  'migration',
] as const;
export const REDIRECT_DISABLED_REASON_VALUES = [
  'manual',
  'reclaimed',
  'target_deleted',
  'loop_detected',
  'expired',
] as const;

const Nullable = <T extends z.ZodType>(schema: T) => schema.nullable().optional();
const Reference = z.string().min(1).max(300);
const ExpectedVersion = z.number().int().min(1).optional();
const Status = z.union([
  z.literal(301),
  z.literal(302),
  z.literal(307),
  z.literal(308),
  z.literal(410),
]);

export const UrlRedirectSchema = z.object({
  id: z.string(),
  match_type: z.enum(REDIRECT_MATCH_TYPE_VALUES),
  source_path: z.string(),
  source_path_normalized: z.string(),
  match_query: z.boolean(),
  case_sensitive: z.boolean(),
  channel_id: z.string().nullable(),
  locale: z.string().nullable(),
  apply_to_locale_variants: z.boolean(),
  target_type: z.enum(REDIRECT_TARGET_TYPE_VALUES),
  target_path: z.string().nullable(),
  target_url: z.string().nullable(),
  target_entity: z
    .object({ type: z.enum(REDIRECT_ENTITY_TYPE_VALUES), id: z.string().nullable() })
    .nullable(),
  status_code: z.number().int(),
  preserve_query: z.boolean(),
  preserve_suffix: z.boolean(),
  is_forced: z.boolean(),
  is_enabled: z.boolean(),
  disabled_reason: z.enum(REDIRECT_DISABLED_REASON_VALUES).nullable(),
  priority: z.number().int(),
  origin: z.enum(REDIRECT_ORIGIN_VALUES),
  origin_entity: z.object({ type: z.string(), id: z.string() }).nullable(),
  starts_at: z.iso.datetime().nullable(),
  expires_at: z.iso.datetime().nullable(),
  note: z.string().nullable(),
  hit_count: z.number().int(),
  last_hit_at: z.iso.datetime().nullable(),
  version: z.number().int(),
  created_at: z.iso.datetime(),
  updated_at: z.iso.datetime(),
});
export type UrlRedirect = z.infer<typeof UrlRedirectSchema>;

const TargetEntityInput = z.object({
  type: z.enum(REDIRECT_ENTITY_TYPE_VALUES),
  /** Public id of the product, category, collection, brand or page; none for `home`. */
  id: z.string().min(1).max(100).optional(),
});

const RedirectWritable = {
  match_query: z.boolean().optional(),
  case_sensitive: z.boolean().optional(),
  channel_id: Nullable(z.string().min(1).max(100)),
  locale: Nullable(z.string().min(2).max(35)),
  apply_to_locale_variants: z.boolean().optional(),
  target_path: Nullable(z.string().min(1).max(2048)),
  target_url: Nullable(z.string().min(1).max(2048)),
  target_entity: Nullable(TargetEntityInput),
  preserve_query: z.boolean().optional(),
  preserve_suffix: z.boolean().optional(),
  is_forced: z.boolean().optional(),
  priority: z.number().int().min(0).max(1000).optional(),
  starts_at: Nullable(z.iso.datetime()),
  expires_at: Nullable(z.iso.datetime()),
  note: Nullable(z.string().max(500)),
};

export const urlRedirectCreate = registry.define({
  name: 'url_redirect.create',
  surface: 'admin',
  kind: 'create',
  title: 'Create a redirect',
  summary:
    'Adds a redirect from a storefront path (exact, prefix `/old/` or pattern with `:name` and `*`) to a path, an external URL, an entity or 410 Gone. Chains are collapsed on write (BR-F21-42); loops are REDIRECT_LOOP; reserved system paths SOURCE_RESERVED.',
  input: z.object({
    match_type: z.enum(REDIRECT_MATCH_TYPE_VALUES).optional(),
    source_path: z.string().min(1).max(2048),
    target_type: z.enum(REDIRECT_TARGET_TYPE_VALUES),
    status_code: Status.optional(),
    ...RedirectWritable,
  }),
  output: UrlRedirectSchema.extend({
    collapsed_from: z.string().nullable(),
    rewritten_redirects: z.number().int(),
  }),
  permissions: ['seo:write'],
});

export const urlRedirectUpdate = registry.define({
  name: 'url_redirect.update',
  surface: 'admin',
  kind: 'update',
  title: 'Update a redirect',
  summary:
    'Changes a redirect; enabling it again re-checks uniqueness and loops. Changing the target type needs the matching target field.',
  input: z.object({
    id: Reference,
    expected_version: ExpectedVersion,
    match_type: z.enum(REDIRECT_MATCH_TYPE_VALUES).optional(),
    source_path: z.string().min(1).max(2048).optional(),
    target_type: z.enum(REDIRECT_TARGET_TYPE_VALUES).optional(),
    status_code: Status.optional(),
    is_enabled: z.boolean().optional(),
    ...RedirectWritable,
  }),
  output: UrlRedirectSchema,
  permissions: ['seo:write'],
});

export const urlRedirectGet = registry.define({
  name: 'url_redirect.get',
  surface: 'admin',
  kind: 'get',
  title: 'Get a redirect',
  summary: 'One redirect by id.',
  input: z.object({ id: Reference }),
  output: UrlRedirectSchema,
  permissions: ['seo:read'],
});

export const urlRedirectList = registry.define({
  name: 'url_redirect.list',
  surface: 'admin',
  kind: 'list',
  title: 'List redirects',
  summary:
    'Redirects of the environment; `search` finds source and target substrings. Filters: match_type, status_code, origin, is_enabled, target_type, hit_count, last_hit_at. Storefront lookups count hits.',
  input: listInput(),
  output: listOutput(UrlRedirectSchema),
  permissions: ['seo:read'],
});

export const urlRedirectDelete = registry.define({
  name: 'url_redirect.delete',
  surface: 'admin',
  kind: 'delete',
  title: 'Delete a redirect',
  summary: 'Deletes a redirect.',
  input: z.object({ id: Reference }),
  output: z.object({ deleted: z.literal(true) }),
  permissions: ['seo:write'],
  destructive: true,
});

const RedirectCreateItem = z.object({
  match_type: z.enum(REDIRECT_MATCH_TYPE_VALUES).optional(),
  source_path: z.string().min(1).max(2048),
  target_type: z.enum(REDIRECT_TARGET_TYPE_VALUES),
  status_code: Status.optional(),
  ...RedirectWritable,
});

const BulkItemError = z.object({
  code: z.string(),
  field: z.string().nullable(),
  message: z.string(),
});

export const REDIRECT_BULK_CONFLICT_VALUES = ['skip', 'update', 'error'] as const;

export const urlRedirectBulkCreate = registry.define({
  name: 'url_redirect.bulk_create',
  surface: 'admin',
  kind: 'action',
  title: 'Create redirects in bulk',
  summary:
    'Up to 100 redirects, each created or refused on its own (the dashboard CSV import sends its rows in batches). `on_conflict` decides what happens when an enabled exact redirect of the same source and scope exists: `skip` it, `update` it to the new target, or `error` (UNIQUE). `origin` is `import` for imported rows.',
  input: z.object({
    items: z.array(RedirectCreateItem).min(1).max(100),
    on_conflict: z.enum(REDIRECT_BULK_CONFLICT_VALUES).optional(),
    origin: z.enum(['manual', 'import']).optional(),
  }),
  output: z.object({
    results: z.array(
      z.object({
        index: z.number().int(),
        status: z.enum(['created', 'updated', 'skipped', 'failed']),
        redirect_id: z.string().nullable(),
        error: BulkItemError.nullable(),
      }),
    ),
  }),
  permissions: ['seo:write'],
});

const BulkIdsOutput = z.object({
  done: z.number().int(),
  errors: z.array(z.object({ id: z.string(), code: z.string(), message: z.string() })),
});

const bulkIds = (name: string, title: string, summary: string, destructive = false) =>
  registry.define({
    name,
    surface: 'admin',
    kind: 'action',
    title,
    summary,
    input: z.object({ ids: z.array(Reference).min(1).max(100) }),
    output: BulkIdsOutput,
    permissions: ['seo:write'],
    ...(destructive ? { destructive: true } : {}),
  });

export const urlRedirectBulkDelete = bulkIds(
  'url_redirect.bulk_delete',
  'Delete redirects in bulk',
  'Deletes up to 100 redirects by id; each one on its own.',
  true,
);
export const urlRedirectBulkEnable = bulkIds(
  'url_redirect.bulk_enable',
  'Enable redirects in bulk',
  'Enables up to 100 redirects by id; each is checked for uniqueness and loops as on update.',
);
export const urlRedirectBulkDisable = bulkIds(
  'url_redirect.bulk_disable',
  'Disable redirects in bulk',
  'Disables up to 100 redirects by id (`disabled_reason` manual).',
);

/** The most redirects one `url_redirect.purge_unused` call deletes. */
export const MAX_REDIRECT_PURGE = 500;

export const urlRedirectPurgeUnused = registry.define({
  name: 'url_redirect.purge_unused',
  surface: 'admin',
  kind: 'action',
  title: 'Delete unused redirects',
  summary:
    'Deletes the redirects without a hit for `no_hits_days` (90 or more) that are also older than that and unchanged since, optionally of one origin. `count` is how many there are and `sample` the first 20; `dry_run` deletes none. One call deletes at most 500: repeat it while `count` is larger than `deleted`.',
  input: z.object({
    no_hits_days: z.number().int().min(90).max(3650),
    origin: z.enum(REDIRECT_ORIGIN_VALUES).optional(),
    dry_run: z.boolean().optional(),
  }),
  output: z.object({
    count: z.number().int(),
    deleted: z.number().int(),
    sample: z.array(UrlRedirectSchema),
  }),
  permissions: ['seo:write'],
  destructive: true,
});

export const RedirectResultSchema = z.object({
  status: z.number().int(),
  /** Relative path or absolute URL; null for 410. */
  location: z.string().nullable(),
  redirect_id: z.string(),
});
export type RedirectResult = z.infer<typeof RedirectResultSchema>;

export const urlRedirectTest = registry.define({
  name: 'url_redirect.test',
  surface: 'admin',
  kind: 'read_action',
  title: 'Test a path against the redirects',
  summary:
    'What a storefront request for `path` would get from the redirect rules (forced, exact, pattern, prefix), with the steps tried. Live entities are not resolved yet (F21.6).',
  input: z.object({
    path: z.string().min(1).max(2048),
    channel_id: z.string().min(1).max(100).optional(),
    locale: z.string().min(2).max(35).optional(),
  }),
  output: z.object({
    result: RedirectResultSchema.nullable(),
    trace: z.array(
      z.object({ step: z.string(), rule_id: z.string().nullable(), matched: z.boolean() }),
    ),
  }),
  permissions: ['seo:read'],
  http: { method: 'POST', path: '/url-redirect/test' },
});

export const REDIRECT_EXPORT_FORMAT_VALUES = ['json', 'nginx', 'netlify', 'vercel'] as const;
export const REDIRECT_EXPORT_SKIP_VALUES = ['query', 'gone', 'pattern'] as const;

export const urlRedirectExportEdge = registry.define({
  name: 'url_redirect.export_edge',
  surface: 'admin',
  kind: 'read_action',
  title: 'Export redirects for an edge platform',
  summary:
    'The redirects that apply in a channel now, as a file for the platform in front of the storefront: `json`, `nginx` (maps and conditions), `netlify` (`_redirects`) or `vercel` (`vercel.json`). Entity targets are written as their current paths, with one rule per language that has its own path prefix. At most 10 000 rules (2 048 for vercel); `skipped` names the ones the platform cannot express.',
  input: z.object({
    format: z.enum(REDIRECT_EXPORT_FORMAT_VALUES),
    /** Slug or `chn_…`; optional with one channel. */
    channel: z.string().min(1).max(100).optional(),
  }),
  output: z.object({
    filename: z.string(),
    content_type: z.enum(['application/json', 'text/plain']),
    rules: z.number().int(),
    truncated: z.boolean(),
    skipped: z.array(
      z.object({
        id: z.string(),
        source_path: z.string(),
        reason: z.enum(REDIRECT_EXPORT_SKIP_VALUES),
      }),
    ),
    content: z.string(),
  }),
  permissions: ['seo:read', 'exports:run'],
  http: { method: 'GET', path: '/url-redirect/export-edge' },
});
export type RedirectEdgeExport = z.infer<typeof urlRedirectExportEdge.output>;

export const storefrontRedirectLookup = registry.define({
  name: 'storefront_redirect.lookup',
  surface: 'storefront',
  kind: 'read_action',
  title: 'Look up a redirect',
  summary:
    'The redirect for a storefront path, for edge middleware that checks redirects before rendering (§9.6): `{status, location, redirect_id}` or `redirect: null`. Entity targets resolve to their current path when visible in the channel.',
  input: z.object({
    path: z.string().min(1).max(2048),
    channel: z.string().min(1).max(100).optional(),
    locale: z.string().min(2).max(35).optional(),
  }),
  output: z.object({ redirect: RedirectResultSchema.nullable() }),
  http: { method: 'GET', path: '/redirect' },
  channelScoped: true,
  permissions: [],
  mcp: { exclude: true },
});

export const MAX_REDIRECT_CSV_ROWS = 1000;

export const redirectsFromCsvText = registry.define({
  name: 'redirects.from_csv_text',
  surface: 'admin',
  kind: 'action',
  title: 'Create redirects from CSV text',
  summary:
    'Reads CSV text (≤ 1 000 rows, comma or semicolon, header row) with the columns `source` and `target`, optional `status` (301 default; 410 needs an empty target) and `match` (exact default, prefix, pattern), and creates the redirects in batches of 100 as `url_redirect.bulk_create` does with `origin: import`. A target starting with `/` is a path, `http(s)://` an external URL. `dry_run` only reads the rows. Answers the unreadable lines and, per created row, its CSV line and result.',
  input: z.object({
    csv: z.string().min(1).max(500_000),
    on_conflict: z.enum(REDIRECT_BULK_CONFLICT_VALUES).optional(),
    dry_run: z.boolean().optional(),
  }),
  output: z.object({
    rows: z.number().int(),
    problems: z.array(
      z.object({
        line: z.number().int(),
        reason: z.enum(['columns', 'source', 'target', 'status', 'match', 'too_many_rows']),
      }),
    ),
    results: z.array(
      z.object({
        line: z.number().int(),
        status: z.enum(['created', 'updated', 'skipped', 'failed']),
        redirect_id: z.string().nullable(),
        error: BulkItemError.nullable(),
      }),
    ),
  }),
  permissions: ['seo:write'],
});

export const ROUTE_RESULT_TYPES = ['entity', 'redirect', 'gone', 'not_found'] as const;

export const RouteResultSchema = z.object({
  type: z.enum(ROUTE_RESULT_TYPES),
  /** 200 for an entity, the redirect's 301/302/307/308, 410 or 404. */
  status: z.number().int(),
  /** With `entity`: what to render. */
  entity: z
    .object({
      type: z.enum(['home', 'product', 'category', 'collection', 'brand', 'page']),
      id: z.string().nullable(),
      slug: z.string().nullable(),
    })
    .nullable(),
  locale: z.string().nullable(),
  /** With `entity`: the path the storefront should show (canonical form in the locale). */
  canonical_path: z.string().nullable(),
  /** With `redirect`: relative path or absolute URL. */
  location: z.string().nullable(),
  /** With `redirect`: the rule that answered; null for a canonical-form redirect. */
  redirect_id: z.string().nullable(),
});
export type RouteResult = z.infer<typeof RouteResultSchema>;

export const storefrontRouteResolve = registry.define({
  name: 'storefront_route.resolve',
  surface: 'storefront',
  kind: 'read_action',
  title: 'Resolve a storefront path',
  summary:
    "One call for a storefront catch-all route (§8.4.3, US-F21-30): the entity a path names (product, category, collection, brand, page or home) when it is visible in the channel, else the redirect for it, else 410 (gone) or 404 (not found). Forced redirects win over entities; a path in the form of another locale redirects to the locale's own path. A matched redirect counts a hit.",
  input: z.object({
    path: z.string().min(1).max(2048),
    channel: z.string().min(1).max(100).optional(),
    locale: z.string().min(2).max(35).optional(),
    /** Of `page.preview_token`: the page resolves at its path although it is not public yet. */
    preview_token: z.string().min(1).max(1024).optional(),
  }),
  output: RouteResultSchema,
  http: { method: 'GET', path: '/route' },
  channelScoped: true,
  permissions: [],
  mcp: { exclude: true },
});

export const contentRouteDebug = registry.define({
  name: 'content.route_debug',
  surface: 'admin',
  kind: 'read_action',
  title: 'Explain how a storefront URL resolves',
  summary:
    'For a full URL or a path: the redirect rules tried for it (`redirect_test`, as `url_redirect.test`) and what the storefront route resolution answers in the channel (`route`: entity, redirect, 410 or 404, with the canonical path), without counting a hit. `channel_id` is needed when the store has more than one active channel.',
  input: z.object({
    url: z.string().min(1).max(2048),
    channel_id: z.string().min(1).max(100).optional(),
    locale: z.string().min(2).max(35).optional(),
  }),
  output: z.object({
    path: z.string(),
    redirect_test: urlRedirectTest.output,
    route: RouteResultSchema,
  }),
  permissions: ['seo:read'],
  http: { method: 'POST', path: '/content/route-debug' },
});

// ---------------------------------------------------------------------------------------------
// Events (§10.1)

const SAMPLE_REDIRECT = {
  id: 'rdr_2KqX7mQ2nWc9RtYb1KzLpE',
  match_type: 'exact' as const,
  source_path: '/old-shoes',
  source_path_normalized: '/old-shoes',
  match_query: false,
  case_sensitive: false,
  channel_id: null,
  locale: null,
  apply_to_locale_variants: true,
  target_type: 'path' as const,
  target_path: '/c/shoes',
  target_url: null,
  target_entity: null,
  status_code: 301,
  preserve_query: true,
  preserve_suffix: true,
  is_forced: false,
  is_enabled: true,
  disabled_reason: null,
  priority: 100,
  origin: 'manual' as const,
  origin_entity: null,
  starts_at: null,
  expires_at: null,
  note: null,
  hit_count: 0,
  last_hit_at: null,
  version: 1,
  created_at: '2026-01-01T00:00:00.000Z',
  updated_at: '2026-01-01T00:00:00.000Z',
};

const redirectEvent = (type: string, description: string) =>
  eventRegistry.define({
    type,
    emitterModule: 'F21',
    subjectType: 'url_redirect',
    description,
    data: UrlRedirectSchema,
    sample: SAMPLE_REDIRECT,
    requiredPermission: 'seo:read',
  });
export const urlRedirectCreated = redirectEvent('url_redirect.created', 'A redirect was created.');
export const urlRedirectUpdated = redirectEvent(
  'url_redirect.updated',
  'A redirect changed (also when a chain was collapsed onto it).',
);
export const urlRedirectDeleted = redirectEvent('url_redirect.deleted', 'A redirect was deleted.');
