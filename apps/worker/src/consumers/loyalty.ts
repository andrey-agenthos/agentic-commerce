import { decodePublicId, encodePublicId, type EventEnvelope } from '@commerce/contracts';
import { db, runInScope, sql } from '@commerce/db';
import { emitEvent, type ConsumerDefinition } from '@commerce/events';

/**
 * F20 §8.1 enrollment by customer events (slice F20.1, BR-F20-03 and BR-F20-06):
 * - `customer.created` / `customer.updated` of a registered, active customer enroll them when the
 *   program is active and enrolls automatically (a guest converted to an account counts too). A
 *   customer who opted out is not enrolled again.
 * - `customer.deleted` closes the member. Expiring the remaining points is the ledger's (F20.2).
 */

type CustomerData = { id?: string; is_guest_profile?: boolean; status?: string };

function memberEvent(
  type: string,
  envelope: EventEnvelope,
  row: { id: string; customer_id: string; status: string; enrollment_source: string },
  reason: string | null,
) {
  return emitEvent({
    type,
    subject: { id: row.id },
    data: {
      member_id: encodePublicId('lmb', row.id),
      customer_id: encodePublicId('cus', row.customer_id),
      status: row.status,
      enrollment_source: row.enrollment_source,
      reason,
    },
    actor: { type: 'system', id: null },
    ...(envelope.correlation_id ? { correlationId: envelope.correlation_id } : {}),
    causationId: envelope.id,
  });
}

export async function enrollFromCustomerEvent(envelope: EventEnvelope): Promise<boolean> {
  const data = (envelope.data ?? {}) as CustomerData;
  const customerId = decodePublicId('cus', String(data.id));
  if (!customerId || data.is_guest_profile !== false || data.status !== 'active') return false;
  const inserted = await db.execute<{
    id: string;
    customer_id: string;
    status: string;
    enrollment_source: string;
  }>(sql`
    insert into loyalty_member (id, program_id, customer_id, enrollment_source, created_by_type)
    select gen_random_uuid(), p.id, ${customerId}::uuid, 'auto_signup', 'system'
      from loyalty_program p
     where p.status = 'active' and p.enrollment_mode = 'automatic'
    on conflict (environment_id, program_id, customer_id) do nothing
    returning id, customer_id, status, enrollment_source`);
  const row = inserted.rows[0];
  if (!row) return false;
  await memberEvent('loyalty.member.enrolled', envelope, row, null);
  return true;
}

export async function closeFromCustomerDeleted(envelope: EventEnvelope): Promise<boolean> {
  const data = (envelope.data ?? {}) as CustomerData;
  const customerId = decodePublicId('cus', String(data.id));
  if (!customerId) return false;
  const closed = await db.execute<{
    id: string;
    customer_id: string;
    status: string;
    enrollment_source: string;
  }>(sql`
    update loyalty_member
       set status = 'closed', closed_at = now(), balance_available = 0, balance_pending = 0,
           balance_held = 0, version = version + 1, updated_at = now(),
           updated_by_type = 'system', updated_by_id = null
     where customer_id = ${customerId}::uuid and status <> 'closed'
    returning id, customer_id, status, enrollment_source`);
  for (const row of closed.rows) {
    await memberEvent('loyalty.member.closed', envelope, row, 'account_closed');
  }
  return closed.rows.length > 0;
}

export const loyaltyEnrollmentConsumer: ConsumerDefinition = {
  key: 'loyalty',
  types: ['customer.created', 'customer.updated', 'customer.deleted'],
  async handle(envelope, { scope }) {
    if (scope.kind !== 'environment') return;
    await runInScope(scope, () =>
      envelope.type === 'customer.deleted'
        ? closeFromCustomerDeleted(envelope)
        : enrollFromCustomerEvent(envelope),
    );
  },
};
