import type { schema } from '@commerce/db';
import type { AuditSchema } from './diff.js';

/**
 * The audit write path of F02 §8.12. `DatabaseAuditWriter` (F02.10) implements it: diff builder,
 * hash chain, `audit_log_entry`. The contract: `write` runs inside the caller's transaction, so a
 * failed write rolls the mutation back (E21). `NoopAuditWriter` is for tests that do not care.
 */
export const AUDIT_WRITER = Symbol('AUDIT_WRITER');

export type AuditResource = {
  /** `organization`, `role`, `organization_member`, … */
  type: string;
  /** Raw UUID. */
  id: string;
  display?: string;
  /** The resource this one belongs to, e.g. the product of a variant. */
  parent?: { type: string; id: string };
  /** The channel of the affected resource (filter, F02 §8.3). */
  channelId?: string | null;
};

export type AuditEntry = {
  /** The operation name, e.g. `organization.create`. */
  operation: string;
  action: 'create' | 'update' | 'delete' | 'execute' | 'export';
  category?: schema.AuditCategory;
  outcome?: 'success' | 'failure' | 'denied';
  errorCode?: string;
  organizationId: string;
  /** The tenancy of the entry; an environment entry names its store too. Null/absent for organization-level entries. */
  storeId?: string | null;
  environmentId?: string | null;
  /** Extra facts: `{ bulk_operation_id, import_job_id, reason, items_count }`. */
  context?: Record<string, unknown>;
  resource: AuditResource;
  actor: { type: string; id: string | null; display?: string | null };
  /** F01 support impersonation (BR-F02-90, AC-F02-33). */
  impersonation?: { userId: string; supportAccessGrantId?: string | null } | null;
  sessionId?: string | null;
  apiKeyId?: string | null;
  /** Names the diff schema of the resource type (ignored, secret and typed fields); the default one when unknown. */
  schema?: AuditSchema;
  /** Resource state before and after, as column maps; F02.10 builds the diff from them. */
  before?: Record<string, unknown> | null;
  after?: Record<string, unknown> | null;
  requestId: string;
  ip?: string | null;
  userAgent?: string | null;
  via?: Record<string, unknown> | undefined;
};

export type AuditWriter = {
  write(entry: AuditEntry): Promise<void>;
};

/** Drops entries; a test double. */
export class NoopAuditWriter implements AuditWriter {
  write(): Promise<void> {
    return Promise.resolve();
  }
}

/** Keeps the entries it is given, for tests. */
export class RecordingAuditWriter implements AuditWriter {
  readonly entries: AuditEntry[] = [];
  write(entry: AuditEntry): Promise<void> {
    this.entries.push(entry);
    return Promise.resolve();
  }
}
