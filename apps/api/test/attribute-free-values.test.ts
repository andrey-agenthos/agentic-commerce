import 'reflect-metadata';
import { encodePublicId } from '@commerce/contracts';
import { closeDatabase, configureDatabase, db, newId, runInScope, schema, sql } from '@commerce/db';
import { startTestDatabase, type TestDatabase } from '@commerce/db/testing';
import { ensureEventPartitions, seedEventTypes } from '@commerce/events';
import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { generateToken, hashToken, type EnvironmentKeyKind } from '../src/api-keys/token.js';
import { createApp } from '../src/app.js';
import type { OperationContext } from '../src/gateway/handlers.js';
import { saveOwnedValue } from '../src/attributes/owned.js';
import {
  UnverifiedAssets,
  UtcStoreContext,
  type AttributeAssets,
} from '../src/attributes/ports.js';
import { validateOwnedValue } from '../src/attributes/validation/validate.js';
import { DEVELOPMENT_API_KEY_PEPPER } from '../src/config.js';
import type { EnvironmentResolver, ResolvedEnvironment } from '../src/gateway/ports.js';

/**
 * F06.2 with a database: free-value attributes over the API (configuration, units, defaults),
 * owned value storage and uniqueness (AC-F06-17, AC-F06-18).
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
      slug: 'free-values-org',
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
});

afterAll(async () => {
  await app.close().catch(() => undefined);
  await closeDatabase().catch(() => undefined);
  await database.stop();
});

const store = new UtcStoreContext();
class PrivatePdfAssets implements AttributeAssets {
  private readonly stub = new UnverifiedAssets();
  lookup() {
    return this.stub.lookup();
  }
  recordUsage() {
    return this.stub.recordUsage();
  }
  recordFileUsage() {
    return this.stub.recordFileUsage();
  }
  importFromUrl() {
    return this.stub.importFromUrl();
  }
  lookupFile(id: string) {
    return Promise.resolve({
      id,
      status: 'ready' as const,
      mimeType: 'application/pdf',
      bytes: 10,
      filename: 'manual.pdf',
      kind: 'document' as const,
      isPrivate: true,
    });
  }
}
const usage: { value: string; asset: string | null }[] = [];
const files = {
  recordFileUsage(value: string, asset: string | null) {
    usage.push({ value, asset });
    return Promise.resolve();
  },
};
const operation = {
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
const save = (attr: Row, owner: string, raw: unknown, kind: 'product' | 'variant' = 'product') =>
  inEnvironment(async () => {
    const validated = await validateOwnedValue(
      {
        attribute: attr,
        field: `attributes[0].${attr.input_type}`,
        assets: new UnverifiedAssets(),
        store,
      },
      raw,
    );
    return saveOwnedValue(operation, attr, { kind, id: owner }, validated, files);
  });
const heldBy = (attr: Row) =>
  inEnvironment(() =>
    db
      .select()
      .from(schema.attributeValue)
      .where(sql`${schema.attributeValue.attribute_id} = ${attr.id}`),
  );

describe('creating free-value attributes', () => {
  it('stores the configuration with its defaults', async () => {
    const attribute = await createAttribute({
      name: 'Model code',
      input_type: 'plain_text',
      input_config: { max_length: 20, regex: '[A-Z0-9-]+', regex_message: 'Use upper-case code' },
    });
    const row = await rowOf(attribute);
    expect(row.input_config).toMatchObject({
      max_length: 20,
      trim: true,
      transform: 'none',
      regex_message: 'Use upper-case code',
    });
    expect(row.storefront_search_weight).toBe('low');
  });

  it('rejects unknown keys, unusable patterns and values on an owned type', async () => {
    const unknown = await post('/attribute', {
      name: uniqueName('Bad'),
      input_type: 'plain_text',
      input_config: { colour: 'red' },
    });
    expect(errorOf(unknown)).toMatchObject({ code: 'INVALID', field: 'input_config.colour' });
    const pattern = await post('/attribute', {
      name: uniqueName('Bad'),
      input_type: 'plain_text',
      input_config: { regex: '(?=a)b' },
    });
    expect(errorOf(pattern)).toMatchObject({
      field: 'input_config.regex',
      details: { reason: 'lookaround_not_supported' },
    });
    const values = await post('/attribute', {
      name: uniqueName('Bad'),
      input_type: 'email',
      values: [{ name: 'x' }],
    });
    expect(errorOf(values)?.details).toMatchObject({ reason: 'values_are_not_predefined' });
  });

  it('applies the unit rules of a numeric attribute', async () => {
    const good = await createAttribute({
      name: 'Screen size',
      input_type: 'numeric',
      unit_system: 'length',
      unit: 'in',
      input_config: { decimal_places: 1, display_unit_metric: 'cm' },
    });
    expect((await rowOf(good)).unit).toBe('in');
    const cases: [Json, string, string][] = [
      [{ unit_system: 'length', unit: 'kg' }, 'unit', 'unknown_unit'],
      [{ unit_system: 'length' }, 'unit', 'unit_required'],
      [{ unit_system: 'custom' }, 'unit_label', 'unit_label_required'],
      [{ unit_system: 'none', unit: 'in' }, 'unit', 'unit_not_applicable'],
      [
        { unit_system: 'length', unit: 'in', input_config: { display_unit_metric: 'kg' } },
        'input_config.display_unit_metric',
        'unknown_unit',
      ],
    ];
    for (const [extra, field, reason] of cases) {
      const result = await post('/attribute', {
        name: uniqueName('Num'),
        input_type: 'numeric',
        ...extra,
      });
      expect(errorOf(result), JSON.stringify(result.body)).toMatchObject({
        field,
        details: { reason },
      });
    }
    const custom = await createAttribute({
      name: uniqueName('Warranty'),
      input_type: 'numeric',
      unit_system: 'custom',
      unit_label: 'months',
    });
    expect((await rowOf(custom)).unit_label).toBe('months');
    const text = await post('/attribute', {
      name: uniqueName('Text'),
      input_type: 'plain_text',
      unit_system: 'length',
      unit: 'in',
    });
    expect(errorOf(text)?.details).toMatchObject({ reason: 'unit_not_applicable' });
  });

  it('creates every free type, and keeps files out of search', async () => {
    for (const type of ['rich_text', 'date', 'date_time', 'file', 'url', 'email']) {
      await createAttribute({ name: uniqueName(`Free ${type}`), input_type: type });
    }
    const search = await post('/attribute', {
      name: uniqueName('File'),
      input_type: 'file',
      storefront_search_weight: 'low',
    });
    expect(errorOf(search)?.details).toMatchObject({ reason: 'forced_none' });
    const unique = await post('/attribute', {
      name: uniqueName('Rich'),
      input_type: 'rich_text',
      is_unique: true,
    });
    expect(errorOf(unique)?.details).toMatchObject({ reason: 'unique_not_supported' });
  });
});

describe('default values of free types (BR-F06-07)', () => {
  it('validates a default like an assignment and stores it normalized', async () => {
    const attribute = await createAttribute({
      name: uniqueName('Weight'),
      input_type: 'numeric',
      unit_system: 'weight',
      unit: 'kg',
      input_config: { decimal_places: 2, min: '0' },
      default_value: { numeric: '1.50' },
    });
    expect((await rowOf(attribute)).default_value).toEqual({ numeric: '1.5' });
    const outOfRange = await post('/attribute', {
      name: uniqueName('Weight'),
      input_type: 'numeric',
      input_config: { min: '5' },
      default_value: { numeric: '1' },
    });
    expect(errorOf(outOfRange)).toMatchObject({
      code: 'VALUE_OUT_OF_RANGE',
      field: 'default_value',
    });
  });
  it('refuses a default on a unique attribute and a default of the wrong shape', async () => {
    const unique = await post('/attribute', {
      name: uniqueName('Code'),
      input_type: 'plain_text',
      is_unique: true,
      default_value: { plain_text: 'X' },
    });
    expect(errorOf(unique)?.details).toMatchObject({ reason: 'unique_attribute' });
    const shape = await post('/attribute', {
      name: uniqueName('Code'),
      input_type: 'plain_text',
      default_value: { numeric: '1' },
    });
    expect(errorOf(shape)?.details).toMatchObject({ reason: 'wrong_input_key' });
    const file = await post('/attribute', {
      name: uniqueName('Doc'),
      input_type: 'file',
      default_value: { file: { asset: 'x' } },
    });
    expect(errorOf(file)?.details).toMatchObject({ reason: 'not_allowed_for_type' });
  });
});

describe('owned value storage', () => {
  it('inserts, replaces and clears the value an owner holds', async () => {
    const attribute = await createAttribute({
      name: uniqueName('Origin'),
      input_type: 'plain_text',
    });
    const row = await rowOf(attribute);
    const owner = newId();
    const first = await save(row, owner, 'Portugal');
    expect(first).toMatchObject({ plain_text: 'Portugal', name: 'Portugal', slug: null });
    const second = await save(row, owner, 'Spain');
    expect(second?.id).toBe(first?.id);
    expect(second).toMatchObject({ plain_text: 'Spain', version: (first?.version ?? 0) + 1 });
    expect(await heldBy(row)).toHaveLength(1);
    expect(await save(row, owner, '  ')).toBeNull();
    expect(await heldBy(row)).toHaveLength(0);
  });

  it('stores every typed column', async () => {
    const numeric = await createAttribute({
      name: uniqueName('Screen'),
      input_type: 'numeric',
      unit_system: 'length',
      unit: 'in',
      input_config: { decimal_places: 1 },
    });
    const saved = await save(await rowOf(numeric), newId(), { value: '39.6', unit: 'cm' });
    expect(saved).toMatchObject({ name: '15.6 in' });
    expect(Number(saved?.numeric_value)).toBe(15.6);
    expect(Number(saved?.numeric_value_base)).toBeCloseTo(396.24, 9);

    const stamp = await createAttribute({ name: uniqueName('Release'), input_type: 'date_time' });
    const moment = await save(await rowOf(stamp), newId(), '2026-03-31T18:00:00+02:00');
    expect(moment?.date_time_value?.toISOString()).toBe('2026-03-31T16:00:00.000Z');

    const rich = await createAttribute({ name: uniqueName('Care'), input_type: 'rich_text' });
    const care = await save(await rowOf(rich), newId(), {
      blocks: [{ type: 'paragraph', data: { text: 'Machine wash <b>30°</b>' } }],
    });
    expect(care).toMatchObject({
      rich_text_plaintext: 'Machine wash 30°',
      name: 'Machine wash 30°',
    });
  });

  it('AC-F06-17: refuses a value another owner holds, and names that owner', async () => {
    const attribute = await createAttribute({
      name: uniqueName('Model code'),
      input_type: 'plain_text',
      is_unique: true,
    });
    const row = await rowOf(attribute);
    const a = newId();
    const b = newId();
    await save(row, a, 'AB-1');
    let error: { items?: { code: string; details?: Json }[] } | undefined;
    await save(row, b, 'ab-1 ').catch((caught: unknown) => {
      error = caught as typeof error;
    });
    expect(error?.items?.[0]?.code).toBe('ATTRIBUTE_VALUE_NOT_UNIQUE');
    expect(error?.items?.[0]?.details?.['conflicting_owner']).toMatchObject({
      type: 'product',
      id: encodePublicId('prd', a),
    });
    // The owner itself may save its own value again, and a different value is fine.
    await expect(save(row, a, 'AB-1')).resolves.toBeTruthy();
    await expect(save(row, b, 'AB-2')).resolves.toBeTruthy();
    // Uniqueness spans owner kinds: the same attribute on a variant still conflicts.
    await expect(save(row, newId(), 'ab-2', 'variant')).rejects.toBeTruthy();
  });

  it('records the usage of a file asset', async () => {
    const attribute = await createAttribute({
      name: uniqueName('Manual'),
      input_type: 'file',
      visible_in_storefront: false,
    });
    const row = await rowOf(attribute);
    const assets = new PrivatePdfAssets();
    const owner = newId();
    const asset = newId();
    const saved = await inEnvironment(async () => {
      const validated = await validateOwnedValue(
        {
          attribute: row,
          field: 'attributes[0].file',
          assets,
          store,
        },
        { asset: encodePublicId('ast', asset) },
      );
      return saveOwnedValue(operation, row, { kind: 'product', id: owner }, validated, files);
    });
    expect(saved).toMatchObject({ file_asset_id: asset, name: 'manual.pdf' });
    expect(usage.at(-1)).toEqual({ value: saved?.id, asset });
    await save(row, owner, null);
    expect(usage.at(-1)).toEqual({ value: saved?.id, asset: null });
  });
});

describe('is_unique on an attribute that holds values (AC-F06-18, BR-F06-06)', () => {
  it('fails with the duplicate groups, and succeeds once they are gone', async () => {
    const attribute = await createAttribute({
      name: uniqueName('Serial'),
      input_type: 'plain_text',
    });
    const row = await rowOf(attribute);
    const [a, b, c] = [newId(), newId(), newId()];
    await save(row, a, 'X-1');
    await save(row, b, 'x-1');
    await save(row, c, 'Y-2');

    const refused = await patch(`/attribute/${attribute.id}`, { is_unique: true });
    expect(refused.status).toBe(409);
    const error = errorOf(refused);
    expect(error?.code).toBe('ATTRIBUTE_VALUE_NOT_UNIQUE');
    const duplicates = error?.details?.['duplicates'] as {
      value: string;
      owners: { id: string }[];
    }[];
    expect(duplicates).toHaveLength(1);
    expect(duplicates[0]?.owners.map((owner) => owner.id).sort()).toEqual(
      [encodePublicId('prd', a), encodePublicId('prd', b)].sort(),
    );
    expect((await rowOf(attribute)).is_unique).toBe(false);

    await save(row, b, 'X-3');
    const accepted = await patch(`/attribute/${attribute.id}`, { is_unique: true });
    expect(accepted.status, JSON.stringify(accepted.body)).toBe(200);
    const keys = (await heldBy(row)).map((value) => value.unique_key).sort();
    expect(keys).toEqual(['x-1', 'x-3', 'y-2']);

    const off = await patch(`/attribute/${attribute.id}`, { is_unique: false });
    expect(off.status).toBe(200);
    expect((await heldBy(row)).every((value) => value.unique_key === null)).toBe(true);
  });
});

describe('changing the unit of an attribute that holds values', () => {
  it('is left to attribute.change_unit', async () => {
    const attribute = await createAttribute({
      name: uniqueName('Width'),
      input_type: 'numeric',
      unit_system: 'length',
      unit: 'cm',
    });
    const row = await rowOf(attribute);
    expect((await patch(`/attribute/${attribute.id}`, { unit: 'in' })).status).toBe(200);
    await save(await rowOf(attribute), newId(), '10');
    const refused = await patch(`/attribute/${attribute.id}`, { unit: 'mm' });
    expect(errorOf(refused)?.details).toMatchObject({ reason: 'use_change_unit' });
    expect(row.unit).toBe('cm');
  });
});
