import { decodePublicId, type EventEnvelope } from '@commerce/contracts';
import { db, runInScope, sql } from '@commerce/db';
import type { ConsumerDefinition } from '@commerce/events';

/**
 * F13.13 §8.11.5: a paid order or a new fulfillment becomes a row of `gift_card_order_work`; the
 * `gift_cards.issue` job (API) reads the order and issues the cards its gift-card lines bought.
 * A cancelled or edited order is read again (as `paid` work) so the physical cards still pending
 * for cancelled units are deactivated (§7.4 `pending → deactivated`), and again when a payment makes
 * it fully charged (a card an edit added is issued once the difference is paid).
 */
const ORDER_WORK: Record<string, 'paid' | 'fulfilled'> = {
  'order.paid': 'paid',
  'order.fulfillment.created': 'fulfilled',
  'order.cancelled': 'paid',
  'order.edited': 'paid',
  // A payment that makes the order fully paid again (after an edit added an amount).
  'order.updated': 'paid',
};

/** `order.updated` only queues when the order became fully charged. */
function becameFullyCharged(envelope: EventEnvelope): boolean {
  const change = (envelope.changes ?? {})['charge_status'];
  return Array.isArray(change) && (change[1] === 'full' || change[1] === 'overcharged');
}

type OrderEventData = { id?: string; order_id?: string; order?: { id?: string } };

/** The order and kind an event queues, or null. */
export function giftCardWorkOf(
  envelope: EventEnvelope,
): { orderId: string; kind: 'paid' | 'fulfilled' } | null {
  const kind = ORDER_WORK[envelope.type];
  if (!kind) return null;
  if (envelope.type === 'order.updated' && !becameFullyCharged(envelope)) return null;
  const data = (envelope.data ?? {}) as OrderEventData;
  const reference = data.order?.id ?? data.order_id ?? (kind === 'paid' ? data.id : undefined);
  const orderId = reference ? decodePublicId('ord', reference) : undefined;
  return orderId ? { orderId, kind } : null;
}

export async function queueGiftCardOrder(envelope: EventEnvelope): Promise<boolean> {
  const work = giftCardWorkOf(envelope);
  if (!work) return false;
  // A later event of the same kind (another fulfillment, a cancellation after payment) queues the
  // order again: the job is idempotent per order line and unit.
  const inserted = await db.execute(sql`
    insert into gift_card_order_work (id, order_id, kind)
    values (gen_random_uuid(), ${work.orderId}::uuid, ${work.kind})
    on conflict (environment_id, order_id, kind)
      do update set processed_at = null, attempts = 0, last_error = null`);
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

/**
 * F13.13 §7.5, §10.2: F19 reports the gift card emails F13 queued (`delivery_message_id`).
 * `sent`/`delivered` → `sent` (from `pending`), `bounced` → `bounced`, `failed`/`dropped` →
 * `failed` (from `pending` or `sent`, with a `delivery_failed` entry). A message that is no
 * longer the card's latest send changes nothing.
 */
const DELIVERY_STATUS: Record<string, { to: 'sent' | 'bounced' | 'failed'; from: string[] }> = {
  'message.sent': { to: 'sent', from: ['pending'] },
  'message.delivered': { to: 'sent', from: ['pending'] },
  'message.bounced': { to: 'bounced', from: ['pending', 'sent'] },
  'message.failed': { to: 'failed', from: ['pending', 'sent'] },
  'message.dropped': { to: 'failed', from: ['pending', 'sent'] },
};

export const GIFT_CARD_DELIVERY_NOTIFICATION = 'gift_card.delivery';

type MessageEventData = {
  message_id?: string;
  notification_key?: string | null;
  bounce_type?: string | null;
  drop_reason?: string | null;
};

/** The message and the delivery status an F19 event sets, or null. */
export function giftCardDeliveryOf(
  envelope: EventEnvelope,
): { messageId: string; to: 'sent' | 'bounced' | 'failed'; from: string[] } | null {
  const change = DELIVERY_STATUS[envelope.type];
  if (!change) return null;
  const data = (envelope.data ?? {}) as MessageEventData;
  if (data.notification_key !== GIFT_CARD_DELIVERY_NOTIFICATION || !data.message_id) return null;
  const messageId = decodePublicId('msg', data.message_id);
  return messageId ? { messageId, ...change } : null;
}

export async function applyGiftCardDelivery(envelope: EventEnvelope): Promise<boolean> {
  const change = giftCardDeliveryOf(envelope);
  if (!change) return false;
  const data = (envelope.data ?? {}) as MessageEventData;
  const updated = await db.execute<{ id: string; currency: string; email: string | null }>(sql`
    update gift_card set delivery_status = ${change.to}, version = version + 1, updated_at = now()
     where delivery_message_id = ${change.messageId}::uuid
       and delivery_status in (${sql.join(
         change.from.map((status) => sql`${status}`),
         sql`, `,
       )})
    returning id, currency, coalesce(recipient_email, issued_to_email) as email`);
  const card = updated.rows[0];
  if (!card) return false;
  if (change.to !== 'sent') {
    await db.execute(sql`
      insert into gift_card_event (id, gift_card_id, type, currency, actor_type, reason, data, idempotency_key)
      values (gen_random_uuid(), ${card.id}::uuid, 'delivery_failed', ${card.currency}, 'system',
              ${data.bounce_type ?? data.drop_reason ?? envelope.type},
              ${JSON.stringify({ email: card.email, message_id: data.message_id, status: change.to })}::jsonb,
              ${`message:${change.messageId}:${change.to}`})
      on conflict do nothing`);
  }
  return true;
}

export const giftCardDeliveryConsumer: ConsumerDefinition = {
  key: 'gift_card_delivery',
  types: Object.keys(DELIVERY_STATUS),
  async handle(envelope, { scope }) {
    if (scope.kind !== 'environment') return;
    await runInScope(scope, () => applyGiftCardDelivery(envelope));
  },
};
