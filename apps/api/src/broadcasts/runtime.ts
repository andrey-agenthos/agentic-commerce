// F19 §8.14.1 sending a one-time email: take the audience once, then queue it into the message
// pipeline in batches. Exactly once per customer: a batch is queued in one transaction with the
// recipients marked, the broadcast row is locked while it happens, and the message's idempotency
// key `bct:{broadcast}:{customer}:1` is unique (BR-F19-124). The pipeline then sends each message
// once (automations/sending.ts: a message is committed as `sending` before the provider call).
import { decodePublicId } from '@commerce/contracts';
import { db, runCrossEnv, runInScope, schema, sql } from '@commerce/db';
import { emit } from '../attributes/support.js';
import type { AutomationDependencies } from '../automations/ports.js';
import { enqueueMessage, systemActor, type SendGuard } from '../automations/sending.js';
import { audienceMembers } from './eligibility.js';
import { broadcastId, setStatus, type BroadcastRow } from './store.js';

export const BROADCAST_TICK_JOB = 'automations.broadcast_tick';
export const DEFAULT_BATCH_SIZE = 200;

const PAUSED_RETRY_MS = 5 * 60 * 1000;
const SNAPSHOT_CHUNK = 5000;

/** `sending` with its audience taken; `failed` when an audience no longer exists. */
export async function startBroadcast(
  deps: AutomationDependencies,
  environmentId: string,
  row: BroadcastRow,
): Promise<BroadcastRow> {
  const now = deps.now();
  const actor = systemActor();
  let members: string[];
  try {
    members = await audienceMembers(environmentId, row.audience.include_segment_ids, now);
  } catch (error) {
    if ((error as { code?: unknown }).code !== 'NOT_FOUND') throw error;
    return setStatus(actor, row, 'failed', {}, now);
  }
  for (let start = 0; start < members.length; start += SNAPSHOT_CHUNK) {
    await db
      .insert(schema.broadcastRecipient)
      .values(
        members.slice(start, start + SNAPSHOT_CHUNK).map((customerId) => ({
          environment_id: environmentId,
          broadcast_id: row.id,
          customer_id: customerId,
        })),
      )
      .onConflictDoNothing();
  }
  const next = await setStatus(
    actor,
    row,
    'sending',
    { started_at: now, audience_snapshot_at: now, recipient_count: members.length },
    now,
  );
  await emit(actor, 'broadcast.started', next.id, {
    broadcast_id: broadcastId(next.id),
    recipient_count: members.length,
  });
  return next;
}

async function lockBroadcast(id: string, status: string): Promise<BroadcastRow | undefined> {
  const [row] = await db
    .select()
    .from(schema.broadcast)
    .where(sql`${schema.broadcast.id} = ${id}::uuid and ${schema.broadcast.status} = ${status}`)
    .limit(1)
    .for('update', { skipLocked: true });
  return row;
}

/**
 * The next batch of one broadcast, or its completion. A new batch waits while the pipeline still
 * has a batch of this email to hand out, so that other emails (an order confirmation) are not
 * stuck behind a large audience.
 */
export async function advanceBroadcast(
  deps: AutomationDependencies,
  environmentId: string,
  id: string,
  batchSize: number,
): Promise<number> {
  const row = await lockBroadcast(id, 'sending');
  if (!row?.template_id) return 0;
  const now = deps.now();
  const [backlog] = (
    await db.execute<{ n: string }>(sql`
      select count(*) as n from message
       where broadcast_id = ${row.id}::uuid and status = 'queued'
         and coalesce(scheduled_for, queued_at) <= ${now}`)
  ).rows;
  if (Number(backlog?.n ?? 0) >= batchSize) return 0;

  const waiting = await db.execute<{ customer_id: string }>(sql`
    select customer_id::text as customer_id from broadcast_recipient
     where broadcast_id = ${row.id}::uuid and queued_at is null
     order by customer_id limit ${batchSize}`);
  const actor = systemActor();
  for (const { customer_id: customerId } of waiting.rows) {
    await enqueueMessage(deps, actor, environmentId, {
      channel: 'email',
      messageClass: 'marketing',
      customerId,
      sourceType: 'broadcast',
      broadcastId: row.id,
      templateId: row.template_id,
      templateVersionId: row.template_version_id,
      topicId: row.topic_id,
      senderIdentityId: row.sender_identity_id,
      idempotencyKey: `bct:${row.id}:${customerId}:1`,
    });
  }
  if (waiting.rows.length > 0) {
    await db.execute(sql`
      update broadcast_recipient set queued_at = ${now}
       where broadcast_id = ${row.id}::uuid
         and customer_id in (${sql.join(
           waiting.rows.map((item) => sql`${item.customer_id}::uuid`),
           sql`, `,
         )})`);
    return waiting.rows.length;
  }
  const [open] = (
    await db.execute<{ n: string }>(sql`
      select count(*) as n from message
       where broadcast_id = ${row.id}::uuid and status in ('queued', 'scheduled', 'sending')`)
  ).rows;
  if (Number(open?.n ?? 0) > 0) return 0;
  const done = await setStatus(actor, row, 'sent', { completed_at: now }, now);
  await emit(actor, 'broadcast.completed', done.id, {
    broadcast_id: broadcastId(done.id),
    recipient_count: done.recipient_count ?? 0,
  });
  return 0;
}

/** Checked right before each send: a paused email waits, a cancelled one never leaves. */
export function broadcastSendGuard(now: () => Date): SendGuard {
  return async (message) => {
    if (!message.broadcast_id) return null;
    const [row] = await db
      .select({ status: schema.broadcast.status })
      .from(schema.broadcast)
      .where(sql`${schema.broadcast.id} = ${message.broadcast_id}::uuid`)
      .limit(1);
    if (!row || row.status === 'cancelled') return { drop: 'broadcast_cancelled' };
    if (row.status === 'paused') {
      return { defer: new Date(now().getTime() + PAUSED_RETRY_MS), why: 'broadcast_paused' };
    }
    return null;
  };
}

/** Whether a scheduled or running one-time email still needs the audience (BR-F19-24). */
export async function audienceInUse(segmentRef: string): Promise<boolean> {
  const id = decodePublicId('seg', segmentRef);
  if (!id) return false;
  const found = await db.execute(sql`
    select 1 from broadcast
     where status = 'scheduled' and audience -> 'include_segment_ids' @> ${JSON.stringify([id])}::jsonb
     limit 1`);
  return found.rows.length > 0;
}

/** Every environment with a due or running one-time email, each in its own scope. */
export async function broadcastTick(
  deps: AutomationDependencies,
  batchSize = DEFAULT_BATCH_SIZE,
): Promise<number> {
  const now = deps.now();
  const environments = await runCrossEnv('broadcast_tick', async () => {
    const found = await db.execute<{ id: string; organization_id: string }>(sql`
      select distinct e.id, e.organization_id from broadcast b
        join environment e on e.id = b.environment_id
       where b.status = 'sending' or (b.status = 'scheduled' and b.send_at <= ${now})
       limit 500`);
    return found.rows;
  });
  let queued = 0;
  for (const environment of environments) {
    const scope = {
      kind: 'environment' as const,
      organizationId: environment.organization_id,
      environmentId: environment.id,
    };
    const due = await runInScope(scope, () =>
      db.execute<{ id: string }>(sql`
        select id::text as id from broadcast
         where status = 'scheduled' and send_at <= ${now} order by send_at limit 50`),
    );
    for (const { id } of due.rows) {
      await runInScope(scope, async () => {
        const row = await lockBroadcast(id, 'scheduled');
        if (row) await startBroadcast(deps, environment.id, row);
      });
    }
    const sending = await runInScope(scope, () =>
      db.execute<{ id: string }>(sql`
        select id::text as id from broadcast where status = 'sending' order by started_at limit 50`),
    );
    for (const { id } of sending.rows) {
      queued += await runInScope(scope, () =>
        advanceBroadcast(deps, environment.id, id, batchSize),
      );
    }
  }
  return queued;
}
