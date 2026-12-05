import { createEventRegistry, type ConsumerKey, type EventEnvelope } from '@commerce/contracts';
import { closeDatabase, configureDatabase, db, newId, runInScope, sql } from '@commerce/db';
import { startTestDatabase, type TestDatabase } from '@commerce/db/testing';
import { RedisContainer, type StartedRedisContainer } from '@testcontainers/redis';
import { Queue } from 'bullmq';
import type { Redis } from 'ioredis';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { z } from 'zod';
import {
  BullMqBus,
  createRedis,
  defaultBackoffMs,
  emitEvent,
  queueName,
  relayOnce,
  startConsumer,
  type RunningConsumer,
} from '../src/index.js';

const orgId = newId();
const envId = newId();
const scope = { kind: 'environment', organizationId: orgId, environmentId: envId } as const;
const actor = { type: 'system', id: null } as const;

const registry = createEventRegistry();
registry.define({
  type: 'order.updated',
  emitterModule: 'F13',
  subjectType: 'order',
  description: 'An order changed.',
  data: z.object({ n: z.number() }),
  sample: { n: 1 },
  requiredPermission: 'orders:read',
});

let database: TestDatabase;
let container: StartedRedisContainer;
let redis: Redis;
let bus: BullMqBus;
let running: RunningConsumer[] = [];

beforeAll(async () => {
  [database, container] = await Promise.all([
    startTestDatabase(),
    new RedisContainer('redis:7-alpine').start(),
  ]);
  configureDatabase({
    appUrl: database.appUrl,
    platformUrl: database.platformUrl,
    applicationName: 'consumers-test',
  });
  redis = createRedis(container.getConnectionUrl());
}, 120_000);

afterAll(async () => {
  redis.disconnect();
  await closeDatabase();
  await Promise.all([database.stop(), container.stop()]);
});

beforeEach(async () => {
  await redis.flushall();
  await runInScope(scope, async () => {
    await db.execute(sql`delete from domain_event`);
    await db.execute(sql`delete from event_subject_counter`);
    await db.execute(sql`delete from event_sequence_counter`);
    await db.execute(sql`delete from event_consumer_cursor`);
  });
  bus = new BullMqBus(redis, { attempts: 3 });
});

afterEach(async () => {
  await Promise.all(running.map((consumer) => consumer.stop()));
  running = [];
  await bus.close();
});

async function until(check: () => boolean | Promise<boolean>, what: string): Promise<void> {
  const deadline = Date.now() + 15_000;
  while (!(await check())) {
    if (Date.now() > deadline) throw new Error(`Timed out waiting for ${what}.`);
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
}

const emitUpdates = (subject: string, count: number) =>
  runInScope(scope, async () => {
    for (let n = 1; n <= count; n += 1) {
      await emitEvent(
        { type: 'order.updated', subject: { id: subject }, data: { n }, actor },
        registry,
      );
    }
  });
const publish = (consumer: ConsumerKey) =>
  relayOnce({ bus, consumers: [{ key: consumer, types: '*' }], minAgeMs: 0 });
const cursor = (consumer: ConsumerKey) =>
  runInScope(scope, async () => {
    const rows = await db.execute<{
      last_sequence: string;
      status: string;
      error_count: number;
      dead_letter_count: number;
      last_error: string | null;
    }>(sql`select last_sequence, status, error_count, dead_letter_count, last_error
             from event_consumer_cursor where consumer_key = ${consumer}`);
    return rows.rows[0];
  });
const fast = (attempt: number) => Math.min(attempt, 3) * 5;

describe('consumers on the bus', () => {
  it('receive three updates of one order with subject_sequence 1, 2, 3 in that order (AC-F04-18)', async () => {
    const seen: number[] = [];
    running.push(
      startConsumer(
        {
          key: 'search_indexer',
          types: '*',
          handle: (e) => (seen.push(e.subject_sequence), Promise.resolve()),
        },
        { connection: redis },
      ),
    );
    await emitUpdates(newId(), 3);
    expect(await publish('search_indexer')).toBe(3);
    await until(() => seen.length === 3, 'three events');
    expect(seen).toEqual([1, 2, 3]);
    await until(async () => (await cursor('search_indexer'))?.last_sequence === '3', 'the cursor');
    expect(await cursor('search_indexer')).toMatchObject({
      status: 'active',
      error_count: 0,
      dead_letter_count: 0,
    });
  });

  it('retries with backoff, then recovers and clears the error count', async () => {
    let calls = 0;
    const attempts: number[] = [];
    running.push(
      startConsumer(
        {
          key: 'loyalty',
          types: '*',
          handle: (_e, context) => {
            calls += 1;
            attempts.push(context.attempt);
            return calls < 3 ? Promise.reject(new Error('flaky')) : Promise.resolve();
          },
        },
        { connection: redis, backoffMs: fast },
      ),
    );
    await emitUpdates(newId(), 1);
    await publish('loyalty');
    await until(
      async () => (await cursor('loyalty'))?.error_count === 0 && calls === 3,
      'recovery',
    );
    expect(attempts).toEqual([1, 2, 3]);
    expect(await cursor('loyalty')).toMatchObject({
      status: 'active',
      last_sequence: '1',
      dead_letter_count: 0,
    });
  });

  it('parks an event after its last attempt and moves on (BR-F04-83)', async () => {
    const handled: number[] = [];
    const parked: EventEnvelope[] = [];
    running.push(
      startConsumer(
        {
          key: 'analytics',
          types: '*',
          handle: (e) => {
            handled.push(e.subject_sequence);
            return e.subject_sequence === 1
              ? Promise.reject(new Error('poison'))
              : Promise.resolve();
          },
        },
        { connection: redis, backoffMs: fast, onParked: (e) => parked.push(e) },
      ),
    );
    await emitUpdates(newId(), 2);
    await publish('analytics');
    await until(() => parked.length === 1 && handled.includes(2), 'parking and the next event');
    // Three attempts at the poison event, then the second event went through.
    expect(handled.filter((s) => s === 1)).toHaveLength(3);
    await until(async () => (await cursor('analytics'))?.last_sequence === '2', 'the cursor');
    expect(await cursor('analytics')).toMatchObject({ dead_letter_count: 1, last_error: 'poison' });

    // The parked job stays as the dead-letter entry.
    const queue = new Queue(queueName('analytics'), { connection: redis });
    const failed = await queue.getFailed();
    await queue.close();
    expect(failed).toHaveLength(1);
    expect((failed[0]?.data as EventEnvelope | undefined)?.id).toBe(parked[0]?.id);
  });

  it('drops a repeated hand-off of the same event', async () => {
    const seen: string[] = [];
    running.push(
      startConsumer(
        { key: 'recommendations', types: '*', handle: (e) => (seen.push(e.id), Promise.resolve()) },
        { connection: redis },
      ),
    );
    await emitUpdates(newId(), 1);
    // A relay that published but crashed before committing publishes again on its next round.
    const envelopes: EventEnvelope[] = [];
    const recording = {
      publish: (_c: ConsumerKey, e: EventEnvelope) => (envelopes.push(e), Promise.resolve()),
    };
    await relayOnce({
      bus: recording,
      consumers: [{ key: 'recommendations', types: '*' }],
      minAgeMs: 0,
    });
    const [envelope] = envelopes;
    if (!envelope) throw new Error('no envelope');
    await bus.publish('recommendations', envelope);
    await bus.publish('recommendations', envelope);
    await until(() => seen.length >= 1, 'the event');
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(seen).toEqual([envelope.id]);
  });

  it('has the documented backoff: 1 s doubling to 5 min', () => {
    expect([1, 2, 3, 4, 9, 10].map(defaultBackoffMs)).toEqual([
      1000, 2000, 4000, 8000, 256_000, 300_000,
    ]);
  });
});
