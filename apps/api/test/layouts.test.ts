import 'reflect-metadata';
import { readFileSync } from 'node:fs';
import { decodePublicId, encodePublicId } from '@commerce/contracts';
import { closeDatabase, configureDatabase, db, newId, runInScope, schema, sql } from '@commerce/db';
import { startTestDatabase, type TestDatabase } from '@commerce/db/testing';
import { ensureEventPartitions, seedEventTypes } from '@commerce/events';
import type { AffectedLayout, LayoutUsage } from '@commerce/layouts';
import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { generateToken, hashToken, type EnvironmentKeyKind } from '../src/api-keys/token.js';
import { createApp } from '../src/app.js';
import { NoopAuditWriter } from '../src/audit/ports.js';
import { DEVELOPMENT_API_KEY_PEPPER } from '../src/config.js';
import type { OperationContext } from '../src/gateway/handlers.js';
import type { EnvironmentResolver, ResolvedEnvironment } from '../src/gateway/ports.js';
import { layoutsHandlers } from '../src/layouts/layouts.handlers.js';
import { resolveLayoutsDependencies } from '../src/layouts/layouts.module.js';
import type { LayoutAttentionPort } from '../src/layouts/ports.js';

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

type Json = Record<string, unknown>;
type Definitions = Json & { sections: Json; templates: Json };

const shop = (): Definitions =>
  JSON.parse(
    readFileSync(
      new URL('../../../packages/layouts/fixtures/shop.definitions.json', import.meta.url),
      'utf8',
    ),
  ) as Definitions;

/** The shop set without the `hero` section (its zone now takes a product row). */
function withoutHero(): Definitions {
  const definitions = shop();
  Reflect.deleteProperty(definitions.sections, 'hero');
  const home = definitions.templates['home'] as { zones: Json[] };
  home.zones[0] = { key: 'top', accepts: ['product_row'], max: 1 };
  return definitions;
}

async function seedKey(kind: EnvironmentKeyKind, permissions: string[]): Promise<string> {
  const generated = generateToken(kind, 'live');
  await runInScope({ kind: 'organization', organizationId: orgId }, () =>
    db.insert(schema.apiKey).values({
      id: newId(),
      organization_id: orgId,
      store_id: storeId,
      environment_id: env.id,
      kind,
      mode: 'live',
      name: `seed ${permissions.join(',')}`,
      token_prefix: generated.prefix as 'sk_live_',
      token_hint: generated.hint,
      secret_hash: hashToken(generated.token, DEVELOPMENT_API_KEY_PEPPER),
      hash_key_id: 'v1',
      publishable_token: null,
      permissions,
      status: 'active',
    }),
  );
  return generated.token;
}

async function call(
  token: string,
  method: 'GET' | 'POST' | 'PATCH' | 'DELETE',
  url: string,
  body?: Json,
): Promise<{ status: number; body: Json }> {
  const response = await app.inject({
    method,
    url: `/admin/api${url}`,
    remoteAddress: '203.0.113.9',
    headers: { host: '127.0.0.1', authorization: `Bearer ${token}` },
    ...(body ? { payload: body } : {}),
  });
  return { status: response.statusCode, body: response.json<Json>() };
}
const admin = (method: 'GET' | 'POST' | 'PATCH' | 'DELETE', url: string, body?: Json) =>
  call(writer, method, url, body);
const errorOf = (body: Json) =>
  (body['errors'] as { code: string; field?: string; details?: Json }[])[0] as {
    code: string;
    field?: string;
    details?: Json;
  };

const inEnvironment = <T>(fn: () => Promise<T>) =>
  runInScope({ kind: 'environment', organizationId: orgId, environmentId: env.id }, fn);

const SDK = { sdk_name: '@commerce/storefront-sdk', sdk_version: '1.0.0' };
const push = (clientKey: string, definitions: Json, extra: Json = {}) =>
  admin('POST', '/layout-definition/push', {
    client_key: clientKey,
    definitions,
    ...SDK,
    ...extra,
  });
const versionCount = async (clientKey: string) =>
  (
    await inEnvironment(() =>
      db.execute<{ n: number }>(
        sql`select count(*)::int as n from layout_definition_version v join storefront_client c on c.id = v.storefront_client_id where c.key = ${clientKey}`,
      ),
    )
  ).rows[0]?.n;

beforeAll(async () => {
  database = await startTestDatabase();
  configureDatabase({ appUrl: database.appUrl, platformUrl: database.platformUrl });
  await ensureEventPartitions();
  await seedEventTypes();
  await runInScope({ kind: 'platform' }, () =>
    db.insert(schema.organization).values({
      id: orgId,
      name: 'Org',
      slug: 'layouts-org',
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
  writer = await seedKey('restricted', ['layout_definitions:read', 'layout_definitions:write']);
  reader = await seedKey('restricted', ['layout_definitions:read']);
});

afterAll(async () => {
  await app.close().catch(() => undefined);
  await closeDatabase().catch(() => undefined);
  await database.stop();
});

describe('storefront_client.create, get, list, update', () => {
  it('registers a client and reads it back by id and key', async () => {
    const created = await admin('POST', '/storefront-client', {
      key: 'web',
      name: 'Web storefront',
      preview_url_template: 'https://shop.example.com/api/draft?token={token}&path={path}',
    });
    expect(created.status).toBe(201);
    expect(created.body).toMatchObject({
      key: 'web',
      name: 'Web storefront',
      channel_ids: [],
      active_definition_version: null,
      last_pushed_at: null,
      version: 1,
    });
    expect(decodePublicId('sfc', created.body['id'] as string)).toBeDefined();
    const byKey = await admin('GET', '/storefront-client/web');
    expect(byKey.body['id']).toBe(created.body['id']);
    const byId = await admin('GET', `/storefront-client/${created.body['id'] as string}`);
    expect(byId.body['key']).toBe('web');
    expect(errorOf((await admin('GET', '/storefront-client/nope')).body).code).toBe(
      'STOREFRONT_CLIENT_UNKNOWN',
    );
  });

  it('rejects a duplicate key, a bad preview template and an unknown channel', async () => {
    const duplicate = await admin('POST', '/storefront-client', { key: 'web', name: 'Again' });
    expect(duplicate.status).toBe(409);
    expect(errorOf(duplicate.body)).toMatchObject({ code: 'UNIQUE', field: 'key' });
    const http = await admin('POST', '/storefront-client', {
      key: 'app',
      name: 'App',
      preview_url_template: 'http://shop.example.com/?token={token}&path={path}',
    });
    expect(errorOf(http.body)).toMatchObject({ code: 'INVALID', field: 'preview_url_template' });
    const disguised = await admin('POST', '/storefront-client', {
      key: 'app',
      name: 'App',
      preview_url_template: 'http://localhost.example.com/?token={token}&path={path}',
    });
    expect(disguised.status).toBe(422);
    const missingToken = await admin('POST', '/storefront-client', {
      key: 'app',
      name: 'App',
      preview_url_template: 'https://shop.example.com/?path={path}',
    });
    expect(missingToken.status).toBe(422);
    const channel = await admin('POST', '/storefront-client', {
      key: 'app',
      name: 'App',
      channel_ids: [encodePublicId('chn', newId())],
    });
    expect(errorOf(channel.body)).toMatchObject({
      code: 'INVALID_REFERENCE',
      field: 'channel_ids[0]',
    });
  });

  it('updates with an expected version and lists by key', async () => {
    await admin('POST', '/storefront-client', { key: 'mobile', name: 'Mobile app' });
    const stale = await admin('PATCH', '/storefront-client/mobile', {
      name: 'Mobile',
      expected_version: 9,
    });
    expect(stale.status).toBe(409);
    const updated = await admin('PATCH', '/storefront-client/mobile', {
      name: 'Mobile',
      expected_version: 1,
    });
    expect(updated.body).toMatchObject({ name: 'Mobile', version: 2 });
    const list = await admin('GET', '/storefront-client');
    expect((list.body['items'] as Json[]).map((item) => item['key'])).toEqual(['mobile', 'web']);
  });

  it('needs layout_definitions:write to register', async () => {
    const denied = await call(reader, 'POST', '/storefront-client', { key: 'nope', name: 'Nope' });
    expect(denied.status).toBe(403);
    expect((await call(reader, 'GET', '/storefront-client/web')).status).toBe(200);
  });

  it('stops at ten clients per environment', async () => {
    for (let index = 0; index < 8; index += 1) {
      const made = await admin('POST', '/storefront-client', {
        key: `extra${String(index)}`,
        name: `Extra ${String(index)}`,
        // §5.1: a shop under development has no https.
        preview_url_template: 'http://shop.localhost:3200/api/draft?token={token}&path={path}',
      });
      expect(made.status).toBe(201);
    }
    const over = await admin('POST', '/storefront-client', { key: 'eleventh', name: 'Eleventh' });
    expect(over.status).toBe(402);
    expect(errorOf(over.body).code).toBe('PLAN_LIMIT_EXCEEDED');
  });
});

describe('layout_definition.push (AC-F27-01)', () => {
  it('makes the first push version 1 and the active version', async () => {
    const first = await push('web', shop());
    expect(first.status).toBe(200);
    expect(first.body).toMatchObject({ unchanged: false, dry_run: false });
    expect(first.body['version']).toMatchObject({ number: 1 });
    expect(first.body['report']).toMatchObject({
      from_version: null,
      to_version: 1,
      counts: { breaking: 0, affected_layouts: 0 },
    });
    const client = await admin('GET', '/storefront-client/web');
    expect(client.body['active_definition_version']).toMatchObject({
      number: 1,
      sdk_name: SDK.sdk_name,
      sdk_version: SDK.sdk_version,
    });
    expect(client.body['last_pushed_at']).not.toBeNull();
    expect(client.body['version']).toBe(2);
  });

  it('is idempotent: the same definitions again create no version', async () => {
    const again = await push('web', shop());
    expect(again.body).toMatchObject({ unchanged: true, version: { number: 1 } });
    expect(await versionCount('web')).toBe(1);
  });

  it('stores a changed set as the next version and keeps the old one', async () => {
    const changed = shop();
    (changed['blocks'] as Json)['extra_tile'] = {
      label: { en: 'Extra' },
      fields: { title: { type: 'text', max: 40 } },
    };
    const second = await push('web', changed, {
      source: { git_sha: 'abc123', branch: 'main' },
    });
    expect(second.body['version']).toMatchObject({ number: 2 });
    expect(second.body['report']).toMatchObject({
      from_version: 1,
      to_version: 2,
      counts: { non_breaking: 1, breaking: 0 },
    });
    expect(await versionCount('web')).toBe(2);
  });

  it('returns the report of a dry run without storing anything', async () => {
    const changed = shop();
    (changed['blocks'] as Json)['dry_tile'] = {
      label: { en: 'Dry' },
      fields: { title: { type: 'text', max: 40 } },
    };
    const dry = await push('web', changed, { dry_run: true });
    expect(dry.body).toMatchObject({ version: null, unchanged: false, dry_run: true });
    expect(dry.body['report']).toMatchObject({ from_version: 2, counts: { non_breaking: 2 } });
    expect(await versionCount('web')).toBe(2);
  });

  it('lists and reads the versions', async () => {
    const list = await admin('GET', '/layout-definition?client_key=web');
    const items = list.body['items'] as Json[];
    expect(items.map((item) => item['number'])).toEqual([2, 1]);
    expect(items[0]).toMatchObject({
      client_key: 'web',
      is_active: true,
      source: { git_sha: 'abc123', branch: 'main' },
      applied_with_breaking: false,
    });
    expect(items[1]).toMatchObject({ is_active: false });
    const one = await admin('GET', `/layout-definition/${items[0]?.['id'] as string}`);
    expect(one.status).toBe(200);
    expect((one.body['definitions'] as Json)['format']).toBe(1);
    expect(Object.keys((one.body['definitions'] as Json)['blocks'] as Json)).toContain(
      'extra_tile',
    );
  });

  it('rejects invalid definitions with a path per issue', async () => {
    const broken = shop();
    const zones = (broken.templates['home'] as { zones: { accepts?: string[] }[] }).zones;
    zones[0] = { ...zones[0], accepts: ['no_such_section'] };
    const result = await push('web', broken);
    expect(result.status).toBe(422);
    const error = errorOf(result.body);
    expect(error.code).toBe('LAYOUT_DEFINITIONS_INVALID');
    expect(error.field).toMatch(/^definitions\.templates\.home/);
    expect(await versionCount('web')).toBe(2);
  });

  it('refuses an unknown client and a caller without write permission', async () => {
    const unknown = await push('ghost', shop());
    expect(unknown.status).toBe(404);
    expect(errorOf(unknown.body).code).toBe('STOREFRONT_CLIENT_UNKNOWN');
    const denied = await call(reader, 'POST', '/layout-definition/push', {
      client_key: 'web',
      definitions: shop(),
      ...SDK,
    });
    expect(denied.status).toBe(403);
  });
});

/** Stands in for F27.3: one published home layout that uses the `hero` section. */
class FakeLayouts implements LayoutAttentionPort {
  readonly marked: AffectedLayout[][] = [];
  readonly layoutId = encodePublicId('lay', newId());
  usage(): Promise<LayoutUsage[]> {
    return Promise.resolve([
      {
        layout_id: this.layoutId,
        target: { type: 'home' },
        channel_id: null,
        template_key: 'home',
        documents: [
          {
            state: 'published',
            document: {
              format: 1,
              zones: {
                top: [
                  {
                    id: 'heroAAAAA1',
                    type: 'hero',
                    layout: '1+2',
                    variant: 'light',
                    fields: { heading: 'Winter' },
                    slots: {},
                  },
                ],
              },
            },
          },
        ],
      },
    ]);
  }
  layoutCount(): Promise<number> {
    return Promise.resolve(1);
  }
  channelLayoutCount(): Promise<number> {
    return Promise.resolve(1);
  }
  markAttention(_clientId: string, affected: readonly AffectedLayout[]): Promise<void> {
    this.marked.push([...affected]);
    return Promise.resolve();
  }
}

describe('breaking pushes (AC-F27-02, push part)', () => {
  const layouts = new FakeLayouts();
  const stepUps: string[] = [];
  const handlers = layoutsHandlers(
    resolveLayoutsDependencies({
      audit: new NoopAuditWriter(),
      layouts,
      stepUp: {
        require: (context) => {
          stepUps.push(context.operation);
          return Promise.resolve();
        },
      },
    }),
  );
  const context = (actor: 'user' | 'api_key') =>
    ({
      environment: env,
      operation: 'layout_definition.push',
      principal: { actor: { type: actor, id: null } },
      requestId: 'req_test',
      request: { ip: '203.0.113.9', userAgent: null },
    }) as unknown as OperationContext;
  const input = (extra: Json = {}) => ({
    client_key: 'web',
    definitions: withoutHero(),
    ...SDK,
    ...extra,
  });

  it('rejects removing a section a layout uses, listing that layout', async () => {
    await expect(
      inEnvironment(() => handlers.push(input() as never, context('api_key'))),
    ).rejects.toMatchObject({
      items: [
        {
          code: 'LAYOUT_DEFINITIONS_BREAKING',
          details: {
            report: {
              counts: { affected_layouts: 1 },
              affected: [{ layout_id: layouts.layoutId }],
            },
          },
        },
      ],
    });
    expect(await versionCount('web')).toBe(2);
    expect(layouts.marked).toHaveLength(0);
  });

  it('shows the breaking report on a dry run without throwing', async () => {
    const dry = await inEnvironment(() =>
      handlers.push(input({ dry_run: true }) as never, context('api_key')),
    );
    expect(dry.version).toBeNull();
    expect(dry.report.counts.breaking).toBeGreaterThan(0);
    expect(dry.report.affected[0]?.reasons[0]?.code).toBe('SECTION_TYPE_REMOVED');
  });

  it('applies with allow_breaking, marks the layout and emits attention_changed', async () => {
    const result = await inEnvironment(() =>
      handlers.push(input({ allow_breaking: true }) as never, context('api_key')),
    );
    expect(result.version?.number).toBe(3);
    expect(layouts.marked).toHaveLength(1);
    expect(layouts.marked[0]?.[0]?.layout_id).toBe(layouts.layoutId);
    const stored = await inEnvironment(() =>
      db.execute<{ applied_with_breaking: boolean }>(
        sql`select applied_with_breaking from layout_definition_version where number = 3`,
      ),
    );
    expect(stored.rows[0]?.applied_with_breaking).toBe(true);
    const events = await inEnvironment(() =>
      db.execute<{ type: string; data: { layout_id?: string; state?: string } }>(
        sql`select type, data from domain_event where type in ('storefront_layout.attention_changed', 'layout_definition.pushed') order by recorded_at`,
      ),
    );
    const attention = events.rows.find((row) => row.type === 'storefront_layout.attention_changed');
    expect(attention?.data).toMatchObject({
      layout_id: layouts.layoutId,
      state: 'needs_attention',
    });
    const pushed = events.rows.filter((row) => row.type === 'layout_definition.pushed');
    expect(pushed.at(-1)?.data).toMatchObject({
      client_key: 'web',
      version_number: 3,
      applied_with_breaking: true,
    });
    expect(stepUps).toHaveLength(0);
  });

  it('asks a user session in production for step-up before allow_breaking applies (BR-F27-07)', async () => {
    // Version 3 has no hero; push the shop set back with a different section, breaking for the fake.
    const next = shop();
    const result = await inEnvironment(() =>
      handlers.push(
        { client_key: 'web', definitions: next, ...SDK, allow_breaking: true },
        context('user'),
      ),
    );
    // Restoring `hero` is non-breaking, so no step-up is needed.
    expect(result.version?.number).toBe(4);
    expect(stepUps).toHaveLength(0);
    await inEnvironment(() =>
      handlers.push(input({ allow_breaking: true }) as never, context('user')),
    );
    expect(stepUps).toEqual(['layout_definition.push']);
  });
});

describe('storefront_client.update and delete', () => {
  it('asks to confirm narrowing the channels when layouts use the dropped ones', async () => {
    const layouts = new FakeLayouts();
    const context = {
      environment: env,
      operation: 'storefront_client.update',
      principal: { actor: { type: 'api_key', id: null } },
      requestId: 'req_test',
      request: { ip: '203.0.113.9', userAgent: null },
    } as unknown as OperationContext;
    const first = newId();
    const second = newId();
    const handlers2 = layoutsHandlers(
      resolveLayoutsDependencies({
        audit: new NoopAuditWriter(),
        layouts,
        channels: {
          resolve: (references) =>
            Promise.resolve(
              new Map(
                references.map((reference) => [reference, reference === 'one' ? first : second]),
              ),
            ),
        },
      }),
    );
    await inEnvironment(() =>
      handlers2.update({ id: 'mobile', channel_ids: ['one', 'two'] }, context),
    );
    const narrowed = inEnvironment(() =>
      handlers2.update({ id: 'mobile', channel_ids: ['two'] }, context),
    );
    await expect(narrowed).rejects.toMatchObject({
      items: [{ code: 'CONFIRMATION_REQUIRED', details: { layouts: 1 } }],
    });
    const confirmed = await inEnvironment(() =>
      handlers2.update({ id: 'mobile', channel_ids: ['two'], confirm: true }, context),
    );
    expect(confirmed.channel_ids).toEqual([encodePublicId('chn', second)]);
  });

  it('refuses to delete without confirm and reports the layouts that would go', async () => {
    const refused = await admin('DELETE', '/storefront-client/extra0');
    expect(refused.status).toBe(409);
    expect(errorOf(refused.body)).toMatchObject({
      code: 'CONFIRMATION_REQUIRED',
      details: { layouts: 0 },
    });
  });

  it('deletes with confirm, taking the definition versions along', async () => {
    const before = await versionCount('web');
    expect(before).toBeGreaterThan(0);
    const deleted = await admin('DELETE', '/storefront-client/web', { confirm: true });
    expect(deleted.status).toBe(200);
    expect(deleted.body).toMatchObject({ deleted_layouts: 0 });
    expect((await admin('GET', '/storefront-client/web')).status).toBe(404);
    expect(await versionCount('web')).toBe(0);
  });
});

describe('events and audit', () => {
  it('writes client and push events through the outbox and an audit entry per change', async () => {
    const events = await inEnvironment(() =>
      db.execute<{ type: string; n: number }>(
        sql`select type, count(*)::int as n from domain_event where type like 'storefront_client.%' or type like 'layout_definition.%' group by type`,
      ),
    );
    const byType = Object.fromEntries(events.rows.map((row) => [row.type, row.n]));
    expect(byType['storefront_client.created']).toBeGreaterThanOrEqual(2);
    expect(byType['storefront_client.updated']).toBe(3);
    expect(byType['storefront_client.deleted']).toBe(1);
    expect(byType['layout_definition.pushed']).toBeGreaterThanOrEqual(2);
    const created = await inEnvironment(() =>
      db.execute<{ data: { key: string; id: string } }>(
        sql`select data from domain_event where type = 'storefront_client.created' order by recorded_at limit 1`,
      ),
    );
    expect(created.rows[0]?.data.key).toBe('web');
    expect(decodePublicId('sfc', created.rows[0]?.data.id ?? '')).toBeDefined();

    const audit = await inEnvironment(() =>
      db
        .select({
          operation: schema.auditLogEntry.operation,
          resource_type: schema.auditLogEntry.resource_type,
        })
        .from(schema.auditLogEntry)
        .where(sql`${schema.auditLogEntry.resource_type} = 'storefront_client'`),
    );
    const operations = audit.map((entry) => entry.operation);
    expect(operations).toContain('storefront_client.create');
    expect(operations).toContain('storefront_client.update');
    expect(operations).toContain('layout_definition.push');
    expect(operations).toContain('storefront_client.delete');
  });
});
