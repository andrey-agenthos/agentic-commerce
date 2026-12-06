import { sql } from 'drizzle-orm';
import { boolean, check, index, integer, jsonb, pgTable, text, uuid } from 'drizzle-orm/pg-core';
import { organizationId, standardColumns, tenantIsolation, timestamptz } from '../columns.js';
import { userAccount } from './identity.js';
import { organization } from './tenancy.js';

// F02 §9.9 / BR-F02-95, slice F02.11. One row per `audit_log.export` request; the export worker
// claims queued rows, writes the file to object storage and emails the signed link.

export const AUDIT_EXPORT_FORMATS = ['csv', 'jsonl'] as const;
export const AUDIT_EXPORT_STATUSES = ['queued', 'running', 'completed', 'failed'] as const;
export type AuditExportStatus = (typeof AUDIT_EXPORT_STATUSES)[number];

const std = standardColumns();

export const auditLogExport = pgTable(
  'audit_log_export',
  {
    id: std.id,
    created_at: std.created_at,
    updated_at: std.updated_at,
    version: std.version,
    organization_id: organizationId().references(() => organization.id, { onDelete: 'cascade' }),
    requested_by_user_id: uuid('requested_by_user_id')
      .notNull()
      .references(() => userAccount.id),
    format: text('format', { enum: AUDIT_EXPORT_FORMATS }).notNull(),
    include_changes: boolean('include_changes').notNull().default(true),
    /** The list filter as requested (the flat input of `audit_log.list`). */
    filter: jsonb('filter').$type<Record<string, unknown>>().notNull().default({}),
    status: text('status', { enum: AUDIT_EXPORT_STATUSES }).notNull().default('queued'),
    row_count: integer('row_count'),
    storage_key: text('storage_key'),
    error_code: text('error_code'),
    started_at: timestamptz('started_at'),
    completed_at: timestamptz('completed_at'),
    /** The download link is valid 24 h after completion (BR-F02-95); the file is deleted then. */
    expires_at: timestamptz('expires_at'),
  },
  (t) => [
    tenantIsolation('organization'),
    check(
      'audit_log_export_status_enum',
      sql`${t.status} in ('queued','running','completed','failed')`,
    ),
    check('audit_log_export_format_enum', sql`${t.format} in ('csv','jsonl')`),
    index('ix_audit_export_queue')
      .on(t.created_at)
      .where(sql`${t.status} = 'queued'`),
    index('ix_audit_export_org').on(t.organization_id, sql`${t.created_at} desc`),
  ],
);
