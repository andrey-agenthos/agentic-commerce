import { decodePublicId } from '@commerce/contracts';
import { db, runInScope, sql } from '@commerce/db';
import type { ConsumerDefinition } from '@commerce/events';

/**
 * F10.5 §10.2: a change of a variant (tracking, preorder fields, listings, deletion) queues the
 * variant for a recompute of its availability in every channel where it has stock or a row. The
 * `inventory.availability_recompute` job drains the queue.
 */
export const inventoryAvailabilityConsumer: ConsumerDefinition = {
  key: 'inventory_availability',
  types: [
    'variant.created',
    'variant.updated',
    'variant.deleted',
    'variant.channel_listing.updated',
  ],
  async handle(envelope, { scope }) {
    if (scope.kind !== 'environment') return;
    const variantId = envelope.subject.id;
    if (!variantId) return;
    await runInScope(scope, async () => {
      await db.execute(sql`
        insert into availability_recompute (environment_id, variant_id, channel_id, requested_at)
        select environment_id, variant_id, channel_id, now() from (
          select s.environment_id, s.variant_id, cw.channel_id from stock s
            join channel_warehouse cw on cw.warehouse_id = s.warehouse_id
            where s.variant_id = ${variantId}::uuid
          union
          select environment_id, variant_id, channel_id from variant_channel_availability
            where variant_id = ${variantId}::uuid
          union
          select environment_id, variant_id, channel_id from variant_channel_listing
            where variant_id = ${variantId}::uuid
        ) as affected
        on conflict (variant_id, channel_id) do update set requested_at = excluded.requested_at`);
    });
  },
};

/**
 * F10 §5.14 GDPR (F10.12): when F14 has erased a customer, their back-in-stock requests are deleted,
 * the ones made as a guest with the same email included. A deletion still in its grace period
 * carries no `erased` and keeps them.
 */
export const inventoryPrivacyConsumer: ConsumerDefinition = {
  key: 'inventory_privacy',
  types: ['customer.deleted'],
  async handle(envelope, { scope }) {
    if (scope.kind !== 'environment') return;
    const data = (envelope.data ?? {}) as { erased?: unknown; email?: unknown };
    if (data.erased !== true) return;
    const raw = envelope.subject.id;
    const customerId = raw?.startsWith('cus_')
      ? (decodePublicId('cus', raw) ?? null)
      : (raw ?? null);
    const email = typeof data.email === 'string' ? data.email : null;
    await runInScope(scope, async () => {
      await db.execute(sql`
        delete from stock_notification_request
        where customer_id = ${customerId}::uuid or email = ${email}::citext`);
    });
  },
};
