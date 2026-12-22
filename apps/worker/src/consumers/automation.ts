import {
  decodePublicId,
  NOTIFICATION_TRIGGER_EVENTS,
  type EventEnvelope,
} from '@commerce/contracts';
import { db, runInScope, sql, type Scope } from '@commerce/db';
import type { ConsumerDefinition } from '@commerce/events';

const NOTIFICATION_EVENTS = new Set(NOTIFICATION_TRIGGER_EVENTS);

/**
 * F19 §5.3: a customer created by F14 gets its F19 profile within a minute. The insert is
 * idempotent (the profile may already exist from a lazy write or the backfill); the
 * `automations.profile_backfill` job catches anything this consumer missed.
 */
async function createProfile(envelope: EventEnvelope, scope: Scope): Promise<void> {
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
}

/**
 * F19.12 §8.16: an event a transactional notification listens to is stored as a pending
 * `notification_trigger` (once per event id); the API job `automations.notification_dispatch`
 * renders and sends the notifications.
 */
async function storeNotificationTrigger(envelope: EventEnvelope, scope: Scope): Promise<void> {
  if (scope.kind !== 'environment') return;
  const channelId = envelope.channel_id
    ? envelope.channel_id.startsWith('chn_')
      ? (decodePublicId('chn', envelope.channel_id) ?? null)
      : envelope.channel_id
    : null;
  const data = JSON.stringify(envelope.data ?? {});
  await runInScope(scope, async () => {
    await db.execute(sql`
      insert into notification_trigger
        (environment_id, event_id, event_type, subject_type, subject_id, channel_id, data, occurred_at)
      values (${scope.environmentId}::uuid, ${envelope.id}::uuid, ${envelope.type},
        ${envelope.subject.type}, ${envelope.subject.id}, ${channelId}::uuid, ${data}::jsonb,
        ${envelope.occurred_at}::timestamptz)
      on conflict (environment_id, event_id) do nothing`);
  });
}

export const automationProfileConsumer: ConsumerDefinition = {
  key: 'automation',
  types: [
    ...new Set([
      'customer.created',
      'customer.updated',
      'customer.deleted',
      ...NOTIFICATION_TRIGGER_EVENTS,
    ]),
  ],
  async handle(envelope, { scope }) {
    if (envelope.type === 'customer.created') await createProfile(envelope, scope);
    // An updated or erased customer goes the same way: the API job resets the consent of an
    // address that changed (BR-F19-75, it holds the key of the address hashes) and erases the F19
    // data of an erased customer (§8.1.5).
    const data = (envelope.data ?? {}) as { erased?: unknown };
    if (
      NOTIFICATION_EVENTS.has(envelope.type) ||
      envelope.type === 'customer.updated' ||
      (envelope.type === 'customer.deleted' && data.erased === true)
    ) {
      await storeNotificationTrigger(envelope, scope);
    }
  },
};
