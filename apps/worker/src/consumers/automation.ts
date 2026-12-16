import { decodePublicId } from '@commerce/contracts';
import { db, runInScope, sql } from '@commerce/db';
import type { ConsumerDefinition } from '@commerce/events';

/**
 * F19 §5.3: a customer created by F14 gets its F19 profile within a minute. The insert is
 * idempotent (the profile may already exist from a lazy write or the backfill); the
 * `automations.profile_backfill` job catches anything this consumer missed.
 */
export const automationProfileConsumer: ConsumerDefinition = {
  key: 'automation',
  types: ['customer.created'],
  async handle(envelope, { scope }) {
    if (scope.kind !== 'environment') return;
    const raw = envelope.subject.id;
    if (!raw) return;
    const customerId = raw.startsWith('cus_') ? decodePublicId('cus', raw) : raw;
    if (!customerId) return;
    const data = (envelope.data ?? {}) as { locale?: unknown; created_at?: unknown };
    const locale = typeof data.locale === 'string' ? data.locale : null;
    const createdAt = typeof data.created_at === 'string' ? data.created_at : envelope.occurred_at;
    await runInScope(scope, async () => {
      await db.execute(sql`
        insert into customer_profile (customer_id, environment_id, first_seen_at, locale)
        values (${customerId}::uuid, ${scope.environmentId}::uuid, ${createdAt}::timestamptz, ${locale})
        on conflict (customer_id) do nothing`);
    });
  },
};
