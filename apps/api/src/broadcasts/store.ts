// F19 §5.16 the one-time email row: lookup, presentation and the status changes with their event.
import {
  decodePublicId,
  encodePublicId,
  type Broadcast,
  type BroadcastStatus,
} from '@commerce/contracts';
import { db, eq, schema } from '@commerce/db';
import { emit, notFound, type EventContext } from '../attributes/support.js';

export type BroadcastRow = schema.BroadcastRow;

export const broadcastId = (id: string) => encodePublicId('bct', id);

export async function findBroadcast(ref: string, lock = false): Promise<BroadcastRow> {
  const id = decodePublicId('bct', ref);
  if (!id) throw notFound('id');
  const query = db.select().from(schema.broadcast).where(eq(schema.broadcast.id, id)).limit(1);
  const [row] = await (lock ? query.for('update') : query);
  if (!row) throw notFound('id');
  return row;
}

export function presentBroadcast(row: BroadcastRow): Broadcast {
  const iso = (at: Date | null) => at?.toISOString() ?? null;
  return {
    id: broadcastId(row.id),
    name: row.name,
    status: row.status,
    audience: {
      include_segment_ids: row.audience.include_segment_ids.map((id) => encodePublicId('seg', id)),
    },
    template_id: row.template_id ? encodePublicId('tpl', row.template_id) : null,
    template_version_id: row.template_version_id
      ? encodePublicId('tpv', row.template_version_id)
      : null,
    sender_identity_id: row.sender_identity_id
      ? encodePublicId('sid', row.sender_identity_id)
      : null,
    topic_id: row.topic_id ? encodePublicId('stp', row.topic_id) : null,
    send_mode: row.send_mode,
    send_at: iso(row.send_at),
    recipient_count: row.recipient_count,
    started_at: iso(row.started_at),
    completed_at: iso(row.completed_at),
    cancelled_at: iso(row.cancelled_at),
    created_at: row.created_at.toISOString(),
    updated_at: row.updated_at.toISOString(),
    version: row.version,
  };
}

export async function updateBroadcast(
  row: BroadcastRow,
  values: Partial<typeof schema.broadcast.$inferInsert>,
  now: Date,
): Promise<BroadcastRow> {
  const [next] = await db
    .update(schema.broadcast)
    .set({ updated_at: now, ...values, version: row.version + 1 })
    .where(eq(schema.broadcast.id, row.id))
    .returning();
  if (!next) throw new Error('The broadcast row vanished.');
  return next;
}

/** A new status, announced by `broadcast.status_changed` in the same transaction. */
export async function setStatus(
  actor: EventContext,
  row: BroadcastRow,
  status: BroadcastStatus,
  values: Partial<typeof schema.broadcast.$inferInsert>,
  now: Date,
): Promise<BroadcastRow> {
  const next = await updateBroadcast(row, { ...values, status }, now);
  await emit(actor, 'broadcast.status_changed', next.id, {
    broadcast_id: broadcastId(next.id),
    old_status: row.status,
    new_status: status,
  });
  return next;
}
