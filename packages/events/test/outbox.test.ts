import {
  createEventRegistry,
  type ConsumerKey,
  type EventEnvelope,
  type EventRegistry,
} from '@commerce/contracts';
import { closeDatabase, configureDatabase, db, newId, runInScope, sql } from '@commerce/db';
import { startTestDatabase, type TestDatabase } from '@commerce/db/testing';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { z } from 'zod';
import {
  emitEvent,
  ensureEventPartitions,
  EventEmitError,
  orderForPublication,
  relayOnce,
  seedEventTypes,
  startRelay,
  type EventBus,
} from '../src/index.js';

const orgId = newId();
const envA = newId();
const envB = newId();
const scopeOf = (environmentId: string) =>
  ({ kind: 'environment', organizationId: orgId, environmentId }) as const;

const registry: EventRegistry = createEventRegistry();
const OrderData = z.object({
  number: z.string(),
  total: z.string(),
  truncated: z.boolean().optional(),
});
registry.define({
  type: 'order.created',
  emitterModule: 'F13',
  subjectType: 'order',
  description: 'An order was created.',
  data: OrderData,
  sample: { number: '1001', total: '10.00' },
  requiredPermission: 'orders:read',
  containsPii: true,
});
registry.define({
  type: 'order.updated',
  emitterModule: 'F13',
  subjectType: 'order',
  description: 'An order changed.',
  data: OrderData,
  sample: { number: '1001', total: '10.00' },
  requiredPermission: 'orders:read',
});
registry.define({
  type: 'cart.created',
  emitterModule: 'F12',
  subjectType: 'cart',
  description: 'A cart was created.',
  data: z.object({ id: z.string() }),
  sample: { id: 'c' },
  requiredPermission: 'carts:read',
  channelScoped: true,
});

class MemoryBus implements EventBus {
  readonly published: { consumer: ConsumerKey; envelope: EventEnvelope }[] = [];
  failNext = false;
  publish(consumer: ConsumerKey, envelope: EventEnvelope): Promise<void> {
    if (this.failNext) {
      this.failNext = false;
      return Promise.reject(new Error('bus down'));
    }
    this.published.push({ consumer, envelope });
    return Promise.resolve();
  }
}
const SUBSCRIPTIONS = [
  { key: 'search_indexer', types: '*' },
  { key: 'loyalty', types: ['order.created'] },
] as const;

let database: TestDatabase;
beforeAll(async () => {
  database = await startTestDatabase();
  configureDatabase({
    appUrl: database.appUrl,
    platformUrl: database.platformUrl,
    applicationName: 'events-test',
  });
});
afterAll(async () => {
  await closeDatabase();
  await database.stop();
});
beforeEach(async () => {
  await runInScope(scopeOf(envA), async () => {
    await db.execute(sql`delete from domain_event`);
    await db.execute(sql`delete from event_subject_counter`);
    await db.execute(sql`delete from event_sequence_counter`);
  });
  await runInScope(scopeOf(envB), async () => {
    await db.execute(sql`delete from domain_event`);
    await db.execute(sql`delete from event_subject_counter`);
    await db.execute(sql`delete from event_sequence_counter`);
  });
});

const actor = { type: 'user', id: newId() } as const;
const emit = (type: string, subjectId: string, data: unknown = { number: '1', total: '9.00' }) =>
  emitEvent({ type, subject: { id: subjectId }, data, actor, correlationId: 'req_1' }, registry);
const count = (environmentId: string, where = sql`true`) =>
  runInScope(scopeOf(environmentId), async () => {
    const rows = await db.execute<{ n: string }>(
      sql`select count(*)::text as n from domain_event where ${where}`,
    );
    return Number(rows.rows[0]?.n);
  });
const relay = (bus: EventBus, minAgeMs = 0) =>
  relayOnce({ bus, consumers: SUBSCRIPTIONS, minAgeMs });

describe('emitEvent', () => {
  it('writes the event in the caller transaction with subject sequences 1, 2, 3', async () => {
    const order = newId();
    const other = newId();
    const ids = await runInScope(scopeOf(envA), async () => [
      await emit('order.created', order),
      await emit('order.updated', order),
      await emit('order.updated', order),
      await emit('order.created', other),
    ]);
    expect(ids.map((e) => e.subjectSequence)).toEqual([1, 2, 3, 1]);
    const row = await runInScope(scopeOf(envA), () =>
      db.execute<{
        sequence: string | null;
        payload_bytes: number;
        correlation_id: string;
        organization_id: string;
      }>(
        sql`select sequence, payload_bytes, correlation_id, organization_id from domain_event where id = ${ids[0]?.id}::uuid`,
      ),
    );
    expect(row.rows[0]).toMatchObject({
      sequence: null,
      correlation_id: 'req_1',
      organization_id: orgId,
    });
    expect(row.rows[0]?.payload_bytes).toBeGreaterThan(10);
  });

  it('leaves no event when the transaction rolls back (AC-F04-17)', async () => {
    const order = newId();
    await expect(
      runInScope(scopeOf(envA), async () => {
        await emit('order.created', order);
        throw new Error('payment failed');
      }),
    ).rejects.toThrow('payment failed');
    expect(await count(envA)).toBe(0);
    const bus = new MemoryBus();
    expect(await relay(bus)).toBe(0);
    expect(bus.published).toEqual([]);
    // The subject counter rolled back too: the next event is still number 1.
    const next = await runInScope(scopeOf(envA), () => emit('order.created', order));
    expect(next.subjectSequence).toBe(1);
  });

  it('refuses mistakes loudly', async () => {
    const id = newId();
    await expect(emit('order.created', id)).rejects.toThrow(/environment scope/);
    const inScope = (run: () => Promise<unknown>) => runInScope(scopeOf(envA), run);
    await expect(inScope(() => emit('nope.created', id))).rejects.toThrow(/not declared/);
    await expect(inScope(() => emit('order.created', id, { number: 5 }))).rejects.toThrow(
      EventEmitError,
    );
    await expect(
      inScope(() => emit('order.created', id, { number: '1', total: 'x'.repeat(1024 * 1024) })),
    ).rejects.toThrow(/1048576|bytes/);
    await expect(inScope(() => emit('cart.created', id, { id: 'c' }))).rejects.toThrow(/channel/);
    await expect(
      inScope(() =>
        emitEvent(
          {
            type: 'order.created',
            subject: { id, type: 'cart' },
            data: { number: '1', total: '1' },
            actor,
          },
          registry,
        ),
      ),
    ).rejects.toThrow(/subject|about/i);
    expect(await count(envA)).toBe(0);
  });

  it('keeps environments apart', async () => {
    await runInScope(scopeOf(envA), () => emit('order.created', newId()));
    expect(await count(envA)).toBe(1);
    expect(await count(envB)).toBe(0);
  });
});

describe('relay', () => {
  it('publishes each committed event once, in order, with increasing sequences per environment', async () => {
    const order = newId();
    await runInScope(scopeOf(envA), async () => {
      await emit('order.created', order);
      await emit('order.updated', order);
    });
    await runInScope(scopeOf(envB), () => emit('order.created', newId()));

    const bus = new MemoryBus();
    expect(await relay(bus)).toBe(3);
    const bySearch = bus.published
      .filter((p) => p.consumer === 'search_indexer')
      .map((p) => p.envelope);
    expect(bySearch).toHaveLength(3);
    const a = bySearch.filter((e) => e.environment_id === envA);
    expect(a.map((e) => [e.type, e.sequence, e.subject_sequence])).toEqual([
      ['order.created', 1, 1],
      ['order.updated', 2, 2],
    ]);
    expect(bySearch.find((e) => e.environment_id === envB)?.sequence).toBe(1);
    // Only the subscribed type reaches `loyalty`.
    expect(
      bus.published.filter((p) => p.consumer === 'loyalty').map((p) => p.envelope.type),
    ).toEqual(['order.created', 'order.created']);
    expect(bySearch[0]).toMatchObject({
      organization_id: orgId,
      actor: { type: 'user', id: actor.id },
      correlation_id: 'req_1',
      is_test: false,
    });

    // Marked published: a second round has nothing to do.
    expect(await relay(bus)).toBe(0);
    expect(await count(envA, sql`published_at is not null and sequence is not null`)).toBe(2);
  });

  it('leaves a recent row for the next round (commit-order safety)', async () => {
    await runInScope(scopeOf(envA), () => emit('order.created', newId()));
    const bus = new MemoryBus();
    expect(await relayOnce({ bus, consumers: SUBSCRIPTIONS, minAgeMs: 60_000 })).toBe(0);
    expect(await relay(bus)).toBe(1);
  });

  it('rolls the batch back when the bus fails, and publishes it on retry', async () => {
    await runInScope(scopeOf(envA), async () => {
      await emit('order.created', newId());
      await emit('order.created', newId());
    });
    const bus = new MemoryBus();
    bus.failNext = true;
    await expect(relay(bus)).rejects.toThrow('bus down');
    expect(await count(envA, sql`published_at is not null`)).toBe(0);
    expect(await relay(bus)).toBe(2);
    // Sequences started again from 1: the counter rolled back with the batch.
    const sequences = bus.published
      .filter((p) => p.consumer === 'search_indexer')
      .map((p) => p.envelope.sequence);
    expect(sequences).toEqual([1, 2]);
  });

  it('runs one relay at a time', async () => {
    await runInScope(scopeOf(envA), async () => {
      for (let i = 0; i < 20; i += 1) await emit('order.created', newId());
    });
    const bus = new MemoryBus();
    const totals = await Promise.all([relay(bus), relay(bus), relay(bus)]);
    expect(totals.reduce((sum, n) => sum + n, 0)).toBe(20);
    const sequences = bus.published
      .filter((p) => p.consumer === 'search_indexer')
      .map((p) => p.envelope.sequence)
      .sort((x, y) => x - y);
    expect(sequences).toEqual(Array.from({ length: 20 }, (_, i) => i + 1));
  });

  it('publishes a subject in subject_sequence order even when recorded_at disagrees (AC-F04-18)', async () => {
    const order = newId();
    await runInScope(scopeOf(envA), async () => {
      await emit('order.created', order);
      await emit('order.updated', order);
      await emit('order.updated', order);
      // Make the newest event look the oldest, as a slow transaction would.
      await db.execute(
        sql`update domain_event set recorded_at = recorded_at - interval '1 minute' where subject_sequence = 3`,
      );
    });
    const bus = new MemoryBus();
    await relay(bus);
    const order_ = bus.published
      .filter((p) => p.consumer === 'search_indexer')
      .map((p) => p.envelope.subject_sequence);
    expect(order_).toEqual([1, 2, 3]);
  });

  it('reorders only within a subject', () => {
    const rows = [
      { subject_id: 'a', subject_sequence: '2' },
      { subject_id: 'b', subject_sequence: '1' },
      { subject_id: 'a', subject_sequence: '1' },
    ];
    expect(orderForPublication(rows).map((r) => `${r.subject_id}${r.subject_sequence}`)).toEqual([
      'a1',
      'b1',
      'a2',
    ]);
  });

  it('keeps going in a loop and stops on request', async () => {
    const bus = new MemoryBus();
    const loop = startRelay({
      bus,
      consumers: SUBSCRIPTIONS,
      minAgeMs: 0,
      idleDelayMs: 20,
      busyDelayMs: 5,
    });
    await runInScope(scopeOf(envA), () => emit('order.created', newId()));
    const deadline = Date.now() + 5000;
    while (bus.published.length === 0 && Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    await loop.stop();
    expect(bus.published.length).toBeGreaterThan(0);
  });
});

describe('seeding and partitions', () => {
  it('seeds event_type_definition from the declarations, idempotently', async () => {
    expect(await seedEventTypes(registry)).toBe(3);
    expect(await seedEventTypes(registry)).toBe(3);
    const rows = await runInScope({ kind: 'organization', organizationId: orgId }, () =>
      db.execute<{ type: string; contains_pii: boolean; status: string; props: string }>(
        sql`select type, contains_pii, status, json_schema->'properties'->'number'->>'type' as props
              from event_type_definition order by type`,
      ),
    );
    expect(rows.rows.map((r) => r.type)).toEqual([
      'cart.created',
      'order.created',
      'order.updated',
    ]);
    expect(rows.rows.find((r) => r.type === 'order.created')).toMatchObject({
      contains_pii: true,
      status: 'active',
      props: 'string',
    });
  });

  it('creates the partitions ahead, each with its own isolation policy', async () => {
    const names = await ensureEventPartitions(14);
    expect(names).toHaveLength(16);
    expect(await ensureEventPartitions(14)).toEqual(names);
    const month = new Date();
    month.setUTCMonth(month.getUTCMonth() + 14, 1);
    const expected = `domain_event_${String(month.getUTCFullYear())}_${String(month.getUTCMonth() + 1).padStart(2, '0')}`;
    expect(names).toContain(expected);
    const policies = await runInScope(scopeOf(envA), () =>
      db.execute<{ n: string }>(
        sql`select count(*)::text as n from pg_policy where polrelid = ${expected}::regclass`,
      ),
    );
    expect(policies.rows[0]?.n).toBe('1');
  });

  it('puts an event in the partition of its month', async () => {
    const id = newId();
    const when = new Date(Date.UTC(new Date().getUTCFullYear(), new Date().getUTCMonth() + 2, 15));
    await runInScope(scopeOf(envA), () =>
      emitEvent(
        {
          type: 'order.created',
          subject: { id },
          data: { number: '1', total: '1' },
          actor,
          occurredAt: when,
        },
        registry,
      ),
    );
    const rows = await runInScope(scopeOf(envA), () =>
      db.execute<{ part: string }>(
        sql`select tableoid::regclass::text as part from domain_event where subject_id = ${id}::uuid`,
      ),
    );
    const expected = `domain_event_${String(when.getUTCFullYear())}_${String(when.getUTCMonth() + 1).padStart(2, '0')}`;
    expect(rows.rows[0]?.part).toBe(expected);
  });
});
