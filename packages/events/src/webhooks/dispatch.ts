import { encodePublicId } from '@commerce/contracts';
import { db, runCrossEnv, runInScope, schema, sql, type Scope } from '@commerce/db';
import { emitEvent } from '../emit.js';
import { httpSend, SendError, type Sender } from './http.js';
import { NoopWebhookNotifier, type WebhookNotifier } from './notifier.js';
import { MAX_ATTEMPTS, nextDelayMs } from './retry.js';
import { redactSignature, signatureHeader } from './signing.js';
import { resolveSafeAddress, SsrfBlockedError, systemResolver, type HostResolver } from './ssrf.js';
import type { SecretVault } from './vault.js';

export type DispatchDeps = {
  vault: SecretVault;
  send?: Sender;
  resolve?: HostResolver;
  notifier?: WebhookNotifier;
  now?: () => Date;
  random?: () => number;
  onError?: (error: unknown) => void;
};

export type Claimed = { id: string; environment_id: string; organization_id: string };
type ErrorKind = (typeof schema.WEBHOOK_ERROR_KINDS)[number];

const BATCH = 50;
const FAILURE_STREAK_TO_DISABLE = 20;
const SSRF_STREAK_TO_DISABLE = 3;

/**
 * Claims the due deliveries of all environments (F04 §8.12) and sends each one. A delivery is due
 * when it is `pending`, `retrying` or `blocked`, its time has come and its endpoint is active.
 * Per endpoint at most `max_concurrency` are in flight; with `strict_ordering` a delivery waits
 * while an earlier one of its subject is unresolved. Returns how many it sent.
 */
export async function dispatchDue(deps: DispatchDeps, limit: number = BATCH): Promise<number> {
  const claimed = await claimDue(deps.now?.() ?? new Date(), limit);
  await Promise.all(
    claimed.map((row) =>
      deliver(row, deps).catch((error: unknown) => {
        deps.onError?.(error);
      }),
    ),
  );
  return claimed.length;
}

async function claimDue(now: Date, limit: number): Promise<Claimed[]> {
  return runCrossEnv('webhook_dispatch', async () => {
    // Pending deliveries behind an unresolved predecessor are shown as blocked (7.5).
    await db.execute(sql`
      update webhook_delivery d set status = 'blocked'
      from webhook_endpoint e
      where e.id = d.webhook_endpoint_id and e.strict_ordering and d.status = 'pending'
        and exists (select 1 from webhook_delivery p
                    where p.webhook_endpoint_id = d.webhook_endpoint_id and p.subject_id = d.subject_id
                      and p.subject_sequence < d.subject_sequence
                      and p.status in ('pending', 'retrying', 'in_flight', 'blocked'))`);
    const result = await db.execute<Claimed>(sql`
      with candidates as (
        select d.id,
               row_number() over (partition by d.webhook_endpoint_id
                                  order by d.subject_sequence nulls last, d.created_at) as rn,
               e.max_concurrency - (select count(*) from webhook_delivery x
                                    where x.webhook_endpoint_id = e.id and x.status = 'in_flight') as slots
        from webhook_delivery d
        join webhook_endpoint e on e.id = d.webhook_endpoint_id
        where d.status in ('pending', 'retrying', 'blocked')
          and d.next_attempt_at <= ${now.toISOString()}::timestamptz
          and e.status = 'active' and e.deleted_at is null
          and not (e.strict_ordering and exists (
            select 1 from webhook_delivery p
            where p.webhook_endpoint_id = d.webhook_endpoint_id and p.subject_id = d.subject_id
              and p.subject_sequence < d.subject_sequence
              and p.status in ('pending', 'retrying', 'in_flight', 'blocked')))
      ), picked as (
        select id from webhook_delivery
        where id in (select id from candidates where rn <= slots)
        order by created_at limit ${limit} for update skip locked
      )
      update webhook_delivery d set status = 'in_flight'
      from picked, environment en
      where d.id = picked.id and en.id = d.environment_id
      returning d.id, d.environment_id, en.organization_id`);
    return result.rows;
  });
}

type EndpointRow = typeof schema.webhookEndpoint.$inferSelect;
type DeliveryRow = typeof schema.webhookDelivery.$inferSelect;

function scopeOf(row: Claimed): Scope {
  return {
    kind: 'environment',
    organizationId: row.organization_id,
    environmentId: row.environment_id,
  };
}

function classify(error: unknown): { kind: ErrorKind; message: string } {
  if (error instanceof SendError) return { kind: error.kind, message: error.message };
  if (error instanceof SsrfBlockedError) return { kind: 'ssrf_blocked', message: error.message };
  return { kind: 'connection', message: error instanceof Error ? error.message : String(error) };
}

export async function deliver(row: Claimed, deps: DispatchDeps): Promise<void> {
  const scope = scopeOf(row);
  const loaded = await runInScope(scope, async () => {
    const [delivery] = await db
      .select()
      .from(schema.webhookDelivery)
      .where(sql`${schema.webhookDelivery.id} = ${row.id}`);
    const [endpoint] = delivery
      ? await db
          .select()
          .from(schema.webhookEndpoint)
          .where(sql`${schema.webhookEndpoint.id} = ${delivery.webhook_endpoint_id}`)
      : [];
    return { delivery, endpoint };
  });
  const { delivery, endpoint } = loaded;
  if (!delivery || !endpoint) return;
  const result = await attempt(endpoint, delivery, row.environment_id, deps);
  await runInScope(scope, () =>
    recordAttempt(endpoint, delivery, row.environment_id, result, deps),
  );
}

export type AttemptResult = {
  attemptNumber: number;
  startedAt: Date;
  durationMs: number;
  address: string | null;
  recordedHeaders: Record<string, string>;
  response: { status: number; headers: Record<string, string>; body: string } | null;
  failure: { kind: ErrorKind; message: string } | null;
  success: boolean;
  gone: boolean;
  ssrf: boolean;
  outcome: 'succeeded' | 'retrying' | 'failed';
  nextAt: Date | null;
};

/** Signs and sends one attempt. No database access: safe to run outside a scope. */
export async function attempt(
  endpoint: EndpointRow,
  delivery: DeliveryRow,
  environmentId: string,
  deps: DispatchDeps,
): Promise<AttemptResult> {
  const now = deps.now ?? (() => new Date());
  const body = JSON.stringify(delivery.payload ?? {});
  const attemptNumber = delivery.attempt_count + 1;
  const startedAt = now();
  const timestamp = Math.floor(startedAt.getTime() / 1000);
  const webhookId = delivery.domain_event_id
    ? encodePublicId('evt', delivery.domain_event_id)
    : encodePublicId('whd', delivery.id);
  const secrets = [deps.vault.open(endpoint.secret_ref)];
  if (
    endpoint.previous_secret_ref &&
    endpoint.previous_secret_expires_at &&
    endpoint.previous_secret_expires_at > startedAt
  ) {
    secrets.push(deps.vault.open(endpoint.previous_secret_ref));
  }
  const signature = signatureHeader(secrets, webhookId, timestamp, body);
  const custom: Record<string, string> = endpoint.custom_headers_ref
    ? (JSON.parse(deps.vault.open(endpoint.custom_headers_ref)) as Record<string, string>)
    : {};
  const headers: Record<string, string> = {
    ...custom,
    'content-type': 'application/json',
    'user-agent': 'CommercePlatform-Webhooks/1.0',
    'webhook-id': webhookId,
    'webhook-timestamp': String(timestamp),
    'webhook-signature': signature,
    'webhook-event': delivery.event_type,
    'webhook-environment': encodePublicId('env', environmentId),
    'webhook-delivery': encodePublicId('whd', delivery.id),
    'webhook-attempt': String(attemptNumber),
    ...(delivery.replay_of_delivery_id
      ? { 'webhook-replay': encodePublicId('whd', delivery.replay_of_delivery_id) }
      : {}),
  };
  const recordedHeaders: Record<string, string> = { ...headers };
  recordedHeaders['webhook-signature'] = redactSignature(signature);
  for (const name of Object.keys(custom)) recordedHeaders[name] = '[redacted]';

  let response: AttemptResult['response'] = null;
  let failure: AttemptResult['failure'] = null;
  let address: string | null = null;
  const url = new URL(endpoint.target_url);
  try {
    // BR-F04-74: resolved again on every attempt; a blocked answer sends nothing.
    address = await resolveSafeAddress(url, deps.resolve ?? systemResolver);
    response = await (deps.send ?? httpSend)({
      url,
      address,
      headers,
      body,
      timeoutMs: endpoint.timeout_ms,
    });
  } catch (error) {
    failure = classify(error);
  }
  const durationMs = now().getTime() - startedAt.getTime();
  const status = response?.status ?? null;
  const success = response !== null && status !== null && status >= 200 && status < 300;
  const gone = status === 410;
  if (response && !success) failure = { kind: 'http_status', message: `HTTP ${String(status)}` };
  let delayMs: number | null = null;
  if (!success && !gone && delivery.kind !== 'test') {
    const retryAfter = response?.headers['retry-after'];
    const seconds = status === 429 && retryAfter ? Number(retryAfter) : undefined;
    delayMs = nextDelayMs(attemptNumber, deps.random, seconds);
  }
  const outcome: AttemptResult['outcome'] = success
    ? 'succeeded'
    : gone || delayMs === null
      ? 'failed'
      : 'retrying';
  return {
    attemptNumber,
    startedAt,
    durationMs,
    address,
    recordedHeaders,
    response,
    failure,
    success,
    gone,
    ssrf: failure?.kind === 'ssrf_blocked',
    outcome,
    nextAt: delayMs === null ? null : new Date(startedAt.getTime() + delayMs),
  };
}

/** Writes the attempt, the delivery's new state and the endpoint's reaction. Runs in scope. */
export async function recordAttempt(
  endpoint: EndpointRow,
  delivery: DeliveryRow,
  environmentId: string,
  r: AttemptResult,
  deps: DispatchDeps,
): Promise<void> {
  const now = deps.now ?? (() => new Date());
  const status = r.response?.status ?? null;
  {
    await db.insert(schema.webhookDeliveryAttempt).values({
      webhook_delivery_id: delivery.id,
      attempt_number: r.attemptNumber,
      started_at: r.startedAt,
      duration_ms: r.durationMs,
      request_url: endpoint.target_url,
      resolved_ip: r.address,
      request_headers: r.recordedHeaders,
      response_status: status,
      response_headers: r.response?.headers ?? null,
      response_body: r.response?.body ?? null,
      error_kind: r.failure?.kind ?? null,
      error_message: r.failure?.message.slice(0, 500) ?? null,
      next_retry_at: r.outcome === 'retrying' ? r.nextAt : null,
    });
    await db
      .update(schema.webhookDelivery)
      .set({
        status: r.outcome,
        attempt_count: r.attemptNumber,
        next_attempt_at: r.outcome === 'retrying' ? r.nextAt : null,
        first_attempted_at: delivery.first_attempted_at ?? r.startedAt,
        last_attempted_at: r.startedAt,
        succeeded_at: r.success ? now() : null,
        last_response_status: status,
        last_error_kind: r.failure?.kind ?? null,
        duration_ms: r.durationMs,
      })
      .where(sql`${schema.webhookDelivery.id} = ${delivery.id}`);
    // A final outcome of a replay-job delivery moves the job's counters.
    if (delivery.replay_job_id && r.outcome !== 'retrying') {
      await db.execute(
        r.outcome === 'succeeded'
          ? sql`update webhook_replay_job set succeeded = succeeded + 1 where id = ${delivery.replay_job_id}`
          : sql`update webhook_replay_job set failed = failed + 1 where id = ${delivery.replay_job_id}`,
      );
    }
    // A test send is a single attempt and says nothing about the endpoint's health.
    if (delivery.kind !== 'test') {
      await updateEndpointHealth(endpoint, {
        success: r.success,
        finalFailure: r.outcome === 'failed' && !r.success,
        gone: r.gone,
        ssrf: r.ssrf,
        now: now(),
        notifier: deps.notifier ?? new NoopWebhookNotifier(),
        environmentId,
      });
    }
  }
}

type Health = {
  success: boolean;
  finalFailure: boolean;
  gone: boolean;
  ssrf: boolean;
  now: Date;
  notifier: WebhookNotifier;
  environmentId: string;
};

const HOUR = 3_600_000;

/** F04 §8.14, BR-F04-73/74: the endpoint's reaction to the outcome of a delivery. Runs in scope. */
async function updateEndpointHealth(endpoint: EndpointRow, health: Health): Promise<void> {
  const [current] = await db
    .select()
    .from(schema.webhookEndpoint)
    .where(sql`${schema.webhookEndpoint.id} = ${endpoint.id}`)
    .for('update');
  if (!current) return;
  const notifications: (1 | 2 | 3 | 'recovered')[] = [];
  const set: Partial<typeof schema.webhookEndpoint.$inferInsert> = {};
  let disable: (typeof schema.WEBHOOK_DISABLED_REASONS)[number] | null = null;

  set.ssrf_block_streak = health.ssrf ? current.ssrf_block_streak + 1 : 0;
  if (health.ssrf && set.ssrf_block_streak >= SSRF_STREAK_TO_DISABLE) disable = 'ssrf_blocked';
  if (health.gone) disable = 'gone_410';

  if (health.success) {
    set.consecutive_failures = 0;
    set.failing_since = null;
    set.last_success_at = health.now;
    if (current.failure_notified_level > 0) {
      notifications.push('recovered');
      set.failure_notified_level = 0;
    }
  } else if (health.finalFailure) {
    set.consecutive_failures = current.consecutive_failures + 1;
    set.last_failure_at = health.now;
    const since = current.failing_since ?? health.now;
    set.failing_since = since;
    let level = current.failure_notified_level;
    if (level < 1) {
      notifications.push(1);
      level = 1;
    }
    const failingMs = health.now.getTime() - since.getTime();
    if (failingMs >= 24 * HOUR && level < 2) {
      notifications.push(2);
      level = 2;
    }
    if (
      failingMs >= 72 * HOUR &&
      set.consecutive_failures >= FAILURE_STREAK_TO_DISABLE &&
      (current.last_success_at === null || current.last_success_at < since)
    ) {
      disable ??= 'auto_failure';
    }
    set.failure_notified_level = level;
  }
  if (disable && current.status !== 'disabled') {
    set.status = 'disabled';
    set.disabled_reason = disable;
    set.disabled_at = health.now;
    if (disable === 'auto_failure') {
      set.failure_notified_level = 3;
      notifications.push(3);
    }
  }
  if (Object.keys(set).length > 0) {
    await db
      .update(schema.webhookEndpoint)
      .set({ ...set, version: sql`${schema.webhookEndpoint.version} + 1` })
      .where(sql`${schema.webhookEndpoint.id} = ${endpoint.id}`);
  }
  if (set.status === 'disabled') {
    await emitEvent({
      type: 'webhook_endpoint.disabled',
      subject: { id: endpoint.id },
      data: {
        id: encodePublicId('whe', endpoint.id),
        name: endpoint.name,
        target_url: endpoint.target_url,
        status: 'disabled',
        disabled_reason: set.disabled_reason,
        failing_since: (set.failing_since ?? current.failing_since)?.toISOString() ?? null,
        consecutive_failures: set.consecutive_failures ?? current.consecutive_failures,
      },
      actor: { type: 'system', id: null },
    });
  }
  for (const level of notifications) {
    await health.notifier.notify({
      environmentId: health.environmentId,
      endpointId: endpoint.id,
      endpointName: endpoint.name,
      level,
    });
  }
}

export { MAX_ATTEMPTS };
