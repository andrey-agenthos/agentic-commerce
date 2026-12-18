import 'reflect-metadata';
import { registry } from '@commerce/contracts';
import {
  closeDatabase,
  configureDatabase,
  db,
  ensureMcpToolCallPartitions,
  expireMcpSessions,
  newId,
  runInScope,
  schema,
  sql,
} from '@commerce/db';
import { startTestDatabase, type TestDatabase } from '@commerce/db/testing';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { catalogPath, manifestPath } from '@commerce/messages/catalog';
import { ToolListChangedNotificationSchema } from '@modelcontextprotocol/sdk/types.js';
import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { generateToken, hashToken, type EnvironmentKeyKind } from '../src/api-keys/token.js';
import { createApp } from '../src/app.js';
import { DEVELOPMENT_API_KEY_PEPPER } from '../src/config.js';
import { MemoryCatalogStorage } from '../src/i18n/catalog-storage.js';
import { OperationHandlers } from '../src/gateway/handlers.js';
import type {
  EntitlementReader,
  EnvironmentResolver,
  ResolvedEnvironment,
} from '../src/gateway/ports.js';

const orgA = newId();
const orgB = newId();
const envA: ResolvedEnvironment = {
  id: newId(),
  organizationId: orgA,
  storeId: newId(),
  kind: 'production',
  status: 'active',
};
// A second organization on another host, whose plan allows two MCP calls a minute.
const envB = {
  ...envA,
  id: newId(),
  organizationId: orgB,
  storeId: newId(),
  kind: 'staging' as const,
};
const HOSTS: Record<string, ResolvedEnvironment> = { '127.0.0.1': envA, localhost: envB };
const environments: EnvironmentResolver = {
  byHost: (host) => Promise.resolve(HOSTS[host] ?? null),
  byId: (id) => Promise.resolve(Object.values(HOSTS).find((env) => env.id === id) ?? null),
};
const entitlements: EntitlementReader = {
  number: (organizationId, key) =>
    Promise.resolve(organizationId === orgB && key === 'mcp.calls_per_minute' ? 2 : undefined),
};

// Operations the platform registry does not have yet. The MCP server must pick them up without a line of MCP code.
const whoAmI = registry.define({
  name: 'webhook.who_am_i',
  surface: 'admin',
  kind: 'get',
  title: 'Who am I',
  summary: 'Echoes how the call reached the handler.',
  input: z.object({ id: z.string().optional() }),
  output: z.object({ via: z.record(z.string(), z.unknown()).nullable(), actor: z.string() }),
  permissions: ['api_keys:read'],
  mcp: { notes: 'Test only.' },
  http: { path: '/webhook/who-am-i' },
});
const huge = registry.define({
  name: 'webhook.huge',
  surface: 'admin',
  kind: 'get',
  title: 'Huge',
  summary: 'Returns more than a tool result may hold.',
  input: z.object({}),
  output: z.object({ data: z.string() }),
  permissions: ['api_keys:read'],
  http: { path: '/webhook/huge' },
});

let database: TestDatabase;
let app: NestFastifyApplication;
let port: number;

type Seed = {
  kind?: EnvironmentKeyKind;
  environment?: ResolvedEnvironment;
  permissions?: string[];
};

async function seedKey(seed: Seed = {}): Promise<{ token: string; id: string }> {
  const environment = seed.environment ?? envA;
  const kind = seed.kind ?? 'secret';
  const generated = generateToken(kind, 'live');
  const id = newId();
  await runInScope({ kind: 'organization', organizationId: environment.organizationId }, () =>
    db.insert(schema.apiKey).values({
      id,
      organization_id: environment.organizationId,
      store_id: environment.storeId,
      environment_id: environment.id,
      kind,
      mode: 'live',
      name: `seed ${id}`,
      token_prefix: generated.prefix as 'sk_live_',
      token_hint: generated.hint,
      secret_hash: hashToken(generated.token, DEVELOPMENT_API_KEY_PEPPER),
      hash_key_id: 'v1',
      permissions: kind === 'restricted' ? (seed.permissions ?? []) : null,
    }),
  );
  return { token: generated.token, id };
}

const clients: Client[] = [];

async function connect(
  token: string,
  options: { host?: string; query?: string; headers?: Record<string, string> } = {},
): Promise<Client> {
  const url = new URL(`http://${options.host ?? '127.0.0.1'}:${port}/mcp${options.query ?? ''}`);
  const client = new Client({ name: 'mcp-test', version: '1.0.0' });
  await client.connect(
    new StreamableHTTPClientTransport(url, {
      requestInit: { headers: { authorization: `Bearer ${token}`, ...options.headers } },
    }),
  );
  clients.push(client);
  return client;
}

type ToolResult = {
  isError?: boolean;
  content: { type: string; text: string }[];
  structuredContent?: Record<string, unknown>;
};

async function run(client: Client, name: string, args: Record<string, unknown> = {}) {
  const result = (await client.callTool({ name, arguments: args })) as ToolResult;
  const text = result.content[0]?.text ?? '';
  const body = JSON.parse(text) as Record<string, unknown> & {
    errors?: { code: string; details?: Record<string, unknown> }[];
  };
  return { result, body };
}

function toolNames(tools: { name: string }[]): string[] {
  return tools.map((tool) => tool.name);
}

async function rows<T>(organizationId: string, read: () => Promise<T>): Promise<T> {
  return runInScope({ kind: 'organization', organizationId }, read);
}

beforeAll(async () => {
  database = await startTestDatabase();
  configureDatabase({
    appUrl: database.appUrl,
    platformUrl: database.platformUrl,
    applicationName: 'mcp-test',
  });
  await ensureMcpToolCallPartitions();
  // A published Polish catalog with one translated error (F26.4, AC-F26-14).
  const catalogs = new MemoryCatalogStorage();
  const hash = 'a'.repeat(64);
  await catalogs.put(
    catalogPath('1.0.0', 'pl', 'errors', hash),
    JSON.stringify({
      meta: { version: '1.0.0', locale: 'pl', namespace: 'errors' },
      messages: { 'errors.PERMISSION_DENIED': 'Nie masz uprawnień do wykonania tej czynności.' },
    }),
    'no-store',
  );
  await catalogs.put(
    manifestPath('1.0.0', 'pl'),
    JSON.stringify({
      version: '1.0.0',
      locale: 'pl',
      revision: 1,
      direction: 'ltr',
      fallback_chain: [],
      namespaces: {
        errors: { url: 'unused', hash, revision: 1, message_count: 1, translated_count: 1 },
      },
    }),
    'no-store',
  );
  await runInScope({ kind: 'platform' }, () =>
    db
      .update(schema.uiLocale)
      .set({ status: 'beta' })
      .where(sql`${schema.uiLocale.code} = 'pl'`),
  );
  app = await createApp(
    { logLevel: 'silent', platformDomain: 'example.test' },
    { environments, entitlements, i18n: { storage: catalogs, version: '1.0.0' } },
  );
  const handlers = app.get(OperationHandlers);
  handlers.implement(whoAmI, (_input, context) =>
    Promise.resolve({ via: context.via ?? null, actor: context.principal.actor.type }),
  );
  handlers.implement(huge, () => Promise.resolve({ data: 'x'.repeat(200_000) }));
  await app.init();
  await app.listen({ port: 0, host: '0.0.0.0' });
  port = (app.getHttpServer().address() as { port: number }).port;
});

afterEach(async () => {
  // A client that only disconnects leaves its session to expire, so end them to keep the per-environment cap free.
  await Promise.all(
    clients.splice(0).map(async (client) => {
      await (client.transport as StreamableHTTPClientTransport | undefined)
        ?.terminateSession()
        .catch(() => undefined);
      await client.close().catch(() => undefined);
    }),
  );
});

afterAll(async () => {
  await app.close().catch(() => undefined);
  await closeDatabase().catch(() => undefined);
  await database.stop();
});

describe('authentication and transport (AC-F04-07)', () => {
  it('answers a request without a token with 401 and a challenge', async () => {
    const response = await fetch(`http://127.0.0.1:${port}/mcp`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        accept: 'application/json, text/event-stream',
      },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: {} }),
    });
    expect(response.status).toBe(401);
    expect(response.headers.get('www-authenticate')).toMatch(/^Bearer /);
    expect(response.headers.get('x-request-id')).toMatch(/^req_/);
  });

  it('never accepts a cookie as a credential', async () => {
    const response = await fetch(`http://127.0.0.1:${port}/mcp`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        accept: 'application/json, text/event-stream',
        cookie: 'session=abc',
      },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: {} }),
    });
    expect(response.status).toBe(401);
  });

  it('refuses a key of another environment and an unknown host', async () => {
    const other = await seedKey({ environment: envB });
    await expect(connect(other.token)).rejects.toThrow(/invalid_token/);
    const response = await fetch(`http://[::1]:${port}/mcp`, { method: 'POST' }).catch(() => null);
    expect(response === null || response.status === 404).toBe(true);
  });

  it('opens a session with an unguessable id and says what it can do', async () => {
    const { token } = await seedKey();
    const client = await connect(token);
    const transport = client.transport as StreamableHTTPClientTransport;
    expect(transport.sessionId).toMatch(/^mcs_[0-9A-Za-z]{22}_[\w-]{22}$/);
    expect(client.getServerCapabilities()?.tools?.listChanged).toBe(true);
    expect(client.getServerVersion()?.name).toMatch(/^commerce-sto_/);
    expect(client.getInstructions()).toContain('LIVE');
  });

  it('answers 404 for an unknown session and for another credential’s session', async () => {
    const first = await seedKey();
    const second = await seedKey();
    const client = await connect(first.token);
    const sessionId = (client.transport as StreamableHTTPClientTransport).sessionId as string;
    const call = (token: string, id: string) =>
      fetch(`http://127.0.0.1:${port}/mcp`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          accept: 'application/json, text/event-stream',
          authorization: `Bearer ${token}`,
          'mcp-session-id': id,
        },
        body: JSON.stringify({ jsonrpc: '2.0', id: 9, method: 'tools/list' }),
      });
    expect((await call(first.token, 'mcs_unknown')).status).toBe(404);
    expect((await call(second.token, sessionId)).status).toBe(404);
  });

  it('ends the session when the client sends DELETE and logs it', async () => {
    const { token } = await seedKey();
    const client = await connect(token);
    const sessionId = (client.transport as StreamableHTTPClientTransport).sessionId as string;
    await (client.transport as StreamableHTTPClientTransport).terminateSession();
    await vi.waitFor(async () => {
      const [row] = await rows(orgA, () =>
        db
          .select()
          .from(schema.mcpSession)
          .where(sql`${schema.mcpSession.status} = 'closed'`)
          .orderBy(sql`started_at desc`)
          .limit(1),
      );
      expect(row?.end_reason).toBe('client_closed');
    });
    const response = await fetch(`http://127.0.0.1:${port}/mcp`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        accept: 'application/json, text/event-stream',
        authorization: `Bearer ${token}`,
        'mcp-session-id': sessionId,
      },
      body: JSON.stringify({ jsonrpc: '2.0', id: 9, method: 'tools/list' }),
    });
    expect(response.status).toBe(404);
  });
});

describe('tool generation and filtering (R-02, AC-F04-33)', () => {
  it('shows the session tools and nothing else in the default toolset', async () => {
    const { token } = await seedKey();
    const client = await connect(token);
    const { tools } = await client.listTools();
    expect(toolNames(tools).sort()).toEqual([
      // `essentials` (9.5.4) holds the get and list tools of each core entity, channels included.
      'category_get',
      'category_list',
      'channel_get',
      'channel_list',
      'checkout_get',
      'checkout_list',
      'collection_get',
      'collection_list',
      'customer_get',
      'customer_list',
      'operation_describe',
      'operation_execute',
      'operation_search',
      'order_get',
      'order_list',
      'product_get',
      'product_list',
      'promotion_get',
      'promotion_list',
      'session_info',
      'session_narrow_permissions',
      'stock_get',
      'stock_list',
      'variant_get',
      'variant_list',
      'voucher_get',
      'voucher_list',
    ]);
  });

  it('generates tools from the registry with annotations, schemas and metadata', async () => {
    const { token } = await seedKey();
    const client = await connect(token, { query: '?toolsets=developer' });
    const { tools } = await client.listTools();
    const byName = new Map(tools.map((tool) => [tool.name, tool]));
    for (const operation of registry.list('admin').filter((op) => op.name.startsWith('api_key.'))) {
      expect(byName.has(operation.name.replace('.', '_'))).toBe(true);
    }
    const list = byName.get('api_key_list');
    expect(list?.annotations).toMatchObject({ readOnlyHint: true, destructiveHint: false });
    expect(list?.description).toContain('Required permissions: api_keys:read');
    expect(list?.description).toContain('after');
    expect(list?.inputSchema.type).toBe('object');
    expect(list?.outputSchema?.type).toBe('object');
    expect(list?._meta).toMatchObject({
      operation: 'api_key.list',
      permissions: ['api_keys:read'],
    });
    expect(byName.get('api_key_revoke')?.annotations).toMatchObject({
      readOnlyHint: false,
      destructiveHint: true,
    });
    // An operation registered by a test, never mentioned in MCP code.
    expect(byName.get('webhook_who_am_i')?.description).toContain('Test only.');
    // Operations of other surfaces are not tools.
    expect(toolNames(tools).some((name) => name.startsWith('auth_'))).toBe(false);
  });

  it('lists only what the credential may call', async () => {
    const { token } = await seedKey({ kind: 'restricted', permissions: ['api_keys:read'] });
    const client = await connect(token, { query: '?toolsets=developer' });
    const names = toolNames((await client.listTools()).tools);
    expect(names).toContain('api_key_list');
    expect(names).not.toContain('api_key_create');
    expect(names).not.toContain('api_key_revoke');
    const { body, result } = await run(client, 'api_key_create', { name: 'x' }).catch(
      (error: unknown) => ({
        result: { isError: true } as ToolResult,
        body: { error: String(error) },
      }),
    );
    expect(result.isError).toBe(true);
    expect(JSON.stringify(body)).toMatch(/PERMISSION_DENIED|Unknown tool/);
  });

  it('in read-only mode lists reads only and refuses a write through operation_execute', async () => {
    const { token } = await seedKey();
    const client = await connect(token, { query: '?toolsets=developer&read_only=true' });
    const { tools } = await client.listTools();
    const operations = tools.filter(
      (tool) => !['session_narrow_permissions', 'operation_execute'].includes(tool.name),
    );
    expect(operations.every((tool) => tool.annotations?.readOnlyHint === true)).toBe(true);
    expect(toolNames(tools)).not.toContain('api_key_create');
    const { result, body } = await run(client, 'operation_execute', {
      name: 'api_key.create',
      input: { name: 'x' },
    });
    expect(result.isError).toBe(true);
    expect(body.errors?.[0]?.code).toBe('PERMISSION_DENIED');
    expect(body.errors?.[0]?.details?.['reason']).toBe('read_only');
  });

  it('renders tool errors in the language of the session, tool names stay English (AC-F26-14)', async () => {
    const { token } = await seedKey();
    const client = await connect(token, {
      query: '?toolsets=developer&read_only=true',
      headers: { 'accept-language': 'pl-PL,pl;q=0.9' },
    });
    const { tools } = await client.listTools();
    expect(toolNames(tools)).toContain('operation_execute');
    const { result, body } = await run(client, 'operation_execute', {
      name: 'api_key.create',
      input: { name: 'x' },
    });
    expect(result.isError).toBe(true);
    expect(body.errors?.[0]).toMatchObject({
      code: 'PERMISSION_DENIED',
      message_key: 'errors.PERMISSION_DENIED',
      message: 'Nie masz uprawnień do wykonania tej czynności.',
    });
  });

  it('refuses a call to a tool outside the active toolsets but reaches it with operation_execute', async () => {
    const { token } = await seedKey();
    const client = await connect(token);
    const direct = await run(client, 'api_key_list', {});
    expect(direct.result.isError).toBe(true);
    expect(direct.body.errors?.[0]?.details?.['reason']).toBe('toolset_not_active');
    const viaExecute = await run(client, 'operation_execute', { name: 'api_key.list', input: {} });
    expect(viaExecute.result.isError).toBeUndefined();
    expect(viaExecute.body).toHaveProperty('items');
  });

  it('answers an unknown tool with a protocol error and rejects an unknown toolset', async () => {
    const { token } = await seedKey();
    const client = await connect(token);
    await expect(client.callTool({ name: 'no_such_tool', arguments: {} })).rejects.toThrow(
      /Unknown tool/,
    );
    await expect(connect(token, { query: '?toolsets=nonsense' })).rejects.toThrow(
      /unknown_toolset/,
    );
  });
});

describe('session tools', () => {
  it('session_info tells who and what', async () => {
    const { token } = await seedKey({ kind: 'restricted', permissions: ['api_keys:read'] });
    const client = await connect(token, { query: '?toolsets=developer,catalog' });
    const { body } = await run(client, 'session_info');
    expect(body).toMatchObject({
      environment_type: 'live',
      permissions: ['api_keys:read'],
      toolsets: ['developer', 'catalog'],
      read_only: false,
      rate_limit: { calls_per_minute: 60, burst: 20 },
    });
    expect(body['environment_id']).toMatch(/^env_/);
  });

  it('session_narrow_permissions can only reduce, and tells the client the list changed', async () => {
    const { token } = await seedKey();
    const client = await connect(token, { query: '?toolsets=developer' });
    const changed = vi.fn();
    client.setNotificationHandler(ToolListChangedNotificationSchema, changed);
    // Give the standalone SSE stream a moment to open after `initialized`.
    await vi.waitFor(async () => {
      await new Promise((resolve) => setTimeout(resolve, 50));
    });
    const before = toolNames((await client.listTools()).tools);
    expect(before).toContain('api_key_create');

    const widened = await run(client, 'session_narrow_permissions', {
      permissions: ['api_keys:read', 'made_up:write'],
    });
    expect(widened.result.isError).toBe(true);
    expect(widened.body.errors?.[0]?.details?.['reason']).toBe('cannot_widen');
    expect(toolNames((await client.listTools()).tools)).toEqual(before);

    const narrowed = await run(client, 'session_narrow_permissions', {
      permissions: ['api_keys:read'],
    });
    expect(narrowed.result.isError).toBeUndefined();
    await vi.waitFor(() => {
      expect(changed).toHaveBeenCalled();
    });
    const after = toolNames((await client.listTools()).tools);
    expect(after).toContain('api_key_list');
    expect(after).not.toContain('api_key_create');

    const wider = await run(client, 'session_narrow_permissions', {
      read_only: false,
      toolsets: ['catalog'],
    });
    expect(wider.result.isError).toBe(true);
    const row = await vi.waitFor(async () => {
      const [found] = await rows(orgA, () =>
        db
          .select()
          .from(schema.mcpSession)
          .where(sql`${schema.mcpSession.narrowed_permissions} is not null`)
          .orderBy(sql`started_at desc`)
          .limit(1),
      );
      expect(found).toBeDefined();
      return found;
    });
    expect(row?.narrowed_permissions).toEqual(['api_keys:read']);
  });

  it('operation_search finds operations outside the toolsets and says whether they are callable', async () => {
    const { token } = await seedKey({ kind: 'restricted', permissions: ['api_keys:read'] });
    const client = await connect(token);
    const { body } = await run(client, 'operation_search', { query: 'api key' });
    const found = (body['operations'] as { name: string; callable: boolean }[]).map((op) => [
      op.name,
      op.callable,
    ]);
    expect(found).toContainEqual(['api_key.list', true]);
    expect(found).toContainEqual(['api_key.revoke', false]);
  });

  it('operation_describe returns the schemas', async () => {
    const { token } = await seedKey();
    const client = await connect(token);
    const { body } = await run(client, 'operation_describe', { name: 'api_key_revoke' });
    expect(body).toMatchObject({
      name: 'api_key.revoke',
      destructive: true,
      permissions: ['api_keys:revoke'],
    });
    expect((body['input_schema'] as { type: string }).type).toBe('object');
    const missing = await run(client, 'operation_describe', { name: 'nope.nothing' });
    expect(missing.body.errors?.[0]?.code).toBe('NOT_FOUND');
  });

  it('operation_execute runs operations that need no permission', async () => {
    const { token } = await seedKey({ kind: 'restricted', permissions: [] });
    const client = await connect(token);
    const { result, body } = await run(client, 'operation_execute', {
      name: 'country.list',
      input: { codes: ['BA', 'HR', 'RS'] },
    });
    expect(JSON.stringify(body)).not.toContain('"errors"');
    expect(result.isError).toBeUndefined();
    expect((body['items'] as { code: string }[]).map((c) => c.code).sort()).toEqual([
      'BA',
      'HR',
      'RS',
    ]);
    expect(result.structuredContent).toEqual(body);
  });
});

describe('executing operations (AC-F04-37, BR-F04-92)', () => {
  it('runs a generated tool through the gateway and logs the session and the call', async () => {
    const { token, id: keyId } = await seedKey();
    const client = await connect(token, { query: '?toolsets=developer' });
    const created = await run(client, 'api_key_create', {
      name: 'made by an agent',
      kind: 'restricted',
      permissions: ['api_keys:read'],
    });
    expect(created.result.isError).toBeUndefined();
    expect(created.body['name']).toBe('made by an agent');
    expect(created.result.structuredContent).toBeDefined();

    const who = await run(client, 'webhook_who_am_i', {});
    expect(who.body['via']).toEqual({
      mcp_session_id: expect.stringMatching(/^mcs_/) as string,
      acting_as: { type: 'api_key', id: keyId },
    });
    // An MCP call is the agent's, acting for the credential (03 R-18).
    expect(who.body['actor']).toBe('agent');

    const calls = await vi.waitFor(async () => {
      const found = await rows(orgA, () =>
        db
          .select()
          .from(schema.mcpToolCall)
          .where(sql`${schema.mcpToolCall.tool_name} in ('api_key_create', 'webhook_who_am_i')`)
          .orderBy(sql`started_at desc`)
          .limit(2),
      );
      expect(found).toHaveLength(2);
      return found;
    });
    const create = calls.find((call) => call.tool_name === 'api_key_create');
    expect(create).toMatchObject({
      status: 'success',
      kind: 'write',
      operation_names: ['api_key.create'],
      dry_run: false,
      confirmation: 'not_required',
      cost_units: 1,
      environment_id: envA.id,
    });
    expect(create?.request_id).toMatch(/^req_/);
    expect(create?.sequence).toBe(1);
    // The tool-call rows above are not filtered by session, so wait until this session has
    // recorded both of its calls before reading its counters.
    const session = await vi.waitFor(async () => {
      const [found] = await rows(orgA, () =>
        db
          .select()
          .from(schema.mcpSession)
          .where(sql`${schema.mcpSession.id} = ${create?.mcp_session_id ?? ''}`),
      );
      expect(found?.tool_call_count).toBeGreaterThanOrEqual(2);
      return found;
    });
    expect(session).toMatchObject({
      auth_type: 'api_key',
      api_key_id: keyId,
      status: 'active',
      client_name: 'mcp-test',
      toolsets: ['developer'],
      endpoint: 'environment',
    });
    expect(session?.protocol_version).toBe('2025-11-25');
    expect(session?.tool_call_count).toBeGreaterThanOrEqual(2);
    expect(session?.mutation_count).toBeGreaterThanOrEqual(1);
  });

  it('never stores secrets or tokens in the logged arguments', async () => {
    const { token } = await seedKey();
    const client = await connect(token, { query: '?toolsets=developer' });
    await run(client, 'api_key_update', { id: 'nope', name: 'x', client_secret: 'sup3r-secret' });
    const call = await vi.waitFor(async () => {
      const [found] = await rows(orgA, () =>
        db
          .select()
          .from(schema.mcpToolCall)
          .where(sql`${schema.mcpToolCall.tool_name} = 'api_key_update'`)
          .orderBy(sql`started_at desc`)
          .limit(1),
      );
      expect(found).toBeDefined();
      return found;
    });
    expect(JSON.stringify(call?.arguments)).not.toContain('sup3r-secret');
    expect(call?.arguments).toMatchObject({ client_secret: '[REDACTED]' });
  });

  it('reports validation errors as tool errors with the standard envelope', async () => {
    const { token } = await seedKey();
    const client = await connect(token, { query: '?toolsets=developer' });
    const { result, body } = await run(client, 'api_key_create', { kind: 'restricted' });
    expect(result.isError).toBe(true);
    expect(body.errors?.[0]?.code).toBe('REQUIRED');
  });

  it('caps a result at 100 KB', async () => {
    const { token } = await seedKey();
    const client = await connect(token, { query: '?toolsets=developer' });
    const { result, body } = await run(client, 'webhook_huge', {});
    expect(result.isError).toBe(true);
    expect(body.errors?.[0]?.code).toBe('PAYLOAD_TOO_LARGE');
    expect(body.errors?.[0]?.details).toMatchObject({ truncated: true });
    expect(huge.name).toBe('webhook.huge');
  });
});

describe('limits, credentials and expiry', () => {
  it('limits calls per session and does not meter refused ones (9.5.8)', async () => {
    const { token } = await seedKey({ environment: envB });
    const client = await connect(token, { host: 'localhost' });
    expect((await run(client, 'session_info')).result.isError).toBeUndefined();
    expect((await run(client, 'session_info')).result.isError).toBeUndefined();
    const third = await run(client, 'session_info');
    expect(third.result.isError).toBe(true);
    expect(third.body.errors?.[0]).toMatchObject({
      code: 'RATE_LIMITED',
      details: { bucket: 'mcp_session' },
    });
    await vi.waitFor(async () => {
      const [call] = await rows(orgB, () =>
        db
          .select()
          .from(schema.mcpToolCall)
          .where(sql`${schema.mcpToolCall.status} = 'rate_limited'`)
          .limit(1),
      );
      expect(call).toMatchObject({ status: 'rate_limited', cost_units: 0 });
    });
  });

  it('ends the session when its key is revoked', async () => {
    const { token, id } = await seedKey();
    const client = await connect(token);
    expect((await run(client, 'session_info')).result.isError).toBeUndefined();
    await rows(orgA, () =>
      db
        .update(schema.apiKey)
        .set({ status: 'revoked' })
        .where(sql`${schema.apiKey.id} = ${id}`),
    );
    await expect(client.listTools()).rejects.toThrow(/token_revoked/);
    await vi.waitFor(async () => {
      const [session] = await rows(orgA, () =>
        db
          .select()
          .from(schema.mcpSession)
          .where(sql`${schema.mcpSession.api_key_id} = ${id}`),
      );
      expect(session).toMatchObject({ status: 'terminated', end_reason: 'credential_revoked' });
    });
  });

  it('expires idle sessions in the database', async () => {
    const { token, id } = await seedKey();
    await connect(token);
    // The endpoint records the session after it answers `initialize`, not before.
    await vi.waitFor(async () => {
      const found = await rows(orgA, () =>
        db
          .select()
          .from(schema.mcpSession)
          .where(sql`${schema.mcpSession.api_key_id} = ${id}`),
      );
      expect(found).toHaveLength(1);
    });
    await rows(orgA, () =>
      db.execute(
        sql`update mcp_session set last_activity_at = now() - interval '2 hours' where api_key_id = ${id}`,
      ),
    );
    expect(await expireMcpSessions()).toBeGreaterThanOrEqual(1);
    const [session] = await rows(orgA, () =>
      db
        .select()
        .from(schema.mcpSession)
        .where(sql`${schema.mcpSession.api_key_id} = ${id}`),
    );
    expect(session).toMatchObject({ status: 'expired', end_reason: 'idle_timeout' });
  });

  it('keeps sessions of one organization out of another’s log (06 TN-02)', async () => {
    const seen = await rows(orgB, () => db.select().from(schema.mcpSession));
    expect(seen.every((session) => session.organization_id === orgB)).toBe(true);
    const calls = await rows(orgB, () => db.select().from(schema.mcpToolCall));
    expect(calls.every((call) => call.organization_id === orgB)).toBe(true);
  });
});
