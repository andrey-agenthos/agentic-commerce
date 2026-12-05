import 'reflect-metadata';
import { encodePublicId } from '@commerce/contracts';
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
 * F06.4: attribute groups over the API: CRUD, order, the family rule, the fallback on delete,
 * translations, permissions and events.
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
let customers: string;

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
const errorOf = (result: ApiResult) =>
  (result.body['errors'] as { code: string; field?: string; details?: Json }[])[0];

const inEnvironment = <T>(fn: () => Promise<T>) =>
  runInScope({ kind: 'environment', organizationId: orgId, environmentId: env.id }, fn);

let counter = 0;
/** A unique attribute name, so tests do not collide on slugs. */
const uniqueName = (base: string) => `${base} ${String((counter += 1))}`;

beforeAll(async () => {
  database = await startTestDatabase();
  configureDatabase({ appUrl: database.appUrl, platformUrl: database.platformUrl });
  await ensureEventPartitions();
  await seedEventTypes();
  await runInScope({ kind: 'platform' }, () =>
    db.insert(schema.organization).values({
      id: orgId,
      name: 'Org',
      slug: 'groups-org',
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
  writer = await seedKey(['attributes:read', 'attributes:write', 'attributes:delete']);
  reader = await seedKey(['attributes:read']);
  customers = await seedKey(['attributes:read', 'attributes:write', 'customers:configure']);
});

afterAll(async () => {
  await app.close().catch(() => undefined);
  await closeDatabase().catch(() => undefined);
  await database.stop();
});

type GroupBody = {
  id: string;
  name: string;
  slug: string;
  description: string | null;
  sort_order: number;
  applies_to: string;
  attribute_count: number;
  version: number;
  translations: { locale: string; name: string | null; is_outdated: boolean }[];
};

const get = (url: string) => call(writer, 'GET', url);
const del = (url: string) => call(writer, 'DELETE', url, {});
async function createGroup(body: Json = {}): Promise<GroupBody> {
  const result = await post('/attribute-group', { name: uniqueName('Group'), ...body });
  expect(result.status, JSON.stringify(result.body)).toBe(201);
  return result.body as unknown as GroupBody;
}
const names = (result: ApiResult) =>
  (result.body['items'] as GroupBody[]).map((group) => group.name);
const eventsOf = (type: string) =>
  inEnvironment(() =>
    db
      .select()
      .from(schema.domainEvent)
      .where(sql`${schema.domainEvent.type} = ${type}`),
  );

describe('attribute_group.create and update', () => {
  it('creates a group with the spec defaults and a slug from the name', async () => {
    const group = await createGroup({ name: 'Fabric & Care' });
    expect(group).toMatchObject({
      name: 'Fabric & Care',
      slug: 'fabric-care',
      description: null,
      sort_order: 0,
      is_collapsed_by_default: false,
      visible_in_storefront: true,
      applies_to: 'product_type',
      attribute_count: 0,
      version: 1,
      translations: [],
    });
    expect(group.id).toMatch(/^atg_/);
  });

  it('keeps slugs unique: an explicit duplicate is refused, a derived one gets a suffix', async () => {
    const first = await createGroup({ name: 'Fit', slug: 'fit-slug' });
    const duplicate = await post('/attribute-group', { name: 'Other', slug: first.slug });
    expect(duplicate.status).toBe(409);
    expect(errorOf(duplicate)?.code).toBe('UNIQUE');
    const derived = await createGroup({ name: 'Fit slug' });
    expect(derived.slug).toBe('fit-slug-2');
    const bad = await post('/attribute-group', { name: 'Bad', slug: 'Not A Slug' });
    expect(errorOf(bad)?.details).toMatchObject({ reason: 'invalid_slug' });
  });

  it('updates fields, bumps the version and honours expected_version', async () => {
    const group = await createGroup({ description: 'Intro' });
    const changed = await patch(`/attribute-group/${group.id}`, {
      name: 'Renamed',
      description: null,
      is_collapsed_by_default: true,
      sort_order: 7,
      expected_version: group.version,
    });
    expect(changed.status, JSON.stringify(changed.body)).toBe(200);
    expect(changed.body).toMatchObject({
      name: 'Renamed',
      description: null,
      is_collapsed_by_default: true,
      sort_order: 7,
      version: group.version + 1,
    });
    const stale = await patch(`/attribute-group/${group.id}`, {
      name: 'Again',
      expected_version: group.version,
    });
    expect(stale.status).toBe(409);
    const bySlug = await patch(`/attribute-group/slug:${group.slug}`, { description: 'By slug' });
    expect(bySlug.body['description']).toBe('By slug');
  });

  it('reports created and updated through the outbox', async () => {
    const group = await createGroup();
    await patch(`/attribute-group/${group.id}`, { name: 'Event renamed' });
    const created = (await eventsOf('attribute_group.created')).find(
      (event) => (event.data as { id: string }).id === group.id,
    );
    expect(created?.data).toMatchObject({ name: group.name, slug: group.slug });
    expect(created?.data).not.toHaveProperty('private_metadata');
    const updated = (await eventsOf('attribute_group.updated')).find(
      (event) => (event.data as { id: string }).id === group.id,
    );
    expect(updated?.changes).toMatchObject({ name: [group.name, 'Event renamed'] });
  });
});

describe('attribute_group.list and reorder', () => {
  it('lists in group order, then by name, and filters', async () => {
    const tag = uniqueName('Order');
    const late = await createGroup({ name: `${tag} B`, sort_order: 20 });
    await createGroup({ name: `${tag} Z`, sort_order: 10 });
    await createGroup({ name: `${tag} A`, sort_order: 10, applies_to: 'page_type' });
    const all = await get(`/attribute-group?search=${encodeURIComponent(tag)}`);
    expect(names(all)).toEqual([`${tag} A`, `${tag} Z`, `${tag} B`]);
    const pages = await get(
      `/attribute-group?search=${encodeURIComponent(tag)}&filter=${encodeURIComponent(
        JSON.stringify({ applies_to: { eq: 'page_type' } }),
      )}&include_total=true`,
    );
    expect(names(pages)).toEqual([`${tag} A`]);
    expect(pages.body['total_count']).toBe(1);
    const paged = await get(`/attribute-group?search=${encodeURIComponent(tag)}&first=2`);
    const info = paged.body['page_info'] as { has_next_page: boolean; end_cursor: string };
    expect(info.has_next_page).toBe(true);
    const next = await get(
      `/attribute-group?search=${encodeURIComponent(tag)}&first=2&after=${info.end_cursor}`,
    );
    expect(names(next)).toEqual([late.name]);
  });

  it('reorders: the listed groups first, the rest after them', async () => {
    const tag = uniqueName('Reorder');
    const a = await createGroup({ name: `${tag} a`, sort_order: 100 });
    const b = await createGroup({ name: `${tag} b`, sort_order: 101 });
    const c = await createGroup({ name: `${tag} c`, sort_order: 102 });
    const result = await post('/attribute-group/reorder', {
      ordered_ids: [c.id, `slug:${a.slug}`],
    });
    expect(result.status, JSON.stringify(result.body)).toBe(200);
    const items = result.body['items'] as GroupBody[];
    const mine = items.filter((group) => group.name.startsWith(tag));
    expect(mine.map((group) => group.id)).toEqual([c.id, a.id, b.id]);
    // The listed groups are renumbered from 0 and the rest follow.
    expect(items.map((group) => group.sort_order)).toEqual(items.map((_, index) => index));
    const listed = await get(`/attribute-group?search=${encodeURIComponent(tag)}`);
    expect(names(listed)).toEqual([c.name, a.name, b.name]);
    const events = (await eventsOf('attribute_group.updated')).filter(
      (event) => (event.data as { id: string }).id === c.id,
    );
    expect(events.at(-1)?.changes).toMatchObject({ sort_order: [expect.any(Number), 0] });
  });

  it('refuses unknown or repeated groups and changes nothing', async () => {
    const group = await createGroup();
    const unknown = await post('/attribute-group/reorder', { ordered_ids: [group.id, 'atg_nope'] });
    expect(unknown.status).toBe(404);
    const repeated = await post('/attribute-group/reorder', {
      ordered_ids: [group.id, group.id],
    });
    expect(errorOf(repeated)?.details).toMatchObject({ reason: 'duplicate' });
  });
});

describe('groups and attributes', () => {
  it('shows the group on the attribute and counts it', async () => {
    const group = await createGroup();
    const attribute = await post('/attribute', {
      name: uniqueName('Material'),
      input_type: 'dropdown',
      group_id: group.id,
    });
    expect(attribute.status, JSON.stringify(attribute.body)).toBe(201);
    expect(attribute.body['group']).toEqual({ id: group.id, slug: group.slug, name: group.name });
    const listed = await get(`/attribute-group?search=${encodeURIComponent(group.name)}`);
    expect((listed.body['items'] as GroupBody[])[0]?.attribute_count).toBe(1);
    const filtered = await get(
      `/attribute?filter=${encodeURIComponent(JSON.stringify({ group_id: { eq: group.id } }))}`,
    );
    expect((filtered.body['items'] as { id: string }[]).map((item) => item.id)).toEqual([
      attribute.body['id'],
    ]);
  });

  it('refuses an unknown group', async () => {
    const result = await post('/attribute', {
      name: uniqueName('Orphan'),
      input_type: 'dropdown',
      group_id: encodePublicId('atg', newId()),
    });
    expect(result.status).toBe(404);
    expect(errorOf(result)?.field).toBe('group_id');
  });

  it('only accepts attributes of the families the group applies to', async () => {
    const productGroup = await createGroup({ applies_to: 'product_type' });
    const both = await createGroup({ applies_to: 'both' });
    const any = await createGroup({ applies_to: 'any' });
    const make = (attribute_type: string, group: GroupBody) =>
      call(customers, 'POST', '/attribute', {
        name: uniqueName('Fam'),
        attribute_type,
        input_type: 'plain_text',
        group_id: group.id,
      });
    expect(errorOf(await make('page_type', productGroup))?.details).toMatchObject({
      reason: 'group_not_applicable',
      applies_to: 'product_type',
      attribute_type: 'page_type',
    });
    expect((await make('page_type', both)).status).toBe(201);
    expect(errorOf(await make('customer_type', both))?.details).toMatchObject({
      reason: 'group_not_applicable',
    });
    expect((await make('customer_type', any)).status).toBe(201);
    expect((await make('product_type', productGroup)).status).toBe(201);
  });

  it('keeps a group from dropping a family its attributes still belong to', async () => {
    const group = await createGroup({ applies_to: 'any' });
    await call(customers, 'POST', '/attribute', {
      name: uniqueName('Segment'),
      attribute_type: 'customer_type',
      input_type: 'plain_text',
      group_id: group.id,
    });
    const refused = await patch(`/attribute-group/${group.id}`, { applies_to: 'product_type' });
    expect(errorOf(refused)?.details).toMatchObject({
      reason: 'in_use_by_attributes',
      attribute_types: ['customer_type'],
    });
    const narrowed = await patch(`/attribute-group/${group.id}`, { applies_to: 'customer_type' });
    expect(narrowed.status, JSON.stringify(narrowed.body)).toBe(200);
  });
});

describe('attribute_group.delete', () => {
  it('lets its attributes fall back to no group and reports how many', async () => {
    const group = await createGroup();
    const attributes = [] as Json[];
    for (let index = 0; index < 2; index += 1) {
      const made = await post('/attribute', {
        name: uniqueName('Held'),
        input_type: 'dropdown',
        group_id: group.id,
      });
      attributes.push(made.body);
    }
    const before = attributes[0] as { id: string; version: number };
    const deleted = await del(`/attribute-group/${group.id}`);
    expect(deleted.status, JSON.stringify(deleted.body)).toBe(200);
    expect(deleted.body).toEqual({ deleted: true, affected_attributes: 2 });
    const after = await get(`/attribute/${before.id}`);
    expect(after.body['group']).toBeNull();
    expect(after.body['version']).toBe(before.version + 1);
    expect(
      (await get(`/attribute-group?search=${encodeURIComponent(group.name)}`)).body['items'],
    ).toEqual([]);
    const event = (await eventsOf('attribute_group.deleted')).find(
      (item) => (item.data as { id: string }).id === group.id,
    );
    expect(event?.data).toMatchObject({
      slug: group.slug,
      name: group.name,
      affected_attributes: 2,
    });
    expect((await del(`/attribute-group/${group.id}`)).status).toBe(404);
  });
});

describe('attribute_group.translate', () => {
  it('stores a translation and marks it outdated once the source changes', async () => {
    const group = await createGroup({ name: 'Care', description: 'How to wash' });
    const translated = await post(`/attribute-group/${group.id}/translate`, {
      locale: 'bs',
      name: 'Njega',
      description: 'Kako prati',
    });
    expect(translated.status, JSON.stringify(translated.body)).toBe(200);
    expect(translated.body).toMatchObject({
      locale: 'bs',
      name: 'Njega',
      description: 'Kako prati',
      status: 'published',
      translated_by: 'human',
      is_outdated: false,
    });
    await patch(`/attribute-group/${group.id}`, { name: 'Care and wash' });
    const listed = await get(`/attribute-group?search=${encodeURIComponent('Care and wash')}`);
    expect((listed.body['items'] as GroupBody[])[0]?.translations).toEqual([
      expect.objectContaining({ locale: 'bs', name: 'Njega', is_outdated: true }),
    ]);
    const empty = await post(`/attribute-group/${group.id}/translate`, { locale: 'hr' });
    expect(errorOf(empty)?.details).toMatchObject({ reason: 'nothing_to_translate' });
  });
});

describe('permissions', () => {
  it('lets a reader list but not change, and needs attributes:delete to delete', async () => {
    const group = await createGroup();
    expect((await call(reader, 'GET', '/attribute-group')).status).toBe(200);
    expect((await call(reader, 'POST', '/attribute-group', { name: 'X' })).status).toBe(403);
    expect(
      (await call(reader, 'PATCH', `/attribute-group/${group.id}`, { name: 'Y' })).status,
    ).toBe(403);
    expect((await call(reader, 'DELETE', `/attribute-group/${group.id}`, {})).status).toBe(403);
    const writeOnly = await seedKey(['attributes:read', 'attributes:write']);
    expect((await call(writeOnly, 'DELETE', `/attribute-group/${group.id}`, {})).status).toBe(403);
  });
});
