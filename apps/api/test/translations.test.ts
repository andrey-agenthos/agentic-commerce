import 'reflect-metadata';
import { resolveTranslated } from '@commerce/contracts';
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
const upsert = (body: Json, token = writer) => t('PUT', '/translation', body, token);
const getTranslations = (entityType: string, entityId: string, locale?: string) =>
  t('POST', '/translation/get', {
    entity_type: entityType,
    entity_id: entityId,
    ...(locale ? { locale } : {}),
  });
const listState = async (entityType: string, locale: string, state?: string) =>
  (
    await t('POST', '/translation/list', {
      entity_type: entityType,
      locale,
      ...(state ? { state } : {}),
    })
  ).body['items'] as { entity_id: string; state: string; display_name: string }[];

let attributeId: string;

describe('translation core (F05.9)', () => {
  it('starts with a translated language and an attribute to translate', async () => {
    expect((await t('POST', '/environment-locale', { locale: 'pl-PL' })).status).toBe(201);
    await t('POST', '/environment-locale', { locale: 'de-DE', fallback_locale: 'pl-PL' });
    const made = await t('POST', '/attribute', { name: 'Shirt', input_type: 'dropdown' });
    expect(made.status, JSON.stringify(made.body)).toBe(201);
    attributeId = made.body['id'] as string;
  });

  it('saves a translation and marks it outdated when the source changes (AC-F05-15)', async () => {
    const saved = await upsert({
      entity_type: 'attribute',
      entity_id: attributeId,
      locale: 'pl-pl',
      fields: { name: 'Koszula' },
    });
    expect(saved.status, JSON.stringify(saved.body)).toBe(200);
    expect(saved.body).toMatchObject({
      locale: 'pl-PL',
      status: 'published',
      translated_by: 'human',
      outdated: false,
      fields: { name: 'Koszula', help_text: null },
    });
    expect(await listState('attribute', 'pl-PL', 'outdated')).toEqual([]);

    const renamed = await t('PATCH', `/attribute/${attributeId}`, { name: 'T-Shirt' });
    expect(renamed.status, JSON.stringify(renamed.body)).toBe(200);
    const outdated = await listState('attribute', 'pl-PL', 'outdated');
    expect(outdated.map((row) => row.entity_id)).toEqual([attributeId]);
    const got = await getTranslations('attribute', attributeId);
    expect(got.body['source']).toMatchObject({ name: 'T-Shirt' });
    expect((got.body['translations'] as { outdated: boolean }[])[0]?.outdated).toBe(true);

    const marked = await t('POST', '/translation/mark-up-to-date', {
      items: [{ entity_type: 'attribute', entity_id: attributeId, locale: 'pl-PL' }],
    });
    expect(marked.body['results']).toEqual([{ index: 0, ok: true }]);
    expect(await listState('attribute', 'pl-PL', 'outdated')).toEqual([]);
  });

  it('keeps a draft out of the storefront until it is published (AC-F05-16)', async () => {
    await upsert({
      entity_type: 'attribute',
      entity_id: attributeId,
      locale: 'de-DE',
      fields: { name: 'T-Shirt (DE)' },
      status: 'draft',
    });
    const got = await getTranslations('attribute', attributeId, 'de-DE');
    const row = (
      got.body['translations'] as { status: string; fields: Record<string, string> }[]
    )[0];
    expect(row).toMatchObject({ status: 'draft', fields: { name: 'T-Shirt (DE)' } });
    const resolve = (published: boolean, includeDrafts: boolean) =>
      resolveTranslated({
        chain: ['de-DE', 'pl-PL', 'en'],
        requested: 'de-DE',
        defaultLocale: 'en',
        source: 'T-Shirt',
        translations: new Map([
          ['de-DE', { value: 'T-Shirt (DE)', published }],
          ['pl-PL', { value: 'Koszula', published: true }],
        ]),
        includeDrafts,
      });
    // The storefront (no drafts) falls back along the chain; the dashboard sees the draft.
    expect(resolve(row?.status === 'published', false)).toMatchObject({
      value: 'Koszula',
      locale: 'pl-PL',
    });
    expect(resolve(false, true)).toMatchObject({ value: 'T-Shirt (DE)', locale: 'de-DE' });
    expect((await listState('attribute', 'de-DE', 'draft')).map((r) => r.entity_id)).toEqual([
      attributeId,
    ]);

    const published = await t('POST', '/translation/publish', {
      items: [{ entity_type: 'attribute', entity_id: attributeId, locale: 'de-DE' }],
    });
    expect(published.body['results']).toEqual([{ index: 0, ok: true }]);
    const back = await t('POST', '/translation/unpublish', {
      items: [{ entity_type: 'attribute', entity_id: attributeId, locale: 'de-DE' }],
    });
    expect(back.body['results']).toEqual([{ index: 0, ok: true }]);
    const missing = await t('POST', '/translation/publish', {
      items: [
        { entity_type: 'attribute', entity_id: attributeId, locale: 'pl-PL' },
        { entity_type: 'attribute', entity_id: attributeId, locale: 'de-AT' },
      ],
    });
    expect(
      (missing.body['results'] as { ok: boolean; error?: { code: string } }[])[1],
    ).toMatchObject({
      ok: false,
      error: { code: 'TRANSLATION_NOT_FOUND' },
    });
  });

  it('needs translations:publish to publish (AC-F05-17)', async () => {
    const denied = await upsert(
      {
        entity_type: 'attribute',
        entity_id: attributeId,
        locale: 'pl-PL',
        fields: { name: 'Koszulka' },
        status: 'published',
      },
      reader,
    );
    expect(denied.status).toBe(403);
    expect(errorOf(denied.body).code).toBe('PERMISSION_DENIED');
    const draft = await upsert(
      {
        entity_type: 'attribute',
        entity_id: attributeId,
        locale: 'pl-PL',
        fields: { name: 'Koszulka' },
      },
      reader,
    );
    expect(draft.body).toMatchObject({ status: 'draft', fields: { name: 'Koszulka' } });
    const noRead = await t(
      'POST',
      '/translation/get',
      { entity_type: 'store_settings', entity_id: 'store_settings' },
      await seedKey('restricted', ['translations:read']),
    );
    expect(noRead.status).toBe(403);
  });

  it('validates the language, the fields and the lengths', async () => {
    const base = { entity_type: 'attribute', entity_id: attributeId };
    expect(
      errorOf((await upsert({ ...base, locale: 'en', fields: { name: 'x' } })).body).code,
    ).toBe('TRANSLATION_LOCALE_INVALID');
    expect(
      errorOf((await upsert({ ...base, locale: 'fr-FR', fields: { name: 'x' } })).body).code,
    ).toBe('TRANSLATION_LOCALE_INVALID');
    expect(
      errorOf((await upsert({ ...base, locale: 'pl-PL', fields: { slug: 'x' } })).body).code,
    ).toBe('FIELD_NOT_TRANSLATABLE');
    const long = await upsert({ ...base, locale: 'pl-PL', fields: { unit_label: 'x'.repeat(40) } });
    expect(errorOf(long.body)).toMatchObject({ code: 'INVALID', field: 'fields.unit_label' });
    expect(
      errorOf(
        (await upsert({ entity_type: 'warehouse', entity_id: 'x', locale: 'pl-PL', fields: {} }))
          .body,
      ).code,
    ).toBe('ENTITY_TYPE_NOT_TRANSLATABLE');
    expect(
      (await upsert({ ...base, entity_id: 'atr_nope', locale: 'pl-PL', fields: {} })).status,
    ).toBe(404);
    const stale = await upsert({
      ...base,
      locale: 'pl-PL',
      fields: { name: 'z' },
      expected_updated_at: '2020-01-01T00:00:00.000Z',
    });
    expect(stale.status).toBe(409);
  });

  it('translates the store settings singleton and clears fields with an empty string', async () => {
    const saved = await upsert({
      entity_type: 'store_settings',
      entity_id: 'store_settings',
      locale: 'pl-PL',
      fields: { header_text: 'Darmowa dostawa', store_description: 'Opis' },
    });
    expect(saved.status, JSON.stringify(saved.body)).toBe(200);
    expect(saved.body).toMatchObject({
      entity_id: 'store_settings',
      fields: { header_text: 'Darmowa dostawa' },
    });
    const cleared = await upsert({
      entity_type: 'store_settings',
      entity_id: 'store_settings',
      locale: 'pl-PL',
      fields: { store_description: '' },
    });
    expect(cleared.body).toMatchObject({
      fields: { header_text: 'Darmowa dostawa', store_description: null },
    });
    const items = await listState('store_settings', 'pl-PL');
    expect(items).toEqual([
      expect.objectContaining({ entity_id: 'store_settings', state: 'published' }),
    ]);
  });

  it('bulk upserts with reject_all and skip_failed', async () => {
    const ok = {
      entity_type: 'store_settings',
      entity_id: 'store_settings',
      locale: 'de-DE',
      fields: { sender_name: 'Laden' },
    };
    const bad = {
      entity_type: 'store_settings',
      entity_id: 'store_settings',
      locale: 'de-DE',
      fields: { nope: 'x' },
    };
    const rejected = await t('POST', '/translation/bulk-upsert', {
      items: [ok, bad],
      error_policy: 'reject_all',
    });
    expect(rejected.status).toBe(422);
    expect(
      (await getTranslations('store_settings', 'store_settings', 'de-DE')).body['translations'],
    ).toEqual([]);
    const skipped = await t('POST', '/translation/bulk-upsert', {
      items: [ok, bad],
      error_policy: 'skip_failed',
    });
    expect(skipped.body['results']).toEqual([
      { index: 0, ok: true },
      { index: 1, ok: false, error: expect.objectContaining({ code: 'FIELD_NOT_TRANSLATABLE' }) },
    ]);
    expect(
      (await getTranslations('store_settings', 'store_settings', 'de-DE')).body['translations'],
    ).toHaveLength(1);
  });

  it('reports coverage per language and entity type', async () => {
    const { body } = await t('POST', '/translation/coverage', {
      locale: 'pl-PL',
      entity_type: 'attribute',
    });
    const row = (body['items'] as Json[])[0];
    expect(row).toMatchObject({
      locale: 'pl-PL',
      entity_type: 'attribute',
      translatable_fields: 1,
    });
    // The pl-PL attribute translation is a draft by now, so it counts as a draft, not as translated.
    expect(row).toMatchObject({ translated_fields: 0, draft_fields: 1, percent: 0 });
    const all = await t('POST', '/translation/coverage', {});
    expect((all.body['items'] as { locale: string }[]).map((item) => item.locale)).toContain(
      'de-DE',
    );
  });

  it('deletes a translation and records events and audit', async () => {
    const gone = await t('POST', '/translation/delete', {
      entity_type: 'attribute',
      entity_id: attributeId,
      locale: 'de-DE',
    });
    expect(gone.body).toEqual({ ok: true });
    const again = await t('POST', '/translation/delete', {
      entity_type: 'attribute',
      entity_id: attributeId,
      locale: 'de-DE',
    });
    expect(errorOf(again.body).code).toBe('TRANSLATION_NOT_FOUND');
    const events = await inEnvironment(() =>
      db.execute<{ type: string }>(
        sql`select type from domain_event where type like 'translation.%'`,
      ),
    );
    expect(new Set(events.rows.map((row) => row.type))).toEqual(
      new Set(['translation.updated', 'translation.published', 'translation.deleted']),
    );
    const trail = await inEnvironment(() =>
      db.execute<{ n: number }>(
        sql`select count(*)::int as n from audit_log_entry where resource_type = 'translation'`,
      ),
    );
    expect(trail.rows[0]?.n).toBeGreaterThanOrEqual(8);
  });
});
