import { decodePublicId, type EventEnvelope } from '@commerce/contracts';
import { db, runInScope, sql, type Scope } from '@commerce/db';
import type { ConsumerDefinition } from '@commerce/events';

/**
 * F19.20 §8.17: an order event is stored as an `attribution_signal` (once per event id); the API
 * job `automations.attribution_tick` counts the order for an email, or corrects it. Environments
 * that never sent an automation or one-time email keep none.
 */
async function storeSignal(envelope: EventEnvelope, scope: Scope): Promise<void> {
  if (scope.kind !== 'environment') return;
  const ref = envelope.subject.id;
  const orderId = ref.startsWith('ord_') ? decodePublicId('ord', ref) : ref;
  if (!orderId) return;
  await runInScope(scope, async () => {
    await db.execute(sql`
      insert into attribution_signal (environment_id, event_id, event_type, order_id, occurred_at)
      select ${scope.environmentId}::uuid, ${envelope.id}::uuid, ${envelope.type},
             ${orderId}::uuid, ${envelope.occurred_at}::timestamptz
       where exists (select 1 from message where source_type in ('journey', 'broadcast'))
      on conflict (environment_id, event_id) do nothing`);
  });
}

export const attributionConsumer: ConsumerDefinition = {
  key: 'attribution',
  types: [
    'order.created',
    'order.paid',
    'order.cancelled',
    'order.expired',
    'order.reactivated',
    'order.refunded',
    'order.lines_cancelled',
  ],
  async handle(envelope, { scope }) {
    await storeSignal(envelope, scope);
  },
};
