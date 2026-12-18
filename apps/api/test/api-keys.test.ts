import 'reflect-metadata';
import { encodePublicId, registry, type ErrorBody } from '@commerce/contracts';
import { closeDatabase, configureDatabase, db, newId, runInScope, schema, sql } from '@commerce/db';
import { startTestDatabase, type TestDatabase } from '@commerce/db/testing';
import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { createApp } from '../src/app.js';
import { DEVELOPMENT_API_KEY_PEPPER } from '../src/config.js';
import { OperationHandlers } from '../src/gateway/handlers.js';
import type { EnvironmentResolver } from '../src/gateway/ports.js';
import { generateToken, hashToken, type EnvironmentKeyKind } from '../src/api-keys/token.js';

const orgId = newId();
const envA = {
  id: newId(),
  organizationId: orgId,
  storeId: newId(),
  kind: 'production' as const,
  status: 'active' as const,
};
const envB = { ...envA, id: newId() };
const HOSTS: Record<string, typeof envA> = {
  'a.eu.example.test': envA,
  'b.eu.example.test': envB,
};
const environments: EnvironmentResolver = {
  byHost: (host) => Promise.resolve(HOSTS[host] ?? null),
  byId: (id) => Promise.resolve(Object.values(HOSTS).find((env) => env.id === id) ?? null),
};

// A storefront operation to exercise publishable keys; the platform has none yet.
const probe = registry.define({
  name: 'probe.ping',
  surface: 'storefront',
  kind: 'get',
  title: 'Probe',
  summary: 'Answers.',
  input: z.object({ id: z.string() }),
  output: z.object({ id: z.string() }),
  permissions: [],
});

let database: TestDatabase;
let app: NestFastifyApplication;

type Seed = {
  kind: EnvironmentKeyKind;
  environment?: typeof envA;
  permissions?: string[];
  ipAllowlist?: string[];
  allowedOrigins?: string[];
  status?: 'active' | 'revoked' | 'expired' | 'rolling_expiry';
  expiresAt?: Date;
  overlapEndsAt?: Date;
};

/** Inserts a key the way F04.2's create does and returns the token a client would hold. */
async function seedKey(seed: Seed): Promise<{ token: string; id: string }> {
  const environment = seed.environment ?? envA;
  const generated = generateToken(seed.kind, 'live');
  const id = newId();
  const publishable = seed.kind === 'publishable';
  await runInScope({ kind: 'organization', organizationId: orgId }, () =>
    db.insert(schema.apiKey).values({
      id,
      organization_id: orgId,
      store_id: environment.storeId,
      environment_id: environment.id,
      kind: seed.kind,
      mode: 'live',
      name: `seed ${id}`,
      token_prefix: generated.prefix as 'sk_live_',
      token_hint: generated.hint,
      secret_hash: publishable ? null : hashToken(generated.token, DEVELOPMENT_API_KEY_PEPPER),
      hash_key_id: publishable ? null : 'v1',
      publishable_token: publishable ? generated.token : null,
      permissions: seed.permissions ?? null,
      channel_ids: publishable ? [newId()] : null,
      ip_allowlist: seed.ipAllowlist ?? null,
      allowed_origins: seed.allowedOrigins ?? null,
      status: seed.status ?? 'active',
      expires_at: seed.expiresAt ?? null,
      overlap_ends_at: seed.overlapEndsAt ?? null,
    }),
  );
  return { token: generated.token, id };
}

type KeyView = { id: string; name: string; ip_allowlist: string[] | null };
/** What the tests read of a response: a key, a page of keys, or (cast) an error envelope. */
type Body = Record<string, unknown> & {
  items: KeyView[];
  page_info: { has_next_page: boolean; end_cursor: string | null };
};

type Call = {
  token?: string;
  host?: string;
  ip?: string;
  origin?: string;
  method?: 'GET' | 'POST' | 'PATCH';
  url?: string;
  body?: Record<string, unknown>;
  headers?: Record<string, string>;
};

async function call(options: Call) {
  const response = await app.inject({
    method: options.method ?? 'GET',
    url: options.url ?? '/admin/api/api-key',
    remoteAddress: options.ip ?? '203.0.113.9',
    headers: {
      host: options.host ?? 'a.eu.example.test',
      ...(options.token ? { authorization: `Bearer ${options.token}` } : {}),
      ...(options.origin ? { origin: options.origin } : {}),
      ...options.headers,
    },
    ...(options.body ? { payload: options.body } : {}),
  });
  return { status: response.statusCode, body: response.json<Body>() };
}

function errorOf(body: Body): ErrorBody['errors'][number] {
  return (body as unknown as ErrorBody).errors[0] as ErrorBody['errors'][number];
}

beforeAll(async () => {
  database = await startTestDatabase();
  configureDatabase({
    appUrl: database.appUrl,
    platformUrl: database.platformUrl,
    applicationName: 'api-keys-test',
  });
  app = await createApp({ logLevel: 'silent', platformDomain: 'example.test' }, { environments });
  app.get(OperationHandlers).implement(probe, (input) => Promise.resolve({ id: input.id }));
  await app.init();
  await app.getHttpAdapter().getInstance().ready();
});

afterAll(async () => {
  await app.close().catch(() => undefined);
  await closeDatabase().catch(() => undefined);
  await database.stop();
});

describe('AC-F04-01 secret key lifecycle', () => {
  it('returns the token once and stores only the HMAC hash', async () => {
    const admin = await seedKey({ kind: 'secret' });
    const created = await call({
      token: admin.token,
      method: 'POST',
      body: { kind: 'secret', name: 'Backend' },
    });
    expect(created.status).toBe(201);
    const token = created.body['secret'] as string;
    expect(token).toMatch(/^sk_live_[A-Za-z0-9_-]{43}$/);
    expect(created.body['token_hint']).toBe(token.slice(-4));
    expect(created.body['token']).toBeNull();

    const got = await call({
      token: admin.token,
      url: `/admin/api/api-key/${String(created.body['id'])}`,
    });
    expect(got.status).toBe(200);
    expect(got.body['secret']).toBeUndefined();
    expect(JSON.stringify(got.body)).not.toContain(token);
    expect(got.body['token_prefix']).toBe('sk_live_');

    const stored = await runInScope({ kind: 'organization', organizationId: orgId }, () =>
      db.execute<{ secret_hash: Buffer; text: string }>(
        sql`select secret_hash, api_key::text as text from api_key where name = 'Backend'`,
      ),
    );
    const row = stored.rows[0];
    expect(row?.secret_hash.equals(hashToken(token, DEVELOPMENT_API_KEY_PEPPER))).toBe(true);
    expect(row?.text).not.toContain(token);

    // The new key works.
    const used = await call({ token });
    expect(used.status).toBe(200);
  });

  it('lists, updates with optimistic locking and revokes', async () => {
    const admin = await seedKey({ kind: 'secret' });
    const created = await call({
      token: admin.token,
      method: 'POST',
      body: { kind: 'restricted', name: 'Reader', permissions: ['api_keys:read'] },
    });
    expect(created.status).toBe(201);
    const url = `/admin/api/api-key/${String(created.body['id'])}`;

    const list = await call({ token: admin.token, url: '/admin/api/api-key?kind=restricted' });
    expect(list.status).toBe(200);
    expect(list.body.items.map((key) => key.name)).toContain('Reader');

    const stale = await call({
      token: admin.token,
      method: 'PATCH',
      url,
      body: { name: 'Reader 2', expected_version: 7 },
    });
    expect(stale.status).toBe(409);
    expect(errorOf(stale.body).code).toBe('CONFLICT');

    const updated = await call({
      token: admin.token,
      method: 'PATCH',
      url,
      body: { name: 'Reader 2', expected_version: 1 },
    });
    expect(updated.status).toBe(200);
    expect(updated.body['name']).toBe('Reader 2');
    expect(updated.body['version']).toBe(2);

    const revoked = await call({
      token: admin.token,
      method: 'POST',
      url: `${url}/revoke`,
      body: {},
    });
    expect(revoked.status).toBe(200);
    expect(revoked.body['status']).toBe('revoked');
    expect(revoked.body['revoke_reason']).toBe('manual');

    const changeRevoked = await call({
      token: admin.token,
      method: 'PATCH',
      url,
      body: { name: 'Nope' },
    });
    expect(errorOf(changeRevoked.body).code).toBe('STATE_TRANSITION');
  });

  it('pages through keys and shows the allowlist as an array', async () => {
    const admin = await seedKey({ kind: 'secret' });
    for (const name of ['Page A', 'Page B', 'Page C']) {
      const made = await call({
        token: admin.token,
        method: 'POST',
        body: {
          kind: 'restricted',
          name,
          permissions: ['api_keys:read'],
          ip_allowlist: ['203.0.113.0/24'],
        },
      });
      expect(made.status).toBe(201);
    }
    const sort = encodeURIComponent(JSON.stringify([{ field: 'name' }]));
    const search = 'Page';
    const first = await call({
      token: admin.token,
      url: `/admin/api/api-key?first=2&sort=${sort}&search=${search}`,
    });
    expect(first.body.items.map((key) => key.name)).toEqual(['Page A', 'Page B']);
    expect(first.body.items[0]?.ip_allowlist).toEqual(['203.0.113.0/24']);
    expect(first.body.page_info.has_next_page).toBe(true);
    const cursor = encodeURIComponent(first.body.page_info.end_cursor as string);
    const second = await call({
      token: admin.token,
      url: `/admin/api/api-key?first=2&sort=${sort}&search=${search}&after=${cursor}`,
    });
    expect(second.body.items.map((key) => key.name)).toEqual(['Page C']);
    expect(second.body.page_info.has_next_page).toBe(false);
  });

  it('keeps the server bucket rate of a server key and refuses it on a publishable key (BR-F04-10b)', async () => {
    const admin = await seedKey({ kind: 'secret' });
    const created = await call({
      token: admin.token,
      method: 'POST',
      body: {
        kind: 'restricted',
        name: 'Shop server',
        permissions: ['api_keys:read'],
        server_rate_per_second: 50,
      },
    });
    expect(created.status).toBe(201);
    expect(created.body['server_rate_per_second']).toBe(50);
    const url = `/admin/api/api-key/${String(created.body['id'])}`;
    const cleared = await call({
      token: admin.token,
      method: 'PATCH',
      url,
      body: { server_rate_per_second: null },
    });
    expect(cleared.status).toBe(200);
    expect(cleared.body['server_rate_per_second']).toBeNull();

    const publishable = await call({
      token: admin.token,
      method: 'POST',
      body: { kind: 'publishable', name: 'Browser', server_rate_per_second: 50 },
    });
    expect(publishable.status).toBe(422);
    expect(errorOf(publishable.body).field).toBe('server_rate_per_second');
  });

  it('rejects a duplicate name among active keys', async () => {
    const admin = await seedKey({ kind: 'secret' });
    const body = { kind: 'secret' as const, name: 'Twice' };
    expect((await call({ token: admin.token, method: 'POST', body })).status).toBe(201);
    const again = await call({ token: admin.token, method: 'POST', body });
    expect(again.status).toBe(409);
    expect(errorOf(again.body).code).toBe('UNIQUE');
  });
});

describe('AC-F04-02 no privilege escalation', () => {
  it('refuses a restricted key with permissions the creator lacks', async () => {
    const creator = await seedKey({
      kind: 'restricted',
      permissions: ['api_keys:write', 'api_keys:read'],
    });
    const denied = await call({
      token: creator.token,
      method: 'POST',
      body: { kind: 'restricted', name: 'Escalate', permissions: ['api_keys:revoke'] },
    });
    expect(denied.status).toBe(403);
    expect(errorOf(denied.body).code).toBe('PERMISSION_DENIED');
    expect(errorOf(denied.body).details).toMatchObject({
      missing_permissions: ['api_keys:revoke'],
    });
  });

  it('refuses a secret key unless the creator holds every environment permission', async () => {
    const creator = await seedKey({ kind: 'restricted', permissions: ['api_keys:write'] });
    const denied = await call({
      token: creator.token,
      method: 'POST',
      body: { kind: 'secret', name: 'Admin' },
    });
    expect(denied.status).toBe(403);
    expect(errorOf(denied.body).details?.['missing_permissions']).toContain('api_keys:read');
  });
});

describe('AC-F04-04 IP allowlist', () => {
  it('allows addresses inside the CIDR and refuses others', async () => {
    const key = await seedKey({
      kind: 'restricted',
      permissions: ['api_keys:read'],
      ipAllowlist: ['203.0.113.0/24'],
    });
    expect((await call({ token: key.token, ip: '203.0.113.50' })).status).toBe(200);
    const outside = await call({ token: key.token, ip: '198.51.100.7' });
    expect(outside.status).toBe(403);
    expect(errorOf(outside.body).code).toBe('IP_NOT_ALLOWED');
  });
});

describe('AC-F04-05 publishable keys', () => {
  it('enforces allowed origins on the storefront and never serves the Admin API', async () => {
    const key = await seedKey({ kind: 'publishable', allowedOrigins: ['https://shop.example.pl'] });
    const url = '/storefront/api/probe/x';
    const ok = await call({ token: key.token, url, origin: 'https://shop.example.pl' });
    expect(ok.status).toBe(200);
    const evil = await call({ token: key.token, url, origin: 'https://evil.example' });
    expect(evil.status).toBe(403);
    expect(errorOf(evil.body).code).toBe('ORIGIN_NOT_ALLOWED');

    const admin = await call({ token: key.token, origin: 'https://shop.example.pl' });
    expect(admin.status).toBe(403);
    expect(errorOf(admin.body).code).toBe('PERMISSION_DENIED');
    expect(errorOf(admin.body).details).toMatchObject({ reason: 'publishable_key_admin_call' });
  });

  it('is found by the X-Publishable-Key header', async () => {
    const key = await seedKey({ kind: 'publishable' });
    const response = await call({
      url: '/storefront/api/probe/y',
      headers: { 'x-publishable-key': key.token },
    });
    expect(response.status).toBe(200);
  });
});

describe('credential checks', () => {
  it('answers each failure with its reason', async () => {
    const reasonOf = async (options: Call) =>
      errorOf((await call(options)).body).details?.['reason'];
    expect(await reasonOf({})).toBe('missing');
    expect(await reasonOf({ token: 'not-a-token' })).toBe('malformed_token');
    expect(await reasonOf({ token: generateToken('secret', 'live').token })).toBe('invalid_token');

    const revoked = await seedKey({ kind: 'secret', status: 'revoked' });
    expect(await reasonOf({ token: revoked.token })).toBe('token_revoked');
    const expired = await seedKey({ kind: 'secret', expiresAt: new Date(Date.now() - 1000) });
    expect(await reasonOf({ token: expired.token })).toBe('token_expired');
    const lapsed = await seedKey({
      kind: 'secret',
      status: 'rolling_expiry',
      overlapEndsAt: new Date(Date.now() - 1000),
    });
    expect(await reasonOf({ token: lapsed.token })).toBe('token_revoked');
    const overlapping = await seedKey({
      kind: 'secret',
      status: 'rolling_expiry',
      overlapEndsAt: new Date(Date.now() + 3_600_000),
    });
    expect((await call({ token: overlapping.token })).status).toBe(200);
  });

  it('does not accept a key in another environment', async () => {
    const other = await seedKey({ kind: 'secret', environment: envB });
    const response = await call({ token: other.token, host: 'a.eu.example.test' });
    expect(response.status).toBe(401);
    expect(errorOf(response.body).details).toMatchObject({ reason: 'invalid_token' });
    expect((await call({ token: other.token, host: 'b.eu.example.test' })).status).toBe(200);
  });

  it('refuses a secret key sent from a browser origin (BR-F04-11)', async () => {
    const key = await seedKey({ kind: 'secret' });
    const response = await call({ token: key.token, origin: 'https://shop.example.pl' });
    expect(response.status).toBe(403);
    expect(errorOf(response.body).code).toBe('ORIGIN_NOT_ALLOWED');
  });

  it('writes last_used at most once per minute, off the request path (BR-F04-09)', async () => {
    const key = await seedKey({ kind: 'secret' });
    await call({ token: key.token, ip: '203.0.113.10' });
    const lastUsed = async () =>
      runInScope({ kind: 'organization', organizationId: orgId }, async () => {
        const result = await db.execute<{ last_used_at: Date | null; last_used_ip: string | null }>(
          sql`select last_used_at, host(last_used_ip) as last_used_ip from api_key where id = ${key.id}`,
        );
        return result.rows[0];
      });
    await expect.poll(async () => (await lastUsed())?.last_used_at).not.toBeNull();
    const first = await lastUsed();
    expect(first?.last_used_ip).toBe('203.0.113.10');
    await call({ token: key.token, ip: '203.0.113.11' });
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(new Date(String((await lastUsed())?.last_used_at)).getTime()).toBe(
      new Date(String(first?.last_used_at)).getTime(),
    );
  });

  it('lists only the keys of the environment', async () => {
    const reader = await seedKey({ kind: 'secret', environment: envB });
    const response = await call({ token: reader.token, host: 'b.eu.example.test' });
    expect(response.status).toBe(200);
    const ids = response.body.items.map((key) => key.id);
    expect(ids).toContain(encodePublicId('key', reader.id));
    const mine = await runInScope({ kind: 'organization', organizationId: orgId }, () =>
      db.execute<{ id: string }>(
        sql`select id from api_key where environment_id = ${envA.id} limit 1`,
      ),
    );
    expect(ids).not.toContain(encodePublicId('key', mine.rows[0]?.id ?? ''));
  });
});
