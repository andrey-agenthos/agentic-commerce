import { encodePublicId, type AuditFilter } from '@commerce/contracts';
import { db, eq, runCrossEnv, runInScope, schema, sql } from '@commerce/db';
import { emitOrganizationEvent } from '@commerce/events';
import { filterOf, retentionStart } from './audit-log.handlers.js';
import {
  EXPORT_LINK_TTL_HOURS,
  type AuditExportStorage,
  type AuditRetention,
  type ExportMailer,
} from './ports.js';
import { AUDIT_COLUMNS, auditWhere, presentEntry, type AuditRow } from './query.js';

const BATCH = 1000;

const CSV_COLUMNS = [
  'id',
  'occurred_at',
  'category',
  'operation',
  'action',
  'resource_type',
  'resource_id',
  'resource_display',
  'outcome',
  'error_code',
  'actor_type',
  'actor_id',
  'actor_display',
  'impersonator_user_id',
  'store_id',
  'environment_id',
  'channel_id',
  'ip',
  'user_agent',
  'request_id',
  'changes',
] as const;

/** RFC 4180 quoting; a cell that a spreadsheet would run as a formula gets a leading quote. */
export function csvCell(value: unknown): string {
  if (value === null || value === undefined) return '';
  let text = typeof value === 'string' ? value : JSON.stringify(value);
  if (/^[=+\-@\t\r]/.test(text)) text = `'${text}`;
  return /[",\n\r]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
}

export type AuditExportRunnerDeps = {
  storage: AuditExportStorage;
  mailer: ExportMailer;
  retention: AuditRetention;
  now: () => Date;
};

/**
 * The export worker of BR-F02-95: claims queued `audit_log_export` rows of any organization,
 * streams the matching entries to the object store in batches, then emails the 24 h link and
 * emits `audit_log.exported`. The API process runs it on a timer (`AuditLogModule`); a test calls
 * `runNext()` directly.
 */
export class AuditExportRunner {
  constructor(private readonly deps: AuditExportRunnerDeps) {}

  /** Processes one queued export. Returns false when the queue is empty. */
  async runNext(): Promise<boolean> {
    const claimed = await runCrossEnv('audit_export_claim', async () => {
      const result = await db.execute<{ id: string; organization_id: string }>(sql`
        update audit_log_export set status = 'running', started_at = now(), updated_at = now()
         where id = (select id from audit_log_export where status = 'queued'
                      order by created_at limit 1 for update skip locked)
        returning id, organization_id`);
      return result.rows[0];
    });
    if (!claimed) return false;
    try {
      await runInScope({ kind: 'organization', organizationId: claimed.organization_id }, () =>
        this.process(claimed.id, claimed.organization_id),
      );
    } catch (error) {
      await runInScope({ kind: 'organization', organizationId: claimed.organization_id }, () =>
        db
          .update(schema.auditLogExport)
          .set({
            status: 'failed',
            error_code: error instanceof Error ? error.name : 'ERROR',
            completed_at: this.deps.now(),
          })
          .where(eq(schema.auditLogExport.id, claimed.id)),
      );
    }
    return true;
  }

  async drain(): Promise<number> {
    let count = 0;
    while (await this.runNext()) count += 1;
    return count;
  }

  private async process(exportId: string, organizationId: string): Promise<void> {
    const { storage, mailer, now } = this.deps;
    const rows = await db
      .select()
      .from(schema.auditLogExport)
      .where(eq(schema.auditLogExport.id, exportId))
      .limit(1);
    const job = rows[0];
    if (!job) return;
    const filter: AuditFilter = filterOf(job.filter);
    const start = await retentionStart(this.deps, organizationId);
    const where = auditWhere(filter, start);
    const isCsv = job.format === 'csv';
    let total = 0;

    const chunks = async function* (): AsyncGenerator<string> {
      if (isCsv) yield `${CSV_COLUMNS.join(',')}\n`;
      let cursor: { at: Date; id: string } | undefined;
      for (;;) {
        const page = await db.execute<AuditRow>(sql`
          select ${AUDIT_COLUMNS}${job.include_changes ? sql`, e.changes` : sql``}
            from audit_log_entry e
           where ${where}
             ${cursor ? sql`and (e.occurred_at, e.id) > (${cursor.at}, ${cursor.id}::uuid)` : sql``}
           order by e.occurred_at asc, e.id asc limit ${BATCH}`);
        for (const row of page.rows) {
          const entry = presentEntry(row);
          total += 1;
          if (isCsv) {
            const flat: Record<string, unknown> = {
              ...entry,
              resource_type: entry.resource.type,
              resource_id: entry.resource.id,
              resource_display: entry.resource.display,
              actor_type: entry.actor.type,
              actor_id: entry.actor.id,
              actor_display: entry.actor.display,
              impersonator_user_id: entry.impersonation?.user_id ?? null,
            };
            yield `${CSV_COLUMNS.map((column) => csvCell(flat[column])).join(',')}\n`;
          } else {
            yield `${JSON.stringify(entry)}\n`;
          }
        }
        const last = page.rows.at(-1);
        if (page.rows.length < BATCH || !last) break;
        cursor = { at: new Date(last.occurred_at), id: last.id };
      }
    };

    const key = `audit-exports/${organizationId}/${exportId}.${job.format}`;
    await storage.put(key, chunks(), isCsv ? 'text/csv' : 'application/x-ndjson');
    const completedAt = now();
    const expiresAt = new Date(completedAt.getTime() + EXPORT_LINK_TTL_HOURS * 3_600_000);
    await db
      .update(schema.auditLogExport)
      .set({
        status: 'completed',
        row_count: total,
        storage_key: key,
        completed_at: completedAt,
        expires_at: expiresAt,
      })
      .where(eq(schema.auditLogExport.id, exportId));

    const recipients = await db
      .select({ email: schema.userAccount.email })
      .from(schema.userAccount)
      .where(eq(schema.userAccount.id, job.requested_by_user_id))
      .limit(1);
    const orgs = await db
      .select({ name: schema.organization.name, language: schema.organization.default_ui_language })
      .from(schema.organization)
      .where(eq(schema.organization.id, organizationId))
      .limit(1);
    const to = recipients[0]?.email;
    if (to !== undefined) {
      await mailer.send({
        template: 'audit_export_ready',
        to,
        locale: orgs[0]?.language ?? 'en',
        params: {
          organization_name: orgs[0]?.name ?? '',
          export_id: encodePublicId('aex', exportId),
          format: job.format,
          row_count: String(total),
          download_url: await storage.signedUrl(key, expiresAt),
          expires_at: expiresAt.toISOString(),
        },
      });
    }
    await emitOrganizationEvent({
      type: 'audit_log.exported',
      subject: { id: exportId },
      data: {
        export_id: encodePublicId('aex', exportId),
        row_count: total,
        format: job.format,
      },
      actor: { type: 'system', id: null },
    });
  }

  /** BR-F02-95: a link lives 24 h; the file goes with it. */
  async deleteExpired(): Promise<number> {
    const claimed = await runCrossEnv('audit_export_claim', async () => {
      const result = await db.execute<{ id: string; organization_id: string; storage_key: string }>(
        sql`select id, organization_id, storage_key from audit_log_export
             where status = 'completed' and storage_key is not null and expires_at < ${this.deps.now()}`,
      );
      return result.rows;
    });
    for (const row of claimed) {
      await this.deps.storage.delete(row.storage_key);
      await runInScope({ kind: 'organization', organizationId: row.organization_id }, () =>
        db
          .update(schema.auditLogExport)
          .set({ storage_key: null })
          .where(eq(schema.auditLogExport.id, row.id)),
      );
    }
    return claimed.length;
  }
}
