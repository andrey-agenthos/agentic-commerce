import 'reflect-metadata';
import { closeDatabase, configureDatabase, db, newId, runInScope, schema, sql } from '@commerce/db';
import { startTestDatabase, type TestDatabase } from '@commerce/db/testing';
import type { Manifest } from '@commerce/messages/catalog';
import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../src/app.js';
import { generateToken, hashToken } from '../src/api-keys/token.js';
import { DEVELOPMENT_API_KEY_PEPPER } from '../src/config.js';
import { CatalogError, CatalogService } from '../src/i18n/catalog-service.js';
import { MemoryCatalogStorage } from '../src/i18n/catalog-storage.js';
import type { EnvironmentResolver } from '../src/gateway/ports.js';

const PLATFORM = { kind: 'platform' } as const;
const VERSION = '1.0.0';

let database: TestDatabase;
const storage = new MemoryCatalogStorage('https://cdn.example.test');
const clock = { now: new Date('2026-12-05T10:00:00Z') };
const service = new CatalogService(storage, () => clock.now);

type MessageSeed = {
  key: string;
  source: string;
  hash?: string;
  placeholders?: { name: string; type: 'integer' | 'string'; example: number | string }[];
  status?: 'active' | 'deprecated' | 'removed';
  introduced?: string;
};

const seedMessage = (m: MessageSeed) =>
  runInScope(PLATFORM, () =>
    db.insert(schema.uiMessage).values({
      key: m.key,
      namespace: m.key.split('.')[0] as string,
      source_text: m.source,
      source_hash: m.hash ?? `hash:${m.source}`,
      description: 'Test message for the catalog build.',
      placeholders: m.placeholders ?? [],
      status: m.status ?? 'active',
      introduced_in_version: m.introduced ?? '0.1.0',
    }),
  );

const seedTranslation = (
  key: string,
  locale: string,
  text: string,
  over: { status?: 'translated' | 'reviewed' | 'draft'; hash?: string } = {},
) =>
  runInScope(PLATFORM, () =>
    db.insert(schema.uiTranslation).values({
      message_key: key,
      locale,
      text,
      status: over.status ?? 'translated',
      source_hash: over.hash ?? `hash:${key}`,
      origin: 'human',
    }),
  );

const setLocale = (code: string, status: 'planned' | 'alpha' | 'beta' | 'ga') =>
  runInScope(PLATFORM, () =>
    db
      .update(schema.uiLocale)
      .set({ status })
      .where(sql`${schema.uiLocale.code} = ${code}`),
  );

const builds = (locale?: string) =>
  runInScope(PLATFORM, () =>
    db
      .select()
      .from(schema.uiCatalogBuild)
      .where(locale ? sql`${schema.uiCatalogBuild.locale} = ${locale}` : sql`true`)
      .orderBy(schema.uiCatalogBuild.namespace, schema.uiCatalogBuild.revision),
  );

const manifestOf = async (version: string, locale: string): Promise<Manifest> =>
  JSON.parse((await storage.get(`i18n/${version}/${locale}/manifest.json`)) ?? 'null') as Manifest;

beforeAll(async () => {
  database = await startTestDatabase();
  configureDatabase({ appUrl: database.appUrl, platformUrl: database.platformUrl });
  // shell (dashboard), errors (shared), storefront (storefront_messages), org (dashboard)
  await seedMessage({ key: 'shell.nav.home', source: 'Home' });
  await seedMessage({
    key: 'shell.nav.count',
    source: '{count, plural, one {# item} other {# items}}',
    placeholders: [{ name: 'count', type: 'integer', example: 3 }],
  });
  await seedMessage({ key: 'shell.nav.old', source: 'Old', status: 'deprecated' });
  await seedMessage({ key: 'shell.nav.gone', source: 'Gone', status: 'removed' });
  await seedMessage({ key: 'shell.nav.future', source: 'Future', introduced: '2.0.0' });
  await seedMessage({ key: 'errors.NOT_FOUND', source: 'The resource does not exist.' });
  await seedMessage({ key: 'storefront.errors.OUT_OF_STOCK', source: 'Out of stock.' });
  await seedMessage({ key: 'org.members.title', source: 'Members' });
});

afterAll(async () => {
  await closeDatabase().catch(() => undefined);
  await database.stop();
});

describe('catalog build and publish (F26.2)', () => {
  it('refuses an unknown release, an unknown locale and a planned one', async () => {
    await expect(service.build({ version: '7.7.7' })).rejects.toMatchObject({
      code: 'RELEASE_UNKNOWN',
    });
    await expect(service.build({ version: VERSION, locales: ['xx'] })).rejects.toMatchObject({
      code: 'LOCALE_UNKNOWN',
    });
    await expect(service.build({ version: VERSION, locales: ['pl'] })).rejects.toBeInstanceOf(
      CatalogError,
    );
  });

  it('builds en and the pseudo-locales for the namespaces each covers, without publishing', async () => {
    const report = await service.build({ version: VERSION });
    const locales = new Set(report.entries.map((e) => e.locale));
    // planned locales are skipped; the beta storefront locales of Bosnia and Herzegovina are built
    expect(locales).toEqual(new Set(['en', 'en-XA', 'ar-XB', 'bs', 'hr', 'sr']));
    const en = report.entries.filter((e) => e.locale === 'en').map((e) => e.namespace);
    // en covers every surface; the pseudo-locales have no storefront_messages surface.
    expect(en).toContain('storefront');
    expect(
      report.entries.filter((e) => e.locale === 'en-XA').map((e) => e.namespace),
    ).not.toContain('storefront');
    expect(report.entries.every((e) => e.result === 'built' && e.status === 'building')).toBe(true);
    expect(report.published).toEqual([]);
    expect(await storage.get(`i18n/${VERSION}/en/manifest.json`)).toBeUndefined();

    const shell = report.entries.find((e) => e.locale === 'en' && e.namespace === 'shell');
    expect(shell).toMatchObject({
      revision: 1,
      message_count: 2,
      translated_count: 2,
      completeness: 1,
    });
    const body = JSON.parse(
      (await storage.get(new URL(shell?.url ?? '').pathname.slice(1))) ?? 'null',
    ) as {
      meta: { locale: string; format: string };
      messages: Record<string, string>;
    };
    // deprecated keys are shipped, removed and not-yet-introduced ones are not
    expect(Object.keys(body.messages)).toEqual([
      'shell.nav.count',
      'shell.nav.home',
      'shell.nav.old',
    ]);
    expect(body.meta).toMatchObject({ locale: 'en', format: 'icu' });
  });

  it('builds pseudo catalogs from the source with the ICU structure intact (AC pseudo builds)', async () => {
    const xa = (await builds('en-XA')).find((b) => b.namespace === 'shell');
    const rtl = (await builds('ar-XB')).find((b) => b.namespace === 'shell');
    const read = async (url: string) =>
      JSON.parse((await storage.get(new URL(url).pathname.slice(1))) ?? 'null') as {
        meta: { direction: string };
        messages: Record<string, string>;
      };
    const accented = await read(xa?.url ?? '');
    expect(accented.messages['shell.nav.home']).toBe('［Ĥóɱé~~］');
    expect(accented.messages['shell.nav.count']).toMatch(/^［\{count,\s*plural,\s*one\s*\{# /);
    const flipped = await read(rtl?.url ?? '');
    expect(flipped.meta.direction).toBe('rtl');
    expect(flipped.messages['shell.nav.home']).toBe('‮Home‬');
    expect(xa?.completeness).toBe('1.0000');
  });

  it('publishes: manifest with the latest build per namespace, supersedes nothing yet', async () => {
    const pending = (await builds()).filter((b) => b.status === 'building').map((b) => b.id);
    const result = await service.publish(pending);
    expect(new Set(result.locales)).toEqual(new Set(['en', 'en-XA', 'ar-XB', 'bs', 'hr', 'sr']));
    const manifest = await manifestOf(VERSION, 'en');
    expect(manifest).toMatchObject({
      version: VERSION,
      locale: 'en',
      revision: 1,
      direction: 'ltr',
    });
    expect(Object.keys(manifest.namespaces)).toEqual(
      expect.arrayContaining(['errors', 'org', 'shell', 'storefront']),
    );
    expect(manifest.namespaces['shell']?.message_count).toBe(2);
    expect(storage.objects.get(`i18n/${VERSION}/en/manifest.json`)?.cacheControl).toBe(
      'public, max-age=60',
    );
    const file = [...storage.objects.entries()].find(([path]) => /\/en\/shell\./.test(path));
    expect(file?.[1].cacheControl).toBe('public, max-age=31536000, immutable');
    expect((await builds('en')).every((b) => b.status === 'published' && b.published_at)).toBe(
      true,
    );

    const locale = await runInScope(PLATFORM, () =>
      db
        .select()
        .from(schema.uiLocale)
        .where(sql`${schema.uiLocale.code} = 'en'`),
    );
    expect(locale[0]?.completeness).toMatchObject({ _dashboard: 1, _overall: 1, shell: 1 });
  });

  it('writes nothing for identical content and a new revision when a translation is republished (BR-F26-53)', async () => {
    const again = await service.build({ version: VERSION, publish: true });
    expect(again.entries.every((e) => e.result === 'unchanged')).toBe(true);
    expect((await builds('en')).every((b) => b.revision === 1)).toBe(true);

    // The English source of one key changes: en shell gets revision 2, the old one is superseded.
    await runInScope(PLATFORM, () =>
      db
        .update(schema.uiMessage)
        .set({ source_text: 'Start', source_hash: 'hash:Start' })
        .where(sql`${schema.uiMessage.key} = 'shell.nav.home'`),
    );
    const next = await service.build({ version: VERSION, locales: ['en'], publish: true });
    const shell = next.entries.find((e) => e.namespace === 'shell');
    expect(shell).toMatchObject({ result: 'built', revision: 2, status: 'published' });
    const rows = (await builds('en')).filter((b) => b.namespace === 'shell');
    expect(rows.map((r) => [r.revision, r.status])).toEqual([
      [1, 'superseded'],
      [2, 'published'],
    ]);
    expect((await manifestOf(VERSION, 'en')).namespaces['shell']?.revision).toBe(2);
    // The immutable file of revision 1 is still there.
    expect(storage.objects.has(new URL(rows[0]?.url ?? '').pathname.slice(1))).toBe(true);
  });

  it('serves translations by locale status, falls back to English and measures completeness', async () => {
    await seedTranslation('shell.nav.home', 'pl', 'Start PL', { hash: 'hash:Start' });
    await seedTranslation(
      'shell.nav.count',
      'pl',
      '{count, plural, one {# element} few {# elementy} many {# elementów} other {# elementu}}',
      {
        status: 'reviewed',
        hash: 'hash:{count, plural, one {# item} other {# items}}',
      },
    );
    await seedTranslation('errors.NOT_FOUND', 'pl', 'Nie istnieje.', {
      status: 'draft',
      hash: 'old',
    });
    await setLocale('pl', 'beta');

    const report = await service.build({ version: VERSION, locales: ['pl'], publish: true });
    const byNs = Object.fromEntries(report.entries.map((e) => [e.namespace, e]));
    expect(byNs['shell']).toMatchObject({ message_count: 2, translated_count: 2, completeness: 1 });
    // the draft is not served in a beta locale: English is shown
    expect(byNs['errors']).toMatchObject({
      message_count: 1,
      translated_count: 0,
      completeness: 0,
    });
    expect(byNs['org']).toMatchObject({ completeness: 0 });

    const locale = await runInScope(PLATFORM, () =>
      db
        .select()
        .from(schema.uiLocale)
        .where(sql`${schema.uiLocale.code} = 'pl'`),
    );
    const completeness = locale[0]?.completeness as Record<string, number>;
    expect(completeness['shell']).toBe(1);
    // dashboard namespaces: shell 2/2, org 0/1 → weighted 2/3; errors is shared, not dashboard
    expect(completeness['_dashboard']).toBe(0.6667);
    expect(locale[0]?.reviewed_completeness).toMatchObject({ shell: 0.5 });
    const manifest = await manifestOf(VERSION, 'pl');
    expect(manifest.fallback_chain).toEqual(['en']);
    expect(manifest.namespaces['shell']).toBeDefined();
    // pl has no storefront_messages-only namespace here, but its surfaces include it
    expect(manifest.namespaces['storefront']).toBeDefined();
  });

  it('counts an outdated translation as served but not complete', async () => {
    await seedTranslation('org.members.title', 'pl', 'Członkowie', { hash: 'older-hash' });
    const report = await service.build({ version: VERSION, locales: ['pl'], publish: true });
    const org = report.entries.find((e) => e.namespace === 'org');
    expect(org).toMatchObject({ translated_count: 1, completeness: 0 });
    const coverage = await service.coverageReport(VERSION);
    const pl = coverage.locales.find((l) => l.code === 'pl');
    expect(pl?.namespaces.find((n) => n.namespace === 'org')).toMatchObject({
      outdated_count: 1,
      missing_count: 0,
    });
    expect(pl?.namespaces.find((n) => n.namespace === 'errors')).toMatchObject({
      outdated_count: 0,
      missing_count: 1,
    });
    // pseudo-locales and the source locale are not in the report; planned locales are
    expect(coverage.locales.map((l) => l.code)).toContain('de');
    expect(coverage.locales.map((l) => l.code)).not.toContain('en-XA');
  });

  it('fails the build of a ga locale that has an invalid translation and keeps the previous revision (§8.8 item 7)', async () => {
    await seedTranslation('shell.nav.old', 'pl', 'Stare {oops', { hash: 'hash:Old' });
    await setLocale('pl', 'ga');
    const before = (await builds('pl')).filter((b) => b.status === 'published').length;
    const report = await service.build({ version: VERSION, locales: ['pl'], publish: true });
    expect(report.entries.every((e) => e.result === 'failed')).toBe(true);
    expect(report.entries[0]?.error).toMatchObject({ code: 'TRANSLATION_INVALID' });
    const after = await builds('pl');
    expect(after.filter((b) => b.status === 'failed').length).toBe(report.entries.length);
    expect(after.filter((b) => b.status === 'published')).toHaveLength(before);
    expect(after.find((b) => b.status === 'failed')?.url).toBe('');
    await expect(
      service.publish([after.find((b) => b.status === 'failed')?.id ?? '']),
    ).rejects.toMatchObject({
      code: 'BUILD_NOT_PUBLISHABLE',
    });

    // In a beta locale the same text is only rejected and English is served instead.
    await setLocale('pl', 'beta');
    await seedMessage({ key: 'shell.nav.extra', source: 'Extra' });
    const beta = await service.build({ version: VERSION, locales: ['pl'] });
    const shell = beta.entries.find((e) => e.namespace === 'shell');
    expect(shell?.result).toBe('built');
    expect(shell?.error).toMatchObject({ rejected_translations: [{ key: 'shell.nav.old' }] });
    const stored = (await builds('pl')).find((b) => b.id === shell?.id);
    expect(stored?.error).toMatchObject({ rejected_translations: [{ key: 'shell.nav.old' }] });
  });

  it('fails every build when a source text is not valid ICU', async () => {
    await seedMessage({ key: 'shell.nav.broken', source: 'Broken {' });
    const report = await service.build({ version: VERSION, locales: ['en'] });
    expect(report.entries.length).toBeGreaterThan(0);
    expect(report.entries.every((e) => e.result === 'failed')).toBe(true);
    expect(report.entries[0]?.error).toMatchObject({
      code: 'SOURCE_INVALID',
      problems: [{ key: 'shell.nav.broken' }],
    });
  });
});

describe('ui_i18n.locales', () => {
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

  beforeAll(async () => {
    app = await createApp({ logLevel: 'silent', platformDomain: 'example.test' }, { environments });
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
  });

  const locales = async (query = '') => {
    const response = await app.inject({
      method: 'GET',
      url: `/admin/api/ui-i18n/locales${query}`,
      remoteAddress: '203.0.113.9',
      headers: { host: 'a.eu.example.test', authorization: `Bearer ${token}` },
    });
    return { status: response.statusCode, body: response.json<{ items: { code: string }[] }>() };
  };

  it('lists only beta and ga locales of the surface, with the beta flag', async () => {
    // pl is beta here (set by the build tests); en is ga; pseudo-locales are alpha and hidden.
    await setLocale('pl', 'beta');
    const response = await locales();
    expect(response.status).toBe(200);
    expect(response.body.items.map((l) => l.code)).toEqual(['en', 'pl']);
    const pl = response.body.items.find((l) => l.code === 'pl');
    expect(pl).toMatchObject({ native_name: 'Polski', is_beta: true, direction: 'ltr' });
    expect(response.body.items.find((l) => l.code === 'en')).toMatchObject({ is_beta: false });
  });

  it('filters by surface and rejects an unknown one', async () => {
    expect((await locales('?surface=storefront_messages')).body.items.map((l) => l.code)).toEqual([
      'en',
      'pl',
      'hr',
      'bs',
      'sr',
    ]);
    expect((await locales('?surface=platform_console')).body.items.map((l) => l.code)).toEqual([
      'en',
    ]);
    expect((await locales('?surface=mobile')).status).toBe(422);
  });
});
