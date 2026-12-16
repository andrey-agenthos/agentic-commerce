import { db, schema } from '@commerce/db';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { AdapterRegistry, type Adapter } from '../src/integrations/adapters.js';
import {
  CarrierBreakers,
  CARRIER_BREAKER_OPEN_MS,
  nextHealth,
  normalizeAdapterError,
} from '../src/shipping/carriers/runtime.js';
import { startCatalogApp, type CatalogApp, type Json } from './support/catalog-app.js';

/**
 * F17.7 carrier accounts against a mock InPost adapter (no carrier API): connect through an F24
 * connection, describe (capabilities, services), test and health, services and defaults,
 * method binding (CARRIER_SERVICE_UNKNOWN), delete DEPENDENCY, F24 references, the breaker.
 */

const fake = {
  auth: true,
  calls: [] as string[],
};

const mockInpost: Adapter = {
  call(method) {
    fake.calls.push(method);
    switch (method) {
      case 'test_connection':
        return Promise.resolve(
          fake.auth
            ? {
                ok: true,
                account: { id: 'acc-1', name: 'Shop', environment: 'sandbox' },
                warnings: [],
              }
            : { error: { code: 'AUTH_FAILED', message: 'Bad token', retryable: false } },
        );
      case 'get_capabilities':
        return Promise.resolve({
          capabilities: [
            'labels.purchase',
            'labels.void',
            'pickup_points.search',
            'tracking.webhook',
            'cod',
          ],
          limits: { label_formats: ['pdf', 'zpl'] },
        });
      case 'list_services':
        return Promise.resolve({
          services: [
            {
              code: 'inpost_locker_standard',
              name: 'Paczkomat 24/7',
              type: 'locker',
              supports: ['cod', 'return'],
              max_weight_grams: 25000,
              max_dimensions_mm: { l: 640, w: 380, h: 410 },
            },
            {
              code: 'inpost_courier_standard',
              name: 'Kurier InPost',
              type: 'courier',
              supports: ['cod'],
            },
          ],
        });
      default:
        return Promise.resolve({ error: { code: 'UNSUPPORTED', message: 'no', retryable: false } });
    }
  },
};

let app: CatalogApp;
let admin: string;
let reader: string;
let connection: string;

const post = (url: string, body: Json = {}) => app.call(admin, 'POST', url, body);
const patch = (url: string, body: Json) => app.call(admin, 'PATCH', url, body);
const get = (url: string, key = admin) => app.call(key, 'GET', url);
// eslint-disable-next-line @typescript-eslint/no-unnecessary-type-parameters -- the caller names the body shape
const ok = <T>(result: { status: number; body: Json }, status = 200): T => {
  expect(result.status, JSON.stringify(result.body)).toBe(status);
  return result.body as unknown as T;
};
const errorOf = (result: { body: Json }) =>
  (result.body['errors'] as { code: string; field?: string; details?: Json }[] | undefined)?.[0];

type Account = {
  id: string;
  carrier: string;
  mode: string;
  health_status: string;
  method_count: number;
  default_label_format: string;
  capabilities: Record<string, unknown>;
  services: { code: string; enabled: boolean; fulfillment_type: string; supports_cod: boolean }[];
  version: number;
};

beforeAll(async () => {
  app = await startCatalogApp({
    slug: 'shipping-carriers',
    kind: 'staging',
    integrations: { adapters: new AdapterRegistry().register('inpost', mockInpost) },
  });
  admin = await app.seedKey([
    'shipping:read',
    'shipping:write',
    'shipping:delete',
    'shipping:carriers',
    'integrations:read',
    'integrations:write',
    'integrations:manage_credentials',
  ]);
  reader = await app.seedKey(['shipping:read']);
  const created = ok<{ id: string; status: string }>(
    await post('/integration-connection', {
      name: 'InPost sandbox',
      definition_key: 'inpost',
      credentials: { api_token: 'token-123456', organization_id: 'org-1' },
    }),
    201,
  );
  expect(created.status).toBe('active');
  connection = created.id;
}, 240_000);
afterAll(async () => {
  await app.stop();
});

describe('carrier accounts (F17.7)', () => {
  let account: Account;

  it('connects a carrier through an F24 connection and describes it', async () => {
    account = ok<Account>(
      await post('/carrier-account', {
        name: 'InPost main',
        integration_connection_id: connection,
      }),
      201,
    );
    expect(account.id).toMatch(/^cra_/);
    expect(account.carrier).toBe('inpost');
    expect(account.mode).toBe('test');
    expect(account.health_status).toBe('ok');
    expect(account.capabilities).toMatchObject({
      labels: true,
      void: true,
      pickup_points: true,
      rates: false,
      cod: true,
      label_formats: ['pdf', 'zpl'],
    });
    expect(account.services.map((s) => [s.code, s.fulfillment_type, s.enabled])).toEqual([
      ['inpost_locker_standard', 'pickup_point', true],
      ['inpost_courier_standard', 'ship_to_address', true],
    ]);
    expect(await app.eventsOf('carrier_account.created')).toHaveLength(1);
  });

  it('refuses live mode outside production, duplicates and a wrong carrier', async () => {
    const live = await post('/carrier-account', {
      name: 'Live',
      integration_connection_id: connection,
      mode: 'live',
    });
    expect(errorOf(live)?.code).toBe('INVALID');
    const dup = await post('/carrier-account', {
      name: 'inpost MAIN',
      integration_connection_id: connection,
    });
    expect(errorOf(dup)?.code).toBe('UNIQUE');
    const wrong = await post('/carrier-account', {
      name: 'Wrong',
      carrier: 'dpd_pl',
      integration_connection_id: connection,
    });
    expect(errorOf(wrong)?.code).toBe('INVALID');
  });

  it('maps refused credentials to CARRIER_AUTH_FAILED', async () => {
    fake.auth = false;
    try {
      const refused = await post('/carrier-account', {
        name: 'Refused',
        integration_connection_id: connection,
      });
      expect(refused.status).toBe(422);
      expect(errorOf(refused)?.code).toBe('CARRIER_AUTH_FAILED');
    } finally {
      fake.auth = true;
    }
  });

  it('custom_app without a bound app is CARRIER_UNAVAILABLE', async () => {
    const result = await post('/carrier-account', {
      name: 'App carrier',
      carrier: 'custom_app',
      app_id: '0193a5e0-0000-7000-8000-000000000001',
    });
    expect(result.status).toBe(503);
    expect(errorOf(result)?.code).toBe('CARRIER_UNAVAILABLE');
  });

  it('updates services and defaults; unknown codes and formats are refused', async () => {
    const updated = ok<Account>(
      await patch(`/carrier-account/${account.id}`, {
        services: [{ code: 'inpost_courier_standard', enabled: false }],
        default_label_format: 'zpl',
        expected_version: account.version,
      }),
    );
    expect(updated.services.find((s) => s.code === 'inpost_courier_standard')?.enabled).toBe(false);
    expect(updated.default_label_format).toBe('zpl');
    const unknown = await patch(`/carrier-account/${account.id}`, {
      services: [{ code: 'nope', enabled: true }],
    });
    expect(errorOf(unknown)?.code).toBe('CARRIER_SERVICE_UNKNOWN');
    const png = await patch(`/carrier-account/${account.id}`, { default_label_format: 'png' });
    expect(errorOf(png)?.code).toBe('INVALID');
    const refreshed = ok<Account>(await patch(`/carrier-account/${account.id}`, { refresh: true }));
    expect(refreshed.services.find((s) => s.code === 'inpost_courier_standard')?.enabled).toBe(
      false,
    );
  });

  it('tests the account and moves its health (§7.4)', async () => {
    fake.auth = false;
    const failed = ok<{ ok: boolean; health_status: string; error: { code: string } | null }>(
      await post(`/carrier-account/${account.id}/test`),
    );
    expect(failed).toMatchObject({ ok: false, health_status: 'failing' });
    expect(failed.error?.code).toBe('CARRIER_AUTH_FAILED');
    fake.auth = true;
    const passed = ok<{ ok: boolean; health_status: string; services: unknown[] }>(
      await post(`/carrier-account/${account.id}/test`),
    );
    expect(passed).toMatchObject({ ok: true, health_status: 'ok' });
    expect(passed.services).toHaveLength(2);
    const events = await app.eventsOf('carrier_account.health_changed');
    const moves = events
      .map((row) => row.data as { from: string; to: string })
      .map((data) => `${data.from}>${data.to}`);
    expect(moves.sort()).toEqual(['failing>ok', 'ok>failing']);
  });

  it('binds methods to enabled services and blocks delete while they exist', async () => {
    const zone = ok<{ id: string }>(
      await post('/shipping-zone', { name: 'Poland', countries: [{ country: 'PL' }] }),
      201,
    );
    const disabled = await post('/shipping-method', {
      shipping_zone_id: zone.id,
      name: 'Courier',
      carrier_account_id: account.id,
      carrier_service_code: 'inpost_courier_standard',
    });
    expect(errorOf(disabled)?.code).toBe('CARRIER_SERVICE_UNKNOWN');
    const method = ok<{ id: string; carrier_account_id: string }>(
      await post('/shipping-method', {
        shipping_zone_id: zone.id,
        name: 'Locker',
        fulfillment_type: 'pickup_point',
        pickup_point_provider: 'inpost',
        carrier_account_id: account.id,
        carrier_service_code: 'inpost_locker_standard',
      }),
      201,
    );
    expect(method.carrier_account_id).toBe(account.id);
    const listed = ok<{ items: Account[] }>(await get('/carrier-account', reader));
    expect(listed.items.find((item) => item.id === account.id)?.method_count).toBe(1);
    const blocked = await app.call(admin, 'DELETE', `/carrier-account/${account.id}`);
    expect(blocked.status).toBe(409);
    expect(errorOf(blocked)?.code).toBe('DEPENDENCY');
    const references = ok<{ items?: unknown[] } & Json>(
      await get(`/integration-connection/${connection}`),
    );
    expect(JSON.stringify(references)).toContain(account.id);
    ok(await app.call(admin, 'DELETE', `/shipping-method/${method.id}`));
    ok(await app.call(admin, 'DELETE', `/carrier-account/${account.id}`));
    const gone = await app.inEnvironment(() => db.select().from(schema.carrierAccount));
    expect(gone).toHaveLength(0);
  });

  it('needs shipping:carriers to connect', async () => {
    const denied = await app.call(reader, 'POST', '/carrier-account', {
      name: 'X',
      integration_connection_id: connection,
    });
    expect(denied.status).toBe(403);
  });
});

describe('carrier breaker and health (BR-F17-24, §7.4)', () => {
  it('opens after 5 consecutive failures for 60 s, then lets one probe through', () => {
    let now = 0;
    const breakers = new CarrierBreakers(() => now);
    for (let i = 0; i < 4; i += 1) {
      expect(breakers.admit('a')).toBe(true);
      expect(breakers.record('a', false).opened).toBe(false);
    }
    expect(breakers.admit('a')).toBe(true);
    expect(breakers.record('a', false).opened).toBe(true);
    expect(breakers.admit('a')).toBe(false);
    now += CARRIER_BREAKER_OPEN_MS - 1;
    expect(breakers.admit('a')).toBe(false);
    now += 1;
    expect(breakers.admit('a')).toBe(true);
    expect(breakers.admit('a')).toBe(false);
    expect(breakers.record('a', true).closed).toBe(true);
    expect(breakers.state('a')).toBe('closed');
  });

  it('follows the health state machine', () => {
    expect(nextHealth('ok', { kind: 'breaker_open', error: 'x' })).toBe('degraded');
    expect(nextHealth('degraded', { kind: 'success' })).toBe('ok');
    expect(nextHealth('degraded', { kind: 'failure', error: 'x', failingForMs: 31 * 60_000 })).toBe(
      'failing',
    );
    expect(nextHealth('degraded', { kind: 'failure', error: 'x', failingForMs: 60_000 })).toBe(
      'degraded',
    );
    expect(nextHealth('ok', { kind: 'auth_error', error: 'x' })).toBe('failing');
    expect(nextHealth('failing', { kind: 'success' })).toBe('failing');
    expect(nextHealth('failing', { kind: 'validated' })).toBe('ok');
  });

  it('normalizes adapter errors (§9.8)', () => {
    const of = (code: string) =>
      normalizeAdapterError({ code, message: 'm', retryable: false }).code;
    expect(of('AUTH_FAILED')).toBe('CARRIER_AUTH_FAILED');
    expect(of('TIMEOUT')).toBe('CARRIER_UNAVAILABLE');
    expect(of('RATE_LIMITED')).toBe('CARRIER_RATE_LIMITED');
    expect(of('ADDRESS_INVALID')).toBe('CARRIER_VALIDATION');
    expect(of('UNSUPPORTED')).toBe('CAPABILITY_NOT_SUPPORTED');
  });
});
