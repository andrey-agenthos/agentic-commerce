import { db, runCrossEnv, runInScope, schema, sql } from '@commerce/db';
import {
  RETRY_DELAYS_SECONDS,
  STEPS_PER_TURN,
  type ExecutionRef,
  type ExecutionSignal,
  type ExitRequest,
  type JourneyExecutor,
} from '../../executor.js';
import { decide, type EngineEvent } from '../../interpreter.js';
import type { JourneyRuntime } from '../../runtime.js';
import { inEnvironmentScope, type EnvironmentRef } from '../../scope.js';

type Wakeup = { id: string; enrollment_id: string; kind: string; attempts: number };

/** The message and, for a failed query, what the database said. */
function describeError(error: unknown): string {
  if (!(error instanceof Error)) return String(error);
  const cause = error.cause instanceof Error ? `${error.cause.message}\n` : '';
  return `${cause}${error.message}`;
}

export class PostgresJourneyExecutor implements JourneyExecutor {
  constructor(private readonly runtime: JourneyRuntime) {}

  start(execution: ExecutionRef): Promise<void> {
    return inEnvironmentScope(execution, async () => {
      await db.execute(sql`
        insert into scheduled_wakeup (id, environment_id, kind, enrollment_id, wake_at)
        select gen_random_uuid(), ${execution.environmentId}::uuid, 'start', e.id,
               ${this.runtime.now().toISOString()}::timestamptz
          from journey_enrollment e
         where e.id = ${execution.enrollmentId}::uuid
           and e.status in ('active', 'waiting')
           and not exists (select 1 from scheduled_wakeup w where w.enrollment_id = e.id)`);
    });
  }

  /** No step of the campaigns MVP waits for an event. */
  signal(_execution: ExecutionRef, _signal: ExecutionSignal): Promise<void> {
    return Promise.resolve();
  }

  resume(execution: ExecutionRef): Promise<void> {
    return inEnvironmentScope(execution, async () => {
      await db.execute(sql`
        insert into scheduled_wakeup (id, environment_id, kind, enrollment_id, wake_at)
        select gen_random_uuid(), ${execution.environmentId}::uuid, 'resume', e.id,
               ${this.runtime.now().toISOString()}::timestamptz
          from journey_enrollment e
         where e.id = ${execution.enrollmentId}::uuid
           and e.status = 'waiting' and e.waiting_for ->> 'type' = 'paused'
           and not exists (select 1 from scheduled_wakeup w
                            where w.enrollment_id = e.id and w.status = 'pending')`);
    });
  }

  exit(execution: ExecutionRef, request: ExitRequest): Promise<void> {
    return inEnvironmentScope(execution, async () => {
      await this.runtime.recordExit(execution, request);
      await db.execute(sql`
        update scheduled_wakeup set status = 'cancelled'
         where enrollment_id = ${execution.enrollmentId}::uuid and status = 'pending'`);
    });
  }

  /** Runs every due wait of one environment; returns how many ran. */
  async tick(environment: EnvironmentRef, limit = 200): Promise<number> {
    let ran = 0;
    while (ran < limit) {
      const outcome = await this.runOne(environment);
      if (outcome === 'none') break;
      ran += 1;
    }
    return ran;
  }

  /** One wakeup in one transaction. */
  private async runOne(environment: EnvironmentRef): Promise<'none' | 'ran'> {
    const scope = {
      kind: 'environment' as const,
      organizationId: environment.organizationId,
      environmentId: environment.environmentId,
    };
    let claimed: Wakeup | undefined;
    try {
      return await runInScope(scope, async () => {
        const found = await db.execute<Wakeup>(sql`
          select id, enrollment_id, kind, attempts from scheduled_wakeup
           where status = 'pending' and wake_at <= ${this.runtime.now().toISOString()}::timestamptz
           order by wake_at, created_at
           limit 1
           for update skip locked`);
        claimed = found.rows[0];
        if (!claimed) return 'none';
        await db.execute(
          sql`update scheduled_wakeup set status = 'fired' where id = ${claimed.id}::uuid`,
        );
        await this.advance({ ...environment, enrollmentId: claimed.enrollment_id }, claimed.kind);
        return 'ran';
      });
    } catch (error) {
      // The transaction is gone, so the wakeup is pending again: back off, then give up.
      const wakeup = claimed;
      if (!wakeup) throw error;
      await runInScope(scope, () => this.retry(environment, wakeup, error));
      return 'ran';
    }
  }

  private async retry(environment: EnvironmentRef, wakeup: Wakeup, error: unknown): Promise<void> {
    const message = describeError(error);
    const delay = RETRY_DELAYS_SECONDS[wakeup.attempts];
    if (delay === undefined) {
      await db.execute(
        sql`update scheduled_wakeup set status = 'fired' where id = ${wakeup.id}::uuid`,
      );
      await this.runtime.recordFailed(
        { ...environment, enrollmentId: wakeup.enrollment_id },
        null,
        message,
      );
      return;
    }
    const at = new Date(this.runtime.now().getTime() + delay * 1000);
    await db
      .update(schema.scheduledWakeup)
      .set({ attempts: wakeup.attempts + 1, wake_at: at, last_error: message.slice(0, 2000) })
      .where(sql`id = ${wakeup.id}::uuid and status = 'pending'`);
  }

  private async advance(ref: ExecutionRef, kind: string): Promise<void> {
    const first = await this.runtime.snapshot(ref);
    if (first.status === 'ended') return;
    let event: EngineEvent =
      kind === 'delay'
        ? { type: 'step_completed', port: await this.runtime.completeWait(ref) }
        : first.next_event;
    for (let turn = 0; turn < STEPS_PER_TURN; turn += 1) {
      const snapshot = await this.runtime.snapshot(ref);
      if (snapshot.status === 'ended') return;
      if (snapshot.status === 'paused') {
        await this.runtime.recordPaused(ref, event);
        return;
      }
      const command = decide(snapshot.graph, snapshot.state, {
        now: this.runtime.now().toISOString(),
        event,
      });
      if (command.type === 'finish') {
        await this.runtime.recordFinished(ref, command);
        return;
      }
      if (command.type === 'wait_until') {
        await this.runtime.recordWait(ref, command.node_id, command.until);
        await this.schedule(ref, 'delay', command.node_id, command.until);
        return;
      }
      const outcome = await this.runtime.runStep(ref, command.node_id, command.visit);
      if (outcome.type === 'ended') return;
      event = { type: 'step_completed', port: outcome.port };
    }
    await this.runtime.recordPaused(ref, event);
    await this.schedule(ref, 'continue', null, this.runtime.now().toISOString());
  }

  private async schedule(
    ref: ExecutionRef,
    kind: string,
    nodeId: string | null,
    at: string,
  ): Promise<void> {
    await db.insert(schema.scheduledWakeup).values({
      kind,
      enrollment_id: ref.enrollmentId,
      node_id: nodeId,
      wake_at: new Date(at),
      created_at: this.runtime.now(),
    });
  }
}

/** Environments with a wait that is due. */
export function dueEnvironments(now: Date): Promise<EnvironmentRef[]> {
  return runCrossEnv('journey_tick', async () => {
    const found = await db.execute<{ environment_id: string; organization_id: string }>(sql`
      select distinct w.environment_id, e.organization_id
        from scheduled_wakeup w join environment e on e.id = w.environment_id
       where w.status = 'pending' and w.wake_at <= ${now.toISOString()}::timestamptz
         and e.status in ('provisioning', 'active', 'maintenance')`);
    return found.rows.map((row) => ({
      environmentId: row.environment_id,
      organizationId: row.organization_id,
    }));
  });
}
