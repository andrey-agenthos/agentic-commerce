import type { ConsumerKey, EventEnvelope } from '@commerce/contracts';
import { db, runCrossEnv, sql } from '@commerce/db';
import { subscribes, type ConsumerSubscription, type EventBus } from './bus.js';

/**
 * The outbox relay (F04 §8.8). It takes committed, unpublished `domain_event` rows, gives each
 * the next `sequence` of its environment, hands it to the queue of every consumer subscribed to
 * its type, and marks it published, all in one transaction: a failure anywhere rolls the batch
 * back and the next round retries it. Bus delivery is therefore at-least-once; queue job ids are
 * the event id, so a retried hand-off is dropped by the queue.
 *
 * One relay works at a time (a transaction-level advisory lock); another that starts meanwhile
 * does nothing. That keeps `sequence` strictly increasing in publication order without a leader
 * election, and the relay is fast enough for the volume of v1 (500 rows per round).
 */

export const RELAY_BATCH_SIZE = 500;
/** Rows younger than this are left for the next round (8.8: a slower transaction may still land). */
export const RELAY_MIN_AGE_MS = 200;

type OutboxRow = {
  id: string;
  /** As Postgres prints it: kept to match the partition key exactly. */
  occurred_at: string;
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
  channel_id: string | null;
  data: unknown;
  changes: Record<string, unknown> | null;
  correlation_id: string | null;
  causation_id: string | null;
  is_test: boolean;
};

export type RelayOptions = {
  bus: EventBus;
  consumers: readonly ConsumerSubscription[];
  batchSize?: number;
  minAgeMs?: number;
};

/**
 * Within a batch, rows of one subject go out in `subject_sequence` order even when their
 * `recorded_at` says otherwise: a transaction that started first may have waited for the subject
 * counter and so got the later sequence (BR-F04-81). The slots stay where they are.
 */
export function orderForPublication<T extends { subject_id: string; subject_sequence: string }>(
  rows: readonly T[],
): T[] {
  const bySubject = new Map<string, T[]>();
  for (const row of rows) {
    const list = bySubject.get(row.subject_id) ?? [];
    list.push(row);
    bySubject.set(row.subject_id, list);
  }
  for (const list of bySubject.values()) {
    list.sort((a, b) => Number(a.subject_sequence) - Number(b.subject_sequence));
  }
  return rows.map((row) => {
    const next = bySubject.get(row.subject_id)?.shift();
    return next ?? row;
  });
}

function toEnvelope(row: OutboxRow, sequence: number): EventEnvelope {
  return {
    id: row.id,
    type: row.type,
    schema_version: row.schema_version,
    occurred_at: row.occurred_at_iso,
    organization_id: row.organization_id,
    environment_id: row.environment_id,
    actor: { type: row.actor_type, id: row.actor_id },
    subject: { type: row.subject_type, id: row.subject_id },
    sequence,
    subject_sequence: Number(row.subject_sequence),
    channel_id: row.channel_id,
    data: row.data,
    changes: row.changes,
    correlation_id: row.correlation_id,
    causation_id: row.causation_id,
    is_test: row.is_test,
  };
}

/** One round of the relay. Returns how many events it published. */
export function relayOnce(options: RelayOptions): Promise<number> {
  const batchSize = options.batchSize ?? RELAY_BATCH_SIZE;
  const minAgeMs = options.minAgeMs ?? RELAY_MIN_AGE_MS;
  return runCrossEnv('outbox_relay', async () => {
    const lock = await db.execute<{ locked: boolean }>(
      sql`select pg_try_advisory_xact_lock(hashtext('commerce.outbox_relay')) as locked`,
    );
    if (!lock.rows[0]?.locked) return 0;

    const found = await db.execute<OutboxRow>(sql`
      select id, occurred_at,
             to_char(occurred_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') as occurred_at_iso,
             organization_id, environment_id, type, schema_version, actor_type,
             actor_id, subject_type, subject_id, subject_sequence, channel_id, data, changes,
             correlation_id, causation_id, is_test
        from domain_event
       where published_at is null
         and recorded_at < now() - ${minAgeMs} * interval '1 millisecond'
       order by recorded_at, id
       limit ${batchSize}
       for update skip locked`);

    let published = 0;
    for (const row of orderForPublication(found.rows)) {
      const counter = await db.execute<{ last_sequence: string }>(sql`
        insert into event_sequence_counter (environment_id, last_sequence)
        values (${row.environment_id}::uuid, 1)
        on conflict (environment_id)
        do update set last_sequence = event_sequence_counter.last_sequence + 1
        returning last_sequence`);
      const sequence = Number(counter.rows[0]?.last_sequence);
      const envelope = toEnvelope(row, sequence);
      for (const consumer of options.consumers) {
        if (subscribes(consumer, row.type)) await options.bus.publish(consumer.key, envelope);
      }
      await db.execute(sql`
        update domain_event set sequence = ${sequence}, published_at = now()
         where id = ${row.id}::uuid and occurred_at = ${row.occurred_at}`);
      published += 1;
    }
    return published;
  });
}

export type RelayLoop = { stop: () => Promise<void> };

/** Runs the relay until stopped: 50 ms after a busy round, 250 ms after an idle one (8.8). */
export function startRelay(
  options: RelayOptions & {
    onError?: (error: unknown) => void;
    busyDelayMs?: number;
    idleDelayMs?: number;
  },
): RelayLoop {
  const state = { stopped: false };
  let wake: (() => void) | undefined;
  const sleep = (ms: number) =>
    new Promise<void>((resolve) => {
      if (state.stopped) {
        resolve();
        return;
      }
      const timer = setTimeout(resolve, ms);
      wake = () => {
        clearTimeout(timer);
        resolve();
      };
    });
  const done = (async () => {
    while (!state.stopped) {
      let delay = options.idleDelayMs ?? 250;
      try {
        const count = await relayOnce(options);
        if (count > 0) delay = options.busyDelayMs ?? 50;
      } catch (error) {
        options.onError?.(error);
        delay = 1000;
      }
      await sleep(delay);
    }
  })();
  return {
    stop: async () => {
      state.stopped = true;
      wake?.();
      await done;
    },
  };
}

export type { ConsumerKey };
