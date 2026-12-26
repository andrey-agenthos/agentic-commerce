import { and, db, eq, inArray, newId, schema, sql } from '@commerce/db';
import { ApiError, encodePublicId } from '@commerce/contracts';
import type { AuditWriter } from '../audit/ports.js';
import { emit, environmentOf, notFound, writeAudit } from '../attributes/support.js';
import type { OperationContext } from '../gateway/handlers.js';
import { actorColumns, recordTimeline } from './lookup.js';
import { cus } from './present.js';
import { revokeAllWithEvent } from './shopper-sessions.js';

// F14 §8.17, BR-F14-29: deleting a customer (by staff, an API client or the shopper) and the
// erasure request every deletion opens (slice F14.10).

type CustomerRow = schema.CustomerRow;
type RequestRow = schema.GdprRequestRow;

export const DAY_MS = 86_400_000;
/** Requests that have not finished. */
export const OPEN_REQUEST_STATUSES = ['pending', 'scheduled', 'processing'] as const;

export const gdr = (id: string) => encodePublicId('gdr', id);

/** Who asked, from the actor of the call. */
function requestSource(context: OperationContext): schema.GdprRequestSource {
  const type = context.principal.actor.type;
  return type === 'customer' ? 'customer' : type === 'user' ? 'staff' : 'api';
}

export type ErasureTerms = {
  scheduledFor: Date;
  note?: string | null;
  options?: RequestRow['options'];
};

/** A new request of the caller. */
export async function insertRequest(
  context: OperationContext,
  values: Pick<
    typeof schema.gdprRequest.$inferInsert,
    | 'type'
    | 'status'
    | 'customer_id'
    | 'subject_email'
    | 'legal_basis_note'
    | 'scheduled_for'
    | 'options'
  >,
): Promise<RequestRow> {
  const [row] = await db
    .insert(schema.gdprRequest)
    .values({
      ...values,
      id: newId(),
      source: requestSource(context),
      created_by_type: context.principal.actor.type,
      created_by_id: context.principal.actor.id,
      ...actorColumns(context),
    })
    .returning();
  if (!row) throw new ApiError({ code: 'INTERNAL' });
  return row;
}

/** Schedules the erasure of a deleted customer. */
export async function openErasure(
  context: OperationContext,
  customer: Pick<CustomerRow, 'id' | 'email'>,
  terms: ErasureTerms,
): Promise<RequestRow> {
  const environment = environmentOf(context);
  const row = await insertRequest(context, {
    type: 'erasure',
    status: 'scheduled',
    customer_id: customer.id,
    subject_email: customer.email,
    legal_basis_note: terms.note ?? null,
    scheduled_for: terms.scheduledFor,
    options: terms.options ?? {},
  });
  await recordTimeline(environment.id, customer.id, 'gdpr_erasure_requested', context, {
    data: { request_id: gdr(row.id), scheduled_for: terms.scheduledFor.toISOString() },
  });
  await emit(context, 'customer.erasure_requested', customer.id, {
    customer_id: cus(customer.id),
    request_id: gdr(row.id),
    scheduled_for: terms.scheduledFor.toISOString(),
  });
  return row;
}

/** The erasure of a customer that has not finished, locked. */
export async function openErasureOf(customerId: string): Promise<RequestRow | undefined> {
  const [row] = await db
    .select()
    .from(schema.gdprRequest)
    .where(
      and(
        eq(schema.gdprRequest.customer_id, customerId),
        eq(schema.gdprRequest.type, 'erasure'),
        inArray(schema.gdprRequest.status, [...OPEN_REQUEST_STATUSES]),
      ),
    )
    .for('update');
  return row;
}

/** Soft-deletes the customer, signs them out everywhere and schedules the erasure. */
export async function deleteCustomer(
  audit: AuditWriter,
  context: OperationContext,
  current: CustomerRow,
  terms: ErasureTerms & {
    operation: string;
    now: Date;
    auditContext: Record<string, unknown>;
  },
): Promise<{ customer: CustomerRow; request: RequestRow }> {
  const environment = environmentOf(context);
  const scheduled = terms.scheduledFor.toISOString();
  const [updated] = await db
    .update(schema.customer)
    .set({
      status: 'deleted',
      deleted_at: terms.now,
      erasure_scheduled_for: terms.scheduledFor,
      version: sql`${schema.customer.version} + 1`,
      ...actorColumns(context),
    })
    .where(eq(schema.customer.id, current.id))
    .returning();
  if (!updated) throw notFound();
  await revokeAllWithEvent(context, current.id, 'deleted');
  await recordTimeline(environment.id, current.id, 'account_deleted', context, {
    data: {
      erasure_scheduled_for: scheduled,
      ...(context.principal.actor.type === 'customer' ? { source: 'customer' } : {}),
    },
  });
  await writeAudit(audit, context, {
    operation: terms.operation,
    action: 'delete',
    resource: { type: 'customer', id: current.id, display: current.email },
    before: current,
    after: updated,
    context: terms.auditContext,
  });
  await emit(context, 'customer.deleted', current.id, {
    id: cus(current.id),
    email: current.email,
    erasure_scheduled_for: scheduled,
  });
  return { customer: updated, request: await openErasure(context, current, terms) };
}

/** `customer.restore`: the erasure that waited is cancelled; one already running is too late. */
export async function cancelErasureOf(context: OperationContext, customerId: string) {
  const open = await openErasureOf(customerId);
  if (!open) return;
  if (open.status === 'processing') {
    throw new ApiError({
      code: 'STATE_TRANSITION',
      details: { reason: 'erasure_running', from: 'deleted', to: 'active' },
    });
  }
  await db
    .update(schema.gdprRequest)
    .set({
      status: 'cancelled',
      version: sql`${schema.gdprRequest.version} + 1`,
      updated_at: sql`now()`,
      ...actorColumns(context),
    })
    .where(eq(schema.gdprRequest.id, open.id));
}
