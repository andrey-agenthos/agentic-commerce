// F19 §8.6 the trigger router (slice F19.14 part 1): domain events stored as signals become
// entries, exits and goal conversions. Engine-independent: it starts and ends enrollments only
// through the executor port.
import { createHash } from 'node:crypto';
import {
  decodePublicId,
  durationSeconds,
  encodePublicId,
  type ConditionGroup,
  type ExitCondition,
  type Goal,
  type TriggerConfig,
} from '@commerce/contracts';
import { and, db, eq, inArray, newId, runCrossEnv, runInScope, schema, sql } from '@commerce/db';
import { emit } from '../attributes/support.js';
import type { CustomerDirectory } from '../automations/ports.js';
import type { ExecutionRef, JourneyExecutor } from './executor.js';
import { filtersMatch, readPath } from './filters.js';
import type { ConditionEvaluator } from './ports.js';
import { SYSTEM_EVENT_CONTEXT } from './runtime.js';
import { inEnvironmentScope, type EnvironmentRef } from './scope.js';
import { evaluateGroup } from './steps/condition.js';
import type { StepContext } from './steps/types.js';
import { environmentContext, type SubjectReader } from './subjects.js';

/** A domain event as an automation sees it. */
export type Signal = {
  event_id: string;
  event_type: string;
  subject_type: string | null;
  subject_id: string | null;
  channel_id: string | null;
  data: Record<string, unknown>;
  occurred_at: string;
};

/** BR-F19-167: older events never start an automation. */
const BACKFILL_AFTER_MS = 24 * 3600 * 1000;
const MAX_MERGED_EVENTS = 20;
const MAX_SIGNAL_ATTEMPTS = 5;
const RUNNING = ['active', 'waiting'];

type JourneyRow = typeof schema.journey.$inferSelect;
type VersionRow = typeof schema.journeyVersion.$inferSelect;
type EnrollmentRow = typeof schema.journeyEnrollment.$inferSelect;

const uuidOf = (prefix: string, value: unknown): string | null =>
  typeof value === 'string'
    ? value.startsWith(`${prefix}_`)
      ? (decodePublicId(prefix, value) ?? null)
      : value
    : null;

const SUBJECT_PREFIXES: Record<string, string> = { checkout: 'chk', order: 'ord', customer: 'cus' };
const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

/**
 * The outbox names a subject by its UUID, while its data, the operations and the filters
 * (`trigger.subject.id`) use the public id: an automation sees the public one.
 */
const publicSubject = (type: string | null, id: string | null): string | null => {
  const prefix = SUBJECT_PREFIXES[type ?? ''];
  return prefix && id && UUID.test(id) ? encodePublicId(prefix, id) : id;
};

const channelOf = (signal: Signal): string | null =>
  uuidOf(
    'chn',
    signal.channel_id ?? signal.data['channel_id'] ?? readPath(signal.data, 'channel.id') ?? null,
  );

const contextOf = (signal: Signal): StepContext['trigger'] => ({
  type: signal.event_type,
  subject: { type: signal.subject_type, id: signal.subject_id },
  data: signal.data,
  occurred_at: signal.occurred_at,
});

/** A stable id, so that the same entry is never recorded twice. */
export function deterministicId(...parts: string[]): string {
  const hex = createHash('sha256').update(parts.join(':')).digest('hex');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-4${hex.slice(13, 16)}-8${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
}

/** Stores a signal once; environments without a published automation keep none. */
export function recordSignal(environment: EnvironmentRef, signal: Signal): Promise<void> {
  return inEnvironmentScope(environment, async () => {
    await db.execute(sql`
      insert into journey_signal
        (environment_id, event_id, event_type, subject_type, subject_id, channel_id, data, occurred_at)
      select ${environment.environmentId}::uuid, ${signal.event_id}::uuid, ${signal.event_type},
             ${signal.subject_type}, ${signal.subject_id}, ${channelOf(signal)}::uuid,
             ${JSON.stringify(signal.data)}::jsonb, ${signal.occurred_at}::timestamptz
       where exists (select 1 from journey where status <> 'draft')
      on conflict (environment_id, event_id) do nothing`);
  });
}

/** Environments with signals to process. */
export function environmentsWithSignals(): Promise<EnvironmentRef[]> {
  return runCrossEnv('journey_tick', async () => {
    const found = await db.execute<{ environment_id: string; organization_id: string }>(sql`
      select distinct s.environment_id, e.organization_id
        from journey_signal s join environment e on e.id = s.environment_id
       where s.status = 'pending' and e.status in ('provisioning', 'active', 'maintenance')`);
    return found.rows.map((row) => ({
      environmentId: row.environment_id,
      organizationId: row.organization_id,
    }));
  });
}

export type RouterDependencies = {
  executor: JourneyExecutor;
  /** The engine new enrollments are given to (EP-6). */
  defaultEngine: () => string;
  customers: CustomerDirectory;
  conditions: ConditionEvaluator;
  subjects: SubjectReader;
  now: () => Date;
};

export class SignalRouter {
  constructor(private readonly deps: RouterDependencies) {}

  /** Each pending signal in its own transaction. */
  async process(environment: EnvironmentRef, limit = 500): Promise<number> {
    const scope = {
      kind: 'environment' as const,
      organizationId: environment.organizationId,
      environmentId: environment.environmentId,
    };
    let processed = 0;
    const seen: string[] = [];
    while (processed < limit) {
      let signal: Signal | undefined;
      try {
        await runInScope(scope, async () => {
          const found = await db.execute<
            Omit<Signal, 'occurred_at'> & { occurred_at: string | Date }
          >(sql`
            select event_id, event_type, subject_type, subject_id, channel_id, data, occurred_at
              from journey_signal
             where status = 'pending'
               and ${
                 seen.length
                   ? sql`event_id not in (${sql.join(
                       seen.map((id) => sql`${id}::uuid`),
                       sql`, `,
                     )})`
                   : sql`true`
               }
             order by created_at, occurred_at
             limit 1
             for update skip locked`);
          const row = found.rows[0];
          if (!row) return;
          signal = {
            ...row,
            subject_id: publicSubject(row.subject_type, row.subject_id),
            occurred_at: new Date(row.occurred_at).toISOString(),
          };
          await this.route(environment, signal);
          await db.execute(
            sql`update journey_signal set status = 'done' where event_id = ${row.event_id}::uuid`,
          );
        });
      } catch (error) {
        const failed = signal;
        if (!failed) throw error;
        seen.push(failed.event_id);
        const message = error instanceof Error ? error.message : String(error);
        await runInScope(scope, async () => {
          await db.execute(sql`
            update journey_signal
               set attempts = attempts + 1, last_error = ${message.slice(0, 2000)},
                   status = case when attempts + 1 >= ${MAX_SIGNAL_ATTEMPTS}
                                 then 'failed' else 'pending' end
             where event_id = ${failed.event_id}::uuid`);
        });
      }
      if (!signal) break;
      processed += 1;
    }
    return processed;
  }

  private ref(environment: EnvironmentRef, enrollmentId: string): ExecutionRef {
    return { ...environment, enrollmentId };
  }

  private async route(environment: EnvironmentRef, signal: Signal): Promise<void> {
    if (signal.event_type === 'customer.deleted') {
      const id = uuidOf('cus', signal.subject_id);
      if (!id) return;
      for (const row of await this.running(sql`customer_id = ${id}::uuid`)) {
        await this.deps.executor.exit(this.ref(environment, row.id), { reason: 'person_deleted' });
      }
      return;
    }
    const customerId = await this.person(environment, signal);
    if (!customerId) return;
    if (signal.event_type !== 'segment.entered') {
      await this.exits(environment, signal, customerId);
      await this.goals(environment, signal, customerId);
    }
    await this.entries(environment, signal, customerId);
  }

  private running(where: ReturnType<typeof sql>): Promise<EnrollmentRow[]> {
    return db
      .select()
      .from(schema.journeyEnrollment)
      .where(and(inArray(schema.journeyEnrollment.status, RUNNING), where));
  }

  /** The customer an event is about; a guest with an email gets a guest profile (F14). */
  private async person(environment: EnvironmentRef, signal: Signal): Promise<string | null> {
    const data = signal.data;
    const { customers } = this.deps;
    let id = uuidOf('cus', data['customer_id'] ?? readPath(data, 'customer.id') ?? null);
    let email = (data['email'] ?? data['customer_email'] ?? null) as string | null;
    if (!id && !email && signal.event_type.startsWith('order.')) {
      const subject = await this.deps.subjects.read(
        environment.organizationId,
        environment.environmentId,
        { trigger: contextOf(signal), events: [], data: {}, coupons: {} },
      );
      email = (readPath(subject.objects, 'order.customer_email') ?? null) as string | null;
    }
    if (id && (await customers.byId(environment.environmentId, id))) return id;
    if (!email) return null;
    const context = await environmentContext(environment.organizationId, environment.environmentId);
    id = (await customers.ensureByEmail(context, email))?.id ?? null;
    return id;
  }

  private async versionsOf(rows: EnrollmentRow[]): Promise<Map<string, VersionRow>> {
    if (rows.length === 0) return new Map();
    const versions = await db
      .select()
      .from(schema.journeyVersion)
      .where(
        inArray(
          schema.journeyVersion.id,
          rows.map((row) => row.journey_version_id),
        ),
      );
    return new Map(versions.map((version) => [version.id, version]));
  }

  /** §8.6.5 (BR-F19-45). */
  private async exits(
    environment: EnvironmentRef,
    signal: Signal,
    customerId: string,
  ): Promise<void> {
    const rows = await this.running(sql`customer_id = ${customerId}::uuid`);
    const versions = await this.versionsOf(rows);
    for (const row of rows) {
      // The event that let the person in does not take them out again.
      if (row.trigger_event_id === signal.event_id) continue;
      if (Date.parse(signal.occurred_at) < row.entered_at.getTime()) continue;
      const exits = (versions.get(row.journey_version_id)?.exit_conditions ??
        []) as ExitCondition[];
      const refs = { trigger: (row.context as unknown as StepContext).trigger };
      const matched = exits.some(
        (exit) => exit.event === signal.event_type && filtersMatch(exit.where, signal.data, refs),
      );
      if (matched) {
        await this.deps.executor.exit(this.ref(environment, row.id), {
          reason: 'exit_condition',
          detail: { event: signal.event_type },
        });
      }
    }
  }

  /** §8.6.6 (BR-F19-46). */
  private async goals(
    environment: EnvironmentRef,
    signal: Signal,
    customerId: string,
  ): Promise<void> {
    const rows = await db
      .select()
      .from(schema.journeyEnrollment)
      .where(
        sql`customer_id = ${customerId}::uuid and converted_at is null
            and goal_deadline_at >= ${signal.occurred_at}::timestamptz
            and entered_at <= ${signal.occurred_at}::timestamptz`,
      )
      .for('update');
    const versions = await this.versionsOf(rows);
    for (const row of rows) {
      if (row.trigger_event_id === signal.event_id) continue;
      const version = versions.get(row.journey_version_id);
      const goal = (version?.goal ?? null) as Goal | null;
      if (!version || !goal || goal.event !== signal.event_type) continue;
      const refs = { trigger: (row.context as unknown as StepContext).trigger };
      if (!filtersMatch(goal.where, signal.data, refs)) continue;
      const orderId = signal.event_type.startsWith('order.') ? signal.subject_id : null;
      const total = readPath(signal.data, 'totals.total.gross') ?? null;
      await db
        .update(schema.journeyEnrollment)
        .set({
          converted_at: new Date(signal.occurred_at),
          conversion_detail: {
            event: signal.event_type,
            order_id: orderId,
            ...(goal.count_revenue && total !== null
              ? { revenue: { amount: total, currency: signal.data['currency'] ?? null } }
              : {}),
          },
        })
        .where(eq(schema.journeyEnrollment.id, row.id));
      const journeyId = encodePublicId('jrn', row.journey_id);
      await emit(SYSTEM_EVENT_CONTEXT(row.id), 'journey.converted', row.journey_id, {
        journey_id: journeyId,
        enrollment_id: encodePublicId('jen', row.id),
        customer_id: encodePublicId('cus', row.customer_id),
        version_number: version.version_number,
        order_id: orderId,
      });
      if (goal.exit_on_conversion && RUNNING.includes(row.status)) {
        await this.deps.executor.exit(this.ref(environment, row.id), { reason: 'goal_reached' });
      }
    }
  }

  /** §8.6.3, in the order of BR-F19-42. */
  private async entries(
    environment: EnvironmentRef,
    signal: Signal,
    customerId: string,
  ): Promise<void> {
    const candidates = await db
      .select({ journey: schema.journey, version: schema.journeyVersion })
      .from(schema.journey)
      .innerJoin(
        schema.journeyVersion,
        eq(schema.journeyVersion.id, schema.journey.active_version_id),
      )
      .where(eq(schema.journey.status, 'active'))
      .orderBy(schema.journey.created_at);
    for (const { journey, version } of candidates) {
      if (!this.triggers(journey, version.trigger_config as TriggerConfig, signal)) continue;
      await this.enter(environment, journey, version, signal, customerId);
    }
  }

  private triggers(journey: JourneyRow, trigger: TriggerConfig, signal: Signal): boolean {
    const only = signal.data['only_journey_id'];
    if (only !== undefined && only !== journey.id) return false;
    if (trigger.type === 'segment_entered') {
      return (
        signal.event_type === 'segment.entered' && signal.data['segment_id'] === trigger.segment_id
      );
    }
    if (trigger.event !== signal.event_type) return false;
    if (trigger.channel_ids.length > 0) {
      const channel = channelOf(signal);
      if (!trigger.channel_ids.some((id) => uuidOf('chn', id) === channel)) return false;
    }
    return filtersMatch(trigger.where, signal.data);
  }

  private async reject(journey: JourneyRow, reason: string): Promise<void> {
    await db.execute(sql`
      update journey
         set entry_stats = jsonb_set(entry_stats, array[${reason}],
               to_jsonb(coalesce((entry_stats ->> ${reason})::int, 0) + 1))
       where id = ${journey.id}::uuid`);
  }

  private async enter(
    environment: EnvironmentRef,
    journey: JourneyRow,
    version: VersionRow,
    signal: Signal,
    customerId: string,
  ): Promise<void> {
    const now = this.deps.now();
    if (
      now.getTime() - Date.parse(signal.occurred_at) > BACKFILL_AFTER_MS ||
      signal.data['origin'] === 'import'
    ) {
      return this.reject(journey, 'backfilled');
    }
    const [history] = (
      await db.execute<{ n: number; last: string | Date | null }>(sql`
        select count(*)::int as n, max(entered_at) as last from journey_enrollment
         where journey_id = ${journey.id}::uuid and customer_id = ${customerId}::uuid
           and not is_test`)
    ).rows;
    const seen = (history?.n ?? 0) > 0;
    if (version.re_entry_policy === 'never' && seen) return this.reject(journey, 're_entry');
    if (
      version.re_entry_policy === 'after_cooldown' &&
      history?.last &&
      now.getTime() - new Date(history.last).getTime() <
        (version.re_entry_cooldown_seconds ?? 0) * 1000
    ) {
      return this.reject(journey, 're_entry');
    }

    const event = {
      ...signal.data,
      subject: { type: signal.subject_type, id: signal.subject_id },
    };
    const keyed = version.concurrency_key
      ? readPath(event, version.concurrency_key.slice('event.'.length))
      : undefined;
    const concurrency =
      typeof keyed === 'string' || typeof keyed === 'number' ? String(keyed).slice(0, 256) : '';
    const [active] = await this.running(
      sql`journey_id = ${journey.id}::uuid and customer_id = ${customerId}::uuid
          and concurrency_value = ${concurrency}`,
    );
    if (active) {
      if (version.concurrency_conflict === 'merge') {
        const context = active.context as unknown as StepContext;
        const events = [...context.events, { type: signal.event_type, data: signal.data }].slice(
          -MAX_MERGED_EVENTS,
        );
        await db
          .update(schema.journeyEnrollment)
          .set({ context: { ...active.context, events } })
          .where(eq(schema.journeyEnrollment.id, active.id));
        return;
      }
      if (version.concurrency_conflict === 'skip') return this.reject(journey, 'concurrency');
      await this.deps.executor.exit(this.ref(environment, active.id), { reason: 'restart' });
    }

    const trigger = contextOf(signal);
    if (version.entry_filter) {
      const [object = ''] = signal.event_type.split('.');
      const holds = await evaluateGroup(
        this.deps.conditions,
        version.entry_filter as ConditionGroup,
        {
          environmentId: environment.environmentId,
          customerId,
          objects: { trigger, [object]: signal.data },
        },
      );
      if (!holds) return this.reject(journey, 'entry_filter');
    }

    const goal = version.goal as Goal | null;
    const id = newId();
    const inserted = await db
      .insert(schema.journeyEnrollment)
      .values({
        id,
        journey_id: journey.id,
        journey_version_id: version.id,
        customer_id: customerId,
        engine: this.deps.defaultEngine(),
        concurrency_value: concurrency,
        context: { trigger, events: [], data: {}, coupons: {} },
        trigger_type: (version.trigger_config as TriggerConfig).type,
        trigger_event_id: signal.event_id,
        trigger_subject_type: signal.subject_type,
        trigger_subject_id: signal.subject_id,
        entered_at: now,
        goal_deadline_at: goal
          ? new Date(now.getTime() + durationSeconds(goal.window) * 1000)
          : null,
      })
      .onConflictDoNothing()
      .returning({ id: schema.journeyEnrollment.id });
    if (inserted.length === 0) return;
    const journeyId = encodePublicId('jrn', journey.id);
    await emit(SYSTEM_EVENT_CONTEXT(id), 'journey.enrolled', journey.id, {
      journey_id: journeyId,
      enrollment_id: encodePublicId('jen', id),
      customer_id: encodePublicId('cus', customerId),
      version_number: version.version_number,
    });
    await this.deps.executor.start(this.ref(environment, id));
  }
}
