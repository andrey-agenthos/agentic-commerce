import 'reflect-metadata';
import {
  ErrorBodySchema,
  createRegistry,
  encodePublicId,
  type ErrorBody,
} from '@commerce/contracts';
import { closeDatabase, configureDatabase, currentScope, db, newId, sql } from '@commerce/db';
import { startTestDatabase, type TestDatabase } from '@commerce/db/testing';
import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { createApp, BODY_LIMIT_BYTES } from '../src/app.js';
import { ApiError } from '@commerce/contracts';
import { OperationHandlers } from '../src/gateway/handlers.js';
import type {
  AuthRequest,
  Authenticator,
  EnvironmentResolver,
  Principal,
  ResolvedEnvironment,
} from '../src/gateway/ports.js';

const PLATFORM = 'example.test';
const orgA = newId();
const orgB = newId();

function environment(
  organizationId: string,
  kind: ResolvedEnvironment['kind'],
  status: ResolvedEnvironment['status'] = 'active',
): ResolvedEnvironment {
  return { id: newId(), organizationId, storeId: newId(), kind, status };
}

const prod = environment(orgA, 'production');
const staging = environment(orgA, 'staging');
const suspended = environment(orgA, 'production', 'suspended');
const foreign = environment(orgB, 'production');

const HOSTS: Record<string, ResolvedEnvironment> = {
  'acme-prod.eu.example.test': prod,
  'acme-stg.eu.example.test': staging,
  'acme-sus.eu.example.test': suspended,
  'other-prod.eu.example.test': foreign,
};
const PROD_HOST = 'acme-prod.eu.example.test';
const STAGING_HOST = 'acme-stg.eu.example.test';
const ORG_HOST = `api.${PLATFORM}`;

const environments: EnvironmentResolver = {
  byHost: (hostname) => Promise.resolve(HOSTS[hostname] ?? null),
  byId: (id) => Promise.resolve(Object.values(HOSTS).find((env) => env.id === id) ?? null),
};

function principal(overrides: Partial<Principal>): Principal {
  return {
    actor: { type: 'api_key', id: newId() },
    organizationId: orgA,
    environmentId: null,
    environmentAccess: 'all',
    permissions: new Set(['widgets:read', 'widgets:write']),
    ...overrides,
  };
}

const PRINCIPALS: Record<string, Principal> = {
  admin: principal({}),
  reader: principal({ permissions: new Set(['widgets:read']) }),
  'prod-key': principal({ environmentId: prod.id, environmentAccess: [prod.id] }),
  'other-org': principal({ organizationId: orgB }),
  'staging-only': principal({ environmentAccess: [staging.id] }),
  storefront: principal({ permissions: new Set() }),
};

const authenticator: Authenticator = {
  authenticate(request: AuthRequest) {
    const header = request.headers['authorization'];
    if (typeof header !== 'string') {
      return Promise.reject(
        new ApiError({ code: 'UNAUTHENTICATED', details: { reason: 'missing' } }),
      );
    }
    const found = PRINCIPALS[header.replace('Bearer ', '')];
    return found
      ? Promise.resolve(found)
      : Promise.reject(
          new ApiError({ code: 'UNAUTHENTICATED', details: { reason: 'invalid_token' } }),
        );
  },
};

const registry = createRegistry();
const Widget = z.object({ id: z.string(), name: z.string() });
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
const widgetCreate = registry.define({
  name: 'widget.create',
  surface: 'admin',
  kind: 'create',
  title: 'Create widget',
  summary: 'Creates a widget.',
  input: z.object({
    name: z.string().min(2).max(5),
    quantity: z.number().int().min(1).optional(),
    email: z.email().optional(),
  }),
  output: Widget,
  permissions: ['widgets:write'],
});
const widgetList = registry.define({
  name: 'widget.list',
  surface: 'admin',
  kind: 'list',
  title: 'List widgets',
  summary: 'Lists widgets.',
  input: z.object({ first: z.coerce.number().int().min(1).max(100).default(20) }),
  output: z.object({ first: z.number() }),
  permissions: ['widgets:read'],
});
const widgetScope = registry.define({
  name: 'widget.show_scope',
  surface: 'admin',
  kind: 'read_action',
  title: 'Show scope',
  summary: 'Reports the scope the handler runs in.',
  input: z.object({}),
  output: z.object({
    scope: z.object({ kind: z.string(), organizationId: z.string(), environmentId: z.string() }),
    database: z.string(),
    requestId: z.string(),
    apiVersion: z.string(),
  }),
  permissions: ['widgets:read'],
});
const widgetBoom = registry.define({
  name: 'widget.explode',
  surface: 'admin',
  kind: 'action',
  title: 'Explode',
  summary: 'Always fails unexpectedly.',
  input: z.object({}),
  output: z.object({}),
  permissions: ['widgets:write'],
});
const widgetConflict = registry.define({
  name: 'widget.clash',
  surface: 'admin',
  kind: 'action',
  title: 'Clash',
  summary: 'Always fails with a domain error.',
  input: z.object({}),
  output: z.object({}),
  permissions: ['widgets:write'],
});
const widgetSwap = registry.define({
  name: 'widget.swap',
  surface: 'admin',
  kind: 'action',
  title: 'Swap',
  summary: 'Takes two locks in the order given.',
  input: z.object({ first: z.number().int(), second: z.number().int() }),
  output: z.object({ attempts: z.number() }),
  permissions: ['widgets:write'],
});
const widgetSend = registry.define({
  name: 'widget.send',
  surface: 'admin',
  kind: 'action',
  title: 'Send',
  summary: 'Like swap, for an operation that reaches outside the database.',
  input: z.object({ first: z.number().int(), second: z.number().int() }),
  output: z.object({ attempts: z.number() }),
  permissions: ['widgets:write'],
  externalEffects: true,
});
const REFUSED = {
  unique: `insert into gadget (environment_id, slug, n) values (gen_random_uuid(), 'a', 1), (gen_random_uuid(), 'a', 1)`,
  missing_parent: `insert into gadget_part (gadget_slug) values ('nowhere')`,
  still_used: `delete from gadget where slug = 'used'`,
  check: `insert into gadget (environment_id, slug, n) values (gen_random_uuid(), 'c', -1)`,
  range: `select 99999999999::bigint::int`,
  null: `insert into gadget (environment_id, slug, n) values (gen_random_uuid(), null, 1)`,
  broken: `select from where`,
} as const;
const widgetRefuse = registry.define({
  name: 'widget.refuse',
  surface: 'admin',
  kind: 'action',
  title: 'Refuse',
  summary: 'Runs a statement the database refuses.',
  input: z.object({ kind: z.enum(Object.keys(REFUSED) as (keyof typeof REFUSED)[]) }),
  output: z.object({}),
  permissions: ['widgets:write'],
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
const orgThing = registry.define({
  name: 'org_thing.get',
  surface: 'org',
  kind: 'get',
  title: 'Get org thing',
  summary: 'Organization read.',
  input: z.object({ id: z.string() }),
  output: z.object({ id: z.string(), organizationId: z.string() }),
  permissions: ['widgets:read'],
});

const attempts = new Map<string, number>();
let database: TestDatabase;
let app: NestFastifyApplication;

beforeAll(async () => {
  database = await startTestDatabase();
  configureDatabase({ appUrl: database.appUrl, applicationName: 'gateway-test' });
  app = await createApp(
    { logLevel: 'silent', platformDomain: PLATFORM },
    { registry, authenticator, environments },
  );
  const handlers = app.get(OperationHandlers);
  handlers.implement(widgetGet, (input) =>
    Promise.resolve({ id: input.id, name: 'Sprocket', private_metadata: 'must not leak' }),
  );
  handlers.implement(widgetCreate, (input) => Promise.resolve({ id: 'wid_1', name: input.name }));
  handlers.implement(widgetList, (input) => Promise.resolve({ first: input.first }));
  handlers.implement(widgetScope, async (_input, context) => {
    const active = currentScope();
    const rows = await db.execute<{ value: string }>(
      sql`select current_setting('app.environment_id', true) as value`,
    );
    if (active?.kind !== 'environment') throw new Error('expected an environment scope');
    return {
      scope: {
        kind: active.kind,
        organizationId: active.organizationId,
        environmentId: active.environmentId,
      },
      database: rows.rows[0]?.value ?? '',
      requestId: context.requestId,
      apiVersion: context.apiVersion,
    };
  });
  handlers.implement(widgetBoom, () => Promise.reject(new Error('password=hunter2 leaked')));
  handlers.implement(widgetConflict, () =>
    Promise.reject(new ApiError({ code: 'CONFLICT', details: { current_version: 4 } })),
  );
  const swap = async (input: { first: number; second: number }) => {
    const key = [input.first, input.second].sort().join('-');
    attempts.set(key, (attempts.get(key) ?? 0) + 1);
    await db.execute(sql`select pg_advisory_xact_lock(${input.first})`);
    // Both requests hold their first lock before either asks for its second.
    await db.execute(sql`select pg_sleep(0.2)`);
    await db.execute(sql`select pg_advisory_xact_lock(${input.second})`);
    return { attempts: attempts.get(key) ?? 0 };
  };
  handlers.implement(widgetSwap, swap);
  handlers.implement(widgetSend, swap);
  handlers.implement(widgetRefuse, async (input) => {
    await db.execute(sql`create temp table gadget (environment_id uuid not null, slug text not null
      constraint gadget_slug unique, n int check (n > 0)) on commit drop`);
    await db.execute(sql`create temp table gadget_part (gadget_slug text references gadget (slug))
      on commit drop`);
    await db.execute(sql`insert into gadget values (gen_random_uuid(), 'used', 1)`);
    await db.execute(sql`insert into gadget_part values ('used')`);
    await db.execute(sql.raw(REFUSED[input.kind]));
    return {};
  });
  handlers.implement(shopView, (input) => Promise.resolve({ id: input.id, name: 'Shop item' }));
  handlers.implement(orgThing, (input, context) =>
    Promise.resolve({ id: input.id, organizationId: context.principal.organizationId }),
  );
  await app.init();
  await app.getHttpAdapter().getInstance().ready();
});

afterAll(async () => {
  await app.close();
  await closeDatabase();
  await database.stop();
});

type Call = {
  method?: 'GET' | 'POST' | 'PATCH' | 'DELETE';
  url: string;
  host?: string;
  token?: string | null;
  headers?: Record<string, string>;
  payload?: unknown;
};

async function call({
  method = 'GET',
  url,
  host = PROD_HOST,
  token = 'admin',
  headers = {},
  payload,
}: Call) {
  const response = await app.inject({
    method,
    url,
    headers: {
      host,
      ...(token === null ? {} : { authorization: `Bearer ${token}` }),
      ...headers,
    },
    ...(payload === undefined ? {} : { payload: payload as string | object }),
  });
  return response;
}

function errorBody(response: { json: () => unknown }): ErrorBody {
  return ErrorBodySchema.parse(response.json());
}

function codes(body: ErrorBody): string[] {
  return body.errors.map((item) => item.code);
}

describe('request ids (BR-F04-40)', () => {
  it('returns req_<base62> on success and on failure', async () => {
    const ok = await call({ url: '/admin/api/widget/w1' });
    expect(ok.statusCode).toBe(200);
    expect(ok.headers['x-request-id']).toMatch(/^req_[0-9A-Za-z]{22}$/);

    const failed = await call({ url: '/admin/api/widget/w1', token: null });
    expect(failed.statusCode).toBe(401);
    expect(failed.headers['x-request-id']).toMatch(/^req_[0-9A-Za-z]{22}$/);
    expect(errorBody(failed).request_id).toBe(failed.headers['x-request-id']);
  });

  it('gives each request its own id', async () => {
    const [a, b] = await Promise.all([
      call({ url: '/admin/api/widget/a' }),
      call({ url: '/admin/api/widget/b' }),
    ]);
    expect(a.headers['x-request-id']).not.toBe(b.headers['x-request-id']);
  });

  it('echoes a valid client request id and never adopts it', async () => {
    const response = await call({
      url: '/admin/api/widget/w1',
      headers: { 'x-request-id': 'client-42' },
    });
    expect(response.headers['x-client-request-id']).toBe('client-42');
    expect(response.headers['x-request-id']).not.toBe('client-42');
  });

  it('ignores an invalid client request id', async () => {
    const response = await call({
      url: '/admin/api/widget/w1',
      headers: { 'x-request-id': 'x'.repeat(129) },
    });
    expect(response.headers['x-client-request-id']).toBeUndefined();
  });

  it('hands the request id to the handler as correlation id', async () => {
    const response = await call({ method: 'POST', url: '/admin/api/widget/show-scope' });
    expect(response.json<{ requestId: string }>().requestId).toBe(response.headers['x-request-id']);
  });
});

describe('error envelope (9.3.1)', () => {
  it('answers an unknown route with NOT_FOUND in the envelope', async () => {
    const response = await call({ url: '/admin/api/nothing-here' });
    expect(response.statusCode).toBe(404);
    const body = errorBody(response);
    expect(codes(body)).toEqual(['NOT_FOUND']);
    expect(body.errors[0]?.message_key).toBe('errors.NOT_FOUND');
    expect(body.documentation_url).toBe(`https://docs.${PLATFORM}/errors/NOT_FOUND`);
  });

  it('renders a handler ApiError with its details', async () => {
    const response = await call({ method: 'POST', url: '/admin/api/widget/clash' });
    expect(response.statusCode).toBe(409);
    expect(errorBody(response).errors[0]).toMatchObject({
      code: 'CONFLICT',
      details: { current_version: 4 },
    });
  });

  it('hides the cause of an unexpected failure', async () => {
    const response = await call({ method: 'POST', url: '/admin/api/widget/explode' });
    expect(response.statusCode).toBe(500);
    expect(codes(errorBody(response))).toEqual(['INTERNAL']);
    expect(response.body).not.toContain('hunter2');
  });

  it('reports every validation error at once with field paths', async () => {
    const response = await call({
      method: 'POST',
      url: '/admin/api/widget',
      payload: { name: 'far too long', quantity: 0, email: 'nope' },
    });
    expect(response.statusCode).toBe(422);
    const byField: Record<string, string> = {};
    for (const item of errorBody(response).errors) byField[item.field ?? ''] = item.code;
    expect(byField).toEqual({
      name: 'TOO_LONG',
      quantity: 'OUT_OF_RANGE',
      email: 'INVALID_FORMAT',
    });
  });

  it('tells a missing field from a wrong one', async () => {
    const missing = errorBody(
      await call({ method: 'POST', url: '/admin/api/widget', payload: {} }),
    );
    expect(missing.errors).toMatchObject([{ code: 'REQUIRED', field: 'name' }]);
    const wrong = errorBody(
      await call({ method: 'POST', url: '/admin/api/widget', payload: { name: 5 } }),
    );
    expect(wrong.errors).toMatchObject([{ code: 'INVALID', field: 'name' }]);
  });

  it('rejects malformed JSON', async () => {
    const response = await call({
      method: 'POST',
      url: '/admin/api/widget',
      headers: { 'content-type': 'application/json' },
      payload: '{"name": ',
    });
    expect(response.statusCode).toBe(400);
    expect(codes(errorBody(response))).toEqual(['INVALID']);
  });

  it('rejects a body that is not an object', async () => {
    const response = await call({
      method: 'POST',
      url: '/admin/api/widget',
      payload: '[1,2]',
      headers: { 'content-type': 'application/json' },
    });
    expect(response.statusCode).toBe(400);
    expect(codes(errorBody(response))).toEqual(['INVALID']);
  });

  it('rejects a body over 1 MB with PAYLOAD_TOO_LARGE (BR-F04-50)', async () => {
    const response = await call({
      method: 'POST',
      url: '/admin/api/widget',
      headers: { 'content-type': 'application/json' },
      payload: JSON.stringify({ name: 'a'.repeat(BODY_LIMIT_BYTES) }),
    });
    expect(response.statusCode).toBe(413);
    expect(codes(errorBody(response))).toEqual(['PAYLOAD_TOO_LARGE']);
    expect(response.headers['x-request-id']).toMatch(/^req_/);
  });

  it('rejects an unsupported media type', async () => {
    const response = await call({
      method: 'POST',
      url: '/admin/api/widget',
      headers: { 'content-type': 'text/plain' },
      payload: 'name=abc',
    });
    expect(response.statusCode).toBe(415);
    expect(codes(errorBody(response))).toEqual(['UNSUPPORTED_MEDIA_TYPE']);
  });

  it('keeps the infrastructure probes outside the envelope', async () => {
    const response = await app.inject({ method: 'GET', url: '/healthz' });
    expect(response.json()).toEqual({ status: 'ok' });
  });
});

describe('refusals of the database (9.3.2)', () => {
  const refuse = (kind: keyof typeof REFUSED) =>
    call({ method: 'POST', url: '/admin/api/widget/refuse', payload: { kind } });

  it.each([
    ['unique', 409, 'UNIQUE', 'slug'],
    ['missing_parent', 422, 'INVALID_REFERENCE', 'gadget_slug'],
    ['still_used', 409, 'DEPENDENCY', undefined],
    ['check', 422, 'INVALID', undefined],
    ['range', 422, 'OUT_OF_RANGE', undefined],
    ['null', 422, 'REQUIRED', 'slug'],
  ] as const)('answers %s with %i %s', async (kind, status, code, field) => {
    const response = await refuse(kind);
    expect(response.statusCode).toBe(status);
    const [error] = errorBody(response).errors;
    expect(error?.code).toBe(code);
    expect(error?.field).toBe(field);
    expect(response.body).not.toContain('gen_random_uuid');
  });

  it('names what still refers to a row', async () => {
    expect(errorBody(await refuse('still_used')).errors[0]?.details).toEqual({
      references: [{ type: 'gadget_part' }],
    });
  });

  it('keeps a wrong statement a 500', async () => {
    const response = await refuse('broken');
    expect(response.statusCode).toBe(500);
    expect(codes(errorBody(response))).toEqual(['INTERNAL']);
  });

  it('runs the victim of a deadlock again, so both callers succeed', async () => {
    const swap = (first: number, second: number) =>
      call({ method: 'POST', url: '/admin/api/widget/swap', payload: { first, second } });
    const both = await Promise.all([swap(1, 2), swap(2, 1)]);
    expect(both.map((response) => response.statusCode)).toEqual([200, 200]);
    expect(attempts.get('1-2')).toBe(3);
  });

  it('does not repeat an operation that reaches outside the database', async () => {
    const send = (first: number, second: number) =>
      call({ method: 'POST', url: '/admin/api/widget/send', payload: { first, second } });
    const both = await Promise.all([send(3, 4), send(4, 3)]);
    expect(both.map((response) => response.statusCode).sort()).toEqual([200, 409]);
    const refused = both.find((response) => response.statusCode === 409);
    expect(refused && codes(errorBody(refused))).toEqual(['CONFLICT']);
    expect(attempts.get('3-4')).toBe(2);
  });
});

describe('text the database cannot store', () => {
  it.each([
    ['a null character', { name: 'a\u0000b' }, 'name'],
    ['half a surrogate pair', { name: 'a\ud800' }, 'name'],
    ['a nested value', { name: 'abc', tags: [{ label: 'x\u0000' }] }, 'tags[0].label'],
  ])('refuses %s with its field', async (_case, payload, field) => {
    const response = await call({ method: 'POST', url: '/admin/api/widget', payload });
    expect(response.statusCode).toBe(422);
    expect(errorBody(response).errors).toMatchObject([
      { code: 'INVALID', field, details: { reason: 'unsupported_characters' } },
    ]);
  });

  it('refuses it in an address and accepts every other character', async () => {
    expect((await call({ url: '/admin/api/widget/a%00b' })).statusCode).toBe(422);
    const emoji = await call({
      method: 'POST',
      url: '/admin/api/widget',
      payload: { name: 'š🎁' },
    });
    expect(emoji.statusCode).toBe(201);
  });
});

describe('authentication and permissions', () => {
  it('stops an unauthenticated call before the handler', async () => {
    const missing = await call({ url: '/admin/api/widget/w1', token: null });
    expect(missing.statusCode).toBe(401);
    expect(errorBody(missing).errors[0]?.details).toEqual({ reason: 'missing' });
    const bad = await call({ url: '/admin/api/widget/w1', token: 'wrong' });
    expect(errorBody(bad).errors[0]?.details).toEqual({ reason: 'invalid_token' });
  });

  it('names the missing permissions', async () => {
    const response = await call({
      method: 'POST',
      url: '/admin/api/widget',
      token: 'reader',
      payload: { name: 'ok' },
    });
    expect(response.statusCode).toBe(403);
    expect(errorBody(response).errors[0]).toMatchObject({
      code: 'PERMISSION_DENIED',
      details: { missing_permissions: ['widgets:write'] },
    });
  });

  it('refuses every credential by default until F04.2', async () => {
    const bare = await createApp(
      { logLevel: 'silent', platformDomain: PLATFORM },
      { registry, environments },
    );
    bare.get(OperationHandlers).implement(widgetGet, () => Promise.resolve({ id: 'x', name: 'x' }));
    for (const op of registry.list()) {
      if (op !== widgetGet)
        bare.get(OperationHandlers).implement(op, () => Promise.reject(new Error('unused')));
    }
    await bare.init();
    await bare.getHttpAdapter().getInstance().ready();
    const response = await bare.inject({
      method: 'GET',
      url: '/admin/api/widget/w1',
      headers: { host: PROD_HOST, authorization: 'Bearer anything' },
    });
    expect(response.statusCode).toBe(401);
  });
});

describe('validation and output', () => {
  it('coerces flat query values and applies defaults', async () => {
    const withValue = await call({ url: '/admin/api/widget?first=5' });
    expect(withValue.json()).toEqual({ first: 5 });
    const withDefault = await call({ url: '/admin/api/widget' });
    expect(withDefault.json()).toEqual({ first: 20 });
    const tooMany = await call({ url: '/admin/api/widget?first=500' });
    expect(errorBody(tooMany).errors).toMatchObject([{ code: 'OUT_OF_RANGE', field: 'first' }]);
  });

  it('returns only the declared output fields (BR-F04-51)', async () => {
    const response = await call({ url: '/admin/api/widget/w1' });
    expect(response.json()).toEqual({ id: 'w1', name: 'Sprocket' });
  });

  it('uses the success status of the operation', async () => {
    const response = await call({
      method: 'POST',
      url: '/admin/api/widget',
      payload: { name: 'abc' },
    });
    expect(response.statusCode).toBe(201);
    expect(response.json()).toEqual({ id: 'wid_1', name: 'abc' });
  });

  it('does not let the body override a path parameter', async () => {
    const response = await call({
      method: 'POST',
      url: '/admin/api/widget',
      payload: { name: 'abc', id: 'evil' },
    });
    expect(response.statusCode).toBe(201);
  });
});

describe('surfaces, hosts and environments (BR-F04-48, 06 TN-08)', () => {
  it('runs an environment-host call in the environment scope', async () => {
    const response = await call({ method: 'POST', url: '/admin/api/widget/show-scope' });
    expect(response.statusCode).toBe(200);
    expect(response.json()).toMatchObject({
      scope: { kind: 'environment', organizationId: orgA, environmentId: prod.id },
      database: prod.id,
    });
  });

  it('does not take the scope from the request body or query', async () => {
    const response = await call({
      method: 'POST',
      url: `/admin/api/widget/show-scope?environmentId=${foreign.id}`,
      payload: { environmentId: foreign.id, organizationId: orgB },
    });
    expect(response.json<{ database: string }>().database).toBe(prod.id);
  });

  it('answers an unknown host with NOT_FOUND', async () => {
    const response = await call({ url: '/admin/api/widget/w1', host: 'nobody.eu.example.test' });
    expect(response.statusCode).toBe(404);
    expect(codes(errorBody(response))).toEqual(['NOT_FOUND']);
  });

  it('answers a suspended environment with ENVIRONMENT_UNAVAILABLE', async () => {
    const response = await call({ url: '/admin/api/widget/w1', host: 'acme-sus.eu.example.test' });
    expect(response.statusCode).toBe(403);
    expect(codes(errorBody(response))).toEqual(['ENVIRONMENT_UNAVAILABLE']);
  });

  it('refuses a credential of another organization on this host', async () => {
    const response = await call({ url: '/admin/api/widget/w1', token: 'other-org' });
    expect(response.statusCode).toBe(403);
    expect(codes(errorBody(response))).toEqual(['PERMISSION_DENIED']);
  });

  it('refuses a key of one environment on another environment host', async () => {
    const own = await call({ url: '/admin/api/widget/w1', token: 'prod-key' });
    expect(own.statusCode).toBe(200);
    const other = await call({
      url: '/admin/api/widget/w1',
      token: 'prod-key',
      host: STAGING_HOST,
    });
    expect(other.statusCode).toBe(403);
    expect(codes(errorBody(other))).toEqual(['PERMISSION_DENIED']);
  });

  it('requires X-Environment on the organization host', async () => {
    const response = await call({ url: '/env/api/widget/w1', host: ORG_HOST });
    expect(response.statusCode).toBe(400);
    expect(errorBody(response).errors[0]).toMatchObject({
      code: 'ENVIRONMENT_REQUIRED',
      field: 'X-Environment',
    });
  });

  it('selects the environment from X-Environment on the organization host', async () => {
    const response = await call({
      method: 'POST',
      url: '/env/api/widget/show-scope',
      host: ORG_HOST,
      headers: { 'x-environment': encodePublicId('env', staging.id) },
    });
    expect(response.statusCode).toBe(200);
    expect(response.json()).toMatchObject({
      scope: { environmentId: staging.id },
      database: staging.id,
    });
  });

  it('rejects a malformed X-Environment', async () => {
    const response = await call({
      url: '/env/api/widget/w1',
      host: ORG_HOST,
      headers: { 'x-environment': 'staging' },
    });
    expect(response.statusCode).toBe(422);
    expect(errorBody(response).errors[0]).toMatchObject({
      code: 'INVALID_FORMAT',
      field: 'X-Environment',
    });
  });

  it('hides environments of other organizations and unknown ones', async () => {
    for (const id of [foreign.id, newId()]) {
      const response = await call({
        url: '/env/api/widget/w1',
        host: ORG_HOST,
        headers: { 'x-environment': encodePublicId('env', id) },
      });
      expect(response.statusCode).toBe(404);
    }
  });

  it('refuses an environment outside the credential access list', async () => {
    const response = await call({
      url: '/env/api/widget/w1',
      host: ORG_HOST,
      token: 'staging-only',
      headers: { 'x-environment': encodePublicId('env', prod.id) },
    });
    expect(response.statusCode).toBe(403);
  });

  it('refuses an X-Environment that disagrees with the environment host', async () => {
    const response = await call({
      url: '/admin/api/widget/w1',
      headers: { 'x-environment': encodePublicId('env', staging.id) },
    });
    expect(response.statusCode).toBe(403);
    expect(errorBody(response).errors[0]?.details).toEqual({ reason: 'environment_mismatch' });
    const agreeing = await call({
      url: '/admin/api/widget/w1',
      headers: { 'x-environment': encodePublicId('env', prod.id) },
    });
    expect(agreeing.statusCode).toBe(200);
  });

  it('serves each surface on its own host only', async () => {
    expect((await call({ url: '/admin/api/widget/w1', host: ORG_HOST })).statusCode).toBe(404);
    expect((await call({ url: '/env/api/widget/w1', host: PROD_HOST })).statusCode).toBe(404);
    expect((await call({ url: '/org/api/org-thing/o1', host: PROD_HOST })).statusCode).toBe(404);
    expect((await call({ url: '/storefront/api/shop/s1', host: ORG_HOST })).statusCode).toBe(404);
  });

  it('serves the storefront surface on the environment host', async () => {
    const response = await call({ url: '/storefront/api/shop/s1', token: 'storefront' });
    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({ id: 's1', name: 'Shop item' });
    // F04 §8.16: an untagged Storefront response is not shared-cached.
    expect(response.headers['cache-control']).toBe('private, no-store');
  });

  it('serves the org surface in the organization scope', async () => {
    const response = await call({ url: '/org/api/org-thing/o1', host: ORG_HOST });
    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({ id: 'o1', organizationId: orgA });
    expect(response.headers['cache-control']).toBe('no-store');
  });
});

describe('API version (8.15)', () => {
  it('reports the version served', async () => {
    const response = await call({ url: '/admin/api/widget/w1' });
    expect(response.headers['api-version']).toBe('2026-12-01');
  });

  it('rejects an unsupported version', async () => {
    const response = await call({
      url: '/admin/api/widget/w1',
      headers: { 'api-version': '2020-01-01' },
    });
    expect(response.statusCode).toBe(400);
    expect(errorBody(response).errors[0]).toMatchObject({
      code: 'UNSUPPORTED_API_VERSION',
      field: 'API-Version',
    });
  });

  it('allows unstable outside production only', async () => {
    const production = await call({
      url: '/admin/api/widget/w1',
      headers: { 'api-version': 'unstable' },
    });
    expect(production.statusCode).toBe(400);
    const nonProduction = await call({
      url: '/admin/api/widget/w1',
      host: STAGING_HOST,
      headers: { 'api-version': 'unstable' },
    });
    expect(nonProduction.statusCode).toBe(200);
    expect(nonProduction.headers['api-version']).toBe('unstable');
  });
});

describe('generated documentation', () => {
  it('serves an OpenAPI document of the surface from the registry', async () => {
    const response = await app.inject({
      method: 'GET',
      url: '/admin/api/openapi.json',
      headers: { host: PROD_HOST },
    });
    expect(response.statusCode).toBe(200);
    const document = response.json<{
      openapi: string;
      servers: { url: string }[];
      paths: Record<string, unknown>;
    }>();
    expect(document.openapi).toBe('3.1.0');
    expect(document.servers).toEqual([{ url: '/admin/api' }]);
    expect(Object.keys(document.paths)).toEqual(
      expect.arrayContaining(['/widget', '/widget/{id}', '/widget/show-scope']),
    );
    expect(Object.keys(document.paths)).not.toContain('/shop/{id}');
  });

  it('serves the org-host admin document under /env/api', async () => {
    const response = await app.inject({
      method: 'GET',
      url: '/env/api/openapi.json',
      headers: { host: ORG_HOST },
    });
    expect(response.json<{ servers: { url: string }[] }>().servers).toEqual([{ url: '/env/api' }]);
  });
});

// These apps are never closed: closing one runs AppModule's shutdown hook, which closes the shared
// database pool the other tests still use.
describe('startup', () => {
  it('fails when an operation has no handler', async () => {
    const lonely = await createApp(
      { logLevel: 'silent', platformDomain: PLATFORM },
      { registry, authenticator, environments },
    );
    await expect(lonely.init()).rejects.toThrow(/Without handler/);
  });

  it('fails when a handler has no operation', async () => {
    const empty = createRegistry();
    const orphan = await createApp(
      { logLevel: 'silent', platformDomain: PLATFORM },
      { registry: empty },
    );
    orphan
      .get(OperationHandlers)
      .implement(widgetGet, () => Promise.resolve({ id: 'x', name: 'x' }));
    await expect(orphan.init()).rejects.toThrow(/Without operation/);
  });
});
