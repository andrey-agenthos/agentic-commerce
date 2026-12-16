import { ApiError, decodePublicId, encodePublicId } from '@commerce/contracts';
import { and, db, eq, schema, sql, type ActorType } from '@commerce/db';
import { emitEvent } from '@commerce/events';
import { actorOf, invalid, notFound, type EventContext } from '../attributes/support.js';
import type { OperationContext } from '../gateway/handlers.js';
import type { OrderDependencies } from './ports.js';

// Shared helpers of the orders module (F18): public ids, lookups, the channel guard, timeline rows
// and the event wrapper (order events are channel-scoped, 03 R-46).

export type OrderRow = schema.SalesOrderRow;
export type ChannelRow = typeof schema.channel.$inferSelect;

export const ordId = (id: string) => encodePublicId('ord', id);
export const orlId = (id: string) => encodePublicId('orl', id);
export const oevId = (id: string) => encodePublicId('oev', id);
export const odiId = (id: string) => encodePublicId('odi', id);
export const chnId = (id: string) => encodePublicId('chn', id);
export const cusId = (id: string) => encodePublicId('cus', id);
export const varId = (id: string) => encodePublicId('var', id);
export const prdId = (id: string) => encodePublicId('prd', id);
export const astId = (id: string) => encodePublicId('ast', id);
export const whsId = (id: string) => encodePublicId('wh', id);
export const shmId = (id: string) => encodePublicId('shm', id);
export const txnId = (id: string) => encodePublicId('txn', id);
export const fulId = (id: string) => encodePublicId('ful', id);

export const iso = (value: Date | string | null | undefined): string | null =>
  value === null || value === undefined ? null : new Date(value).toISOString();

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** A public id of `prefix` or a bare uuid → the uuid; undefined otherwise. */
export function uuidOf(prefix: string, ref: string): string | undefined {
  return decodePublicId(prefix, ref) ?? (UUID.test(ref) ? ref.toLowerCase() : undefined);
}

export const actorColumns = (context: EventContext) => ({
  updated_by_type: context.principal.actor.type as ActorType,
  updated_by_id: context.principal.actor.id,
});

/** The channels the caller may see; null = all (BR-F04-46, key `channel_ids`). */
export async function allowedChannels(
  deps: Pick<OrderDependencies, 'channels'>,
  context: OperationContext,
): Promise<ReadonlySet<string> | null> {
  return deps.channels.allowed(context);
}

/** `chn_…`, a raw uuid or a slug → the channel (NOT_FOUND names the field). */
export async function findChannel(ref: string, field = 'channel_id'): Promise<ChannelRow> {
  const id = uuidOf('chn', ref);
  const where = id ? eq(schema.channel.id, id) : eq(schema.channel.slug, ref);
  const [row] = await db.select().from(schema.channel).where(where).limit(1);
  if (!row) throw notFound(field);
  return row;
}

export async function channelsById(ids: readonly string[]): Promise<Map<string, ChannelRow>> {
  const unique = [...new Set(ids)];
  if (unique.length === 0) return new Map();
  const rows = await db
    .select()
    .from(schema.channel)
    .where(sql`${schema.channel.id} in (${idList(unique)})`);
  return new Map(rows.map((row) => [row.id, row]));
}

export const idList = (ids: readonly string[]) =>
  sql.join(
    ids.map((id) => sql`${id}::uuid`),
    sql`, `,
  );

/**
 * `ord_…`, `#1042`, `number:1042` or `ext:<external_reference>` → the order. An order of a channel
 * the caller may not see is NOT_FOUND (AC-F18-36), exactly like a missing one.
 */
export async function findOrder(
  deps: Pick<OrderDependencies, 'channels'>,
  context: OperationContext,
  environmentId: string,
  ref: string,
  options: { lock?: boolean; field?: string; includeDrafts?: boolean } = {},
): Promise<OrderRow> {
  let where;
  if (ref.startsWith('#')) where = eq(schema.salesOrder.number, ref.slice(1));
  else if (ref.startsWith('number:')) where = eq(schema.salesOrder.number, ref.slice(7));
  else if (ref.startsWith('ext:')) where = eq(schema.salesOrder.external_reference, ref.slice(4));
  else {
    const id = uuidOf('ord', ref);
    if (id === undefined) throw notFound(options.field ?? 'id');
    where = eq(schema.salesOrder.id, id);
  }
  const query = db
    .select()
    .from(schema.salesOrder)
    .where(and(eq(schema.salesOrder.environment_id, environmentId), where))
    .limit(1);
  const [row] = await (options.lock ? query.for('update') : query);
  if (!row) throw notFound(options.field ?? 'id');
  if (row.status === 'draft' && options.includeDrafts !== true)
    throw notFound(options.field ?? 'id');
  const allowed = await deps.channels.allowed(context);
  if (allowed !== null && !allowed.has(row.channel_id)) throw notFound(options.field ?? 'id');
  return row;
}

/** Appends one timeline row (§5.4) in the caller's transaction. */
export async function recordEvent(
  context: EventContext,
  order: Pick<OrderRow, 'id' | 'environment_id'>,
  type: schema.OrderEventType,
  fields: Partial<Omit<typeof schema.orderEvent.$inferInsert, 'order_id' | 'type'>> = {},
): Promise<schema.OrderEventRow> {
  const [row] = await db
    .insert(schema.orderEvent)
    .values({
      environment_id: order.environment_id,
      order_id: order.id,
      type,
      actor_type: context.principal.actor.type as ActorType,
      actor_id: context.principal.actor.id,
      ...fields,
    })
    .returning();
  return row as schema.OrderEventRow;
}

/** Emits an order-family event through the outbox (S-10) with its channel (channel-scoped). */
export async function emitOrder(
  context: EventContext,
  type: string,
  subjectId: string,
  data: unknown,
  options: { channelId: string; changes?: Record<string, [unknown, unknown]>; isTest?: boolean },
): Promise<void> {
  await emitEvent({
    type,
    subject: { id: subjectId },
    data,
    ...(options.changes && Object.keys(options.changes).length > 0
      ? { changes: options.changes }
      : {}),
    channelId: options.channelId,
    ...(options.isTest === undefined ? {} : { isTest: options.isTest }),
    actor: actorOf(context),
    ...(context.via ? { actorVia: context.via } : {}),
    correlationId: context.requestId,
  });
}

/** The Postgres error code behind a driver error (unwrapping causes), e.g. `23505`. */
export function pgCode(error: unknown): string | undefined {
  let current: unknown = error;
  for (let depth = 0; depth < 4 && current !== null && typeof current === 'object'; depth += 1) {
    const code = (current as { code?: unknown }).code;
    if (typeof code === 'string' && /^\d{5}$/.test(code)) return code;
    current = (current as { cause?: unknown }).cause;
  }
  return undefined;
}

/** The constraint name behind a unique violation, when the driver reports it. */
export function pgConstraint(error: unknown): string | undefined {
  let current: unknown = error;
  for (let depth = 0; depth < 4 && current !== null && typeof current === 'object'; depth += 1) {
    const name = (current as { constraint?: unknown }).constraint;
    if (typeof name === 'string') return name;
    current = (current as { cause?: unknown }).cause;
  }
  return undefined;
}

export const unique = (field: string) => new ApiError({ code: 'UNIQUE', field });

export { invalid, notFound };
