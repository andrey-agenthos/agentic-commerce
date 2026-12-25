// F21 §8.9, §9.5 SEO audit (slice F21.10): a run checks the store's products, pages, categories,
// collections, brands, menus, redirects and SEO settings, and keeps one current row per issue (upserted
// by fingerprint). Handlers: apps/api/src/content/seo-audit*.ts.
import { z } from 'zod';
import { listInput, listOutput } from '../list.js';
import { eventRegistry } from '../events.js';
import { registry } from './registry.js';

export const SEO_AUDIT_SEVERITY_VALUES = ['error', 'warning', 'info'] as const;
export const SEO_AUDIT_ISSUE_STATUS_VALUES = ['open', 'ignored', 'resolved'] as const;
export const SEO_AUDIT_RUN_STATUS_VALUES = [
  'queued',
  'running',
  'completed',
  'failed',
  'canceled',
] as const;
export const SEO_AUDIT_ENTITY_TYPE_VALUES = [
  'product',
  'product_variant',
  'category',
  'collection',
  'brand',
  'page',
  'menu_item',
  'url_redirect',
  'asset',
  'seo_settings',
] as const;
/** The §8.9.2 checks a run makes. */
export const SEO_AUDIT_CODES = [
  'MISSING_SEO_TITLE',
  'MISSING_META_DESCRIPTION',
  'TITLE_TOO_LONG',
  'TITLE_TOO_SHORT',
  'DESCRIPTION_TOO_LONG',
  'DESCRIPTION_TOO_SHORT',
  'DUPLICATE_TITLE',
  'DUPLICATE_DESCRIPTION',
  'THIN_CONTENT',
  'BROKEN_INTERNAL_LINK',
  'LINK_TO_UNPUBLISHED',
  'REFERENCE_TO_UNPUBLISHED',
  'MENU_ITEM_UNPUBLISHED_TARGET',
  'NOINDEX_IN_MENU',
  'MISSING_ALT_TEXT',
  'MISSING_TRANSLATION',
  'OUTDATED_TRANSLATION',
  'CANONICAL_INVALID',
  'OG_IMAGE_TOO_SMALL',
  'EXTERNAL_VIDEO_UNAVAILABLE',
  'ROBOTS_BLOCKS_SITEMAP_URLS',
  'CONTENT_H1_PRESENT',
  'SLUG_TOO_LONG',
  'REDIRECT_TARGET_NOT_FOUND',
  'REDIRECT_UNUSED',
  'MISSING_ORGANIZATION_DATA',
] as const;
export type SeoAuditCode = (typeof SEO_AUDIT_CODES)[number];
export const MAX_SEO_AUDIT_IGNORE = 500;

const Limit = (max: number) => z.number().int().min(0).max(max).optional();
/** §8.9.1 `audit_config`: what is left out keeps its default. */
export const SeoAuditConfigSchema = z.object({
  /** The nightly run, at a time of day in the store's timezone (default: on, 03:00). */
  schedule: z
    .object({
      enabled: z.boolean().optional(),
      time: z
        .string()
        .regex(/^([01]\d|2[0-3]):[0-5]\d$/)
        .optional(),
    })
    .optional(),
  thresholds: z
    .object({
      title_max: Limit(500),
      title_min: Limit(500),
      description_max: Limit(1000),
      description_min: Limit(1000),
      thin_content_words: z
        .partialRecord(z.enum(['product', 'category', 'collection', 'brand', 'page']), Limit(5000))
        .optional(),
      slug_max: Limit(255),
      og_image_min_width: Limit(10_000),
      og_image_min_height: Limit(10_000),
    })
    .optional(),
  disabled_checks: z.array(z.enum(SEO_AUDIT_CODES)).max(SEO_AUDIT_CODES.length).optional(),
});
export type SeoAuditConfig = z.infer<typeof SeoAuditConfigSchema>;

export const SeoAuditSummarySchema = z.object({
  error: z.number().int(),
  warning: z.number().int(),
  info: z.number().int(),
  by_code: z.record(z.string(), z.number().int()),
  new: z.number().int(),
  resolved: z.number().int(),
  entities_checked: z.number().int(),
  /** 0–100 (§8.9.3). */
  score: z.number().int(),
});

/** §5.10 `scope`: what a run looks at; a list that is left out means all. */
export const SeoAuditScopeSchema = z.object({
  entity_types: z
    .array(z.enum(SEO_AUDIT_ENTITY_TYPE_VALUES))
    .min(1)
    .max(SEO_AUDIT_ENTITY_TYPE_VALUES.length)
    .optional(),
  checks: z.array(z.enum(SEO_AUDIT_CODES)).min(1).max(SEO_AUDIT_CODES.length).optional(),
  /** Channel ids and languages; issues that belong to none of them are always looked at. */
  channels: z.array(z.string().min(1).max(100)).min(1).max(100).optional(),
  locales: z.array(z.string().min(2).max(35)).min(1).max(100).optional(),
});
export type SeoAuditScope = z.infer<typeof SeoAuditScopeSchema>;

export const SeoAuditRunSchema = z.object({
  id: z.string(),
  /** Null for a run of the whole store. */
  scope: SeoAuditScopeSchema.nullable(),
  trigger: z.enum(['schedule', 'manual', 'api']),
  status: z.enum(SEO_AUDIT_RUN_STATUS_VALUES),
  summary: SeoAuditSummarySchema.nullable(),
  started_at: z.iso.datetime().nullable(),
  finished_at: z.iso.datetime().nullable(),
  created_at: z.iso.datetime(),
  error_message: z.string().nullable(),
});
export type SeoAuditRun = z.infer<typeof SeoAuditRunSchema>;

export const SeoAuditIssueSchema = z.object({
  id: z.string(),
  code: z.enum(SEO_AUDIT_CODES),
  severity: z.enum(SEO_AUDIT_SEVERITY_VALUES),
  entity: z.object({
    type: z.enum(SEO_AUDIT_ENTITY_TYPE_VALUES),
    id: z.string(),
    label: z.string(),
  }),
  channel_id: z.string().nullable(),
  locale: z.string().nullable(),
  details: z.record(z.string(), z.unknown()),
  status: z.enum(SEO_AUDIT_ISSUE_STATUS_VALUES),
  ignored_reason: z.string().nullable(),
  first_seen_at: z.iso.datetime(),
  last_seen_at: z.iso.datetime(),
  resolved_at: z.iso.datetime().nullable(),
});
export type SeoAuditIssue = z.infer<typeof SeoAuditIssueSchema>;

export const seoAuditRunOp = registry.define({
  name: 'seo_audit.run',
  surface: 'admin',
  kind: 'action',
  title: 'Run the SEO audit',
  summary:
    'Checks the store now and answers the finished run: published products, pages, categories, collections and brands (titles, descriptions, slugs, duplicates, thin content, H1 blocks, alt texts, translations per language, links and attribute references to missing or unpublished items, addresses that open nothing), menus, redirects (chains, unused for a year), canonical URLs, sharing images, robots.txt rules per channel and the organization data. Issues found again keep their status; ignored ones re-open when their details change; issues not found any more are resolved. `scope` limits the run to some entity types, checks, channels or languages; issues outside it stay as they are. CONFLICT while another run is running. A run also happens every night (`seo_settings.audit_config`).',
  input: z.object({ scope: SeoAuditScopeSchema.optional() }),
  output: SeoAuditRunSchema,
  permissions: ['seo:write'],
  http: { method: 'POST', path: '/seo-audit/run' },
});

export const seoAuditRuns = registry.define({
  name: 'seo_audit.runs',
  surface: 'admin',
  kind: 'read_action',
  title: 'List SEO audit runs',
  summary: 'The latest audit runs, newest first (the last 30 are kept).',
  input: z.object({ first: z.coerce.number().int().min(1).max(30).optional() }),
  output: z.object({ items: z.array(SeoAuditRunSchema) }),
  permissions: ['seo:read'],
  http: { method: 'GET', path: '/seo-audit/runs' },
});

export const seoAuditIssues = registry.define({
  name: 'seo_audit.issues',
  surface: 'admin',
  kind: 'list',
  title: 'List SEO audit issues',
  summary:
    'The current audit issues. Filter by code, severity, status, entity_type, channel_id, locale (eq, in); open issues by default sort by severity then code. `search` matches the entity label and `entity` keeps the issues of one item (`pag_…`, `prd_…`). `group_by: code` answers `groups` (how many issues each check has, with the same filter and search) and no items.',
  input: listInput().extend({
    group_by: z.enum(['code']).optional(),
    /** The issues of one item, by its id. */
    entity: z.string().min(1).max(100).optional(),
  }),
  output: listOutput(SeoAuditIssueSchema).extend({
    groups: z
      .array(
        z.object({
          code: z.enum(SEO_AUDIT_CODES),
          severity: z.enum(SEO_AUDIT_SEVERITY_VALUES),
          count: z.number().int(),
        }),
      )
      .optional(),
  }),
  permissions: ['seo:read'],
  http: { method: 'GET', path: '/seo-audit/issues' },
});

/** The most issues one export holds. */
export const MAX_SEO_AUDIT_EXPORT = 10_000;

export const seoAuditExport = registry.define({
  name: 'seo_audit.export',
  surface: 'admin',
  kind: 'read_action',
  title: 'Export SEO audit issues',
  summary:
    'The issues as CSV, with the filter and search of seo_audit.issues (open ones by default), errors first; at most 10 000 rows.',
  input: listInput().pick({ filter: true, search: true }),
  output: z.object({
    filename: z.string(),
    content_type: z.literal('text/csv'),
    rows: z.number().int(),
    content: z.string(),
  }),
  permissions: ['seo:read', 'exports:run'],
  http: { method: 'GET', path: '/seo-audit/export' },
});

export const seoAuditCompleted = eventRegistry.define({
  type: 'seo.audit_completed',
  emitterModule: 'F21',
  subjectType: 'seo_audit_run',
  description: 'An SEO audit run finished, by hand or by the nightly schedule.',
  data: z.object({
    run_id: z.string(),
    trigger: SeoAuditRunSchema.shape.trigger,
    summary: SeoAuditSummarySchema,
  }),
  sample: {
    run_id: 'sar_01JY8Z6K3M5N7P9Q1R3S5T7V9W',
    trigger: 'schedule',
    summary: {
      error: 1,
      warning: 4,
      info: 12,
      by_code: { BROKEN_INTERNAL_LINK: 1 },
      new: 2,
      resolved: 1,
      entities_checked: 240,
      score: 98,
    },
  },
  requiredPermission: 'seo:read',
});

const IgnoreInput = z.object({
  issue_ids: z.array(z.string().min(1).max(100)).min(1).max(MAX_SEO_AUDIT_IGNORE),
  reason: z.string().trim().min(1).max(500).optional(),
});

export const seoAuditIgnore = registry.define({
  name: 'seo_audit.ignore',
  surface: 'admin',
  kind: 'action',
  title: 'Ignore SEO audit issues',
  summary:
    'Marks open issues as ignored with an optional reason; they stay ignored while re-detected with the same details (AC-F21-27).',
  input: IgnoreInput,
  output: z.object({ count: z.number().int() }),
  permissions: ['seo:write'],
});

export const seoAuditUnignore = registry.define({
  name: 'seo_audit.unignore',
  surface: 'admin',
  kind: 'action',
  title: 'Re-open ignored SEO audit issues',
  summary: 'Turns ignored issues back to open.',
  input: IgnoreInput.pick({ issue_ids: true }),
  output: z.object({ count: z.number().int() }),
  permissions: ['seo:write'],
});

/** The issue codes `seo.fix_issues` can fix by writing an SEO title or description. */
export const SEO_FIXABLE_CODES = [
  'MISSING_SEO_TITLE',
  'TITLE_TOO_LONG',
  'TITLE_TOO_SHORT',
  'MISSING_META_DESCRIPTION',
  'DESCRIPTION_TOO_LONG',
  'DESCRIPTION_TOO_SHORT',
] as const satisfies readonly (typeof SEO_AUDIT_CODES)[number][];
export const MAX_SEO_FIXES = 50;

export const seoFixIssues = registry.define({
  name: 'seo.fix_issues',
  surface: 'admin',
  kind: 'action',
  title: 'Fix SEO title and description issues',
  summary:
    "Without `apply`: the open title and description issues of the last audit (products, pages, categories, collections, brands), each with the field to write, its current value and the length limits, for the agent to write new text. With `apply: true` and `fixes`: checks each text against the limits and writes it through the entity's own update operation, which needs products:write, pages:write, categories:write, collections:write or brands:write for that entity. Run `seo_audit.run` again to close the issues.",
  input: z.object({
    codes: z.array(z.enum(SEO_FIXABLE_CODES)).min(1).max(SEO_FIXABLE_CODES.length).optional(),
    limit: z.number().int().min(1).max(MAX_SEO_FIXES).default(20),
    apply: z.boolean().default(false),
    fixes: z
      .array(
        z.object({
          issue_id: z.string().min(1).max(100),
          value: z.string().trim().min(1).max(300),
        }),
      )
      .min(1)
      .max(MAX_SEO_FIXES)
      .optional(),
  }),
  output: z.object({
    proposals: z.array(
      z.object({
        issue_id: z.string(),
        code: z.enum(SEO_FIXABLE_CODES),
        entity: SeoAuditIssueSchema.shape.entity,
        field: z.enum(['seo_title', 'seo_description']),
        current: z.string().nullable(),
        min: z.number().int(),
        max: z.number().int(),
      }),
    ),
    results: z.array(
      z.object({
        issue_id: z.string(),
        status: z.enum(['applied', 'invalid', 'skipped', 'failed']),
        error: z
          .object({ code: z.string(), field: z.string().nullable(), message: z.string() })
          .nullable(),
      }),
    ),
  }),
  permissions: ['seo:read'],
  http: { method: 'POST', path: '/seo/fix-issues' },
});
