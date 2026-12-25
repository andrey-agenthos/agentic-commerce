import { ApiError, encodePublicId, type GdprRequest } from '@commerce/contracts';
import { and, db, eq, inArray, schema, sql } from '@commerce/db';
import { emit, environmentOf } from '../../attributes/support.js';
import type { OperationContext } from '../../gateway/handlers.js';
import { gdr, insertRequest } from '../deletion.js';
import { actorColumns, recordTimeline } from '../lookup.js';
import { cus, iso } from '../present.js';
import type { DataSubject } from './personal-data.js';

// F14 §5.11, §9.1 data requests: representation and the changes staff, shoppers and the job share.

export type RequestRow = schema.GdprRequestRow;

export const isDownloadable = (row: RequestRow, now: Date) =>
  row.type === 'export' &&
  row.status === 'completed' &&
  row.export_asset_id !== null &&
  row.export_expires_at !== null &&
  row.export_expires_at > now;

export function presentRequest(row: RequestRow, now: Date): GdprRequest {
  return {
    id: encodePublicId('gdr', row.id),
    type: row.type,
    status: row.status,
    source: row.source,
    customer_id: row.customer_id === null ? null : cus(row.customer_id),
    subject_email: row.subject_email,
    subject_email_hash: row.subject_email_hash,
    legal_basis_note: row.legal_basis_note,
    scheduled_for: iso(row.scheduled_for),
    // The job takes a due request within a minute; one it left behind waits for open orders.
    is_waiting_for_orders:
      row.status === 'scheduled' &&
      row.scheduled_for !== null &&
      now.getTime() - row.scheduled_for.getTime() > 2 * 60_000,
    started_at: iso(row.started_at),
    completed_at: iso(row.completed_at),
    sections: row.sections.map(
      ({ section, module, status, records, retained, retained_reason }) => ({
        section,
        module,
        status,
        records,
        retained,
        retained_reason: retained_reason as GdprRequest['sections'][number]['retained_reason'],
      }),
    ),
    is_downloadable: isDownloadable(row, now),
    export_expires_at: iso(row.export_expires_at),
    download_count: row.download_count,
    failure_reason: row.failure_reason,
    rejection_reason: row.rejection_reason,
    version: row.version,
    created_at: row.created_at.toISOString(),
    updated_at: row.updated_at.toISOString(),
  };
}

export async function updateRequest(
  row: Pick<RequestRow, 'id'>,
  changes: Partial<typeof schema.gdprRequest.$inferInsert>,
  context: OperationContext,
): Promise<RequestRow> {
  const [updated] = await db
    .update(schema.gdprRequest)
    .set({
      ...changes,
      version: sql`${schema.gdprRequest.version} + 1`,
      updated_at: sql`now()`,
      ...actorColumns(context),
    })
    .where(eq(schema.gdprRequest.id, row.id))
    .returning();
  if (!updated) throw new ApiError({ code: 'INTERNAL' });
  return updated;
}

/** Queues an export; the job builds it within a minute. */
export async function openExport(
  context: OperationContext,
  subject: { customerId: string | null; email: string },
  note: string | null,
): Promise<RequestRow> {
  const row = await insertRequest(context, {
    type: 'export',
    status: 'pending',
    customer_id: subject.customerId,
    subject_email: subject.email,
    legal_basis_note: note,
  });
  if (subject.customerId !== null) {
    await recordTimeline(
      environmentOf(context).id,
      subject.customerId,
      'gdpr_export_requested',
      context,
      { data: { request_id: gdr(row.id) } },
    );
    await emit(context, 'customer.gdpr_export_requested', subject.customerId, {
      customer_id: cus(subject.customerId),
      request_id: gdr(row.id),
    });
  }
  return row;
}

/** Whose records a request covers (see `DataSubject.email`). */
export async function subjectOf(
  request: Pick<RequestRow, 'customer_id' | 'subject_email'>,
): Promise<DataSubject> {
  const subject = { customerId: request.customer_id, email: request.subject_email };
  if (subject.customerId === null || subject.email === null) return subject;
  const [other] = await db
    .select({ id: schema.customer.id })
    .from(schema.customer)
    .where(
      and(
        eq(schema.customer.email, subject.email),
        sql`${schema.customer.id} <> ${subject.customerId}::uuid`,
        inArray(schema.customer.status, ['active', 'disabled']),
      ),
    )
    .limit(1);
  return other ? { ...subject, email: null } : subject;
}
