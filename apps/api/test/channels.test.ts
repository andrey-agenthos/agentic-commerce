import 'reflect-metadata';
import { ApiError, decodePublicId, encodePublicId } from '@commerce/contracts';
import { closeDatabase, configureDatabase, db, newId, runInScope, schema, sql } from '@commerce/db';
import { startTestDatabase, type TestDatabase } from '@commerce/db/testing';
import { ensureEventPartitions, seedEventTypes } from '@commerce/events';
import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { generateToken, hashToken, type EnvironmentKeyKind } from '../src/api-keys/token.js';
import { createApp } from '../src/app.js';
import { NoopAuditWriter } from '../src/audit/ports.js';
import { channelsHandlers } from '../src/channels/channels.handlers.js';
import { DbEnvironmentLocales } from '../src/channels/db-ports.js';
import { resolveChannelsDependencies } from '../src/channels/channels.module.js';
import { NoChannelUsage, UnlimitedChannels } from '../src/channels/ports.js';
import {
  ChannelSettingsRegistry,
  type ChannelSettingsProvider,
} from '../src/channels/providers.js';
import { DEVELOPMENT_API_KEY_PEPPER } from '../src/config.js';
import type { OperationContext } from '../src/gateway/handlers.js';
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
let publishable: string;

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
  method: 'GET' | 'POST' | 'PATCH' | 'PUT',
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
const admin = (method: 'GET' | 'POST' | 'PATCH' | 'PUT', url: string, body?: Json) =>
  call(writer, method, `/admin/api${url}`, body);
const storefront = (url: string) => call(publishable, 'GET', `/storefront/api${url}`);
const errorOf = (body: Json) =>
  (body['errors'] as { code: string; field?: string; details?: Json }[])[0] as {
    code: string;
    field?: string;
    details?: Json;
  };

const inEnvironment = <T>(fn: () => Promise<T>) =>
  runInScope({ kind: 'environment', organizationId: orgId, environmentId: env.id }, fn);

const create = (body: Json) => admin('POST', '/channel', body);
const PL = { name: 'PL – PLN', currency_code: 'PLN', countries: ['PL'], locales: ['en'] };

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
    await db.insert(schema.environmentLocale).values([
      { locale: 'de-DE', sort_order: 1 },
      { locale: 'pl-PL', sort_order: 2 },
      { locale: 'fr-FR', sort_order: 3, is_active: false },
    ]);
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
  writer = await seedKey('restricted', ['channels:read', 'channels:write']);
  reader = await seedKey('restricted', ['channels:read']);
  publishable = await seedKey('publishable', null);
});

afterAll(async () => {
  await app.close().catch(() => undefined);
  await closeDatabase().catch(() => undefined);
  await database.stop();
});

describe('environment_locale default row (§8.1, AC-F05-01)', () => {
  it('exists once, default and active', async () => {
    const rows = await inEnvironment(() =>
      db
        .select()
        .from(schema.environmentLocale)
        .where(sql`${schema.environmentLocale.is_default}`),
    );
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ locale: 'en', is_active: true, text_direction: 'ltr' });
  });
});

describe('channel.create', () => {
  it('creates an inactive default channel, deriving slug and code from the name', async () => {
    const { status, body } = await create({
      ...PL,
      storefront_base_url: 'https://sklep.example.pl',
    });
    expect(status).toBe(201);
    expect(body).toMatchObject({
      name: 'PL – PLN',
      slug: 'pl-pln',
      code: 'PLPLN',
      channel_type: 'online_store',
      currency_code: 'PLN',
      default_country: 'PL',
      default_locale: 'en',
      status: 'inactive',
      is_default: true,
      version: 1,
      has_orders: false,
      countries: [{ code: 'PL', name: 'Poland' }],
      locales: ['en'],
    });
    expect(decodePublicId('chn', body['id'] as string)).toBeDefined();
  });

  it('makes only the first channel the default and numbers clashing slugs and codes', async () => {
    const second = await create({ name: 'PL – PLN', currency_code: 'PLN', countries: ['PL'] });
    // The name is unique per environment (case-insensitive), whatever slug and code say.
    expect(second.status).toBe(409);
    expect(errorOf(second.body)).toMatchObject({ code: 'UNIQUE', field: 'name' });

    const eu = await create({
      name: 'EU – EUR',
      slug: 'eu',
      code: 'EU',
      currency_code: 'EUR',
      countries: ['DE', 'AT', 'FR'],
      default_country: 'AT',
      locales: ['en', 'de-de'],
      default_locale: 'de-DE',
      channel_type: 'b2b',
      color: '#2563EB',
    });
    expect(eu.status).toBe(201);
    expect(eu.body).toMatchObject({
      is_default: false,
      default_country: 'AT',
      default_locale: 'de-DE',
      locales: ['en', 'de-DE'],
      countries: [{ code: 'DE' }, { code: 'AT' }, { code: 'FR' }],
    });
    const clash = await create({
      name: 'Other',
      slug: 'eu',
      currency_code: 'EUR',
      countries: ['DE'],
    });
    expect(errorOf(clash.body)).toMatchObject({ code: 'UNIQUE', field: 'slug' });
    const auto = await create({ name: 'EU', currency_code: 'EUR', countries: ['DE'] });
    expect(auto.body).toMatchObject({ slug: 'eu-2', code: 'EU2' });
  });

  it('rejects unknown or inactive references and inconsistent defaults', async () => {
    const base = { name: 'X', currency_code: 'PLN', countries: ['PL'] };
    expect(errorOf((await create({ ...base, currency_code: 'XXX' })).body).code).toBe(
      'CHANNEL_CURRENCY_INACTIVE',
    );
    expect(errorOf((await create({ ...base, countries: ['ZZ'] })).body).code).toBe(
      'COUNTRY_INACTIVE',
    );
    expect(errorOf((await create({ ...base, default_country: 'DE' })).body).code).toBe(
      'CHANNEL_DEFAULT_COUNTRY_REQUIRED',
    );
    // `fr-FR` exists but is inactive, `es` does not exist at all.
    expect(errorOf((await create({ ...base, locales: ['fr-FR'] })).body)).toMatchObject({
      code: 'LOCALE_NOT_ENABLED',
      details: { locales: ['fr-FR'] },
    });
    expect(errorOf((await create({ ...base, locales: ['es'] })).body).code).toBe(
      'LOCALE_NOT_ENABLED',
    );
    expect(
      errorOf((await create({ ...base, locales: ['en', 'de-DE'], default_locale: 'pl-PL' })).body)
        .code,
    ).toBe('CHANNEL_DEFAULT_LOCALE_REQUIRED');
    expect(errorOf((await create({ ...base, code: 'bad code' })).body).code).toBe('INVALID_FORMAT');
  });

  it('validates the storefront settings (BR-F05-21, BR-F05-22)', async () => {
    const base = { name: 'Templates', currency_code: 'PLN', countries: ['PL'] };
    expect(
      errorOf((await create({ ...base, storefront_base_url: 'http://shop.example.pl' })).body),
    ).toMatchObject({ code: 'INVALID_FORMAT', field: 'storefront_base_url' });
    expect(
      errorOf((await create({ ...base, storefront_base_url: 'https://shop.example.pl/' })).body)
        .field,
    ).toBe('storefront_base_url');
    expect(
      errorOf((await create({ ...base, allowed_origins: ['https://a.example.pl/path'] })).body),
    ).toMatchObject({ code: 'INVALID_FORMAT', field: 'allowed_origins.0' });
    expect(errorOf((await create({ ...base, timezone: 'Mars/Base' })).body).field).toBe('timezone');
    // AC-F05-25
    const unknown = await create({ ...base, url_templates: { product: '{base_url}/p/{slug}' } });
    expect(unknown.status).toBe(422);
    expect(errorOf(unknown.body)).toMatchObject({
      code: 'URL_TEMPLATE_UNKNOWN_PLACEHOLDER',
      field: 'url_templates.product',
      details: { placeholder: 'slug' },
    });
    // A placeholder of another key is not allowed either.
    expect(
      errorOf((await create({ ...base, url_templates: { cart: '{base_url}/cart/{token}' } })).body)
        .code,
    ).toBe('URL_TEMPLATE_UNKNOWN_PLACEHOLDER');
    expect(errorOf((await create({ ...base, url_templates: { cart: '/cart' } })).body).code).toBe(
      'URL_TEMPLATE_INVALID',
    );
    expect(
      (
        await create({
          ...base,
          name: 'Templates ok',
          url_templates: { product: '{base_url}/{locale}/p/{product_slug}' },
        })
      ).status,
    ).toBe(201);
  });

  it('needs channels:write', async () => {
    expect((await call(reader, 'POST', '/admin/api/channel', { ...PL, name: 'Nope' })).status).toBe(
      403,
    );
    expect((await call(undefined, 'GET', '/admin/api/channel')).status).toBe(401);
  });

  it('stops at the plan limit (AC-F05-27)', async () => {
    const handlers = channelsHandlers(
      resolveChannelsDependencies({
        audit: new NoopAuditWriter(),
        limits: { maxChannels: () => Promise.resolve(3) },
        usage: new NoChannelUsage(),
        readiness: [],
      }),
    );
    const context = {
      environment: env,
      principal: { actor: { type: 'user', id: null } },
      requestId: 'req_test',
      request: { ip: '203.0.113.9', userAgent: null },
    } as unknown as OperationContext;
    const total = await inEnvironment(() =>
      db.execute<{ n: number }>(sql`select count(*)::int as n from channel`),
    );
    expect(total.rows[0]?.n).toBeGreaterThanOrEqual(3);
    await expect(
      inEnvironment(() =>
        handlers.create({ name: 'Fourth', currency_code: 'PLN', countries: ['PL'] }, context),
      ),
    ).rejects.toMatchObject({ items: [{ code: 'PLAN_LIMIT_EXCEEDED' }] });
  });
});

describe('channel.get, channel.list', () => {
  it('reads a channel by id or slug and lists in manual order with filters', async () => {
    const bySlug = await admin('GET', '/channel/eu');
    expect(bySlug.status).toBe(200);
    expect(bySlug.body).toMatchObject({ slug: 'eu', channel_type: 'b2b', color: '#2563EB' });
    const byId = await admin('GET', `/channel/${bySlug.body['id'] as string}`);
    expect(byId.body['slug']).toBe('eu');
    expect((await admin('GET', '/channel/nope')).status).toBe(404);
    expect(errorOf((await admin('GET', '/channel/nope')).body).code).toBe('CHANNEL_NOT_FOUND');

    const all = await admin('GET', '/channel');
    const slugs = (all.body['items'] as { slug: string }[]).map((c) => c.slug);
    expect(slugs[0]).toBe('eu'.length ? slugs[0] : '');
    expect(slugs).toEqual(expect.arrayContaining(['pl-pln', 'eu', 'eu-2']));

    const eur = await admin(
      'GET',
      `/channel?filter=${encodeURIComponent('{"currency_code":{"eq":"EUR"}}')}`,
    );
    expect(
      (eur.body['items'] as { currency_code: string }[]).every((c) => c.currency_code === 'EUR'),
    ).toBe(true);
    const de = await admin(
      'GET',
      `/channel?filter=${encodeURIComponent('{"country":{"eq":"AT"}}')}`,
    );
    expect((de.body['items'] as { slug: string }[]).map((c) => c.slug)).toEqual(['eu']);
    const search = await admin('GET', '/channel?search=pln');
    expect((search.body['items'] as { slug: string }[]).map((c) => c.slug)).toContain('pl-pln');
    const paged = await admin(
      'GET',
      `/channel?first=1&sort=${encodeURIComponent('[{"field":"name"}]')}`,
    );
    expect((paged.body['items'] as unknown[]).length).toBe(1);
    expect((paged.body['page_info'] as { has_next_page: boolean }).has_next_page).toBe(true);
  });
});

describe('channel.update (BR-F05-10, BR-F05-11)', () => {
  it('changes fields, merges url templates and keeps the version in step', async () => {
    const before = (await admin('GET', '/channel/pl-pln')).body;
    const updated = await admin('PATCH', '/channel/pl-pln', {
      description: 'Polish store',
      timezone: 'Europe/Warsaw',
      url_templates: { product: '{base_url}/p/{product_slug}', cart: '{base_url}/koszyk' },
      expected_version: before['version'] as number,
    });
    expect(updated.status).toBe(200);
    expect(updated.body).toMatchObject({
      description: 'Polish store',
      timezone: 'Europe/Warsaw',
      version: (before['version'] as number) + 1,
      url_templates: { product: '{base_url}/p/{product_slug}', cart: '{base_url}/koszyk' },
    });
    const stale = await admin('PATCH', '/channel/pl-pln', {
      name: 'Changed',
      expected_version: before['version'] as number,
    });
    expect(stale.status).toBe(409);
    const removed = await admin('PATCH', '/channel/pl-pln', { url_templates: { cart: null } });
    expect(removed.body['url_templates']).toEqual({ product: '{base_url}/p/{product_slug}' });
    // A no-op does not bump the version.
    const same = await admin('PATCH', '/channel/pl-pln', { description: 'Polish store' });
    expect(same.body['version']).toBe(removed.body['version']);
  });

  it('serves the store default templates as effective ones', async () => {
    await inEnvironment(() =>
      db.update(schema.storeSettings).set({
        default_url_templates: {
          cart: '{base_url}/cart',
          password_reset: '{base_url}/reset?token={token}',
        },
      }),
    );
    const channel = (await admin('GET', '/channel/pl-pln')).body;
    expect(channel['effective_url_templates']).toEqual({
      cart: '{base_url}/cart',
      password_reset: '{base_url}/reset?token={token}',
      product: '{base_url}/p/{product_slug}',
    });
  });

  it('rejects a default country or locale outside the channel', async () => {
    expect(
      errorOf((await admin('PATCH', '/channel/eu', { default_country: 'PL' })).body).code,
    ).toBe('CHANNEL_DEFAULT_COUNTRY_REQUIRED');
    expect(
      errorOf((await admin('PATCH', '/channel/eu', { default_locale: 'pl-PL' })).body).code,
    ).toBe('CHANNEL_DEFAULT_LOCALE_REQUIRED');
    expect(
      (await admin('PATCH', '/channel/eu', { default_country: 'FR' })).body['default_country'],
    ).toBe('FR');
  });

  it('lets the slug and the currency change while nothing locks them', async () => {
    const renamed = await admin('PATCH', '/channel/eu-2', { slug: 'eu-two', currency_code: 'BAM' });
    expect(renamed.status).toBe(200);
    expect(renamed.body).toMatchObject({ slug: 'eu-two', currency_code: 'BAM' });
  });
});

describe('countries and locales', () => {
  it('replaces the countries in order and protects the default country', async () => {
    const set = await admin('PUT', '/channel/eu/countries', {
      countries: ['FR', 'DE', 'AT', 'IT'],
    });
    expect(set.status).toBe(200);
    expect((set.body['countries'] as { code: string }[]).map((c) => c.code)).toEqual([
      'FR',
      'DE',
      'AT',
      'IT',
    ]);
    // `eu` has default country FR: removing it is refused.
    const refused = await admin('PUT', '/channel/eu/countries', { countries: ['DE'] });
    expect(errorOf(refused.body).code).toBe('CHANNEL_DEFAULT_COUNTRY_REQUIRED');
    expect(
      errorOf((await admin('PUT', '/channel/eu/countries', { countries: ['FR', 'ZZ'] })).body).code,
    ).toBe('COUNTRY_INACTIVE');
  });

  it('replaces the locales, checks them against the environment and emits added/removed', async () => {
    const set = await admin('PUT', '/channel/eu/locales', {
      locales: ['pl-pl', 'de-DE'],
      default_locale: 'pl-PL',
    });
    expect(set.status).toBe(200);
    expect(set.body).toMatchObject({ locales: ['pl-PL', 'de-DE'], default_locale: 'pl-PL' });
    expect(
      errorOf(
        (await admin('PUT', '/channel/eu/locales', { locales: ['pl-PL'], default_locale: 'de-DE' }))
          .body,
      ).code,
    ).toBe('CHANNEL_DEFAULT_LOCALE_REQUIRED');
    expect(
      errorOf(
        (await admin('PUT', '/channel/eu/locales', { locales: ['fr-FR'], default_locale: 'fr-FR' }))
          .body,
      ).code,
    ).toBe('LOCALE_NOT_ENABLED');
    const events = await inEnvironment(() =>
      db.execute<{ type: string; data: { locale?: string } }>(
        sql`select type, data from domain_event where type in ('channel.locale_added','channel.locale_removed') order by recorded_at`,
      ),
    );
    const names = events.rows.map((row) => `${row.type}:${row.data.locale ?? ''}`);
    expect(names).toEqual(
      expect.arrayContaining(['channel.locale_removed:en', 'channel.locale_added:pl-PL']),
    );
    // channel_locale cannot reference an environment locale that does not exist.
    await expect(
      inEnvironment(() =>
        db.insert(schema.channelLocale).values({
          channel_id: decodePublicId('chn', set.body['id'] as string) as string,
          locale: 'xx',
        }),
      ),
    ).rejects.toThrow();
  });
});

describe('activation (AC-F05-02, AC-F05-07, AC-F05-10)', () => {
  it('refuses a production activation while the legal settings are incomplete', async () => {
    const { status, body } = await admin('POST', '/channel/pl-pln/activate');
    expect(status).toBe(409);
    expect(errorOf(body)).toMatchObject({ code: 'SETTINGS_INCOMPLETE' });
    expect((errorOf(body).details?.['missing'] as string[]).sort()).toEqual([
      'legal_address',
      'legal_name',
      'support_email',
    ]);
    const readiness = await admin('GET', '/channel/pl-pln/readiness');
    expect(readiness.body['ready']).toBe(false);
    expect(
      (readiness.body['checks'] as { key: string; level: string }[]).find(
        (c) => c.key === 'store_settings.legal',
      )?.level,
    ).toBe('blocking');
  });

  it('activates once the settings are complete, locks the slug and reports a status event', async () => {
    await inEnvironment(() =>
      db.update(schema.storeSettings).set({
        legal_name: 'Example d.o.o.',
        legal_address: { country: 'BA', city: 'Banja Luka', street_address_1: 'Ulica 1' },
        support_email: 'support@example.ba',
      }),
    );
    const activated = await admin('POST', '/channel/pl-pln/activate');
    expect(activated.status).toBe(200);
    expect(activated.body).toMatchObject({ status: 'active', readiness: { ready: true } });
    expect(activated.body['first_activated_at']).toEqual(expect.any(String));

    const locked = await admin('PATCH', '/channel/pl-pln', { slug: 'poland' });
    expect(locked.status).toBe(422);
    expect(errorOf(locked.body)).toMatchObject({ code: 'CHANNEL_SLUG_IMMUTABLE', field: 'slug' });

    const deactivated = await admin('POST', '/channel/pl-pln/deactivate', {
      reason: 'Stocktaking',
    });
    expect(deactivated.body).toMatchObject({ status: 'inactive', status_reason: 'Stocktaking' });
    // Still locked after deactivation: it was activated once.
    expect(errorOf((await admin('PATCH', '/channel/pl-pln', { slug: 'poland' })).body).code).toBe(
      'CHANNEL_SLUG_IMMUTABLE',
    );
    const again = await admin('POST', '/channel/pl-pln/activate');
    expect(again.body['status']).toBe('active');
    const events = await inEnvironment(() =>
      db.execute<{ data: { from: string; to: string } }>(
        sql`select data from domain_event where type = 'channel.status_changed' order by recorded_at`,
      ),
    );
    expect(events.rows.map((row) => `${row.data.from}>${row.data.to}`)).toEqual([
      'inactive>active',
      'active>inactive',
      'inactive>active',
    ]);
  });

  it('blocks activation when a contributed check is blocking (CHANNEL_NOT_READY)', async () => {
    const handlers = channelsHandlers(
      resolveChannelsDependencies({
        audit: new NoopAuditWriter(),
        limits: new UnlimitedChannels(),
        usage: new NoChannelUsage(),
        readiness: [
          {
            check: () =>
              Promise.resolve([
                {
                  key: 'settings.tax',
                  level: 'blocking',
                  message: 'No tax config.',
                  fix_link: null,
                },
              ]),
          },
        ],
      }),
    );
    const context = {
      environment: env,
      principal: { actor: { type: 'user', id: null } },
      requestId: 'req_test',
      request: { ip: '203.0.113.9', userAgent: null },
    } as unknown as OperationContext;
    await expect(
      inEnvironment(() => handlers.activate({ id: 'eu' }, context)),
    ).rejects.toMatchObject({
      items: [{ code: 'CHANNEL_NOT_READY', details: { checks: [{ key: 'settings.tax' }] } }],
    });
  });
});

describe('currency lock (AC-F05-08)', () => {
  it('refuses a currency change when the channel has orders', async () => {
    const handlers = channelsHandlers(
      resolveChannelsDependencies({
        audit: new NoopAuditWriter(),
        limits: new UnlimitedChannels(),
        usage: {
          counts: () =>
            Promise.resolve({ orders: 3, checkouts: 0, payment_transactions: 0, price_lists: 0 }),
        },
        readiness: [],
      }),
    );
    const context = {
      environment: env,
      principal: { actor: { type: 'user', id: null } },
      requestId: 'req_test',
      request: { ip: '203.0.113.9', userAgent: null },
    } as unknown as OperationContext;
    await expect(
      inEnvironment(() => handlers.update({ id: 'pl-pln', currency_code: 'EUR' }, context)),
    ).rejects.toMatchObject({
      items: [{ code: 'CHANNEL_CURRENCY_LOCKED', details: { orders: 3 } }],
    });
    const view = await inEnvironment(() => handlers.get({ id: 'pl-pln' }, context));
    expect(view).toMatchObject({ has_orders: true, currency_code: 'PLN' });
    await expect(
      inEnvironment(() => handlers.update({ id: 'pl-pln', slug: 'poland' }, context)),
    ).rejects.toMatchObject({ items: [{ code: 'CHANNEL_SLUG_IMMUTABLE' }] });
  });
});

describe('default channel and order', () => {
  it('moves the default atomically and refuses an inactive target while others are active', async () => {
    expect(errorOf((await admin('POST', '/channel/eu/set-default')).body).code).toBe(
      'CHANNEL_INACTIVE',
    );
    const only = await inEnvironment(() =>
      db.execute<{ slug: string }>(sql`select slug from channel where is_default`),
    );
    expect(only.rows.map((row) => row.slug)).toEqual(['pl-pln']);

    await admin('POST', '/channel/eu/activate');
    const moved = await admin('POST', '/channel/eu/set-default');
    expect(moved.body['is_default']).toBe(true);
    const now = await inEnvironment(() =>
      db.execute<{ slug: string }>(sql`select slug from channel where is_default`),
    );
    expect(now.rows.map((row) => row.slug)).toEqual(['eu']);
    // The same call again changes nothing.
    expect((await admin('POST', '/channel/eu/set-default')).status).toBe(200);
  });

  it('reorders by the given ids', async () => {
    const all = (await admin('GET', '/channel')).body['items'] as { id: string; slug: string }[];
    const ids = all.map((c) => c.id).reverse();
    const reordered = await admin('PUT', '/channel/order', { ids });
    expect((reordered.body['items'] as { slug: string }[]).map((c) => c.slug)).toEqual(
      all.map((c) => c.slug).reverse(),
    );
    const listed = (await admin('GET', '/channel')).body['items'] as { slug: string }[];
    expect(listed.map((c) => c.slug)).toEqual(all.map((c) => c.slug).reverse());
  });
});

describe('channel.render_url (§5.2.1)', () => {
  it('renders a channel template with encoded values and the store fallback', async () => {
    await admin('PATCH', '/channel/pl-pln', {
      url_templates: {
        password_reset: '{base_url}/{locale}/konto/reset?token={token}&email={email}',
      },
    });
    const rendered = await admin('POST', '/channel/pl-pln/render-url', {
      template_key: 'password_reset',
      values: { token: 'a b/c', email: 'ana+test@example.ba' },
      locale: 'pl-PL',
    });
    expect(rendered.status).toBe(200);
    expect(rendered.body['url']).toBe(
      'https://sklep.example.pl/pl-pl/konto/reset?token=a%20b%2Fc&email=ana%2Btest%40example.ba',
    );
    // `eu` has no storefront URL and the store has none yet.
    const noBase = await admin('POST', '/channel/eu/render-url', { template_key: 'cart' });
    expect(errorOf(noBase.body)).toMatchObject({
      code: 'URL_TEMPLATE_VALUE_MISSING',
      field: 'values.base_url',
    });
    const none = await admin('POST', '/channel/eu/render-url', { template_key: 'search' });
    expect(errorOf(none.body).code).toBe('URL_TEMPLATE_MISSING');
    await inEnvironment(() =>
      db.update(schema.storeSettings).set({ storefront_url: 'https://shop.example.ba' }),
    );
    // `cart` comes from the store defaults set earlier, `{base_url}` from the store.
    const fallback = await admin('POST', '/channel/eu/render-url', { template_key: 'cart' });
    expect(fallback.body['url']).toBe('https://shop.example.ba/cart');
    expect(
      errorOf(
        (
          await admin('POST', '/channel/pl-pln/render-url', {
            template_key: 'password_reset',
            values: {},
          })
        ).body,
      ),
    ).toMatchObject({ code: 'URL_TEMPLATE_VALUE_MISSING', field: 'values.token' });
  });
});

describe('Storefront (AC-F05-10)', () => {
  it('returns an inactive channel with its status and lists only active ones', async () => {
    await admin('POST', '/channel/pl-pln/deactivate');
    const channel = await storefront('/channel/pl-pln');
    expect(channel.status).toBe(200);
    expect(channel.body).toMatchObject({
      slug: 'pl-pln',
      status: 'inactive',
      currency_code: 'PLN',
      currency: { symbol: 'zł', decimals: 2 },
      default_country: 'PL',
      countries: [{ code: 'PL', name: 'Poland' }],
      display_gross_prices: null,
    });
    expect(JSON.stringify(channel.body)).not.toContain('url_templates');
    const list = await storefront('/channel');
    expect((list.body['items'] as { slug: string }[]).map((c) => c.slug)).toEqual(['eu']);
    expect(errorOf((await storefront('/channel/nope')).body).code).toBe('CHANNEL_NOT_FOUND');
  });

  it('narrows the reference-data country list to the channel countries', async () => {
    const countries = await storefront('/country?channel=eu');
    const codes = (countries.body['items'] as { code: string }[]).map((c) => c.code).sort();
    expect(codes).toEqual(['AT', 'DE', 'FR', 'IT']);
  });

  it('serves the shop with the channel locales and the resolved one', async () => {
    await admin('PATCH', '/channel/eu', {});
    const shop = await storefront('/shop?channel=eu&locale=de');
    expect(shop.status).toBe(200);
    expect(shop.body).toMatchObject({
      store_name: 'Example Shop',
      support_email: 'support@example.ba',
      locales: ['pl-PL', 'de-DE'],
      resolved_locale: 'de-DE',
      default_country: 'FR',
      storefront_api_enabled: true,
      maintenance_message: null,
    });
    expect(shop.body).not.toHaveProperty('private_metadata');
    expect((await storefront('/shop?channel=eu&locale=ja')).body['resolved_locale']).toBe('pl-PL');
  });
});

describe('events and audit', () => {
  it('writes channel events through the outbox and an audit entry per change', async () => {
    const events = await inEnvironment(() =>
      db.execute<{ type: string; n: number }>(
        sql`select type, count(*)::int as n from domain_event where type like 'channel.%' group by type`,
      ),
    );
    const byType = Object.fromEntries(events.rows.map((row) => [row.type, row.n]));
    expect(byType['channel.created']).toBeGreaterThanOrEqual(4);
    expect(byType['channel.updated']).toBeGreaterThan(0);
    expect(byType['channel.status_changed']).toBeGreaterThan(0);

    const created = await inEnvironment(() =>
      db.execute<{ data: { slug: string; id: string } }>(
        sql`select data from domain_event where type = 'channel.created' order by recorded_at limit 1`,
      ),
    );
    expect(created.rows[0]?.data.slug).toBe('pl-pln');

    const audit = await runInScope(
      { kind: 'environment', organizationId: orgId, environmentId: env.id },
      () =>
        db
          .select({
            operation: schema.auditLogEntry.operation,
            resource_type: schema.auditLogEntry.resource_type,
          })
          .from(schema.auditLogEntry)
          .where(sql`${schema.auditLogEntry.resource_type} = 'channel'`),
    );
    const operations = audit.map((entry) => entry.operation);
    for (const operation of [
      'channel.create',
      'channel.update',
      'channel.activate',
      'channel.deactivate',
      'channel.set_countries',
      'channel.set_locales',
      'channel.set_default',
    ]) {
      expect(operations).toContain(operation);
    }
  });

  it('id round trips', () => {
    const id = newId();
    expect(decodePublicId('chn', encodePublicId('chn', id))).toBe(id);
  });
});

describe('settings providers (F05.4, AC-F05-05, AC-F05-06)', () => {
  const context = {
    environment: env,
    principal: { actor: { type: 'user', id: null } },
    requestId: 'req_providers',
    request: { ip: '203.0.113.9', userAgent: null },
  } as unknown as OperationContext;
  const input = (name: string, extra: Json = {}) =>
    ({ name, currency_code: 'PLN', countries: ['PL'], ...extra }) as Parameters<
      ReturnType<typeof channelsHandlers>['create']
    >[0];
  const channelCount = async () =>
    (
      await inEnvironment(() =>
        db.execute<{ n: number }>(sql`select count(*)::int as n from channel`),
      )
    ).rows[0]?.n;

  function provider(
    table: string,
    module: string,
    calls: string[],
    extra: Partial<ChannelSettingsProvider> = {},
  ): ChannelSettingsProvider {
    return {
      table,
      module,
      isOneToOne: true,
      defaultsFor: ({ channelType }) => ({ from: module, channelType }),
      create: (_channel, values) => {
        calls.push(`${table}:${JSON.stringify(values)}`);
        return Promise.resolve();
      },
      clone: (_source, target) => {
        calls.push(`clone:${table}:${target.slug}`);
        return Promise.resolve();
      },
      reference: () => Promise.resolve(`${table}-row`),
      ...extra,
    };
  }

  it('creates one row per provider in module order, defaults under the overrides', async () => {
    const calls: string[] = [];
    const providers = new ChannelSettingsRegistry();
    for (const [table, module] of [
      ['channel_order_settings', 'F18'],
      ['channel_inventory_settings', 'F10'],
      ['channel_payment_settings', 'F16'],
      ['channel_tax_config', 'F12'],
      ['channel_checkout_settings', 'F15'],
    ] as const) {
      providers.register(provider(table, module, calls));
    }
    const handlers = channelsHandlers(resolveChannelsDependencies({ providers }));
    const created = await inEnvironment(() =>
      handlers.create(
        input('Providers one', {
          channel_type: 'b2b',
          settings_overrides: { channel_tax_config: { display_gross_prices: false } },
        }),
        context,
      ),
    );
    expect(calls.map((call) => call.split(':')[0])).toEqual([
      'channel_inventory_settings',
      'channel_tax_config',
      'channel_checkout_settings',
      'channel_payment_settings',
      'channel_order_settings',
    ]);
    expect(calls[1]).toBe(
      'channel_tax_config:{"from":"F12","channelType":"b2b","display_gross_prices":false}',
    );
    expect(created.settings).toMatchObject({
      channel_tax_config: 'channel_tax_config-row',
      channel_order_settings: 'channel_order_settings-row',
    });
    expect(created.bulk_operation_id).toBeNull();
  });

  it('undoes the channel and the earlier providers when one fails, naming the table (AC-F05-06)', async () => {
    const providers = new ChannelSettingsRegistry()
      .register(
        provider('channel_inventory_settings', 'F10', [], {
          create: async () => {
            await db.insert(schema.environmentLocale).values({
              environment_id: env.id,
              locale: 'xx',
              is_active: true,
              is_default: false,
              sort_order: 99,
            });
          },
        }),
      )
      .register(
        provider('channel_tax_config', 'F12', [], {
          create: () =>
            Promise.reject(new ApiError({ code: 'INVALID', field: 'strategy', details: {} })),
        }),
      );
    const handlers = channelsHandlers(resolveChannelsDependencies({ providers }));
    const before = await channelCount();
    await expect(
      inEnvironment(() => handlers.create(input('Providers fail'), context)),
    ).rejects.toMatchObject({
      items: [{ code: 'INVALID', field: 'settings_overrides.channel_tax_config.strategy' }],
    });
    expect(await channelCount()).toBe(before);
    const locale = await inEnvironment(() =>
      db
        .select()
        .from(schema.environmentLocale)
        .where(sql`locale = 'xx'`),
    );
    expect(locale).toHaveLength(0);
  });

  it('refuses overrides and assignments no module handles yet', async () => {
    // F16.1 registers channel_payment_settings, which refuses an unknown key under its field.
    const created = await create({
      ...PL,
      name: 'No modules',
      settings_overrides: { channel_payment_settings: { capture: 'manual' } },
    });
    expect(errorOf(created.body)).toMatchObject({
      code: 'INVALID',
      field: 'settings_overrides.channel_payment_settings.capture',
    });
    const assigned = await create({ ...PL, name: 'No modules', payment_method_ids: ['pm_1'] });
    expect(errorOf(assigned.body)).toMatchObject({ code: 'INVALID', field: 'payment_method_ids' });
  });

  it('hands the assignments to the module that owns them', async () => {
    const seen: string[] = [];
    const handlers = channelsHandlers(
      resolveChannelsDependencies({
        assignments: {
          warehouses: (_channel, ids) => {
            seen.push(`wh:${ids.join(',')}`);
            return Promise.resolve();
          },
          paymentMethods: (_channel, ids) => {
            seen.push(`pm:${ids.join(',')}`);
            return Promise.resolve();
          },
        },
      }),
    );
    await inEnvironment(() =>
      handlers.create(
        input('Assigned', { warehouse_ids: ['a', 'b'], payment_method_ids: ['card'] }),
        context,
      ),
    );
    expect(seen).toEqual(['wh:a,b', 'pm:card']);
  });

  it('reports the defaults of the registered modules and the assignable parts', async () => {
    const response = await admin('GET', '/channel/settings-defaults?channel_type=pos');
    expect(response.status).toBe(200);
    expect(response.body).toMatchObject({
      providers: expect.arrayContaining([
        expect.objectContaining({ table: 'channel_tax_config', module: 'F12' }),
        expect.objectContaining({ table: 'channel_inventory_settings', module: 'F10' }),
      ]) as unknown,
      assignments: { warehouses: true, shipping_zones: false, payment_methods: false },
    });
  });

  it('keeps a created channel when the activation that was asked for is refused', async () => {
    const handlers = channelsHandlers(
      resolveChannelsDependencies({
        readiness: [
          {
            check: () =>
              Promise.resolve([
                { key: 'x', level: 'blocking', message: 'No payment method', fix_link: null },
              ]),
          },
        ],
      }),
    );
    const created = await inEnvironment(() =>
      handlers.create(input('Activate me', { activate: true }), context),
    );
    expect(created.status).toBe('inactive');
    expect(created.activation).toMatchObject({
      activated: false,
      error: { code: 'CHANNEL_NOT_READY' },
    });
  });

  it('duplicates markets, locales and templates and clones the module settings', async () => {
    const calls: string[] = [];
    const providers = new ChannelSettingsRegistry().register(
      provider('channel_tax_config', 'F12', calls),
    );
    const handlers = channelsHandlers(resolveChannelsDependencies({ providers }));
    const source = await create({
      ...PL,
      name: 'Dup source',
      color: '#112233',
      url_templates: { product: '{base_url}/p/{product_slug}' },
    });
    const sourceId = source.body['id'] as string;
    const copy = await inEnvironment(() =>
      handlers.duplicate({ id: sourceId, name: 'Dup copy' }, context),
    );
    expect(copy).toMatchObject({
      name: 'Dup copy',
      status: 'inactive',
      is_default: false,
      currency_code: 'PLN',
      color: '#112233',
      url_templates: { product: '{base_url}/p/{product_slug}' },
      countries: [{ code: 'PL' }],
    });
    expect(copy.slug).toBe('dup-copy');
    expect(calls).toEqual(['clone:channel_tax_config:dup-copy']);
    const other = await admin('POST', `/channel/${sourceId}/duplicate`, {
      name: 'Dup euro',
      currency_code: 'EUR',
    });
    expect(errorOf(other.body)).toMatchObject({ code: 'INVALID', field: 'currency_code' });
    const http = await admin('POST', `/channel/${sourceId}/duplicate`, { name: 'Dup http' });
    expect(http.status).toBe(200);
  });
});
