import 'reflect-metadata';
import { closeDatabase, configureDatabase, db, runInScope, schema, sql } from '@commerce/db';
import { startTestDatabase, type TestDatabase } from '@commerce/db/testing';
import { param } from '@commerce/contracts';
import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { newId } from '@commerce/db';
import { generateToken, hashToken } from '../src/api-keys/token.js';
import { createApp } from '../src/app.js';
import { DEVELOPMENT_API_KEY_PEPPER } from '../src/config.js';
import type { EnvironmentResolver } from '../src/gateway/ports.js';
import { CatalogService } from '../src/i18n/catalog-service.js';
import { MemoryCatalogStorage } from '../src/i18n/catalog-storage.js';
import { lookupLocale, parseAcceptLanguage } from '../src/i18n/negotiation.js';
import { ServerMessages } from '../src/i18n/server-messages.js';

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
let token: string;

const nbsp = (text: string) => text.replaceAll(/\s/g, String.fromCodePoint(32));

const seedMessage = (key: string, source: string) =>
  runInScope(PLATFORM, () =>
    db.insert(schema.uiMessage).values({
      key,
      namespace: key.split('.')[0] as string,
      source_text: source,
      source_hash: `hash:${source}`,
      description: 'Test message for server rendering.',
      placeholders: [],
      status: 'active',
      introduced_in_version: '0.1.0',
    }),
  );

const seedTranslation = (key: string, locale: string, text: string, source: string) =>
  runInScope(PLATFORM, () =>
    db.insert(schema.uiTranslation).values({
      message_key: key,
      locale,
      text,
      status: 'translated',
      source_hash: `hash:${source}`,
      origin: 'human',
    }),
  );

beforeAll(async () => {
  database = await startTestDatabase();
  configureDatabase({ appUrl: database.appUrl, platformUrl: database.platformUrl });
  const rows: [string, string, string][] = [
    ['errors.NOT_FOUND', 'The resource does not exist.', 'Zasób nie istnieje.'],
    ['errors.INSUFFICIENT_STOCK', 'Only {available} left.', 'Zostało tylko {available}.'],
    [
      'activity.order.paid',
      'Order {order} was paid: {amount} ({status})',
      'Zamówienie {order} zostało opłacone: {amount} ({status})',
    ],
    ['orders.enum.payment_status.paid', 'Paid', 'Zapłacone'],
    ['orders.enum.payment_status.refunded', 'Refunded', 'Zwrócone'],
  ];
  for (const [key, source, pl] of rows) {
    await seedMessage(key, source);
    await seedTranslation(key, 'pl', pl, source);
  }
  await runInScope(PLATFORM, () =>
    db
      .update(schema.uiLocale)
      .set({ status: 'beta' })
      .where(sql`${schema.uiLocale.code} = 'pl'`),
  );
  const report = await service.build({ version: VERSION, publish: true });
  expect(report.entries.filter((e) => e.result === 'failed')).toEqual([]);
  app = await createApp(
    { logLevel: 'silent', platformDomain: 'example.test' },
    { environments, i18n: { storage, version: VERSION } },
  );
  await app.init();
  await app.getHttpAdapter().getInstance().ready();
  const generated = generateToken('restricted', 'live');
  await runInScope({ kind: 'organization', organizationId: orgId }, () =>
    db.insert(schema.apiKey).values({
      id: newId(),
      organization_id: orgId,
      store_id: env.storeId,
      environment_id: env.id,
      kind: 'restricted',
      mode: 'live',
      name: 'seed restricted',
      token_prefix: generated.prefix as 'sk_live_',
      token_hint: generated.hint,
      secret_hash: hashToken(generated.token, DEVELOPMENT_API_KEY_PEPPER),
      hash_key_id: 'v1',
      permissions: [],
      status: 'active',
    }),
  );
  token = generated.token;
});

afterAll(async () => {
  await app.close().catch(() => undefined);
  await closeDatabase().catch(() => undefined);
  await database.stop();
});

describe('Accept-Language negotiation (F26 §8.1)', () => {
  it('orders ranges by quality and drops q=0 and junk', () => {
    expect(parseAcceptLanguage('pl;q=0.5, de-DE, en;q=0, *;q=0.1, ???')).toEqual([
      { tag: 'de-DE', quality: 1 },
      { tag: 'pl', quality: 0.5 },
      { tag: '*', quality: 0.1 },
    ]);
    expect(parseAcceptLanguage(undefined)).toEqual([]);
  });

  it('looks up by truncating subtags, case-insensitively, and ignores *', () => {
    const usable = ['en', 'pl', 'pt-BR'];
    expect(lookupLocale(parseAcceptLanguage('pl-PL,en;q=0.5'), usable)).toBe('pl');
    expect(lookupLocale(parseAcceptLanguage('PT-br'), usable)).toBe('pt-BR');
    expect(lookupLocale(parseAcceptLanguage('pt-PT,pt;q=0.8,en;q=0.5'), usable)).toBe('en');
    expect(lookupLocale(parseAcceptLanguage('de,*'), usable)).toBeUndefined();
  });
});

describe('server rendering (F26.4)', () => {
  const messages = () =>
    new ServerMessages({
      storage,
      version: VERSION,
      usableLocales: () =>
        runInScope(PLATFORM, async () =>
          (await service.usableLocales('api_messages')).map((locale) => locale.code),
        ),
    });

  it('negotiates only usable locales: planned ones fall back to English', async () => {
    const server = messages();
    expect(await server.negotiate('pl-PL,pl;q=0.9')).toBe('pl');
    expect(await server.negotiate('de')).toBe('en');
    expect(await server.negotiate(undefined)).toBe('en');
  });

  it('renders a stored message in the viewer’s language and formatting locale (AC-F26-04)', async () => {
    const server = messages();
    const stored = {
      message_key: 'activity.order.paid',
      params: {
        order: param.entityRef('order', 'ord_1', '#1001'),
        amount: param.money('1249.5', 'EUR'),
        status: param.enumRef('orders.payment_status', 'paid'),
      },
    };
    expect(await server.render(stored, { language: 'en', formattingLocale: 'en-US' })).toBe(
      'Order #1001 was paid: €1,249.50 (Paid)',
    );
    const polish = await server.render(stored, { language: 'pl', formattingLocale: 'pl-PL' });
    expect(nbsp(polish ?? '')).toBe('Zamówienie #1001 zostało opłacone: 1249,50 € (Zapłacone)');
  });

  it('returns undefined for an unknown key and keeps English for a locale without the text', async () => {
    const server = messages();
    expect(
      await server.render({ message_key: 'activity.nope.nope' }, { language: 'pl' }),
    ).toBeUndefined();
    // The English text of a code the pl catalog lacks still renders.
    expect(await server.render({ message_key: 'errors.UNAUTHENTICATED' }, { language: 'pl' })).toBe(
      'Authentication is required or the credential is not valid.',
    );
  });

  it('serves a republished catalog after the cache lapses (AC-F26-16)', async () => {
    let now = 1_000;
    const server = new ServerMessages({
      storage,
      version: VERSION,
      usableLocales: () => Promise.resolve(['pl']),
      ttlMs: 60_000,
      clock: () => now,
    });
    const before = await server.render({ message_key: 'errors.NOT_FOUND' }, { language: 'pl' });
    expect(before).toBe('Zasób nie istnieje.');
    await runInScope(PLATFORM, () =>
      db
        .update(schema.uiTranslation)
        .set({ text: 'Nie ma takiego zasobu.' })
        .where(
          sql`${schema.uiTranslation.message_key} = 'errors.NOT_FOUND' and ${schema.uiTranslation.locale} = 'pl'`,
        ),
    );
    await service.build({ version: VERSION, locales: ['pl'], publish: true });
    expect(await server.render({ message_key: 'errors.NOT_FOUND' }, { language: 'pl' })).toBe(
      before,
    );
    now += 61_000;
    expect(await server.render({ message_key: 'errors.NOT_FOUND' }, { language: 'pl' })).toBe(
      'Nie ma takiego zasobu.',
    );
  });
});

describe('error envelope (BR-F26-24)', () => {
  const notFound = async (acceptLanguage?: string) => {
    const response = await app.inject({
      method: 'GET',
      url: '/admin/api/ui-i18n/locales',
      headers: {
        host: 'unknown.example.test',
        ...(acceptLanguage === undefined ? {} : { 'accept-language': acceptLanguage }),
      },
    });
    expect(response.statusCode).toBe(404);
    return response.json<{ errors: { code: string; message: string; message_key: string }[] }>()
      .errors[0];
  };

  it('renders the message in the negotiated language and keeps the stable code and key', async () => {
    const polish = await notFound('pl-PL,pl;q=0.8,en;q=0.5');
    expect(polish).toMatchObject({ code: 'NOT_FOUND', message_key: 'errors.NOT_FOUND' });
    expect(polish?.message).toBe('Nie ma takiego zasobu.'); // republished above
  });

  it('answers in English without the header, with an unsupported language or q=0', async () => {
    for (const header of [undefined, 'de-DE,de;q=0.9', 'pl;q=0']) {
      expect((await notFound(header))?.message).toBe('The resource does not exist.');
    }
  });
});

describe('ui_i18n.bootstrap and ui_i18n.render', () => {
  const post = async (path: string, body: unknown, language?: string) => {
    const response = await app.inject({
      method: 'POST',
      url: `/admin/api/ui-i18n/${path}`,
      remoteAddress: '203.0.113.9',
      headers: {
        host: 'a.eu.example.test',
        authorization: `Bearer ${token}`,
        ...(language === undefined ? {} : { 'accept-language': language }),
      },
      payload: body as object,
    });
    return { status: response.statusCode, body: response.json<Record<string, unknown>>() };
  };

  it('bootstraps the requested language with where its catalogs are published', async () => {
    const { status, body } = await post('bootstrap', { locale: 'pl' });
    expect(status).toBe(200);
    expect(body).toMatchObject({
      ui_language: 'pl',
      formatting_locale: 'pl',
      direction: 'ltr',
      platform_version: VERSION,
      manifest_url: 'https://cdn.example.test/i18n/1.0.0/pl/manifest.json',
    });
  });

  it('falls back to Accept-Language, then English, and refuses an unusable locale', async () => {
    expect((await post('bootstrap', {}, 'pl-PL,pl;q=0.8')).body['ui_language']).toBe('pl');
    expect((await post('bootstrap', {}, 'de')).body['ui_language']).toBe('en');
    const refused = await post('bootstrap', { locale: 'en-XA' });
    expect(refused.status).toBe(400);
  });

  it('renders a stored message with typed params, in a language the caller may use', async () => {
    const { status, body } = await post('render', {
      message_key: 'activity.order.paid',
      locale: 'pl',
      params: {
        order: { kind: 'entity_ref', entity_type: 'order', id: 'ord_1', label: '#7' },
        amount: { kind: 'money', amount: '10', currency: 'PLN' },
        status: { kind: 'enum_ref', enum: 'orders.payment_status', value: 'refunded' },
      },
    });
    expect(status).toBe(200);
    expect(nbsp(String(body['text']))).toBe('Zamówienie #7 zostało opłacone: 10,00 zł (Zwrócone)');
    expect(body['locale']).toBe('pl');
  });

  it('answers unknown keys with 404 and a missing placeholder with 422', async () => {
    expect((await post('render', { message_key: 'activity.nope.nope' })).status).toBe(404);
    const mismatch = await post('render', { message_key: 'activity.order.paid', params: {} });
    expect(mismatch.status).toBe(422);
    expect((await post('render', { message_key: 'errors.NOT_FOUND', locale: 'xx' })).status).toBe(
      400,
    );
  });
});
