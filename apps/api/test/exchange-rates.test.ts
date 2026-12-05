import 'reflect-metadata';
import { closeDatabase, configureDatabase, db, newId, runInScope, schema, sql } from '@commerce/db';
import { startTestDatabase, type TestDatabase } from '@commerce/db/testing';
import { ensureEventPartitions, seedEventTypes } from '@commerce/events';
import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { generateToken, hashToken, type EnvironmentKeyKind } from '../src/api-keys/token.js';
import { NoopAuditWriter } from '../src/audit/ports.js';
import { createApp } from '../src/app.js';
import { exchangeRatesHandlers } from '../src/exchange-rates/exchange-rates.handlers.js';
import { NoExchangeRateUsage } from '../src/exchange-rates/ports.js';
import { EcbProvider, NbpProvider, RateProviders } from '../src/exchange-rates/providers.js';
import type { OperationContext } from '../src/gateway/handlers.js';
import { DbEnvironmentLocales } from '../src/channels/db-ports.js';
import { DEVELOPMENT_API_KEY_PEPPER } from '../src/config.js';
import type { EnvironmentResolver, ResolvedEnvironment } from '../src/gateway/ports.js';
import { provisionStoreSettings } from '../src/store-settings/provisioning.js';

const orgId = newId();
const storeId = newId();
const env: ResolvedEnvironment = {
  id: newId(),
  organizationId: orgId,
  storeId,
  kind: 'production',
  status: 'active',
};
const environments: EnvironmentResolver = {
  byHost: (host) => Promise.resolve(host === '127.0.0.1' ? env : null),
  byId: (id) => Promise.resolve(id === env.id ? env : null),
};

let database: TestDatabase;
let app: NestFastifyApplication;
let writer: string;
let reader: string;

async function seedKey(kind: EnvironmentKeyKind, permissions: string[] | null): Promise<string> {
  const generated = generateToken(kind, 'live');
  const isPublishable = kind === 'publishable';
  await runInScope({ kind: 'organization', organizationId: orgId }, () =>
    db.insert(schema.apiKey).values({
      id: newId(),
      organization_id: orgId,
      store_id: storeId,
      environment_id: env.id,
      kind,
      mode: 'live',
      name: `seed ${kind} ${(permissions ?? []).join(',')}`,
      token_prefix: generated.prefix as 'sk_live_',
      token_hint: generated.hint,
      secret_hash: isPublishable ? null : hashToken(generated.token, DEVELOPMENT_API_KEY_PEPPER),
      hash_key_id: isPublishable ? null : 'v1',
      publishable_token: isPublishable ? generated.token : null,
      permissions,
      status: 'active',
    }),
  );
  return generated.token;
}

type Json = Record<string, unknown>;
async function call(
  token: string | undefined,
  method: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE',
  url: string,
  body?: Json,
): Promise<{ status: number; body: Json }> {
  const response = await app.inject({
    method,
    url,
    remoteAddress: '203.0.113.9',
    headers: { host: '127.0.0.1', ...(token ? { authorization: `Bearer ${token}` } : {}) },
    ...(body ? { payload: body } : {}),
  });
  return { status: response.statusCode, body: response.json<Json>() };
}
const admin = (method: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE', url: string, body?: Json) =>
  call(writer, method, `/admin/api${url}`, body);
const errorOf = (body: Json) =>
  (body['errors'] as { code: string; field?: string; details?: Json }[])[0] as {
    code: string;
    field?: string;
    details?: Json;
  };

const inEnvironment = <T>(fn: () => Promise<T>) =>
  runInScope({ kind: 'environment', organizationId: orgId, environmentId: env.id }, fn);

beforeAll(async () => {
  database = await startTestDatabase();
  configureDatabase({ appUrl: database.appUrl, platformUrl: database.platformUrl });
  await ensureEventPartitions();
  await seedEventTypes();
  await runInScope({ kind: 'platform' }, () =>
    db.insert(schema.organization).values({
      id: orgId,
      name: 'Org',
      slug: 'channels-org',
      primary_email: 'o@example.com',
      default_region_code: 'eu-central',
      home_region_code: 'eu-central',
    }),
  );
  await runInScope({ kind: 'organization', organizationId: orgId }, async () => {
    await db.insert(schema.store).values({
      id: storeId,
      organization_id: orgId,
      name: 'Shop',
      slug: 'shop',
      default_region_code: 'eu-central',
    });
    await db.insert(schema.environment).values({
      id: env.id,
      organization_id: orgId,
      store_id: storeId,
      name: 'Production',
      slug: 'production',
      type: 'production',
      region_code: 'eu-central',
      platform_version: '1.0.0',
    });
  });
  await inEnvironment(async () => {
    await provisionStoreSettings(
      { storeName: 'Example Shop', timezone: 'Europe/Warsaw', regionCode: 'eu-central' },
      new DbEnvironmentLocales(),
    );
  });
  app = await createApp(
    { logLevel: 'silent', platformDomain: 'example.test' },
    {
      environments,
      rateLimitStore: {
        take: () =>
          Promise.resolve({ allowed: true, remaining: 999, resetSeconds: 0, retryAfterSeconds: 0 }),
      },
    },
  );
  await app.init();
  await app.listen({ port: 0, host: '0.0.0.0' });
  writer = await seedKey('restricted', [
    'settings:read',
    'settings:write',
    'channels:read',
    'channels:write',
  ]);
  reader = await seedKey('restricted', ['settings:read']);
});

afterAll(async () => {
  await app.close().catch(() => undefined);
  await closeDatabase().catch(() => undefined);
  await database.stop();
});

const ECB_XML = `<?xml version="1.0"?><gesmes:Envelope><Cube><Cube time='2026-12-04'>
<Cube currency='USD' rate='1.1000'/><Cube currency='PLN' rate='4.3000'/></Cube></Cube></gesmes:Envelope>`;
const NBP_JSON = JSON.stringify([
  {
    effectiveDate: '2026-12-04',
    rates: [
      { code: 'EUR', mid: 4.3 },
      { code: 'USD', mid: 3.9 },
    ],
  },
]);

const context = {
  environment: env,
  principal: { actor: { type: 'user', id: null } },
  requestId: 'req_rates',
  request: { ip: '203.0.113.9', userAgent: null },
} as unknown as OperationContext;
const handlersWith = (providers: RateProviders) =>
  exchangeRatesHandlers({
    audit: new NoopAuditWriter(),
    providers,
    usage: new NoExchangeRateUsage(),
  });
const rows = () =>
  inEnvironment(() =>
    db
      .select()
      .from(schema.exchangeRate)
      .orderBy(schema.exchangeRate.base_currency, schema.exchangeRate.quote_currency),
  );

describe('manual rates (F05.8)', () => {
  it('stores a rate with its store-local date and flags anomalies', async () => {
    const first = await admin('POST', '/exchange-rate', {
      base: 'EUR',
      quote: 'PLN',
      rate: '4.3',
      effective_from: '2026-12-01T00:00:00.000Z',
      note: 'opening',
    });
    expect(first.status).toBe(201);
    expect(first.body).toMatchObject({
      base_currency: 'EUR',
      quote_currency: 'PLN',
      rate: '4.3000000000',
      source: 'manual',
      effective_on: '2026-12-01',
      anomaly: false,
    });
    const jump = await admin('POST', '/exchange-rate', {
      base: 'EUR',
      quote: 'PLN',
      rate: '5.0',
      effective_from: '2026-12-03T00:00:00.000Z',
    });
    expect(jump.body['anomaly']).toBe(true);
    const list = await admin('GET', '/exchange-rate?base=EUR&quote=PLN');
    const items = list.body['items'] as { rate: string; anomaly: boolean }[];
    expect(items.map((item) => [item.rate, item.anomaly])).toEqual([
      ['5.0000000000', true],
      ['4.3000000000', false],
    ]);
  });

  it('refuses the same rate twice, the same currency and bad values', async () => {
    const again = await admin('POST', '/exchange-rate', {
      base: 'EUR',
      quote: 'PLN',
      rate: '4.4',
      effective_from: '2026-12-01T00:00:00.000Z',
    });
    expect(errorOf(again.body).code).toBe('UNIQUE');
    const same = await admin('POST', '/exchange-rate', { base: 'EUR', quote: 'EUR', rate: '1' });
    expect(errorOf(same.body).code).toBe('EXCHANGE_RATE_INVALID');
    const zero = await admin('POST', '/exchange-rate', { base: 'EUR', quote: 'USD', rate: '0' });
    expect(errorOf(zero.body).code).toBe('EXCHANGE_RATE_INVALID');
    const unknown = await admin('POST', '/exchange-rate', { base: 'EUR', quote: 'ZZZ', rate: '1' });
    expect(errorOf(unknown.body).code).toBe('INVALID_REFERENCE');
  });

  it('looks rates up, derived from the inverse and across the base (AC-F05-21)', async () => {
    await admin('POST', '/exchange-rate', {
      base: 'EUR',
      quote: 'USD',
      rate: '1.1',
      effective_from: '2026-12-01T00:00:00.000Z',
    });
    await admin('PATCH', '/exchange-rate/settings', { base_currency: 'EUR' });
    const inverse = await admin('POST', '/exchange-rate/latest', {
      base: 'PLN',
      quotes: ['EUR'],
      at: '2026-12-02T00:00:00.000Z',
    });
    expect(inverse.body['items']).toEqual([
      expect.objectContaining({ rate: '0.2325581395', derived: true }),
    ]);
    const cross = await admin('POST', '/exchange-rate/latest', {
      base: 'PLN',
      quotes: ['USD'],
      at: '2026-12-02T00:00:00.000Z',
    });
    expect((cross.body['items'] as { derived: boolean }[])[0]?.derived).toBe(true);
    const missing = await admin('POST', '/exchange-rate/latest', { base: 'GBP', quotes: ['JPY'] });
    expect(errorOf(missing.body).code).toBe('EXCHANGE_RATE_NOT_FOUND');
  });

  it('deletes a row and reports a missing one', async () => {
    const done = await admin('POST', '/exchange-rate/delete', {
      base: 'EUR',
      quote: 'USD',
      effective_from: '2026-12-01T00:00:00.000Z',
    });
    expect(done.body).toEqual({ ok: true });
    const again = await admin('POST', '/exchange-rate/delete', {
      base: 'EUR',
      quote: 'USD',
      effective_from: '2026-12-01T00:00:00.000Z',
    });
    expect(again.status).toBe(404);
  });
});

describe('settings and sync (F05.8, AC-F05-22)', () => {
  it('validates the settings and defaults the base of the built-in providers', async () => {
    const ecb = await admin('PATCH', '/exchange-rate/settings', {
      provider: 'ecb',
      base_currency: undefined,
      sync_schedule: 'daily',
      sync_time_local: '16:30',
      pairs: [
        ['EUR', 'PLN'],
        ['EUR', 'USD'],
      ],
    });
    expect(ecb.status).toBe(200);
    expect(ecb.body).toMatchObject({ provider: 'ecb', base_currency: 'EUR', derive_inverse: true });
    const fixer = await admin('PATCH', '/exchange-rate/settings', { provider: 'fixer' });
    expect(errorOf(fixer.body).code).toBe('REQUIRED');
    const same = await admin('PATCH', '/exchange-rate/settings', { pairs: [['EUR', 'EUR']] });
    expect(errorOf(same.body).code).toBe('INVALID');
    expect((await admin('GET', '/exchange-rate/settings')).body).toMatchObject({ provider: 'ecb' });
  });

  it('syncs ECB rates once per reference date', async () => {
    const handlers = handlersWith(
      new RateProviders([new EcbProvider(() => Promise.resolve(ECB_XML))]),
    );
    const first = await inEnvironment(() => handlers.syncNow({}, context));
    expect(first).toMatchObject({ inserted: 2 });
    const second = await inEnvironment(() => handlers.syncNow({}, context));
    expect(second).toMatchObject({ inserted: 0 });
    const provider = (await rows()).filter((row) => row.source === 'provider');
    expect(provider).toHaveLength(2);
    expect(provider.find((row) => row.quote_currency === 'USD')).toMatchObject({
      provider: 'ecb',
      rate: '1.1000000000',
    });
    expect(new Date(provider[0]?.effective_from as Date).toISOString()).toBe(
      '2026-12-04T15:00:00.000Z',
    );
  });

  it('reads NBP mean rates in PLN, both directions and across', async () => {
    const provider = new NbpProvider(() => Promise.resolve(NBP_JSON));
    const found = await provider.fetch([
      ['PLN', 'EUR'],
      ['USD', 'PLN'],
      ['EUR', 'USD'],
    ]);
    expect(found.map((item) => [item.base, item.quote, item.rate])).toEqual([
      ['PLN', 'EUR', '0.2325581395'],
      ['USD', 'PLN', '3.9000000000'],
      ['EUR', 'USD', '1.1025641026'],
    ]);
    expect(found[0]?.effective_from.toISOString()).toBe('2026-12-04T11:00:00.000Z');
  });

  it('refuses a sync without a provider that can run', async () => {
    await admin('PATCH', '/exchange-rate/settings', { provider: 'manual' });
    const response = await admin('POST', '/exchange-rate/sync', {});
    expect(errorOf(response.body).code).toBe('EXCHANGE_RATE_PROVIDER_NOT_CONFIGURED');
  });
});
