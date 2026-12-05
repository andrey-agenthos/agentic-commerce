import 'reflect-metadata';
import { fallbackChain } from '@commerce/contracts';
import { closeDatabase, configureDatabase, db, newId, runInScope, schema, sql } from '@commerce/db';
import { startTestDatabase, type TestDatabase } from '@commerce/db/testing';
import { ensureEventPartitions, seedEventTypes } from '@commerce/events';
import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { generateToken, hashToken, type EnvironmentKeyKind } from '../src/api-keys/token.js';
import { createApp } from '../src/app.js';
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

const locale = (tag: string): Promise<Json | undefined> =>
  admin('GET', '/environment-locale').then((r) =>
    (r.body['items'] as { locale: string }[]).find((item) => item.locale === tag),
  );

describe('environment_locale (F05.7)', () => {
  it('lists the default language first with its CLDR names', async () => {
    const { status, body } = await admin('GET', '/environment-locale');
    expect(status).toBe(200);
    const items = body['items'] as Json[];
    expect(items[0]).toMatchObject({
      locale: 'en',
      is_default: true,
      effective_name: 'English',
      native_name: 'English',
      text_direction: 'ltr',
      used_by_channels: [],
    });
  });

  it('adds a language in canonical form with its direction', async () => {
    const added = await admin('POST', '/environment-locale', { locale: 'de-de' });
    expect(added.status).toBe(201);
    expect(added.body).toMatchObject({
      locale: 'de-DE',
      is_active: true,
      native_name: 'Deutsch (Deutschland)',
    });
    const arabic = await admin('POST', '/environment-locale', {
      locale: 'ar',
      display_name: 'Arabic',
    });
    expect(arabic.body).toMatchObject({
      text_direction: 'rtl',
      display_name: 'Arabic',
      effective_name: 'Arabic',
    });
    expect(
      errorOf((await admin('POST', '/environment-locale', { locale: 'de-DE' })).body).code,
    ).toBe('UNIQUE');
    expect(
      errorOf((await admin('POST', '/environment-locale', { locale: 'xx-ZZ' })).body).code,
    ).toBe('LOCALE_UNKNOWN');
    expect(
      errorOf((await admin('POST', '/environment-locale', { locale: 'not a tag' })).body).code,
    ).toBe('LOCALE_UNKNOWN');
  });

  it('keeps a fallback chain without cycles (AC-F05-14)', async () => {
    await admin('POST', '/environment-locale', { locale: 'de-AT', fallback_locale: 'de-DE' });
    expect(await locale('de-AT')).toMatchObject({ fallback_locale: 'de-DE' });
    const cycle = await admin('PATCH', '/environment-locale/de-DE', { fallback_locale: 'de-AT' });
    expect(errorOf(cycle.body).code).toBe('LOCALE_FALLBACK_CYCLE');
    const self = await admin('PATCH', '/environment-locale/de-DE', { fallback_locale: 'de-DE' });
    expect(errorOf(self.body).code).toBe('LOCALE_FALLBACK_CYCLE');
    const missing = await admin('PATCH', '/environment-locale/de-DE', { fallback_locale: 'it' });
    expect(errorOf(missing.body).code).toBe('INVALID_REFERENCE');
    const refs = await inEnvironment(async () => {
      const { loadFallbackChain } = await import('../src/locales/chain.js');
      return loadFallbackChain('de-AT');
    });
    expect(refs).toEqual(['de-AT', 'de-DE', 'en']);
    expect(fallbackChain('de-AT', [])).toEqual([]);
  });

  it('protects the default language and the languages channels use', async () => {
    expect(
      errorOf((await admin('PATCH', '/environment-locale/en', { is_active: false })).body).code,
    ).toBe('DEFAULT_LOCALE');
    expect(errorOf((await admin('DELETE', '/environment-locale/en')).body).code).toBe(
      'DEFAULT_LOCALE',
    );
    const channel = await admin('POST', '/channel', {
      name: 'DE',
      currency_code: 'EUR',
      countries: ['DE'],
      locales: ['en', 'de-DE'],
    });
    expect(channel.status).toBe(201);
    const used = await locale('de-DE');
    expect(used?.['used_by_channels']).toHaveLength(1);
    const deactivate = await admin('PATCH', '/environment-locale/de-DE', { is_active: false });
    expect(errorOf(deactivate.body).code).toBe('LOCALE_IN_USE_BY_CHANNEL');
    expect(errorOf((await admin('DELETE', '/environment-locale/de-DE')).body).code).toBe(
      'DEPENDENCY',
    );
  });

  it('deactivates and removes a free language, clearing fallbacks that pointed at it', async () => {
    const off = await admin('PATCH', '/environment-locale/de-AT', {
      is_active: false,
      sort_order: 9,
    });
    expect(off.body).toMatchObject({ is_active: false, sort_order: 9 });
    await admin('POST', '/environment-locale', { locale: 'fr-CA', fallback_locale: 'de-AT' });
    expect((await admin('DELETE', '/environment-locale/de-AT')).status).toBe(200);
    expect(await locale('de-AT')).toBeUndefined();
    expect(await locale('fr-CA')).toMatchObject({ fallback_locale: null });
  });

  it('needs settings:write and records events and audit', async () => {
    const denied = await call(reader, 'POST', '/admin/api/environment-locale', { locale: 'it' });
    expect(denied.status).toBe(403);
    const events = await inEnvironment(() =>
      db.execute<{ type: string }>(
        sql`select type from domain_event where type like 'environment_locale.%'`,
      ),
    );
    const types = new Set(events.rows.map((row) => row.type));
    expect(types).toEqual(
      new Set([
        'environment_locale.added',
        'environment_locale.updated',
        'environment_locale.removed',
      ]),
    );
    const trail = await inEnvironment(() =>
      db.execute<{ n: number }>(
        sql`select count(*)::int as n from audit_log_entry where resource_type = 'environment_locale'`,
      ),
    );
    expect(trail.rows[0]?.n).toBeGreaterThanOrEqual(5);
  });
});
