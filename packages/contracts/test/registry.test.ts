import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import {
  buildOpenApiDocument,
  createRegistry,
  defineOperation,
  mcpToolName,
  registry as platformRegistry,
  toJsonSchema,
} from '../src/index.js';

const Widget = z.object({ id: z.string(), name: z.string() });

function widgetGet(overrides: Record<string, unknown> = {}) {
  return {
    name: 'widget.get',
    surface: 'admin',
    kind: 'get',
    title: 'Get widget',
    summary: 'Reads one widget.',
    input: z.object({ id: z.string() }),
    output: Widget,
    permissions: ['widgets:read'],
    ...overrides,
  } as Parameters<typeof defineOperation>[0];
}

describe('defineOperation', () => {
  it('derives the REST binding from the kind (04 §4.2)', () => {
    const binding = (
      kind: string,
      name: string,
      input: z.ZodObject = z.object({ id: z.string() }),
    ) => defineOperation(widgetGet({ kind, name, input })).http;
    expect(binding('get', 'widget.get')).toEqual({
      method: 'GET',
      path: '/widget/{id}',
      success: 200,
    });
    expect(
      binding('list', 'widget.list', z.object({ first: z.coerce.number().optional() })),
    ).toEqual({
      method: 'GET',
      path: '/widget',
      success: 200,
    });
    expect(binding('create', 'widget.create', z.object({ name: z.string() }))).toEqual({
      method: 'POST',
      path: '/widget',
      success: 201,
    });
    expect(binding('update', 'widget.update')).toEqual({
      method: 'PATCH',
      path: '/widget/{id}',
      success: 200,
    });
    expect(binding('delete', 'widget.delete')).toEqual({
      method: 'DELETE',
      path: '/widget/{id}',
      success: 200,
    });
    expect(binding('action', 'widget.archive_all', z.object({}))).toEqual({
      method: 'POST',
      path: '/widget/archive-all',
      success: 200,
    });
    expect(binding('action', 'product_variant.set_price')).toEqual({
      method: 'POST',
      path: '/product-variant/{id}/set-price',
      success: 200,
    });
  });

  it('resolves the defaults of 8.18', () => {
    const read = defineOperation(widgetGet());
    expect(read).toMatchObject({
      idempotent: true,
      destructive: false,
      supportsExpectedVersion: false,
      toolsets: [],
    });
    const update = defineOperation(widgetGet({ kind: 'update', name: 'widget.update' }));
    expect(update.supportsExpectedVersion).toBe(true);
    const action = defineOperation(widgetGet({ kind: 'action', name: 'widget.ship' }));
    expect(action.idempotent).toBe(false);
  });

  it.each([
    ['a bad name', { name: 'Widget-Get' }, /<resource>\.<verb>/],
    ['no verb', { name: 'widget' }, /<resource>\.<verb>/],
    ['a long tool name', { name: `${'a'.repeat(40)}.${'b'.repeat(30)}` }, /64 characters/],
    ['an empty summary', { summary: ' ' }, /title and summary/],
    ['a bad permission', { permissions: ['widgets'] }, /permission code/],
    ['no admin permission', { permissions: [] }, /at least one permission/],
    ['an unknown path param', { http: { path: '/widget/{sku}' } }, /\{sku\}/],
    ['a relative path', { http: { path: 'widget' } }, /start with/],
    ['a repeated path param', { http: { path: '/w/{id}/{id}' } }, /twice/],
    ['a GET write', { kind: 'update', http: { method: 'GET' } }, /only read operations/],
    ['a DELETE read', { http: { method: 'DELETE' } }, /read operation/],
  ])('rejects %s', (_label, overrides, message) => {
    expect(() => defineOperation(widgetGet(overrides))).toThrow(message);
  });

  it('lets an admin operation be open to any authenticated credential', () => {
    expect(defineOperation(widgetGet({ access: 'authenticated', permissions: [] })).access).toBe(
      'authenticated',
    );
  });

  it('lets a storefront operation declare no permission', () => {
    expect(() =>
      defineOperation(widgetGet({ surface: 'storefront', permissions: [] })),
    ).not.toThrow();
  });

  it('names the MCP tool like the operation', () => {
    expect(mcpToolName('product.create')).toBe('product_create');
  });
});

describe('OperationRegistry', () => {
  it('rejects a duplicate name', () => {
    const registry = createRegistry();
    registry.define(widgetGet());
    expect(() => registry.define(widgetGet())).toThrow(/already registered/);
  });

  it('rejects two operations on one route of a surface', () => {
    const registry = createRegistry();
    registry.define(widgetGet());
    expect(() => registry.define(widgetGet({ name: 'widget.read' }))).toThrow(/reuses the route/);
    // The same route on another surface is fine.
    expect(() =>
      registry.define(widgetGet({ name: 'widget.read', surface: 'storefront' })),
    ).not.toThrow();
  });

  it('lists in registration order, optionally by surface', () => {
    const registry = createRegistry();
    registry.define(widgetGet());
    registry.define(widgetGet({ name: 'widget.view', surface: 'storefront' }));
    expect(registry.list().map((o) => o.name)).toEqual(['widget.get', 'widget.view']);
    expect(registry.list('storefront').map((o) => o.name)).toEqual(['widget.view']);
    expect(registry.get('widget.get')?.title).toBe('Get widget');
    expect(registry.get('nope.get')).toBeUndefined();
  });

  it('registers the API key (F04.2), dashboard (F25.1) and auth (F01.1) operations in the platform registry', () => {
    const names = platformRegistry.list().map((operation) => operation.name);
    expect(names).toEqual(
      expect.arrayContaining([
        'api_key.list',
        'api_key.get',
        'api_key.create',
        'api_key.update',
        'api_key.revoke',
        'dashboard.context',
        'dashboard.switch_targets',
        'auth.resend_verification',
        'auth.sign_in_password',
        'auth.sign_out',
        'auth.sign_up',
        'auth.verify_email',
      ]),
    );
  });

  it('registers the reference data operations of F05.1 on both surfaces', () => {
    const names = platformRegistry.list().map((operation) => operation.name);
    for (const name of ['country.list', 'country.get', 'currency.get', 'address.validate']) {
      expect(platformRegistry.get(name)).toMatchObject({
        surface: 'admin',
        access: 'authenticated',
      });
      expect(names).toContain(`storefront_${name}`);
      expect(platformRegistry.get(`storefront_${name}`)).toMatchObject({ surface: 'storefront' });
    }
  });
});

describe('generated documents', () => {
  const registry = createRegistry();
  registry.define(widgetGet());
  registry.define({
    name: 'widget.create',
    surface: 'admin',
    kind: 'create',
    title: 'Create widget',
    summary: 'Creates a widget.',
    input: z.object({ name: z.string().min(1) }),
    output: Widget,
    permissions: ['widgets:write'],
  });
  registry.define({
    name: 'widget.list',
    surface: 'admin',
    kind: 'list',
    title: 'List widgets',
    summary: 'Lists widgets.',
    input: z.object({ first: z.coerce.number().int().max(100).optional(), search: z.string() }),
    output: z.object({ items: z.array(Widget) }),
    permissions: ['widgets:read'],
  });

  it('converts Zod to JSON Schema 2020-12 without $schema', () => {
    const schema = toJsonSchema(z.object({ name: z.string().min(1) }), 'input');
    expect(schema).toEqual({
      type: 'object',
      properties: { name: { type: 'string', minLength: 1 } },
      required: ['name'],
    });
  });

  const document = buildOpenApiDocument(registry, {
    surface: 'admin',
    title: 'Admin API',
    version: '2026-12-01',
  }) as {
    openapi: string;
    servers: { url: string }[];
    paths: Record<string, Record<string, Record<string, unknown>>>;
    components: { schemas: Record<string, unknown> };
  };

  it('builds an OpenAPI 3.1 document', () => {
    expect(document.openapi).toBe('3.1.0');
    expect(document.servers).toEqual([{ url: '/admin/api' }]);
    expect(Object.keys(document.paths).sort()).toEqual(['/widget', '/widget/{id}']);
    expect(document.components.schemas).toHaveProperty('ErrorBody');
  });

  it('puts path parameters in the path, GET input in the query and other input in the body', () => {
    const get = document.paths['/widget/{id}']?.['get'];
    expect(get).toMatchObject({
      operationId: 'widget.get',
      parameters: [{ name: 'id', in: 'path', required: true }],
      'x-permissions': ['widgets:read'],
      'x-mcp-tool': 'widget_get',
    });
    expect(get).not.toHaveProperty('requestBody');

    const list = document.paths['/widget']?.['get'];
    expect(list?.['parameters']).toEqual([
      expect.objectContaining({ name: 'first', in: 'query', required: false }),
      expect.objectContaining({ name: 'search', in: 'query', required: true }),
    ]);

    const create = document.paths['/widget']?.['post'];
    expect(create).toMatchObject({ requestBody: { required: true } });
    expect(Object.keys(create?.['responses'] as object)).toEqual(['201', 'default']);
  });

  it('lists only the operations of the surface', () => {
    const storefront = buildOpenApiDocument(registry, {
      surface: 'storefront',
      title: 'S',
      version: 'v',
    }) as {
      paths: object;
    };
    expect(storefront.paths).toEqual({});
  });
});

describe('access modes', () => {
  it('defaults to permissions and lets only org operations skip them', () => {
    expect(defineOperation(widgetGet()).access).toBe('permissions');
    const org = { surface: 'org', permissions: [], access: 'public', kind: 'action' };
    expect(defineOperation(widgetGet(org)).access).toBe('public');
    expect(defineOperation(widgetGet({ ...org, access: 'authenticated' })).access).toBe(
      'authenticated',
    );
    expect(() => defineOperation(widgetGet({ ...org, surface: 'admin' }))).toThrow(/org surface/);
    expect(() => defineOperation(widgetGet({ ...org, permissions: ['widgets:read'] }))).toThrow(
      /no permissions/,
    );
  });
});
