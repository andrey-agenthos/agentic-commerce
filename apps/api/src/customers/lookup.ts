import { ApiError, decodePublicId } from '@commerce/contracts';
import { and, db, eq, newId, schema, sql } from '@commerce/db';
import { notFound } from '../attributes/support.js';
import type { OperationContext } from '../gateway/handlers.js';
import { normalizeEmail } from './rules.js';

type CustomerRow = schema.CustomerRow;

/** `cus_…`, `email:<address>` or `ext:<external_reference>` → the row (NOT_FOUND otherwise). */
export async function findCustomer(
  environmentId: string,
  ref: string,
  options: { lock?: boolean; field?: string } = {},
): Promise<CustomerRow> {
  let where;
  if (ref.startsWith('email:')) {
    let email: string;
    try {
      email = normalizeEmail(ref.slice(6));
    } catch {
      throw notFound(options.field);
    }
    // A live customer wins over a deleted one with the same email.
    where = and(
      eq(schema.customer.email, email),
      sql`${schema.customer.status} IN ('active','disabled')`,
    );
  } else if (ref.startsWith('ext:')) {
    where = eq(schema.customer.external_reference, ref.slice(4));
  } else {
    const id = decodePublicId('cus', ref);
    if (id === undefined) throw notFound(options.field);
    where = eq(schema.customer.id, id);
  }
  const query = db
    .select()
    .from(schema.customer)
    .where(and(eq(schema.customer.environment_id, environmentId), where))
    .limit(1);
  const [row] = await (options.lock ? query.for('update') : query);
  if (!row) throw notFound(options.field);
  return row;
}

/** BR-F14-06: deleted, merged and erased customers are read-only. */
export function assertEditable(row: CustomerRow): void {
  if (row.status !== 'active' && row.status !== 'disabled') {
    throw new ApiError({
      code: 'STATE_TRANSITION',
      details: { reason: 'customer_not_editable', status: row.status },
    });
  }
}

/** A unique index violation (23505) as the `UNIQUE` error of the field; anything else unchanged. */
export function uniqueViolation(error: unknown, field: string): unknown {
  let current: unknown = error;
  for (let depth = 0; depth < 4 && current !== null && typeof current === 'object'; depth += 1) {
    if ((current as { code?: unknown }).code === '23505') {
      const constraint = (current as { constraint?: unknown }).constraint;
      const mapped =
        constraint === 'ux_customer_external_ref'
          ? 'external_reference'
          : constraint === 'ux_customer_email'
            ? 'email'
            : field;
      return new ApiError({ code: 'UNIQUE', field: mapped });
    }
    current = (current as { cause?: unknown }).cause;
  }
  return error;
}

export const actorColumns = (context: OperationContext) => ({
  updated_by_type: context.principal.actor.type,
  updated_by_id: context.principal.actor.id,
});

/** Appends a row to the customer timeline (F14 §5.9) in the caller's transaction. */
export async function recordTimeline(
  environmentId: string,
  customerId: string,
  type: schema.CustomerEventType,
  context: OperationContext,
  extra: { data?: Record<string, unknown>; orderId?: string; relatedCustomerId?: string } = {},
): Promise<void> {
  await db.insert(schema.customerEvent).values({
    id: newId(),
    environment_id: environmentId,
    customer_id: customerId,
    type,
    actor_type: context.principal.actor.type,
    actor_id: context.principal.actor.id,
    order_id: extra.orderId ?? null,
    related_customer_id: extra.relatedCustomerId ?? null,
    data: extra.data ?? {},
    ip_address: context.request.ip ?? null,
  });
}
