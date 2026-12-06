// F02 §9.9 audit log (slice F02.11). Handlers: apps/api/src/audit-log.
import { z } from 'zod';
import { listInput, listOutput } from '../list.js';
import { registry } from './registry.js';

export const AUDIT_CATEGORIES = [
  'mutation',
  'sensitive_read',
  'auth',
  'access',
  'system',
  'support',
] as const;
export const AUDIT_OUTCOMES = ['success', 'failure', 'denied'] as const;

/** Arrays arrive as JSON arrays in a body and as comma-separated text in a query string. */
const csv = z.preprocess(
  (value) => (typeof value === 'string' ? value.split(',').filter(Boolean) : value),
  z.array(z.string().min(1).max(200)).max(50),
);
const flag = z
  .union([z.boolean(), z.enum(['true', 'false'])])
  .transform((value) => value === true || value === 'true');

/** The filters of F02 §9.9, flat (the generic `filter` predicate of other lists is not used here). */
export const AuditFilterShape = {
  /** Inclusive start / exclusive end of `occurred_at`. */
  from: z.iso.datetime().optional(),
  to: z.iso.datetime().optional(),
  store_ids: csv.optional(),
  environment_ids: csv.optional(),
  /** `true` keeps only organization-level entries (no environment). */
  organization_level_only: flag.optional(),
  environment_types: csv.optional(),
  actor_types: csv.optional(),
  actor_ids: csv.optional(),
  api_key_ids: csv.optional(),
  app_ids: csv.optional(),
  mcp_session_ids: csv.optional(),
  /** Exact names, or a prefix ending in a dot (`order.`). */
  operations: csv.optional(),
  resource_type: z.string().min(1).max(100).optional(),
  resource_id: z.string().min(1).max(100).optional(),
  categories: csv.optional(),
  outcomes: csv.optional(),
  channel_ids: csv.optional(),
  ip: z.string().min(1).max(64).optional(),
  impersonated_only: flag.optional(),
  support_access_grant_id: z.string().min(1).max(100).optional(),
};
export const AuditFilterSchema = z.object(AuditFilterShape);
export type AuditFilter = z.infer<typeof AuditFilterSchema>;

const RefSchema = z.object({
  type: z.string(),
  id: z.string().nullable(),
  display: z.string().nullable(),
});

export const AuditEntrySchema = z.object({
  id: z.string(),
  occurred_at: z.iso.datetime(),
  organization_id: z.string(),
  store_id: z.string().nullable(),
  environment_id: z.string().nullable(),
  category: z.enum(AUDIT_CATEGORIES),
  operation: z.string(),
  action: z.string(),
  resource: RefSchema,
  parent_resource: z.object({ type: z.string(), id: z.string().nullable() }).nullable(),
  outcome: z.enum(AUDIT_OUTCOMES),
  error_code: z.string().nullable(),
  actor: RefSchema,
  via: z.object({
    session_id: z.string().nullable(),
    api_key_id: z.string().nullable(),
    app_id: z.string().nullable(),
    mcp_session_id: z.string().nullable(),
  }),
  impersonation: z
    .object({ user_id: z.string(), support_access_grant_id: z.string().nullable() })
    .nullable(),
  channel_id: z.string().nullable(),
  ip: z.string().nullable(),
  user_agent: z.string().nullable(),
  geo_country: z.string().nullable(),
  request_id: z.string().nullable(),
  /** Absent in list pages (fetch `audit_log.get`); present for one entry and for resource history. */
  changes: z.record(z.string(), z.unknown()).nullable(),
  context: z.record(z.string(), z.unknown()),
});
export type AuditEntry = z.infer<typeof AuditEntrySchema>;

export const auditLogList = registry.define({
  name: 'audit_log.list',
  surface: 'org',
  kind: 'list',
  title: 'List audit log entries',
  summary:
    'Audit entries of the organization, newest first, with the filters of the audit log screen. A range older than the plan retention is INVALID.',
  input: listInput(AuditFilterShape),
  output: listOutput(AuditEntrySchema),
  permissions: ['org.audit_log:read'],
  http: { method: 'GET', path: '/audit-log' },
});

export const auditLogGet = registry.define({
  name: 'audit_log.get',
  surface: 'org',
  kind: 'get',
  title: 'Get an audit log entry',
  summary: 'One audit entry with its full changes.',
  input: z.object({ id: z.string() }),
  output: AuditEntrySchema,
  permissions: ['org.audit_log:read'],
  http: { method: 'GET', path: '/audit-log/{id}' },
});

export const auditLogListForResource = registry.define({
  name: 'audit_log.list_for_resource',
  surface: 'org',
  kind: 'list',
  title: 'List the history of a resource',
  summary:
    'Audit entries of one resource of an environment, for its History tab. Needs the read permission of the resource; cost fields are redacted without products:read_cost.',
  input: listInput({
    environment_id: z.string(),
    resource_type: z.string().min(1).max(100),
    resource_id: z.string().min(1).max(100),
  }),
  output: listOutput(AuditEntrySchema),
  // Every member may ask; the handler checks the resource's own read permission in the environment.
  permissions: ['dashboard:read'],
  http: { method: 'GET', path: '/audit-log/resource-history' },
});

export const AuditExportSchema = z.object({
  export_id: z.string(),
  status: z.enum(['queued', 'running', 'completed', 'failed']),
  format: z.enum(['csv', 'jsonl']),
  row_count: z.number().int().nullable(),
  download_url: z.string().nullable(),
  expires_at: z.iso.datetime().nullable(),
  created_at: z.iso.datetime(),
});
export type AuditExport = z.infer<typeof AuditExportSchema>;

export const auditLogExport = registry.define({
  name: 'audit_log.export',
  surface: 'org',
  kind: 'action',
  title: 'Export the audit log',
  summary:
    'Starts an asynchronous CSV or JSONL export of the entries matching the filters (at most 1 000 000 rows). The download link is emailed when it is ready.',
  input: z.object({
    ...AuditFilterShape,
    format: z.enum(['csv', 'jsonl']),
    include_changes: z.boolean().default(true),
  }),
  output: AuditExportSchema,
  permissions: ['org.audit_log:export'],
  externalEffects: true,
  http: { method: 'POST', path: '/audit-log/export', success: 202 },
});

export const auditLogExportGet = registry.define({
  name: 'audit_log.export_get',
  surface: 'org',
  kind: 'get',
  title: 'Get an audit export',
  summary: 'Status of an export and, once complete, its signed download link (valid 24 h).',
  input: z.object({ export_id: z.string() }),
  output: AuditExportSchema,
  permissions: ['org.audit_log:export'],
  http: { method: 'GET', path: '/audit-log/export/{export_id}' },
});

export const auditLogVerifyIntegrity = registry.define({
  name: 'audit_log.verify_integrity',
  surface: 'org',
  kind: 'read_action',
  title: 'Verify audit log integrity',
  summary: 'Checks the hash chain of one month (YYYY-MM) and names the first broken entry.',
  input: z.object({ month: z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/) }),
  output: z.object({
    ok: z.boolean(),
    month: z.string(),
    chains: z.number().int(),
    first_bad_id: z.string().nullable(),
  }),
  permissions: ['org.audit_log:read'],
  http: { method: 'POST', path: '/audit-log/verify-integrity' },
});
