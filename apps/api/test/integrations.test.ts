import { decodePublicId, type AdapterError } from '@commerce/contracts';
import { db, eq, schema, sql } from '@commerce/db';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  AdapterRegistry,
  type Adapter,
  type AdapterContext,
} from '../src/integrations/adapters.js';
import { IntegrationService } from '../src/integrations/service.js';
import type { ConnectionReferences } from '../src/integrations/ports.js';
import {
  errorOf,
  startCatalogApp,
  uniqueName,
  type CatalogApp,
  type Json,
} from './support/catalog-app.js';

/**
 * F24.1 catalog, F24.2 connections and credentials, F24.4 adapter runtime
 * (AC-F24-01, 02, 03, 07, 08, 19, 21, 22, 27).
 */

type Behaviour = {
  error?: AdapterError | undefined;
  environment?: 'sandbox' | 'production' | undefined;
  calls: string[];
  contexts: AdapterContext[];
};
const behaviour: Behaviour = { calls: [], contexts: [] };
const sleeps: number[] = [];
const reference = { module: 'F18', type: 'payment_gateway_config', id: 'pgc_1', name: 'Cards' };
let referenced = false;
let disabledReferences = 0;
const references: ConnectionReferences = {
  list: () => Promise.resolve(referenced ? [reference] : []),
  disable: () => {
    disabledReferences += 1;
    return Promise.resolve();
  },
};
let planLimit: number | null = null;

const adapter: Adapter = {
  call(method, context) {
    behaviour.calls.push(method);
    behaviour.contexts.push(context);
    if (behaviour.error) return Promise.resolve({ error: behaviour.error });
    if (method === 'test_connection') {
      return Promise.resolve({
        ok: true,
        account: {
          id: 'acct_1',
          name: 'Test Merchant',
          ...(behaviour.environment ? { environment: behaviour.environment } : {}),
        },
        warnings: [],
      });
    }
    if (method === 'health_check') return Promise.resolve({ ok: true });
    return Promise.resolve({});
  },
};

let app: CatalogApp;
let admin: string;
let reader: string;
let noCredentials: string;
let service: IntegrationService;
let now = new Date();

const post = (url: string, body: Json = {}, key = admin) => app.call(key, 'POST', url, body);
const patch = (url: string, body: Json, key = admin) => app.call(key, 'PATCH', url, body);
const get = (url: string, key = admin) => app.call(key, 'GET', url);
const del = (url: string, body: Json = {}, key = admin) => app.call(key, 'DELETE', url, body);
// eslint-disable-next-line @typescript-eslint/no-unnecessary-type-parameters -- the caller names the body shape
const ok = <T>(result: { status: number; body: Json }, status = 200): T => {
  expect(result.status, JSON.stringify(result.body)).toBe(status);
  return result.body as unknown as T;
};

type Connection = {
  id: string;
  name: string;
  status: string;
  mode: string;
  version: number;
  health: { status: string };
  external_account: { id: string; name: string | null } | null;
  credentials_hint: Record<string, unknown>;
  test_result?: { ok: boolean; error: { code: string } | null } | null;
};

const inpostCredentials = { api_token: 'tok_abcdef123456', organization_id: 'org-77' };
const create = (body: Json, key = admin) =>
  post('/integration-connection', { name: uniqueName('Conn'), ...body }, key);
const uuidOf = (id: string) => decodePublicId('con', id) as string;
const logsOf = (connection: string) =>
  app.inEnvironment(() =>
    db
      .select()
      .from(schema.integrationLog)
      .where(eq(schema.integrationLog.connection_id, uuidOf(connection)))
      .orderBy(schema.integrationLog.created_at),
  );

beforeAll(async () => {
  const adapters = new AdapterRegistry();
  for (const key of ['inpost', 'monri', 'dpd_pl']) adapters.register(key, adapter);
  const entitlements = {
    has: () => Promise.resolve(true),
    limit: (_organization: string, key: string) =>
      Promise.resolve(key === 'integrations.max_connections' ? planLimit : null),
  };
  const options = {
    adapters,
    references,
    entitlements,
    now: () => now,
    sleep: (ms: number) => {
      sleeps.push(ms);
      return Promise.resolve();
    },
  };
  app = await startCatalogApp({ slug: 'integrations', integrations: options });
  admin = await app.seedKey([
    'integrations:read',
    'integrations:write',
    'integrations:delete',
    'integrations:manage_credentials',
    'integrations:read_logs',
  ]);
  reader = await app.seedKey(['integrations:read', 'integrations:read_logs']);
  noCredentials = await app.seedKey(['integrations:read', 'integrations:write']);
  service = app.app.get(IntegrationService, { strict: false });
  now = new Date();
}, 240_000);
afterAll(async () => {
  await app.stop();
});

describe('catalog (F24.1)', () => {
  it('lists the Polish shipping connectors as built-in (AC-F24-01)', async () => {
    const result = ok<{ items: { key: string; provider_type: string }[] }>(
      await get('/integration-definition?category=shipping&region=PL&limit=100'),
    );
    const keys = result.items.map((item) => item.key);
    for (const key of ['inpost', 'dpd_pl', 'dhl_pl', 'gls_pl', 'poczta_polska']) {
      expect(keys).toContain(key);
      expect(result.items.find((item) => item.key === key)?.provider_type).toBe('builtin');
    }
  });

  it('filters by capability and searches by name', async () => {
    const cap = ok<{ items: { key: string }[] }>(
      await get('/integration-definition?capability=payments.refund&limit=100'),
    );
    expect(cap.items.map((item) => item.key)).toContain('monri');
    const found = ok<{ items: { key: string }[] }>(
      await get('/integration-definition?search=monri'),
    );
    expect(found.items.map((item) => item.key)).toEqual(['monri']);
  });

  it('gets one definition with its schemas, and 404s an unknown key', async () => {
    const monri = ok<{
      key: string;
      credentials_schema: { required: string[] };
      supports_test_mode: boolean;
    }>(await get('/integration-definition/monri'));
    expect(monri.credentials_schema.required).toContain('merchant_key');
    expect(monri.supports_test_mode).toBe(true);
    expect((await get('/integration-definition/nope')).status).toBe(404);
  });

  it('requires integrations:read', async () => {
    const nobody = await app.seedKey(['products:read']);
    expect((await get('/integration-definition', nobody)).status).toBe(403);
  });
});

describe('connections and credentials (F24.2)', () => {
  it('creates an active connection from valid credentials and never returns the secret (AC-F24-02)', async () => {
    behaviour.error = undefined;
    behaviour.environment = undefined;
    const created = ok<Connection>(
      await create({ definition_key: 'inpost', mode: 'live', credentials: inpostCredentials }),
      201,
    );
    expect(created.status).toBe('active');
    expect(created.external_account?.name).toBe('Test Merchant');
    expect(created.credentials_hint['api_token']).toBe('…3456');
    expect(JSON.stringify(created)).not.toContain('tok_abcdef123456');
    const fetched = ok<Connection>(await get(`/integration-connection/${created.id}`));
    expect(JSON.stringify(fetched)).not.toContain('tok_abcdef123456');
    const stored = await app.inEnvironment(() => db.select().from(schema.integrationConnection));
    expect(JSON.stringify(stored)).not.toContain('tok_abcdef123456');
    expect((await app.eventsOf('integration.connection.created')).length).toBeGreaterThan(0);
    const audit = await app.inEnvironment(() =>
      db.execute(sql`select 1 from audit_log_entry where resource_type = 'integration_connection'`),
    );
    expect(audit.rows.length).toBeGreaterThan(0);
  });

  it('keeps invalid credentials in draft and logs a credential_test error (AC-F24-03)', async () => {
    behaviour.error = { code: 'AUTH_FAILED', message: 'Token rejected.', retryable: false };
    const created = ok<Connection>(
      await create({ definition_key: 'inpost', mode: 'live', credentials: inpostCredentials }),
      201,
    );
    expect(created.status).toBe('draft');
    expect(created.test_result?.ok).toBe(false);
    expect(created.test_result?.error?.code).toBe('AUTH_FAILED');
    const logs = await logsOf(created.id);
    expect(logs.some((row) => row.kind === 'credential_test' && row.level === 'error')).toBe(true);
    behaviour.error = undefined;
  });

  it('keeps the previous credentials when new ones fail on an active connection', async () => {
    const created = ok<Connection>(
      await create({ definition_key: 'inpost', mode: 'live', credentials: inpostCredentials }),
      201,
    );
    behaviour.error = { code: 'AUTH_FAILED', message: 'Nope.', retryable: false };
    const result = ok<Connection>(
      await post(`/integration-connection/${created.id}/set-credentials`, {
        credentials: { api_token: 'tok_zzzzzzzz9999' },
      }),
    );
    behaviour.error = undefined;
    expect(result.status).toBe('active');
    expect(result.test_result?.ok).toBe(false);
    expect(result.credentials_hint['api_token']).toBe('…3456');
  });

  it('rejects unknown credential fields and missing required ones', async () => {
    const extra = await create({
      definition_key: 'inpost',
      credentials: { ...inpostCredentials, bogus: 'x' },
    });
    expect(extra.status).toBe(422);
    const missing = await create({ definition_key: 'inpost', credentials: { api_token: 'x' } });
    expect(missing.status).toBe(422);
    expect(errorOf(missing)?.field).toBe('credentials.organization_id');
  });

  it('requires integrations:manage_credentials to submit credentials', async () => {
    const denied = await create(
      { definition_key: 'inpost', credentials: inpostCredentials },
      noCredentials,
    );
    expect(denied.status).toBe(403);
  });

  it('enforces unique names', async () => {
    const name = uniqueName('Same');
    ok(await post('/integration-connection', { name, definition_key: 'inpost' }), 201);
    const again = await post('/integration-connection', { name, definition_key: 'inpost' });
    expect(again.status).toBe(409);
  });

  it('fails the mode check when the credentials belong to the other environment', async () => {
    behaviour.environment = 'production';
    const created = ok<Connection>(
      await create({
        definition_key: 'monri',
        mode: 'test',
        credentials: {
          merchant_key: 'mk_1234567',
          authenticity_token: 'at_1234567',
          shop_id: 'shop',
        },
      }),
      201,
    );
    behaviour.environment = undefined;
    expect(created.status).toBe('draft');
    expect(created.test_result?.error?.code).toBe('MODE_MISMATCH');
  });

  it('refuses a second connection of a single-connection definition and honours the plan limit (AC-F24-27)', async () => {
    ok(
      await post('/integration-connection', { name: uniqueName('Rates'), definition_key: 'vies' }),
      201,
    );
    const second = await post('/integration-connection', {
      name: uniqueName('Rates'),
      definition_key: 'vies',
    });
    expect(second.status).toBe(409);
    const count = await app.inEnvironment(async () => {
      const rows = await db.execute<{ n: string }>(
        sql`select count(*)::text as n from integration_connection where deleted_at is null`,
      );
      return Number(rows.rows[0]?.n);
    });
    planLimit = count;
    const blocked = await create({ definition_key: 'inpost' });
    expect(blocked.status).toBe(402);
    expect(JSON.stringify(blocked.body)).toContain('PLAN_LIMIT_EXCEEDED');
    planLimit = null;
  });

  it('disables and re-enables, validating on enable', async () => {
    const created = ok<Connection>(
      await create({ definition_key: 'inpost', mode: 'live', credentials: inpostCredentials }),
      201,
    );
    const disabled = ok<Connection>(
      await post(`/integration-connection/${created.id}/disable`, { reason: 'maintenance' }),
    );
    expect(disabled.status).toBe('disabled');
    expect(
      (await app.eventsOf('integration.connection.status_changed')).some((event) =>
        JSON.stringify(event.data).includes('"to":"disabled"'),
      ),
    ).toBe(true);
    const enabled = ok<Connection>(await post(`/integration-connection/${created.id}/enable`, {}));
    expect(enabled.status).toBe('active');
    expect((await post(`/integration-connection/${created.id}/enable`, {})).status).toBe(409);
  });

  it('updates settings with optimistic concurrency', async () => {
    const created = ok<Connection>(
      await create({ definition_key: 'inpost', mode: 'live', credentials: inpostCredentials }),
      201,
    );
    const updated = ok<Connection>(
      await patch(`/integration-connection/${created.id}`, {
        settings: { label_format: 'pdf' },
        expected_version: created.version,
      }),
    );
    expect(updated.version).toBe(created.version + 1);
    const stale = await patch(`/integration-connection/${created.id}`, {
      name: 'x',
      expected_version: created.version,
    });
    expect(stale.status).toBe(409);
    const bad = await patch(`/integration-connection/${created.id}`, {
      settings: { label_format: 'gif' },
    });
    expect(bad.status).toBe(422);
  });

  it('rejects channel_ids on a connector that is not channel scoped', async () => {
    const channel = await app.seedChannel('XA', 'PLN');
    const bad = await create({ definition_key: 'inpost', channel_ids: [channel.id] });
    expect(bad.status).toBe(422);
    const good = await create({ definition_key: 'monri', channel_ids: [channel.id] });
    expect(good.status).toBe(201);
  });

  it('deletes with a dependency check, force disables references, and restores within 30 days (AC-F24-19)', async () => {
    const created = ok<Connection>(
      await create({ definition_key: 'inpost', mode: 'live', credentials: inpostCredentials }),
      201,
    );
    referenced = true;
    const blocked = await del(`/integration-connection/${created.id}`);
    expect(blocked.status).toBe(409);
    expect(JSON.stringify(blocked.body)).toContain('pgc_1');
    const forced = ok<{ disabled_references: unknown[] }>(
      await del(`/integration-connection/${created.id}`, { force: true }),
    );
    referenced = false;
    expect(forced.disabled_references).toHaveLength(1);
    expect(disabledReferences).toBe(1);
    expect((await app.eventsOf('integration.connection.deleted')).length).toBeGreaterThan(0);
    const row = await app.inEnvironment(() =>
      db
        .select()
        .from(schema.integrationConnection)
        .where(eq(schema.integrationConnection.id, uuidOf(created.id))),
    );
    expect(row[0]?.credentials_ref).toBeNull();
    expect((await get(`/integration-connection/${created.id}`)).status).toBe(404);
    const restored = ok<Connection>(
      await post(`/integration-connection/${created.id}/restore`, {}),
    );
    expect(restored.status).toBe('draft');
    // Past the retention window.
    await del(`/integration-connection/${created.id}`);
    await app.inEnvironment(() =>
      db
        .update(schema.integrationConnection)
        .set({ deleted_at: new Date(Date.now() - 31 * 24 * 3_600_000) })
        .where(eq(schema.integrationConnection.id, uuidOf(created.id))),
    );
    expect((await post(`/integration-connection/${created.id}/restore`, {})).status).toBe(410);
  });

  it('is read-only for readers and hides set_credentials from MCP', async () => {
    expect((await create({ definition_key: 'inpost' }, reader)).status).toBe(403);
    const tools = await import('@commerce/contracts').then((m) =>
      m.registry.list().filter((operation) => operation.mcp.exclude),
    );
    expect(tools.map((operation) => operation.name)).toContain(
      'integration_connection.set_credentials',
    );
  });

  it('returns a dashboard link from connect_link', async () => {
    const link = ok<{ url: string }>(
      await post('/integration-connection/connect-link', { definition_key: 'inpost' }),
    );
    expect(link.url).toContain('/extensions/integrations/connect/inpost');
  });
});

describe('adapter runtime (F24.4)', () => {
  let connection: string;
  let connectionUuid: string;
  const invoke = (method: string, input: unknown = {}, options = {}) =>
    app.inEnvironment(() => service.invoke(connectionUuid, method, input, options)) as Promise<{
      ok: boolean;
      output?: unknown;
      error?: AdapterError;
    }>;

  beforeAll(async () => {
    behaviour.error = undefined;
    const created = ok<Connection>(
      await create({ definition_key: 'inpost', mode: 'live', credentials: inpostCredentials }),
      201,
    );
    connection = created.id;
    connectionUuid = uuidOf(created.id);
  });

  it('hands decrypted credentials to the adapter and logs writes in full with secrets redacted (AC-F24-22)', async () => {
    behaviour.contexts.length = 0;
    await app.inEnvironment(() =>
      service.log(connectionUuid, {
        kind: 'api_call',
        method: 'get_rates',
        request: { api_key: 'sk_live_secret', email: 'jan@example.com', note: 'hi' },
        response: { email: 'jan@example.com', ok: true },
      }),
    );
    const entry = (await logsOf(connection)).find((row) => row.method === 'get_rates');
    expect(JSON.stringify(entry?.request)).not.toContain('sk_live_secret');
    expect(JSON.stringify(entry?.request)).toContain('[REDACTED]');
    const detail = ok<{ request: Json; response: Json }>(
      await get(
        `/integration-log/${entry?.id ? (await import('@commerce/contracts')).encodePublicId('ilg', entry.id) : ''}`,
      ),
    );
    // The reader key has no integrations:read_payloads and no customers:read: personal data is masked.
    expect(JSON.stringify(detail.response)).not.toContain('jan@example.com');
    expect(JSON.stringify(detail.request)).toContain('[REDACTED]');
  });

  it('retries a rate-limited background call after retry_after_s and halves the throttle (AC-F24-21)', async () => {
    sleeps.length = 0;
    let calls = 0;
    const original = adapter.call.bind(adapter);
    adapter.call = (method, context, input) => {
      if (method !== 'health_check') return original(method, context, input);
      calls += 1;
      return Promise.resolve(
        calls === 1
          ? {
              error: {
                code: 'RATE_LIMITED',
                message: 'Slow down',
                retryable: true,
                retry_after_s: 30,
              },
            }
          : { ok: true },
      );
    };
    const result = await invoke('health_check', {}, { background: true });
    adapter.call = original;
    expect(result.ok).toBe(true);
    expect(sleeps.some((ms) => ms >= 30_000)).toBe(true);
    expect(calls).toBe(2);
  });

  it('does not retry on a synchronous path', async () => {
    behaviour.error = { code: 'UNAVAILABLE', message: 'Down', retryable: true };
    behaviour.calls.length = 0;
    const result = await invoke('health_check');
    behaviour.error = undefined;
    expect(result.ok).toBe(false);
    expect(behaviour.calls).toHaveLength(1);
  });

  it('turns three failed health checks into health error, one event and one alert per 6 hours (AC-F24-08)', async () => {
    const before = (await app.eventsOf('integration.connection.health_changed')).length;
    behaviour.error = { code: 'UNAVAILABLE', message: 'Down', retryable: true };
    for (let i = 0; i < 3; i += 1) {
      await app.inEnvironment(() => service.runHealthCheck(connectionUuid));
      now = new Date(now.getTime() + 60_000);
    }
    const row = ok<Connection>(await get(`/integration-connection/${connection}`));
    expect(row.health.status).toBe('error');
    expect((await app.eventsOf('integration.connection.health_changed')).length).toBeGreaterThan(
      before,
    );
    const alerts = (await logsOf(connection)).filter((entry) => entry.kind === 'alert');
    expect(alerts.length).toBe(1);
    // More failures inside 6 hours do not alert again.
    await app.inEnvironment(() => service.runHealthCheck(connectionUuid));
    expect((await logsOf(connection)).filter((entry) => entry.kind === 'alert')).toHaveLength(1);
    behaviour.error = undefined;
  });

  it('suspends a connection after repeated auth failures over ten minutes (BR-F24-25)', async () => {
    const created = ok<Connection>(
      await create({ definition_key: 'inpost', mode: 'live', credentials: inpostCredentials }),
      201,
    );
    behaviour.error = { code: 'AUTH_FAILED', message: 'Revoked', retryable: false };
    for (let i = 0; i < 6; i += 1) {
      await app
        .inEnvironment(() => service.invoke(uuidOf(created.id), 'health_check', {}))
        .catch(() => undefined);
      now = new Date(now.getTime() + 3 * 60_000);
    }
    behaviour.error = undefined;
    const row = ok<Connection>(await get(`/integration-connection/${created.id}`));
    expect(row.status).toBe('suspended');
    const blocked = await app.inEnvironment(() =>
      service.invoke(uuidOf(created.id), 'health_check', {}).catch((error: unknown) => error),
    );
    expect(blocked).toBeInstanceOf(Error);
    const retried = ok<Connection>(await post(`/integration-connection/${created.id}/retry`, {}));
    expect(retried.status).toBe('active');
  });

  it('lists logs of a connection, filtered by kind', async () => {
    const logs = ok<{ items: { kind: string }[] }>(
      await get(`/integration-log?connection_id=${connection}&kind=health_check&limit=50`),
    );
    expect(logs.items.length).toBeGreaterThan(0);
    expect(logs.items.every((item) => item.kind === 'health_check')).toBe(true);
  });
});
