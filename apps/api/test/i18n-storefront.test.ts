import 'reflect-metadata';
import { closeDatabase, configureDatabase, db, newId, runInScope, schema, sql } from '@commerce/db';
import { startTestDatabase, type TestDatabase } from '@commerce/db/testing';
import { sourceHash } from '@commerce/messages/tooling';
import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { generateToken } from '../src/api-keys/token.js';
import { createApp } from '../src/app.js';
import type { EnvironmentResolver } from '../src/gateway/ports.js';
import { CatalogService } from '../src/i18n/catalog-service.js';
import { MemoryCatalogStorage } from '../src/i18n/catalog-storage.js';
import {
  ImportError,
  importTranslations,
  syncFromSource,
  type SourceMessage,
} from '../src/i18n/source-sync.js';

// F26 §9.2 `storefront_messages.get` (F26.8 part) for the hosted checkout (F30 §8.9), with the
// pipeline that fills it: `ui_message.sync_from_source` and the JSON `ui_translation.import`, and
// the Bosnia and Herzegovina shopper locales (0086).

const PLATFORM = { kind: 'platform' } as const;
const VERSION = '1.0.0';

let database: TestDatabase;
const storage = new MemoryCatalogStorage('https://cdn.example.test');
const service = new CatalogService(storage);

const orgId = newId();
const env = {
  id: newId(),
  organizationId: orgId,
  storeId: newId(),
  kind: 'production' as const,
  status: 'active' as const,
};
const environments: EnvironmentResolver = {
  byHost: (host) => Promise.resolve(host === 'a.eu.example.test' ? env : null),
  byId: (id) => Promise.resolve(id === env.id ? env : null),
};
let app: NestFastifyApplication;
let pk: string;

const message = (
  key: string,
  source: string,
  placeholders: SourceMessage['placeholders'] = [],
): SourceMessage => ({
  key,
  namespace: key.split('.')[0] as string,
  source_text: source,
  source_hash: sourceHash(source, placeholders),
  description: 'Test message of the hosted checkout.',
  placeholders,
  allowed_tags: [],
  max_length: null,
  ui_element: 'label',
  is_overridable: false,
  override_scope: 'none',
});

const SOURCES = [
  message('hosted_checkout.page.title', 'Checkout'),
  message('hosted_checkout.page.pay', 'Pay {amount}', [
    { name: 'amount', type: 'string', example: '10,00 KM' },
  ]),
  message('hosted_checkout.page.untranslated', 'Only English'),
  message('errors.EMAIL_REQUIRED', 'An email address is required.'),
];

const getMessages = async (body: Record<string, unknown>) => {
  const response = await app.inject({
    method: 'POST',
    url: '/storefront/api/storefront-messages/get',
    headers: { host: 'a.eu.example.test', authorization: `Bearer ${pk}` },
    payload: body,
  });
  return response;
};

beforeAll(async () => {
  database = await startTestDatabase();
  configureDatabase({ appUrl: database.appUrl, platformUrl: database.platformUrl });
  app = await createApp(
    { logLevel: 'silent', platformDomain: 'example.test' },
    { environments, i18n: { storage, version: VERSION } },
  );
  await app.init();
  await app.getHttpAdapter().getInstance().ready();
  const generated = generateToken('publishable', 'live');
  await runInScope({ kind: 'organization', organizationId: orgId }, () =>
    db.insert(schema.apiKey).values({
      id: newId(),
      organization_id: orgId,
      store_id: env.storeId,
      environment_id: env.id,
      kind: 'publishable',
      mode: 'live',
      name: 'storefront',
      token_prefix: generated.prefix as 'pk_live_',
      token_hint: generated.hint,
      secret_hash: null,
      hash_key_id: null,
      publishable_token: generated.token,
      permissions: null,
      status: 'active',
    }),
  );
  pk = generated.token;
});

afterAll(async () => {
  await app.close().catch(() => undefined);
  await closeDatabase().catch(() => undefined);
  await database.stop();
});

describe('Bosnia and Herzegovina shopper locales (0086)', () => {
  it('serves bs, hr and sr for storefront messages only', async () => {
    const rows = await runInScope(PLATFORM, () => service.usableLocales('storefront_messages'));
    const codes = rows.map((row) => row.code);
    expect(codes).toEqual(expect.arrayContaining(['bs', 'hr', 'sr']));
    const dashboard = await runInScope(PLATFORM, () => service.usableLocales('dashboard'));
    expect(dashboard.map((row) => row.code)).not.toContain('bs');
  });
});

describe('ui_message.sync_from_source (§8.8 item 1)', () => {
  it('creates, keeps, updates and deprecates messages, and skips unknown namespaces', async () => {
    const first = await syncFromSource(VERSION, [...SOURCES, message('nope_ns.page.x', 'X')]);
    expect(first).toMatchObject({ created: 4, updated: 0, unchanged: 0 });
    expect(first.skipped).toEqual([{ key: 'nope_ns.page.x', code: 'NAMESPACE_UNKNOWN' }]);

    const again = await syncFromSource(VERSION, SOURCES);
    expect(again).toMatchObject({ created: 0, updated: 0, unchanged: 4 });

    const changed = SOURCES.map((m) =>
      m.key === 'hosted_checkout.page.title' ? { ...m, description: 'Title of the page.' } : m,
    );
    const updated = await syncFromSource(VERSION, [
      ...changed,
      message('hosted_checkout.page.gone', 'Gone'),
    ]);
    expect(updated).toMatchObject({ created: 1, updated: 1 });

    const removed = await syncFromSource(VERSION, changed);
    expect(removed.deprecated).toBeGreaterThanOrEqual(1);
    const [gone] = await runInScope(PLATFORM, () =>
      db
        .select()
        .from(schema.uiMessage)
        .where(sql`${schema.uiMessage.key} = 'hosted_checkout.page.gone'`),
    );
    expect(gone).toMatchObject({ status: 'deprecated', deprecated_in_version: VERSION });
  });
});

describe('ui_translation.import (JSON)', () => {
  it('stores valid texts with the message hash and reports invalid ones', async () => {
    const report = await importTranslations(
      'bs',
      {
        'hosted_checkout.page.title': 'Plaćanje',
        'hosted_checkout.page.pay': 'Plati {amount}',
        'errors.EMAIL_REQUIRED': 'Potrebna je e-mail adresa.',
        'hosted_checkout.page.missing_key': 'Nema',
        'hosted_checkout.page.untranslated': 'Plati {iznos}',
      },
      'translated',
    );
    expect(report).toMatchObject({ created: 3, updated: 0 });
    expect(report.errors.map((e) => [e.key, e.code])).toEqual(
      expect.arrayContaining([
        ['hosted_checkout.page.missing_key', 'MESSAGE_KEY_UNKNOWN'],
        ['hosted_checkout.page.untranslated', expect.any(String)],
      ]),
    );
    const again = await importTranslations(
      'bs',
      { 'hosted_checkout.page.title': 'Plaćanje' },
      'translated',
    );
    expect(again).toMatchObject({ unchanged: 1, created: 0 });
    const [row] = await runInScope(PLATFORM, () =>
      db
        .select()
        .from(schema.uiTranslation)
        .where(
          sql`${schema.uiTranslation.message_key} = 'hosted_checkout.page.title' AND ${schema.uiTranslation.locale} = 'bs'`,
        ),
    );
    expect(row).toMatchObject({ origin: 'import', status: 'translated' });
    expect(row?.source_hash).toBe(SOURCES[0]?.source_hash);
  });

  it('refuses the source locale and unknown locales', async () => {
    await expect(importTranslations('en', {}, 'translated')).rejects.toBeInstanceOf(ImportError);
    await expect(importTranslations('xx', {}, 'translated')).rejects.toMatchObject({
      code: 'LOCALE_UNKNOWN',
    });
  });
});

describe('storefront_messages.get (F26 §9.2)', () => {
  beforeAll(async () => {
    const report = await service.build({ version: VERSION, publish: true });
    expect(report.entries.filter((e) => e.result === 'failed')).toEqual([]);
  });

  it('serves the hosted checkout texts in Bosnian, English where untranslated', async () => {
    const response = await getMessages({ locale: 'bs-BA', namespace: 'hosted_checkout' });
    expect(response.statusCode).toBe(200);
    const body = response.json<{
      locale_resolved: string;
      namespace: string;
      messages: Record<string, string>;
      plural_rules: { cardinal: string[] };
    }>();
    expect(body.locale_resolved).toBe('bs');
    expect(body.namespace).toBe('hosted_checkout');
    expect(body.messages['hosted_checkout.page.title']).toBe('Plaćanje');
    expect(body.messages['hosted_checkout.page.pay']).toBe('Plati {amount}');
    expect(body.messages['hosted_checkout.page.untranslated']).toBe('Only English');
    expect(body.messages['errors.EMAIL_REQUIRED']).toBeUndefined();
    expect(body.plural_rules.cardinal).toEqual(['one', 'few', 'other']);
  });

  it('filters by keys and serves the error namespace', async () => {
    const response = await getMessages({
      locale: 'bs',
      namespace: 'errors',
      keys: ['errors.EMAIL_REQUIRED', 'errors.NOPE'],
    });
    expect(response.json<{ messages: Record<string, string> }>().messages).toEqual({
      'errors.EMAIL_REQUIRED': 'Potrebna je e-mail adresa.',
    });
  });

  it('resolves an unusable locale to English', async () => {
    const response = await getMessages({ locale: 'de', namespace: 'hosted_checkout' });
    const body = response.json<{ locale_resolved: string; messages: Record<string, string> }>();
    expect(body.locale_resolved).toBe('en');
    expect(body.messages['hosted_checkout.page.title']).toBe('Checkout');
  });

  it('refuses a namespace outside the storefront set', async () => {
    const response = await getMessages({ locale: 'bs', namespace: 'orders' });
    expect(response.statusCode).toBe(422);
  });
});
