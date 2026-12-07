import { ApiError, decodePublicId, encodePublicId } from '@commerce/contracts';
import { and, db, eq, isNull, schema, sql } from '@commerce/db';
import { emitEvent } from '@commerce/events';
import { actorOf, invalid, notFound, type EventContext } from '../attributes/support.js';
import type { OperationContext } from '../gateway/handlers.js';

// Shared helpers of the payments module (F16): public ids, lookups, actor columns.

export const pgcId = (id: string) => encodePublicId('pgc', id);
export const cpyId = (id: string) => encodePublicId('cpy', id);
export const chnId = (id: string) => encodePublicId('chn', id);
export const txnId = (id: string) => encodePublicId('txn', id);
export const txvId = (id: string) => encodePublicId('txv', id);
export const appId = (id: string) => encodePublicId('app', id);
export const icnId = (id: string) => encodePublicId('icn', id);
export const astId = (id: string) => encodePublicId('ast', id);
export const cgrId = (id: string) => encodePublicId('cgr', id);
export const chkId = (id: string) => encodePublicId('chk', id);
export const ordId = (id: string) => encodePublicId('ord', id);
export const cusId = (id: string) => encodePublicId('cus', id);

export const iso = (value: Date | string | null | undefined) =>
  value === null || value === undefined ? null : new Date(value).toISOString();

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** A public id of `prefix` or a bare uuid → the uuid; undefined otherwise. */
export function uuidOf(prefix: string, ref: string): string | undefined {
  return decodePublicId(prefix, ref) ?? (UUID.test(ref) ? ref.toLowerCase() : undefined);
}

export const actorColumns = (context: OperationContext) => ({
  updated_by_type: context.principal.actor.type,
  updated_by_id: context.principal.actor.id,
});

export const createdColumns = (context: OperationContext) => ({
  created_by_type: context.principal.actor.type,
  created_by_id: context.principal.actor.id,
  ...actorColumns(context),
});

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

export type ChannelRow = typeof schema.channel.$inferSelect;

/** `chn_…`, a raw uuid or a channel slug → the channel (NOT_FOUND names the field). */
export async function findChannel(ref: string, field = 'channel_id'): Promise<ChannelRow> {
  const id = uuidOf('chn', ref);
  const where = id ? eq(schema.channel.id, id) : eq(schema.channel.slug, ref);
  const [row] = await db.select().from(schema.channel).where(where).limit(1);
  if (!row) throw notFound(field);
  return row;
}

/** The countries a channel sells to (F05 `channel_country`). */
export async function channelCountries(channelId: string): Promise<Set<string>> {
  const rows = await db
    .select({ code: schema.channelCountry.country_code })
    .from(schema.channelCountry)
    .where(eq(schema.channelCountry.channel_id, channelId));
  return new Set(rows.map((row) => row.code));
}

export type GatewayRow = schema.PaymentGatewayConfigRow;

/** `pgc_…` → the gateway that is not deleted (NOT_FOUND names the field). */
export async function findGateway(
  environmentId: string,
  ref: string,
  options: { lock?: boolean; field?: string; includeDeleted?: boolean } = {},
): Promise<GatewayRow> {
  const id = uuidOf('pgc', ref);
  if (id === undefined) throw notFound(options.field);
  const query = db
    .select()
    .from(schema.paymentGatewayConfig)
    .where(
      and(
        eq(schema.paymentGatewayConfig.environment_id, environmentId),
        eq(schema.paymentGatewayConfig.id, id),
        options.includeDeleted ? sql`true` : isNull(schema.paymentGatewayConfig.deleted_at),
      ),
    )
    .limit(1);
  const [row] = await (options.lock ? query.for('update') : query);
  if (!row) throw notFound(options.field);
  return row;
}

/** Decodes a list of public ids of one prefix; INVALID names the index. */
export function decodeIds(prefix: string, refs: readonly string[], field: string): string[] {
  const out: string[] = [];
  for (const [index, ref] of refs.entries()) {
    const id = uuidOf(prefix, ref);
    if (id === undefined) throw invalid(`${field}[${String(index)}]`, 'invalid_id');
    if (!out.includes(id)) out.push(id);
  }
  return out;
}

export const idList = (ids: readonly string[]) =>
  sql.join(
    ids.map((id) => sql`${id}::uuid`),
    sql`, `,
  );

export function permissionDenied(required: string[]): ApiError {
  return new ApiError({ code: 'PERMISSION_DENIED', details: { required } });
}

/** Emits a payments event through the outbox (S-10), with the channel and test flag when known. */
export async function emitPayment(
  context: EventContext,
  type: string,
  subjectId: string,
  data: unknown,
  options: {
    changes?: Record<string, [unknown, unknown]>;
    channelId?: string;
    isTest?: boolean;
  } = {},
): Promise<void> {
  await emitEvent({
    type,
    subject: { id: subjectId },
    data,
    ...(options.changes && Object.keys(options.changes).length > 0
      ? { changes: options.changes }
      : {}),
    ...(options.channelId === undefined ? {} : { channelId: options.channelId }),
    ...(options.isTest === undefined ? {} : { isTest: options.isTest }),
    actor: actorOf(context),
    ...(context.via ? { actorVia: context.via } : {}),
    correlationId: context.requestId,
  });
}
