import {
  ApiError,
  assertExpectedVersion,
  decodePublicId,
  encodePublicId,
  eventRegistry,
  extensionPointRegistry,
  MAX_EXTENSION_TIMEOUT_MS,
  evaluatePredicate,
  parsePredicate,
  resolveList,
  type Predicate,
  type WebhookDelivery,
  type WebhookEndpoint,
  type ListSpec,
  type EventEnvelope,
  type webhookDeliveryGet,
  type webhookDeliveryList,
  type webhookDeliveryRetry,
  type webhookEndpointCreate,
  type webhookEndpointDelete,
  type webhookEndpointList,
  type webhookEndpointPause,
  type webhookEndpointReenable,
  type webhookEndpointResume,
  type webhookEndpointRevealSecret,
  type webhookEndpointRotateSecret,
  type webhookEndpointSendTest,
  type webhookEndpointUpdate,
  type webhookReplayJobCancel,
  type webhookReplayJobCreate,
  type webhookReplayJobList,
  type webhookSimulate,
} from '@commerce/contracts';
import { db, newId, schema, sql } from '@commerce/db';
import {
  checkTargetUrl,
  createReplayDelivery,
  EVENT_RETENTION_DAYS,
  generateWebhookSecret,
  loadEnvelope,
  MAX_REPLAY_ITEMS,
  httpSend,
  redactSignature,
  attempt,
  recordAttempt,
  shape,
  signatureHeader,
  subscriptionMatches,
  webhookEnvelope,
  type DispatchDeps,
} from '@commerce/events';
import type { z } from 'zod';
import { emit, writeAudit } from '../attributes/support.js';
import type { OperationContext } from '../gateway/handlers.js';
import { buildPage, keysetWhere, orderBy, type SortColumns } from '../lists/index.js';
import type { WebhookDependencies } from './ports.js';

type EndpointRow = typeof schema.webhookEndpoint.$inferSelect;
type SubscriptionRow = typeof schema.webhookSubscription.$inferSelect;
type DeliveryRow = typeof schema.webhookDelivery.$inferSelect;
type JobRow = typeof schema.webhookReplayJob.$inferSelect;
type Input<O extends { input: z.ZodType }> = z.output<O['input']>;

const RESERVED_HEADERS = /^(webhook-.*|content-type|content-length|host|user-agent)$/i;
const HEADER_NAME = /^[A-Za-z0-9-]{1,64}$/;
const DAY_MS = 86_400_000;

const invalid = (field: string, reason: string, details: Record<string, unknown> = {}) =>
  new ApiError({ code: 'INVALID', field, details: { reason, ...details } });
const notFound = () => new ApiError({ code: 'NOT_FOUND' });

function environmentOf(context: OperationContext) {
  if (!context.environment) throw new ApiError({ code: 'ENVIRONMENT_REQUIRED' });
  return context.environment;
}

function uuidOf(prefix: string, publicId: string): string {
  const id = decodePublicId(prefix, publicId);
  if (!id) throw notFound();
  return id;
}

const iso = (value: Date | null): string | null => (value ? value.toISOString() : null);

export function presentEndpoint(
  row: EndpointRow,
  subs: readonly SubscriptionRow[],
): WebhookEndpoint {
  return {
    id: encodePublicId('whe', row.id),
    name: row.name,
    description: row.description,
    kind: row.kind,
    target_url: row.target_url,
    secret_hint: row.secret_hint,
    api_version: row.api_version,
    payload_mode: row.payload_mode,
    fields: row.fields,
    custom_header_names: row.custom_header_names,
    status: row.status,
    disabled_reason: row.disabled_reason,
    disabled_at: iso(row.disabled_at),
    strict_ordering: row.strict_ordering,
    max_concurrency: row.max_concurrency,
    timeout_ms: row.timeout_ms,
    consecutive_failures: row.consecutive_failures,
    failing_since: iso(row.failing_since),
    last_success_at: iso(row.last_success_at),
    last_failure_at: iso(row.last_failure_at),
    subscriptions: subs.map((s) => ({
      event_type: s.event_type,
      filter: s.filter,
      priority: s.priority,
      config: s.config,
    })),
    created_at: row.created_at.toISOString(),
    updated_at: row.updated_at.toISOString(),
    version: row.version,
    metadata: row.metadata,
  };
}

function presentDelivery(row: DeliveryRow): WebhookDelivery {
  return {
    id: encodePublicId('whd', row.id),
    webhook_endpoint_id: encodePublicId('whe', row.webhook_endpoint_id),
    kind: row.kind,
    domain_event_id: row.domain_event_id ? encodePublicId('evt', row.domain_event_id) : null,
    event_type: row.event_type,
    subject_id: row.subject_id,
    subject_sequence: row.subject_sequence,
    status: row.status,
    attempt_count: row.attempt_count,
    next_attempt_at: iso(row.next_attempt_at),
    last_attempted_at: iso(row.last_attempted_at),
    succeeded_at: iso(row.succeeded_at),
    last_response_status: row.last_response_status,
    last_error_kind: row.last_error_kind,
    duration_ms: row.duration_ms,
    payload_bytes: row.payload_bytes,
    replay_of_delivery_id: row.replay_of_delivery_id
      ? encodePublicId('whd', row.replay_of_delivery_id)
      : null,
    replay_job_id: row.replay_job_id ? encodePublicId('whr', row.replay_job_id) : null,
    created_at: row.created_at.toISOString(),
  };
}

function presentJob(row: JobRow) {
  return {
    id: encodePublicId('whr', row.id),
    webhook_endpoint_id: encodePublicId('whe', row.webhook_endpoint_id),
    selector: row.selector as never,
    status: row.status,
    total: row.total,
    enqueued: row.enqueued,
    succeeded: row.succeeded,
    failed: row.failed,
    started_at: iso(row.started_at),
    finished_at: iso(row.finished_at),
    created_at: row.created_at.toISOString(),
  };
}

/** `PT24H`, `P7D`, `PT0S`: 0 to 7 days, in ms. */
function parseOverlap(text: string): number {
  const match = /^P(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?)?$/.exec(text);
  if (!match || text === 'P' || text.endsWith('T')) throw invalid('overlap', 'not_a_duration');
  const ms =
    Number(match[1] ?? 0) * DAY_MS +
    Number(match[2] ?? 0) * 3_600_000 +
    Number(match[3] ?? 0) * 60_000 +
    Number(match[4] ?? 0) * 1000;
  if (ms > 7 * DAY_MS) throw invalid('overlap', 'more_than_seven_days');
  return ms;
}

function leafPaths(predicate: Predicate): Predicate[] {
  if (predicate.kind === 'compare') return [predicate];
  if (predicate.kind === 'not') return leafPaths(predicate.item);
  return predicate.items.flatMap(leafPaths);
}

function containsRegex(predicate: Predicate): boolean {
  return leafPaths(predicate).some((p) => p.kind === 'compare' && p.op === 'matches');
}

const ENDPOINT_LIST: ListSpec = { sortable: ['name', 'created_at'] };
const ENDPOINT_COLUMNS: SortColumns = {
  id: sql`id`,
  name: sql`name`,
  created_at: sql`created_at`,
};
const DELIVERY_LIST: ListSpec = { sortable: ['created_at'] };
const DELIVERY_COLUMNS: SortColumns = { id: sql`id`, created_at: sql`created_at` };

export function webhookHandlers(deps: WebhookDependencies) {
  const dispatchDeps = (): DispatchDeps => ({
    vault: deps.vault,
    ...(deps.send ? { send: deps.send } : {}),
    ...(deps.resolve ? { resolve: deps.resolve } : {}),
    notifier: deps.notifier,
    now: deps.now,
  });

  async function load(id: string, environmentId: string, lock = false): Promise<EndpointRow> {
    const query = db
      .select()
      .from(schema.webhookEndpoint)
      .where(
        sql`${schema.webhookEndpoint.id} = ${id} and ${schema.webhookEndpoint.environment_id} = ${environmentId}
          and ${schema.webhookEndpoint.deleted_at} is null`,
      )
      .limit(1);
    const [row] = await (lock ? query.for('update') : query);
    if (!row) throw notFound();
    return row;
  }

  async function subscriptionsOf(ids: readonly string[]): Promise<Map<string, SubscriptionRow[]>> {
    const map = new Map<string, SubscriptionRow[]>();
    if (ids.length === 0) return map;
    const rows = await db
      .select()
      .from(schema.webhookSubscription)
      .where(sql`${schema.webhookSubscription.webhook_endpoint_id} in ${ids}`);
    for (const row of rows) {
      const list = map.get(row.webhook_endpoint_id) ?? [];
      list.push(row);
      map.set(row.webhook_endpoint_id, list);
    }
    return map;
  }

  async function view(row: EndpointRow): Promise<WebhookEndpoint> {
    const subs = await subscriptionsOf([row.id]);
    return presentEndpoint(row, subs.get(row.id) ?? []);
  }

  const eventData = (row: EndpointRow, extra: Record<string, unknown> = {}) => ({
    id: encodePublicId('whe', row.id),
    name: row.name,
    target_url: row.target_url,
    status: row.status,
    ...extra,
  });

  /** BR-F04-70 and the existence of every subscribed type. */
  function checkSubscriptions(
    subscriptions: Input<typeof webhookEndpointCreate>['subscriptions'],
    context: OperationContext,
    kind: 'async' | 'sync',
  ) {
    if (kind === 'sync') {
      checkSyncSubscriptions(subscriptions, context);
      return;
    }
    const seen = new Set<string>();
    subscriptions.forEach((subscription, index) => {
      const field = `subscriptions[${String(index)}]`;
      const pattern = subscription.event_type;
      if (seen.has(pattern)) throw invalid(`${field}.event_type`, 'duplicate');
      seen.add(pattern);
      if (!/^(\*|[a-z_]+(\.[a-z_]+){0,2}(\.\*)?)$/.test(pattern)) {
        throw invalid(`${field}.event_type`, 'not_an_event_type');
      }
      const matching = eventRegistry
        .list()
        .filter((d) => d.webhookSubscribable && subscriptionMatches(pattern, d.type));
      if (matching.length === 0) {
        throw new ApiError({
          code: 'INVALID_REFERENCE',
          field: `${field}.event_type`,
          details: { reason: 'unknown_event_type' },
        });
      }
      const missing = [...new Set(matching.map((d) => d.requiredPermission))].filter(
        (code) => !context.principal.permissions.has(code),
      );
      if (missing.length > 0) {
        throw new ApiError({
          code: 'PERMISSION_DENIED',
          details: { missing_permissions: missing, reason: 'event_permission' },
        });
      }
      if (subscription.filter) {
        let parsed: Predicate;
        try {
          parsed = parsePredicate(subscription.filter, { fieldPrefix: `${field}.filter` });
        } catch (error) {
          if (error instanceof ApiError) throw error;
          throw invalid(`${field}.filter`, 'invalid_predicate');
        }
        if (containsRegex(parsed)) throw invalid(`${field}.filter`, 'matches_not_supported');
      }
    });
  }

  /**
   * A sync endpoint (F04.11) subscribes to extension point keys (§9.6), one by one: no wildcards
   * and no filters. Its owner must hold the point's required permission.
   */
  function checkSyncSubscriptions(
    subscriptions: Input<typeof webhookEndpointCreate>['subscriptions'],
    context: OperationContext,
  ) {
    const seen = new Set<string>();
    subscriptions.forEach((subscription, index) => {
      const field = `subscriptions[${String(index)}]`;
      const key = subscription.event_type;
      if (seen.has(key)) throw invalid(`${field}.event_type`, 'duplicate');
      seen.add(key);
      const point = extensionPointRegistry.get(key);
      if (!point) {
        throw new ApiError({
          code: 'INVALID_REFERENCE',
          field: `${field}.event_type`,
          details: { reason: 'unknown_extension_point' },
        });
      }
      if (!context.principal.permissions.has(point.requiredPermission)) {
        throw new ApiError({
          code: 'PERMISSION_DENIED',
          details: {
            missing_permissions: [point.requiredPermission],
            reason: 'extension_point_permission',
          },
        });
      }
      if (subscription.filter) throw invalid(`${field}.filter`, 'not_supported_for_sync');
    });
  }

  function checkConfig(input: {
    target_url?: string | undefined;
    custom_headers?: Record<string, string> | null | undefined;
    fields?: string[] | null | undefined;
  }) {
    if (input.target_url !== undefined) {
      const result = checkTargetUrl(input.target_url, { allowHttp: deps.allowHttp });
      if (result !== 'ok') throw invalid('target_url', result);
    }
    const headers = input.custom_headers ?? {};
    if (Object.keys(headers).length > 10) throw invalid('custom_headers', 'too_many');
    for (const name of Object.keys(headers)) {
      if (!HEADER_NAME.test(name) || RESERVED_HEADERS.test(name)) {
        throw invalid(`custom_headers.${name}`, 'reserved_or_invalid_name');
      }
    }
    for (const path of input.fields ?? []) {
      if (!/^[A-Za-z0-9_]+(\.[A-Za-z0-9_]+)*$/.test(path)) throw invalid('fields', 'invalid_path');
    }
  }

  const audit = (
    context: OperationContext,
    operation: string,
    action: 'create' | 'update' | 'delete' | 'execute',
    row: EndpointRow,
    before: EndpointRow | null,
    after: EndpointRow | null,
  ) =>
    writeAudit(deps.audit, context, {
      operation,
      action,
      resource: { type: 'webhook_endpoint', id: row.id, display: row.name },
      ...(before ? { before } : {}),
      ...(after ? { after } : {}),
    });

  /** Secrets never reach the audit diff. */
  const redacted = (row: EndpointRow): EndpointRow => ({
    ...row,
    secret_ref: '[secret]',
    previous_secret_ref: row.previous_secret_ref ? '[secret]' : null,
    custom_headers_ref: row.custom_headers_ref ? '[secret]' : null,
  });

  async function setStatus(
    row: EndpointRow,
    changes: Partial<typeof schema.webhookEndpoint.$inferInsert>,
    context: OperationContext,
    operation: string,
    type: 'webhook_endpoint.updated' | 'webhook_endpoint.reenabled',
    extra: Record<string, unknown> = {},
  ): Promise<EndpointRow> {
    const [updated] = await db
      .update(schema.webhookEndpoint)
      .set({
        ...changes,
        version: sql`${schema.webhookEndpoint.version} + 1`,
        updated_by_type: context.principal.actor.type,
        updated_by_id: context.principal.actor.id,
      })
      .where(sql`${schema.webhookEndpoint.id} = ${row.id}`)
      .returning();
    const next = updated as EndpointRow;
    await audit(context, operation, 'update', next, redacted(row), redacted(next));
    await emit(context, type, next.id, eventData(next, extra));
    return next;
  }

  return {
    list: async (input: Input<typeof webhookEndpointList>, context: OperationContext) => {
      const environment = environmentOf(context);
      const list = resolveList(input, ENDPOINT_LIST);
      const cursorQuery = {
        op: 'webhook_endpoint.list',
        filter: { status: input.status, kind: input.kind, event_type: input.event_type },
        search: list.search,
        channel: undefined,
        sort: list.sort,
      };
      const after = list.after ? context.cursors.verify(list.after, cursorQuery) : undefined;
      const rows = await db
        .select()
        .from(schema.webhookEndpoint)
        .where(
          sql.join(
            [
              sql`environment_id = ${environment.id} and deleted_at is null`,
              input.status ? sql`status = ${input.status}` : sql`true`,
              input.kind ? sql`kind = ${input.kind}` : sql`true`,
              input.event_type
                ? sql`exists (select 1 from webhook_subscription s where s.webhook_endpoint_id = webhook_endpoint.id and s.event_type = ${input.event_type})`
                : sql`true`,
              list.search
                ? sql`name ilike ${`%${list.search.replaceAll(/[\\%_]/g, '\\$&')}%`}`
                : sql`true`,
              after ? keysetWhere(list.sort, after, ENDPOINT_COLUMNS) : sql`true`,
            ],
            sql` and `,
          ),
        )
        .orderBy(orderBy(list.sort, ENDPOINT_COLUMNS))
        .limit(list.first + 1);
      const page = buildPage(rows, list, cursorQuery, context.cursors);
      const subs = await subscriptionsOf(page.items.map((r) => r.id));
      return { ...page, items: page.items.map((r) => presentEndpoint(r, subs.get(r.id) ?? [])) };
    },

    get: async (input: Input<typeof webhookEndpointDelete>, context: OperationContext) =>
      view(await load(uuidOf('whe', input.id), environmentOf(context).id)),

    create: async (input: Input<typeof webhookEndpointCreate>, context: OperationContext) => {
      const environment = environmentOf(context);
      checkConfig(input);
      checkSubscriptions(input.subscriptions, context, input.kind);
      // 01 §9.2: a sync call never waits more than 20 s.
      if (input.kind === 'sync' && (input.timeout_ms ?? 0) > MAX_EXTENSION_TIMEOUT_MS) {
        throw invalid('timeout_ms', 'above_sync_maximum', { max: MAX_EXTENSION_TIMEOUT_MS });
      }
      const count = await db.execute<{ n: string }>(
        sql`select count(*)::text as n from webhook_endpoint
            where environment_id = ${environment.id} and kind = 'async' and deleted_at is null`,
      );
      if (Number(count.rows[0]?.n ?? 0) >= deps.maxAsyncEndpoints) {
        throw new ApiError({
          code: 'PLAN_LIMIT_EXCEEDED',
          details: { limit: 'webhooks.max_endpoints', max: deps.maxAsyncEndpoints },
        });
      }
      const generated = generateWebhookSecret();
      const headers = input.custom_headers ?? null;
      const id = newId();
      const [row] = await db
        .insert(schema.webhookEndpoint)
        .values({
          id,
          environment_id: environment.id,
          name: input.name,
          description: input.description ?? null,
          kind: input.kind,
          target_url: input.target_url,
          secret_ref: deps.vault.seal(generated.secret),
          secret_hint: generated.hint,
          api_version: input.api_version ?? null,
          payload_mode: input.payload_mode ?? 'full',
          fields: input.fields && input.fields.length > 0 ? input.fields : null,
          custom_headers_ref:
            headers && Object.keys(headers).length > 0
              ? deps.vault.seal(JSON.stringify(headers))
              : null,
          custom_header_names:
            headers && Object.keys(headers).length > 0 ? Object.keys(headers) : null,
          strict_ordering: input.strict_ordering ?? false,
          max_concurrency: input.max_concurrency ?? 10,
          timeout_ms:
            input.timeout_ms ?? (input.kind === 'sync' ? MAX_EXTENSION_TIMEOUT_MS : 15000),
          created_by_type: context.principal.actor.type as never,
          created_by_id: context.principal.actor.id,
        })
        .returning();
      const endpoint = row as EndpointRow;
      const subs = await db
        .insert(schema.webhookSubscription)
        .values(
          input.subscriptions.map((s) => ({
            environment_id: environment.id,
            webhook_endpoint_id: id,
            event_type: s.event_type,
            filter: s.filter ?? null,
            priority: s.priority ?? 0,
            config: s.config ?? {},
          })),
        )
        .returning();
      await audit(context, 'webhook_endpoint.create', 'create', endpoint, null, redacted(endpoint));
      await emit(context, 'webhook_endpoint.created', id, eventData(endpoint));
      return { ...presentEndpoint(endpoint, subs), secret: generated.secret };
    },

    update: async (input: Input<typeof webhookEndpointUpdate>, context: OperationContext) => {
      const environment = environmentOf(context);
      const current = await load(uuidOf('whe', input.id), environment.id, true);
      assertExpectedVersion(current.version, input.expected_version);
      checkConfig(input);
      if (input.subscriptions) checkSubscriptions(input.subscriptions, context, current.kind);
      const changes: Partial<typeof schema.webhookEndpoint.$inferInsert> = {};
      if (input.name !== undefined) changes.name = input.name;
      if (input.description !== undefined) changes.description = input.description;
      if (input.target_url !== undefined) changes.target_url = input.target_url;
      if (input.api_version !== undefined) changes.api_version = input.api_version;
      if (input.payload_mode !== undefined) changes.payload_mode = input.payload_mode;
      if (input.fields !== undefined) {
        changes.fields = input.fields && input.fields.length > 0 ? input.fields : null;
      }
      if (input.custom_headers !== undefined) {
        const headers = input.custom_headers ?? {};
        const names = Object.keys(headers);
        changes.custom_headers_ref =
          names.length > 0 ? deps.vault.seal(JSON.stringify(headers)) : null;
        changes.custom_header_names = names.length > 0 ? names : null;
      }
      if (input.strict_ordering !== undefined) changes.strict_ordering = input.strict_ordering;
      if (input.max_concurrency !== undefined) changes.max_concurrency = input.max_concurrency;
      if (input.timeout_ms !== undefined) {
        if (current.kind === 'sync' && input.timeout_ms > MAX_EXTENSION_TIMEOUT_MS) {
          throw invalid('timeout_ms', 'above_sync_maximum', { max: MAX_EXTENSION_TIMEOUT_MS });
        }
        changes.timeout_ms = input.timeout_ms;
      }
      const updated = await setStatus(
        current,
        changes,
        context,
        'webhook_endpoint.update',
        'webhook_endpoint.updated',
      );
      if (input.subscriptions) {
        await db
          .delete(schema.webhookSubscription)
          .where(sql`${schema.webhookSubscription.webhook_endpoint_id} = ${current.id}`);
        await db.insert(schema.webhookSubscription).values(
          input.subscriptions.map((s) => ({
            environment_id: environment.id,
            webhook_endpoint_id: current.id,
            event_type: s.event_type,
            filter: s.filter ?? null,
            priority: s.priority ?? 0,
            config: s.config ?? {},
          })),
        );
      }
      return view(updated);
    },

    delete: async (input: Input<typeof webhookEndpointDelete>, context: OperationContext) => {
      const environment = environmentOf(context);
      const row = await load(uuidOf('whe', input.id), environment.id, true);
      if (row.app_id && !input.force) {
        throw new ApiError({ code: 'DEPENDENCY', details: { reason: 'app_owned' } });
      }
      await db
        .update(schema.webhookEndpoint)
        .set({ deleted_at: deps.now(), version: sql`${schema.webhookEndpoint.version} + 1` })
        .where(sql`${schema.webhookEndpoint.id} = ${row.id}`);
      await db
        .update(schema.webhookDelivery)
        .set({ status: 'discarded', next_attempt_at: null, status_note: 'endpoint deleted' })
        .where(
          sql`${schema.webhookDelivery.webhook_endpoint_id} = ${row.id}
            and ${schema.webhookDelivery.status} in ('pending', 'retrying', 'blocked')`,
        );
      await audit(context, 'webhook_endpoint.delete', 'delete', row, redacted(row), null);
      await emit(context, 'webhook_endpoint.deleted', row.id, eventData(row));
      return { id: input.id };
    },

    pause: async (input: Input<typeof webhookEndpointPause>, context: OperationContext) => {
      const row = await load(uuidOf('whe', input.id), environmentOf(context).id, true);
      if (row.status !== 'active') {
        throw new ApiError({
          code: 'STATE_TRANSITION',
          details: { from: row.status, to: 'paused' },
        });
      }
      return view(
        await setStatus(
          row,
          { status: 'paused' },
          context,
          'webhook_endpoint.pause',
          'webhook_endpoint.updated',
        ),
      );
    },

    resume: async (input: Input<typeof webhookEndpointResume>, context: OperationContext) => {
      const row = await load(uuidOf('whe', input.id), environmentOf(context).id, true);
      if (row.status !== 'paused') {
        throw new ApiError({
          code: 'STATE_TRANSITION',
          details: { from: row.status, to: 'active' },
        });
      }
      return view(
        await setStatus(
          row,
          { status: 'active' },
          context,
          'webhook_endpoint.resume',
          'webhook_endpoint.updated',
        ),
      );
    },

    reenable: async (input: Input<typeof webhookEndpointReenable>, context: OperationContext) => {
      const environment = environmentOf(context);
      const row = await load(uuidOf('whe', input.id), environment.id, true);
      if (row.status !== 'disabled') {
        throw new ApiError({
          code: 'STATE_TRANSITION',
          details: { from: row.status, to: 'active' },
        });
      }
      const now = deps.now();
      let jobId: string | null = null;
      if (input.replay_since_disabled && row.disabled_at) {
        const retentionStart = new Date(now.getTime() - EVENT_RETENTION_DAYS * DAY_MS);
        const from = row.disabled_at > retentionStart ? row.disabled_at : retentionStart;
        const [job] = await db
          .insert(schema.webhookReplayJob)
          .values({
            environment_id: environment.id,
            webhook_endpoint_id: row.id,
            selector: { source: 'events', from: from.toISOString(), to: now.toISOString() },
            created_by_type: context.principal.actor.type as never,
            created_by_id: context.principal.actor.id,
          })
          .returning({ id: schema.webhookReplayJob.id });
        jobId = (job as { id: string }).id;
      }
      const updated = await setStatus(
        row,
        {
          status: 'active',
          disabled_reason: null,
          disabled_at: null,
          consecutive_failures: 0,
          failing_since: null,
          failure_notified_level: 0,
          ssrf_block_streak: 0,
        },
        context,
        'webhook_endpoint.reenable',
        'webhook_endpoint.reenabled',
        { replay_job_id: jobId ? encodePublicId('whr', jobId) : null },
      );
      return {
        ...(await view(updated)),
        replay_job_id: jobId ? encodePublicId('whr', jobId) : null,
      };
    },

    rotateSecret: async (
      input: Input<typeof webhookEndpointRotateSecret>,
      context: OperationContext,
    ) => {
      const row = await load(uuidOf('whe', input.id), environmentOf(context).id, true);
      const overlapMs = parseOverlap(input.overlap);
      const generated = generateWebhookSecret();
      const now = deps.now();
      await setStatus(
        row,
        {
          secret_ref: deps.vault.seal(generated.secret),
          secret_hint: generated.hint,
          previous_secret_ref: overlapMs > 0 ? row.secret_ref : null,
          previous_secret_expires_at: overlapMs > 0 ? new Date(now.getTime() + overlapMs) : null,
        },
        context,
        'webhook_endpoint.rotate_secret',
        'webhook_endpoint.updated',
      );
      return { secret: generated.secret };
    },

    revealSecret: async (
      input: Input<typeof webhookEndpointRevealSecret>,
      context: OperationContext,
    ) => {
      const row = await load(uuidOf('whe', input.id), environmentOf(context).id);
      await audit(context, 'webhook_endpoint.reveal_secret', 'execute', row, null, null);
      const overlapping =
        row.previous_secret_ref &&
        row.previous_secret_expires_at &&
        row.previous_secret_expires_at > deps.now();
      return {
        secret: deps.vault.open(row.secret_ref),
        previous_secret:
          overlapping && row.previous_secret_ref ? deps.vault.open(row.previous_secret_ref) : null,
      };
    },

    sendTest: async (input: Input<typeof webhookEndpointSendTest>, context: OperationContext) => {
      const environment = environmentOf(context);
      const row = await load(uuidOf('whe', input.id), environment.id);
      const definition = eventRegistry.get(input.event_type);
      if (!definition?.webhookSubscribable) {
        throw new ApiError({
          code: 'INVALID_REFERENCE',
          field: 'event_type',
          details: { reason: 'unknown_event_type' },
        });
      }
      if (!context.principal.permissions.has(definition.requiredPermission)) {
        throw new ApiError({
          code: 'PERMISSION_DENIED',
          details: { missing_permissions: [definition.requiredPermission] },
        });
      }
      const subjectId = newId();
      const envelope: EventEnvelope = {
        id: newId(),
        type: definition.type,
        schema_version: definition.schemaVersion,
        occurred_at: deps.now().toISOString(),
        organization_id: environment.organizationId,
        environment_id: environment.id,
        actor: { type: 'system', id: null },
        subject: { type: definition.subjectType, id: subjectId },
        sequence: 0,
        subject_sequence: 1,
        channel_id: null,
        data: definition.sample,
        changes: null,
        correlation_id: context.requestId,
        causation_id: null,
        is_test: true,
      };
      const shaped = shape(envelope, row);
      const [delivery] = await db
        .insert(schema.webhookDelivery)
        .values({
          webhook_endpoint_id: row.id,
          kind: 'test',
          event_type: definition.type,
          subject_type: definition.subjectType,
          subject_id: subjectId,
          subject_sequence: 1,
          payload: shaped.payload,
          payload_bytes: shaped.bytes,
          status: 'in_flight',
          correlation_id: context.requestId,
        })
        .returning();
      // One attempt, made here so the caller gets the response (the dispatcher never sees a test).
      const result = await attempt(row, delivery as DeliveryRow, environment.id, {
        ...dispatchDeps(),
        send: deps.send ?? httpSend,
      });
      await recordAttempt(row, delivery as DeliveryRow, environment.id, result, dispatchDeps());
      return {
        delivery_id: encodePublicId('whd', (delivery as DeliveryRow).id),
        status: result.outcome === 'succeeded' ? ('succeeded' as const) : ('failed' as const),
        response_status: result.response?.status ?? null,
        duration_ms: result.durationMs,
        response_body: result.response?.body ?? null,
      };
    },

    simulate: async (input: Input<typeof webhookSimulate>, context: OperationContext) => {
      const environment = environmentOf(context);
      const row = await load(uuidOf('whe', input.endpoint_id), environment.id);
      const subs = (await subscriptionsOf([row.id])).get(row.id) ?? [];
      let envelope: EventEnvelope;
      if (input.event_id) {
        const found = await loadEnvelope(uuidOf('evt', input.event_id));
        if (!found) throw notFound();
        envelope = found;
      } else if (input.event_type) {
        const definition = eventRegistry.get(input.event_type);
        if (!definition) {
          throw new ApiError({
            code: 'INVALID_REFERENCE',
            field: 'event_type',
            details: { reason: 'unknown_event_type' },
          });
        }
        envelope = {
          id: newId(),
          type: definition.type,
          schema_version: definition.schemaVersion,
          occurred_at: deps.now().toISOString(),
          organization_id: environment.organizationId,
          environment_id: environment.id,
          actor: { type: 'system', id: null },
          subject: { type: definition.subjectType, id: newId() },
          sequence: 0,
          subject_sequence: 1,
          channel_id: null,
          data: definition.sample,
          changes: null,
          correlation_id: null,
          causation_id: null,
          is_test: true,
        };
      } else {
        throw invalid('event_id', 'event_id_or_event_type_required');
      }
      const document = webhookEnvelope(envelope, row.api_version);
      const filterResults = subs
        .filter((s) => subscriptionMatches(s.event_type, envelope.type))
        .map((s) => {
          if (!s.filter) return { event_type: s.event_type, matched: true, failed_conditions: [] };
          const predicate = parsePredicate(s.filter);
          const failed = leafPaths(predicate)
            .filter((leaf) => !evaluatePredicate(leaf, document))
            .map((leaf) => (leaf.kind === 'compare' ? `${leaf.path} ${leaf.op}` : ''));
          return {
            event_type: s.event_type,
            matched: evaluatePredicate(predicate, document),
            failed_conditions: failed,
          };
        });
      const shaped = shape(envelope, row);
      const timestamp = Math.floor(deps.now().getTime() / 1000);
      const webhookId = encodePublicId('evt', envelope.id);
      const signature = signatureHeader(
        [deps.vault.open(row.secret_ref)],
        webhookId,
        timestamp,
        shaped.body,
      );
      return {
        matched_subscriptions: filterResults.filter((r) => r.matched).map((r) => r.event_type),
        filter_results: filterResults,
        payload_preview: shaped.payload,
        signature_headers_preview: {
          'webhook-id': webhookId,
          'webhook-timestamp': String(timestamp),
          'webhook-signature': redactSignature(signature),
          'webhook-event': envelope.type,
        },
        payload_bytes: shaped.bytes,
      };
    },

    deliveryList: async (input: Input<typeof webhookDeliveryList>, context: OperationContext) => {
      const environment = environmentOf(context);
      const list = resolveList(input, DELIVERY_LIST);
      const cursorQuery = {
        op: 'webhook_delivery.list',
        filter: { ...input, first: undefined, after: undefined },
        search: list.search,
        channel: undefined,
        sort:
          list.sort.length > 1
            ? list.sort
            : [
                { field: 'created_at', direction: 'desc' as const, nulls: 'last' as const },
                ...list.sort,
              ],
      };
      const sort = cursorQuery.sort;
      const after = list.after ? context.cursors.verify(list.after, cursorQuery) : undefined;
      const rows = await db
        .select()
        .from(schema.webhookDelivery)
        .where(
          sql.join(
            [
              sql`environment_id = ${environment.id}`,
              input.endpoint_id
                ? sql`webhook_endpoint_id = ${uuidOf('whe', input.endpoint_id)}`
                : sql`true`,
              input.status ? sql`status = ${input.status}` : sql`true`,
              input.event_type ? sql`event_type = ${input.event_type}` : sql`true`,
              input.subject_id ? sql`subject_id::text = ${input.subject_id}` : sql`true`,
              input.kind ? sql`kind = ${input.kind}` : sql`true`,
              input.created_from
                ? sql`created_at >= ${input.created_from}::timestamptz`
                : sql`true`,
              input.created_to ? sql`created_at < ${input.created_to}::timestamptz` : sql`true`,
              after ? keysetWhere(sort, after, DELIVERY_COLUMNS) : sql`true`,
            ],
            sql` and `,
          ),
        )
        .orderBy(orderBy(sort, DELIVERY_COLUMNS))
        .limit(list.first + 1);
      const page = buildPage(rows, { ...list, sort }, cursorQuery, context.cursors);
      return { ...page, items: page.items.map(presentDelivery) };
    },

    deliveryGet: async (input: Input<typeof webhookDeliveryGet>, context: OperationContext) => {
      const environment = environmentOf(context);
      const [row] = await db
        .select()
        .from(schema.webhookDelivery)
        .where(
          sql`${schema.webhookDelivery.id} = ${uuidOf('whd', input.id)}
            and ${schema.webhookDelivery.environment_id} = ${environment.id}`,
        );
      if (!row) throw notFound();
      const attempts = await db
        .select()
        .from(schema.webhookDeliveryAttempt)
        .where(sql`${schema.webhookDeliveryAttempt.webhook_delivery_id} = ${row.id}`)
        .orderBy(schema.webhookDeliveryAttempt.attempt_number);
      return {
        ...presentDelivery(row),
        payload: row.payload,
        attempts: attempts.map((a) => ({
          attempt_number: a.attempt_number,
          started_at: a.started_at.toISOString(),
          duration_ms: a.duration_ms,
          request_url: a.request_url,
          resolved_ip: a.resolved_ip,
          request_headers: a.request_headers,
          response_status: a.response_status,
          response_headers: a.response_headers,
          response_body: a.response_body,
          error_kind: a.error_kind,
          error_message: a.error_message,
          next_retry_at: iso(a.next_retry_at),
        })),
      };
    },

    deliveryRetry: async (input: Input<typeof webhookDeliveryRetry>, context: OperationContext) => {
      const environment = environmentOf(context);
      const [original] = await db
        .select()
        .from(schema.webhookDelivery)
        .where(
          sql`${schema.webhookDelivery.id} = ${uuidOf('whd', input.id)}
            and ${schema.webhookDelivery.environment_id} = ${environment.id}`,
        );
      if (!original) throw notFound();
      if (['pending', 'in_flight', 'retrying', 'blocked'].includes(original.status)) {
        throw new ApiError({
          code: 'STATE_TRANSITION',
          details: { from: original.status, to: 'replay' },
        });
      }
      const endpoint = await load(original.webhook_endpoint_id, environment.id);
      const id = await createReplayDelivery(original, endpoint, null);
      const [created] = await db
        .select()
        .from(schema.webhookDelivery)
        .where(sql`${schema.webhookDelivery.id} = ${id}`);
      return presentDelivery(created as DeliveryRow);
    },

    replayCreate: async (
      input: Input<typeof webhookReplayJobCreate>,
      context: OperationContext,
    ) => {
      const environment = environmentOf(context);
      const endpoint = await load(uuidOf('whe', input.endpoint_id), environment.id);
      const from = new Date(input.selector.from);
      const to = new Date(input.selector.to);
      if (!(from < to)) throw invalid('selector.to', 'before_from');
      const retentionStart = deps.now().getTime() - EVENT_RETENTION_DAYS * DAY_MS;
      if (from.getTime() < retentionStart) throw invalid('selector.from', 'beyond_retention');
      const counted = await db.execute<{ n: string }>(
        input.selector.source === 'events'
          ? sql`select count(*)::text as n from domain_event
                where occurred_at >= ${input.selector.from}::timestamptz and occurred_at < ${input.selector.to}::timestamptz and is_test = false`
          : sql`select count(*)::text as n from webhook_delivery
                where webhook_endpoint_id = ${endpoint.id} and kind <> 'test'
                  and created_at >= ${input.selector.from}::timestamptz and created_at < ${input.selector.to}::timestamptz
                  ${input.selector.statuses?.length ? sql`and status in ${input.selector.statuses}` : sql``}`,
      );
      if (Number(counted.rows[0]?.n ?? 0) > MAX_REPLAY_ITEMS) {
        throw new ApiError({ code: 'TOO_MANY_ITEMS', details: { max: MAX_REPLAY_ITEMS } });
      }
      const [job] = await db
        .insert(schema.webhookReplayJob)
        .values({
          environment_id: environment.id,
          webhook_endpoint_id: endpoint.id,
          selector: input.selector,
          created_by_type: context.principal.actor.type as never,
          created_by_id: context.principal.actor.id,
        })
        .returning();
      await writeAudit(deps.audit, context, {
        operation: 'webhook_replay_job.create',
        action: 'create',
        resource: { type: 'webhook_replay_job', id: (job as JobRow).id },
        after: { selector: input.selector, webhook_endpoint_id: endpoint.id },
      });
      return presentJob(job as JobRow);
    },

    replayGet: async (input: Input<typeof webhookDeliveryGet>, context: OperationContext) => {
      const [job] = await db
        .select()
        .from(schema.webhookReplayJob)
        .where(
          sql`${schema.webhookReplayJob.id} = ${uuidOf('whr', input.id)}
            and ${schema.webhookReplayJob.environment_id} = ${environmentOf(context).id}`,
        );
      if (!job) throw notFound();
      return presentJob(job);
    },

    replayList: async (input: Input<typeof webhookReplayJobList>, context: OperationContext) => {
      const environment = environmentOf(context);
      const list = resolveList(input, DELIVERY_LIST);
      const sort = [
        { field: 'created_at', direction: 'desc' as const, nulls: 'last' as const },
        ...list.sort,
      ];
      const cursorQuery = {
        op: 'webhook_replay_job.list',
        filter: { endpoint_id: input.endpoint_id },
        search: list.search,
        channel: undefined,
        sort,
      };
      const after = list.after ? context.cursors.verify(list.after, cursorQuery) : undefined;
      const rows = await db
        .select()
        .from(schema.webhookReplayJob)
        .where(
          sql.join(
            [
              sql`environment_id = ${environment.id}`,
              input.endpoint_id
                ? sql`webhook_endpoint_id = ${uuidOf('whe', input.endpoint_id)}`
                : sql`true`,
              after ? keysetWhere(sort, after, DELIVERY_COLUMNS) : sql`true`,
            ],
            sql` and `,
          ),
        )
        .orderBy(orderBy(sort, DELIVERY_COLUMNS))
        .limit(list.first + 1);
      const page = buildPage(rows, { ...list, sort }, cursorQuery, context.cursors);
      return { ...page, items: page.items.map(presentJob) };
    },

    replayCancel: async (
      input: Input<typeof webhookReplayJobCancel>,
      context: OperationContext,
    ) => {
      const environment = environmentOf(context);
      const [job] = await db
        .select()
        .from(schema.webhookReplayJob)
        .where(
          sql`${schema.webhookReplayJob.id} = ${uuidOf('whr', input.id)}
            and ${schema.webhookReplayJob.environment_id} = ${environment.id}`,
        )
        .for('update');
      if (!job) throw notFound();
      if (job.status !== 'pending' && job.status !== 'running') {
        throw new ApiError({
          code: 'STATE_TRANSITION',
          details: { from: job.status, to: 'cancelled' },
        });
      }
      await db
        .update(schema.webhookDelivery)
        .set({ status: 'discarded', next_attempt_at: null, status_note: 'replay cancelled' })
        .where(
          sql`${schema.webhookDelivery.replay_job_id} = ${job.id}
            and ${schema.webhookDelivery.status} in ('pending', 'retrying', 'blocked')`,
        );
      const [updated] = await db
        .update(schema.webhookReplayJob)
        .set({ status: 'cancelled', finished_at: deps.now() })
        .where(sql`${schema.webhookReplayJob.id} = ${job.id}`)
        .returning();
      return presentJob(updated as JobRow);
    },
  };
}
