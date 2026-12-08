import {
  ApiError,
  CONSUMER_KEYS,
  decodePublicId,
  encodePublicId,
  maskPersonalData,
  REPLAYABLE_CONSUMERS,
  resolveList,
  type apiRequestLogGet,
  type apiRequestLogList,
  type DomainEventView,
  type domainEventGet,
  type domainEventList,
  type EventConsumerView,
  type eventConsumerList,
  type eventConsumerReplay,
  type ListSpec,
  type RequestLog,
} from '@commerce/contracts';
import { db, schema, sql, type SQL } from '@commerce/db';
import { writeAudit } from '../attributes/support.js';
import type { AuditWriter } from '../audit/ports.js';
import type { OperationContext, OperationHandler } from '../gateway/handlers.js';
import { buildPage, keysetWhere, orderBy, type SortColumns } from '../lists/index.js';

export type DeveloperLogsDependencies = { audit: AuditWriter };

type LogRow = typeof schema.apiRequestLog.$inferSelect;
type EventRow = typeof schema.domainEvent.$inferSelect;
type CursorRow = typeof schema.eventConsumerCursor.$inferSelect;

const iso = (value: Date | string) => new Date(value).toISOString();
const and = (parts: SQL[]) => sql.join(parts, sql` and `);

function environmentOf(context: OperationContext) {
  if (!context.environment) throw new ApiError({ code: 'ENVIRONMENT_REQUIRED' });
  return context.environment;
}

function invalid(field: string, reason: string): ApiError {
  return new ApiError({ code: 'INVALID', field, details: { reason } });
}

/** A public id of the prefix, or a raw UUID; anything else is not a reference. */
function uuidOf(prefix: string, value: string, field: string): string {
  const decoded = decodePublicId(prefix, value);
  if (decoded) return decoded;
  if (/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value)) return value;
  throw invalid(field, 'invalid_id');
}

/** §8.19: personal data is shown only to who holds `developer_logs:read_payloads` and `customers:read`. */
function canSeePii(context: OperationContext): boolean {
  const held = context.principal.permissions;
  return held.has('developer_logs:read_payloads') && held.has('customers:read');
}

function presentLog(row: LogRow): RequestLog {
  return {
    id: encodePublicId('req', row.id),
    surface: row.surface,
    operation: row.operation,
    http_method: row.http_method,
    path: row.path,
    api_version: row.api_version,
    status_code: row.status_code,
    error_code: row.error_code,
    duration_ms: row.duration_ms,
    query_cost: row.query_cost,
    rate_limited: row.rate_limited,
    credential_type: row.credential_type,
    credential_id: row.credential_id,
    user_account_id: row.user_account_id,
    mcp_session_id: row.mcp_session_id,
    channel_id: row.channel_id === null ? null : encodePublicId('chn', row.channel_id),
    client_request_id: row.client_request_id,
    idempotency_key: row.idempotency_key,
    ip: row.ip,
    user_agent: row.user_agent,
    origin: row.origin,
    sampled_reason: row.sampled_reason,
    started_at: iso(row.started_at),
  };
}

function presentEvent(row: EventRow, pii: boolean): DomainEventView {
  return {
    id: encodePublicId('evt', row.id),
    type: row.type,
    schema_version: row.schema_version,
    occurred_at: iso(row.occurred_at),
    sequence: row.sequence,
    actor: { type: row.actor_type, id: row.actor_id },
    subject: { type: row.subject_type, id: row.subject_id },
    channel_id: row.channel_id === null ? null : encodePublicId('chn', row.channel_id),
    data: pii ? row.data : maskPersonalData(row.data),
    changes:
      row.changes === null
        ? null
        : pii
          ? row.changes
          : (maskPersonalData(row.changes) as Record<string, unknown>),
    correlation_id: row.correlation_id,
    is_test: row.is_test,
    published_at: row.published_at === null ? null : iso(row.published_at),
  };
}

const LOG_LIST: ListSpec = { sortable: ['started_at'] };
const LOG_COLUMNS: SortColumns = { id: sql`id`, started_at: sql`started_at` };
const EVENT_LIST: ListSpec = { sortable: ['occurred_at'] };
const EVENT_COLUMNS: SortColumns = { id: sql`id`, occurred_at: sql`occurred_at` };

const newestFirst = (field: string) => [
  { field, direction: 'desc' as const, nulls: 'last' as const },
  { field: 'id', direction: 'desc' as const, nulls: 'last' as const },
];

async function latestSequence(environmentId: string): Promise<number> {
  const rows = await db.execute<{ last_sequence: string | null }>(sql`
    select last_sequence from event_sequence_counter where environment_id = ${environmentId}::uuid`);
  return Number(rows.rows[0]?.last_sequence ?? 0);
}

function presentCursor(key: string, row: CursorRow | undefined, latest: number): EventConsumerView {
  const last = row?.last_sequence ?? 0;
  return {
    consumer_key: key,
    status: row?.status ?? 'active',
    last_sequence: last,
    latest_sequence: latest,
    lag: Math.max(0, latest - last),
    last_event_at: row?.last_event_at ? iso(row.last_event_at) : null,
    error_count: row?.error_count ?? 0,
    last_error: row?.last_error ?? null,
    dead_letter_count: row?.dead_letter_count ?? 0,
    replay_from_sequence: row?.replay_from_sequence ?? null,
    replay_to_sequence: row?.replay_to_sequence ?? null,
  };
}

export function developerLogsHandlers(deps: DeveloperLogsDependencies) {
  return {
    logList: (async (input, context) => {
      const environment = environmentOf(context);
      const list = resolveList(input, LOG_LIST);
      const sort = list.sort.length > 1 ? list.sort : newestFirst('started_at');
      const cursorQuery = {
        op: 'api_request_log.list',
        filter: { ...input, first: undefined, after: undefined },
        search: list.search,
        channel: undefined,
        sort,
      };
      const after = list.after ? context.cursors.verify(list.after, cursorQuery) : undefined;
      const where: SQL[] = [sql`environment_id = ${environment.id}`];
      if (input.status_code !== undefined) where.push(sql`status_code = ${input.status_code}`);
      if (input.error_code) where.push(sql`error_code = ${input.error_code}`);
      if (input.operation) where.push(sql`operation = ${input.operation}`);
      if (input.surface) where.push(sql`surface = ${input.surface}`);
      if (input.credential_id) {
        where.push(sql`credential_id::text = ${input.credential_id}`);
      }
      if (input.request_id) {
        where.push(sql`id = ${uuidOf('req', input.request_id, 'request_id')}::uuid`);
      }
      if (input.client_request_id) {
        where.push(sql`client_request_id = ${input.client_request_id}`);
      }
      if (input.mcp_session_id) where.push(sql`mcp_session_id::text = ${input.mcp_session_id}`);
      if (input.started_from) where.push(sql`started_at >= ${input.started_from}::timestamptz`);
      if (input.started_to) where.push(sql`started_at < ${input.started_to}::timestamptz`);
      if (after) where.push(keysetWhere(sort, after, LOG_COLUMNS));
      const rows = await db
        .select()
        .from(schema.apiRequestLog)
        .where(and(where))
        .orderBy(orderBy(sort, LOG_COLUMNS))
        .limit(list.first + 1);
      const page = buildPage(rows, { ...list, sort }, cursorQuery, context.cursors);
      return { ...page, items: page.items.map(presentLog) };
    }) satisfies OperationHandler<typeof apiRequestLogList>,

    logGet: (async (input, context) => {
      const environment = environmentOf(context);
      const [row] = await db
        .select()
        .from(schema.apiRequestLog)
        .where(
          sql`${schema.apiRequestLog.id} = ${uuidOf('req', input.id, 'id')}
            and ${schema.apiRequestLog.environment_id} = ${environment.id}`,
        )
        .limit(1);
      if (!row) throw new ApiError({ code: 'NOT_FOUND', field: 'id' });
      const pii = canSeePii(context);
      const show = (body: unknown) => (body === null || pii ? body : maskPersonalData(body));
      return {
        ...presentLog(row),
        request_body: show(row.request_body),
        response_body: show(row.response_body),
      };
    }) satisfies OperationHandler<typeof apiRequestLogGet>,

    eventList: (async (input, context) => {
      const environment = environmentOf(context);
      const list = resolveList(input, EVENT_LIST);
      const sort = list.sort.length > 1 ? list.sort : newestFirst('occurred_at');
      const cursorQuery = {
        op: 'domain_event.list',
        filter: { ...input, first: undefined, after: undefined },
        search: list.search,
        channel: undefined,
        sort,
      };
      const after = list.after ? context.cursors.verify(list.after, cursorQuery) : undefined;
      const where: SQL[] = [sql`environment_id = ${environment.id}`];
      if (input.type) {
        where.push(
          input.type.endsWith('*')
            ? sql`type like ${`${input.type.slice(0, -1).replace(/[\\%_]/g, '\\$&')}%`}`
            : sql`type = ${input.type}`,
        );
      }
      if (input.subject_id) where.push(sql`subject_id::text = ${input.subject_id}`);
      if (input.actor_type) where.push(sql`actor_type = ${input.actor_type}`);
      if (input.actor_id) where.push(sql`actor_id::text = ${input.actor_id}`);
      if (input.correlation_id) where.push(sql`correlation_id = ${input.correlation_id}`);
      if (input.channel_id) {
        where.push(sql`channel_id = ${uuidOf('chn', input.channel_id, 'channel_id')}::uuid`);
      }
      if (input.is_test !== undefined) where.push(sql`is_test = ${input.is_test}`);
      if (input.occurred_from) where.push(sql`occurred_at >= ${input.occurred_from}::timestamptz`);
      if (input.occurred_to) where.push(sql`occurred_at < ${input.occurred_to}::timestamptz`);
      if (after) where.push(keysetWhere(sort, after, EVENT_COLUMNS));
      const rows = await db
        .select()
        .from(schema.domainEvent)
        .where(and(where))
        .orderBy(orderBy(sort, EVENT_COLUMNS))
        .limit(list.first + 1);
      const page = buildPage(rows, { ...list, sort }, cursorQuery, context.cursors);
      const pii = context.principal.permissions.has('developer_logs:read_payloads');
      return { ...page, items: page.items.map((row) => presentEvent(row, pii)) };
    }) satisfies OperationHandler<typeof domainEventList>,

    eventGet: (async (input, context) => {
      const environment = environmentOf(context);
      const id = uuidOf('evt', input.id, 'id');
      const [row] = await db
        .select()
        .from(schema.domainEvent)
        .where(
          sql`${schema.domainEvent.id} = ${id}
            and ${schema.domainEvent.environment_id} = ${environment.id}`,
        )
        .limit(1);
      if (!row) throw new ApiError({ code: 'NOT_FOUND', field: 'id' });
      const cursors = await db
        .select()
        .from(schema.eventConsumerCursor)
        .where(sql`${schema.eventConsumerCursor.environment_id} = ${environment.id}`);
      const deliveries = await db
        .select({
          id: schema.webhookDelivery.id,
          endpoint: schema.webhookDelivery.webhook_endpoint_id,
          status: schema.webhookDelivery.status,
        })
        .from(schema.webhookDelivery)
        .where(
          sql`${schema.webhookDelivery.environment_id} = ${environment.id}
            and ${schema.webhookDelivery.domain_event_id} = ${id}`,
        );
      const pii = context.principal.permissions.has('developer_logs:read_payloads');
      return {
        ...presentEvent(row, pii),
        // Processed per the cursor's low watermark; parked events stay in the consumer's queue.
        consumers: cursors.map((cursor) => ({
          consumer_key: cursor.consumer_key,
          processed: row.sequence !== null && cursor.last_sequence >= row.sequence,
        })),
        deliveries: deliveries.map((delivery) => ({
          id: encodePublicId('whd', delivery.id),
          endpoint_id: encodePublicId('whe', delivery.endpoint),
          status: delivery.status,
        })),
      };
    }) satisfies OperationHandler<typeof domainEventGet>,

    consumerList: (async (_input, context) => {
      const environment = environmentOf(context);
      const rows = await db
        .select()
        .from(schema.eventConsumerCursor)
        .where(sql`${schema.eventConsumerCursor.environment_id} = ${environment.id}`);
      const latest = await latestSequence(environment.id);
      const byKey = new Map(rows.map((row) => [row.consumer_key, row]));
      const keys = [...new Set([...CONSUMER_KEYS, ...byKey.keys()])].sort();
      return { items: keys.map((key) => presentCursor(key, byKey.get(key), latest)) };
    }) satisfies OperationHandler<typeof eventConsumerList>,

    consumerReplay: (async (input, context) => {
      const environment = environmentOf(context);
      if (!(REPLAYABLE_CONSUMERS as readonly string[]).includes(input.consumer_key)) {
        throw invalid('consumer_key', 'not_replayable');
      }
      const from = new Date(input.from);
      // Events are kept 90 days (§5.10); a replay cannot start before that.
      if (from.getTime() < Date.now() - 90 * 24 * 3600_000) {
        throw invalid('from', 'outside_retention');
      }
      const bounds = await db.execute<{ first: string | null }>(sql`
        select min(sequence) as first from domain_event
         where environment_id = ${environment.id} and sequence is not null
           and occurred_at >= ${from.toISOString()}::timestamptz`);
      const latest = await latestSequence(environment.id);
      const first =
        bounds.rows[0]?.first === null || bounds.rows[0] === undefined
          ? null
          : Number(bounds.rows[0].first);
      const replaying = first !== null && first <= latest;
      const actor = context.principal.actor;
      const [row] = await db
        .insert(schema.eventConsumerCursor)
        .values({
          environment_id: environment.id,
          consumer_key: input.consumer_key,
          last_sequence: replaying ? first - 1 : latest,
          status: replaying ? 'replaying' : 'active',
          replay_from_sequence: replaying ? first : null,
          replay_to_sequence: replaying ? latest : null,
          replay_requested_by_type: actor.type,
          replay_requested_by_id: actor.id,
        })
        .onConflictDoUpdate({
          target: [
            schema.eventConsumerCursor.environment_id,
            schema.eventConsumerCursor.consumer_key,
          ],
          set: {
            last_sequence: replaying ? first - 1 : sql`event_consumer_cursor.last_sequence`,
            status: replaying ? 'replaying' : sql`event_consumer_cursor.status`,
            replay_from_sequence: replaying ? first : null,
            replay_to_sequence: replaying ? latest : null,
            replay_requested_by_type: actor.type,
            replay_requested_by_id: actor.id,
            updated_at: new Date(),
          },
        })
        .returning();
      await writeAudit(deps.audit, context, {
        operation: 'event_consumer.replay',
        action: 'execute',
        resource: {
          type: 'event_consumer_cursor',
          id: environment.id,
          display: input.consumer_key,
        },
        context: { consumer_key: input.consumer_key, from: input.from, from_sequence: first },
      });
      return presentCursor(input.consumer_key, row, latest);
    }) satisfies OperationHandler<typeof eventConsumerReplay>,
  };
}
