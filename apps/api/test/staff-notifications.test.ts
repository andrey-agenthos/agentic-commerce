import 'reflect-metadata';
import { closeDatabase, configureDatabase, db, newId, runInScope, schema, sql } from '@commerce/db';
import { startTestDatabase, type TestDatabase } from '@commerce/db/testing';
import { ensureEventPartitions, seedEventTypes } from '@commerce/events';
import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { generateToken, hashToken, type EnvironmentKeyKind } from '../src/api-keys/token.js';
import { NoopAuditWriter } from '../src/audit/ports.js';
import { staffNotificationsHandlers } from '../src/staff-notifications/staff-notifications.handlers.js';
import { NoStaffAlertSender } from '../src/staff-notifications/ports.js';
import { encodePublicId } from '@commerce/contracts';
import { createApp } from '../src/app.js';
import type { OperationContext } from '../src/gateway/handlers.js';
import { DbEnvironmentLocales } from '../src/channels/db-ports.js';
import { DEVELOPMENT_API_KEY_PEPPER } from '../src/config.js';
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
  method: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE',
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
const admin = (method: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE', url: string, body?: Json) =>
  call(writer, method, `/admin/api${url}`, body);
const errorOf = (body: Json) =>
  (body['errors'] as { code: string; field?: string; details?: Json }[])[0] as {
    code: string;
    field?: string;
    details?: Json;
  };

const inEnvironment = <T>(fn: () => Promise<T>) =>
  runInScope({ kind: 'environment', organizationId: orgId, environmentId: env.id }, fn);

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
  writer = await seedKey('restricted', [
    'settings:read',
    'settings:write',
    'channels:read',
    'channels:write',
  ]);
  reader = await seedKey('restricted', ['settings:read']);
});

afterAll(async () => {
  await app.close().catch(() => undefined);
  await closeDatabase().catch(() => undefined);
  await database.stop();
});

const handlers = staffNotificationsHandlers({
  audit: new NoopAuditWriter(),
  sender: new NoStaffAlertSender(),
});
const ctx = (userId: string, permissions: string[]) =>
  ({
    environment: env,
    principal: { actor: { type: 'user', id: userId }, permissions: new Set(permissions) },
    requestId: 'req_snp',
    request: { ip: '203.0.113.9', userAgent: null },
  }) as unknown as OperationContext;

let alice: string;
let bob: string;
const seedUser = async (email: string): Promise<string> => {
  const id = newId();
  await runInScope({ kind: 'platform' }, () =>
    db.insert(schema.userAccount).values({ id, email, status: 'active' }),
  );
  return id;
};
const failure = async (run: () => Promise<unknown>) =>
  run().then(
    () => null,
    (error: unknown) => (error as { items: { code: string; field?: string }[] }).items[0],
  );

describe('staff notification preferences (F05.13)', () => {
  it('lists the catalog with the caller permissions', async () => {
    alice = await seedUser('alice@example.com');
    bob = await seedUser('bob@example.com');
    const types = await inEnvironment(() => handlers.types({}, ctx(alice, ['orders:read'])));
    const orderNew = types.items.find((item) => item.key === 'order.new');
    expect(orderNew).toMatchObject({
      required_permission: 'orders:read',
      user_has_permission: true,
    });
    expect(types.items.find((item) => item.key === 'stock.low')?.user_has_permission).toBe(false);
    expect(types.items.find((item) => item.key === 'export.ready')?.user_has_permission).toBe(true);
  });

  it('shows catalog defaults until something is changed', async () => {
    const list = await inEnvironment(() => handlers.list({}, ctx(alice, [])));
    expect(list.user_id).toBe(encodePublicId('usr', alice));
    const first = list.items.find((item) => item.alert_type === 'order.new');
    expect(first).toMatchObject({ in_app: true, email: false, is_default: true, updated_at: null });
    expect(list.items.every((item) => item.is_default)).toBe(true);
  });

  it('stores changes and validates them', async () => {
    const run = ctx(alice, []);
    const saved = await inEnvironment(() =>
      handlers.update(
        {
          items: [
            {
              alert_type: 'order.new',
              email: true,
              delivery: 'daily_digest',
              config: { min_total: '100.00', only_first_order: true },
              muted_until: '2030-01-01T00:00:00.000Z',
            },
          ],
        },
        run,
      ),
    );
    expect(saved.items.find((item) => item.alert_type === 'order.new')).toMatchObject({
      email: true,
      in_app: true,
      delivery: 'daily_digest',
      is_default: false,
      config: { min_total: '100.00', only_first_order: true },
      muted_until: '2030-01-01T00:00:00.000Z',
    });
    expect(saved.items.filter((item) => !item.is_default)).toHaveLength(1);

    const bad = (item: Record<string, unknown>) =>
      failure(() =>
        inEnvironment(() =>
          handlers.update({ items: [{ alert_type: 'order.new', ...item }] } as never, run),
        ),
      );
    expect(await bad({ slack: true })).toMatchObject({
      code: 'REQUIRED',
      field: 'items.0.slack_target',
    });
    expect(await bad({ config: { nope: 1 } })).toMatchObject({
      code: 'INVALID',
      field: 'items.0.config.nope',
    });
    expect(await bad({ config: { min_total: 'abc' } })).toMatchObject({ code: 'INVALID' });
    expect(await bad({ channel_ids: [encodePublicId('chn', newId())] })).toMatchObject({
      code: 'INVALID_REFERENCE',
    });
    expect(
      await failure(() =>
        inEnvironment(() =>
          handlers.update({ items: [{ alert_type: 'nope', in_app: true }] }, run),
        ),
      ),
    ).toMatchObject({ code: 'INVALID', field: 'items.0.alert_type' });
  });

  it('takes a Slack target and keeps it', async () => {
    const run = ctx(alice, []);
    const saved = await inEnvironment(() =>
      handlers.update(
        {
          items: [
            {
              alert_type: 'payment.dispute_opened',
              slack: true,
              slack_target: { connection_id: 'con_1', channel: '#ops-alerts' },
            },
          ],
        },
        run,
      ),
    );
    expect(saved.items.find((item) => item.alert_type === 'payment.dispute_opened')).toMatchObject({
      slack: true,
      slack_target: { connection_id: 'con_1', channel: '#ops-alerts' },
    });
    const sample = await inEnvironment(() =>
      handlers.test({ alert_type: 'payment.dispute_opened', delivery: 'slack' }, run),
    );
    // No inbox or mailer exists before F25, so nothing is sent and the test says so.
    expect(sample).toEqual({ sent: false });
    expect(
      await failure(() =>
        inEnvironment(() => handlers.test({ alert_type: 'order.new', delivery: 'slack' }, run)),
      ),
    ).toMatchObject({ code: 'REQUIRED' });
  });

  it('lets only settings managers read or reset another person', async () => {
    const other = encodePublicId('usr', alice);
    expect(
      await failure(() =>
        inEnvironment(() => handlers.list({ user_id: other }, ctx(bob, ['dashboard:read']))),
      ),
    ).toMatchObject({ code: 'PERMISSION_DENIED' });
    const seen = await inEnvironment(() =>
      handlers.list({ user_id: other }, ctx(bob, ['settings:write'])),
    );
    expect(seen.items.filter((item) => !item.is_default).length).toBeGreaterThan(0);
    expect(
      await failure(() => inEnvironment(() => handlers.reset({ user_id: other }, ctx(bob, [])))),
    ).toMatchObject({ code: 'PERMISSION_DENIED' });
    // bob's own list is untouched by alice's changes.
    const mine = await inEnvironment(() => handlers.list({}, ctx(bob, [])));
    expect(mine.items.every((item) => item.is_default)).toBe(true);
  });

  it('resets some or all alert types', async () => {
    const run = ctx(alice, []);
    const some = await inEnvironment(() => handlers.reset({ alert_types: ['order.new'] }, run));
    expect(some.items.find((item) => item.alert_type === 'order.new')?.is_default).toBe(true);
    expect(
      some.items.find((item) => item.alert_type === 'payment.dispute_opened')?.is_default,
    ).toBe(false);
    const all = await inEnvironment(() => handlers.reset({}, run));
    expect(all.items.every((item) => item.is_default)).toBe(true);
  });

  it('needs a staff user, not a key', async () => {
    const keyContext = {
      ...ctx(alice, []),
      principal: { actor: { type: 'api_key', id: newId() }, permissions: new Set<string>() },
    } as unknown as OperationContext;
    expect(await failure(() => inEnvironment(() => handlers.list({}, keyContext)))).toMatchObject({
      code: 'PERMISSION_DENIED',
    });
  });
});
