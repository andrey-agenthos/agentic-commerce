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
