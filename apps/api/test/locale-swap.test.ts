import 'reflect-metadata';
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
      name: `seed ${kind} ${String(permissions?.length ?? 0)} ${Math.random().toString(36).slice(2, 8)}`,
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
    'attributes:read',
    'attributes:write',
    'translations:read',
    'translations:write',
    'translations:publish',
  ]);
  reader = await seedKey('restricted', [
    'settings:read',
    'attributes:read',
    'translations:read',
    'translations:write',
  ]);
});

afterAll(async () => {
  await app.close().catch(() => undefined);
  await closeDatabase().catch(() => undefined);
  await database.stop();
});

const t = (
  method: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE',
  url: string,
  body?: Json,
  token = writer,
) => call(token, method, `/admin/api${url}`, body);
const upsert = (body: Json) => t('PUT', '/translation', body);
const get = (entityType: string, entityId: string) =>
  t('POST', '/translation/get', { entity_type: entityType, entity_id: entityId });

describe('environment_locale.change_default (F05.14)', () => {
  let attributeId: string;
  let valueId: string;

  it('sets up an attribute with a value and German translations', async () => {
    await t('POST', '/environment-locale', { locale: 'de-DE' });
    await t('POST', '/environment-locale', { locale: 'pl-PL' });
    const made = await t('POST', '/attribute', {
      name: 'Colour',
      input_type: 'dropdown',
      values: [{ name: 'Red' }],
    });
    expect(made.status, JSON.stringify(made.body)).toBe(201);
    attributeId = made.body['id'] as string;
    const values = await t('GET', `/attribute-value?attribute=${attributeId}`);
    valueId = (values.body['items'] as { id: string }[])[0]?.id as string;
    expect(valueId).toBeTruthy();
    await upsert({
      entity_type: 'attribute',
      entity_id: attributeId,
      locale: 'de-DE',
      fields: { name: 'Farbe', help_text: 'Wähle' },
    });
    await upsert({
      entity_type: 'attribute',
      entity_id: attributeId,
      locale: 'pl-PL',
      fields: { name: 'Kolor' },
    });
    await upsert({
      entity_type: 'store_settings',
      entity_id: 'store_settings',
      locale: 'de-DE',
      fields: { header_text: 'Kostenloser Versand' },
    });
  });

  it('refuses a language that covers too little, unless forced', async () => {
    const refused = await t('POST', '/environment-locale/de-DE/change-default', {});
    expect(refused.status).toBe(409);
    expect(errorOf(refused.body)).toMatchObject({
      code: 'DEFAULT_LOCALE_COVERAGE_TOO_LOW',
      details: { coverage: { attribute_value: 0 } },
    });
    expect(errorOf((await t('POST', '/environment-locale/en/change-default', {})).body).code).toBe(
      'INVALID',
    );
    expect(errorOf((await t('POST', '/environment-locale/it/change-default', {})).body).code).toBe(
      'NOT_FOUND',
    );
  });

  it('swaps the base values and the translations once the language covers the values', async () => {
    await upsert({
      entity_type: 'attribute_value',
      entity_id: valueId,
      locale: 'de-DE',
      fields: { name: 'Rot' },
    });
    const done = await t('POST', '/environment-locale/de-DE/change-default', {
      mark_existing_up_to_date: true,
    });
    expect(done.status, JSON.stringify(done.body)).toBe(200);
    expect(done.body).toMatchObject({ status: 'completed', from: 'en', to: 'de-DE' });
    expect(done.body['swapped']).toMatchObject({
      attribute: 1,
      attribute_value: 1,
      store_settings: 1,
    });

    const locales = (await t('GET', '/environment-locale')).body['items'] as {
      locale: string;
      is_default: boolean;
    }[];
    expect(locales[0]).toMatchObject({ locale: 'de-DE', is_default: true });
    expect(locales.filter((entry) => entry.is_default)).toHaveLength(1);

    const attribute = await get('attribute', attributeId);
    expect(attribute.body['source']).toMatchObject({ name: 'Farbe', help_text: 'Wähle' });
    const rows = attribute.body['translations'] as {
      locale: string;
      outdated: boolean;
      fields: Json;
    }[];
    expect(rows.map((row) => row.locale).sort()).toEqual(['en', 'pl-PL']);
    expect(rows.find((row) => row.locale === 'en')).toMatchObject({
      outdated: false,
      fields: { name: 'Colour', help_text: null },
    });
    // mark_existing_up_to_date kept the Polish row current.
    expect(rows.find((row) => row.locale === 'pl-PL')?.outdated).toBe(false);
    expect((await get('attribute_value', valueId)).body['source']).toMatchObject({ name: 'Rot' });
    const settings = await get('store_settings', 'store_settings');
    expect(settings.body['source']).toMatchObject({ header_text: 'Kostenloser Versand' });
  });

  it('records the event and the audit entry', async () => {
    const events = await inEnvironment(() =>
      db.execute<{ type: string }>(
        sql`select type from domain_event where type = 'environment_locale.default_changed'`,
      ),
    );
    expect(events.rows).toHaveLength(1);
    const trail = await inEnvironment(() =>
      db.execute<{ n: number }>(
        sql`select count(*)::int as n from audit_log_entry where operation = 'environment_locale.change_default'`,
      ),
    );
    expect(trail.rows[0]?.n).toBe(1);
  });

  it('without the second permission the swap is denied', async () => {
    const limited = await seedKey('restricted', ['settings:write']);
    const denied = await call(
      limited,
      'POST',
      '/admin/api/environment-locale/pl-PL/change-default',
      {},
    );
    expect(denied.status).toBe(403);
  });
});
