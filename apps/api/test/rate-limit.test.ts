import 'reflect-metadata';
import { ApiError, ErrorBodySchema, createRegistry } from '@commerce/contracts';
import { closeDatabase, configureDatabase, newId } from '@commerce/db';
import { startTestDatabase, type TestDatabase } from '@commerce/db/testing';
import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { RedisContainer, type StartedRedisContainer } from '@testcontainers/redis';
import { Redis } from 'ioredis';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { createApp } from '../src/app.js';
import { OperationHandlers } from '../src/gateway/handlers.js';
import type {
  Authenticator,
  EntitlementReader,
  EnvironmentResolver,
  Principal,
  ResolvedEnvironment,
} from '../src/gateway/ports.js';
import {
  ENTITLEMENT_KEYS,
  MemoryRateLimitStore,
  RedisRateLimitStore,
  STARTER_LIMITS,
  resolveLimits,
} from '../src/gateway/rate-limit.js';

const PLATFORM = 'example.test';
const org = newId();
const prod: ResolvedEnvironment = {
  id: newId(),
  organizationId: org,
  storeId: newId(),
  kind: 'production',
  status: 'active',
};
const staging: ResolvedEnvironment = { ...prod, id: newId(), kind: 'staging' };
const HOSTS: Record<string, ResolvedEnvironment> = {
  'acme-prod.eu.example.test': prod,
  'acme-stg.eu.example.test': staging,
};
const environments: EnvironmentResolver = {
  byHost: (host) => Promise.resolve(HOSTS[host] ?? null),
  byId: (id) => Promise.resolve(Object.values(HOSTS).find((env) => env.id === id) ?? null),
};

function principal(overrides: Partial<Principal> = {}): Principal {
  return {
    actor: { type: 'api_key', id: newId() },
    organizationId: org,
    environmentId: null,
    environmentAccess: 'all',
    permissions: new Set(['widgets:read', 'widgets:write']),
    ...overrides,
  };
}
const PRINCIPALS: Record<string, Principal> = {
  'key-a': principal(),
  'key-b': principal(),
  'key-c': principal(),
  'key-d': principal(),
  dashboard: principal({ actor: { type: 'user', id: newId() }, dashboardSession: true }),
  storefront: principal({ permissions: new Set() }),
  server: principal({ permissions: new Set(), credentialType: 'restricted' }),
  'server-slow': principal({
    permissions: new Set(),
    credentialType: 'restricted',
    serverRatePerSecond: 5,
  }),
};
const authenticator: Authenticator = {
  authenticate: (request) => {
    const found = PRINCIPALS[String(request.headers['authorization']).replace('Bearer ', '')];
    return found
      ? Promise.resolve(found)
      : Promise.reject(new ApiError({ code: 'UNAUTHENTICATED', details: { reason: 'missing' } }));
  },
};

/** The Growth plan of 14.2: 25 requests/s with a burst of 100, cost 500/s with a burst of 5 000. */
const GROWTH: Record<string, number> = {
  [ENTITLEMENT_KEYS.adminRate]: 25,
  [ENTITLEMENT_KEYS.adminBurst]: 100,
  [ENTITLEMENT_KEYS.adminCostRate]: 500,
  [ENTITLEMENT_KEYS.adminCostBurst]: 5_000,
  [ENTITLEMENT_KEYS.storefrontRate]: 250,
  [ENTITLEMENT_KEYS.storefrontCostRate]: 2_500,
  [ENTITLEMENT_KEYS.storefrontIpRate]: 20,
  [ENTITLEMENT_KEYS.storefrontIpBurst]: 60,
};
const growth: EntitlementReader = {
  number: (_org, key) => Promise.resolve(GROWTH[key]),
};

const registry = createRegistry();
const Widget = z.object({ id: z.string() });
const widgetGet = registry.define({
  name: 'widget.get',
  surface: 'admin',
  kind: 'get',
  title: 'Get widget',
  summary: 'Reads one widget.',
  input: z.object({ id: z.string() }),
  output: Widget,
  permissions: ['widgets:read'],
});
const widgetList = registry.define({
  name: 'widget.list',
  surface: 'admin',
  kind: 'list',
  title: 'List widgets',
  summary: 'Lists widgets.',
  input: z.object({
    first: z.coerce.number().int().min(1).max(100).default(20),
    expand: z.array(z.string()).or(z.string()).optional(),
    returned: z.coerce.number().int().min(0).max(100).default(0),
  }),
  output: z.object({ items: z.array(Widget) }),
  permissions: ['widgets:read'],
  cost: {
    relations: {
      parts: { connection: true },
      reviews: { connection: true },
      photos: { connection: true },
    },
  },
});
const widgetCreate = registry.define({
  name: 'widget.create',
  surface: 'admin',
  kind: 'create',
  title: 'Create widget',
  summary: 'Creates a widget.',
  input: z.object({ name: z.string().min(1) }),
  output: Widget,
  permissions: ['widgets:write'],
});
const orgThing = registry.define({
  name: 'org_thing.get',
  surface: 'org',
  kind: 'get',
  title: 'Get org thing',
  summary: 'Organization read.',
  input: z.object({ id: z.string() }),
  output: Widget,
  permissions: ['widgets:read'],
});
const shopView = registry.define({
  name: 'shop.view',
  surface: 'storefront',
  kind: 'get',
  title: 'View shop',
  summary: 'Storefront read.',
  input: z.object({ id: z.string() }),
  output: Widget,
  permissions: [],
});

let database: TestDatabase;
let app: NestFastifyApplication;
let clock = 0;
const store = new MemoryRateLimitStore(() => clock);
let handled = 0;

beforeAll(async () => {
  database = await startTestDatabase();
  configureDatabase({ appUrl: database.appUrl, applicationName: 'rate-limit-test' });
  app = await createApp(
    { logLevel: 'silent', platformDomain: PLATFORM },
    { registry, authenticator, environments, entitlements: growth, rateLimitStore: store },
  );
  const handlers = app.get(OperationHandlers);
  handlers.implement(widgetGet, (input) => {
    handled += 1;
    return Promise.resolve({ id: input.id });
  });
  handlers.implement(widgetList, (input) => {
    handled += 1;
    return Promise.resolve({
      items: Array.from({ length: input.returned }, (_, index) => ({ id: `w${index}` })),
    });
  });
  handlers.implement(widgetCreate, () => {
    handled += 1;
    return Promise.resolve({ id: 'w1' });
  });
  handlers.implement(orgThing, (input) => Promise.resolve({ id: input.id }));
  handlers.implement(shopView, (input) => Promise.resolve({ id: input.id }));
  await app.init();
  await app.getHttpAdapter().getInstance().ready();
});

afterAll(async () => {
  await app.close();
  await closeDatabase();
  await database.stop();
});

async function call(
  url: string,
  token: string,
  host = 'acme-prod.eu.example.test',
  ip?: string,
  extra: Record<string, string> = {},
) {
  return app.inject({
    method: 'GET',
    url,
    headers: { host, authorization: `Bearer ${token}`, ...extra },
    ...(ip ? { remoteAddress: ip } : {}),
  });
}

function rateLimit(headers: Record<string, unknown>): Record<string, { r: number; t: number }> {
  const out: Record<string, { r: number; t: number }> = {};
  for (const part of String(headers['ratelimit']).split(', ')) {
    const [name, r, t] = part.split(';');
    out[name?.replaceAll('"', '') ?? ''] = {
      r: Number(r?.slice(2)),
      t: Number(t?.slice(2)),
    };
  }
  return out;
}

describe('AC-F04-13: request bucket', () => {
  it('lets 100 requests through in one second on Growth and refuses the 101st with Retry-After and RateLimit', async () => {
    clock += 60_000;
    for (let sent = 1; sent <= 100; sent += 1) {
      const response = await call('/admin/api/widget/w1', 'key-a');
      expect(response.statusCode, `request ${sent}`).toBe(200);
    }
    const refused = await call('/admin/api/widget/w1', 'key-a');
    expect(refused.statusCode).toBe(429);
    const body = ErrorBodySchema.parse(refused.json());
    expect(body.errors[0]).toMatchObject({ code: 'RATE_LIMITED', details: { bucket: 'requests' } });
    expect(refused.headers['retry-after']).toBe('1');
    expect(refused.headers['ratelimit-policy']).toBe('"requests";q=100;w=1, "cost";q=5000;w=1');
    expect(rateLimit(refused.headers).requests).toEqual({ r: 0, t: 4 });
    expect(refused.headers['x-request-id']).toMatch(/^req_/);
  });

  it('refills at the plan rate', async () => {
    clock += 40; // 25 per second: one token per 40 ms
    expect((await call('/admin/api/widget/w1', 'key-a')).statusCode).toBe(200);
    expect((await call('/admin/api/widget/w1', 'key-a')).statusCode).toBe(429);
  });

  it('keeps one bucket per credential', async () => {
    expect((await call('/admin/api/widget/w1', 'key-b')).statusCode).toBe(200);
  });

  it('describes the remaining budget on every response', async () => {
    clock += 60_000;
    const response = await call('/admin/api/widget/w1', 'key-c');
    expect(response.headers['ratelimit-policy']).toBe('"requests";q=100;w=1, "cost";q=5000;w=1');
    expect(rateLimit(response.headers)).toEqual({
      requests: { r: 99, t: 1 },
      cost: { r: 4_999, t: 1 },
    });
    expect(response.headers['x-query-cost']).toBe('1');
    expect(response.headers['x-query-cost-estimated']).toBe('1');
  });

  it('does not charge a request that fails validation', async () => {
    clock += 60_000;
    const response = await app.inject({
      method: 'POST',
      url: '/admin/api/widget',
      headers: {
        host: 'acme-prod.eu.example.test',
        authorization: 'Bearer key-d',
        'content-type': 'application/json',
      },
      payload: { name: '' },
    });
    expect(response.statusCode).toBe(422);
    expect(response.headers['ratelimit']).toBeUndefined();
    const next = await call('/admin/api/widget/w1', 'key-d');
    expect(rateLimit(next.headers).requests?.r).toBe(99);
  });
});

describe('AC-F04-14: query cost', () => {
  const heavy = '/admin/api/widget?first=100&expand=parts:100,reviews:100,photos:100';

  it('refuses an estimate above 1 000 before execution and takes no tokens', async () => {
    clock += 60_000;
    const before = handled;
    const refused = await call(heavy, 'key-a');
    expect(refused.statusCode).toBe(400);
    const body = ErrorBodySchema.parse(refused.json());
    // 1 + 10 for the list, 3 x 100 parents x (1 + 10).
    expect(body.errors[0]).toMatchObject({
      code: 'QUERY_COST_EXCEEDED',
      details: { cost: 3_311, max: 1_000 },
    });
    expect(handled).toBe(before);

    // Nothing was charged, not even the request token: the full burst is still there.
    const next = await call('/admin/api/widget/w1', 'key-a');
    expect(rateLimit(next.headers)).toEqual({
      requests: { r: 99, t: 1 },
      cost: { r: 4_999, t: 1 },
    });
  });

  it('charges the estimate up-front and refunds down to the real cost', async () => {
    clock += 60_000;
    // 20 items requested, 2 returned: estimated 1 + 2, actual 1 + 1.
    const response = await call('/admin/api/widget?first=20&returned=2', 'key-b');
    expect(response.statusCode).toBe(200);
    expect(response.headers['x-query-cost-estimated']).toBe('3');
    expect(response.headers['x-query-cost']).toBe('2');
    expect(rateLimit(response.headers).cost?.r).toBe(5_000 - 2);
  });

  it('draws mutations from the same bucket at 10 units', async () => {
    clock += 60_000;
    const response = await app.inject({
      method: 'POST',
      url: '/admin/api/widget',
      headers: {
        host: 'acme-prod.eu.example.test',
        authorization: 'Bearer key-c',
        'content-type': 'application/json',
      },
      payload: { name: 'x' },
    });
    expect(response.statusCode).toBe(201);
    expect(response.headers['x-query-cost']).toBe('10');
    expect(rateLimit(response.headers).cost?.r).toBe(4_990);
  });

  it('answers RATE_LIMITED with bucket "cost" when the cost bucket cannot pay', async () => {
    clock += 60_000;
    // 5 000 units of burst: a request of 911 units five times, then the sixth is refused.
    const costly = '/admin/api/widget?first=100&returned=100&expand=parts,reviews,photos';
    for (let sent = 0; sent < 5; sent += 1) {
      expect((await call(costly, 'key-d')).statusCode).toBe(200);
    }
    const refused = await call(costly, 'key-d');
    expect(refused.statusCode).toBe(429);
    expect(ErrorBodySchema.parse(refused.json()).errors[0]).toMatchObject({
      code: 'RATE_LIMITED',
      details: { bucket: 'cost' },
    });
    expect(Number(refused.headers['retry-after'])).toBeGreaterThanOrEqual(1);
  });
});

describe('other buckets', () => {
  it('gives a dashboard session five times the Admin burst (8.4)', async () => {
    clock += 60_000;
    for (let sent = 0; sent < 500; sent += 1) {
      expect((await call('/admin/api/widget/w1', 'dashboard')).statusCode).toBe(200);
    }
    const refused = await call('/admin/api/widget/w1', 'dashboard');
    expect(refused.statusCode).toBe(429);
    expect(refused.headers['ratelimit-policy']).toBe('"requests";q=500;w=1, "cost";q=25000;w=1');
  });

  it('halves the limits of a non-production environment (14.2)', async () => {
    clock += 60_000;
    const first = await call('/admin/api/widget/w1', 'key-a', 'acme-stg.eu.example.test');
    expect(first.headers['ratelimit-policy']).toBe('"requests";q=50;w=1, "cost";q=2500;w=1');
  });

  it('limits the Org API by request only', async () => {
    const response = await call('/org/api/org-thing/o1', 'key-a', `api.${PLATFORM}`);
    expect(response.statusCode).toBe(200);
    expect(response.headers['ratelimit-policy']).toBe('"requests";q=100;w=1');
    expect(response.headers['x-query-cost']).toBeUndefined();
  });

  it('limits the Storefront per client IP as well as per key', async () => {
    clock += 60_000;
    for (let sent = 0; sent < 60; sent += 1) {
      expect(
        (await call('/storefront/api/shop/s1', 'storefront', undefined, '10.0.0.7')).statusCode,
      ).toBe(200);
    }
    const refused = await call('/storefront/api/shop/s1', 'storefront', undefined, '10.0.0.7');
    expect(refused.statusCode).toBe(429);
    // Another client is untouched.
    expect(
      (await call('/storefront/api/shop/s1', 'storefront', undefined, '10.0.0.8')).statusCode,
    ).toBe(200);
  });
});

describe('BR-F04-10b: server bucket', () => {
  const shop = (token: string, ip: string, extra: Record<string, string> = {}) =>
    call('/storefront/api/shop/s1', token, undefined, ip, extra);

  it("charges a server key's own calls to its server bucket, not to the server's address", async () => {
    clock += 60_000;
    // Growth Storefront plan: 250/s, burst 1 000; the per-IP bucket would stop at 60.
    for (let sent = 0; sent < 200; sent += 1) {
      expect((await shop('server', '10.0.1.1')).statusCode).toBe(200);
    }
    // The server's address keeps its whole per-IP bucket for other callers.
    for (let sent = 0; sent < 60; sent += 1) {
      expect((await shop('storefront', '10.0.1.1')).statusCode).toBe(200);
    }
    expect((await shop('storefront', '10.0.1.1')).statusCode).toBe(429);
  });

  it('charges a call that names a shopper to that shopper', async () => {
    clock += 60_000;
    const shopper = { 'x-shopper-ip': '192.0.2.44' };
    for (let sent = 0; sent < 60; sent += 1) {
      expect((await shop('server', '10.0.1.2', shopper)).statusCode).toBe(200);
    }
    const refused = await shop('server', '10.0.1.2', shopper);
    expect(refused.statusCode).toBe(429);
    expect(
      refused.json<{ errors: { details: { bucket: string } }[] }>().errors[0]?.details.bucket,
    ).toBe('requests');
    // The server's own reads are still served.
    expect((await shop('server', '10.0.1.2')).statusCode).toBe(200);
  });

  it("uses the key's server_rate_per_second with a burst of four times", async () => {
    clock += 60_000;
    for (let sent = 0; sent < 20; sent += 1) {
      expect((await shop('server-slow', '10.0.1.3')).statusCode).toBe(200);
    }
    const refused = await shop('server-slow', '10.0.1.3');
    expect(refused.statusCode).toBe(429);
    expect(rateLimit(refused.headers).requests?.r).toBe(0);
    clock += 1_000;
    expect((await shop('server-slow', '10.0.1.3')).statusCode).toBe(200);
  });

  it('ignores the server bucket for a publishable key', async () => {
    clock += 60_000;
    for (let sent = 0; sent < 60; sent += 1) {
      expect((await shop('storefront', '10.0.1.4')).statusCode).toBe(200);
    }
    expect((await shop('storefront', '10.0.1.4')).statusCode).toBe(429);
  });
});

describe('resolveLimits', () => {
  it('uses the Starter plan when the organization has no entitlements, and never goes below it off production', async () => {
    const none: EntitlementReader = { number: () => Promise.resolve(undefined) };
    const production = await resolveLimits(none, org, 'admin', false);
    expect(production.requests).toEqual(STARTER_LIMITS.adminRequests);
    expect(production.cost).toEqual(STARTER_LIMITS.adminCost);
    const staging = await resolveLimits(none, org, 'admin', true);
    expect(staging.requests).toEqual(STARTER_LIMITS.adminRequests);
  });
});

describe('RedisRateLimitStore', () => {
  let container: StartedRedisContainer;
  let redis: Redis;
  beforeAll(async () => {
    container = await new RedisContainer('redis:7-alpine').start();
    redis = new Redis(container.getConnectionUrl());
  });
  afterAll(async () => {
    await redis.quit();
    await container.stop();
  });

  it('is an atomic token bucket shared by every caller', async () => {
    const shared = new RedisRateLimitStore(redis, 'test:');
    const results = await Promise.all(Array.from({ length: 12 }, () => shared.take('k', 1, 10, 1)));
    expect(results.filter((result) => result.allowed)).toHaveLength(10);
    const denied = results.find((result) => !result.allowed);
    expect(denied).toMatchObject({ remaining: 0, retryAfterSeconds: 1 });
    // A refund gives tokens back, capped at the burst.
    expect((await shared.take('k', 1, 10, -3)).remaining).toBe(3);
    expect((await shared.take('k', 1, 10, -50)).remaining).toBe(10);
    expect(await redis.pttl('test:k')).toBeGreaterThan(0);
  });
});
