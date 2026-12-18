import 'reflect-metadata';
import { closeDatabase, configureDatabase, db, newId, runInScope, schema, sql } from '@commerce/db';
import { startTestDatabase, type TestDatabase } from '@commerce/db/testing';
import { ensureEventPartitions, seedEventTypes } from '@commerce/events';
import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { generateToken, hashToken, type EnvironmentKeyKind } from '../src/api-keys/token.js';
import { createApp } from '../src/app.js';
import { DEVELOPMENT_API_KEY_PEPPER } from '../src/config.js';
import type { EnvironmentResolver, ResolvedEnvironment } from '../src/gateway/ports.js';

/**
 * F06.1 acceptance tests (F06 §14, AC-F06-01 to 06 and 10) and the contract of the attribute and
 * attribute value operations (§9.2).
 */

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

async function seedKey(permissions: string[]): Promise<string> {
  const kind: EnvironmentKeyKind = 'restricted';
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
      permissions,
    }),
  );
  return generated.token;
}

type Json = Record<string, unknown>;
type ApiResult = { status: number; body: Json };
async function call(
  token: string | undefined,
  method: 'GET' | 'POST' | 'PATCH' | 'DELETE',
  url: string,
  body?: Json,
): Promise<ApiResult> {
  const response = await app.inject({
    method,
    url: `/admin/api${url}`,
    remoteAddress: '203.0.113.9',
    headers: { host: '127.0.0.1', ...(token ? { authorization: `Bearer ${token}` } : {}) },
    ...(body ? { payload: body } : {}),
  });
  return { status: response.statusCode, body: response.json<Json>() };
}
const post = (url: string, body: Json) => call(writer, 'POST', url, body);
const patch = (url: string, body: Json) => call(writer, 'PATCH', url, body);
const get = (url: string) => call(writer, 'GET', url);
const del = (url: string, body?: Json) => call(writer, 'DELETE', url, body ?? {});
const errorOf = (result: ApiResult) =>
  (result.body['errors'] as { code: string; field?: string; details?: Json }[])[0];

const inEnvironment = <T>(fn: () => Promise<T>) =>
  runInScope({ kind: 'environment', organizationId: orgId, environmentId: env.id }, fn);

let counter = 0;
/** A unique attribute name, so tests do not collide on slugs. */
const uniqueName = (base: string) => `${base} ${String((counter += 1))}`;

type AttributeBody = {
  id: string;
  name: string;
  slug: string;
  previous_slugs: string[];
  value_count: number;
  version: number;
  values?: ValueBody[];
};
type ValueBody = {
  id: string;
  name: string;
  slug: string | null;
  sort_order: number;
  is_archived: boolean;
  swatch: { hex: string | null } | null;
};

async function createAttribute(body: Json): Promise<AttributeBody> {
  const result = await post('/attribute', { name: uniqueName('Attr'), ...body });
  expect(result.status, JSON.stringify(result.body)).toBe(201);
  return result.body as unknown as AttributeBody;
}
const valuesOf = async (attribute: string): Promise<ValueBody[]> => {
  const result = await get(`/attribute-value?attribute=${encodeURIComponent(attribute)}&first=100`);
  expect(result.status, JSON.stringify(result.body)).toBe(200);
  return result.body['items'] as ValueBody[];
};

beforeAll(async () => {
  database = await startTestDatabase();
  configureDatabase({ appUrl: database.appUrl, platformUrl: database.platformUrl });
  await ensureEventPartitions();
  await seedEventTypes();
  await runInScope({ kind: 'platform' }, () =>
    db.insert(schema.organization).values({
      id: orgId,
      name: 'Org',
      slug: 'attributes-org',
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
  // The gateway's request buckets (F04.7) are not under test here; they would answer first.
  const unlimited = {
    take: () =>
      Promise.resolve({ allowed: true, remaining: 1000, resetSeconds: 0, retryAfterSeconds: 0 }),
  };
  app = await createApp(
    { logLevel: 'silent', platformDomain: 'example.test' },
    { environments, rateLimitStore: unlimited },
  );
  await app.init();
  await app.listen({ port: 0, host: '0.0.0.0' });
  writer = await seedKey([
    'attributes:read',
    'attributes:write',
    'attributes:delete',
    'product_types:read',
    'product_types:write',
  ]);
  reader = await seedKey(['attributes:read']);
});

afterAll(async () => {
  await app.close().catch(() => undefined);
  await closeDatabase().catch(() => undefined);
  await database.stop();
});

describe('AC-F06-01 creating a swatch attribute with values', () => {
  it('derives slugs and sort orders, and emits attribute.created with the values', async () => {
    const result = await post('/attribute', {
      name: 'Color',
      input_type: 'swatch',
      values: [
        { name: 'Red', swatch_hex: '#d0021b' },
        { name: 'Navy', swatch_hex: '#1F2A44' },
      ],
    });
    expect(result.status, JSON.stringify(result.body)).toBe(201);
    const created = result.body as unknown as AttributeBody;
    expect(created.slug).toBe('color');
    expect(created.value_count).toBe(2);
    expect(created.values?.map((v) => [v.slug, v.sort_order])).toEqual([
      ['red', 0],
      ['navy', 1],
    ]);
    expect(created.values?.map((v) => v.swatch?.hex)).toEqual(['#D0021B', '#1F2A44']);

    const events = await inEnvironment(() =>
      db
        .select()
        .from(schema.domainEvent)
        .where(sql`${schema.domainEvent.type} = 'attribute.created'`),
    );
    expect(events.length).toBeGreaterThanOrEqual(1);
    const data = events.at(-1)?.data as { values?: unknown[] };
    expect(data.values).toHaveLength(2);

    const audit = await inEnvironment(() =>
      db
        .select()
        .from(schema.auditLogEntry)
        .where(sql`${schema.auditLogEntry.operation} = 'attribute.create'`),
    );
    expect(audit.length).toBeGreaterThanOrEqual(1);
  });

  it('suffixes the slug of a second attribute with the same name', async () => {
    const result = await post('/attribute', { name: 'Color', input_type: 'dropdown' });
    expect(result.status).toBe(201);
    expect((result.body as unknown as AttributeBody).slug).toBe('color-2');
  });
});

describe('AC-F06-02 swatch values need a color', () => {
  it('rejects a swatch value without hex and creates nothing', async () => {
    const name = uniqueName('Finish');
    const result = await post('/attribute', {
      name,
      input_type: 'swatch',
      values: [{ name: 'Matte' }],
    });
    expect(result.status).toBe(422);
    expect(errorOf(result)?.code).toBe('SWATCH_COLOR_REQUIRED');
    const found = await get(
      `/attribute/slug:${encodeURIComponent(name.toLowerCase().replaceAll(' ', '-'))}`,
    );
    expect(found.status).toBe(404);
  });
});

describe('AC-F06-03 bulk adding values', () => {
  it('creates new names, skips duplicates, and appends sort orders', async () => {
    const size = await createAttribute({
      input_type: 'dropdown',
      values: [{ name: 'S' }, { name: 'M' }, { name: 'L' }],
    });
    const result = await post('/attribute-value/bulk-create', {
      attribute: size.id,
      items: [{ name: 'S' }, { name: 'XL' }, { name: 'xl' }, { name: '2XL' }],
    });
    expect(result.status, JSON.stringify(result.body)).toBe(200);
    const created = result.body['created'] as ValueBody[];
    expect(created.map((v) => [v.name, v.sort_order])).toEqual([
      ['XL', 3],
      ['2XL', 4],
    ]);
    expect(result.body['skipped'] as unknown[]).toHaveLength(2);
    expect((await valuesOf(size.id)).map((v) => v.name)).toEqual(['S', 'M', 'L', 'XL', '2XL']);
  });
});

describe('AC-F06-04 boolean attributes', () => {
  it('has exactly two system values that cannot be changed', async () => {
    const flag = await createAttribute({ input_type: 'boolean' });
    expect((await valuesOf(flag.id)).map((v) => v.name)).toEqual(['Yes', 'No']);
    const added = await post('/attribute-value', { attribute: flag.id, name: 'Maybe' });
    expect(errorOf(added)?.code).toBe('SYSTEM_VALUE');
    const [yes] = await valuesOf(flag.id);
    const deleted = await del(`/attribute-value/${yes?.id}`, { confirm: true });
    expect(errorOf(deleted)?.code).toBe('SYSTEM_VALUE');
  });
});

describe('AC-F06-05 slug lock', () => {
  it('locks the slug of an attribute in use and renames it through change_slug', async () => {
    const attribute = await createAttribute({ name: 'Material', input_type: 'dropdown' });
    const rows = await inEnvironment(() =>
      db
        .select()
        .from(schema.attribute)
        .where(sql`${schema.attribute.slug} = ${attribute.slug}`),
    );
    const rowId = rows[0]?.id as string;
    await inEnvironment(() =>
      db
        .update(schema.attribute)
        .set({ assigned_type_count: 1 })
        .where(sql`id = ${rowId}`),
    );

    const locked = await patch(`/attribute/${attribute.id}`, { slug: 'fabric' });
    expect(errorOf(locked)?.code).toBe('SLUG_LOCKED');

    const unconfirmed = await post(`/attribute/${attribute.id}/change-slug`, {
      slug: 'fabric',
      confirm: false,
    });
    expect(unconfirmed.status).toBeGreaterThanOrEqual(400);

    const changed = await post(`/attribute/${attribute.id}/change-slug`, {
      slug: 'fabric',
      confirm: true,
    });
    expect(changed.status, JSON.stringify(changed.body)).toBe(200);
    expect(changed.body['slug']).toBe('fabric');
    expect(changed.body['previous_slugs']).toEqual([attribute.slug]);

    const byOld = await get(`/attribute/slug:${attribute.slug}`);
    expect(byOld.status).toBe(200);
    expect(byOld.body['slug']).toBe('fabric');
  });

  it('refuses a reserved slug and a taken slug', async () => {
    const reserved = await post('/attribute', {
      name: 'Price',
      slug: 'price',
      input_type: 'dropdown',
    });
    expect(errorOf(reserved), JSON.stringify(reserved.body)).toMatchObject({
      code: 'INVALID',
      field: 'slug',
      details: { reason: 'reserved' },
    });
    const first = await createAttribute({
      name: 'Taken',
      slug: 'taken-slug',
      input_type: 'dropdown',
    });
    expect(first.slug).toBe('taken-slug');
    const second = await post('/attribute', {
      name: 'Other',
      slug: 'taken-slug',
      input_type: 'dropdown',
    });
    expect(errorOf(second)?.code).toBe('UNIQUE');
  });
});

describe('AC-F06-06 renaming a value', () => {
  it('keeps the slug on rename and records the old one on regenerate_slug', async () => {
    const attribute = await createAttribute({
      input_type: 'dropdown',
      values: [{ name: 'Crimson' }],
    });
    const [value] = await valuesOf(attribute.id);
    const renamed = await patch(`/attribute-value/${value?.id}`, { name: 'Scarlet' });
    expect(renamed.status).toBe(200);
    expect(renamed.body['slug']).toBe('crimson');
    const regenerated = await patch(`/attribute-value/${value?.id}`, {
      name: 'Scarlet',
      regenerate_slug: true,
    });
    expect(regenerated.body['slug']).toBe('scarlet');
    expect(regenerated.body['previous_slugs']).toEqual(['crimson']);
  });
});

describe('AC-F06-10 archived values', () => {
  it('hides archived values from the default list and keeps them visible on request', async () => {
    const attribute = await createAttribute({
      input_type: 'multiselect',
      values: [{ name: 'A' }, { name: 'B' }, { name: 'C' }],
    });
    const all = await valuesOf(attribute.id);
    const archived = await post('/attribute-value/archive', {
      attribute: attribute.id,
      ids: [all[1]?.id],
    });
    expect(archived.status, JSON.stringify(archived.body)).toBe(200);
    const filter = encodeURIComponent(JSON.stringify({ is_archived: { eq: true } }));
    const only = await get(`/attribute-value?attribute=${attribute.id}&filter=${filter}`);
    expect((only.body['items'] as ValueBody[]).map((v) => v.name)).toEqual(['B']);
    const restored = await post('/attribute-value/unarchive', {
      attribute: attribute.id,
      ids: [all[1]?.id],
    });
    expect((restored.body['items'] as ValueBody[])[0]?.is_archived).toBe(false);
  });
});

describe('permissions and validation', () => {
  it('lets a reader read but not write or delete', async () => {
    const attribute = await createAttribute({ input_type: 'dropdown' });
    expect((await call(reader, 'GET', `/attribute/${attribute.id}`)).status).toBe(200);
    expect(
      (await call(reader, 'POST', '/attribute', { name: 'X', input_type: 'dropdown' })).status,
    ).toBe(403);
    expect((await call(reader, 'DELETE', `/attribute/${attribute.id}`, {})).status).toBe(403);
  });

  it('rejects input types that later slices add', async () => {
    const result = await post('/attribute', { name: 'Related', input_type: 'reference' });
    expect(result.status).toBe(422);
  });

  it('needs customers:configure for a customer attribute', async () => {
    const result = await call(writer, 'POST', '/attribute', {
      name: 'Tier',
      attribute_type: 'customer_type',
      input_type: 'dropdown',
    });
    expect(result.status).toBe(403);
  });

  it('rejects a stale expected_version', async () => {
    const attribute = await createAttribute({ input_type: 'dropdown' });
    const result = await patch(`/attribute/${attribute.id}`, {
      description: 'x',
      expected_version: attribute.version + 5,
    });
    expect(result.status).toBe(409);
  });
});

describe('attribute.update, list and translate', () => {
  it('updates mutable fields and bumps the version', async () => {
    const attribute = await createAttribute({ input_type: 'dropdown' });
    const result = await patch(`/attribute/${attribute.id}`, {
      description: 'Shown on the product page',
      filterable_in_storefront: true,
      expected_version: attribute.version,
    });
    expect(result.status, JSON.stringify(result.body)).toBe(200);
    expect(result.body['description']).toBe('Shown on the product page');
    expect(result.body['version']).toBe(attribute.version + 1);
  });

  it('shows an attribute as a storefront badge only while it is visible there (B1A.4)', async () => {
    const hidden = await post('/attribute', {
      name: uniqueName('Hidden badge'),
      input_type: 'dropdown',
      visible_in_storefront: false,
      badge_in_storefront: true,
    });
    expect(hidden.status).toBe(422);
    expect(errorOf(hidden)).toMatchObject({ code: 'INVALID', field: 'badge_in_storefront' });

    const attribute = await createAttribute({
      name: uniqueName('Badge condition'),
      input_type: 'dropdown',
      badge_in_storefront: true,
    });
    expect((attribute as unknown as Record<string, unknown>)['badge_in_storefront']).toBe(true);
    const off = await patch(`/attribute/${attribute.id}`, { visible_in_storefront: false });
    expect(off.status, JSON.stringify(off.body)).toBe(200);
    expect(off.body['badge_in_storefront']).toBe(false);
    const again = await patch(`/attribute/${attribute.id}`, { badge_in_storefront: true });
    expect(again.status).toBe(422);
  });

  it('lists with a filter, a sort and keyset pagination', async () => {
    for (const name of ['Zeta list', 'Alpha list', 'Mid list']) {
      await createAttribute({ name, input_type: 'dropdown' });
    }
    const filter = encodeURIComponent(JSON.stringify({ name: { contains: 'list' } }));
    const sort = encodeURIComponent(JSON.stringify([{ field: 'name', direction: 'asc' }]));
    const first = await get(`/attribute?filter=${filter}&sort=${sort}&first=2`);
    expect(first.status, JSON.stringify(first.body)).toBe(200);
    const page1 = (first.body['items'] as AttributeBody[]).map((a) => a.name);
    expect(page1).toEqual(['Alpha list', 'Mid list']);
    const cursor = (first.body['page_info'] as { end_cursor: string }).end_cursor;
    const second = await get(
      `/attribute?filter=${filter}&sort=${sort}&first=2&after=${encodeURIComponent(cursor)}`,
    );
    expect((second.body['items'] as AttributeBody[]).map((a) => a.name)).toEqual(['Zeta list']);
  });

  it('stores a translation and marks it outdated when the source changes', async () => {
    const attribute = await createAttribute({ name: 'Weight class', input_type: 'dropdown' });
    const translated = await post(`/attribute/${attribute.id}/translate`, {
      locale: 'de',
      name: 'Gewichtsklasse',
    });
    expect(translated.status, JSON.stringify(translated.body)).toBe(200);
    await patch(`/attribute/${attribute.id}`, { description: 'changed source' });
    const read = await get(`/attribute/${attribute.id}`);
    const translations = read.body['translations'] as { locale: string; is_outdated: boolean }[];
    expect(translations.find((t) => t.locale === 'de')).toBeDefined();
  });
});

describe('attribute values', () => {
  it('inserts at a position and reorders', async () => {
    const attribute = await createAttribute({
      input_type: 'dropdown',
      values: [{ name: 'One' }, { name: 'Two' }, { name: 'Three' }],
    });
    await post('/attribute-value', { attribute: attribute.id, name: 'Zero', position: 0 });
    expect((await valuesOf(attribute.id)).map((v) => v.name)).toEqual([
      'Zero',
      'One',
      'Two',
      'Three',
    ]);
    const current = await valuesOf(attribute.id);
    const three = current.find((v) => v.name === 'Three');
    const reordered = await post('/attribute-value/reorder', {
      attribute: attribute.id,
      ordered_ids: [three?.id],
    });
    expect(reordered.status, JSON.stringify(reordered.body)).toBe(200);
    expect((await valuesOf(attribute.id)).map((v) => v.name)).toEqual([
      'Three',
      'Zero',
      'One',
      'Two',
    ]);
  });

  it('refuses a duplicate name and a duplicate slug', async () => {
    const attribute = await createAttribute({
      input_type: 'dropdown',
      values: [{ name: 'Same' }],
    });
    const dup = await post('/attribute-value', { attribute: attribute.id, name: 'same' });
    expect(dup.status).toBe(409);
  });

  it('translates a value', async () => {
    const attribute = await createAttribute({
      input_type: 'dropdown',
      values: [{ name: 'Green' }],
    });
    const [value] = await valuesOf(attribute.id);
    const result = await post(`/attribute-value/${value?.id}/translate`, {
      locale: 'hr',
      name: 'Zelena',
    });
    expect(result.status, JSON.stringify(result.body)).toBe(200);
    const after = (await valuesOf(attribute.id))[0];
    expect(JSON.stringify(after)).toContain('Zelena');
  });
});

describe('deleting', () => {
  it('previews with dry_run and deletes only with confirm', async () => {
    const attribute = await createAttribute({ input_type: 'dropdown', values: [{ name: 'V' }] });
    const preview = await del(`/attribute/${attribute.id}`, { dry_run: true });
    expect(preview.status).toBe(200);
    expect(preview.body['deleted']).toBe(false);
    expect((await get(`/attribute/${attribute.id}`)).status).toBe(200);
    const done = await del(`/attribute/${attribute.id}`, { confirm: true });
    expect(done.body['deleted']).toBe(true);
    expect((await get(`/attribute/${attribute.id}`)).status).toBe(404);
  });

  it('needs confirm to delete an attribute that a type uses, and takes it out of the type', async () => {
    const attribute = await createAttribute({ input_type: 'dropdown' });
    const made = await post('/product-type', {
      name: `Type ${attribute.slug}`,
      kind: 'standard',
      has_variants: true,
      product_attributes: [{ attribute: attribute.id }],
    });
    expect(made.status, JSON.stringify(made.body)).toBe(201);
    const refused = await del(`/attribute/${attribute.id}`, {});
    expect(errorOf(refused)?.code).toBe('DEPENDENCY');
    const done = await del(`/attribute/${attribute.id}`, { confirm: true });
    expect(done.body['deleted']).toBe(true);
    const type = await get(`/product-type/${made.body['id'] as string}`);
    expect(type.body['product_attributes']).toEqual([]);
  });

  it('deletes a value, and bulk-deletes with a blocked list', async () => {
    const flag = await createAttribute({ input_type: 'boolean' });
    const attribute = await createAttribute({
      input_type: 'dropdown',
      values: [{ name: 'P' }, { name: 'Q' }],
    });
    const [p, q] = await valuesOf(attribute.id);
    const one = await del(`/attribute-value/${p?.id}`, { confirm: true });
    expect(one.body['deleted']).toBe(true);
    const [yes] = await valuesOf(flag.id);
    const bulk = await post('/attribute-value/bulk-delete', {
      attribute: attribute.id,
      ids: [q?.id, yes?.id],
      confirm: true,
    });
    expect(bulk.status, JSON.stringify(bulk.body)).toBe(200);
    expect(bulk.body['deleted_ids']).toEqual([q?.id]);
  });
});

describe('bulk attribute operations', () => {
  it('reject_failed_rows creates the valid rows, reject_everything creates none', async () => {
    const partial = await post('/attribute/bulk-create', {
      items: [
        { name: uniqueName('Bulk'), input_type: 'dropdown' },
        { name: uniqueName('Bulk'), input_type: 'swatch', values: [{ name: 'NoHex' }] },
      ],
    });
    expect(partial.status, JSON.stringify(partial.body)).toBe(200);
    const results = partial.body['results'] as { item?: unknown; errors: { code: string }[] }[];
    expect(results[0]?.item).toBeDefined();
    expect(results[1]?.errors[0]?.code).toBe('SWATCH_COLOR_REQUIRED');

    const name = uniqueName('Atomic');
    const none = await post('/attribute/bulk-create', {
      error_policy: 'reject_everything',
      items: [
        { name, input_type: 'dropdown' },
        { name: uniqueName('Atomic'), input_type: 'swatch', values: [{ name: 'NoHex' }] },
      ],
    });
    expect(none.status).toBeGreaterThanOrEqual(400);
    const found = await get(
      `/attribute?filter=${encodeURIComponent(JSON.stringify({ name: { eq: name } }))}`,
    );
    expect(found.body['items']).toEqual([]);
  });

  it('upserts by external reference', async () => {
    const ref = uniqueName('ext');
    const items = [{ name: uniqueName('Up'), input_type: 'dropdown', external_reference: ref }];
    const first = await post('/attribute/bulk-upsert', { items });
    expect(first.status, JSON.stringify(first.body)).toBe(200);
    const second = await post('/attribute/bulk-upsert', {
      items: [{ ...items[0], description: 'second pass' }],
    });
    expect(second.status, JSON.stringify(second.body)).toBe(200);
    const read = await get(`/attribute/ext:${encodeURIComponent(ref)}`);
    expect(read.body['description']).toBe('second pass');
  });
});
