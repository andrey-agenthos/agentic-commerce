/* eslint-disable @typescript-eslint/no-non-null-assertion -- test fixtures read rows they just created */
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { decodePublicId, type Journey } from '@commerce/contracts';
import { db, eq, newId, schema, sql } from '@commerce/db';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { MemoryJourneyExecutor } from '../src/journeys/engine/memory-executor.js';
import { PostgresJourneyExecutor } from '../src/journeys/engine/postgres/index.js';
import type { ExecutionRef, JourneyExecutor } from '../src/journeys/executor.js';
import { JourneyRuntime, type RuntimeProbe } from '../src/journeys/runtime.js';
import type { StepHandler } from '../src/journeys/steps/types.js';
import { ok, startJourneyApp, type JourneyApp } from './support/journey-app.js';

/**
 * F19 §8.8 EP-7 (AC-F19-100): one contract for every engine, run against the Postgres adapter and
 * an in-memory adapter that shares no code with it, with the same interpreter and runtime; and the
 * check that nothing outside an adapter reaches into it (EP-4).
 */

type Engine = { executor: JourneyExecutor; tick: () => Promise<unknown> };
type MakeExecutor = (runtime: JourneyRuntime, ref: () => ExecutionRef) => Engine;

let t: JourneyApp;
let journeyId: string;
let versionId: string;
let failing: { at: 'beforeStep' | 'afterStep'; node: string } | null = null;

const probe: RuntimeProbe = {
  beforeStep: (key) => {
    crash('beforeStep', key);
  },
  afterStep: (key) => {
    crash('afterStep', key);
  },
};
function crash(at: 'beforeStep' | 'afterStep', key: string) {
  if (failing?.at === at && key.split(':')[1] === failing.node) {
    failing = null;
    throw new Error('the process died');
  }
}

/** A step whose effect is deliberately not idempotent: only the engine can keep it at one. */
const effect: StepHandler = async (input) => {
  await db.execute(sql`
    update journey_enrollment
       set metadata = jsonb_set(metadata, array[${input.node.id}],
             to_jsonb(coalesce((metadata ->> ${input.node.id})::int, 0) + 1))
     where id = ${input.enrollment_id}::uuid`);
  return { port: 'true' };
};

const condition = (id: string) => ({
  id,
  type: 'condition',
  config: {
    conditions: {
      type: 'group',
      op: 'and',
      conditions: [{ type: 'context', path: 'trigger.data.x', operator: 'is_set' }],
    },
  },
});

function journeyExecutorContract(name: string, makeExecutor: MakeExecutor) {
  describe(`${name} executor`, () => {
    let ref: ExecutionRef;
    let runtime: JourneyRuntime;
    let engine: Engine;

    const row = async () => {
      const [found] = await t.app.inEnvironment(() =>
        db
          .select()
          .from(schema.journeyEnrollment)
          .where(eq(schema.journeyEnrollment.id, ref.enrollmentId)),
      );
      return found!;
    };
    const effects = async () => (await row()).metadata;
    const later = (seconds: number) => {
      t.clock.now = new Date(t.clock.now.getTime() + seconds * 1000);
    };
    const run = async () => {
      await engine.tick();
    };
    const start = () => t.app.inEnvironment(() => engine.executor.start(ref));
    const setJourney = (status: string) =>
      t.app.inEnvironment(() =>
        db.update(schema.journey).set({ status }).where(eq(schema.journey.id, journeyId)),
      );

    async function enroll() {
      const customer = await t.customer(false);
      const id = newId();
      await t.app.inEnvironment(() =>
        db.insert(schema.journeyEnrollment).values({
          id,
          journey_id: journeyId,
          journey_version_id: versionId,
          customer_id: customer.uuid,
          context: {
            trigger: { type: 'test', subject: { type: null, id: null }, data: { x: 1 } },
            events: [],
            data: {},
            coupons: {},
          },
          trigger_type: 'event',
          entered_at: t.clock.now,
        }),
      );
      ref = { organizationId: t.app.orgId, environmentId: t.app.env.id, enrollmentId: id };
    }

    async function fresh() {
      await enroll();
      runtime = new JourneyRuntime({ condition: effect }, () => t.clock.now, probe);
      engine = makeExecutor(runtime, () => ref);
    }

    it('starts, runs to the wait and shows when it ends', async () => {
      await fresh();
      await start();
      await run();
      const waiting = await row();
      expect(waiting).toMatchObject({ status: 'waiting', current_node_id: 'd1' });
      expect(waiting.next_step_at?.getTime()).toBe(t.clock.now.getTime() + 3_600_000);
      expect(await effects()).toEqual({ s1: 1, s2: 1 });
    });

    it('does nothing on a second start', async () => {
      await fresh();
      await start();
      await start();
      await run();
      await start();
      await run();
      expect(await effects()).toEqual({ s1: 1, s2: 1 });
    });

    it('continues when the wait is over, not before', async () => {
      await fresh();
      await start();
      await run();
      later(3599);
      await run();
      expect((await row()).status).toBe('waiting');
      later(1);
      await run();
      expect((await row()).status).toBe('completed');
      expect(await effects()).toEqual({ s1: 1, s2: 1, s3: 1 });
    });

    it('takes a signal without moving a run that waits for time', async () => {
      await fresh();
      await start();
      await run();
      await t.app.inEnvironment(() => engine.executor.signal(ref, { type: 'x', data: {} }));
      await run();
      expect((await row()).status).toBe('waiting');
    });

    it('holds a paused run and continues it on resume', async () => {
      await fresh();
      await start();
      await run();
      await setJourney('paused');
      later(3600);
      await run();
      expect(await row()).toMatchObject({ status: 'waiting', next_step_at: null });
      expect(await effects()).toEqual({ s1: 1, s2: 1 });
      await setJourney('active');
      await t.app.inEnvironment(() => engine.executor.resume(ref));
      await run();
      expect((await row()).status).toBe('completed');
      expect(await effects()).toEqual({ s1: 1, s2: 1, s3: 1 });
    });

    it('runs nothing after an exit', async () => {
      await fresh();
      await start();
      await run();
      await t.app.inEnvironment(() => engine.executor.exit(ref, { reason: 'manual' }));
      later(7200);
      await run();
      expect(await row()).toMatchObject({ status: 'exited', exit_reason: 'manual' });
      expect(await effects()).toEqual({ s1: 1, s2: 1 });
    });

    for (const at of ['beforeStep', 'afterStep'] as const) {
      it(`has one effect per step when the process dies ${at}`, async () => {
        await fresh();
        failing = { at, node: 's2' };
        await start();
        await run();
        expect(failing).toBeNull();
        expect((await effects())['s2']).toBeUndefined();
        later(60);
        await run();
        expect(await effects()).toEqual({ s1: 1, s2: 1 });
        later(3600);
        await run();
        expect((await row()).status).toBe('completed');
        expect(await effects()).toEqual({ s1: 1, s2: 1, s3: 1 });
      });
    }

    it('returns the first result for a repeated step', async () => {
      await fresh();
      const first = await runtime.runStep(ref, 's1', 1);
      const second = await runtime.runStep(ref, 's1', 1);
      expect(second).toEqual(first);
      expect(await effects()).toEqual({ s1: 1 });
    });
  });
}

beforeAll(async () => {
  t = await startJourneyApp('journey-contract');
  const journey = ok<Journey>(
    await t.app.call(t.admin, 'POST', '/journey', {
      name: 'Contract',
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
          condition('s1'),
          condition('s2'),
          {
            id: 'd1',
            type: 'delay',
            config: { mode: 'duration', duration: { amount: 1, unit: 'hour' } },
          },
          condition('s3'),
        ],
        edges: [
          { from: 'start', port: 'next', to: 's1' },
          { from: 's1', port: 'true', to: 's2' },
          { from: 's2', port: 'true', to: 'd1' },
          { from: 'd1', port: 'next', to: 's3' },
        ],
      },
    }),
  );
  // The unconnected `false` ports would refuse a publish; the engines only need the version.
  journeyId = decodePublicId('jny', journey.id)!;
  await t.app.inEnvironment(async () => {
    const [found] = await db.select().from(schema.journey).where(eq(schema.journey.id, journeyId));
    versionId = found!.draft_version_id!;
    await db
      .update(schema.journey)
      .set({ status: 'active', active_version_id: versionId, draft_version_id: null })
      .where(eq(schema.journey.id, journeyId));
  });
}, 240_000);

afterAll(async () => {
  await t.app.stop();
});

journeyExecutorContract('postgres', (runtime, ref) => {
  const executor = new PostgresJourneyExecutor(runtime);
  return { executor, tick: () => executor.tick(ref()) };
});

journeyExecutorContract('in-memory', (runtime) => {
  const executor = new MemoryJourneyExecutor(runtime);
  return { executor, tick: () => executor.tick() };
});

describe('engine internals stay private (EP-4)', () => {
  const root = fileURLToPath(new URL('../../', import.meta.url));
  const adapter = ['api', 'src', 'journeys', 'engine', 'postgres'].join(sep);

  const sources = (directory: string): string[] =>
    readdirSync(directory).flatMap((name) => {
      const path = join(directory, name);
      if (statSync(path).isDirectory()) return sources(path);
      return path.endsWith('.ts') ? [path] : [];
    });

  it('nothing outside the adapter imports its internals or reads its timers', () => {
    const outside = [
      ...sources(join(root, 'api/src')),
      ...sources(join(root, 'worker/src')),
    ].filter((path) => !relative(root, path).startsWith(adapter));
    const offenders = outside.filter((path) => {
      const source = readFileSync(path, 'utf8');
      return (
        /engine\/postgres\/(?!index\.js)/.test(source) ||
        /scheduledWakeup|scheduled_wakeup/.test(source)
      );
    });
    expect(offenders.map((path) => relative(root, path))).toEqual([]);
  });
});
/* eslint-enable @typescript-eslint/no-non-null-assertion -- the end of the file */
