import 'reflect-metadata';
import { decodePublicId, encodePublicId } from '@commerce/contracts';
import { closeDatabase, configureDatabase, db, newId, runInScope, schema, sql } from '@commerce/db';
import { startTestDatabase, type TestDatabase } from '@commerce/db/testing';
import { ensureEventPartitions, seedEventTypes } from '@commerce/events';
import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { generateToken, hashToken, type EnvironmentKeyKind } from '../src/api-keys/token.js';
import { createApp } from '../src/app.js';
import {
  type ReferenceOwner,
  collectOrphanReferenceRows,
  ensureReferenceRows,
  publicTargetId,
  purgeReferenceTargets,
  refreshReferenceRows,
  syncContext,
  validateReferences,
  visibleTargets,
} from '../src/attributes/references.js';
import {
  NoReferenceTargets,
  type ReferenceEntity,
  type ReferenceTarget,
  type ReferenceTargets,
} from '../src/attributes/ports.js';

import type { OperationContext } from '../src/gateway/handlers.js';
import { DEVELOPMENT_API_KEY_PEPPER } from '../src/config.js';
import type { EnvironmentResolver, ResolvedEnvironment } from '../src/gateway/ports.js';

/**
 * F06.3: reference attributes over the API, reference validation (AC-F06-15), the shared rows
 * and their reaction to the targets (AC-F06-16), and what a shopper may see (AC-F06-50).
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

/** A product type for `reference_type_ids`, by raw id. */
async function productType(): Promise<string> {
  const made = await post('/product-type', { name: uniqueName('Type') });
  expect(made.status, JSON.stringify(made.body)).toBe(201);
  return decodePublicId('pty', made.body['id'] as string) as string;
}

async function createAttribute(body: Json): Promise<AttributeBody> {
  const result = await post('/attribute', { name: uniqueName('Attr'), ...body });
  expect(result.status, JSON.stringify(result.body)).toBe(201);
  return result.body as unknown as AttributeBody;
}

beforeAll(async () => {
  database = await startTestDatabase();
  configureDatabase({ appUrl: database.appUrl, platformUrl: database.platformUrl });
  await ensureEventPartitions();
  await seedEventTypes();
  await runInScope({ kind: 'platform' }, () =>
    db.insert(schema.organization).values({
      id: orgId,
      name: 'Org',
      slug: 'references-org',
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
    'page_types:write',
    'product_types:write',
  ]);
});

afterAll(async () => {
  await app.close().catch(() => undefined);
  await closeDatabase().catch(() => undefined);
  await database.stop();
});

class FakeTargets implements ReferenceTargets {
  readonly byId = new Map<string, ReferenceTarget>();
  readonly published = new Set<string>();
  add(
    entityType: ReferenceEntity,
    name: string,
    slug: string,
    extra: Partial<ReferenceTarget> = {},
  ) {
    const target: ReferenceTarget = {
      id: newId(),
      entityType,
      slug,
      name,
      typeId: null,
      productId: null,
      ...extra,
    };
    this.byId.set(target.id, target);
    return target;
  }
  resolve(entityType: ReferenceEntity, reference: string) {
    const found = [...this.byId.values()].find(
      (target) =>
        target.entityType === entityType &&
        (reference === publicTargetId(entityType, target.id) ||
          reference === `slug:${target.slug}`),
    );
    return Promise.resolve(found ?? null);
  }
  describe(_entityType: ReferenceEntity, ids: readonly string[]) {
    return Promise.resolve(
      new Map(
        ids.flatMap((id) =>
          this.byId.has(id) ? [[id, this.byId.get(id) as ReferenceTarget] as const] : [],
        ),
      ),
    );
  }
  visibleIn(_entityType: ReferenceEntity, ids: readonly string[]) {
    return Promise.resolve(new Set(ids.filter((id) => this.published.has(id))));
  }
  existingTypes(entityType: ReferenceEntity, typeIds: readonly string[]) {
    return new NoReferenceTargets().existingTypes(entityType, typeIds);
  }
}

const targets = new FakeTargets();
const operation = {
  requestId: 'req_test',
  environment: { id: env.id, organizationId: orgId, storeId },
  principal: { actor: { type: 'user', id: null } },
} as unknown as OperationContext;

type Row = typeof schema.attribute.$inferSelect;
async function rowOf(attribute: AttributeBody): Promise<Row> {
  const rows = await inEnvironment(() =>
    db
      .select()
      .from(schema.attribute)
      .where(sql`${schema.attribute.slug} = ${attribute.slug}`),
  );
  return rows[0] as Row;
}
const heldBy = (attr: Row) =>
  inEnvironment(() =>
    db
      .select()
      .from(schema.attributeValue)
      .where(sql`${schema.attributeValue.attribute_id} = ${attr.id}`),
  );
const eventsOf = (type: string) =>
  inEnvironment(() =>
    db
      .select()
      .from(schema.domainEvent)
      .where(sql`${schema.domainEvent.type} = ${type}`),
  );
const owner = { kind: 'product' as const, id: newId() };
const validate = (attr: Row, raw: unknown, who: ReferenceOwner = owner) =>
  validateReferences(
    { attribute: attr, field: 'attributes[0].reference', targets, owner: who },
    raw,
  );
async function errorFrom(promise: Promise<unknown>) {
  try {
    await promise;
  } catch (error) {
    return (error as { items: { code: string; details?: Json }[] }).items[0];
  }
  throw new Error('expected an error');
}

describe('reference attributes over the API', () => {
  it('needs an entity type and stores type filters with their public ids', async () => {
    const missing = await post('/attribute', {
      name: uniqueName('Ref'),
      input_type: 'reference',
    });
    expect(errorOf(missing)?.details).toMatchObject({ reason: 'required_for_reference' });

    const typeId = await productType();
    const created = await post('/attribute', {
      name: uniqueName('Accessories'),
      input_type: 'multi_reference',
      entity_type: 'product',
      reference_type_ids: [encodePublicId('pty', typeId)],
      input_config: { max_values: 5 },
    });
    expect(created.status, JSON.stringify(created.body)).toBe(201);
    expect(created.body['entity_type']).toBe('product');
    expect(created.body['reference_type_ids']).toEqual([encodePublicId('pty', typeId)]);
    expect(created.body['input_config']).toMatchObject({ max_values: 5, min_values: 0 });
    expect(created.body['storefront_search_weight']).toBe('low');

    const pageType = await post('/page-type', {
      name: uniqueName('Designer'),
      is_routable: false,
    });
    expect(pageType.status, JSON.stringify(pageType.body)).toBe(201);
    const page = await post('/attribute', {
      name: uniqueName('Designer'),
      input_type: 'reference',
      entity_type: 'page',
      reference_type_ids: [pageType.body['id']],
    });
    expect(page.status, JSON.stringify(page.body)).toBe(201);
    expect(page.body['reference_type_ids']).toEqual([pageType.body['id']]);
  });

  it('refuses type filters of the wrong kind and on entities without types', async () => {
    const typeId = newId();
    const wrongPrefix = await post('/attribute', {
      name: uniqueName('Ref'),
      input_type: 'reference',
      entity_type: 'page',
      reference_type_ids: [encodePublicId('pty', typeId)],
    });
    expect(errorOf(wrongPrefix)).toMatchObject({ field: 'reference_type_ids[0]' });
    const brand = await post('/attribute', {
      name: uniqueName('Ref'),
      input_type: 'reference',
      entity_type: 'brand',
      reference_type_ids: [encodePublicId('pty', typeId)],
    });
    expect(errorOf(brand)?.details).toMatchObject({ reason: 'not_applicable' });
    const notReference = await post('/attribute', {
      name: uniqueName('Plain'),
      input_type: 'dropdown',
      entity_type: 'product',
    });
    expect(errorOf(notReference)?.details).toMatchObject({ reason: 'not_applicable' });
  });

  it('BR-F06-41: customer attributes cannot reference categories or collections', async () => {
    const customers = await seedKey(['attributes:read', 'attributes:write', 'customers:configure']);
    for (const entity_type of ['category', 'collection']) {
      const result = await call(customers, 'POST', '/attribute', {
        name: uniqueName('Segment'),
        attribute_type: 'customer_type',
        input_type: 'reference',
        entity_type,
      });
      expect(errorOf(result)?.details, JSON.stringify(result.body)).toMatchObject({
        reason: 'not_allowed_for_customer_attribute',
      });
    }
    const product = await call(customers, 'POST', '/attribute', {
      name: uniqueName('Favourite'),
      attribute_type: 'customer_type',
      input_type: 'reference',
      entity_type: 'product',
    });
    expect(product.status, JSON.stringify(product.body)).toBe(201);
  });

  it('BR-F06-04: the entity type is fixed once a value row exists, the type filter is not', async () => {
    const attribute = await createAttribute({
      name: uniqueName('Related'),
      input_type: 'reference',
      entity_type: 'product',
    });
    const switched = await patch(`/attribute/${attribute.id}`, { entity_type: 'brand' });
    expect(switched.status, JSON.stringify(switched.body)).toBe(200);
    expect(switched.body['entity_type']).toBe('brand');

    const row = await rowOf(attribute);
    const brand = targets.add('brand', 'Acme', 'acme');
    await inEnvironment(() => ensureReferenceRows(operation, row, [brand]));
    const locked = await patch(`/attribute/${attribute.id}`, { entity_type: 'collection' });
    expect(errorOf(locked)?.details).toMatchObject({ reason: 'locked_by_values' });

    const typeA = encodePublicId('pty', await productType());
    const filtered = await createAttribute({
      name: uniqueName('Filtered'),
      input_type: 'reference',
      entity_type: 'product',
      reference_type_ids: [typeA],
    });
    const widened = await patch(`/attribute/${filtered.id}`, { reference_type_ids: [] });
    expect(widened.body['reference_type_ids']).toEqual([]);
  });
});

describe('validating a reference (§8.2)', () => {
  async function productAttribute(config: Json = {}, typeIds: string[] = []) {
    const created = await createAttribute({
      name: uniqueName('Accessories'),
      input_type: 'multi_reference',
      entity_type: 'product',
      input_config: config,
      reference_type_ids: typeIds.map((id) => encodePublicId('pty', id)),
    });
    return rowOf(created);
  }

  it('AC-F06-15: refuses a target of another type than the attribute allows', async () => {
    const accessory = await productType();
    const tshirt = newId();
    const attribute = await productAttribute({}, [accessory]);
    const strap = targets.add('product', 'Strap', 'strap', { typeId: accessory });
    const shirt = targets.add('product', 'T-shirt', 't-shirt', { typeId: tshirt });
    const ok = await validate(attribute, { ids: [publicTargetId('product', strap.id)] });
    expect(ok.map((target) => target.id)).toEqual([strap.id]);
    const error = await errorFrom(
      validate(attribute, { ids: [publicTargetId('product', shirt.id)] }),
    );
    expect(error?.code).toBe('REFERENCE_TARGET_NOT_ALLOWED');
  });

  it('resolves by id or slug, keeps the order, drops repeats and clears on empty input', async () => {
    const attribute = await productAttribute();
    const a = targets.add('product', 'A', 'a-order');
    const b = targets.add('product', 'B', 'b-order');
    const list = await validate(attribute, {
      ids: [`slug:${b.slug}`, publicTargetId('product', a.id), publicTargetId('product', b.id)],
    });
    expect(list.map((target) => target.id)).toEqual([b.id, a.id]);
    expect(await validate(attribute, { ids: [] })).toEqual([]);
    expect(await validate(attribute, null)).toEqual([]);
  });

  it('refuses unknown targets, malformed input and too many values', async () => {
    const attribute = await productAttribute({ max_values: 1 });
    const known = targets.add('product', 'Known', 'known-1');
    const other = targets.add('product', 'Other', 'other-1');
    expect((await errorFrom(validate(attribute, { ids: ['prd_missing'] })))?.code).toBe(
      'REFERENCE_TARGET_NOT_FOUND',
    );
    expect((await errorFrom(validate(attribute, { id: 'x' })))?.code).toBe('INVALID');
    expect(
      (
        await errorFrom(
          validate(attribute, {
            ids: [publicTargetId('product', known.id), publicTargetId('product', other.id)],
          }),
        )
      )?.details,
    ).toMatchObject({ max: 1 });
  });

  it('refuses a product that references itself unless the attribute allows it', async () => {
    const strict = await productAttribute();
    const loose = await productAttribute({ allow_self_reference: true });
    const self = targets.add('product', 'Self', 'self-1');
    const asSelf = { kind: 'product' as const, id: self.id };
    const raw = { ids: [publicTargetId('product', self.id)] };
    expect((await errorFrom(validate(strict, raw, asSelf)))?.code).toBe('SELF_REFERENCE');
    expect(await validate(loose, raw, asSelf)).toHaveLength(1);
  });

  it("treats a product's own variants as self references", async () => {
    const created = await createAttribute({
      name: uniqueName('Variants'),
      input_type: 'reference',
      entity_type: 'product_variant',
    });
    const attribute = await rowOf(created);
    const productId = newId();
    const sibling = targets.add('product_variant', 'Tee – M', 'tee-m', { productId });
    const other = targets.add('product_variant', 'Hat – M', 'hat-m', { productId: newId() });
    const forVariant = { kind: 'variant' as const, id: newId(), productId };
    expect(
      (
        await errorFrom(
          validate(attribute, { id: publicTargetId('product_variant', sibling.id) }, forVariant),
        )
      )?.code,
    ).toBe('SELF_REFERENCE');
    expect(
      await validate(attribute, { id: publicTargetId('product_variant', other.id) }, forVariant),
    ).toHaveLength(1);
  });
});

describe('shared reference rows', () => {
  it('are created lazily, once per target, and counted', async () => {
    const created = await createAttribute({
      name: uniqueName('Designer'),
      input_type: 'reference',
      entity_type: 'page',
    });
    const attribute = await rowOf(created);
    const stella = targets.add('page', 'Stella Studio', 'stella-studio');
    const twin = targets.add('page', 'Stella Studio Two', 'stella-studio');
    const [first] = await inEnvironment(() => ensureReferenceRows(operation, attribute, [stella]));
    expect(first).toMatchObject({
      name: 'Stella Studio',
      slug: 'stella-studio',
      reference_page_id: stella.id,
      value_kind: 'reference',
    });
    const again = await inEnvironment(() =>
      ensureReferenceRows(operation, attribute, [stella, twin]),
    );
    expect(again[0]?.id).toBe(first?.id);
    expect(again[1]?.slug).toBe('stella-studio-2');
    expect(await heldBy(attribute)).toHaveLength(2);
    expect((await rowOf(created)).value_count).toBe(2);
    const events = await eventsOf('attribute.value.created');
    expect(events.some((event) => (event.data as { source?: string }).source === 'reference')).toBe(
      true,
    );
  });
});

describe('reacting to the targets (§10.3)', () => {
  async function withRow(entity: ReferenceEntity, name: string, slug: string) {
    const created = await createAttribute({
      name: uniqueName('Ref'),
      input_type: 'reference',
      entity_type: entity,
    });
    const attribute = await rowOf(created);
    const target = targets.add(entity, name, slug);
    const [row] = await inEnvironment(() => ensureReferenceRows(operation, attribute, [target]));
    return { created, attribute, target, row: row as typeof schema.attributeValue.$inferSelect };
  }
  const sync = syncContext(env.id, 'evt_sync');

  it('refreshes the cached name and slug and keeps the old slug', async () => {
    const { target, attribute, row } = await withRow('collection', 'Summer', 'summer');
    const renamed = { ...target, name: 'Summer 2027', slug: 'summer-2027' };
    const changed = await inEnvironment(() => refreshReferenceRows(sync, 'collection', [renamed]));
    expect(changed).toHaveLength(1);
    expect(changed[0]).toMatchObject({
      id: row.id,
      name: 'Summer 2027',
      slug: 'summer-2027',
      previous_slugs: ['summer'],
      version: row.version + 1,
    });
    // Nothing changed the second time, so nothing is written or emitted.
    expect(await inEnvironment(() => refreshReferenceRows(sync, 'collection', [renamed]))).toEqual(
      [],
    );
    const events = (await eventsOf('attribute.value.updated')).filter(
      (event) =>
        (event.data as { value: { id: string } }).value.id === encodePublicId('atv', row.id),
    );
    expect(events).toHaveLength(1);
    expect(events[0]?.changes).toMatchObject({ name: ['Summer', 'Summer 2027'] });
    expect((await heldBy(attribute))[0]?.slug).toBe('summer-2027');
  });

  it('AC-F06-16: a purged target takes its shared row with it', async () => {
    const { target, created, row } = await withRow('product', 'Doomed', 'doomed');
    expect((await rowOf(created)).value_count).toBe(1);
    const removed = await inEnvironment(() => purgeReferenceTargets(sync, 'product', [target.id]));
    expect(removed).toBe(1);
    expect(await heldBy(await rowOf(created))).toHaveLength(0);
    expect((await rowOf(created)).value_count).toBe(0);
    const deleted = (await eventsOf('attribute.value.deleted')).find(
      (event) =>
        (event.data as { value: { id: string } }).value.id === encodePublicId('atv', row.id),
    );
    expect(deleted?.data).toMatchObject({
      reason: 'reference_target_deleted',
      value: { name: 'Doomed', slug: 'doomed' },
      attribute: { id: created.id },
    });
    expect(await inEnvironment(() => purgeReferenceTargets(sync, 'product', [target.id]))).toBe(0);
  });

  it('sweeps rows no owner holds and leaves the ones in use or still fresh', async () => {
    const unused = await withRow('brand', 'Unused', 'unused');
    const used = await withRow('brand', 'Used', 'used');
    const fresh = await withRow('brand', 'Fresh', 'fresh');
    await inEnvironment(async () => {
      await db.execute(
        sql`update attribute_value set created_at = now() - interval '3 days' where id in (${unused.row.id}, ${used.row.id})`,
      );
      await db.execute(sql`update attribute_value set usage_count = 2 where id = ${used.row.id}`);
    });
    const swept = await inEnvironment(() => collectOrphanReferenceRows(sync));
    expect(swept).toBeGreaterThanOrEqual(1);
    expect(await heldBy(unused.attribute)).toHaveLength(0);
    expect(await heldBy(used.attribute)).toHaveLength(1);
    expect(await heldBy(fresh.attribute)).toHaveLength(1);
    const reasons = (await eventsOf('attribute.value.deleted'))
      .filter(
        (event) =>
          (event.data as { value: { id: string } }).value.id ===
          encodePublicId('atv', unused.row.id),
      )
      .map((event) => (event.data as { reason: string }).reason);
    expect(reasons).toEqual(['gc']);
  });
});

describe('what a shopper sees (BR-F06-39)', () => {
  it('AC-F06-50: leaves out a referenced page that is not published', async () => {
    const live = targets.add('page', 'Live', 'live-page');
    const draft = targets.add('page', 'Draft', 'draft-page');
    targets.published.add(live.id);
    const shown = await visibleTargets(targets, 'page', [draft, live], 'web');
    expect(shown.map((target) => target.slug)).toEqual(['live-page']);
    expect(await visibleTargets(targets, 'page', [], 'web')).toEqual([]);
  });
});
