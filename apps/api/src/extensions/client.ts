import { createHash } from 'node:crypto';
import {
  API_VERSIONS,
  ApiError,
  encodePublicId,
  newRequestId,
  type ExtensionPoint,
} from '@commerce/contracts';
import { currentScope, db, newId, runInScope, schema, sql, type Scope } from '@commerce/db';
import {
  httpSend,
  redactSignature,
  resolveSafeAddress,
  SendError,
  signatureHeader,
  SsrfBlockedError,
  systemResolver,
  type HostResolver,
  type SecretVault,
  type Sender,
} from '@commerce/events';
import type { z } from 'zod';
import { canonicalJson } from '../canonical.js';
import { CircuitBreakers, type Transition } from './breaker.js';

type EndpointRow = typeof schema.webhookEndpoint.$inferSelect;
type ErrorKind = (typeof schema.WEBHOOK_ERROR_KINDS)[number];

/** Why a sync call produced no usable answer (F04 §9.6: non-200, invalid JSON or schema, timeout). */
export type ExtensionFailureReason = ErrorKind | 'circuit_open' | 'endpoint_inactive' | 'unbound';

export type ExtensionSuccess<T> = {
  ok: true;
  value: T;
  endpointId: string;
  appId: string | null;
  /** The `webhook_delivery` (kind `sync_call`) of the call; null when the answer came from the cache. */
  deliveryId: string | null;
  cached: boolean;
};
export type ExtensionFailure = {
  ok: false;
  reason: ExtensionFailureReason;
  endpointId: string | null;
  appId: string | null;
  deliveryId: string | null;
  /** HTTP status when the app answered with one. */
  status: number | null;
  /** What was wrong with the answer, for `invalid_response`. */
  detail: string | null;
};
export type ExtensionOutcome<T> = ExtensionSuccess<T> | ExtensionFailure;

/** Where a call goes. Exclusive points need `endpointId` or `appId` (the binding the owning module keeps). */
export type ExtensionTarget = {
  environment: { id: string; organizationId: string };
  endpointId?: string | undefined;
  appId?: string | undefined;
  /** `req_…` of the request that triggered the call; a fresh one otherwise. */
  requestId?: string | undefined;
  apiVersion?: string | undefined;
};

export type SyncExtensionOptions = {
  vault: SecretVault;
  send?: Sender;
  resolve?: HostResolver;
  now?: () => number;
  /** Largest app answer read; larger ones are `invalid_response`. */
  maxResponseBytes?: number;
  /** Most answers kept in the response cache of this process. */
  cacheEntries?: number;
};

const MAX_RESPONSE_BYTES = 1_048_576;
const STORED_BODY_BYTES = 4096;

type CacheEntry = { value: unknown; expiresAt: number };

/**
 * The sync extension framework (F04.11, §9.6): finds the sync endpoints subscribed to a point,
 * signs and sends the call like a webhook (§8.13; `webhook-id` = the delivery id), validates the
 * answer against the point's response schema, caches it when the point allows, keeps a circuit
 * breaker per endpoint (§7.6) and logs every call as a `webhook_delivery` of kind `sync_call`.
 *
 * It never decides what a failure means: owning modules get an `ExtensionOutcome` and apply the
 * point's failure mode, usually with `failOpen` or `failClosed`.
 *
 * Calls made inside an operation's transaction write their log there (a rolled-back operation
 * leaves no log; owners that must keep a failure commit it, as F16 does); calls made outside a
 * scope read and log in short scopes of their own and send in between (TN-10).
 */
export class SyncExtensionClient {
  readonly breakers: CircuitBreakers;
  readonly #cache = new Map<string, CacheEntry>();
  readonly #now: () => number;

  constructor(private readonly options: SyncExtensionOptions) {
    this.#now = options.now ?? Date.now;
    this.breakers = new CircuitBreakers(this.#now);
  }

  /** Calls the one implementation of an exclusive point bound by the owning module. */
  async callExclusive<P extends ExtensionPoint>(
    point: P,
    target: ExtensionTarget,
    data: z.input<P['request']>,
  ): Promise<ExtensionOutcome<z.output<P['response']>>> {
    if (target.endpointId === undefined && target.appId === undefined) {
      return failure('unbound', null, null);
    }
    const endpoints = await this.#endpoints(point, target, true);
    const endpoint = endpoints[0];
    if (!endpoint) return failure('unbound', null, null);
    if (endpoint.status !== 'active')
      return failure('endpoint_inactive', endpoint.id, endpoint.app_id);
    return this.#call(point, endpoint, target, data);
  }

  /** Calls every active implementation of a chain point, in subscription `priority` order. */
  async callChain<P extends ExtensionPoint>(
    point: P,
    target: ExtensionTarget,
    data: z.input<P['request']>,
  ): Promise<ExtensionOutcome<z.output<P['response']>>[]> {
    const endpoints = (await this.#endpoints(point, target, false)).filter(
      (endpoint) => endpoint.status === 'active',
    );
    const outcomes: ExtensionOutcome<z.output<P['response']>>[] = [];
    for (const endpoint of endpoints)
      outcomes.push(await this.#call(point, endpoint, target, data));
    return outcomes;
  }

  /** The manual reset of `app.reenable_sync` (F04.20/F04.22 call it for the app's endpoints). */
  async resetBreaker(
    environment: ExtensionTarget['environment'],
    endpointId: string,
  ): Promise<void> {
    this.breakers.reset(endpointId);
    await this.#inScope(environment, () =>
      persistTransition(endpointId, { from: 'open', to: 'closed', at: new Date(this.#now()) }),
    );
  }

  async #endpoints(
    point: ExtensionPoint,
    target: ExtensionTarget,
    exclusive: boolean,
  ): Promise<EndpointRow[]> {
    return this.#inScope(target.environment, async () => {
      const rows = await db.execute<{ id: string }>(sql`
        select e.id from webhook_endpoint e
          join webhook_subscription s on s.webhook_endpoint_id = e.id
         where e.environment_id = ${target.environment.id} and e.kind = 'sync'
           and e.deleted_at is null and s.event_type = ${point.key}
           ${target.endpointId === undefined ? sql`` : sql`and e.id = ${target.endpointId}`}
           ${target.appId === undefined ? sql`` : sql`and e.app_id = ${target.appId}`}
         order by ${exclusive ? sql`(e.status = 'active') desc,` : sql``} s.priority, e.created_at, e.id`);
      const ids = rows.rows.map((row) => row.id);
      if (ids.length === 0) return [];
      const endpoints = await db
        .select()
        .from(schema.webhookEndpoint)
        .where(
          sql`${schema.webhookEndpoint.id} in (${sql.join(
            ids.map((id) => sql`${id}::uuid`),
            sql`, `,
          )})`,
        );
      const byId = new Map(endpoints.map((row) => [row.id, row]));
      return ids.flatMap((id) => {
        const row = byId.get(id);
        return row ? [row] : [];
      });
    });
  }

  async #call<P extends ExtensionPoint>(
    point: P,
    endpoint: EndpointRow,
    target: ExtensionTarget,
    data: z.input<P['request']>,
  ): Promise<ExtensionOutcome<z.output<P['response']>>> {
    type Out = z.output<P['response']>;
    const request = point.request.safeParse(data);
    if (!request.success) {
      // The owning module built a request its own declaration refuses: a bug, not an app failure.
      throw new Error(
        `Extension point "${point.key}": invalid request (${request.error.message}).`,
      );
    }
    const cacheKey =
      point.cacheTtlSeconds > 0
        ? `${endpoint.id}|${point.key}|${createHash('sha256').update(canonicalJson(request.data)).digest('hex')}`
        : null;
    if (cacheKey) {
      const hit = this.#cache.get(cacheKey);
      if (hit && hit.expiresAt > this.#now()) {
        return {
          ok: true,
          value: hit.value as Out,
          endpointId: endpoint.id,
          appId: endpoint.app_id,
          deliveryId: null,
          cached: true,
        };
      }
      if (hit) this.#cache.delete(cacheKey);
    }

    const deliveryId = newId();
    const requestId = target.requestId ?? newRequestId();
    const body = JSON.stringify({
      extension_point: point.key,
      api_version: target.apiVersion ?? endpoint.api_version ?? API_VERSIONS.latest,
      environment_id: encodePublicId('env', target.environment.id),
      request_id: requestId,
      data: request.data,
    });
    const startedAt = new Date(this.#now());

    const admission = this.breakers.admit(endpoint.id);
    if (!admission.allowed) {
      // Fail fast: no request goes out while the breaker is open (§7.6).
      await this.#inScope(target.environment, () =>
        logCall({
          deliveryId,
          endpoint,
          point,
          body,
          requestId,
          startedAt,
          outcome: { kind: 'skipped' },
        }),
      );
      return failure('circuit_open', endpoint.id, endpoint.app_id, deliveryId);
    }

    const sent = await this.#send(endpoint, point, deliveryId, body, target.environment.id);
    let outcome: ExtensionOutcome<Out>;
    if (sent.failure) {
      outcome = failure(sent.failure.kind, endpoint.id, endpoint.app_id, deliveryId, sent.status);
    } else {
      const checked = validateAnswer(point, request.data, sent.response?.body ?? '');
      outcome = checked.ok
        ? {
            ok: true,
            value: checked.value as Out,
            endpointId: endpoint.id,
            appId: endpoint.app_id,
            deliveryId,
            cached: false,
          }
        : failure(
            'invalid_response',
            endpoint.id,
            endpoint.app_id,
            deliveryId,
            sent.status,
            checked.detail,
          );
    }
    const transition = this.breakers.record(endpoint.id, outcome.ok);
    await this.#inScope(target.environment, async () => {
      await logCall({
        deliveryId,
        endpoint,
        point,
        body,
        requestId,
        startedAt,
        outcome: {
          kind: 'sent',
          ...sent,
          failure: outcome.ok
            ? null
            : (sent.failure ?? { kind: 'invalid_response', message: outcome.detail ?? 'invalid' }),
        },
      });
      if (admission.transition) await persistTransition(endpoint.id, admission.transition);
      if (transition) await persistTransition(endpoint.id, transition);
    });
    if (outcome.ok && cacheKey) this.#remember(cacheKey, outcome.value, point.cacheTtlSeconds);
    return outcome;
  }

  async #send(
    endpoint: EndpointRow,
    point: ExtensionPoint,
    deliveryId: string,
    body: string,
    environmentId: string,
  ): Promise<SentCall> {
    const started = this.#now();
    const timestamp = Math.floor(started / 1000);
    const webhookId = encodePublicId('whd', deliveryId);
    const secrets = [this.options.vault.open(endpoint.secret_ref)];
    if (
      endpoint.previous_secret_ref &&
      endpoint.previous_secret_expires_at &&
      endpoint.previous_secret_expires_at.getTime() > started
    ) {
      secrets.push(this.options.vault.open(endpoint.previous_secret_ref));
    }
    const signature = signatureHeader(secrets, webhookId, timestamp, body);
    const custom: Record<string, string> = endpoint.custom_headers_ref
      ? (JSON.parse(this.options.vault.open(endpoint.custom_headers_ref)) as Record<string, string>)
      : {};
    const headers: Record<string, string> = {
      ...custom,
      'content-type': 'application/json',
      'user-agent': 'CommercePlatform-Webhooks/1.0',
      'webhook-id': webhookId,
      'webhook-timestamp': String(timestamp),
      'webhook-signature': signature,
      'webhook-event': point.key,
      'webhook-environment': encodePublicId('env', environmentId),
      'webhook-delivery': webhookId,
      'webhook-attempt': '1',
    };
    const recordedHeaders: Record<string, string> = {
      ...headers,
      'webhook-signature': redactSignature(signature),
    };
    for (const name of Object.keys(custom)) recordedHeaders[name] = '[redacted]';
    let address: string | null = null;
    let response: SentCall['response'] = null;
    let failureOf: SentCall['failure'] = null;
    try {
      const url = new URL(endpoint.target_url);
      address = await resolveSafeAddress(url, this.options.resolve ?? systemResolver);
      response = await (this.options.send ?? httpSend)({
        url,
        address,
        headers,
        body,
        // The point's timeout, shortened by the endpoint's own when that is lower.
        timeoutMs: Math.min(point.timeoutMs, endpoint.timeout_ms),
        maxResponseBytes: this.options.maxResponseBytes ?? MAX_RESPONSE_BYTES,
      });
    } catch (error) {
      failureOf =
        error instanceof SendError
          ? { kind: error.kind, message: error.message }
          : error instanceof SsrfBlockedError
            ? { kind: 'ssrf_blocked', message: error.message }
            : {
                kind: 'connection',
                message: error instanceof Error ? error.message : String(error),
              };
    }
    // §9.6: only HTTP 200 is an answer.
    if (response && response.status !== 200) {
      failureOf = { kind: 'http_status', message: `HTTP ${String(response.status)}` };
    }
    return {
      address,
      response,
      failure: failureOf,
      status: response?.status ?? null,
      durationMs: Math.max(0, this.#now() - started),
      recordedHeaders,
    };
  }

  #remember(key: string, value: unknown, ttlSeconds: number): void {
    if (this.#cache.size >= (this.options.cacheEntries ?? 10_000)) {
      const oldest = this.#cache.keys().next().value;
      if (oldest !== undefined) this.#cache.delete(oldest);
    }
    this.#cache.set(key, { value, expiresAt: this.#now() + ttlSeconds * 1000 });
  }

  /** Runs `fn` in the caller's scope when it is this environment's, else in a scope of its own. */
  async #inScope<T>(environment: ExtensionTarget['environment'], fn: () => Promise<T>): Promise<T> {
    const active = currentScope();
    if (active && active.kind === 'environment' && active.environmentId === environment.id) {
      return fn();
    }
    const scope: Scope = {
      kind: 'environment',
      organizationId: environment.organizationId,
      environmentId: environment.id,
    };
    return runInScope(scope, fn);
  }
}

type SentCall = {
  address: string | null;
  response: { status: number; headers: Record<string, string>; body: string } | null;
  failure: { kind: ErrorKind; message: string } | null;
  status: number | null;
  durationMs: number;
  recordedHeaders: Record<string, string>;
};

function failure(
  reason: ExtensionFailureReason,
  endpointId: string | null,
  appId: string | null,
  deliveryId: string | null = null,
  status: number | null = null,
  detail: string | null = null,
): ExtensionFailure {
  return { ok: false, reason, endpointId, appId, deliveryId, status, detail };
}

/** JSON, the point's response schema, then the point's own rule (§9.6 "Validation"). */
function validateAnswer(
  point: ExtensionPoint,
  request: unknown,
  body: string,
): { ok: true; value: unknown } | { ok: false; detail: string } {
  let json: unknown;
  try {
    json = JSON.parse(body);
  } catch {
    return { ok: false, detail: 'not_json' };
  }
  const parsed = point.response.safeParse(json);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    return { ok: false, detail: `schema:${issue ? issue.path.join('.') || '(root)' : '(root)'}` };
  }
  const reason = point.validate?.(request, parsed.data) ?? null;
  return reason ? { ok: false, detail: reason } : { ok: true, value: parsed.data };
}

type LogInput = {
  deliveryId: string;
  endpoint: EndpointRow;
  point: ExtensionPoint;
  body: string;
  requestId: string;
  startedAt: Date;
  outcome: { kind: 'skipped' } | ({ kind: 'sent' } & SentCall);
};

/** The `webhook_delivery` (kind `sync_call`) and its attempt. Runs in scope. */
async function logCall(input: LogInput): Promise<void> {
  const { outcome } = input;
  const payload = JSON.parse(input.body) as Record<string, unknown>;
  const sent = outcome.kind === 'sent' ? outcome : null;
  const succeeded = sent !== null && sent.failure === null;
  await db.insert(schema.webhookDelivery).values({
    id: input.deliveryId,
    environment_id: input.endpoint.environment_id,
    webhook_endpoint_id: input.endpoint.id,
    kind: 'sync_call',
    event_type: input.point.key,
    payload,
    payload_bytes: Buffer.byteLength(input.body),
    status: sent === null ? 'discarded' : succeeded ? 'succeeded' : 'failed',
    status_note: sent === null ? 'circuit_open' : (sent.failure?.message.slice(0, 200) ?? null),
    attempt_count: sent === null ? 0 : 1,
    first_attempted_at: sent === null ? null : input.startedAt,
    last_attempted_at: sent === null ? null : input.startedAt,
    succeeded_at: succeeded ? new Date(input.startedAt.getTime() + sent.durationMs) : null,
    last_response_status: sent?.status ?? null,
    last_error_kind: sent?.failure?.kind ?? null,
    duration_ms: sent?.durationMs ?? null,
    correlation_id: input.requestId,
  });
  if (sent === null) return;
  await db.insert(schema.webhookDeliveryAttempt).values({
    environment_id: input.endpoint.environment_id,
    webhook_delivery_id: input.deliveryId,
    attempt_number: 1,
    started_at: input.startedAt,
    duration_ms: sent.durationMs,
    request_url: input.endpoint.target_url,
    resolved_ip: sent.address,
    request_headers: sent.recordedHeaders,
    response_status: sent.status,
    response_headers: sent.response?.headers ?? null,
    response_body: sent.response?.body.slice(0, STORED_BODY_BYTES) ?? null,
    error_kind: sent.failure?.kind ?? null,
    error_message: sent.failure?.message.slice(0, 500) ?? null,
  });
}

/** Mirrors a breaker transition on the endpoint row (§5.9 `circuit_state`). Runs in scope. */
async function persistTransition(endpointId: string, transition: Transition): Promise<void> {
  await db
    .update(schema.webhookEndpoint)
    .set({
      circuit_state: transition.to,
      circuit_opened_at: transition.to === 'closed' ? null : transition.at,
    })
    .where(sql`${schema.webhookEndpoint.id} = ${endpointId}`);
}

/**
 * Fail-closed (§9.6): the answer, or `EXTENSION_FAILED` (502) naming the point and the reason.
 * For points such as `checkout.calculate_taxes` on completion or the payment sessions.
 */
export function failClosed<T>(point: ExtensionPoint, outcome: ExtensionOutcome<T>): T {
  if (outcome.ok) return outcome.value;
  throw new ApiError({
    code: 'EXTENSION_FAILED',
    details: {
      extension_point: point.key,
      reason: outcome.reason,
      ...(outcome.endpointId ? { endpoint_id: encodePublicId('whe', outcome.endpointId) } : {}),
      ...(outcome.deliveryId ? { delivery_id: encodePublicId('whd', outcome.deliveryId) } : {}),
    },
  });
}

/** Fail-open (§9.6): the answer, or the fallback the owning module computes without the app. */
export function failOpen<T, F>(outcome: ExtensionOutcome<T>, fallback: F): T | F {
  return outcome.ok ? outcome.value : fallback;
}
