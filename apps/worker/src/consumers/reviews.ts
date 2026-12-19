import { decodePublicId, type EventEnvelope } from '@commerce/contracts';
import { db, runInScope, sql } from '@commerce/db';
import type { ConsumerDefinition } from '@commerce/events';

/**
 * F14 §8.15 review request scheduling (slice F14.14): a delivered fulfillment schedules a review
 * request (or moves its fallback row to the delivery date); a fulfilled one schedules the fallback
 * when nothing is scheduled yet. The API job `customers.review_requests` sends them when due.
 */
export async function scheduleReviewRequest(envelope: EventEnvelope): Promise<boolean> {
  const data = (envelope.data ?? {}) as {
    fulfillment?: { id?: string; delivered_at?: string | null; fulfilled_at?: string | null };
    order?: { id?: string };
  };
  const fulfillmentId = decodePublicId('ful', String(data.fulfillment?.id));
  const orderId = decodePublicId('ord', String(data.order?.id));
  if (!fulfillmentId || !orderId) return false;
  const delivered = envelope.type === 'order.fulfillment.delivered';
  const baseAt =
    (delivered ? data.fulfillment?.delivered_at : data.fulfillment?.fulfilled_at) ??
    envelope.occurred_at;
  const basis = delivered ? 'delivered' : 'fulfilled';
  const result = await db.execute(sql`
    insert into review_request (id, order_id, fulfillment_id, basis, base_at)
    values (gen_random_uuid(), ${orderId}::uuid, ${fulfillmentId}::uuid, ${basis}, ${baseAt}::timestamptz)
    on conflict (environment_id, fulfillment_id) do update
       set basis = excluded.basis, base_at = excluded.base_at, updated_at = now()
     where ${delivered} and review_request.status = 'scheduled' and review_request.basis = 'fulfilled'`);
  return (result.rowCount ?? 0) > 0;
}

export const reviewRequestConsumer: ConsumerDefinition = {
  key: 'review_requests',
  types: ['order.fulfillment.delivered', 'order.fulfillment.fulfilled'],
  async handle(envelope, { scope }) {
    if (scope.kind !== 'environment') return;
    await runInScope(scope, () => scheduleReviewRequest(envelope));
  },
};
