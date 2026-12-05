import 'reflect-metadata';
import { createEventRegistry, type EventEnvelope } from '@commerce/contracts';
import { configureDatabase, db, newId, runInScope, sql } from '@commerce/db';
import { startTestDatabase, type TestDatabase } from '@commerce/db/testing';
import { emitEvent } from '@commerce/events';
import type { INestApplicationContext } from '@nestjs/common';
import { RedisContainer, type StartedRedisContainer } from '@testcontainers/redis';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { createWorker } from '../src/app.js';
import { WorkerService } from '../src/worker.service.js';

const events = createEventRegistry();
events.define({
  type: 'order.paid',
  emitterModule: 'F14',
  subjectType: 'order',
  description: 'An order was paid.',
  data: z.object({ amount: z.string() }),
  sample: { amount: '10.00' },
  requiredPermission: 'orders:read',
});

let database: TestDatabase;
let redis: StartedRedisContainer;
let worker: INestApplicationContext;
const received: EventEnvelope[] = [];

beforeAll(async () => {
  [database, redis] = await Promise.all([
    startTestDatabase(),
    new RedisContainer('redis:7-alpine').start(),
  ]);
  configureDatabase({
    appUrl: database.appUrl,
    platformUrl: database.platformUrl,
    applicationName: 'worker-test',
  });
  worker = await createWorker(
    {
      databaseUrlApp: database.appUrl,
      databaseUrlPlatform: database.platformUrl,
      redisUrl: redis.getConnectionUrl(),
      logLevel: 'silent',
    },
    {
      events,
      consumers: [
        {
          key: 'audit_projection',
          types: ['order.paid'],
          handle: (envelope) => {
            received.push(envelope);
            return Promise.resolve();
          },
        },
      ],
      relayMinAgeMs: 0,
      relayIdleDelayMs: 25,
    },
  );
}, 120_000);

afterAll(async () => {
  await worker.close();
  await Promise.all([database.stop(), redis.stop()]);
});

describe('worker', () => {
  it('seeds the event types at start', async () => {
    const rows = await runInScope({ kind: 'organization', organizationId: newId() }, () =>
      db.execute<{ type: string }>(sql`select type from event_type_definition`),
    );
    expect(rows.rows.map((r) => r.type)).toEqual(['order.paid']);
  });

  it('relays a committed event to its consumer, with the cursor following', async () => {
    const orgId = newId();
    const envId = newId();
    const scope = { kind: 'environment', organizationId: orgId, environmentId: envId } as const;
    const order = newId();
    await runInScope(scope, () =>
      emitEvent(
        {
          type: 'order.paid',
          subject: { id: order },
          data: { amount: '10.00' },
          actor: { type: 'system', id: null },
        },
        events,
      ),
    );
    const deadline = Date.now() + 15_000;
    while (received.length === 0 && Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
    expect(received[0]).toMatchObject({
      type: 'order.paid',
      organization_id: orgId,
      environment_id: envId,
      subject: { type: 'order', id: order },
      sequence: 1,
      subject_sequence: 1,
      data: { amount: '10.00' },
    });
    let cursor: string | undefined;
    while (cursor !== '1' && Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 25));
      const rows = await runInScope(scope, () =>
        db.execute<{ last_sequence: string }>(
          sql`select last_sequence from event_consumer_cursor where consumer_key = 'audit_projection'`,
        ),
      );
      cursor = rows.rows[0]?.last_sequence;
    }
    expect(cursor).toBe('1');
  });

  it('runs the maintenance jobs', async () => {
    const result = await worker.get(WorkerService).runMaintenance();
    expect(result.partitions).toBe(14);
    expect(result.purged).toBeGreaterThanOrEqual(0);
  });
});
