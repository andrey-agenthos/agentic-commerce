import type { ConsumerKey, EventEnvelope } from '@commerce/contracts';
import { runInScope, sql, db, type Scope } from '@commerce/db';
import { Worker, type Job } from 'bullmq';
import type { Redis } from 'ioredis';
import { queueName, type ConsumerSubscription } from './bus.js';

/**
 * The consumer SDK (F04 §6.6, BR-F04-83). A module declares a consumer once; the worker runs it.
 *
 * - **Idempotent on `event.id`.** Delivery is at-least-once, so `handle` must tolerate seeing the
 *   same event again. The queue already drops a duplicate hand-off from the relay.
 * - **Retries with backoff**, 1 s doubling to 5 min, up to 10 attempts. Then the event is
 *   *parked*: it stays in the queue's failed set (the consumer's dead-letter list, visible in
 *   the event explorer) and the consumer moves on, so one poison event never blocks the stream.
 * - **Order.** One event at a time per consumer by default, in the order the relay published
 *   them (per environment `sequence`, per subject `subject_sequence`). Raising `concurrency`
 *   gives up that guarantee.
 * - **Progress.** After each event the consumer's `event_consumer_cursor` moves to its
 *   `sequence` (the low watermark); failures and parked events are counted there.
 */

export type ConsumerDefinition = ConsumerSubscription & {
  handle: (envelope: EventEnvelope, context: ConsumerContext) => Promise<void>;
};

export type ConsumerContext = {
  /** 1 for the first try. */
  attempt: number;
  /** The scope of the event's environment, for `runInScope` in the handler. */
  scope: Scope;
};

export type ConsumerOptions = {
  connection: Redis;
  concurrency?: number;
  /** Delay before retry `attempt` (1-based), in ms. Default 1 s doubling, capped at 5 min. */
  backoffMs?: (attempt: number) => number;
  onError?: (error: unknown) => void;
  /** Called when an event is parked after its last attempt. */
  onParked?: (envelope: EventEnvelope, error: unknown) => void;
};

export function defaultBackoffMs(attempt: number): number {
  return Math.min(1000 * 2 ** (attempt - 1), 5 * 60 * 1000);
}

export type RunningConsumer = { stop: () => Promise<void> };

function scopeOf(envelope: EventEnvelope): Scope {
  return {
    kind: 'environment',
    organizationId: envelope.organization_id,
    environmentId: envelope.environment_id,
  };
}

type Progress =
  { kind: 'processed' } | { kind: 'failed'; message: string } | { kind: 'parked'; message: string };

async function recordProgress(
  key: ConsumerKey,
  envelope: EventEnvelope,
  progress: Progress,
): Promise<void> {
  const environmentId = envelope.environment_id;
  const message = progress.kind === 'processed' ? null : progress.message.slice(0, 1000);
  await runInScope(scopeOf(envelope), async () => {
    if (progress.kind === 'processed') {
      await db.execute(sql`
        insert into event_consumer_cursor (environment_id, consumer_key, last_sequence, last_event_at)
        values (${environmentId}::uuid, ${key}, ${envelope.sequence}, ${envelope.occurred_at}::timestamptz)
        on conflict (environment_id, consumer_key) do update
           set last_sequence = greatest(event_consumer_cursor.last_sequence, excluded.last_sequence),
               last_event_at = excluded.last_event_at,
               error_count = 0,
               status = case when event_consumer_cursor.status = 'failing' then 'active'
                             else event_consumer_cursor.status end,
               updated_at = now()`);
    } else if (progress.kind === 'failed') {
      await db.execute(sql`
        insert into event_consumer_cursor (environment_id, consumer_key, status, error_count, last_error)
        values (${environmentId}::uuid, ${key}, 'failing', 1, ${message})
        on conflict (environment_id, consumer_key) do update
           set error_count = event_consumer_cursor.error_count + 1,
               last_error = excluded.last_error,
               status = case when event_consumer_cursor.status in ('active', 'failing') then 'failing'
                             else event_consumer_cursor.status end,
               updated_at = now()`);
    } else {
      // Parked: count it and advance past it, so the stream does not wait for a poison event.
      await db.execute(sql`
        insert into event_consumer_cursor
          (environment_id, consumer_key, last_sequence, status, error_count, last_error, dead_letter_count)
        values (${environmentId}::uuid, ${key}, ${envelope.sequence}, 'failing', 1, ${message}, 1)
        on conflict (environment_id, consumer_key) do update
           set last_sequence = greatest(event_consumer_cursor.last_sequence, excluded.last_sequence),
               dead_letter_count = event_consumer_cursor.dead_letter_count + 1,
               error_count = event_consumer_cursor.error_count + 1,
               last_error = excluded.last_error,
               status = case when event_consumer_cursor.status in ('active', 'failing') then 'failing'
                             else event_consumer_cursor.status end,
               updated_at = now()`);
    }
  });
}

/** Starts the BullMQ worker of one consumer. */
export function startConsumer(
  definition: ConsumerDefinition,
  options: ConsumerOptions,
): RunningConsumer {
  const backoffMs = options.backoffMs ?? defaultBackoffMs;
  const safely = async (run: () => Promise<void>) => {
    try {
      await run();
    } catch (error) {
      options.onError?.(error);
    }
  };

  const worker = new Worker<EventEnvelope>(
    queueName(definition.key),
    async (job: Job<EventEnvelope>) => {
      const envelope = job.data;
      const attempt = job.attemptsMade + 1;
      try {
        await definition.handle(envelope, { attempt, scope: scopeOf(envelope) });
      } catch (error) {
        // Record the failure here, before rethrowing, so the cursor write finishes before BullMQ
        // schedules the retry. Doing it from the worker's `failed` event is fire-and-forget: a
        // quick retry could then succeed and reset `error_count` first, and the late failure
        // write would leave a recovered consumer marked failing.
        const parked = attempt >= (job.opts.attempts ?? 1);
        const message = error instanceof Error ? error.message : String(error);
        await safely(() =>
          recordProgress(definition.key, envelope, {
            kind: parked ? 'parked' : 'failed',
            message,
          }),
        );
        if (parked) options.onParked?.(envelope, error);
        throw error;
      }
      await safely(() => recordProgress(definition.key, envelope, { kind: 'processed' }));
    },
    {
      connection: options.connection,
      concurrency: options.concurrency ?? 1,
      settings: { backoffStrategy: (attemptsMade: number) => backoffMs(attemptsMade) },
    },
  );
  worker.on('error', (error) => options.onError?.(error));
  return { stop: () => worker.close() };
}
