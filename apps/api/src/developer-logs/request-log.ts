import {
  decodePublicId,
  redactSecrets,
  type DeveloperSettings,
  type Surface,
} from '@commerce/contracts';
import { db, runInScope, schema } from '@commerce/db';
import type { DeveloperSettingsReader } from '../developer-settings/settings.js';
import { DEFAULT_DEVELOPER_SETTINGS } from '../developer-settings/settings.js';
import { storableCopy } from '../gateway/storable-text.js';
import type { Principal, ResolvedEnvironment } from '../gateway/ports.js';

/** A request slower than this is logged without bodies whatever the sample rate (§8.20). */
export const SLOW_REQUEST_MS = 2000;
/** The largest stored body; a larger one is replaced by its size (§5.18). */
export const MAX_LOGGED_BODY_BYTES = 32 * 1024;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const SECRET_PARAM = /(pass(word)?|secret|token|api[_-]?key|signature|code)/i;

/** What the gateway knows about a finished request. */
export type RequestRecord = {
  requestId: string;
  surface: Surface;
  operation: string | null;
  /** The operation does not change anything (`get`, `list`, `read_action`). */
  read: boolean;
  method: string;
  url: string;
  apiVersion: string | null;
  statusCode: number;
  errorCode: string | null;
  durationMs: number;
  queryCost: number | null;
  principal: Principal | null;
  environment: ResolvedEnvironment | null;
  clientRequestId: string | null;
  idempotencyKey: string | null;
  ip: string;
  userAgent: string | null;
  origin: string | null;
  requestBody: unknown;
  responseBody: unknown;
  startedAt: Date;
};

type Decision = {
  reason: 'error' | 'mutation' | 'sampled' | 'debug' | 'slow';
  request: boolean;
  response: boolean;
};

/** §8.20 `should_log`: why a request is logged and which bodies are kept, or null. */
export function shouldLog(
  record: Pick<RequestRecord, 'statusCode' | 'read' | 'durationMs'>,
  settings: Pick<DeveloperSettings, 'request_log_debug_until' | 'request_log_sample_rate'>,
  now: Date,
  random: () => number,
): Decision | null {
  const debugUntil = settings.request_log_debug_until;
  if (debugUntil !== null && now < new Date(debugUntil)) {
    return { reason: 'debug', request: true, response: true };
  }
  if (record.statusCode >= 400) return { reason: 'error', request: true, response: true };
  if (!record.read) return { reason: 'mutation', request: true, response: false };
  if (record.durationMs > SLOW_REQUEST_MS) {
    return { reason: 'slow', request: false, response: false };
  }
  return random() < settings.request_log_sample_rate
    ? { reason: 'sampled', request: false, response: false }
    : null;
}

/** Secrets and characters Postgres cannot store out, at most 32 KB. */
export function loggedBody(body: unknown): unknown {
  if (body === undefined || body === null) return null;
  const redacted = redactSecrets(body);
  const bytes = Buffer.byteLength(JSON.stringify(redacted));
  return bytes > MAX_LOGGED_BODY_BYTES ? { truncated: true, bytes } : storableCopy(redacted);
}

/** The path with the values of secret-looking query parameters replaced. */
export function loggedPath(url: string): string {
  const [path = url, query] = url.split('?', 2);
  if (query === undefined) return path.slice(0, 2048);
  const params = new URLSearchParams(query);
  for (const key of [...params.keys()]) {
    if (SECRET_PARAM.test(key)) params.set(key, '[REDACTED]');
  }
  return `${path}?${params.toString()}`.slice(0, 2048);
}

type Credential = {
  type: (typeof schema.REQUEST_LOG_CREDENTIAL_TYPES)[number];
  id: string | null;
  user: string | null;
};

function credentialOf(principal: Principal | null): Credential {
  const uuid = (value: string | null | undefined) =>
    value !== null && value !== undefined && UUID.test(value) ? value : null;
  if (!principal || principal.actor.id === null) return { type: 'anonymous', id: null, user: null };
  if (principal.session) {
    return { type: 'session', id: uuid(principal.session.id), user: uuid(principal.actor.id) };
  }
  if (principal.personalToken) {
    return { type: 'pat', id: uuid(principal.personalToken.id), user: uuid(principal.actor.id) };
  }
  switch (principal.actor.type) {
    case 'api_key':
      return {
        type: principal.credentialType ?? 'secret',
        id: uuid(principal.actor.id),
        user: null,
      };
    case 'app':
      return { type: 'app_token', id: uuid(principal.actor.id), user: null };
    case 'customer':
      return { type: 'customer', id: uuid(principal.actor.id), user: null };
    case 'user':
      return { type: 'session', id: null, user: uuid(principal.actor.id) };
    case 'agent':
    case 'automation':
    case 'integration':
    case 'system':
      return { type: 'anonymous', id: null, user: null };
  }
}

/**
 * Writes `api_request_log` rows (F04.23, §5.18, §8.19, §8.20). Called by the gateway after the
 * response went out; the write runs off the request path and a failure only logs. Request bodies
 * are stored without secrets; personal data is masked when a log is read.
 */
export class RequestLogger {
  readonly #pending = new Set<Promise<void>>();

  constructor(
    private readonly settings: DeveloperSettingsReader,
    private readonly random: () => number = Math.random,
    private readonly onError: (error: unknown) => void = (error) => {
      console.error('could not write the request log', error);
    },
  ) {}

  /** Logs the request if §8.20 says so. Never throws and never waits for the database. */
  record(record: RequestRecord): void {
    const task = this.#write(record).catch(this.onError);
    this.#pending.add(task);
    void task.finally(() => this.#pending.delete(task));
  }

  /** Waits for the writes in flight (tests, shutdown). */
  async flush(): Promise<void> {
    await Promise.all([...this.#pending]);
  }

  async #write(record: RequestRecord): Promise<void> {
    const organizationId =
      record.environment?.organizationId ?? record.principal?.organizationId ?? null;
    const id = decodePublicId('req', record.requestId);
    if (organizationId === null || id === undefined || !UUID.test(organizationId)) return;
    const settings = record.environment
      ? await this.settings.read(record.environment)
      : DEFAULT_DEVELOPER_SETTINGS;
    const decision = shouldLog(record, settings, new Date(), this.random);
    if (!decision) return;
    const credential = credentialOf(record.principal);
    await runInScope({ kind: 'organization', organizationId }, async () => {
      await db.insert(schema.apiRequestLog).values({
        id,
        organization_id: organizationId,
        environment_id: record.environment?.id ?? null,
        surface: record.surface,
        operation: record.operation,
        http_method: record.method,
        path: loggedPath(record.url),
        api_version: record.apiVersion,
        status_code: record.statusCode,
        error_code: record.errorCode,
        duration_ms: Math.round(record.durationMs),
        query_cost: record.queryCost,
        rate_limited: record.errorCode === 'RATE_LIMITED',
        credential_type: credential.type,
        credential_id: credential.id,
        user_account_id: credential.user,
        client_request_id: record.clientRequestId?.slice(0, 128) ?? null,
        idempotency_key: record.idempotencyKey?.slice(0, 255) ?? null,
        ip: record.ip,
        user_agent: record.userAgent?.slice(0, 256) ?? null,
        origin: record.origin?.slice(0, 255) ?? null,
        request_body: decision.request ? loggedBody(record.requestBody) : null,
        response_body: decision.response ? loggedBody(record.responseBody) : null,
        sampled_reason: decision.reason,
        started_at: record.startedAt,
      });
    });
  }
}
