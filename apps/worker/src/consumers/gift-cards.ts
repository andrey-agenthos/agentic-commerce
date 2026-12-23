import { decodePublicId, type EventEnvelope } from '@commerce/contracts';
import { db, runInScope, sql } from '@commerce/db';
import type { ConsumerDefinition } from '@commerce/events';

/**
 * F13.13 §8.11.5: a paid order or a new fulfillment becomes a row of `gift_card_order_work`; the
 * `gift_cards.issue` job (API) reads the order and issues the cards its gift-card lines bought.
 */
const ORDER_WORK: Record<string, 'paid' | 'fulfilled'> = {
  'order.paid': 'paid',
  'order.fulfillment.created': 'fulfilled',
};

type OrderEventData = { id?: string; order_id?: string; order?: { id?: string } };

/** The order and kind an event queues, or null. */
export function giftCardWorkOf(
  envelope: EventEnvelope,
): { orderId: string; kind: 'paid' | 'fulfilled' } | null {
  const kind = ORDER_WORK[envelope.type];
  if (!kind) return null;
  const data = (envelope.data ?? {}) as OrderEventData;
  const reference = data.order?.id ?? data.order_id ?? (kind === 'paid' ? data.id : undefined);
  const orderId = reference ? decodePublicId('ord', reference) : undefined;
  return orderId ? { orderId, kind } : null;
}

export async function queueGiftCardOrder(envelope: EventEnvelope): Promise<boolean> {
  const work = giftCardWorkOf(envelope);
  if (!work) return false;
  const inserted = await db.execute(sql`
    insert into gift_card_order_work (id, order_id, kind)
    values (gen_random_uuid(), ${work.orderId}::uuid, ${work.kind})
    on conflict (environment_id, order_id, kind) do nothing`);
  return (inserted.rowCount ?? 0) > 0;
}

export const giftCardPurchaseConsumer: ConsumerDefinition = {
  key: 'gift_card_purchase',
  types: Object.keys(ORDER_WORK),
  async handle(envelope, { scope }) {
    if (scope.kind !== 'environment') return;
    await runInScope(scope, () => queueGiftCardOrder(envelope));
  },
};
