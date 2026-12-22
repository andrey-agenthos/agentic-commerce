// F21 §8.9, §9.5 SEO audit (slice F21.10, MVP part): a run checks the store's pages, categories,
// collections, brands, redirects and SEO settings, and keeps one current row per issue (upserted
// by fingerprint). Handlers: apps/api/src/content/seo-audit*.ts.
import { z } from 'zod';
import { listInput, listOutput } from '../list.js';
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
/** The §8.9.2 checks this slice runs. */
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
  'CONTENT_H1_PRESENT',
  'SLUG_TOO_LONG',
  'REDIRECT_TARGET_NOT_FOUND',
  'REDIRECT_UNUSED',
  'MISSING_ORGANIZATION_DATA',
] as const;
export type SeoAuditCode = (typeof SEO_AUDIT_CODES)[number];
export const MAX_SEO_AUDIT_IGNORE = 500;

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

export const SeoAuditRunSchema = z.object({
  id: z.string(),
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
    'Checks the store now and answers the finished run: pages, categories, collections and brands (titles, descriptions, slugs, duplicates; pages also thin content, H1 blocks and broken entity links), redirects (chains, unused for a year) and the organization data of the SEO settings. Issues found again keep their status; ignored ones re-open when their details change; issues not found any more are resolved. CONFLICT while another run is running. Products and the per-channel and per-locale checks come later.',
  input: z.object({}),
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
    'The current audit issues. Filter by code, severity, status, entity_type (eq, in); open issues by default sort by severity then code. `search` matches the entity label.',
  input: listInput(),
  output: listOutput(SeoAuditIssueSchema),
  permissions: ['seo:read'],
  http: { method: 'GET', path: '/seo-audit/issues' },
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
