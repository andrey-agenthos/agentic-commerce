import { db, newId, runInScope, schema, sql } from '@commerce/db';
import { encodePublicId } from '@commerce/contracts';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { DEVELOPMENT_API_KEY_PEPPER } from '../src/config.js';
import { generateUnscopedToken, hashToken } from '../src/api-keys/token.js';
import { startCatalogApp, type CatalogApp, type Json } from './support/catalog-app.js';

/** F04.4: organization keys, `X-Environment`, escalation and rotation. */

let app: CatalogApp;
let admin: string;
let seeded = 0;

const ORG_HOST = 'api.example.test';

async function seedOrgKey(fields: {
  permissions: string[];
  environment_ids?: string[];
  env_permissions?: string[];
}): Promise<{ token: string; id: string }> {
  const generated = generateUnscopedToken('org_secret');
  const id = newId();
  await db_in_org(() =>
    db.insert(schema.apiKey).values({
      id,
      organization_id: app.orgId,
      environment_id: null,
      kind: 'org_secret',
      name: `seed ${String((seeded += 1))}`,
      token_prefix: 'osk_',
      token_hint: generated.hint,
      secret_hash: hashToken(generated.token, DEVELOPMENT_API_KEY_PEPPER),
      hash_key_id: 'v1',
      permissions: fields.permissions,
      environment_ids: fields.environment_ids ?? null,
      env_permissions: fields.env_permissions ?? null,
    }),
  );
  return { token: generated.token, id };
}

const db_in_org = <T>(fn: () => Promise<T>) =>
  runInScope({ kind: 'organization', organizationId: app.orgId }, fn);

async function org(
  token: string,
  method: 'GET' | 'POST' | 'PATCH',
  url: string,
  body?: Json,
  headers: Record<string, string> = {},
) {
  const response = await app.app.inject({
    method,
    url,
    remoteAddress: '203.0.113.9',
    headers: { host: ORG_HOST, authorization: `Bearer ${token}`, ...headers },
    ...(body ? { payload: body } : {}),
  });
  return { status: response.statusCode, body: response.json<Json>() };
}
const orgApi = (token: string, method: 'GET' | 'POST' | 'PATCH', path: string, body?: Json) =>
  org(token, method, `/org/api${path}`, body);

beforeAll(async () => {
  app = await startCatalogApp({ slug: 'org-keys' });
  const key = await seedOrgKey({
    permissions: ['org.api_keys:read', 'org.api_keys:write', 'org.api_keys:delete'],
    environment_ids: [app.env.id],
    env_permissions: ['api_keys:read'],
  });
  admin = key.token;
}, 120_000);
afterAll(async () => {
  await app.stop();
});

describe('organization keys (F04.4)', () => {
  it('creates a key, shows the secret once and never in lists', async () => {
    const created = await orgApi(admin, 'POST', '/api-key', {
      name: 'ci',
      permissions: ['org.api_keys:read'],
    });
    expect(created.status, JSON.stringify(created.body)).toBe(201);
    const key = created.body as { id: string; secret: string; token_prefix: string };
    expect(key.secret).toMatch(/^osk_/);
    expect(key.token_prefix).toBe('osk_');

    const list = await orgApi(admin, 'GET', '/api-key');
    expect(list.status).toBe(200);
    expect(JSON.stringify(list.body)).not.toContain(key.secret);
    const got = await orgApi(admin, 'GET', `/api-key/${key.id}`);
    expect(got.status).toBe(200);
    // The new key works, and only with what it was given.
    expect((await orgApi(key.secret, 'GET', '/api-key')).status).toBe(200);
    expect(
      (
        await orgApi(key.secret, 'POST', '/api-key', {
          name: 'x',
          permissions: ['org.api_keys:read'],
        })
      ).status,
    ).toBe(403);
    // An organization key is not an environment key.
    expect((await app.call(key.secret, 'GET', '/api-key')).status).toBe(403);
  });

  it('refuses permissions the caller does not hold and unknown codes (BR-F04-04)', async () => {
    const more = await orgApi(admin, 'POST', '/api-key', {
      name: 'greedy',
      permissions: ['org.members:write'],
    });
    expect(more.status).toBe(403);
    expect(JSON.stringify(more.body)).toContain('permission_escalation');
    const moreEnv = await orgApi(admin, 'POST', '/api-key', {
      name: 'greedy env',
      permissions: ['org.api_keys:read'],
      environment_ids: [encodePublicId('env', app.env.id)],
      env_permissions: ['api_keys:write'],
    });
    expect(moreEnv.status).toBe(403);
    const unknown = await orgApi(admin, 'POST', '/api-key', {
      name: 'nonsense',
      permissions: ['org.nothing:read'],
    });
    expect(unknown.status).toBe(422);
    const dup = await orgApi(admin, 'POST', '/api-key', {
      name: 'ci',
      permissions: ['org.api_keys:read'],
    });
    expect(dup.status).toBe(409);
  });

  it('acts in an environment only with X-Environment and a grant (BR-F04-48)', async () => {
    const envId = encodePublicId('env', app.env.id);
    const url = '/env/api/api-key';
    const withoutHeader = await org(admin, 'GET', url);
    expect(withoutHeader.status).toBe(400);
    expect(JSON.stringify(withoutHeader.body)).toContain('ENVIRONMENT_REQUIRED');
    const ok = await org(admin, 'GET', url, undefined, { 'x-environment': envId });
    expect(ok.status, JSON.stringify(ok.body)).toBe(200);
    // Held only for reading.
    const write = await org(
      admin,
      'POST',
      url,
      { kind: 'restricted', name: 'nope', permissions: ['api_keys:read'] },
      { 'x-environment': envId },
    );
    expect(write.status).toBe(403);
    // Another organization's or an unknown environment looks like it does not exist.
    const other = await org(admin, 'GET', url, undefined, {
      'x-environment': encodePublicId('env', newId()),
    });
    expect(other.status).toBe(404);
    // A key without environments cannot enter any.
    const bare = await seedOrgKey({ permissions: ['org.api_keys:read'] });
    const denied = await org(bare.token, 'GET', url, undefined, { 'x-environment': envId });
    expect(denied.status).toBe(403);
    // On the environment host the host names it; the key still needs the grant.
    expect((await app.call(admin, 'GET', '/api-key')).status).toBe(200);
    expect((await app.call(bare.token, 'GET', '/api-key')).status).toBe(403);
  });

  it('rotates with an overlap and revokes (AC-F04-03 for organization keys)', async () => {
    const created = (
      await orgApi(admin, 'POST', '/api-key', { name: 'rot', permissions: ['org.api_keys:read'] })
    ).body as { id: string; secret: string };
    const rotated = await orgApi(admin, 'POST', `/api-key/${created.id}/rotate`, {
      overlap: 'PT24H',
    });
    expect(rotated.status, JSON.stringify(rotated.body)).toBe(200);
    const body = rotated.body as {
      new_key: { id: string; secret: string; name: string };
      old_key: { status: string };
    };
    expect(body.old_key.status).toBe('rolling_expiry');
    expect(body.new_key.name).toBe('rot');
    expect((await orgApi(created.secret, 'GET', '/api-key')).status).toBe(200);
    expect((await orgApi(body.new_key.secret, 'GET', '/api-key')).status).toBe(200);

    const revoked = await orgApi(admin, 'POST', `/api-key/${body.new_key.id}/revoke`, {});
    expect(revoked.status).toBe(200);
    const after = await orgApi(body.new_key.secret, 'GET', '/api-key');
    expect(after.status).toBe(401);
    expect(JSON.stringify(after.body)).toContain('token_revoked');

    // Past the overlap the old key stops working by time alone.
    await db_in_org(() =>
      db
        .update(schema.apiKey)
        .set({ overlap_ends_at: new Date(Date.now() - 1000) })
        .where(sql`kind = 'org_secret' and status = 'rolling_expiry'`),
    );
    expect((await orgApi(created.secret, 'GET', '/api-key')).status).toBe(401);
  });

  it('updates the grant and writes an audit trail', async () => {
    const created = (
      await orgApi(admin, 'POST', '/api-key', { name: 'upd', permissions: ['org.api_keys:read'] })
    ).body as { id: string; secret: string };
    const updated = await orgApi(admin, 'PATCH', `/api-key/${created.id}`, {
      name: 'upd 2',
      ip_allowlist: ['203.0.113.0/24'],
    });
    expect(updated.status, JSON.stringify(updated.body)).toBe(200);
    expect((updated.body as { name: string }).name).toBe('upd 2');
    // The caller's address is inside the allowlist; another one is refused.
    expect((await orgApi(created.secret, 'GET', '/api-key')).status).toBe(200);
    await orgApi(admin, 'PATCH', `/api-key/${created.id}`, { ip_allowlist: ['198.51.100.0/24'] });
    const blocked = await orgApi(created.secret, 'GET', '/api-key');
    expect(blocked.status).toBe(403);
    const entries = await db_in_org(() => db.select().from(schema.auditLogEntry));
    expect(entries.map((e) => e.operation)).toEqual(
      expect.arrayContaining(['org_api_key.create', 'org_api_key.update']),
    );
  });
});
