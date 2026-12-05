import 'reflect-metadata';
import { ApiError, createRegistry, type ErrorBody } from '@commerce/contracts';
import {
  closeDatabase,
  configureDatabase,
  db,
  newId,
  purgeExpiredIdempotency,
  runInScope,
  sql,
} from '@commerce/db';
import { startTestDatabase, type TestDatabase } from '@commerce/db/testing';
import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { createApp } from '../src/app.js';
import { OperationHandlers } from '../src/gateway/handlers.js';
import {
  beginIdempotent,
  requestHash,
  validateIdempotencyKey,
  type IdempotencyClaim,
} from '../src/gateway/idempotency.js';
import type { Authenticator, EnvironmentResolver, Principal } from '../src/gateway/ports.js';

const orgId = newId();
const envA = {
  id: newId(),
  organizationId: orgId,
  storeId: newId(),
  kind: 'production' as const,
  status: 'active' as const,
};
const envB = {
  id: newId(),
  organizationId: orgId,
  storeId: newId(),
  kind: 'production' as const,
  status: 'active' as const,
};
const HOSTS: Record<string, typeof envA> = {
  'a.eu.example.test': envA,
  'b.eu.example.test': envB,
} as const;

function principal(id: string): Principal {
  return {
    actor: { type: 'api_key', id },
    organizationId: orgId,
    environmentId: null,
    environmentAccess: 'all',
    permissions: new Set(['widgets:read', 'widgets:write']),
  };
}
const keyOne = newId();
const keyTwo = newId();
const PRINCIPALS: Record<string, Principal> = { one: principal(keyOne), two: principal(keyTwo) };

const authenticator: Authenticator = {
  authenticate: (request) => {
    const found = PRINCIPALS[String(request.headers['authorization'])];
    return found
      ? Promise.resolve(found)
      : Promise.reject(new ApiError({ code: 'UNAUTHENTICATED' }));
  },
};
const environments: EnvironmentResolver = {
  byHost: (host) => Promise.resolve(HOSTS[host] ?? null),
  byId: (id) => Promise.resolve(Object.values(HOSTS).find((env) => env.id === id) ?? null),
};

const registry = createRegistry();
const Widget = z.object({ id: z.string(), name: z.string() });
const widgetCreate = registry.define({
  name: 'widget.create',
  surface: 'admin',
  kind: 'create',
  title: 'Create widget',
  summary: 'Creates a widget.',
  input: z.object({ name: z.string(), mode: z.string().optional() }),
  output: Widget,
  permissions: ['widgets:write'],
});
const widgetArchive = registry.define({
  name: 'widget.archive',
  surface: 'admin',
  kind: 'action',
  title: 'Archive widget',
  summary: 'Archives a widget.',
  input: z.object({ id: z.string() }),
  output: Widget,
  permissions: ['widgets:write'],
  http: { path: '/widget/{id}/archive' },
});
const widgetGet = registry.define({
  name: 'widget.get',
  surface: 'admin',
  kind: 'get',
  title: 'Get widget',
  summary: 'Reads a widget.',
  input: z.object({ id: z.string() }),
  output: Widget,
  permissions: ['widgets:read'],
});

let database: TestDatabase;
let app: NestFastifyApplication;
const calls = { create: 0, get: 0 };
let gate: Promise<void> = Promise.resolve();
let releaseGate: () => void = () => undefined;

beforeAll(async () => {
  database = await startTestDatabase();
  configureDatabase({
    appUrl: database.appUrl,
    platformUrl: database.platformUrl,
    applicationName: 'idempotency-test',
  });
  app = await createApp(
    { logLevel: 'silent', platformDomain: 'example.test' },
    { registry, authenticator, environments },
  );
  const handlers = app.get(OperationHandlers);
  handlers.implement(widgetCreate, async (input) => {
    calls.create += 1;
    // The effect and the stored response share one transaction.
    await db.execute(sql`select 1`);
    if (input.mode === 'slow') await gate;
    if (input.mode === 'invalid') throw new ApiError({ code: 'UNIQUE', field: 'name' });
    if (input.mode === 'boom') throw new Error('database exploded');
    if (input.mode === 'rate') throw new ApiError({ code: 'RATE_LIMITED' });
    return { id: `wid_${String(calls.create)}`, name: input.name };
  });
  handlers.implement(widgetArchive, (input) => Promise.resolve({ id: input.id, name: 'archived' }));
  handlers.implement(widgetGet, (input) => {
    calls.get += 1;
    return Promise.resolve({ id: input.id, name: 'seen' });
  });
  await app.init();
  await app.getHttpAdapter().getInstance().ready();
});

afterAll(async () => {
  await closeDatabase();
  await database.stop();
});

beforeEach(async () => {
  calls.create = 0;
  calls.get = 0;
  gate = new Promise<void>((resolve) => {
    releaseGate = resolve;
  });
  await runInScope({ kind: 'organization', organizationId: orgId }, async () => {
    await db.execute(sql`delete from idempotency_record`);
  });
});

type Options = { host?: string; as?: string; key?: string; body?: Record<string, unknown> };
function create({
  host = 'a.eu.example.test',
  as = 'one',
  key,
  body = { name: 'Sprocket' },
}: Options = {}) {
  return app.inject({
    method: 'POST',
    url: '/admin/api/widget',
    headers: { host, authorization: as, ...(key ? { 'idempotency-key': key } : {}) },
    payload: body,
  });
}
const errorOf = (response: { json: () => unknown }) => (response.json() as ErrorBody).errors[0];

describe('Idempotency-Key (AC-F04-11)', () => {
  it('replays the stored response for the same key and input, without running the handler', async () => {
    const first = await create({ key: 'K1' });
    expect(first.statusCode).toBe(201);
    expect(first.headers['idempotent-replayed']).toBeUndefined();

    const second = await create({ key: 'K1' });
    expect(second.statusCode).toBe(201);
    expect(second.headers['idempotent-replayed']).toBe('true');
    expect(second.json()).toEqual(first.json());
    expect(calls.create).toBe(1);
  });

  it('treats the same input in another key order as the same request', async () => {
    await create({ key: 'K2', body: { name: 'A', mode: 'x' } });
    const again = await create({ key: 'K2', body: { mode: 'x', name: 'A' } });
    expect(again.headers['idempotent-replayed']).toBe('true');
    expect(calls.create).toBe(1);
  });

  it('refuses the same key with different input or another operation (E-14)', async () => {
    await create({ key: 'K3' });
    const other = await create({ key: 'K3', body: { name: 'Different' } });
    expect(other.statusCode).toBe(422);
    expect(errorOf(other)?.code).toBe('IDEMPOTENCY_KEY_REUSED');

    const action = await app.inject({
      method: 'POST',
      url: '/admin/api/widget/w1/archive',
      headers: { host: 'a.eu.example.test', authorization: 'one', 'idempotency-key': 'K3' },
      payload: {},
    });
    expect(errorOf(action)?.code).toBe('IDEMPOTENCY_KEY_REUSED');
    expect(calls.create).toBe(1);
  });

  it('keeps keys apart per credential and per environment', async () => {
    await create({ key: 'K4' });
    const otherCredential = await create({ key: 'K4', as: 'two' });
    const otherEnvironment = await create({ key: 'K4', host: 'b.eu.example.test' });
    expect(otherCredential.headers['idempotent-replayed']).toBeUndefined();
    expect(otherEnvironment.headers['idempotent-replayed']).toBeUndefined();
    expect(calls.create).toBe(3);
  });

  it('runs every request when no key is sent', async () => {
    await create();
    await create();
    expect(calls.create).toBe(2);
  });

  it('ignores the key on reads', async () => {
    for (let i = 0; i < 2; i += 1) {
      const response = await app.inject({
        method: 'GET',
        url: '/admin/api/widget/w1',
        headers: { host: 'a.eu.example.test', authorization: 'one', 'idempotency-key': 'R1' },
      });
      expect(response.statusCode).toBe(200);
      expect(response.headers['idempotent-replayed']).toBeUndefined();
    }
    expect(calls.get).toBe(2);
  });

  it.each(['', 'has space', 'x'.repeat(256), 'ключ'])('rejects the key %j', async (key) => {
    const response = await app.inject({
      method: 'POST',
      url: '/admin/api/widget',
      headers: { host: 'a.eu.example.test', authorization: 'one', 'idempotency-key': key },
      payload: { name: 'A' },
    });
    expect(response.statusCode).toBe(422);
    expect(errorOf(response)).toMatchObject({ code: 'INVALID', field: 'Idempotency-Key' });
    expect(calls.create).toBe(0);
  });
});

describe('what is stored (BR-F04-42)', () => {
  it('stores 4xx answers and replays them', async () => {
    const first = await create({ key: 'E1', body: { name: 'A', mode: 'invalid' } });
    expect(first.statusCode).toBe(409);
    const second = await create({ key: 'E1', body: { name: 'A', mode: 'invalid' } });
    expect(second.statusCode).toBe(409);
    expect(second.headers['idempotent-replayed']).toBe('true');
    expect(errorOf(second)?.code).toBe('UNIQUE');
    expect(calls.create).toBe(1);
  });

  it('does not store 5xx: the client may retry with the same key', async () => {
    const first = await create({ key: 'E2', body: { name: 'A', mode: 'boom' } });
    expect(first.statusCode).toBe(500);
    expect(JSON.stringify(first.json())).not.toContain('exploded');
    const retry = await create({ key: 'E2', body: { name: 'A', mode: 'boom' } });
    expect(retry.statusCode).toBe(500);
    expect(calls.create).toBe(2);
  });

  it('does not store RATE_LIMITED', async () => {
    await create({ key: 'E3', body: { name: 'A', mode: 'rate' } });
    const retry = await create({ key: 'E3', body: { name: 'A', mode: 'rate' } });
    expect(retry.statusCode).toBe(429);
    expect(retry.headers['idempotent-replayed']).toBeUndefined();
    expect(calls.create).toBe(2);
  });
});

describe('concurrency and recovery', () => {
  it('answers IDEMPOTENCY_IN_PROGRESS while the first request runs, then replays', async () => {
    const slow = create({ key: 'C1', body: { name: 'A', mode: 'slow' } });
    await new Promise((resolve) => setTimeout(resolve, 150));
    const concurrent = await create({ key: 'C1', body: { name: 'A', mode: 'slow' } });
    expect(concurrent.statusCode).toBe(409);
    expect(concurrent.headers['retry-after']).toBe('1');
    expect(errorOf(concurrent)?.code).toBe('IDEMPOTENCY_IN_PROGRESS');

    releaseGate();
    const first = await slow;
    expect(first.statusCode).toBe(201);
    const replay = await create({ key: 'C1', body: { name: 'A', mode: 'slow' } });
    expect(replay.headers['idempotent-replayed']).toBe('true');
    expect(replay.json()).toEqual(first.json());
    expect(calls.create).toBe(1);
  });

  const claimOf = (key: string, body: Record<string, unknown>): IdempotencyClaim => ({
    organizationId: orgId,
    environmentId: envA.id,
    fingerprint: `api_key:${keyOne}`,
    key,
    operation: 'widget.create',
    hash: requestHash('widget.create', body),
  });
  const scopeA = { kind: 'environment' as const, organizationId: orgId, environmentId: envA.id };

  it('takes over a claim whose request died (crash recovery)', async () => {
    const claim = claimOf('C2', { name: 'A' });
    expect(await beginIdempotent(scopeA, claim)).toEqual({ state: 'execute' });
    // Still locked: a repeat is told to wait.
    const waiting = await create({ key: 'C2', body: { name: 'A' } });
    expect(errorOf(waiting)?.code).toBe('IDEMPOTENCY_IN_PROGRESS');
    await runInScope(scopeA, async () => {
      await db.execute(
        sql`update idempotency_record set locked_until = now() - interval '1 second' where key = 'C2'`,
      );
    });
    const recovered = await create({ key: 'C2', body: { name: 'A' } });
    expect(recovered.statusCode).toBe(201);
    expect(calls.create).toBe(1);
  });

  it('ignores a record past its 24 h retention', async () => {
    await create({ key: 'C3' });
    await runInScope(scopeA, async () => {
      await db.execute(
        sql`update idempotency_record set expires_at = now() - interval '1 second' where key = 'C3'`,
      );
    });
    const again = await create({ key: 'C3' });
    expect(again.headers['idempotent-replayed']).toBeUndefined();
    expect(calls.create).toBe(2);
  });

  it('purges expired records of every environment', async () => {
    await create({ key: 'P1' });
    await create({ key: 'P2', host: 'b.eu.example.test' });
    await create({ key: 'P3' });
    await runInScope({ kind: 'organization', organizationId: orgId }, async () => {
      await db.execute(
        sql`update idempotency_record set expires_at = now() - interval '1 hour' where key in ('P1', 'P2')`,
      );
    });
    expect(await purgeExpiredIdempotency()).toBe(2);
    const left = await runInScope({ kind: 'organization', organizationId: orgId }, () =>
      db.execute<{ key: string }>(sql`select key from idempotency_record`),
    );
    expect(left.rows.map((row) => row.key)).toEqual(['P3']);
  });
});

describe('storage', () => {
  it('keeps the response compressed with its resource reference, isolated per organization', async () => {
    await create({ key: 'S1' });
    const mine = await runInScope({ kind: 'organization', organizationId: orgId }, () =>
      db.execute<{ status: string; resource_ref: string; magic: string }>(
        sql`select status, resource_ref, encode(substring(response_body from 1 for 4), 'hex') as magic from idempotency_record where key = 'S1'`,
      ),
    );
    expect(mine.rows[0]).toMatchObject({
      status: 'completed',
      resource_ref: 'wid_1',
      magic: '28b52ffd',
    });

    const other = await runInScope({ kind: 'organization', organizationId: newId() }, () =>
      db.execute(sql`select 1 from idempotency_record`),
    );
    expect(other.rows).toHaveLength(0);
  });

  it('validates keys on their own', () => {
    expect(() => {
      validateIdempotencyKey('ord-2026/12/04#1');
    }).not.toThrow();
    expect(() => {
      validateIdempotencyKey('a b');
    }).toThrow(ApiError);
  });
});
