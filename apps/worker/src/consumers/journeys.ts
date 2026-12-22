import {
  decodePublicId,
  JOURNEY_EXIT_EVENTS,
  JOURNEY_TRIGGER_EVENTS,
  type EventEnvelope,
} from '@commerce/contracts';
import { db, runInScope, sql, type Scope } from '@commerce/db';
import type { ConsumerDefinition } from '@commerce/events';

/**
 * F19.14 §8.6: an event an automation may start, stop or count is stored as a `journey_signal`
 * (once per event id); the API job `automations.journey_tick` acts on it. Environments without a
 * published automation keep none. `segment.entered` comes from the audiences (F19.5).
 */
async function storeSignal(envelope: EventEnvelope, scope: Scope): Promise<void> {
  if (scope.kind !== 'environment') return;
  const channel = envelope.channel_id;
  const channelId = channel?.startsWith('chn_')
    ? (decodePublicId('chn', channel) ?? null)
    : (channel ?? null);
  await runInScope(scope, async () => {
    await db.execute(sql`
      insert into journey_signal
        (environment_id, event_id, event_type, subject_type, subject_id, channel_id, data, occurred_at)
      select ${scope.environmentId}::uuid, ${envelope.id}::uuid, ${envelope.type},
             ${envelope.subject.type}, ${envelope.subject.id}, ${channelId}::uuid,
             ${JSON.stringify(envelope.data ?? {})}::jsonb, ${envelope.occurred_at}::timestamptz
       where exists (select 1 from journey where status <> 'draft')
      on conflict (environment_id, event_id) do nothing`);
  });
}

export const journeyConsumer: ConsumerDefinition = {
  key: 'journeys',
  types: [
    ...new Set([
      ...JOURNEY_TRIGGER_EVENTS,
      ...JOURNEY_EXIT_EVENTS,
      'segment.entered',
      'customer.deleted',
    ]),
  ],
  async handle(envelope, { scope }) {
    await storeSignal(envelope, scope);
  },
};
