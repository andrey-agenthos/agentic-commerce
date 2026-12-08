import type { EventEnvelope } from '@commerce/contracts';
import { db, runCrossEnv, runInScope, sql } from '@commerce/db';
import { subscribes, type ConsumerSubscription, type EventBus } from './bus.js';

/** Events handed to a replaying consumer per environment and round. */
export const REPLAY_BATCH_SIZE = 500;

type ReplayingCursor = {
  environment_id: string;
  organization_id: string;
  consumer_key: string;
  replay_from_sequence: string;
  replay_to_sequence: string;
};

type EventRow = {
  id: string;
  occurred_at_iso: string;
  organization_id: string;
  environment_id: string;
  type: string;
  schema_version: number;
  actor_type: EventEnvelope['actor']['type'];
  actor_id: string | null;
  subject_type: string;
  subject_id: string;
  subject_sequence: string;
  sequence: string;
  channel_id: string | null;
  data: unknown;
  changes: Record<string, unknown> | null;
  correlation_id: string | null;
  causation_id: string | null;
  is_test: boolean;
};

function envelopeOf(row: EventRow): EventEnvelope {
  return {
    id: row.id,
    type: row.type,
    schema_version: row.schema_version,
    occurred_at: row.occurred_at_iso,
    organization_id: row.organization_id,
    environment_id: row.environment_id,
    actor: { type: row.actor_type, id: row.actor_id },
    subject: { type: row.subject_type, id: row.subject_id },
    sequence: Number(row.sequence),
    subject_sequence: Number(row.subject_sequence),
    channel_id: row.channel_id,
    data: row.data,
    changes: row.changes,
    correlation_id: row.correlation_id,
    causation_id: row.causation_id,
    is_test: row.is_test,
  };
}

/**
 * One round of consumer replays (F04 §9.4.6 `event_consumer.replay`, AC-F04-44). For every cursor
 * in status `replaying`, the next events from `replay_from_sequence` up to `replay_to_sequence`
 * go to the consumer's queue again, with job ids of their own so the queue does not drop them as
 * duplicates. `replay_from_sequence` moves past what was handed over; when it passes
 * `replay_to_sequence` the replay is done and the cursor is `active` again. The consumer moves
 * `last_sequence` forward as it processes the events, as always. Returns the events handed over.
 */
export async function runConsumerReplays(options: {
  bus: EventBus;
  consumers: readonly ConsumerSubscription[];
  batchSize?: number;
}): Promise<number> {
  const batchSize = options.batchSize ?? REPLAY_BATCH_SIZE;
  const cursors = await runCrossEnv('consumer_replay', async () => {
    const found = await db.execute<ReplayingCursor>(sql`
      select c.environment_id, e.organization_id, c.consumer_key,
             c.replay_from_sequence, c.replay_to_sequence
        from event_consumer_cursor c
        join environment e on e.id = c.environment_id
       where c.status = 'replaying' and c.replay_from_sequence is not null
         and c.replay_to_sequence is not null`);
    return found.rows;
  });

  let handed = 0;
  for (const cursor of cursors) {
    const subscription = options.consumers.find((c) => c.key === cursor.consumer_key);
    handed += await runInScope(
      {
        kind: 'environment',
        organizationId: cursor.organization_id,
        environmentId: cursor.environment_id,
      },
      async () => {
        const from = Number(cursor.replay_from_sequence);
        const to = Math.min(Number(cursor.replay_to_sequence), from + batchSize - 1);
        const rows = await db.execute<EventRow>(sql`
          select id, to_char(occurred_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') as occurred_at_iso,
                 organization_id, environment_id, type, schema_version, actor_type, actor_id,
                 subject_type, subject_id, subject_sequence, sequence, channel_id, data, changes,
                 correlation_id, causation_id, is_test
            from domain_event
           where environment_id = ${cursor.environment_id}::uuid
             and sequence between ${from} and ${to}
           order by sequence`);
        let count = 0;
        for (const row of rows.rows) {
          if (!subscription || !subscribes(subscription, row.type)) continue;
          await options.bus.publish(subscription.key, envelopeOf(row), {
            jobId: `${row.id}:replay:${String(from)}`,
          });
          count += 1;
        }
        const done = to >= Number(cursor.replay_to_sequence);
        await db.execute(sql`
          update event_consumer_cursor
             set replay_from_sequence = ${done ? null : to + 1},
                 replay_to_sequence = ${done ? null : Number(cursor.replay_to_sequence)},
                 status = ${done ? 'active' : 'replaying'},
                 updated_at = now()
           where environment_id = ${cursor.environment_id}::uuid
             and consumer_key = ${cursor.consumer_key}`);
        return count;
      },
    );
  }
  return handed;
}

/** Days an `api_request_log` row is kept until F03 makes it a plan entitlement (§14.2). */
export const REQUEST_LOG_RETENTION_DAYS = 30;

/** Deletes request logs past their retention (F04.23). Returns the rows deleted. */
export async function purgeRequestLogs(
  retentionDays: number = REQUEST_LOG_RETENTION_DAYS,
): Promise<number> {
  return runCrossEnv('request_log_retention', async () => {
    const result = await db.execute(sql`
      delete from api_request_log
       where started_at < now() - ${retentionDays} * interval '1 day'`);
    return result.rowCount ?? 0;
  });
}
