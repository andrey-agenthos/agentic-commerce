import { eventRegistry, type EventEnvelope, type EventRegistry } from '@commerce/contracts';
import { db, runCrossEnv, runInScope, schema, sql, type Scope } from '@commerce/db';
import { HELD_WHILE_PAUSED_MS } from './retry.js';
import { shape, subscriptionMatches, webhookEnvelope } from './shape.js';
import { evaluatePredicate, parsePredicate } from '@commerce/contracts';

export const MAX_REPLAY_ITEMS = 10_000;
/** Event retention (F04 §14.3) until the purge slice makes it a plan entitlement. */
export const EVENT_RETENTION_DAYS = 90;

export type ReplaySelector = {
  source: 'deliveries' | 'events';
  from: string;
  to: string;
  statuses?: string[];
  event_types?: string[];
};

type EventRow = {
  id: string;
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
  sequence: string | null;
  channel_id: string | null;
  data: unknown;
  changes: Record<string, unknown> | null;
  correlation_id: string | null;
  causation_id: string | null;
  is_test: boolean;
};

function toEnvelope(row: EventRow): EventEnvelope {
  return {
    id: row.id,
    type: row.type,
    schema_version: row.schema_version,
    occurred_at: row.occurred_at_iso,
    organization_id: row.organization_id,
    environment_id: row.environment_id,
    actor: { type: row.actor_type, id: row.actor_id },
    subject: { type: row.subject_type, id: row.subject_id },
    sequence: Number(row.sequence ?? 0),
    subject_sequence: Number(row.subject_sequence),
    channel_id: row.channel_id,
    data: row.data,
    changes: row.changes,
    correlation_id: row.correlation_id,
    causation_id: row.causation_id,
    is_test: row.is_test,
  };
}

const EVENT_COLUMNS = sql`id, to_char(occurred_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') as occurred_at_iso,
  organization_id, environment_id, type, schema_version, actor_type, actor_id, subject_type, subject_id,
  subject_sequence::text, sequence::text, channel_id, data, changes, correlation_id, causation_id, is_test`;

/** One event as an envelope, inside the current scope. */
export async function loadEnvelope(eventId: string): Promise<EventEnvelope | null> {
  const result = await db.execute<EventRow>(
    sql`select ${EVENT_COLUMNS} from domain_event where id = ${eventId}::uuid limit 1`,
  );
  const row = result.rows[0];
  return row ? toEnvelope(row) : null;
}

type DeliveryRow = typeof schema.webhookDelivery.$inferSelect;

/** A replay of `original`: a new delivery whose body is re-shaped with the endpoint's current config. */
export async function createReplayDelivery(
  original: DeliveryRow,
  endpoint: typeof schema.webhookEndpoint.$inferSelect,
  jobId: string | null,
): Promise<string> {
  const envelope = original.domain_event_id ? await loadEnvelope(original.domain_event_id) : null;
  const shaped = envelope ? shape(envelope, endpoint) : null;
  const [row] = await db
    .insert(schema.webhookDelivery)
    .values({
      webhook_endpoint_id: endpoint.id,
      kind: 'replay',
      domain_event_id: original.domain_event_id,
      event_type: original.event_type,
      subject_type: original.subject_type,
      subject_id: original.subject_id,
      subject_sequence: original.subject_sequence,
      payload: shaped?.payload ?? original.payload,
      payload_bytes: shaped?.bytes ?? original.payload_bytes,
      status: 'pending',
      next_attempt_at: new Date(),
      replay_of_delivery_id: original.id,
      replay_job_id: jobId,
      correlation_id: original.correlation_id,
    })
    .returning({ id: schema.webhookDelivery.id });
  return (row as { id: string }).id;
}

/**
 * Runs one replay job (F04 §9.7.3): `deliveries` re-sends matching deliveries of the endpoint,
 * `events` re-matches `domain_event` rows of the range against the endpoint's subscriptions.
 * New deliveries are created in event order; the dispatcher sends them at ≤ `max_concurrency`.
 */
export async function runReplayJob(jobId: string, scope: Scope & { kind: 'environment' }) {
  return runInScope(scope, async () => {
    const [job] = await db
      .select()
      .from(schema.webhookReplayJob)
      .where(sql`${schema.webhookReplayJob.id} = ${jobId}`);
    if (job?.status !== 'pending') return;
    const [endpoint] = await db
      .select()
      .from(schema.webhookEndpoint)
      .where(sql`${schema.webhookEndpoint.id} = ${job.webhook_endpoint_id}`);
    if (!endpoint) return;
    const selector = job.selector as unknown as ReplaySelector;
    await db
      .update(schema.webhookReplayJob)
      .set({ status: 'running', started_at: new Date() })
      .where(sql`${schema.webhookReplayJob.id} = ${jobId}`);
    const types = selector.event_types ?? [];
    const typeMatches = (type: string) =>
      types.length === 0 || types.some((pattern) => subscriptionMatches(pattern, type));
    let enqueued = 0;

    if (selector.source === 'deliveries') {
      const originals = await db
        .select()
        .from(schema.webhookDelivery)
        .where(
          sql`${schema.webhookDelivery.webhook_endpoint_id} = ${endpoint.id}
            and ${schema.webhookDelivery.created_at} >= ${selector.from}::timestamptz
            and ${schema.webhookDelivery.created_at} < ${selector.to}::timestamptz
            and ${schema.webhookDelivery.kind} <> 'test'
            ${selector.statuses?.length ? sql`and ${schema.webhookDelivery.status} in ${selector.statuses}` : sql``}`,
        )
        .orderBy(
          sql`${schema.webhookDelivery.subject_sequence} nulls last`,
          schema.webhookDelivery.created_at,
        )
        .limit(MAX_REPLAY_ITEMS);
      for (const original of originals.filter((d) => typeMatches(d.event_type))) {
        await createReplayDelivery(original, endpoint, jobId);
        enqueued += 1;
      }
    } else {
      const subscriptions = await db
        .select()
        .from(schema.webhookSubscription)
        .where(sql`${schema.webhookSubscription.webhook_endpoint_id} = ${endpoint.id}`);
      const result = await db.execute<EventRow>(sql`
        select ${EVENT_COLUMNS} from domain_event
        where occurred_at >= ${selector.from}::timestamptz and occurred_at < ${selector.to}::timestamptz
          and is_test = false
        order by sequence nulls last, occurred_at, subject_sequence
        limit ${MAX_REPLAY_ITEMS}`);
      for (const row of result.rows) {
        const event = toEnvelope(row);
        if (!typeMatches(event.type)) continue;
        if (eventRegistry.get(event.type)?.webhookSubscribable === false) continue;
        const sensitive = eventRegistry.get(event.type)?.sensitive === true;
        const subscription = subscriptions.find((s) =>
          subscriptionMatches(s.event_type, event.type, { sensitive }),
        );
        if (!subscription) continue;
        if (subscription.filter) {
          const predicate = parsePredicate(subscription.filter);
          if (!evaluatePredicate(predicate, webhookEnvelope(event, endpoint.api_version))) continue;
        }
        const shaped = shape(event, endpoint);
        await db.insert(schema.webhookDelivery).values({
          webhook_endpoint_id: endpoint.id,
          kind: 'replay',
          domain_event_id: event.id,
          event_type: event.type,
          subject_type: event.subject.type,
          subject_id: event.subject.id,
          subject_sequence: event.subject_sequence,
          payload: shaped.payload,
          payload_bytes: shaped.bytes,
          status: 'pending',
          next_attempt_at: new Date(),
          replay_job_id: jobId,
          correlation_id: event.correlation_id,
        });
        enqueued += 1;
      }
    }
    await db
      .update(schema.webhookReplayJob)
      .set({
        status: enqueued === 0 ? 'completed' : 'running',
        total: enqueued,
        enqueued,
        finished_at: enqueued === 0 ? new Date() : null,
      })
      .where(sql`${schema.webhookReplayJob.id} = ${jobId}`);
  });
}

/** Marks running jobs whose deliveries have all finished as completed. */
export async function settleReplayJobs(scope: Scope & { kind: 'environment' }): Promise<number> {
  return runInScope(scope, async () => {
    const done = await db.execute(sql`
      update webhook_replay_job j set status = 'completed', finished_at = now()
      where j.status = 'running' and j.succeeded + j.failed >= j.enqueued
      returning j.id`);
    return done.rows.length;
  });
}

/** Pending replay jobs of all environments, claimed and run (the dispatcher loop calls this). */
export async function runPendingReplayJobs(): Promise<number> {
  const pending = await runCrossEnv('webhook_dispatch', async () => {
    const result = await db.execute<{
      id: string;
      environment_id: string;
      organization_id: string;
    }>(sql`
      select j.id, j.environment_id, e.organization_id
      from webhook_replay_job j join environment e on e.id = j.environment_id
      where j.status = 'pending' order by j.created_at limit 10`);
    return result.rows;
  });
  for (const job of pending) {
    await runReplayJob(job.id, {
      kind: 'environment',
      organizationId: job.organization_id,
      environmentId: job.environment_id,
    });
  }
  const running = await runCrossEnv('webhook_dispatch', async () => {
    const result = await db.execute<{ environment_id: string; organization_id: string }>(sql`
      select distinct j.environment_id, e.organization_id
      from webhook_replay_job j join environment e on e.id = j.environment_id
      where j.status = 'running'`);
    return result.rows;
  });
  for (const row of running) {
    await settleReplayJobs({
      kind: 'environment',
      organizationId: row.organization_id,
      environmentId: row.environment_id,
    });
  }
  return pending.length;
}

/** §7.4: a delivery held for a paused endpoint for more than 72 h fails ("expired while paused"). */
export async function expirePausedDeliveries(now: Date = new Date()): Promise<number> {
  const cutoff = new Date(now.getTime() - HELD_WHILE_PAUSED_MS).toISOString();
  return runCrossEnv('webhook_dispatch', async () => {
    const result = await db.execute(sql`
      update webhook_delivery d set status = 'failed', status_note = 'expired while paused'
      from webhook_endpoint e
      where e.id = d.webhook_endpoint_id and e.status = 'paused'
        and d.status = 'pending' and d.created_at < ${cutoff}::timestamptz
      returning d.id`);
    return result.rows.length;
  });
}

export type { EventRegistry };
