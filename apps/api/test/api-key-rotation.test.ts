import { db, schema, sql } from '@commerce/db';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { OutboxApiKeyEvents } from '../src/api-keys/ports.js';
import { apiKeySweeper } from '../src/api-keys/sweeper.js';
import { startCatalogApp, type CatalogApp, type Json } from './support/catalog-app.js';

/** F04.3: rotation with overlap, expiry sweeper, warnings, events (AC-F04-03). */

let app: CatalogApp;
let admin: string;
const warnings: { stage: number; name: string }[] = [];
let skew = 0;
const sweeper = () =>
  apiKeySweeper({
    events: new OutboxApiKeyEvents(),
    notifier: {
      expiring: (n) => {
        warnings.push({ stage: n.stage, name: n.name });
        return Promise.resolve();
      },
    },
    now: () => new Date(Date.now() + skew),
  });

const call = (m: 'GET' | 'POST' | 'PATCH', url: string, body?: Json, token = admin) =>
  app.call(token, m, url, body);

async function restricted(name: string, extra: Json = {}) {
  const r = await call('POST', '/api-key', {
    kind: 'restricted',
    name,
    permissions: ['api_keys:read'],
    ...extra,
  });
  expect(r.status, JSON.stringify(r.body)).toBe(201);
  return r.body as { id: string; secret: string };
}
const row = (id: string) =>
  app.inEnvironment(async () => {
    const [r] = await db
      .select()
      .from(schema.apiKey)
      .where(sql`id = ${require_uuid(id)}`);
    return r as typeof schema.apiKey.$inferSelect;
  });
import { decodePublicId } from '@commerce/contracts';
const require_uuid = (id: string) => decodePublicId('key', id) as string;
const eventTypes = async () =>
  (await app.inEnvironment(() => db.select().from(schema.domainEvent))).map((e) => e.type);

beforeAll(async () => {
  app = await startCatalogApp({ slug: 'key-rotation' });
  admin = await app.seedKey(['api_keys:read', 'api_keys:write', 'api_keys:revoke']);
}, 120_000);
afterAll(async () => {
  await app.stop();
});

describe('rotation (AC-F04-03)', () => {
  it('keeps both keys working during the overlap, then revokes the old one', async () => {
    const key = await restricted('rot one');
    const r = await call('POST', `/api-key/${key.id}/rotate`, { overlap: 'PT24H' });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    const body = r.body as {
      new_key: { id: string; name: string; secret: string };
      old_key: { status: string };
    };
    expect(body.old_key.status).toBe('rolling_expiry');
    expect(body.new_key.name).toBe('rot one');
    expect((await call('GET', '/api-key', undefined, key.secret)).status).toBe(200);
    expect((await call('GET', '/api-key', undefined, body.new_key.secret)).status).toBe(200);
    // A rolling key cannot be rotated again.
    expect((await call('POST', `/api-key/${key.id}/rotate`, {})).status).toBe(409);

    await app.inEnvironment(() =>
      db
        .update(schema.apiKey)
        .set({ overlap_ends_at: new Date(Date.now() - 1000) })
        .where(sql`id = ${require_uuid(key.id)}`),
    );
    const refused = await call('GET', '/api-key', undefined, key.secret);
    expect(refused.status).toBe(401);
    expect(JSON.stringify(refused.body)).toContain('token_revoked');
    expect((await sweeper().tick()).revoked).toBeGreaterThanOrEqual(1);
    const old = await row(key.id);
    expect(old.status).toBe('revoked');
    expect(old.revoke_reason).toBe('rotation');
    expect(await eventTypes()).toEqual(
      expect.arrayContaining(['api_key.rotated', 'api_key.revoked']),
    );
  });

  it('overlap 0 revokes the old key at once', async () => {
    const key = await restricted('rot zero');
    const r = await call('POST', `/api-key/${key.id}/rotate`, { overlap: '0' });
    expect((r.body as { old_key: { status: string } }).old_key.status).toBe('revoked');
    expect((await call('GET', '/api-key', undefined, key.secret)).status).toBe(401);
  });

  it('refuses an unknown overlap and a revoked key', async () => {
    const key = await restricted('rot bad');
    expect((await call('POST', `/api-key/${key.id}/rotate`, { overlap: 'PT2H' })).status).toBe(422);
    await call('POST', `/api-key/${key.id}/revoke`, {});
    expect((await call('POST', `/api-key/${key.id}/rotate`, {})).status).toBe(409);
  });
});

describe('expiry sweeper', () => {
  it('expires keys past expires_at and emits api_key.expired', async () => {
    const key = await restricted('exp now');
    await app.inEnvironment(() =>
      db
        .update(schema.apiKey)
        .set({ expires_at: new Date(Date.now() - 1000) })
        .where(sql`id = ${require_uuid(key.id)}`),
    );
    expect((await sweeper().tick()).expired).toBeGreaterThanOrEqual(1);
    expect((await row(key.id)).status).toBe('expired');
    expect(await eventTypes()).toContain('api_key.expired');
  });

  it('warns once at 14 days and once at 1 day', async () => {
    const key = await restricted('exp warn');
    const end = Date.now() + 13 * 86_400_000;
    await app.inEnvironment(() =>
      db
        .update(schema.apiKey)
        .set({ expires_at: new Date(end) })
        .where(sql`id = ${require_uuid(key.id)}`),
    );
    warnings.length = 0;
    await sweeper().tick();
    await sweeper().tick();
    expect(warnings.filter((w) => w.name === 'exp warn')).toEqual([
      { stage: 14, name: 'exp warn' },
    ]);
    skew = 12.5 * 86_400_000;
    await sweeper().tick();
    await sweeper().tick();
    expect(warnings.filter((w) => w.name === 'exp warn').map((w) => w.stage)).toEqual([14, 1]);
    expect(await eventTypes()).toContain('api_key.expiring');
    skew = 0;
  });
});
