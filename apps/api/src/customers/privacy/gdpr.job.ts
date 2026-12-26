import { createHash } from 'node:crypto';
import { ApiError } from '@commerce/contracts';
import { and, db, eq, inArray, ne, or, runCrossEnv, runInScope, schema, sql } from '@commerce/db';
import { emit, environmentOf, writeAudit } from '../../attributes/support.js';
import type { OperationContext, OperationHandlers } from '../../gateway/handlers.js';
import { systemOperationContext, type Tenancy } from '../../gateway/system-context.js';
import type { ServerMessages } from '../../i18n/server-messages.js';
import { loadAccountSettings } from '../account-settings.js';
import { DAY_MS, gdr } from '../deletion.js';
import { recordTimeline } from '../lookup.js';
import type { CustomerDependencies } from '../ports.js';
import { cus } from '../present.js';
import { exportBundle, recordCount, type ExportedSection } from './bundle.js';
import { deleteExportFile, signExportFile, storeExportFile } from './export-file.js';
import { subjectOf, updateRequest, type RequestRow } from './requests.js';

// F14 §7.4, §8.16, §8.17 (slice F14.10): runs the data requests. The worker schedules
// `customers.privacy` every minute; the API processes it.

export const PRIVACY_JOB = 'customers.privacy';
const MAX_ATTEMPTS = 5;
/** E16: open orders hold an erasure back for at most this long after it was due. */
const MAX_ORDER_WAIT_DAYS = 90;
/** An export file that is not ready to download by then (scanning, storage) fails the request. */
const FILE_WAIT_MS = 60 * 60_000;
const BATCH = 500;

type SectionProgress = schema.GdprSectionProgress;

const due = (now: string) => sql`(
  g.status in ('pending', 'processing')
  or (g.status = 'scheduled' and g.scheduled_for <= ${now}::timestamptz)
  or (g.export_asset_id is not null and g.export_expires_at <= ${now}::timestamptz))`;

/** Never the message of a failed query: it may carry the values of the person. */
const describe = (error: unknown) =>
  error instanceof ApiError ? (error.items[0]?.code ?? 'INTERNAL') : (error as Error).name;

export function privacyJob(
  deps: CustomerDependencies,
  handlers: OperationHandlers,
  messages?: ServerMessages,
) {
  const lock = async (id: string): Promise<RequestRow | undefined> => {
    const [row] = await db
      .select()
      .from(schema.gdprRequest)
      .where(eq(schema.gdprRequest.id, id))
      .for('update', { skipLocked: true });
    return row;
  };

  async function openOrders(row: RequestRow): Promise<number> {
    const subject = await subjectOf(row);
    let open = 0;
    for (const section of deps.personalData) open += (await section.openOrders?.(subject)) ?? 0;
    return open;
  }

  /** Takes a due request; undefined when it still waits for open orders or is not to run. */
  async function claim(
    id: string,
    now: Date,
    context: OperationContext,
  ): Promise<RequestRow | undefined> {
    const row = await lock(id);
    if (!row) return undefined;
    if (row.status === 'processing') return row;
    if (row.status !== 'pending' && row.status !== 'scheduled') return undefined;
    if (row.type === 'erasure' && row.options.force !== true && row.scheduled_for !== null) {
      const waitUntil = row.scheduled_for.getTime() + MAX_ORDER_WAIT_DAYS * DAY_MS;
      if (now.getTime() < waitUntil && (await openOrders(row)) > 0) return undefined;
    }
    return updateRequest(row, { status: 'processing', started_at: now }, context);
  }

  const fail = (row: Pick<RequestRow, 'id'>, reason: string, context: OperationContext) =>
    updateRequest(row, { status: 'failed', failure_reason: reason }, context);

  /** Records a failed section; after the fifth failure the request fails with it (§7.4). */
  async function sectionFailed(
    row: RequestRow,
    done: SectionProgress[],
    section: { section: string; module: string },
    error: unknown,
    context: OperationContext,
  ): Promise<void> {
    console.error(`${PRIVACY_JOB}: ${gdr(row.id)} ${section.section}: ${describe(error)}`);
    const before = row.sections.find((entry) => entry.section === section.section);
    const attempts = (before?.status === 'failed' ? before.attempts : 0) + 1;
    const sections: SectionProgress[] = [
      ...done,
      {
        section: section.section,
        module: section.module,
        status: 'failed',
        attempts,
        records: 0,
        retained: 0,
        retained_reason: null,
      },
    ];
    await updateRequest(
      row,
      attempts >= MAX_ATTEMPTS
        ? { sections, status: 'failed', failure_reason: `section:${section.section}` }
        : { sections },
      context,
    );
  }

  // -------------------------------------------------------------------------------------------
  // Export

  async function buildExport(row: RequestRow, now: Date, context: OperationContext) {
    const subject = await subjectOf(row);
    const exported: ExportedSection[] = [];
    const progress: SectionProgress[] = [];
    for (const section of deps.personalData) {
      try {
        const files = await db.transaction(() => section.export(subject));
        exported.push({ section, files });
        progress.push({
          section: section.section,
          module: section.module,
          status: 'completed',
          attempts: 1,
          records: recordCount(files),
          retained: 0,
          retained_reason: null,
        });
      } catch (error) {
        await sectionFailed(row, progress, section, error, context);
        return undefined;
      }
    }
    const [customer] =
      row.customer_id === null
        ? []
        : await db
            .select({ locale: schema.customer.locale })
            .from(schema.customer)
            .where(eq(schema.customer.id, row.customer_id));
    try {
      const bytes = await exportBundle({
        requestId: gdr(row.id),
        environmentId: environmentOf(context).id,
        generatedAt: now,
        locale: customer?.locale ?? null,
        sections: exported,
        messages,
      });
      return await db.transaction(async () => {
        const assetId = await storeExportFile(handlers, context, row, bytes);
        return updateRequest(row, { sections: progress, export_asset_id: assetId }, context);
      });
    } catch (error) {
      // Too large for F09, or the storage refused it: staff retry it (§12.5).
      console.error(`${PRIVACY_JOB}: ${gdr(row.id)} file: ${describe(error)}`);
      await fail(row, 'file_not_stored', context);
      return undefined;
    }
  }

  async function runExport(claimed: RequestRow, now: Date, context: OperationContext) {
    const row =
      claimed.export_asset_id === null ? await buildExport(claimed, now, context) : claimed;
    if (!row?.export_asset_id) return;
    const assetId = row.export_asset_id;
    const { gdpr_export_link_ttl_days: days } = await loadAccountSettings(
      environmentOf(context).id,
    );
    const ttl = (days * DAY_MS) / 1000;
    let link: { url: string; expires_at: string };
    try {
      link = await db.transaction(() => signExportFile(handlers, context, assetId, ttl, now));
    } catch (error) {
      if (!(error instanceof ApiError) || error.items[0]?.code !== 'ASSET_NOT_DELIVERABLE') {
        throw error;
      }
      // F09 is still scanning the file; the next run asks again.
      if (now.getTime() - (row.started_at ?? now).getTime() > FILE_WAIT_MS) {
        await deleteExportFile(handlers, context, row);
        await fail(row, 'file_not_ready', context);
      }
      return;
    }
    await db.transaction(async () => {
      await updateRequest(
        row,
        {
          status: 'completed',
          completed_at: now,
          export_expires_at: new Date(now.getTime() + days * DAY_MS),
        },
        context,
      );
      if (row.customer_id === null) return;
      await recordTimeline(
        environmentOf(context).id,
        row.customer_id,
        'gdpr_export_completed',
        context,
        { data: { request_id: gdr(row.id) } },
      );
      await emit(context, 'customer.gdpr_export_completed', row.customer_id, {
        customer_id: cus(row.customer_id),
        request_id: gdr(row.id),
        download_url: link.url,
        expires_at: link.expires_at,
      });
    });
  }

  // -------------------------------------------------------------------------------------------
  // Erasure

  async function runErasure(row: RequestRow, now: Date, context: OperationContext) {
    const subject = await subjectOf(row);
    const done = row.sections.filter((entry) => entry.status === 'completed');
    let current = row;
    // In order, stopping at a failure: a later section may remove what an earlier one looks for.
    for (const section of deps.personalData) {
      if (done.some((entry) => entry.section === section.section)) continue;
      try {
        current = await db.transaction(async () => {
          const result = await section.erase(subject, {
            context,
            audit: deps.audit,
            now,
            eraseReviewContent: row.options.erase_review_content === true,
          });
          done.push({
            section: section.section,
            module: section.module,
            status: 'completed',
            attempts: 1,
            records: result.records,
            retained: result.retained?.records ?? 0,
            retained_reason: result.retained?.reason ?? null,
          });
          return updateRequest(row, { sections: done }, context);
        });
      } catch (error) {
        const completed = done.filter((entry) => entry.section !== section.section);
        await sectionFailed(row, completed, section, error, context);
        return;
      }
    }
    try {
      await db.transaction(() => finishErasure(current, now, context));
    } catch (error) {
      console.error(`${PRIVACY_JOB}: ${gdr(row.id)} finish: ${describe(error)}`);
      await fail(row, 'not_finished', context);
    }
  }

  async function finishErasure(row: RequestRow, now: Date, context: OperationContext) {
    const email = row.subject_email;
    // Every request about the person: exports lose their file, open ones end (E17).
    const others = await db
      .select()
      .from(schema.gdprRequest)
      .where(
        and(
          ne(schema.gdprRequest.id, row.id),
          or(
            row.customer_id === null
              ? sql`false`
              : eq(schema.gdprRequest.customer_id, row.customer_id),
            email === null
              ? sql`false`
              : sql`(${schema.gdprRequest.customer_id} is null and ${schema.gdprRequest.subject_email} = ${email}::citext)`,
          ),
        ),
      );
    for (const other of others) await deleteExportFile(handlers, context, other);
    const hash =
      email === null ? null : createHash('sha256').update(email.toLowerCase()).digest('hex');
    if (others.length > 0) {
      await db
        .update(schema.gdprRequest)
        .set({
          subject_email: null,
          subject_email_hash: hash,
          status: sql`case when ${schema.gdprRequest.status} in ('pending', 'scheduled', 'processing')
            then 'cancelled' else ${schema.gdprRequest.status} end`,
        })
        .where(
          inArray(
            schema.gdprRequest.id,
            others.map((other) => other.id),
          ),
        );
    }
    await updateRequest(
      row,
      { status: 'completed', completed_at: now, subject_email: null, subject_email_hash: hash },
      context,
    );
    await writeAudit(deps.audit, context, {
      operation: 'gdpr_request.run',
      action: 'execute',
      resource: { type: 'gdpr_request', id: row.id, display: gdr(row.id) },
      after: { status: 'completed', sections: row.sections },
    });
    if (row.customer_id === null) return;
    await recordTimeline(
      environmentOf(context).id,
      row.customer_id,
      'gdpr_erasure_completed',
      context,
      { data: { request_id: gdr(row.id) } },
    );
    await emit(context, 'customer.erased', row.customer_id, {
      customer_id: cus(row.customer_id),
      request_id: gdr(row.id),
    });
  }

  // -------------------------------------------------------------------------------------------

  /** One request in its environment's scope: runs it, or deletes an export file past its period. */
  async function runRequest(id: string, tenancy: Tenancy, now: Date): Promise<boolean> {
    const context = systemOperationContext(tenancy, 'gdpr_request.run');
    const claimed = await claim(id, now, context);
    if (claimed) {
      await (claimed.type === 'export' ? runExport : runErasure)(claimed, now, context);
      return true;
    }
    const row = await lock(id);
    if (!row?.export_asset_id || !row.export_expires_at || row.export_expires_at > now) {
      return false;
    }
    await deleteExportFile(handlers, context, row);
    return true;
  }

  /** One run of the job; every request in its own transaction. */
  async function tick(now: Date = deps.now()): Promise<number> {
    const found = await runCrossEnv(
      'gdpr_request_scan',
      async () =>
        (
          await db.execute<{
            id: string;
            environment_id: string;
            organization_id: string;
            store_id: string;
            type: string;
          }>(sql`
            select g.id, e.id as environment_id, e.organization_id, e.store_id, e.type
            from gdpr_request g join environment e on e.id = g.environment_id
            where ${due(now.toISOString())}
            order by g.updated_at limit ${BATCH}`)
        ).rows,
    );
    let ran = 0;
    for (const row of found) {
      const tenancy: Tenancy = {
        organizationId: row.organization_id,
        storeId: row.store_id,
        environmentId: row.environment_id,
        type: row.type,
      };
      try {
        const done = await runInScope(
          {
            kind: 'environment',
            organizationId: tenancy.organizationId,
            environmentId: tenancy.environmentId,
          },
          () => runRequest(row.id, tenancy, now),
        );
        if (done) ran += 1;
      } catch (error) {
        console.error(`${PRIVACY_JOB}: ${gdr(row.id)}: ${describe(error)}`);
      }
    }
    return ran;
  }

  return { tick };
}
