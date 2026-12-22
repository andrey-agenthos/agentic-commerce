// F19 §8.8 the business state of enrollments (EP-5), written by shared code that any engine
// calls: enrollments, step executions and per-step counts. It holds no timers and no leases.
// Each method is one unit of work: it runs in the caller's transaction, else in its own.
import { encodePublicId, type JourneyGraph, type JourneyNode } from '@commerce/contracts';
import { and, db, eq, inArray, schema, sql } from '@commerce/db';
import { emit } from '../attributes/support.js';
import type { ExecutionRef, ExitRequest } from './executor.js';
import type { EngineEvent, EngineState } from './interpreter.js';
import type { EnrollmentRow } from './present.js';
import { inEnvironmentScope } from './scope.js';
import type { StepContext, StepHandlers, StepInput, StepResult } from './steps/types.js';

export type Snapshot =
  | { status: 'ended' }
  | {
      status: 'running' | 'paused';
      graph: JourneyGraph;
      state: EngineState;
      /** What happened last: what `decide` is given when a run is picked up again. */
      next_event: EngineEvent;
    };

export type StepOutcome = { type: 'completed'; port: string } | { type: 'ended' };

/** Where a test makes the process die: inside the step's transaction, before and after it ran. */
export type RuntimeProbe = {
  beforeStep?: (key: string) => void;
  afterStep?: (key: string) => void;
};

export const SYSTEM_EVENT_CONTEXT = (requestId: string) => ({
  requestId,
  principal: { actor: { type: 'system', id: null } },
});

const RUNNING = ['active', 'waiting'];

export class JourneyRuntime {
  constructor(
    private readonly steps: StepHandlers,
    private readonly clock: () => Date,
    private readonly probe: RuntimeProbe = {},
  ) {}

  now(): Date {
    return this.clock();
  }

  private async load(ref: ExecutionRef) {
    const [row] = await db
      .select({
        enrollment: schema.journeyEnrollment,
        version: schema.journeyVersion,
        journey: schema.journey,
      })
      .from(schema.journeyEnrollment)
      .innerJoin(
        schema.journeyVersion,
        eq(schema.journeyVersion.id, schema.journeyEnrollment.journey_version_id),
      )
      .innerJoin(schema.journey, eq(schema.journey.id, schema.journeyEnrollment.journey_id))
      .where(eq(schema.journeyEnrollment.id, ref.enrollmentId))
      .limit(1)
      .for('update', { of: schema.journeyEnrollment });
    return row ?? null;
  }

  snapshot(ref: ExecutionRef): Promise<Snapshot> {
    return inEnvironmentScope(ref, async () => {
      const found = await this.load(ref);
      if (!found || !RUNNING.includes(found.enrollment.status)) return { status: 'ended' };
      const { enrollment, journey, version } = found;
      const waiting = enrollment.waiting_for as { type?: string; event?: EngineEvent } | null;
      return {
        status: journey.status === 'paused' ? 'paused' : 'running',
        graph: version.graph as JourneyGraph,
        state: {
          node_id: enrollment.current_node_id,
          step_count: enrollment.step_count,
          entered_at: enrollment.entered_at.toISOString(),
        },
        next_event:
          waiting?.type === 'paused' && waiting.event
            ? waiting.event
            : await this.lastEvent(enrollment),
      };
    });
  }

  private async lastEvent(enrollment: EnrollmentRow): Promise<EngineEvent> {
    if (enrollment.current_node_id === null) return { type: 'begin' };
    const [last] = await db
      .select({ port: schema.journeyStepExecution.outcome_port })
      .from(schema.journeyStepExecution)
      .where(
        eq(
          schema.journeyStepExecution.idempotency_key,
          `${enrollment.id}:${enrollment.current_node_id}:1`,
        ),
      )
      .limit(1);
    return { type: 'step_completed', port: last?.port ?? 'next' };
  }

  /** Runs one step once: a second call for the same key returns what the first one did. */
  runStep(ref: ExecutionRef, nodeId: string, visit: number): Promise<StepOutcome> {
    return inEnvironmentScope(ref, async () => {
      const found = await this.load(ref);
      if (!found || !RUNNING.includes(found.enrollment.status)) return { type: 'ended' };
      const { enrollment, journey, version } = found;
      const graph = version.graph as JourneyGraph;
      const node = graph.nodes.find((n) => n.id === nodeId);
      if (!node) throw new Error(`Step ${nodeId} is not in the version.`);
      const key = `${enrollment.id}:${node.id}:${String(visit)}`;
      const [done] = await db
        .select()
        .from(schema.journeyStepExecution)
        .where(eq(schema.journeyStepExecution.idempotency_key, key))
        .limit(1);
      if (done && (done.status === 'succeeded' || done.status === 'skipped')) {
        return { type: 'completed', port: done.outcome_port ?? 'next' };
      }
      const handler = this.steps[node.type];
      if (!handler) throw new Error(`No handler for step type ${node.type}.`);
      const context = enrollment.context as unknown as StepContext;
      const input: StepInput = {
        key,
        organization_id: ref.organizationId,
        environment_id: ref.environmentId,
        enrollment_id: enrollment.id,
        journey: {
          id: journey.id,
          version_id: version.id,
          message_class: journey.message_class as 'marketing' | 'transactional',
          default_topic_id: journey.default_topic_id,
        },
        node,
        nodes: graph.nodes,
        customer_id: enrollment.customer_id,
        is_test: enrollment.is_test,
        context,
        now: this.clock().toISOString(),
      };
      this.probe.beforeStep?.(key);
      const result = await handler(input);
      await this.recordStep(enrollment, node, key, visit, result, context);
      this.probe.afterStep?.(key);
      if (result.exit) {
        await this.end(ref, enrollment.id, 'exited', result.exit.reason, result.exit.detail);
        return { type: 'ended' };
      }
      return { type: 'completed', port: result.port };
    });
  }

  private async recordStep(
    enrollment: EnrollmentRow,
    node: JourneyNode,
    key: string,
    visit: number,
    result: StepResult,
    context: StepContext,
  ): Promise<void> {
    const now = this.clock();
    const values = {
      status: result.skip_reason ? 'skipped' : 'succeeded',
      outcome_port: result.port,
      output: result.output ?? null,
      skip_reason: result.skip_reason ?? null,
      error_code: null,
      error_message: null,
      finished_at: now,
    };
    await db
      .insert(schema.journeyStepExecution)
      .values({
        ...values,
        enrollment_id: enrollment.id,
        journey_id: enrollment.journey_id,
        journey_version_id: enrollment.journey_version_id,
        node_id: node.id,
        node_type: node.type,
        visit_no: visit,
        idempotency_key: key,
        started_at: now,
      })
      .onConflictDoUpdate({
        target: [
          schema.journeyStepExecution.environment_id,
          schema.journeyStepExecution.idempotency_key,
        ],
        set: values,
      });
    await this.count(enrollment, node.id, {
      entered: 1,
      completed: result.skip_reason ? 0 : 1,
      skipped: result.skip_reason ? 1 : 0,
    });
    const nodeKey = node.key ?? node.id;
    const next: StepContext = {
      ...context,
      ...(result.output ? { data: { ...context.data, [nodeKey]: result.output } } : {}),
      ...(result.coupon ? { coupons: { ...context.coupons, [nodeKey]: result.coupon } } : {}),
    };
    await db
      .update(schema.journeyEnrollment)
      .set({
        status: 'active',
        current_node_id: node.id,
        waiting_for: null,
        next_step_at: null,
        context: next as unknown as Record<string, unknown>,
        step_count: sql`${schema.journeyEnrollment.step_count} + 1`,
        messages_sent: sql`${schema.journeyEnrollment.messages_sent} + ${result.messages_sent ?? 0}`,
        last_step_at: now,
      })
      .where(eq(schema.journeyEnrollment.id, enrollment.id));
  }

  /** A wait began: the step is logged as waiting and the merchant sees until when. */
  recordWait(ref: ExecutionRef, nodeId: string, until: string): Promise<void> {
    return inEnvironmentScope(ref, async () => {
      const found = await this.load(ref);
      if (!found || !RUNNING.includes(found.enrollment.status)) return;
      const { enrollment } = found;
      const inserted = await db
        .insert(schema.journeyStepExecution)
        .values({
          enrollment_id: enrollment.id,
          journey_id: enrollment.journey_id,
          journey_version_id: enrollment.journey_version_id,
          node_id: nodeId,
          node_type: 'delay',
          idempotency_key: `${enrollment.id}:${nodeId}:1`,
          status: 'waiting',
          started_at: this.clock(),
        })
        .onConflictDoNothing()
        .returning({ id: schema.journeyStepExecution.id });
      if (inserted.length === 0) return;
      await this.count(enrollment, nodeId, { entered: 1, waiting_now: 1 });
      await db
        .update(schema.journeyEnrollment)
        .set({
          status: 'waiting',
          current_node_id: nodeId,
          waiting_for: { type: 'delay', node_id: nodeId, until },
          next_step_at: new Date(until),
          last_step_at: this.clock(),
        })
        .where(eq(schema.journeyEnrollment.id, enrollment.id));
    });
  }

  /** The wait the enrollment is at is over; returns the port to leave by. */
  completeWait(ref: ExecutionRef): Promise<string> {
    return inEnvironmentScope(ref, async () => {
      const found = await this.load(ref);
      if (!found || !found.enrollment.current_node_id) return 'next';
      const { enrollment } = found;
      const nodeId = enrollment.current_node_id as string;
      const done = await db
        .update(schema.journeyStepExecution)
        .set({ status: 'succeeded', outcome_port: 'next', finished_at: this.clock() })
        .where(
          and(
            eq(schema.journeyStepExecution.idempotency_key, `${enrollment.id}:${nodeId}:1`),
            eq(schema.journeyStepExecution.status, 'waiting'),
          ),
        )
        .returning({ id: schema.journeyStepExecution.id });
      if (done.length > 0) {
        await this.count(enrollment, nodeId, { completed: 1, waiting_now: -1 });
        await db
          .update(schema.journeyEnrollment)
          .set({
            status: 'active',
            waiting_for: null,
            next_step_at: null,
            step_count: sql`${schema.journeyEnrollment.step_count} + 1`,
            last_step_at: this.clock(),
          })
          .where(eq(schema.journeyEnrollment.id, enrollment.id));
      }
      return 'next';
    });
  }

  /** The automation is paused: remember what to do when it resumes. */
  recordPaused(ref: ExecutionRef, event: EngineEvent): Promise<void> {
    return inEnvironmentScope(ref, async () => {
      await db
        .update(schema.journeyEnrollment)
        .set({ status: 'waiting', waiting_for: { type: 'paused', event }, next_step_at: null })
        .where(
          and(
            eq(schema.journeyEnrollment.id, ref.enrollmentId),
            inArray(schema.journeyEnrollment.status, RUNNING),
          ),
        );
    });
  }

  recordFinished(
    ref: ExecutionRef,
    finished: { reason: 'completed' | 'error'; detail?: string },
  ): Promise<void> {
    return inEnvironmentScope(ref, async () => {
      await this.end(
        ref,
        ref.enrollmentId,
        finished.reason === 'completed' ? 'completed' : 'exited',
        finished.reason,
        finished.detail ? { detail: finished.detail } : null,
      );
    });
  }

  recordExit(ref: ExecutionRef, request: ExitRequest): Promise<void> {
    return inEnvironmentScope(ref, async () => {
      await this.end(ref, ref.enrollmentId, 'exited', request.reason, request.detail ?? null);
    });
  }

  /** A step kept failing: the enrollment stops there. */
  recordFailed(ref: ExecutionRef, nodeId: string | null, error: string): Promise<void> {
    return inEnvironmentScope(ref, async () => {
      const found = await this.load(ref);
      if (!found || !RUNNING.includes(found.enrollment.status)) return;
      const { enrollment, version } = found;
      const at = nodeId ?? enrollment.current_node_id ?? 'start';
      const type = (version.graph as JourneyGraph).nodes.find((n) => n.id === at)?.type;
      await db
        .insert(schema.journeyStepExecution)
        .values({
          enrollment_id: enrollment.id,
          journey_id: enrollment.journey_id,
          journey_version_id: enrollment.journey_version_id,
          node_id: at,
          node_type: type ?? 'trigger',
          idempotency_key: `${enrollment.id}:${at}:1`,
          status: 'failed',
          error_code: 'INTERNAL',
          error_message: error.slice(0, 2000),
          finished_at: this.clock(),
        })
        .onConflictDoNothing();
      await this.count(enrollment, at, { entered: 1, failed: 1 });
      await this.end(ref, enrollment.id, 'failed', 'error', null);
      await emit(
        SYSTEM_EVENT_CONTEXT(enrollment.id),
        'journey.step.failed',
        enrollment.journey_id,
        {
          journey_id: encodePublicId('jny', enrollment.journey_id),
          enrollment_id: encodePublicId('enr', enrollment.id),
          node_id: at,
          error_code: 'INTERNAL',
        },
      );
    });
  }

  private async end(
    ref: ExecutionRef,
    enrollmentId: string,
    status: 'completed' | 'exited' | 'failed',
    reason: string,
    detail: Record<string, unknown> | null,
  ): Promise<void> {
    const found = await this.load({ ...ref, enrollmentId });
    if (!found || !RUNNING.includes(found.enrollment.status)) return;
    const { enrollment, version } = found;
    const nodeId = enrollment.current_node_id;
    await db
      .update(schema.journeyEnrollment)
      .set({
        status,
        exit_reason: reason,
        exit_detail: detail,
        exited_at: this.clock(),
        waiting_for: null,
        next_step_at: null,
      })
      .where(eq(schema.journeyEnrollment.id, enrollment.id));
    if (nodeId) {
      const waiting = await db
        .update(schema.journeyStepExecution)
        .set({ status: 'skipped', skip_reason: reason, finished_at: this.clock() })
        .where(
          and(
            eq(schema.journeyStepExecution.enrollment_id, enrollment.id),
            eq(schema.journeyStepExecution.status, 'waiting'),
          ),
        )
        .returning({ node_id: schema.journeyStepExecution.node_id });
      for (const step of waiting) await this.count(enrollment, step.node_id, { waiting_now: -1 });
      if (status === 'exited') await this.count(enrollment, nodeId, { exited_here: 1 });
    }
    const journeyId = encodePublicId('jny', enrollment.journey_id);
    await emit(SYSTEM_EVENT_CONTEXT(enrollment.id), 'journey.exited', enrollment.journey_id, {
      journey_id: journeyId,
      enrollment_id: encodePublicId('enr', enrollment.id),
      customer_id: encodePublicId('cus', enrollment.customer_id),
      version_number: version.version_number,
      exit_reason: reason,
    });
  }

  private async count(
    enrollment: EnrollmentRow,
    nodeId: string,
    add: Partial<
      Record<'entered' | 'completed' | 'waiting_now' | 'skipped' | 'failed' | 'exited_here', number>
    >,
  ): Promise<void> {
    if (enrollment.is_test) return;
    const value = (name: keyof typeof add) => add[name] ?? 0;
    await db.execute(sql`
      insert into journey_node_stat
        (environment_id, journey_version_id, node_id, journey_id,
         entered, completed, waiting_now, skipped, failed, exited_here)
      values (${enrollment.environment_id}, ${enrollment.journey_version_id}, ${nodeId},
        ${enrollment.journey_id}, ${value('entered')}, ${value('completed')},
        greatest(${value('waiting_now')}, 0), ${value('skipped')}, ${value('failed')},
        ${value('exited_here')})
      on conflict (environment_id, journey_version_id, node_id) do update set
        entered = journey_node_stat.entered + ${value('entered')},
        completed = journey_node_stat.completed + ${value('completed')},
        waiting_now = greatest(journey_node_stat.waiting_now + ${value('waiting_now')}, 0),
        skipped = journey_node_stat.skipped + ${value('skipped')},
        failed = journey_node_stat.failed + ${value('failed')},
        exited_here = journey_node_stat.exited_here + ${value('exited_here')}`);
  }
}
