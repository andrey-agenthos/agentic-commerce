import { decodePublicId, encodePublicId, type EventEnvelope } from '@commerce/contracts';
import { db, newId, runInScope, schema, sql } from '@commerce/db';
import {
  BatchingCachePurger,
  cachePurgeEventTypes,
  purgeTagsFor,
  RecordingCachePurger,
} from '@commerce/events';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { generateToken } from '../src/api-keys/token.js';
import { startCatalogApp, uniqueName, type CatalogApp, type Json } from './support/catalog-app.js';

/**
 * F04.15: Storefront API conventions, CORS and caching. Developer settings (traffic switch, cache
 * settings), channel resolution (AC-F04-06), origins of publishable keys (AC-F04-05), cache
 * headers and the purge mapping (AC-F04-40), and the manual purge.
 */

let app: CatalogApp;
let admin: string;
let pk: string;
let pkOrigin: string;
let pl: { uuid: string; id: string };
let product: { id: string; variant: string };
const purger = new RecordingCachePurger();

const ORIGIN = 'https://shop.example.com';

type Reply = {
  status: number;
  headers: Record<string, string | string[] | number | undefined>;
  body: Json;
};

async function request(
  method: 'GET' | 'POST' | 'PATCH' | 'OPTIONS',
  url: string,
  headers: Record<string, string> = {},
  payload?: Json,
): Promise<Reply> {
  const response = await app.app.inject({
    method,
    url,
    remoteAddress: '203.0.113.9',
    headers: { host: '127.0.0.1', ...headers },
    ...(payload ? { payload } : {}),
  });
  const text = response.body;
  return {
    status: response.statusCode,
    headers: response.headers,
    body: text === '' ? {} : (JSON.parse(text) as Json),
  };
}

const store = (url: string, headers: Record<string, string> = {}, token = pk) =>
  request('GET', `/storefront/api${url}`, { authorization: `Bearer ${token}`, ...headers });
const adminCall = (method: 'GET' | 'POST' | 'PATCH', url: string, body?: Json) =>
  request(method, `/admin/api${url}`, { authorization: `Bearer ${admin}` }, body);
const firstError = (reply: Reply) =>
  (reply.body['errors'] as { code: string; field?: string; details?: Json }[])[0];

async function publishable(allowedOrigins: string[] = []): Promise<string> {
  const generated = generateToken('publishable', 'live');
  await runInScope({ kind: 'organization', organizationId: app.orgId }, () =>
    db.insert(schema.apiKey).values({
      id: newId(),
      organization_id: app.orgId,
      store_id: app.env.storeId,
      environment_id: app.env.id,
      kind: 'publishable',
      mode: 'live',
      name: `storefront-${generated.hint}`,
      token_prefix: generated.prefix as 'pk_live_',
      token_hint: generated.hint,
      secret_hash: null,
      hash_key_id: null,
      publishable_token: generated.token,
      permissions: null,
      allowed_origins: allowedOrigins,
      status: 'active',
    }),
  );
  return generated.token;
}

beforeAll(async () => {
  app = await startCatalogApp({ slug: 'storefront-conventions', cachePurger: purger });
  pl = await app.seedChannel('PL', 'PLN');
  await app.inEnvironment(async () => {
    await db
      .update(schema.channel)
      .set({ status: 'active' })
      .where(sql`${schema.channel.id} = ${pl.uuid}`);
    await db
      .insert(schema.channelLocale)
      .values({ environment_id: app.env.id, channel_id: pl.uuid, locale: 'en' })
      .onConflictDoNothing();
  });
  admin = await app.seedKey([
    'developer_settings:read',
    'developer_settings:write',
    'categories:read',
    'categories:write',
    'products:read',
    'products:write',
    'products:publish',
    'product_types:read',
    'product_types:write',
    'attributes:read',
    'attributes:write',
  ]);
  pk = await publishable();
  pkOrigin = await publishable([ORIGIN]);
  const type = await adminCall('POST', '/product-type', {
    name: uniqueName('Type'),
    has_variants: true,
  });
  const category = await adminCall('POST', '/category', { name: uniqueName('Shirts') });
  const made = await adminCall('POST', '/product', {
    product_type: type.body['id'] as string,
    name: 'Cached Tee',
    status: 'active',
    primary_category: category.body['id'] as string,
    channel_listings: [
      {
        channel: pl.id,
        is_published: true,
        published_at: new Date(Date.now() - 300_000).toISOString(),
        available_for_purchase_at: new Date(Date.now() - 60_000).toISOString(),
      },
    ],
    variants: [
      {
        sku: `SC-${String(Math.random()).slice(2, 10)}`,
        channel_listings: [{ channel: pl.id, price: '10.00' }],
      },
    ],
  });
  expect(made.status, JSON.stringify(made.body)).toBe(201);
  product = {
    id: made.body['id'] as string,
    variant: ((made.body['variants'] as Json[])[0] as Json)['id'] as string,
  };
}, 120_000);

afterAll(async () => {
  await app.stop();
});

describe('developer settings', () => {
  it('reads the defaults, updates with an event and an audit entry', async () => {
    const initial = await adminCall('GET', '/developer-settings');
    expect(initial.status).toBe(200);
    expect(initial.body).toMatchObject({
      storefront_traffic_enabled: true,
      storefront_cache_enabled: true,
      storefront_cache_ttl_seconds: 300,
      request_log_sample_rate: 0.01,
      version: 0,
    });
    const updated = await adminCall('PATCH', '/developer-settings', {
      storefront_cache_swr_seconds: 30,
      developer_contact_emails: ['dev@example.com'],
    });
    expect(updated.status, JSON.stringify(updated.body)).toBe(200);
    expect(updated.body).toMatchObject({ storefront_cache_swr_seconds: 30, version: 1 });
    const events = await app.eventsOf('developer_settings.updated');
    expect(events).toHaveLength(1);
    expect(events[0]?.changes).toMatchObject({ storefront_cache_swr_seconds: [60, 30] });
    const audit = await app.inEnvironment(() =>
      db.execute(sql`select 1 from audit_log_entry where operation = 'developer_settings.update'`),
    );
    expect(audit.rows.length).toBe(1);
    // A stale version conflicts.
    const stale = await adminCall('PATCH', '/developer-settings', {
      expected_version: 99,
      mcp_enabled: false,
    });
    expect(stale.status).toBe(409);
  });

  it('caps the debug window and keeps plain-HTTP webhooks out of production', async () => {
    const far = new Date(Date.now() + 25 * 3600_000).toISOString();
    const debug = await adminCall('PATCH', '/developer-settings', { request_log_debug_until: far });
    expect(debug.status).toBe(422);
    expect(firstError(debug)).toMatchObject({
      field: 'request_log_debug_until',
      details: { reason: 'above_maximum' },
    });
    const http = await adminCall('PATCH', '/developer-settings', { webhook_allow_http: true });
    expect(firstError(http)).toMatchObject({ details: { reason: 'not_allowed_in_production' } });
  });

  it('turns Storefront traffic off and on', async () => {
    expect(
      (await adminCall('PATCH', '/developer-settings', { storefront_traffic_enabled: false }))
        .status,
    ).toBe(200);
    const refused = await store(`/product/${product.id}`);
    expect(refused.status).toBe(503);
    expect(firstError(refused)?.code).toBe('STOREFRONT_TRAFFIC_DISABLED');
    await adminCall('PATCH', '/developer-settings', { storefront_traffic_enabled: true });
    expect((await store(`/product/${product.id}`)).status).toBe(200);
  });
});

describe('channel resolution (BR-F04-46)', () => {
  it('takes the only active channel, the X-Channel header, and refuses when it is ambiguous (AC-F04-06)', async () => {
    const only = await store(`/product/${product.id}`);
    expect(only.status, JSON.stringify(only.body)).toBe(200);
    expect(only.headers['x-channel']).toBe(pl.id);
    expect(only.headers['x-currency']).toBe('PLN');
    expect(only.headers['content-language']).toBe('en');
    const viaHeader = await store(`/product/${product.id}`, { 'x-channel': 'pl' });
    expect(viaHeader.status).toBe(200);

    const second = await app.seedChannel('CZ', 'CZK');
    await app.inEnvironment(() =>
      db
        .update(schema.channel)
        .set({ status: 'active' })
        .where(sql`${schema.channel.id} = ${second.uuid}`),
    );
    try {
      const ambiguous = await store(`/product/${product.id}`);
      expect(ambiguous.status).toBe(400);
      expect(firstError(ambiguous)).toMatchObject({ code: 'CHANNEL_REQUIRED' });
      expect((await store(`/product/${product.id}`, { 'x-channel': pl.id })).status).toBe(200);
      const unsupported = await store(`/product/${product.id}`, {
        'x-channel': pl.id,
        'x-locale': 'fr',
      });
      expect(firstError(unsupported)).toMatchObject({
        code: 'LOCALE_NOT_SUPPORTED',
        field: 'X-Locale',
      });
    } finally {
      await app.inEnvironment(() =>
        db
          .update(schema.channel)
          .set({ status: 'inactive' })
          .where(sql`${schema.channel.id} = ${second.uuid}`),
      );
    }
  });
});

describe('CORS (8.17)', () => {
  it('answers a preflight without a key', async () => {
    const preflight = await request('OPTIONS', `/storefront/api/product/${product.id}`, {
      origin: 'https://anywhere.example',
      'access-control-request-method': 'GET',
    });
    expect(preflight.status).toBe(204);
    expect(preflight.headers['access-control-allow-origin']).toBe('https://anywhere.example');
    expect(String(preflight.headers['access-control-allow-headers'])).toContain(
      'X-Publishable-Key',
    );
    expect(preflight.headers['access-control-max-age']).toBe('600');
  });

  it('allows a listed origin and refuses another one (AC-F04-05)', async () => {
    const allowed = await store(`/product/${product.id}`, { origin: ORIGIN }, pkOrigin);
    expect(allowed.status).toBe(200);
    expect(allowed.headers['access-control-allow-origin']).toBe(ORIGIN);
    expect(allowed.headers['access-control-allow-credentials']).toBeUndefined();
    const other = await store(
      `/product/${product.id}`,
      { origin: 'https://evil.example' },
      pkOrigin,
    );
    expect(other.status).toBe(403);
    expect(firstError(other)?.code).toBe('ORIGIN_NOT_ALLOWED');
    // A publishable key never reaches the Admin API.
    const asAdmin = await request('GET', '/admin/api/developer-settings', {
      authorization: `Bearer ${pk}`,
    });
    expect([401, 403]).toContain(asAdmin.status);
  });
});

describe('caching (8.16)', () => {
  it('tags a cacheable read, honours If-None-Match and keeps customer reads private', async () => {
    const first = await store(`/product/${product.id}`);
    expect(String(first.headers['cache-control'])).toMatch(
      /^public, max-age=0, s-maxage=\d+, stale-while-revalidate=30, stale-if-error=86400$/,
    );
    expect(String(first.headers['vary'])).toContain('X-Channel');
    const etag = String(first.headers['etag']);
    const again = await store(`/product/${product.id}`, { 'if-none-match': etag });
    expect(again.status).toBe(304);

    // F14.3 validates `X-Customer-Token` before the handler runs: an unknown token is refused and
    // never tagged for the shared cache. (A valid shopper read is private: `hasCustomerToken` in
    // storefrontCacheHeaders.)
    const customer = await store(`/product/${product.id}`, { 'x-customer-token': 'ct_x' });
    expect(customer.status).toBe(401);
    expect(customer.headers['surrogate-key']).toBeUndefined();

    await adminCall('PATCH', '/developer-settings', { storefront_cache_enabled: false });
    const off = await store(`/product/${product.id}`);
    expect(off.headers['cache-control']).toBe('private, no-store');
    await adminCall('PATCH', '/developer-settings', { storefront_cache_enabled: true });
  });

  it('purges the tags a price change touches (AC-F04-40)', async () => {
    const detail = await store(`/product/${product.id}`);
    const list = await store('/product');
    expect(list.status, JSON.stringify(list.body)).toBe(200);
    const served = new Set([
      ...String(detail.headers['surrogate-key']).split(' '),
      ...String(list.headers['surrogate-key']).split(' '),
    ]);
    const envelope: EventEnvelope = {
      id: 'evt_1',
      type: 'variant.price_changed',
      schema_version: 1,
      occurred_at: new Date().toISOString(),
      organization_id: app.orgId,
      environment_id: app.env.id,
      actor: { type: 'user', id: null },
      subject: { type: 'product_variant', id: decodePublicId('var', product.variant) as string },
      sequence: 1,
      subject_sequence: 1,
      channel_id: pl.uuid,
      data: { variant_id: product.variant, product_id: product.id, channel_id: pl.id },
      changes: null,
      correlation_id: null,
      causation_id: null,
      is_test: false,
    };
    const tags = purgeTagsFor(envelope);
    expect(tags).toEqual(
      expect.arrayContaining([product.variant, product.id, `list:product:${pl.id}`]),
    );
    // Every tag but the umbrella list tag names something a cached response carries.
    for (const tag of tags) expect(served.has(tag), tag).toBe(true);
  });

  it('purges the products of a product type when its attributes change (B1A.11)', async () => {
    const detail = await store(`/product/${product.id}`);
    const served = String(detail.headers['surrogate-key']).split(' ');
    const typeTag = served.find((tag) => tag.startsWith('pty_'));
    expect(typeTag, served.join(' ')).toBeDefined();
    const envelope: EventEnvelope = {
      id: 'evt_2',
      type: 'product_type.attributes_changed',
      schema_version: 1,
      occurred_at: new Date().toISOString(),
      organization_id: app.orgId,
      environment_id: app.env.id,
      actor: { type: 'user', id: null },
      subject: { type: 'product_type', id: decodePublicId('pty', typeTag as string) as string },
      sequence: 1,
      subject_sequence: 1,
      channel_id: null,
      data: {},
      changes: null,
      correlation_id: null,
      causation_id: null,
      is_test: false,
    };
    expect(purgeTagsFor(envelope)).toEqual(expect.arrayContaining([typeTag, 'list:product']));
    expect(cachePurgeEventTypes()).toContain('product_type.attributes_changed');
  });

  it('purges by hand, by tags or the whole environment', async () => {
    const byTag = await adminCall('POST', '/storefront-cache/purge', { tags: [product.id] });
    expect(byTag.status, JSON.stringify(byTag.body)).toBe(200);
    const all = await adminCall('POST', '/storefront-cache/purge', { all: true });
    expect(all.body).toMatchObject({ tags_count: 1 });
    await new Promise((resolve) => setTimeout(resolve, 20));
    const tags = purger.tagsOf(app.env.id);
    expect(tags.has(product.id)).toBe(true);
    expect(tags.has(`env:${encodePublicId('env', app.env.id)}`)).toBe(true);
    const neither = await adminCall('POST', '/storefront-cache/purge', {});
    expect(neither.status).toBe(422);
  });

  it('batches purges in calls of at most 100 tags', async () => {
    const target = new RecordingCachePurger();
    const batching = new BatchingCachePurger(target, 10_000);
    const done = batching.purge(
      'e1',
      Array.from({ length: 150 }, (_, i) => `prd_${String(i)}`),
    );
    void batching.purge('e1', ['prd_0', 'list:category']);
    await batching.flush();
    await done;
    expect(target.purges.map((entry) => entry.tags.length)).toEqual([100, 51]);
  });
});
