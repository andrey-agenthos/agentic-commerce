/**
 * The audit write path of F02 §8.12. F02.10 implements it (`audit_log_entry`, diff builder, hash
 * chain, same transaction as the mutation); until then handlers call this port and the default
 * writer drops the entry (91 rule 3). The contract: `write` runs inside the caller's transaction,
 * so a failed write rolls the mutation back (E21).
 */
export const AUDIT_WRITER = Symbol('AUDIT_WRITER');

export type AuditResource = {
  /** `organization`, `role`, `organization_member`, … */
  type: string;
  /** Raw UUID. */
  id: string;
  display?: string;
};

export type AuditEntry = {
  /** The operation name, e.g. `organization.create`. */
  operation: string;
  action: 'create' | 'update' | 'delete' | 'execute';
  category?: 'mutation' | 'access' | 'auth' | 'support';
  outcome?: 'success' | 'denied';
  organizationId: string;
  resource: AuditResource;
  actor: { type: string; id: string | null };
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

/** Stands in until F02.10. */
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
