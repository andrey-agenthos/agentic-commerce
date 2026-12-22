/* eslint-disable @typescript-eslint/no-non-null-assertion -- test fixtures read rows they just created */
import { decodePublicId, type Journey } from '@commerce/contracts';
import { db, newId, schema, sql } from '@commerce/db';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { MemoryJourneyExecutor } from '../src/journeys/engine/memory-executor.js';
import type { JourneyExecutor } from '../src/journeys/executor.js';
import { JourneysModule } from '../src/journeys/journeys.module.js';
import { recordSignal } from '../src/journeys/router.js';
import { ok, startJourneyApp, type JourneyApp } from './support/journey-app.js';

/**
 * F19 §8.8 EP-6: an enrollment is run by the engine it names. Two engines side by side, the
 * default switched between entries; publishing controls work across both.
 */

let t: JourneyApp;
let defaultEngine = 'postgres';
let memory: MemoryJourneyExecutor;
const memoryCalls: string[] = [];

const engine = () => t.app.app.get(JourneysModule, { strict: false }).engine;

/** Both engines' ticks, as their own schedulers would. */
async function run(): Promise<void> {
  await engine().tick();
  await memory.tick();
}
const later = (hours: number) => {
  t.clock.now = new Date(t.clock.now.getTime() + hours * 3_600_000);
};

async function automation(): Promise<Journey> {
  const journey = ok<Journey>(
    await t.app.call(t.admin, 'POST', '/journey', {
      name: `Routing ${newId()}`,
      trigger_config: { type: 'event', event: 'order.created' },
    }),
    201,
  );
  ok(
    await t.app.call(t.admin, 'POST', `/journey/${journey.id}/draft-save`, {
      graph: {
        schema_version: 1,
        nodes: [
          { id: 'start', type: 'trigger', config: {} },
          {
            id: 'wait',
            type: 'delay',
            config: { mode: 'duration', duration: { amount: 1, unit: 'hour' } },
          },
        ],
        edges: [{ from: 'start', port: 'next', to: 'wait' }],
      },
      re_entry_policy: 'always',
    }),
  );
  ok(await t.app.call(t.admin, 'POST', `/journey/${journey.id}/publish`, {}));
  return journey;
}

type Enrolled = { id: string; engine: string; status: string; wakeups: number };

async function enroll(journey: Journey, name: string): Promise<string> {
  defaultEngine = name;
  const person = await t.customer(false);
  await recordSignal(
    { organizationId: t.app.orgId, environmentId: t.app.env.id },
    {
      event_id: newId(),
      event_type: 'order.created',
      subject_type: 'order',
      subject_id: newId(),
      channel_id: null,
      data: { customer_id: person.id },
      occurred_at: t.clock.now.toISOString(),
    },
  );
  await run();
  await run();
  const found = await enrollments(journey);
  return found.at(-1)!.id;
}

const enrollments = (journey: Journey) =>
  t.app.inEnvironment(async () => {
    const found = await db.execute<Enrolled>(sql`
      select e.id, e.engine, e.status,
             (select count(*)::int from scheduled_wakeup w where w.enrollment_id = e.id) as wakeups
        from journey_enrollment e
       where e.journey_id = ${decodePublicId('jrn', journey.id)}::uuid
       order by e.entered_at, e.id`);
    return found.rows;
  });
const byId = async (journey: Journey) =>
  new Map((await enrollments(journey)).map((row) => [row.id, row]));
const calls = (id: string) =>
  memoryCalls.filter((call) => call.endsWith(id)).map((call) => call.split(' ')[0]);

beforeAll(async () => {
  t = await startJourneyApp('journey-routing', {
    defaultEngine: () => defaultEngine,
    engines: (runtime) => {
      memory = new MemoryJourneyExecutor(runtime);
      const spy: JourneyExecutor = {
        start: (ref) => {
          memoryCalls.push(`start ${ref.enrollmentId}`);
          return memory.start(ref);
        },
        signal: (ref) => {
          memoryCalls.push(`signal ${ref.enrollmentId}`);
          return memory.signal();
        },
        resume: (ref) => {
          memoryCalls.push(`resume ${ref.enrollmentId}`);
          return memory.resume(ref);
        },
        exit: (ref, request) => {
          memoryCalls.push(`exit ${ref.enrollmentId}`);
          return memory.exit(ref, request);
        },
      };
      return { memory: spy };
    },
  });
}, 240_000);

afterAll(async () => {
  await t.app.stop();
});

describe('engine per enrollment (EP-6)', () => {
  it('starts, resumes and exits each with its own engine', async () => {
    const journey = await automation();
    const onPostgres = await enroll(journey, 'postgres');
    later(0.01);
    const onMemory = await enroll(journey, 'memory');
    let rows = await byId(journey);
    expect(rows.get(onPostgres)).toMatchObject({ engine: 'postgres', status: 'waiting' });
    expect(rows.get(onMemory)).toMatchObject({ engine: 'memory', status: 'waiting', wakeups: 0 });
    expect(rows.get(onPostgres)!.wakeups).toBeGreaterThan(0);

    ok(await t.app.call(t.admin, 'POST', `/journey/${journey.id}/pause`, {}));
    later(2);
    await run();
    ok(await t.app.call(t.admin, 'POST', `/journey/${journey.id}/resume`, {}));
    await run();
    rows = await byId(journey);
    expect([rows.get(onPostgres)!.status, rows.get(onMemory)!.status]).toEqual([
      'completed',
      'completed',
    ]);
    expect(rows.get(onMemory)!.wakeups).toBe(0);
    expect(calls(onMemory)).toEqual(['start', 'resume']);
    expect(calls(onPostgres)).toEqual([]);

    const stoppedPostgres = await enroll(journey, 'postgres');
    later(0.01);
    const stoppedMemory = await enroll(journey, 'memory');
    ok(await t.app.call(t.admin, 'POST', `/journey/${journey.id}/stop`, { mode: 'exit_all' }));
    rows = await byId(journey);
    expect(rows.get(stoppedPostgres)!.status).toBe('exited');
    expect(rows.get(stoppedMemory)).toMatchObject({ status: 'exited', wakeups: 0 });
    expect(calls(stoppedMemory)).toEqual(['start', 'exit']);
    expect(calls(stoppedPostgres)).toEqual([]);
  });

  it('refuses an engine nobody registered', async () => {
    const journey = await automation();
    const id = await enroll(journey, 'postgres');
    await t.app.inEnvironment(() =>
      db
        .update(schema.journeyEnrollment)
        .set({ engine: 'elsewhere' })
        .where(sql`id = ${id}::uuid`),
    );
    await expect(
      t.app.inEnvironment(() =>
        engine().executor.exit(
          { organizationId: t.app.orgId, environmentId: t.app.env.id, enrollmentId: id },
          { reason: 'manual' },
        ),
      ),
    ).rejects.toThrow('unknown automation engine "elsewhere"');
    defaultEngine = 'postgres';
  });
});
/* eslint-enable @typescript-eslint/no-non-null-assertion -- the end of the file */
