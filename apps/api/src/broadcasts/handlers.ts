// F19 §9.6 one-time emails (slice F19.19 part 1).
import {
  ApiError,
  assertExpectedVersion,
  broadcastError,
  decodePublicId,
  resolveList,
  type broadcastCancel,
  type broadcastCreate,
  type broadcastDelete,
  type broadcastGet,
  type broadcastList,
  type broadcastPause,
  type broadcastPreviewAudience,
  type broadcastResume,
  type broadcastSchedule,
  type broadcastSendNow,
  type broadcastUnschedule,
  type broadcastUpdate,
  type Operation,
} from '@commerce/contracts';
import { db, eq, inArray, schema, sql } from '@commerce/db';
import type { z } from 'zod';
import { environmentOf, invalid, notFound, writeAudit } from '../attributes/support.js';
import { findTopic } from '../automations/consent.js';
import { inOrder, pageIds } from '../automations/list.js';
import type { AutomationDependencies } from '../automations/ports.js';
import type { DispatchEnvironment, MessageDispatcher } from '../automations/sending.js';
import type { OperationContext, OperationHandler } from '../gateway/handlers.js';
import { broadcastCounts, resultCounts } from '../results/counts.js';
import { assertSendable, templateUuid, tooSoon, assertTemplateExists } from './checks.js';
import { audienceMembers, checkEligibility } from './eligibility.js';
import { startBroadcast } from './runtime.js';
import {
  findBroadcast,
  presentBroadcast,
  setStatus,
  updateBroadcast,
  type BroadcastRow,
} from './store.js';

type In<O extends Operation> = z.output<O['input']>;
type Write = In<typeof broadcastUpdate>;

export function broadcastHandlers(deps: AutomationDependencies, dispatcher: MessageDispatcher) {
  const environmentFor = (context: OperationContext): DispatchEnvironment => {
    const environment = environmentOf(context);
    return {
      id: environment.id,
      organizationId: environment.organizationId,
      kind: environment.kind,
    };
  };

  const audit = (
    context: OperationContext,
    operation: string,
    action: 'create' | 'update' | 'delete' | 'execute',
    before: BroadcastRow | null,
    after: BroadcastRow | null,
  ) => {
    const row = after ?? before;
    return writeAudit(deps.audit, context, {
      operation,
      action,
      resource: { type: 'broadcast', id: row?.id ?? '', display: row?.name ?? '' },
      before,
      after,
    });
  };

  /** The audiences as uuids, each one saved and not deleted. */
  async function segmentIds(refs: readonly string[]): Promise<string[]> {
    const ids = refs.map((ref) => {
      const id = decodePublicId('seg', ref);
      if (!id) throw notFound('audience');
      return id;
    });
    if (ids.length === 0) return [];
    const found = await db
      .select({ id: schema.segment.id })
      .from(schema.segment)
      .where(sql`${inArray(schema.segment.id, ids)} and ${schema.segment.archived_at} is null`);
    if (found.length !== new Set(ids).size) throw notFound('audience');
    return [...new Set(ids)];
  }

  /** The columns an input sets. */
  async function values(context: OperationContext, input: Omit<Write, 'id' | 'expected_version'>) {
    const environment = environmentOf(context);
    const out: Partial<typeof schema.broadcast.$inferInsert> = {};
    if (input.name !== undefined) out.name = input.name;
    if (input.audience !== undefined) {
      out.audience = { include_segment_ids: await segmentIds(input.audience.include_segment_ids) };
    }
    if (input.template_id !== undefined) {
      if (input.template_id !== null) await assertTemplateExists(input.template_id);
      out.template_id = templateUuid(input.template_id);
    }
    if (input.sender_identity_id !== undefined) {
      if (input.sender_identity_id === null) out.sender_identity_id = null;
      else {
        const id = decodePublicId('sid', input.sender_identity_id);
        if (!id) throw invalid('sender_identity_id', 'unknown');
        out.sender_identity_id = id;
      }
    }
    if (input.topic_id !== undefined) {
      out.topic_id =
        input.topic_id === null
          ? null
          : (await findTopic(environment.id, input.topic_id, { field: 'topic_id' })).id;
    }
    if (input.send_mode !== undefined) out.send_mode = input.send_mode;
    if (input.send_at !== undefined) {
      out.send_at = input.send_at === null ? null : new Date(input.send_at);
    }
    return out;
  }

  const inState = (row: BroadcastRow, ...allowed: BroadcastRow['status'][]) => {
    if (!allowed.includes(row.status)) {
      throw broadcastError('BROADCAST_STATE', undefined, { status: row.status });
    }
  };
  /** A scheduled email can be changed until 5 minutes before its time (BR-F19-123). */
  const stillEditable = (row: BroadcastRow) => {
    inState(row, 'draft', 'scheduled');
    if (row.status === 'scheduled' && row.send_at && tooSoon(row.send_at, deps.now())) {
      throw broadcastError('BROADCAST_STATE', undefined, { status: row.status });
    }
  };

  const assertNotEmpty = async (environmentId: string, row: BroadcastRow) => {
    const members = await audienceMembers(
      environmentId,
      row.audience.include_segment_ids,
      deps.now(),
    );
    if (members.length === 0) throw broadcastError('BROADCAST_AUDIENCE_EMPTY', 'audience');
  };

  const setActor = (context: OperationContext) => ({
    updated_by_type: context.principal.actor.type,
    updated_by_id: context.principal.actor.id,
  });

  /** A status change asked for by someone, audited. */
  async function transition(
    context: OperationContext,
    ref: string,
    operation: string,
    from: BroadcastRow['status'][],
    to: BroadcastRow['status'],
    extra: Partial<typeof schema.broadcast.$inferInsert> = {},
  ): Promise<BroadcastRow> {
    environmentOf(context);
    const row = await findBroadcast(ref, true);
    inState(row, ...from);
    const next = await setStatus(context, row, to, { ...extra, ...setActor(context) }, deps.now());
    await audit(context, operation, 'execute', row, next);
    return next;
  }

  /** Unsent emails become due now: a resumed one is sent, a cancelled one is dropped. */
  const releaseUnsent = (row: BroadcastRow) =>
    db.execute(sql`
      update message set scheduled_for = ${deps.now()}, updated_at = ${deps.now()}
       where broadcast_id = ${row.id}::uuid and status in ('queued', 'scheduled')`);

  return {
    list: (async (input, context) => {
      environmentOf(context);
      const list = resolveList(input, {
        sortable: ['created_at'],
        defaultSort: [{ field: 'created_at', direction: 'desc' }],
      });
      const environment = environmentOf(context);
      const page = await pageIds(context, {
        op: 'broadcast.list',
        table: sql`broadcast`,
        list,
        columns: { id: sql`id`, created_at: sql`created_at` },
        where: sql`environment_id = ${environment.id}::uuid
          and ${input.status ? sql`status = ${input.status}` : sql`true`}`,
        filter: [input.status ?? null],
      });
      const rows = page.ids.length
        ? await db.select().from(schema.broadcast).where(inArray(schema.broadcast.id, page.ids))
        : [];
      const counts = await resultCounts('broadcast_id', page.ids);
      return {
        items: inOrder(page.ids, rows).map((row) => {
          const result = broadcastCounts(counts.get(row.id), row);
          return {
            ...presentBroadcast(row),
            summary: {
              sent: result.sent,
              clicked: result.clicked,
              orders: result.orders,
              revenue: result.revenue,
            },
          };
        }),
        page_info: page.page_info,
      };
    }) satisfies OperationHandler<typeof broadcastList>,

    get: (async (input, context) => {
      environmentOf(context);
      return presentBroadcast(await findBroadcast(input.id));
    }) satisfies OperationHandler<typeof broadcastGet>,

    create: (async (input, context) => {
      const environment = environmentOf(context);
      const [row] = await db
        .insert(schema.broadcast)
        .values({
          ...(await values(context, input)),
          environment_id: environment.id,
          name: input.name,
          created_by_type: context.principal.actor.type,
          created_by_id: context.principal.actor.id,
        })
        .returning();
      if (!row) throw new ApiError({ code: 'INTERNAL' });
      await audit(context, 'broadcast.create', 'create', null, row);
      return presentBroadcast(row);
    }) satisfies OperationHandler<typeof broadcastCreate>,

    update: (async (input, context) => {
      const environment = environmentFor(context);
      const before = await findBroadcast(input.id, true);
      assertExpectedVersion(before.version, input.expected_version);
      stillEditable(before);
      const changes = await values(context, input);
      let next = await updateBroadcast(before, { ...changes, ...setActor(context) }, deps.now());
      if (next.status === 'scheduled') {
        // Checked and pinned again, as when it was scheduled.
        if (!next.send_at || tooSoon(next.send_at, deps.now())) {
          throw broadcastError('BROADCAST_SCHEDULE_TOO_SOON', 'send_at');
        }
        const pin = await assertSendable(dispatcher, environment, next);
        await assertNotEmpty(environment.id, next);
        const [pinned] = await db
          .update(schema.broadcast)
          .set(pin)
          .where(eq(schema.broadcast.id, next.id))
          .returning();
        next = pinned ?? next;
      }
      await audit(context, 'broadcast.update', 'update', before, next);
      return presentBroadcast(next);
    }) satisfies OperationHandler<typeof broadcastUpdate>,

    delete: (async (input, context) => {
      environmentOf(context);
      const before = await findBroadcast(input.id, true);
      inState(before, 'draft');
      await db.delete(schema.broadcast).where(eq(schema.broadcast.id, before.id));
      await audit(context, 'broadcast.delete', 'delete', before, null);
      return { id: input.id, deleted: true as const };
    }) satisfies OperationHandler<typeof broadcastDelete>,

    previewAudience: (async (input, context) => {
      const environment = environmentFor(context);
      const ids = await segmentIds(input.audience.include_segment_ids);
      const topicRef = input.topic_id ?? 'key:promotions';
      const topic = await findTopic(environment.id, topicRef, { field: 'topic_id' });
      return checkEligibility(deps, dispatcher, environment, {
        members: await audienceMembers(environment.id, ids, deps.now()),
        topicId: topic.id,
        senderIdentityId: null,
      });
    }) satisfies OperationHandler<typeof broadcastPreviewAudience>,

    schedule: (async (input, context) => {
      const environment = environmentFor(context);
      const before = await findBroadcast(input.id, true);
      inState(before, 'draft');
      const sendAt = input.send_at ? new Date(input.send_at) : before.send_at;
      if (!sendAt) throw broadcastError('BROADCAST_INCOMPLETE', 'send_at');
      if (tooSoon(sendAt, deps.now())) {
        throw broadcastError('BROADCAST_SCHEDULE_TOO_SOON', 'send_at');
      }
      const pin = await assertSendable(dispatcher, environment, before);
      await assertNotEmpty(environment.id, before);
      const next = await setStatus(
        context,
        before,
        'scheduled',
        { ...pin, send_at: sendAt, send_mode: 'scheduled', ...setActor(context) },
        deps.now(),
      );
      await audit(context, 'broadcast.schedule', 'execute', before, next);
      return presentBroadcast(next);
    }) satisfies OperationHandler<typeof broadcastSchedule>,

    sendNow: (async (input, context) => {
      const environment = environmentFor(context);
      const before = await findBroadcast(input.id, true);
      inState(before, 'draft', 'scheduled');
      const pin = await assertSendable(dispatcher, environment, before);
      await assertNotEmpty(environment.id, before);
      const scheduled = await updateBroadcast(
        before,
        { ...pin, send_mode: 'immediate', send_at: deps.now(), ...setActor(context) },
        deps.now(),
      );
      const next = await startBroadcast(deps, environment.id, scheduled);
      await audit(context, 'broadcast.send_now', 'execute', before, next);
      return presentBroadcast(next);
    }) satisfies OperationHandler<typeof broadcastSendNow>,

    unschedule: (async (input, context) => {
      environmentOf(context);
      stillEditable(await findBroadcast(input.id, true));
      return presentBroadcast(
        await transition(context, input.id, 'broadcast.unschedule', ['scheduled'], 'draft', {
          template_version_id: null,
        }),
      );
    }) satisfies OperationHandler<typeof broadcastUnschedule>,

    pause: (async (input, context) =>
      presentBroadcast(
        await transition(context, input.id, 'broadcast.pause', ['sending'], 'paused'),
      )) satisfies OperationHandler<typeof broadcastPause>,

    resume: (async (input, context) => {
      const next = await transition(context, input.id, 'broadcast.resume', ['paused'], 'sending');
      await releaseUnsent(next);
      return presentBroadcast(next);
    }) satisfies OperationHandler<typeof broadcastResume>,

    cancel: (async (input, context) => {
      const next = await transition(
        context,
        input.id,
        'broadcast.cancel',
        ['scheduled', 'sending', 'paused'],
        'cancelled',
        { cancelled_at: deps.now() },
      );
      await releaseUnsent(next);
      return presentBroadcast(next);
    }) satisfies OperationHandler<typeof broadcastCancel>,
  };
}
