import { randomUUID } from 'node:crypto';
import {
  ADAPTER_ERROR_CODES,
  ApiError,
  AUTH_ADAPTER_ERRORS,
  BUSINESS_ADAPTER_ERRORS,
  TRANSIENT_ADAPTER_ERRORS,
  integrationError,
  secretCredentialFields,
  type AdapterError,
  type IntegrationCategory,
  type IntegrationLogKind,
} from '@commerce/contracts';
import { and, currentScope, db, desc, eq, inArray, schema, sql } from '@commerce/db';
import { emitEvent } from '@commerce/events';
import { redactSecrets, REDACTED } from '../redact.js';
import { adapterErrorOf, type AdapterContext, type AdapterResult } from './adapters.js';
import { openBlob } from './credentials.js';
import { computeHealth, pushCall, pushCheck, readHealthState, type HealthState } from './health.js';
import { connectionId, connectionSnapshot } from './present.js';
import type { IntegrationsDependencies } from './ports.js';
import { OutboundThrottle } from './throttle.js';

// F24.4: `IntegrationService` (§9.2) — `invoke` (§8.1), the logs, the health window and the alerts.
// Everything here runs inside an environment scope (`runInScope`); host modules call it from theirs.

type ConnectionRow = schema.IntegrationConnectionRow;
type DefinitionRow = schema.IntegrationDefinitionRow;

const HOUR_MS = 3_600_000;
export const ALERT_DEDUPE_MS = 6 * HOUR_MS;
const AUTH_SUSPEND_AFTER_CALLS = 5;
const AUTH_SUSPEND_AFTER_MS = 10 * 60_000;
const MAX_LOG_BYTES = 16 * 1024;
const READ_SAMPLE_RATE = 0.1;
const TRANSIENT_RETRY_DELAYS_MS = [1_000, 4_000, 15_000];
const MAX_RETRY_AFTER_MS = 15 * 60_000;
const SYNC_PATH_MAX_MS = 20_000;
const BACKGROUND_MAX_MS = 120_000;
/** Methods that work on a connection that is not `active` yet (§8.1). */
const PRE_ACTIVE_METHODS = new Set(['test_connection', 'get_account']);

export type InvokeOptions = {
  idempotencyKey?: string;
  deadlineMs?: number;
  syncJobId?: string;
  /** A background job: transient errors and rate limits are retried (§8.8). Host calls on a checkout path are not. */
  background?: boolean;
  logKind?: IntegrationLogKind;
  requestId?: string;
  entity?: { type: string; id: string };
  locale?: string;
  retriedAfterRefresh?: boolean;
};

export type LogEntry = {
  kind: IntegrationLogKind;
  level?: 'debug' | 'info' | 'warn' | 'error';
  method?: string | null;
  direction?: 'outbound' | 'inbound' | 'internal';
  request?: unknown;
  response?: unknown;
  statusCode?: number | null;
  durationMs?: number | null;
  error?: AdapterError | null;
  syncJobId?: string | null;
  entity?: { type: string; id: string } | null;
  externalId?: string | null;
  correlationId?: string | null;
  message?: string | null;
};

function failure(
  code: string,
  message: string,
  retryable = false,
  extra: Partial<AdapterError> = {},
): AdapterResult<never> {
  return { ok: false, error: { code, message, retryable, ...extra } };
}

function secretKeys(definition: DefinitionRow): Set<string> {
  const keys = new Set(secretCredentialFields(definition.credentials_schema));
  const properties = definition.settings_schema['properties'];
  if (properties !== null && typeof properties === 'object') {
    for (const [name, value] of Object.entries(properties as Record<string, unknown>)) {
      if ((value as { 'x-secret'?: unknown } | null)?.['x-secret'] === true) keys.add(name);
    }
  }
  return keys;
}

/** Redacts a payload for the log (F04 §8.19 keys, the definition's secret fields, the secret values themselves) and caps it at 16 KB. */
export function redactForLog(
  value: unknown,
  keys: ReadonlySet<string>,
  secretValues: readonly string[] = [],
): Record<string, unknown> | null {
  if (value === undefined || value === null) return null;
  const strip = (node: unknown, depth: number): unknown => {
    if (depth > 12) return '[TOO DEEP]';
    if (Array.isArray(node)) return node.map((item) => strip(item, depth + 1));
    if (node !== null && typeof node === 'object') {
      return Object.fromEntries(
        Object.entries(node as Record<string, unknown>).map(([key, item]) => [
          key,
          keys.has(key) ? REDACTED : strip(item, depth + 1),
        ]),
      );
    }
    return node;
  };
  let text = JSON.stringify(redactSecrets(strip(value, 0)));
  for (const secret of secretValues) {
    if (secret.length >= 6) text = text.split(secret).join(REDACTED);
  }
  if (Buffer.byteLength(text) > MAX_LOG_BYTES) {
    return { _truncated: true, preview: text.slice(0, 2048) };
  }
  const parsed: unknown = JSON.parse(text);
  return parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed)
    ? (parsed as Record<string, unknown>)
    : { value: parsed };
}

/** The URL of a call without the query string, where secrets travel (§5.5). */
export function stripQuery(url: string): string {
  const cut = url.indexOf('?');
  return cut < 0 ? url : url.slice(0, cut);
}

export class IntegrationService {
  readonly #throttle = new OutboundThrottle();

  constructor(private readonly deps: IntegrationsDependencies) {}

  // ---------------------------------------------------------------------------------------------
  // Lookups

  async loadConnection(id: string, options: { lock?: boolean } = {}): Promise<ConnectionRow> {
    const query = db
      .select()
      .from(schema.integrationConnection)
      .where(eq(schema.integrationConnection.id, id))
      .limit(1);
    const rows = await (options.lock ? query.for('no key update') : query);
    const row = rows[0];
    if (!row) throw new ApiError({ code: 'NOT_FOUND' });
    return row;
  }

  async loadDefinition(id: string): Promise<DefinitionRow> {
    const rows = await db
      .select()
      .from(schema.integrationDefinition)
      .where(eq(schema.integrationDefinition.id, id))
      .limit(1);
    const row = rows[0];
    if (!row) throw new ApiError({ code: 'NOT_FOUND' });
    return row;
  }

  /** What a host module needs to bind a connection (F16 connector gateways); null when absent. */
  async findConnectionInfo(connectionIdRaw: string): Promise<{
    definitionKey: string;
    category: string;
    mode: 'test' | 'live';
    status: string;
    supportedCurrencies: string[];
    supportedCountries: string[];
  } | null> {
    const [row] = await db
      .select()
      .from(schema.integrationConnection)
      .where(eq(schema.integrationConnection.id, connectionIdRaw))
      .limit(1);
    if (!row || row.deleted_at !== null) return null;
    const definition = await this.loadDefinition(row.integration_definition_id);
    return {
      definitionKey: definition.key,
      category: definition.category,
      mode: row.mode,
      status: row.status,
      supportedCurrencies: definition.supported_currencies ?? [],
      supportedCountries: definition.supported_countries ?? [],
    };
  }

  /** `IntegrationService.capabilities` (§9.2): the enabled capabilities of a connection. */
  async capabilities(connectionIdRaw: string): Promise<string[]> {
    const row = await this.loadConnection(connectionIdRaw);
    const definition = await this.loadDefinition(row.integration_definition_id);
    return enabledCapabilities(row, definition);
  }

  /** `IntegrationService.find_connections` (§9.2): discovery for host settings pickers. */
  async findConnections(
    category: IntegrationCategory,
    options: {
      channelId?: string;
      capability?: string;
      status?: schema.ConnectionStatusValue;
    } = {},
  ): Promise<ConnectionRow[]> {
    const rows = await db
      .select({
        connection: schema.integrationConnection,
        definition: schema.integrationDefinition,
      })
      .from(schema.integrationConnection)
      .innerJoin(
        schema.integrationDefinition,
        eq(schema.integrationConnection.integration_definition_id, schema.integrationDefinition.id),
      )
      .where(
        and(
          eq(schema.integrationDefinition.category, category),
          eq(schema.integrationConnection.status, options.status ?? 'active'),
          sql`${schema.integrationConnection.deleted_at} is null`,
        ),
      );
    return rows
      .filter(({ connection, definition }) => {
        if (options.channelId !== undefined && connection.channel_ids !== null) {
          if (!connection.channel_ids.includes(options.channelId)) return false;
        }
        return (
          options.capability === undefined ||
          enabledCapabilities(connection, definition).includes(options.capability)
        );
      })
      .map(({ connection }) => connection);
  }

  // ---------------------------------------------------------------------------------------------
  // invoke (§8.1, §8.8)

  async invoke(
    connectionIdRaw: string,
    method: string,
    input: unknown,
    options: InvokeOptions = {},
  ): Promise<AdapterResult> {
    const row = await this.loadConnection(connectionIdRaw);
    const definition = await this.loadDefinition(row.integration_definition_id);
    if (row.deleted_at !== null) throw integrationError('INTEGRATION_NOT_ACTIVE');
    if (row.status !== 'active' && !PRE_ACTIVE_METHODS.has(method)) {
      throw integrationError(
        row.status === 'reauthorization_required'
          ? 'INTEGRATION_REAUTH_REQUIRED'
          : 'INTEGRATION_NOT_ACTIVE',
        undefined,
        { status: row.status },
      );
    }
    const contract = this.deps.contracts.method(definition.category, method);
    if (!contract)
      return failure(
        'UNSUPPORTED',
        `The ${definition.category} contract has no method "${method}".`,
      );
    if (
      contract.capability &&
      !enabledCapabilities(row, definition).includes(contract.capability)
    ) {
      return failure('UNSUPPORTED', `The capability "${contract.capability}" is not enabled.`);
    }
    if (definition.provider_type === 'app') {
      return failure(
        'UNSUPPORTED',
        'App-based connectors are routed through integration.invoke (F24.8).',
      );
    }
    const adapter = this.deps.adapters.get(definition.key);
    if (!adapter) {
      return failure(
        'UNSUPPORTED',
        `No adapter for "${definition.key}" is installed in this deployment.`,
      );
    }

    const scope = currentScope();
    if (scope?.kind !== 'environment')
      throw new Error('IntegrationService.invoke needs an environment scope.');
    const blob = await this.#credentialsOf(row, definition);
    const requestId = options.requestId ?? `int_${randomUUID()}`;
    const idempotencyKey = options.idempotencyKey ?? randomUUID();
    const background = options.background === true || options.syncJobId !== undefined;
    const maxBudget = background ? BACKGROUND_MAX_MS : SYNC_PATH_MAX_MS;
    const timeoutMs = Math.min(options.deadlineMs ?? contract.timeoutMs, maxBudget);
    const secrets = Object.values(blob.fields).filter((v): v is string => typeof v === 'string');
    const keys = secretKeys(definition);
    const throttleKey =
      definition.rate_limit?.per === 'account' && row.external_account_id
        ? `account:${definition.key}:${row.external_account_id}`
        : `connection:${row.id}`;

    let attempt = 0;
    let refreshed = options.retriedAfterRefresh === true;
    for (;;) {
      if (definition.rate_limit) {
        const wait = this.#throttle.acquire(
          throttleKey,
          definition.rate_limit,
          this.deps.now().getTime(),
        );
        if (wait === null) {
          return failure(
            'RATE_LIMITED',
            'The outbound rate limit of this connection is exhausted.',
            true,
            {
              retry_after_s: 1,
            },
          );
        }
        if (wait > 0) await this.deps.sleep(wait);
      }
      const context: AdapterContext = {
        connectionId: connectionId(row.id),
        environmentId: scope.environmentId,
        organizationId: scope.organizationId,
        definitionKey: definition.key,
        mode: row.mode,
        settings: row.settings,
        credentials: blob.fields,
        deadlineAt: this.deps.now().getTime() + timeoutMs,
        idempotencyKey,
        requestId,
        ...(options.locale ? { locale: options.locale } : {}),
      };
      const started = this.deps.now().getTime();
      const raw = await withDeadline(adapter.call(method, context, input), timeoutMs);
      const durationMs = Math.max(0, this.deps.now().getTime() - started);
      let error = raw.timedOut
        ? { code: 'TIMEOUT', message: 'The provider did not answer in time.', retryable: true }
        : raw.threw
          ? { code: 'UNAVAILABLE', message: 'The adapter failed unexpectedly.', retryable: true }
          : adapterErrorOf(raw.value);
      let output: unknown = raw.value;
      if (!error && contract.output) {
        const checked = contract.output.safeParse(raw.value);
        if (checked.success) output = checked.data;
        else {
          error = {
            code: 'PROVIDER_ERROR',
            message: 'The adapter returned an output that does not match its contract.',
            retryable: false,
            details: { reason: 'invalid_adapter_output' },
          };
        }
      }

      await this.#afterAttempt(row, definition, {
        method,
        kind: options.logKind ?? 'api_call',
        input: redactForLog(input, keys, secrets),
        output: error ? null : redactForLog(output, keys, secrets),
        error: error ?? null,
        durationMs,
        effect: contract.effect,
        syncJobId: options.syncJobId ?? null,
        entity: options.entity ?? null,
        correlationId: requestId,
      });

      if (!error) return { ok: true, output };

      // §8.1: one refresh and retry on AUTH_EXPIRED; §8.8 retry classes.
      if (error.code === 'AUTH_EXPIRED' && definition.auth_type === 'oauth2' && !refreshed) {
        refreshed = true;
        if (await this.deps.refresher.refresh(row.id)) continue;
      }
      if (error.code === 'RATE_LIMITED') {
        if (definition.rate_limit) this.#throttle.penalize(throttleKey, this.deps.now().getTime());
        if (background && attempt < 3) {
          const waitMs = Math.min(
            error.retry_after_s !== undefined ? error.retry_after_s * 1000 : 2 ** attempt * 1000,
            MAX_RETRY_AFTER_MS,
          );
          attempt += 1;
          await this.deps.sleep(waitMs);
          continue;
        }
      } else if (TRANSIENT_ADAPTER_ERRORS.has(error.code) && background && attempt < 3) {
        await this.deps.sleep(TRANSIENT_RETRY_DELAYS_MS[attempt] ?? 15_000);
        attempt += 1;
        continue;
      } else if (error.code === 'PROVIDER_ERROR' && background && attempt < 1) {
        attempt += 1;
        continue;
      }
      return { ok: false, error };
    }
  }

  async #credentialsOf(row: ConnectionRow, definition: DefinitionRow) {
    const sharedId = row.settings['credentials_from_connection_id'];
    if (typeof sharedId === 'string' && sharedId !== '') {
      // BR-F24-03: same environment, same vendor; the secret is resolved at call time.
      const shared = await db
        .select({
          connection: schema.integrationConnection,
          vendor: schema.integrationDefinition.vendor,
        })
        .from(schema.integrationConnection)
        .innerJoin(
          schema.integrationDefinition,
          eq(
            schema.integrationConnection.integration_definition_id,
            schema.integrationDefinition.id,
          ),
        )
        .where(eq(schema.integrationConnection.id, sharedId))
        .limit(1);
      const found = shared[0];
      if (found && found.vendor === definition.vendor && found.connection.deleted_at === null) {
        return openBlob(this.deps.vault, found.connection.credentials_ref);
      }
    }
    return openBlob(this.deps.vault, row.credentials_ref);
  }

  async #afterAttempt(
    row: ConnectionRow,
    definition: DefinitionRow,
    attempt: {
      method: string;
      kind: IntegrationLogKind;
      input: Record<string, unknown> | null;
      output: Record<string, unknown> | null;
      error: AdapterError | null;
      durationMs: number;
      effect: 'read' | 'write';
      syncJobId: string | null;
      entity: { type: string; id: string } | null;
      correlationId: string;
    },
  ): Promise<void> {
    const now = this.deps.now();
    const debug =
      row.debug_logging_until !== null && row.debug_logging_until.getTime() > now.getTime();
    const mustLog =
      attempt.error !== null ||
      attempt.effect === 'write' ||
      attempt.kind !== 'api_call' ||
      debug ||
      this.deps.random() < READ_SAMPLE_RATE;
    if (mustLog) {
      await this.log(row.id, {
        kind: attempt.kind,
        level: attempt.error ? 'error' : 'info',
        method: attempt.method,
        direction: 'outbound',
        request: attempt.input,
        response: attempt.output,
        durationMs: attempt.durationMs,
        error: attempt.error,
        syncJobId: attempt.syncJobId,
        entity: attempt.entity,
        correlationId: attempt.correlationId,
      });
    }
    await this.#recordOutcome(
      row.id,
      definition,
      attempt.method,
      attempt.error,
      attempt.durationMs,
      now,
    );
  }

  // ---------------------------------------------------------------------------------------------
  // Logs (§5.5)

  /** `IntegrationService.log` (§9.2): host modules log domain-level outcomes against a connection. */
  async log(connectionIdRaw: string, entry: LogEntry): Promise<void> {
    await db.insert(schema.integrationLog).values({
      connection_id: connectionIdRaw,
      sync_job_id: entry.syncJobId ?? null,
      kind: entry.kind,
      level: entry.level ?? 'info',
      method: entry.method ?? null,
      direction: entry.direction ?? 'internal',
      status_code: entry.statusCode ?? null,
      duration_ms: entry.durationMs ?? null,
      // Host modules log domain outcomes; secrets in them are redacted the same way as adapter calls (BR-F24-60).
      request: redactForLog(entry.request, new Set()),
      response: redactForLog(entry.response, new Set()),
      error_code: entry.error?.code ?? null,
      error_message: (entry.error?.message ?? entry.message ?? null)?.slice(0, 1000) ?? null,
      provider_error_code: entry.error?.provider_code ?? null,
      retryable: entry.error?.retryable ?? null,
      entity_type: entry.entity?.type ?? null,
      entity_id: entry.entity?.id ?? null,
      external_id: entry.externalId ?? null,
      correlation_id: entry.correlationId ?? null,
      created_at: this.deps.now(),
    });
  }

  // ---------------------------------------------------------------------------------------------
  // Outcomes and health (§8.4, BR-F24-25)

  async #recordOutcome(
    id: string,
    definition: DefinitionRow,
    method: string,
    error: AdapterError | null,
    latencyMs: number,
    now: Date,
  ): Promise<void> {
    const row = await this.loadConnection(id, { lock: true });
    let state: HealthState = readHealthState(row.health_state);
    const set: Partial<typeof schema.integrationConnection.$inferInsert> = {};
    if (method === 'health_check') {
      state = pushCheck(state, {
        ok: error === null,
        latency_ms: latencyMs,
        error_code: error?.code ?? null,
        at: now.toISOString(),
      });
      set.health_checked_at = now;
    } else {
      state = pushCall(
        state,
        { ok: error === null, latencyMs, errorCode: error?.code ?? null },
        now,
      );
    }
    if (error === null) {
      set.consecutive_failures = 0;
      set.last_success_at = now;
      set.auth_failure_since = null;
      state = { ...state, auth_failures: 0 };
    } else {
      set.consecutive_failures = row.consecutive_failures + 1;
      set.last_error_at = now;
      set.last_error = {
        code: error.code,
        message: error.message.slice(0, 500),
        method,
        at: now.toISOString(),
        provider_code: error.provider_code ?? null,
      };
      if (AUTH_ADAPTER_ERRORS.has(error.code) && error.code === 'AUTH_FAILED') {
        state = { ...state, auth_failures: (state.auth_failures ?? 0) + 1 };
        set.auth_failure_since = row.auth_failure_since ?? now;
      }
    }
    const next: ConnectionStatusAfter = { status: row.status };
    // BR-F24-25: ≥ 5 consecutive AUTH_FAILED across ≥ 10 minutes suspend the connection.
    const since = set.auth_failure_since ?? row.auth_failure_since;
    if (
      row.status === 'active' &&
      (state.auth_failures ?? 0) >= AUTH_SUSPEND_AFTER_CALLS &&
      since !== null &&
      now.getTime() - since.getTime() >= AUTH_SUSPEND_AFTER_MS
    ) {
      next.status = 'suspended';
      set.status = 'suspended';
      set.status_reason = 'The provider rejected the credentials repeatedly.';
      set.disabled_reason = 'auth_failures';
      set.disabled_at = now;
    }
    let verdict: ReturnType<typeof computeHealth> | undefined;
    if (row.status === 'active' && next.status === 'active') {
      verdict = computeHealth(state, {
        now,
        intervalSeconds: definition.health_check.interval_seconds,
      });
      set.health_status = verdict.status;
      set.health_message = verdict.message;
    }
    set.health_state = state;
    await db
      .update(schema.integrationConnection)
      .set(set)
      .where(eq(schema.integrationConnection.id, id));

    const after = { ...row, ...set } as ConnectionRow;
    if (next.status === 'suspended') {
      await this.#emitStatus(
        after,
        definition.category,
        'active',
        'suspended',
        set.status_reason ?? null,
      );
      await this.raiseAlert(
        after,
        'integration.suspended',
        'critical',
        'Integration suspended',
        set.status_reason ?? '',
      );
    }
    if (verdict && verdict.status !== row.health_status) {
      await this.#healthChanged(after, definition, row.health_status, verdict);
    }
  }

  async #healthChanged(
    row: ConnectionRow,
    definition: DefinitionRow,
    from: string,
    verdict: { status: string; message: string | null },
  ): Promise<void> {
    await this.#emit('integration.connection.health_changed', row.id, {
      connection_id: connectionId(row.id),
      definition_key: definition.key,
      from,
      to: verdict.status,
      message: verdict.message,
    });
    if (verdict.status === 'error') {
      await this.raiseAlert(
        row,
        'integration.unhealthy',
        'critical',
        `${row.name} is unhealthy`,
        verdict.message ?? 'The connection is failing.',
      );
    } else if (from === 'error' && verdict.status === 'healthy') {
      await this.recoverAlert(row, 'integration.unhealthy', `${row.name} is healthy again`);
    }
  }

  /** `integration_connection.health_check`: runs the provider check now and returns the new health. */
  async runHealthCheck(connectionIdRaw: string, options: { requestId?: string } = {}) {
    const started = this.deps.now().getTime();
    await this.invoke(
      connectionIdRaw,
      'health_check',
      {},
      {
        deadlineMs: 10_000,
        logKind: 'health_check',
        ...(options.requestId ? { requestId: options.requestId } : {}),
      },
    );
    const row = await this.loadConnection(connectionIdRaw);
    return {
      health_status: row.health_status,
      message: row.health_message,
      latency_ms: Math.max(0, this.deps.now().getTime() - started),
    };
  }

  // ---------------------------------------------------------------------------------------------
  // Alerts (§8.13, BR-F24-61)

  async raiseAlert(
    row: ConnectionRow,
    type: string,
    severity: 'info' | 'warning' | 'error' | 'critical',
    title: string,
    message: string,
  ): Promise<boolean> {
    const now = this.deps.now();
    if (row.alert_muted_until !== null && row.alert_muted_until.getTime() > now.getTime())
      return false;
    const last = await this.#lastAlert(row.id, type);
    if (
      last &&
      last.method === type &&
      now.getTime() - last.created_at.getTime() < ALERT_DEDUPE_MS
    ) {
      return false;
    }
    await this.log(row.id, {
      kind: 'alert',
      level: severity === 'critical' || severity === 'error' ? 'error' : 'warn',
      method: type,
      message: `${title}: ${message}`,
    });
    await this.deps.alerts.send({
      environmentId: row.environment_id,
      connectionId: connectionId(row.id),
      type,
      severity,
      title,
      message,
    });
    return true;
  }

  /** The "condition cleared" notification, once per alert (BR-F24-61). */
  async recoverAlert(row: ConnectionRow, type: string, title: string): Promise<boolean> {
    const last = await this.#lastAlert(row.id, type);
    if (!last || last.method !== type) return false;
    await this.log(row.id, {
      kind: 'alert',
      level: 'info',
      method: `${type}.recovered`,
      message: title,
    });
    await this.deps.alerts.send({
      environmentId: row.environment_id,
      connectionId: connectionId(row.id),
      type,
      severity: 'info',
      title,
      message: title,
      recovered: true,
    });
    return true;
  }

  async #lastAlert(id: string, type: string) {
    const rows = await db
      .select({
        method: schema.integrationLog.method,
        created_at: schema.integrationLog.created_at,
      })
      .from(schema.integrationLog)
      .where(
        and(
          eq(schema.integrationLog.connection_id, id),
          eq(schema.integrationLog.kind, 'alert'),
          inArray(schema.integrationLog.method, [type, `${type}.recovered`]),
        ),
      )
      .orderBy(desc(schema.integrationLog.created_at))
      .limit(1);
    return rows[0];
  }

  // ---------------------------------------------------------------------------------------------
  // Events

  async #emit(
    type: string,
    subjectId: string,
    data: unknown,
    changes?: Record<string, [unknown, unknown]>,
  ) {
    await emitEvent({
      type,
      subject: { id: subjectId },
      data,
      ...(changes ? { changes } : {}),
      actor: { type: 'system', id: null },
    });
  }

  async #emitStatus(
    row: ConnectionRow,
    category: IntegrationCategory,
    from: string,
    to: string,
    reason: string | null,
  ) {
    await this.#emit('integration.connection.status_changed', row.id, {
      connection: connectionSnapshot(row, category),
      from,
      to,
      reason,
    });
  }
}

type ConnectionStatusAfter = { status: schema.ConnectionStatusValue };

/** The capabilities in force: `enabled_capabilities` (NULL = all) within the definition's (§5.2). */
export function enabledCapabilities(row: ConnectionRow, definition: DefinitionRow): string[] {
  return row.enabled_capabilities === null
    ? definition.capabilities
    : definition.capabilities.filter((capability) =>
        row.enabled_capabilities?.includes(capability),
      );
}

/** Runs the adapter call against the deadline; never rejects. */
async function withDeadline(
  promise: Promise<unknown>,
  timeoutMs: number,
): Promise<{ value?: unknown; threw?: boolean; timedOut?: boolean }> {
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<{ timedOut: true }>((resolve) => {
    timer = setTimeout(() => {
      resolve({ timedOut: true });
    }, timeoutMs);
  });
  try {
    const result = await Promise.race([promise.then((value) => ({ value })), timeout]);
    return result;
  } catch {
    return { threw: true };
  } finally {
    if (timer) clearTimeout(timer);
  }
}

export { ADAPTER_ERROR_CODES, BUSINESS_ADAPTER_ERRORS };
