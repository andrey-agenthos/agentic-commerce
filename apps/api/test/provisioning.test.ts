import 'reflect-metadata';
import { createAuthRuntime, InMemoryDomainEvents, InMemoryMailer } from '@commerce/auth';
import { decodePublicId, encodePublicId, type SwitchTargets } from '@commerce/contracts';
import { closeDatabase, configureDatabase, db, runInScope, schema, sql } from '@commerce/db';
import { startTestDatabase, type TestDatabase } from '@commerce/db/testing';
import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../src/app.js';
import { DatabaseAuditWriter, verifyChain, type ChainRow } from '../src/audit/index.js';
import {
  DatabaseEnvironmentResolver,
  ProviderRegistry,
  ProvisioningEngine,
  createStore,
  defaultProviders,
  type PlanLimits,
} from '../src/environments/index.js';
import { seedDemoTenant, seedDevUser } from '../src/seed/dev-seed.js';
import { createUser } from './support/org-app.js';

const PLATFORM = 'example.test';
const HOST = `api.${PLATFORM}`;
const ORIGIN = 'https://app.example.test';
const PASSWORD = 'violet-anchor-mosaic-7142';

let database: TestDatabase;
let app: NestFastifyApplication;
let engine: ProvisioningEngine;

beforeAll(async () => {
  database = await startTestDatabase();
  configureDatabase({ appUrl: database.appUrl, platformUrl: database.platformUrl });
  const authRuntime = createAuthRuntime({
    secret: 's'.repeat(40),
    apiBaseUrl: `https://${HOST}`,
    dashboardBaseUrl: ORIGIN,
    secureCookies: false,
    allowedOrigins: [ORIGIN],
    mailer: new InMemoryMailer(),
    events: new InMemoryDomainEvents(),
  });
  app = await createApp({ logLevel: 'silent', platformDomain: PLATFORM }, { authRuntime });
  await app.init();
  await app.getHttpAdapter().getInstance().ready();
  engine = app.get(ProvisioningEngine);
});
afterAll(async () => {
  await app.close();
  await closeDatabase();
  await database.stop();
});

type Session = { cookie: string; csrf: string };

async function signIn(email: string, password: string): Promise<Session> {
  const response = await app.inject({
    method: 'POST',
    url: '/org/api/auth/sign-in-password',
    headers: { host: HOST },
    payload: { email, password },
  });
  expect(response.statusCode).toBe(200);
  const cookies = [response.headers['set-cookie'] ?? []]
    .flat()
    .map((line) => line.split(';')[0] ?? '');
  const { csrf_token: csrf } = response.json<{ csrf_token: string }>();
  return { cookie: cookies.join('; '), csrf };
}

type Json = Record<string, unknown>;

async function call(
  session: Session,
  method: 'GET' | 'POST' | 'PATCH',
  url: string,
  options: { headers?: Record<string, string>; body?: Json } = {},
) {
  const response = await app.inject({
    method,
    url,
    headers: {
      host: HOST,
      cookie: session.cookie,
      ...(method === 'GET' ? {} : { origin: ORIGIN, 'x-csrf-token': session.csrf }),
      ...options.headers,
    },
    ...(options.body && { payload: options.body }),
  });
  return { status: response.statusCode, body: response.json<Json>() };
}

const org = (
  session: Session,
  method: 'GET' | 'POST' | 'PATCH',
  path: string,
  organization: string,
  body?: Json,
) =>
  call(session, method, `/org/api${path}`, {
    headers: { 'x-organization': organization },
    ...(body && { body }),
  });

const admin = (session: Session, path: string, environmentId: string) =>
  call(session, 'GET', `/env/api${path}`, { headers: { 'x-environment': environmentId } });

describe('the dev user reaches the dashboard through the real gateway (F02.13 acceptance)', () => {
  const email = 'dev@example.com';
  let session: Session;
  let targets: SwitchTargets;

  beforeAll(async () => {
    const { userId } = await seedDevUser({ email, password: PASSWORD, fullName: 'Dev Staff' });
    const tenant = await seedDemoTenant(userId);
    expect(tenant.environmentIds).toHaveLength(2);
    // Seeding twice changes nothing.
    expect((await seedDemoTenant(userId)).outcome).toBe('existing');
    session = await signIn(email, PASSWORD);
  });

  it('lists the demo organization, store and both environments as active', async () => {
    const response = await call(session, 'GET', '/org/api/dashboard/switch-targets');
    expect(response.status).toBe(200);
    targets = response.body as unknown as SwitchTargets;
    expect(targets.organizations.map((o) => o.slug)).toEqual(['demo']);
    expect(targets.stores.map((s) => [s.slug, s.id.slice(0, 4)])).toEqual([['webshop', 'str_']]);
    expect(targets.environments.map((e) => [e.type, e.status]).sort()).toEqual([
      ['production', 'active'],
      ['sandbox', 'active'],
    ]);
  });

  it('opens dashboard.context and dashboard.navigation of the production environment', async () => {
    const production = targets.environments.find((e) => e.type === 'production');
    await runInScope(
      {
        kind: 'environment',
        organizationId: decodePublicId('org', targets.organizations[0]?.id ?? '') ?? '',
        environmentId: decodePublicId('env', production?.id ?? '') ?? '',
      },
      async () => {
        await db.insert(schema.channel).values({
          name: 'Web shop',
          slug: 'web-shop',
          code: 'WEB',
          currency_code: 'BAM',
          default_country: 'BA',
          default_locale: 'en',
          status: 'active',
        });
        await db.insert(schema.environmentLocale).values([
          { locale: 'hr', sort_order: 1 },
          { locale: 'sl', is_active: false },
        ]);
      },
    );
    const context = await admin(session, '/dashboard/context', production?.id ?? '');
    expect(context.status).toBe(200);
    expect(context.body).toMatchObject({
      organization: { slug: 'demo', name: 'Demo Trgovina' },
      store: { slug: 'webshop' },
      environment: { type: 'production', status: 'active', banner: null },
      user: { name: 'Dev Staff', timezone: 'Europe/Sarajevo' },
      store_settings: { store_name: 'Demo Store' },
    });
    expect(context.body['permissions']).toContain('dashboard:read');
    expect(context.body['permissions']).toContain('org.stores:write');
    // F05: the channels and content languages every store screen works with.
    const channels = context.body['channels'] as { id: string }[];
    expect(channels).toEqual([
      expect.objectContaining({
        name: 'Web shop',
        slug: 'web-shop',
        code: 'WEB',
        currency: 'BAM',
        status: 'active',
      }),
    ]);
    expect(channels[0]?.id).toMatch(/^chn_/);
    expect(context.body).toMatchObject({ content_locales: ['en', 'hr'], default_locale: 'en' });
    const navigation = await admin(session, '/dashboard/navigation', production?.id ?? '');
    expect(navigation.status).toBe(200);
  });

  it('answers the environment host of a slug, and not for unknown hosts', async () => {
    const resolver = new DatabaseEnvironmentResolver(PLATFORM);
    const sandbox = targets.environments.find((e) => e.type === 'sandbox');
    const env = await resolver.byId(decodePublicId('env', sandbox?.id ?? '') ?? '');
    expect(env).toMatchObject({ kind: 'sandbox', status: 'active' });
    const slug = await runInScope({ kind: 'platform' }, async () => {
      const r = await db.execute<{ slug: string }>(
        sql`select slug from scope_resolution.environment_by_id(${env?.id ?? ''}::uuid)`,
      );
      return r.rows[0]?.slug ?? '';
    });
    expect(slug).toBe('webshop-sandbox');
    expect((await resolver.byHost(`${slug}.eu-central.api.${PLATFORM}`))?.id).toBe(env?.id);
    expect(await resolver.byHost(`${slug}.us-east.api.${PLATFORM}`)).toBeNull();
    expect(await resolver.byHost(`nothing.eu-central.api.${PLATFORM}`)).toBeNull();
    expect(await resolver.byHost('example.com')).toBeNull();
  });

  it('hides the environment from a signed-in stranger', async () => {
    const stranger = await seedDevUser({
      email: 'stranger@example.com',
      password: PASSWORD,
      fullName: 'S',
    });
    expect(stranger.outcome).toBe('created');
    const other = await signIn('stranger@example.com', PASSWORD);
    const production = targets.environments.find((e) => e.type === 'production');
    expect((await admin(other, '/dashboard/context', production?.id ?? '')).status).toBe(404);
    const mine = await call(other, 'GET', '/org/api/dashboard/switch-targets');
    expect(mine.body).toEqual({ organizations: [], stores: [], environments: [] });
  });

  it('shows the stores of the organization to its owner', async () => {
    const stores = await org(session, 'GET', '/store', 'demo');
    expect(stores.status).toBe(200);
    expect(
      (stores.body['items'] as { slug: string; environments: unknown[] }[]).map((s) => [
        s.slug,
        s.environments.length,
      ]),
    ).toEqual([['webshop', 2]]);
    const environments = await org(session, 'GET', '/environment', 'demo');
    expect((environments.body['items'] as unknown[]).length).toBe(2);
  });
});

describe('store.create and environment.create through the gateway', () => {
  let session: Session;
  let organizationId: string;
  let organizationPublicId: string;

  beforeAll(async () => {
    await seedDevUser({ email: 'owner@example.com', password: PASSWORD, fullName: 'Owner' });
    session = await signIn('owner@example.com', PASSWORD);
    const created = await call(session, 'POST', '/org/api/organization', {
      body: { name: 'Acme Co', default_region_code: 'eu-central' },
    });
    expect(created.status).toBe(201);
    organizationPublicId = created.body['id'] as string;
    organizationId = decodePublicId('org', organizationPublicId) ?? '';
  });

  it('creates the store, a production environment and a sandbox, all provisioning', async () => {
    const created = await org(session, 'POST', '/store', organizationPublicId, {
      name: 'Acme Webshop',
    });
    expect(created.status).toBe(201);
    const { store, operation_ids: operations } = created.body as {
      store: {
        slug: string;
        environments: { type: string; status: string; id: string }[];
        production_environment_id: string;
      };
      operation_ids: string[];
    };
    expect(store.slug).toBe('acme-webshop');
    expect(store.environments.map((e) => [e.type, e.status])).toEqual([
      ['production', 'provisioning'],
      ['sandbox', 'provisioning'],
    ]);
    expect(store.production_environment_id).toBe(store.environments[0]?.id);
    expect(operations).toHaveLength(2);

    // A provisioning environment cannot serve the dashboard yet.
    const early = await admin(session, '/dashboard/context', store.environments[0]?.id ?? '');
    expect(early.status).toBe(403);

    expect(await engine.runDue()).toBeGreaterThanOrEqual(2);
    const operation = await org(
      session,
      'GET',
      `/environment-operation/${operations[0] ?? ''}`,
      organizationPublicId,
    );
    expect(operation.body).toMatchObject({
      type: 'provision',
      status: 'succeeded',
      progress_percent: 100,
    });
    const steps = (operation.body['steps'] as { key: string; status: string }[]).map((s) => [
      s.key,
      s.status,
    ]);
    expect(steps).toContainEqual(['seed:F05.store_settings', 'succeeded']);
    expect(steps.every(([, status]) => status === 'succeeded')).toBe(true);

    const environment = await org(
      session,
      'GET',
      `/environment/${store.environments[0]?.id ?? ''}`,
      organizationPublicId,
    );
    expect(environment.body).toMatchObject({
      status: 'active',
      type: 'production',
      region_code: 'eu-central',
      platform_version: '1.0.0',
      is_production: true,
      api_url: `https://acme-webshop-production.eu-central.api.${PLATFORM}`,
    });
    expect(environment.body['provisioned_at']).not.toBeNull();

    // The seed ran in the environment's own scope: the store_settings row exists.
    const envId = decodePublicId('env', store.environments[0]?.id ?? '') ?? '';
    const settings = await runInScope(
      { kind: 'environment', organizationId, environmentId: envId },
      () => db.select().from(schema.storeSettings),
    );
    expect(settings.map((row) => row.store_name)).toEqual(['Acme Webshop']);

    // Now the owner can open it.
    const context = await admin(session, '/dashboard/context', store.environments[0]?.id ?? '');
    expect(context.status).toBe(200);
    expect(context.body['permissions']).toContain('dashboard:read');
  });

  it('records events and a verifiable audit trail in the same transaction', async () => {
    const types = await runInScope({ kind: 'organization', organizationId }, async () => {
      const rows = await db.select().from(schema.organizationEvent);
      return rows.map((row) => row.type);
    });
    for (const type of ['store.created', 'environment.created', 'environment.status_changed']) {
      expect(types).toContain(type);
    }
    const entries = (await runInScope({ kind: 'organization', organizationId }, () =>
      db
        .select()
        .from(schema.auditLogEntry)
        .orderBy(sql`occurred_at asc`),
    )) as unknown as (ChainRow & { operation: string })[];
    const operations = entries.map((entry) => entry.operation);
    expect(operations).toEqual(
      expect.arrayContaining([
        'organization.create',
        'store.create',
        'environment.create',
        'environment.status_changed',
      ]),
    );
    expect(verifyChain(entries)).toEqual({ ok: true });
  });

  it('creates a staging environment, refuses production, a taken name and a bad store', async () => {
    const stores = await org(session, 'GET', '/store', organizationPublicId);
    const store = (stores.body['items'] as { id: string }[])[0];
    const ok = await org(session, 'POST', '/environment', organizationPublicId, {
      store_id: store?.id,
      name: 'Staging',
      type: 'staging',
    });
    expect(ok.status).toBe(201);
    expect(ok.body['environment']).toMatchObject({
      type: 'staging',
      status: 'provisioning',
      auto_upgrade_minor: true,
    });

    const production = await org(session, 'POST', '/environment', organizationPublicId, {
      store_id: store?.id,
      name: 'Another',
      type: 'production',
    });
    expect(production.status).toBe(422);
    const duplicate = await org(session, 'POST', '/environment', organizationPublicId, {
      store_id: store?.id,
      name: 'staging',
      type: 'development',
    });
    expect(duplicate.status).toBe(409);
    const missing = await org(session, 'POST', '/environment', organizationPublicId, {
      store_id: encodePublicId('str', '0194f8a0-0000-7000-8000-000000000001'),
      name: 'Nope',
      type: 'staging',
    });
    expect(missing.status).toBe(404);
    await engine.runDue();
  });

  it('updates a store and freezes its slug once an environment is active', async () => {
    const stores = await org(session, 'GET', '/store', organizationPublicId);
    const store = (stores.body['items'] as { id: string }[])[0];
    const renamed = await org(session, 'PATCH', `/store/${store?.id ?? ''}`, organizationPublicId, {
      name: 'Acme Shop',
      color: '#112233',
    });
    expect(renamed.body).toMatchObject({ name: 'Acme Shop', color: '#112233', version: 2 });
    const slug = await org(session, 'PATCH', `/store/${store?.id ?? ''}`, organizationPublicId, {
      slug: 'acme-new',
    });
    expect(slug.status).toBe(422);
  });

  it('rejects a store without the organization header and duplicate slugs', async () => {
    const missing = await call(session, 'POST', '/org/api/store', { body: { name: 'X Store' } });
    expect(missing.status).toBeGreaterThanOrEqual(400);
    const duplicate = await org(session, 'POST', '/store', organizationPublicId, {
      name: 'Another',
      slug: 'acme-new-2',
      with_sandbox: false,
    });
    expect(duplicate.status).toBe(201);
    const again = await org(session, 'POST', '/store', organizationPublicId, {
      name: 'Another',
      slug: 'acme-new-2',
    });
    expect(again.status).toBe(409);
    await engine.runDue();
  });
});

describe('the provisioning engine', () => {
  const audit = new DatabaseAuditWriter();

  async function newStore(name: string, limits?: PlanLimits) {
    const user = await createUser();
    const organizationId = await runInScope({ kind: 'platform' }, async () => {
      const [row] = await db
        .insert(schema.organization)
        .values({
          name,
          slug: name.toLowerCase().replaceAll(' ', '-'),
          primary_email: `${name.replaceAll(' ', '')}@example.com`,
          default_region_code: 'eu-central',
          home_region_code: 'eu-central',
        })
        .returning({ id: schema.organization.id });
      return row?.id ?? '';
    });
    const created = await runInScope({ kind: 'organization', organizationId }, () =>
      createStore(
        { audit, limits: limits ?? { allows: () => Promise.resolve(true) } },
        {
          organizationId,
          organizationStatus: 'active',
          defaultRegionCode: 'eu-central',
          name,
          withSandbox: false,
        },
        { actor: { type: 'user', id: user.id }, requestId: 'req_test' },
      ),
    );
    return { organizationId, ...created };
  }

  const operationOf = (organizationId: string, id: string) =>
    runInScope({ kind: 'organization', organizationId }, async () => {
      const rows = await db.select().from(schema.environmentOperation);
      return rows.find((row) => row.id === id);
    });

  it('retries a failing step with backoff, then marks the operation and the environment failed', async () => {
    const providers = new ProviderRegistry().register({
      key: 'T.broken',
      module: 'T',
      entityTypes: [],
      scopeGroup: 'never',
      seed: () => Promise.reject(new Error('seed failed')),
    });
    const failing = new ProvisioningEngine({
      providers,
      audit,
      backoffMs: [0, 0, 0],
      onError: () => undefined,
    });
    const { organizationId, operationIds, environments } = await newStore('Broken Co');
    await failing.runDue();
    const operation = await operationOf(organizationId, operationIds[0] ?? '');
    expect(operation).toMatchObject({
      status: 'failed',
      attempts: 3,
      error_code: 'PROVISIONING_FAILED',
      error_message: 'seed failed',
    });
    const environment = await runInScope(
      { kind: 'organization', organizationId },
      async () => (await db.select().from(schema.environment))[0],
    );
    expect(environment).toMatchObject({
      id: environments[0]?.id,
      status: 'failed',
      status_reason: 'provisioning_error',
    });
  });

  it('resumes after a failure without repeating finished steps', async () => {
    let attempts = 0;
    const providers = new ProviderRegistry().register({
      key: 'T.flaky',
      module: 'T',
      entityTypes: [],
      scopeGroup: 'never',
      seed: () => (++attempts === 1 ? Promise.reject(new Error('once')) : Promise.resolve()),
    });
    const flaky = new ProvisioningEngine({
      providers,
      audit,
      backoffMs: [0],
      onError: () => undefined,
    });
    const { organizationId, operationIds } = await newStore('Flaky Co');
    await flaky.runDue();
    const operation = await operationOf(organizationId, operationIds[0] ?? '');
    expect(operation).toMatchObject({ status: 'succeeded', attempts: 2 });
    expect(attempts).toBe(2);
  });

  it('hands an operation to one engine at a time until its lease expires', async () => {
    const { organizationId, operationIds } = await newStore('Lease Co');
    const one = new ProvisioningEngine({ providers: defaultProviders(), audit, owner: 'one' });
    const two = new ProvisioningEngine({ providers: defaultProviders(), audit, owner: 'two' });
    const claimed = await one.claim();
    expect(claimed?.id).toBe(operationIds[0]);
    expect(await two.claim()).toBeNull();
    await runInScope({ kind: 'organization', organizationId }, () =>
      db.execute(
        sql`update environment_operation set lease_expires_at = now() - interval '1 minute'`,
      ),
    );
    expect((await two.claim())?.id).toBe(operationIds[0]);
  });

  it('refuses a store beyond the plan', async () => {
    await expect(
      newStore('Capped Co', { allows: () => Promise.resolve(false) }),
    ).rejects.toMatchObject({
      items: [{ code: 'PLAN_LIMIT_EXCEEDED' }],
    });
  });

  it('orders providers by their dependencies and rejects cycles', () => {
    const provider = (key: string, dependsOn: string[] = []) => ({
      key,
      module: 'T',
      entityTypes: [],
      scopeGroup: 'never' as const,
      dependsOn,
      seed: () => Promise.resolve(),
    });
    const registry = new ProviderRegistry()
      .register(provider('c', ['b']))
      .register(provider('a'))
      .register(provider('b', ['a']));
    expect(registry.toposort().map((p) => p.key)).toEqual(['a', 'b', 'c']);
    const cyclic = new ProviderRegistry()
      .register(provider('x', ['y']))
      .register(provider('y', ['x']));
    expect(() => cyclic.toposort()).toThrow(/cycle/);
    expect(() => new ProviderRegistry().register(provider('z', ['missing'])).toposort()).toThrow(
      /unknown/,
    );
  });
});
