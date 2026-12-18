import 'reflect-metadata';
import { decodePublicId, encodePublicId } from '@commerce/contracts';
import { closeDatabase, configureDatabase, db, newId, runInScope, schema, sql } from '@commerce/db';
import { startTestDatabase, type TestDatabase } from '@commerce/db/testing';
import { ensureEventPartitions, seedEventTypes } from '@commerce/events';
import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { generateToken, hashToken, type EnvironmentKeyKind } from '../src/api-keys/token.js';
import { createApp } from '../src/app.js';
import type { ProductTypeOwners } from '../src/attributes/ports.js';
import { renderVariantName } from '../src/attributes/templates.js';

import { DEVELOPMENT_API_KEY_PEPPER } from '../src/config.js';
import type { EnvironmentResolver, ResolvedEnvironment } from '../src/gateway/ports.js';

/**
 * F06.5: product types over the API: settings and kind rules, assigning attributes at both levels,
 * the variant options (AC-F06-23 to 26), the guards that depend on products (AC-F06-27 to 31) and
 * the name and SKU templates (AC-F06-34). Products and variants belong to F07, so a fake
 * `ProductTypeOwners` stands in for them.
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

/** The products and variants of the types, as F07 will report them. */
class FakeOwners implements ProductTypeOwners {
  readonly products = new Map<string, number>();
  readonly multiVariant = new Map<string, number>();
  readonly variants = new Map<string, number>();
  readonly held = new Map<string, number>();
  readonly collisions = new Map<string, string[]>();
  readonly defaults: { type: string; attribute: string; value: unknown }[] = [];
  readonly deleted: { type: string; attributes: string[]; level: string }[] = [];
  recomputed: string[] = [];
  productCounts(typeIds: readonly string[]) {
    return Promise.resolve(new Map(typeIds.map((id) => [id, this.products.get(id) ?? 0] as const)));
  }
  multiVariantProductCount(typeId: string) {
    return Promise.resolve(this.multiVariant.get(typeId) ?? 0);
  }
  variantCount(typeId: string) {
    return Promise.resolve(this.variants.get(typeId) ?? 0);
  }
  assignmentCount(typeId: string, attributeId: string, level: 'product' | 'variant') {
    return Promise.resolve(this.held.get(`${typeId}:${attributeId}:${level}`) ?? 0);
  }
  selectionCollisions(typeId: string, attributeId: string) {
    return Promise.resolve(this.collisions.get(`${typeId}:${attributeId}`) ?? []);
  }
  applySelectionDefault(typeId: string, attributeId: string, value: unknown) {
    this.defaults.push({ type: typeId, attribute: attributeId, value });
    return Promise.resolve();
  }
  deleteAssignments(typeId: string, attributes: readonly string[], level: 'product' | 'variant') {
    this.deleted.push({ type: typeId, attributes: [...attributes], level });
    return Promise.resolve();
  }
  recomputeSignatures(typeId: string) {
    this.recomputed.push(typeId);
    return Promise.resolve();
  }
}
const owners = new FakeOwners();

let database: TestDatabase;
let app: NestFastifyApplication;
let writer: string;
let reader: string;
let noProducts: string;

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
      name: `seed ${String(permissions.length)} ${generated.hint}`,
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
      slug: 'types-org',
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
    { environments, rateLimitStore: unlimited, attributes: { owners } },
  );
  await app.init();
  await app.listen({ port: 0, host: '0.0.0.0' });
  writer = await seedKey([
    'attributes:read',
    'attributes:write',
    'attributes:delete',
    'product_types:read',
    'product_types:write',
    'product_types:delete',
    'products:write',
  ]);
  reader = await seedKey(['product_types:read']);
  noProducts = await seedKey(['attributes:read', 'product_types:read', 'product_types:write']);
});

afterAll(async () => {
  await app.close().catch(() => undefined);
  await closeDatabase().catch(() => undefined);
  await database.stop();
});

type Json2 = Record<string, unknown>;
type AssignmentBody = {
  attribute: { id: string; slug: string; name: string; input_type: string };
  sort_order: number;
  group: { id: string; name: string } | null;
  value_required_override: boolean | null;
  is_key_spec?: boolean;
  effective_required: boolean;
  is_variant_selection?: boolean;
  selection_display?: string;
};
type TypeBody = {
  id: string;
  name: string;
  slug: string;
  kind: string;
  has_variants: boolean;
  is_shipping_required: boolean;
  track_inventory_default: boolean | null;
  default_weight_grams: string | null;
  variant_name_template: string | null;
  sku_template: string | null;
  variant_selection_count: number;
  product_count: number;
  external_reference: string | null;
  version: number;
  product_attributes: AssignmentBody[];
  variant_attributes: AssignmentBody[];
  warnings: { code: string; details?: Json2 }[];
  tax_class: { id: string } | null;
};
type AttributeRef = { id: string; slug: string; version: number; assigned_type_count: number };

const get = (url: string) => call(writer, 'GET', url);
const del = (url: string, token = writer) => call(token, 'DELETE', url, {});
const rawType = (type: { id: string }) => decodePublicId('pty', type.id) as string;
const rawAttribute = (attribute: { id: string }) => decodePublicId('atr', attribute.id) as string;
const slugsOf = (assignments: AssignmentBody[]) => assignments.map((a) => a.attribute.slug);
const eventsOf = (type: string) =>
  inEnvironment(() =>
    db
      .select()
      .from(schema.domainEvent)
      .where(sql`${schema.domainEvent.type} = ${type}`),
  );

async function attribute(input_type: string, extra: Json = {}): Promise<AttributeRef> {
  const result = await post('/attribute', {
    name: uniqueName(input_type),
    input_type,
    ...extra,
  });
  expect(result.status, JSON.stringify(result.body)).toBe(201);
  return result.body as unknown as AttributeRef;
}
async function createType(body: Json = {}): Promise<TypeBody> {
  const result = await post('/product-type', { name: uniqueName('Type'), ...body });
  expect(result.status, JSON.stringify(result.body)).toBe(201);
  return result.body as unknown as TypeBody;
}
const assignTo = (type: TypeBody, body: Json, token = writer) =>
  call(token, 'POST', `/product-type/${type.id}/assign-attributes`, body);
const unassign = (type: TypeBody, body: Json, token = writer) =>
  call(token, 'POST', `/product-type/${type.id}/unassign-attributes`, body);
const updateAssignment = (type: TypeBody, body: Json) =>
  call(writer, 'POST', `/product-type/${type.id}/update-attribute-assignment`, body);
const fresh = async (type: TypeBody) =>
  (await get(`/product-type/${type.id}`)).body as unknown as TypeBody;
const reasonOf = (result: ApiResult) => errorOf(result)?.details?.['reason'];

/** A type with Color (swatch) and Size (dropdown) as options, as in §3.1. */
async function apparel(extra: Json = {}) {
  const color = await attribute('swatch', { name: uniqueName('Color') });
  const size = await attribute('dropdown', { name: uniqueName('Size') });
  const type = await createType({
    variant_attributes: [
      { attribute: color.id, is_variant_selection: true, selection_display: 'swatch' },
      { attribute: size.id, is_variant_selection: true },
    ],
    ...extra,
  });
  return { type, color, size };
}

describe('product_type.create', () => {
  it('AC-F06-23: lists the options in axis order and counts them', async () => {
    const color = await attribute('swatch', { name: uniqueName('Color') });
    const size = await attribute('dropdown', { name: uniqueName('Size') });
    const material = await attribute('multiselect', { name: uniqueName('Material') });
    const type = await createType({
      name: 'T-shirt',
      description: 'Use for all short-sleeve tees',
      default_weight_grams: 180,
      product_attributes: [{ attribute: material.id, value_required_override: true }],
      variant_attributes: [
        { attribute: color.id, is_variant_selection: true, selection_display: 'swatch' },
        { attribute: size.id, is_variant_selection: true },
      ],
    });
    expect(type).toMatchObject({
      name: 'T-shirt',
      slug: 't-shirt',
      kind: 'standard',
      has_variants: true,
      is_shipping_required: true,
      default_weight_grams: '180.000',
      variant_selection_count: 2,
      product_count: 0,
      version: 1,
    });
    expect(slugsOf(type.variant_attributes)).toEqual([color.slug, size.slug]);
    expect(type.variant_attributes.map((a) => a.sort_order)).toEqual([0, 1]);
    expect(type.variant_attributes[0]).toMatchObject({
      is_variant_selection: true,
      selection_display: 'swatch',
      effective_required: true,
    });
    expect(type.product_attributes[0]).toMatchObject({
      value_required_override: true,
      effective_required: true,
    });
    const reread = await get(`/attribute/${color.id}`);
    expect(reread.body['assigned_type_count']).toBe(1);
  });

  it('applies the defaults of each kind (§6.4)', async () => {
    const standard = await createType();
    expect(standard).toMatchObject({ kind: 'standard', is_shipping_required: true });
    const card = await createType({ kind: 'gift_card' });
    expect(card.is_shipping_required).toBe(false);
    const physicalCard = await createType({ kind: 'gift_card', is_shipping_required: true });
    expect(physicalCard.is_shipping_required).toBe(true);
    const digital = await createType({ kind: 'digital' });
    expect(digital.is_shipping_required).toBe(false);
    const service = await createType({ kind: 'service' });
    expect(service).toMatchObject({ is_shipping_required: false, track_inventory_default: false });
  });

  it('refuses what the kind forbids', async () => {
    const shipping = await post('/product-type', {
      name: uniqueName('D'),
      kind: 'digital',
      is_shipping_required: true,
    });
    expect(errorOf(shipping)?.code).toBe('INVALID');
    expect(reasonOf(shipping)).toBe('shipping_not_allowed_for_kind');
    const tracking = await post('/product-type', {
      name: uniqueName('S'),
      kind: 'service',
      track_inventory_default: true,
    });
    expect(reasonOf(tracking)).toBe('tracking_not_allowed_for_kind');
  });

  it('keeps names (any case) and slugs unique', async () => {
    const first = await createType({ name: 'Hoodie' });
    const sameName = await post('/product-type', { name: 'hoodie' });
    expect(sameName.status).toBe(409);
    expect(errorOf(sameName)).toMatchObject({ code: 'UNIQUE', field: 'name' });
    const sameSlug = await post('/product-type', { name: uniqueName('Other'), slug: first.slug });
    expect(errorOf(sameSlug)).toMatchObject({ code: 'UNIQUE', field: 'slug' });
    const derived = await createType({ name: 'Hoodie!' });
    expect(derived.slug).toBe('hoodie-2');
  });

  it('only assigns product attributes, and options only where they can be options', async () => {
    const page = await attribute('plain_text', { attribute_type: 'page_type' });
    const mismatch = await post('/product-type', {
      name: uniqueName('M'),
      product_attributes: [{ attribute: page.id }],
    });
    expect(errorOf(mismatch)).toMatchObject({
      code: 'ATTRIBUTE_TYPE_MISMATCH',
      field: 'product_attributes[0].attribute',
    });
    const color = await attribute('swatch');
    const atProduct = await assignTo(await createType(), {
      level: 'product',
      items: [{ attribute: color.id, is_variant_selection: true }],
    });
    expect(reasonOf(atProduct)).toBe('selection_requires_variant_level');
    const noVariants = await post('/product-type', {
      name: uniqueName('N'),
      has_variants: false,
      variant_attributes: [{ attribute: color.id, is_variant_selection: true }],
    });
    expect(errorOf(noVariants)?.code).toBe('SELECTION_REQUIRES_VARIANTS');
    const unknown = await post('/product-type', {
      name: uniqueName('U'),
      variant_attributes: [{ attribute: 'atr_nope' }],
    });
    expect(unknown.status).toBe(404);
  });

  it('checks the templates against the options of the type (§8.13, §8.14)', async () => {
    const color = await attribute('swatch', { name: 'Tpl Color' });
    const make = (templates: Json) =>
      post('/product-type', {
        name: uniqueName('Tpl'),
        variant_attributes: [{ attribute: color.id, is_variant_selection: true }],
        ...templates,
      });
    const ok = await make({
      variant_name_template: '{tpl-color} - {sku}',
      sku_template: '{product_slug}-{tpl-color|upper|trunc:3}-{seq:3}',
    });
    expect(ok.status, JSON.stringify(ok.body)).toBe(201);
    const unknown = await make({ variant_name_template: '{tpl-color} / {fit}' });
    expect(errorOf(unknown)).toMatchObject({ code: 'INVALID', field: 'variant_name_template' });
    expect(errorOf(unknown)?.details).toMatchObject({ problem: 'unknown_token', token: 'fit' });
    expect(errorOf(await make({ sku_template: '{random:20}' }))?.details).toMatchObject({
      problem: 'invalid_argument',
    });
    expect(errorOf(await make({ sku_template: '{tpl-color|reverse}' }))?.details).toMatchObject({
      problem: 'unknown_modifier',
    });
    expect(errorOf(await make({ sku_template: '{attr:fit}' }))?.details).toMatchObject({
      problem: 'unknown_attribute',
    });
    expect(errorOf(await make({ variant_name_template: '{tpl-color' }))?.details).toMatchObject({
      problem: 'unbalanced_braces',
    });
  });
});

describe('assigning attributes', () => {
  it('AC-F06-26: an attribute sits at one level of a type', async () => {
    const material = await attribute('multiselect', { name: uniqueName('Material') });
    const type = await createType({ product_attributes: [{ attribute: material.id }] });
    const again = await assignTo(type, { level: 'variant', items: [{ attribute: material.id }] });
    expect(again.status).toBe(409);
    expect(errorOf(again)).toMatchObject({ code: 'ATTRIBUTE_ALREADY_ASSIGNED' });
    expect(errorOf(again)?.details).toMatchObject({ level: 'product' });
    const twice = await assignTo(type, {
      level: 'variant',
      items: [
        { attribute: `slug:${(await attribute('boolean')).slug}` },
        { attribute: material.id },
      ],
    });
    expect(errorOf(twice)?.code).toBe('ATTRIBUTE_ALREADY_ASSIGNED');
    // The database holds the line when a writer skips the check.
    const level = await inEnvironment(async () => {
      try {
        await db.insert(schema.productTypeVariantAttribute).values({
          environment_id: env.id,
          product_type_id: rawType(type),
          attribute_id: rawAttribute(material),
        });
        return 'inserted';
      } catch (error) {
        return String((error as { cause?: { constraint?: string } }).cause?.constraint ?? error);
      }
    });
    expect(level).toBe('product_type_attribute_level_exclusive');
  });

  it('adds at a position and keeps the order dense', async () => {
    const a = await attribute('plain_text');
    const b = await attribute('plain_text');
    const c = await attribute('plain_text');
    const type = await createType({
      product_attributes: [{ attribute: a.id }, { attribute: b.id }],
    });
    const result = await assignTo(type, {
      level: 'product',
      items: [{ attribute: c.id, position: 1 }],
    });
    expect(result.status, JSON.stringify(result.body)).toBe(200);
    const body = result.body as unknown as TypeBody;
    expect(slugsOf(body.product_attributes)).toEqual([a.slug, c.slug, b.slug]);
    expect(body.product_attributes.map((x) => x.sort_order)).toEqual([0, 1, 2]);
    expect(body.version).toBe(type.version + 1);
  });

  it('AC-F06-24: allows five options, not a sixth', async () => {
    const options = [];
    for (let i = 0; i < 6; i += 1) options.push(await attribute('dropdown'));
    const type = await createType({
      variant_attributes: options
        .slice(0, 5)
        .map((o) => ({ attribute: o.id, is_variant_selection: true })),
    });
    expect(type.variant_selection_count).toBe(5);
    const sixth = options[5] as AttributeRef;
    const assign = await assignTo(type, {
      level: 'variant',
      items: [{ attribute: sixth.id, is_variant_selection: true }],
    });
    expect(errorOf(assign)?.code).toBe('SELECTION_LIMIT_EXCEEDED');
    // As a plain variant attribute it fits, and turning it into an option does not.
    const plain = await assignTo(type, { level: 'variant', items: [{ attribute: sixth.id }] });
    expect(plain.status).toBe(200);
    const toggle = await updateAssignment(type, {
      attribute: sixth.id,
      is_variant_selection: true,
    });
    expect(errorOf(toggle)?.code).toBe('SELECTION_LIMIT_EXCEEDED');
    expect((await fresh(type)).variant_selection_count).toBe(5);
  });

  it('AC-F06-25: a multiselect cannot be an option', async () => {
    const multi = await attribute('multiselect');
    const type = await createType({ variant_attributes: [{ attribute: multi.id }] });
    const toggle = await updateAssignment(type, {
      attribute: multi.id,
      is_variant_selection: true,
    });
    expect(toggle.status).toBe(422);
    expect(errorOf(toggle)?.code).toBe('SELECTION_NOT_SUPPORTED_FOR_INPUT_TYPE');
    for (const input_type of ['dropdown', 'swatch', 'boolean', 'numeric']) {
      const eligible = await attribute(input_type);
      const result = await assignTo(type, {
        level: 'variant',
        items: [{ attribute: eligible.id, is_variant_selection: true }],
      });
      expect(result.status, `${input_type}: ${JSON.stringify(result.body)}`).toBe(200);
    }
  });

  it('keeps the display hint to what an option can show', async () => {
    const size = await attribute('dropdown');
    const type = await createType({ variant_attributes: [{ attribute: size.id }] });
    const plain = await updateAssignment(type, {
      attribute: size.id,
      selection_display: 'buttons',
    });
    expect(reasonOf(plain)).toBe('selection_display_requires_option');
    await updateAssignment(type, { attribute: size.id, is_variant_selection: true });
    const swatch = await updateAssignment(type, {
      attribute: size.id,
      selection_display: 'swatch',
    });
    expect(reasonOf(swatch)).toBe('swatch_display_needs_swatch_attribute');
    const buttons = await updateAssignment(type, {
      attribute: size.id,
      selection_display: 'buttons',
    });
    expect((buttons.body as unknown as TypeBody).variant_attributes[0]?.selection_display).toBe(
      'buttons',
    );
    const off = await updateAssignment(type, { attribute: size.id, is_variant_selection: false });
    expect((off.body as unknown as TypeBody).variant_attributes[0]).toMatchObject({
      is_variant_selection: false,
      selection_display: 'auto',
    });
  });

  it('BR-F06-23: a new option needs a value for the variants that exist', async () => {
    const { type } = await apparel();
    const fit = await attribute('dropdown', { name: uniqueName('Fit') });
    owners.variants.set(rawType(type), 3);
    owners.defaults.length = 0;
    const missing = await assignTo(type, {
      level: 'variant',
      items: [{ attribute: fit.id, is_variant_selection: true }],
    });
    expect(missing.status).toBe(422);
    expect(errorOf(missing)).toMatchObject({ code: 'SELECTION_REQUIRES_DEFAULT' });
    expect((await fresh(type)).variant_attributes).toHaveLength(2);
    const given = await assignTo(type, {
      level: 'variant',
      items: [{ attribute: fit.id, is_variant_selection: true }],
      default_value_for_existing: { [fit.id]: { id: 'atv_regular' } },
    });
    expect(given.status, JSON.stringify(given.body)).toBe(200);
    expect(owners.defaults).toEqual([
      { type: rawType(type), attribute: rawAttribute(fit), value: { id: 'atv_regular' } },
    ]);
    expect(owners.recomputed).toContain(rawType(type));
    owners.variants.delete(rawType(type));
  });

  it('takes a group override only from a group that fits product types', async () => {
    const group = await post('/attribute-group', {
      name: uniqueName('Care'),
      applies_to: 'product_type',
    });
    const pages = await post('/attribute-group', {
      name: uniqueName('Pages'),
      applies_to: 'page_type',
    });
    const material = await attribute('multiselect');
    const type = await createType({
      product_attributes: [{ attribute: material.id, group_id: group.body['id'] }],
    });
    expect(type.product_attributes[0]?.group).toMatchObject({ id: group.body['id'] });
    const wrong = await post('/product-type', {
      name: uniqueName('W'),
      product_attributes: [
        { attribute: (await attribute('plain_text')).id, group_id: pages.body['id'] },
      ],
    });
    expect(reasonOf(wrong)).toBe('group_not_applicable');
    const cleared = await updateAssignment(type, { attribute: material.id, group_id: null });
    expect((cleared.body as unknown as TypeBody).product_attributes[0]?.group).toBeNull();
  });

  it('reports a dry run without changing anything', async () => {
    const { type } = await apparel();
    const extra = await attribute('plain_text');
    owners.variants.set(rawType(type), 2);
    const report = await assignTo(type, {
      level: 'product',
      items: [{ attribute: extra.id }],
      dry_run: true,
    });
    expect(report.status, JSON.stringify(report.body)).toBe(200);
    expect(report.body).toMatchObject({
      operation: 'product_type.assign_attributes',
      blocked: false,
      execution: 'sync',
      affected: { product_types: 1, variants: 2 },
    });
    expect(await fresh(type)).toMatchObject({ product_attributes: [], version: type.version });
    const blocked = await assignTo(type, {
      level: 'variant',
      items: [{ attribute: (await attribute('dropdown')).id, is_variant_selection: true }],
      dry_run: true,
    });
    expect(blocked.body).toMatchObject({
      blocked: true,
      blocking_reasons: [{ code: 'SELECTION_REQUIRES_DEFAULT' }],
    });
    owners.variants.delete(rawType(type));
  });
});

describe('removing attributes', () => {
  it('removes them, closes the order up and frees the attribute', async () => {
    const [a, b, c] = [
      await attribute('plain_text'),
      await attribute('plain_text'),
      await attribute('plain_text'),
    ];
    const type = await createType({
      product_attributes: [{ attribute: a.id }, { attribute: b.id }, { attribute: c.id }],
    });
    expect((await get(`/attribute/${a.id}`)).body['assigned_type_count']).toBe(1);
    const result = await unassign(type, { attribute_ids: [`slug:${a.slug}`] });
    expect(result.status, JSON.stringify(result.body)).toBe(200);
    const body = result.body as unknown as TypeBody;
    expect(slugsOf(body.product_attributes)).toEqual([b.slug, c.slug]);
    expect(body.product_attributes.map((x) => x.sort_order)).toEqual([0, 1]);
    expect((await get(`/attribute/${a.id}`)).body['assigned_type_count']).toBe(0);
    const gone = await unassign(type, { attribute_ids: [a.id] });
    expect(gone.status).toBe(404);
  });

  it('BR-F06-29: values held by products are only deleted on confirm, with products:write', async () => {
    const material = await attribute('multiselect');
    const type = await createType({ product_attributes: [{ attribute: material.id }] });
    owners.held.set(`${rawType(type)}:${rawAttribute(material)}:product`, 40);
    owners.deleted.length = 0;
    const unconfirmed = await unassign(type, { attribute_ids: [material.id] });
    expect(unconfirmed.status).toBe(409);
    expect(errorOf(unconfirmed)).toMatchObject({ code: 'DEPENDENCY' });
    expect(errorOf(unconfirmed)?.details).toMatchObject({ assignments: 40 });
    const denied = await unassign(
      type,
      { attribute_ids: [material.id], confirm: true },
      noProducts,
    );
    expect(denied.status).toBe(403);
    expect(errorOf(denied)?.details).toMatchObject({ required: ['products:write'] });
    expect((await fresh(type)).product_attributes).toHaveLength(1);
    const preview = await unassign(type, { attribute_ids: [material.id], dry_run: true });
    expect(preview.body).toMatchObject({
      blocked: false,
      affected: { assignments: 40, owned_values_deleted: 40 },
    });
    expect((await fresh(type)).product_attributes).toHaveLength(1);
    owners.deleted.length = 0;
    const confirmed = await unassign(type, { attribute_ids: [material.id], confirm: true });
    expect(confirmed.status, JSON.stringify(confirmed.body)).toBe(200);
    expect(owners.deleted).toEqual([
      { type: rawType(type), attributes: [rawAttribute(material)], level: 'product' },
    ]);
  });

  it('AC-F06-28: an option that tells variants apart stays', async () => {
    const { type, size } = await apparel();
    owners.collisions.set(`${rawType(type)}:${rawAttribute(size)}`, ['prd_P']);
    const removal = await unassign(type, { attribute_ids: [size.id] });
    expect(removal.status).toBe(409);
    expect(errorOf(removal)).toMatchObject({ code: 'ATTRIBUTE_IN_USE_AS_SELECTION' });
    expect(errorOf(removal)?.details).toMatchObject({ products: ['prd_P'] });
    const toggle = await updateAssignment(type, {
      attribute: size.id,
      is_variant_selection: false,
    });
    expect(errorOf(toggle)?.code).toBe('ATTRIBUTE_IN_USE_AS_SELECTION');
    expect((await fresh(type)).variant_selection_count).toBe(2);
    owners.collisions.clear();
  });

  it('BR-F06-28: takes the option out of the name template and says so', async () => {
    const { type, color, size } = await apparel();
    const template = `{${color.slug}} / {${size.slug}}`;
    const set = await patch(`/product-type/${type.id}`, { variant_name_template: template });
    expect(set.status, JSON.stringify(set.body)).toBe(200);
    const removed = await unassign(type, { attribute_ids: [size.id] });
    expect(removed.status, JSON.stringify(removed.body)).toBe(200);
    const body = removed.body as unknown as TypeBody;
    expect(body.variant_name_template).toBe(`{${color.slug}}`);
    expect(body.warnings).toEqual([
      {
        code: 'variant_name_template_rewritten',
        details: { from: template, to: `{${color.slug}}` },
      },
    ]);
    expect(body.variant_selection_count).toBe(1);
    expect((await fresh(type)).warnings).toEqual([]);
  });
});

describe('product_type.update', () => {
  it('AC-F06-29: has_variants stays while a product has several variants', async () => {
    const { type } = await apparel({ variant_name_template: null });
    owners.multiVariant.set(rawType(type), 1);
    const blocked = await patch(`/product-type/${type.id}`, { has_variants: false });
    expect(blocked.status).toBe(409);
    expect(errorOf(blocked)).toMatchObject({ code: 'HAS_VARIANTS_CHANGE_BLOCKED' });
    expect(errorOf(blocked)?.details).toMatchObject({ count: 1 });
    owners.multiVariant.delete(rawType(type));
    owners.recomputed = [];
    const allowed = await patch(`/product-type/${type.id}`, { has_variants: false });
    expect(allowed.status, JSON.stringify(allowed.body)).toBe(200);
    const body = allowed.body as unknown as TypeBody;
    expect(body).toMatchObject({ has_variants: false, variant_selection_count: 0 });
    expect(body.variant_attributes.map((a) => a.is_variant_selection)).toEqual([false, false]);
    expect(owners.recomputed).toContain(rawType(type));
    const back = await patch(`/product-type/${type.id}`, { has_variants: true });
    expect((back.body as unknown as TypeBody).has_variants).toBe(true);
  });

  it('AC-F06-30: the kind is fixed once products exist, and forces what it forces', async () => {
    const locked = await createType();
    owners.products.set(rawType(locked), 10);
    const refused = await patch(`/product-type/${locked.id}`, { kind: 'digital' });
    expect(refused.status).toBe(409);
    expect(errorOf(refused)).toMatchObject({ code: 'KIND_LOCKED' });
    expect(errorOf(refused)?.details).toMatchObject({ product_count: 10 });
    expect(
      ((await get(`/product-type/${locked.id}`)).body as unknown as TypeBody).product_count,
    ).toBe(10);
    const empty = await createType();
    const shipped = await patch(`/product-type/${empty.id}`, {
      kind: 'digital',
      is_shipping_required: true,
    });
    expect(errorOf(shipped)?.code).toBe('INVALID');
    const digital = await patch(`/product-type/${empty.id}`, { kind: 'digital' });
    expect(digital.body).toMatchObject({ kind: 'digital', is_shipping_required: false });
    const service = await patch(`/product-type/${empty.id}`, { kind: 'service' });
    expect(service.body).toMatchObject({ kind: 'service', track_inventory_default: false });
  });

  it('changes the settings, the tax class and the defaults', async () => {
    const type = await createType();
    const taxClass = encodePublicId('txc', newId());
    const result = await patch(`/product-type/${type.id}`, {
      name: 'Renamed type',
      description: 'Guidance',
      tax_class_id: taxClass,
      default_weight_grams: 250.5,
      default_length_mm: 300,
      external_reference: 'erp-1',
      expected_version: type.version,
    });
    expect(result.status, JSON.stringify(result.body)).toBe(200);
    expect(result.body).toMatchObject({
      name: 'Renamed type',
      description: 'Guidance',
      tax_class: { id: taxClass, name: null },
      default_weight_grams: '250.500',
      default_length_mm: '300.00',
      external_reference: 'erp-1',
      version: type.version + 1,
    });
    const stale = await patch(`/product-type/${type.id}`, {
      description: 'x',
      expected_version: type.version,
    });
    expect(stale.status).toBe(409);
    const taken = await createType();
    const dup = await patch(`/product-type/${taken.id}`, { external_reference: 'erp-1' });
    expect(errorOf(dup)).toMatchObject({ code: 'UNIQUE', field: 'external_reference' });
    expect((await patch(`/product-type/${type.id}`, { tax_class_id: 'nope' })).status).toBe(422);
    const bySlug = await get(`/product-type/slug:${type.slug}`);
    expect(bySlug.body['id']).toBe(type.id);
    expect((await get('/product-type/ext:erp-1')).body['id']).toBe(type.id);
  });

  it('validates a new template against the options', async () => {
    const { type, color, size } = await apparel();
    const good = await patch(`/product-type/${type.id}`, {
      variant_name_template: `{${color.slug}} / {${size.slug}}`,
      sku_template: `{product_slug}-{${color.slug}|upper}-{seq:2}`,
    });
    expect(good.status, JSON.stringify(good.body)).toBe(200);
    const bad = await patch(`/product-type/${type.id}`, { variant_name_template: '{material}' });
    expect(errorOf(bad)).toMatchObject({ code: 'INVALID', field: 'variant_name_template' });
    expect((await fresh(type)).variant_name_template).toBe(`{${color.slug}} / {${size.slug}}`);
  });
});

describe('reordering, duplicating and listing', () => {
  it('BR-F06-30: reorders a level and with it the axes', async () => {
    const { type, color, size } = await apparel();
    const result = await call(writer, 'POST', `/product-type/${type.id}/reorder-attributes`, {
      level: 'variant',
      ordered_attribute_ids: [size.id],
    });
    expect(result.status, JSON.stringify(result.body)).toBe(200);
    expect(slugsOf((result.body as unknown as TypeBody).variant_attributes)).toEqual([
      size.slug,
      color.slug,
    ]);
    const wrongLevel = await call(writer, 'POST', `/product-type/${type.id}/reorder-attributes`, {
      level: 'product',
      ordered_attribute_ids: [size.id],
    });
    expect(reasonOf(wrongLevel)).toBe('not_assigned_at_level');
    const twice = await call(writer, 'POST', `/product-type/${type.id}/reorder-attributes`, {
      level: 'variant',
      ordered_attribute_ids: [size.id, size.id],
    });
    expect(reasonOf(twice)).toBe('duplicate');
    const events = await eventsOf('product_type.attributes_changed');
    const reordered = events.find(
      (event) =>
        (event.data as { product_type: { id: string }; reordered: { variant: boolean } })
          .product_type.id === type.id &&
        (event.data as { reordered: { variant: boolean } }).reordered.variant,
    );
    expect((reordered?.data as { selection_axes: string[] }).selection_axes).toEqual([
      size.id,
      color.id,
    ]);
  });

  it('duplicates settings and assignments, not products or the external reference', async () => {
    const { type, color } = await apparel({
      variant_name_template: null,
      external_reference: 'erp-copy',
      default_weight_grams: 100,
    });
    owners.products.set(rawType(type), 7);
    const result = await call(writer, 'POST', `/product-type/${type.id}/duplicate`, {
      name: 'Copy of apparel',
    });
    expect(result.status, JSON.stringify(result.body)).toBe(200);
    const copy = result.body as unknown as TypeBody;
    expect(copy).toMatchObject({
      name: 'Copy of apparel',
      slug: 'copy-of-apparel',
      default_weight_grams: '100.000',
      variant_selection_count: 2,
      product_count: 0,
      external_reference: null,
    });
    expect(slugsOf(copy.variant_attributes)).toEqual(slugsOf(type.variant_attributes));
    expect(copy.variant_attributes[0]).toMatchObject({
      is_variant_selection: true,
      selection_display: 'swatch',
    });
    expect((await get(`/attribute/${color.id}`)).body['assigned_type_count']).toBe(2);
    const again = await call(writer, 'POST', `/product-type/${type.id}/duplicate`, {
      name: 'copy of APPAREL',
    });
    expect(errorOf(again)?.code).toBe('UNIQUE');
  });

  it('lists in name order, filters and pages', async () => {
    const tag = uniqueName('Listed');
    await createType({ name: `${tag} b`, kind: 'digital' });
    await createType({ name: `${tag} a` });
    await createType({ name: `${tag} c`, has_variants: false });
    const all = await get(`/product-type?search=${encodeURIComponent(tag)}`);
    expect((all.body['items'] as TypeBody[]).map((t) => t.name)).toEqual([
      `${tag} a`,
      `${tag} b`,
      `${tag} c`,
    ]);
    const filter = (value: Json) => encodeURIComponent(JSON.stringify(value));
    const digital = await get(
      `/product-type?search=${encodeURIComponent(tag)}&filter=${filter({ kind: { eq: 'digital' } })}&include_total=true`,
    );
    expect((digital.body['items'] as TypeBody[]).map((t) => t.name)).toEqual([`${tag} b`]);
    expect(digital.body['total_count']).toBe(1);
    const flat = await get(
      `/product-type?search=${encodeURIComponent(tag)}&filter=${filter({ has_variants: { eq: false } })}`,
    );
    expect((flat.body['items'] as TypeBody[]).map((t) => t.name)).toEqual([`${tag} c`]);
    const first = await get(`/product-type?search=${encodeURIComponent(tag)}&first=2`);
    const cursor = (first.body['page_info'] as { end_cursor: string }).end_cursor;
    const next = await get(
      `/product-type?search=${encodeURIComponent(tag)}&first=2&after=${cursor}`,
    );
    expect((next.body['items'] as TypeBody[]).map((t) => t.name)).toEqual([`${tag} c`]);
  });
});

describe('product_type.delete', () => {
  it('AC-F06-31: keeps a type that has products', async () => {
    const type = await createType();
    owners.products.set(rawType(type), 12);
    const result = await del(`/product-type/${type.id}`);
    expect(result.status).toBe(409);
    expect(errorOf(result)).toMatchObject({ code: 'DEPENDENCY' });
    expect(errorOf(result)?.details).toMatchObject({ product_count: 12 });
    expect((await get(`/product-type/${type.id}`)).status).toBe(200);
  });

  it('deletes an empty type, frees its attributes and reports it', async () => {
    const material = await attribute('plain_text');
    const type = await createType({ product_attributes: [{ attribute: material.id }] });
    expect((await get(`/attribute/${material.id}`)).body['assigned_type_count']).toBe(1);
    const deleted = await del(`/product-type/${type.id}`);
    expect(deleted.body).toEqual({ deleted: true });
    expect((await get(`/product-type/${type.id}`)).status).toBe(404);
    expect((await get(`/attribute/${material.id}`)).body['assigned_type_count']).toBe(0);
    const event = (await eventsOf('product_type.deleted')).find(
      (item) => (item.data as { id: string }).id === type.id,
    );
    expect(event?.data).toMatchObject({ slug: type.slug, name: type.name });
  });

  it('deletes in bulk and reports the blocked ones', async () => {
    const free = await createType();
    const busy = await createType();
    owners.products.set(rawType(busy), 1);
    const result = await call(writer, 'POST', '/product-type/bulk-delete', {
      ids: [free.id, busy.id, 'pty_missing'],
    });
    expect(result.status, JSON.stringify(result.body)).toBe(200);
    expect(result.body).toEqual({
      deleted_ids: [free.id],
      blocked: [
        { id: busy.id, code: 'DEPENDENCY' },
        { id: 'pty_missing', code: 'NOT_FOUND' },
      ],
    });
  });
});

describe('events, audit and permissions', () => {
  it('reports every change through the outbox', async () => {
    const material = await attribute('plain_text');
    const type = await createType({ name: uniqueName('Evented') });
    await patch(`/product-type/${type.id}`, { description: 'Changed' });
    await assignTo(type, { level: 'product', items: [{ attribute: material.id }] });
    const created = (await eventsOf('product_type.created')).find(
      (event) => (event.data as { id: string }).id === type.id,
    );
    expect(created?.data).not.toHaveProperty('private_metadata');
    expect(created?.data).not.toHaveProperty('warnings');
    const updated = (await eventsOf('product_type.updated')).find(
      (event) => (event.data as { id: string }).id === type.id,
    );
    expect(updated?.changes).toMatchObject({ description: [null, 'Changed'] });
    const changed = (await eventsOf('product_type.attributes_changed')).find(
      (event) => (event.data as { product_type: { id: string } }).product_type.id === type.id,
    );
    expect(changed?.data).toMatchObject({
      added: [{ attribute_id: material.id, level: 'product', is_variant_selection: false }],
      selection_axes: [],
    });
  });

  it('lets a reader read, and needs product_types:write and :delete to change', async () => {
    const type = await createType();
    expect((await call(reader, 'GET', '/product-type')).status).toBe(200);
    expect((await call(reader, 'GET', `/product-type/${type.id}`)).status).toBe(200);
    expect((await call(reader, 'POST', '/product-type', { name: 'X' })).status).toBe(403);
    expect((await call(reader, 'PATCH', `/product-type/${type.id}`, { name: 'Y' })).status).toBe(
      403,
    );
    expect((await assignTo(type, { level: 'product', items: [] }, reader)).status).toBe(403);
    expect((await del(`/product-type/${type.id}`, noProducts)).status).toBe(403);
    expect((await del(`/product-type/${type.id}`, writer)).status).toBe(200);
  });

  it('marks up to six key specifications across both levels, kept on duplicate (B1A.4)', async () => {
    const product = await Promise.all(
      Array.from({ length: 5 }, () => attribute('numeric', { unit_system: 'none' })),
    );
    const weight = await attribute('numeric', { unit_system: 'none' });
    const extra = await attribute('plain_text');
    const type = await createType({
      has_variants: true,
      product_attributes: [...product, extra].map((entry) => ({ attribute: entry.id })),
      variant_attributes: [{ attribute: weight.id }],
    });
    for (const entry of [...product, weight]) {
      const marked = await updateAssignment(type, { attribute: entry.id, is_key_spec: true });
      expect(marked.status, JSON.stringify(marked.body)).toBe(200);
    }
    const seventh = await updateAssignment(type, { attribute: extra.id, is_key_spec: true });
    expect(seventh.status).toBe(422);
    expect(errorOf(seventh)).toMatchObject({
      code: 'KEY_SPEC_LIMIT_EXCEEDED',
      field: 'is_key_spec',
    });

    const current = await fresh(type);
    const flags = (rows: AssignmentBody[]) => rows.map((row) => row.is_key_spec);
    expect(flags(current.product_attributes)).toEqual([true, true, true, true, true, false]);
    expect(flags(current.variant_attributes)).toEqual([true]);

    const copy = await call(writer, 'POST', `/product-type/${type.id}/duplicate`, {
      name: uniqueName('Copy'),
    });
    expect(copy.status, JSON.stringify(copy.body)).toBe(200);
    const copied = copy.body as unknown as TypeBody;
    expect(flags(copied.variant_attributes)).toEqual([true]);

    const unmarked = await updateAssignment(type, { attribute: weight.id, is_key_spec: false });
    expect(unmarked.status).toBe(200);
    expect((await updateAssignment(type, { attribute: extra.id, is_key_spec: true })).status).toBe(
      200,
    );
  });
});

describe('variant name and SKU templates (§8.13, AC-F06-34)', () => {
  const fallback = (position: number) => `Variant ${String(position)}`;
  const render = (input: Partial<Parameters<typeof renderVariantName>[0]>) =>
    renderVariantName({
      template: '{color} / {size}',
      axisSlugs: ['color', 'size'],
      labels: {},
      position: 1,
      fallbackLabel: fallback,
      ...input,
    });

  it('names a variant in the language of its values', () => {
    expect(render({ labels: { color: 'Navy', size: 'M' } })).toBe('Navy / M');
    expect(render({ labels: { color: 'Granatowy', size: 'M' } })).toBe('Granatowy / M');
  });

  it('uses the axes when the type has no template, and the SKU token', () => {
    expect(render({ template: null, labels: { color: 'Red', size: 'S' } })).toBe('Red / S');
    expect(render({ template: '{color} ({sku})', labels: { color: 'Red' }, sku: 'TEE-R' })).toBe(
      'Red (TEE-R)',
    );
  });

  it('closes up what is missing and falls back to the SKU, then the position', () => {
    expect(render({ labels: { size: 'M' } })).toBe('M');
    expect(render({ labels: { color: 'Red' } })).toBe('Red');
    expect(render({ labels: {}, sku: 'TEE-1' })).toBe('TEE-1');
    expect(render({ labels: {}, position: 3 })).toBe('Variant 3');
  });
});
