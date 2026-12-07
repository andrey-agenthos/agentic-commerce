import { decodePublicId, encodePublicId } from '@commerce/contracts';
import { db, schema, eq } from '@commerce/db';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { FakeAssignments } from './support/fake-assignments.js';
import {
  errorOf,
  startCatalogApp,
  uniqueName,
  type CatalogApp,
  type Json,
} from './support/catalog-app.js';

/**
 * F07.2: the status lifecycle, the publish gate and the selection signature, with the F06
 * assignment service replaced by an in-memory double (and, in the first block, by the stub that
 * stores nothing).
 */

const PERMISSIONS = [
  'products:read',
  'products:write',
  'products:publish',
  'products:delete',
  'attributes:read',
  'attributes:write',
  'product_types:read',
  'product_types:write',
];

type ProductBody = {
  id: string;
  status: string;
  archived_at: string | null;
  missing_required_count: number;
  variants: { id: string; selection_signature: string | null }[];
  version: number;
};

const category = () => encodePublicId('cat', randomUUID());

function toolbox(app: CatalogApp, token: string) {
  const post = (url: string, body: Json) => app.call(token, 'POST', url, body);
  const patch = (url: string, body: Json) => app.call(token, 'PATCH', url, body);
  async function attribute(extra: Json = {}): Promise<string> {
    const made = await post('/attribute', {
      name: uniqueName('Attr'),
      input_type: 'dropdown',
      ...extra,
    });
    expect(made.status, JSON.stringify(made.body)).toBe(201);
    return made.body['id'] as string;
  }
  async function type(input: Json): Promise<string> {
    const made = await post('/product-type', { name: uniqueName('Type'), ...input });
    expect(made.status, JSON.stringify(made.body)).toBe(201);
    return made.body['id'] as string;
  }
  async function product(body: Json): Promise<ProductBody> {
    const made = await post('/product', { name: uniqueName('Item'), ...body });
    expect(made.status, JSON.stringify(made.body)).toBe(201);
    return made.body as unknown as ProductBody;
  }
  return { post, patch, attribute, type, product };
}

describe('publish gate with the real assignment service', () => {
  let app: CatalogApp;
  let t: ReturnType<typeof toolbox>;
  beforeAll(async () => {
    app = await startCatalogApp({ slug: 'gate-stub' });
    t = toolbox(app, await app.seedKey(PERMISSIONS));
  }, 120_000);
  afterAll(() => app.stop());

  it('saves a draft without a required attribute and refuses to activate it (AC-F07-06)', async () => {
    const material = await t.attribute();
    const type = await t.type({
      has_variants: false,
      product_attributes: [{ attribute: material, value_required_override: true }],
    });
    const product = await t.product({ product_type: type, primary_category: category() });
    expect(product.status).toBe('draft');
    expect(product.missing_required_count).toBe(1);
    const saved = await t.patch(`/product/${product.id}`, { short_description: 'Still a draft' });
    expect(saved.status).toBe(200);

    const refused = await t.post(`/product/${product.id}/activate`, {});
    expect(refused.status).toBe(422);
    const item = errorOf(refused);
    expect(item?.code).toBe('REQUIRED_ATTRIBUTES_MISSING');
    expect((item?.details as { missing: { attribute: string }[] }).missing[0]?.attribute).toBe(
      material,
    );
    const slugs = (item?.details as { missing: { slug: string }[] }).missing.map((m) => m.slug);
    expect(slugs).toHaveLength(1);
  });

  it('reports every gate problem at once, the category included', async () => {
    const material = await t.attribute();
    const type = await t.type({
      has_variants: false,
      product_attributes: [{ attribute: material, value_required_override: true }],
    });
    const product = await t.product({ product_type: type });
    const refused = await t.post(`/product/${product.id}/activate`, {});
    const codes = (refused.body['errors'] as { code: string }[]).map((item) => item.code);
    expect(codes).toEqual(
      expect.arrayContaining(['PRIMARY_CATEGORY_REQUIRED', 'REQUIRED_ATTRIBUTES_MISSING']),
    );
  });

  it('writes values through the real assignment service and refuses an unknown attribute', async () => {
    const type = await t.type({ has_variants: false });
    const refused = await t.post('/product', {
      product_type: type,
      name: 'With values',
      attributes: [{ attribute: 'slug:material', dropdown: { value: 'wool' } }],
    });
    expect(refused.status).toBe(404);
    expect(errorOf(refused)).toMatchObject({ code: 'NOT_FOUND', field: 'attributes[0].attribute' });
  });
});

describe('lifecycle and selection with the assignment double', () => {
  let app: CatalogApp;
  let t: ReturnType<typeof toolbox>;
  let reader: string;
  let writerOnly: string;

  beforeAll(async () => {
    app = await startCatalogApp({
      slug: 'gate-fake',
      products: { assignments: new FakeAssignments() },
    });
    t = toolbox(app, await app.seedKey(PERMISSIONS));
    writerOnly = await app.seedKey(['products:read', 'products:write']);
    reader = await app.seedKey(['products:read']);
  }, 120_000);
  afterAll(() => app.stop());

  const entry = (attribute: string, value: string | null) => ({ attribute, value });

  it('activates once the required attribute holds a value, idempotently (AC-F07-06)', async () => {
    const material = await t.attribute();
    const type = await t.type({
      has_variants: false,
      product_attributes: [{ attribute: material, value_required_override: true }],
    });
    const product = await t.product({ product_type: type, primary_category: category() });
    expect(product.missing_required_count).toBe(1);

    const filled = await t.patch(`/product/${product.id}`, {
      attributes: [entry(material, 'wool')],
    });
    expect(filled.status, JSON.stringify(filled.body)).toBe(200);
    expect(filled.body['missing_required_count']).toBe(0);

    const activated = await t.post(`/product/${product.id}/activate`, {});
    expect(activated.status, JSON.stringify(activated.body)).toBe(200);
    expect(activated.body['status']).toBe('active');
    const again = await t.post(`/product/${product.id}/activate`, {});
    expect(again.body['version']).toBe(activated.body['version']);

    // Clearing it again does not unpublish (BR-F06-36) but is counted.
    const cleared = await t.patch(`/product/${product.id}`, {
      attributes: [entry(material, null)],
    });
    expect(cleared.body).toMatchObject({ status: 'active', missing_required_count: 1 });
    const events = await app.eventsOf('product.updated');
    expect(
      events.some((event) => {
        const changes = event.changes;
        return (
          changes !== null &&
          'attributes' in changes &&
          (event.data as { id: string }).id === product.id
        );
      }),
    ).toBe(true);
  });

  it('creates an active product in one call and checks permissions', async () => {
    const type = await t.type({ has_variants: false });
    const denied = await app.call(writerOnly, 'POST', '/product', {
      product_type: type,
      name: 'Nope',
      status: 'active',
    });
    expect(denied.status).toBe(403);
    const made = await t.product({
      product_type: type,
      status: 'active',
      primary_category: category(),
    });
    expect(made.status).toBe('active');
    const noGate = await t.post('/product', {
      product_type: type,
      name: 'No category',
      status: 'active',
    });
    expect(errorOf(noGate)?.code).toBe('PRIMARY_CATEGORY_REQUIRED');
    const update = await app.call(writerOnly, 'PATCH', `/product/${made.id}`, { status: 'draft' });
    expect(update.status).toBe(403);
    expect((await app.call(writerOnly, 'POST', `/product/${made.id}/archive`, {})).status).toBe(
      403,
    );
    expect((await app.call(reader, 'POST', `/product/${made.id}/activate`, {})).status).toBe(403);
  });

  it('follows the state machine: archive, unarchive, and what is not allowed (§7.1)', async () => {
    const type = await t.type({ has_variants: false });
    const product = await t.product({ product_type: type, primary_category: category() });
    const archived = await t.post(`/product/${product.id}/archive`, {});
    expect(archived.body).toMatchObject({ status: 'archived' });
    expect(archived.body['archived_at']).toEqual(expect.any(String));
    const blocked = await t.post(`/product/${product.id}/activate`, {});
    expect(blocked.status).toBe(409);
    expect(errorOf(blocked)).toMatchObject({
      code: 'STATE_TRANSITION',
      details: { from: 'archived', to: 'active' },
    });
    const viaUpdate = await t.patch(`/product/${product.id}`, { status: 'active' });
    expect(errorOf(viaUpdate)?.code).toBe('STATE_TRANSITION');
    const back = await t.post(`/product/${product.id}/unarchive`, {});
    expect(back.body).toMatchObject({ status: 'draft', archived_at: null });
    const active = await t.patch(`/product/${product.id}`, { status: 'active' });
    expect(active.body['status']).toBe('active');
    const draft = await t.patch(`/product/${product.id}`, { status: 'draft' });
    expect(draft.body['status']).toBe('draft');

    const archivedEvents = await app.eventsOf('product.archived');
    expect(archivedEvents.some((e) => (e.data as { id: string }).id === product.id)).toBe(true);
    const updated = (await app.eventsOf('product.updated')).filter(
      (e) => (e.data as { id: string }).id === product.id,
    );
    const statusChanges = updated.map((e) => (e.changes as Record<string, unknown>)['status']);
    expect(statusChanges).toContainEqual(['archived', 'draft']);
    expect(statusChanges).toContainEqual(['draft', 'active']);
  });

  it('changes the status and the category in one call; the gate sees the new category', async () => {
    const type = await t.type({ has_variants: false });
    const product = await t.product({ product_type: type });
    const both = await t.patch(`/product/${product.id}`, {
      status: 'active',
      primary_category: category(),
    });
    expect(both.status, JSON.stringify(both.body)).toBe(200);
    expect(both.body['status']).toBe('active');
  });

  describe('selection attributes (BR-F07-04)', () => {
    async function apparel() {
      const color = await t.attribute();
      const size = await t.attribute();
      const type = await t.type({
        has_variants: true,
        variant_attributes: [
          { attribute: color, is_variant_selection: true },
          { attribute: size, is_variant_selection: true },
        ],
      });
      return { color, size, type };
    }

    it('stores a distinct signature per combination and refuses a duplicate (AC-F07-04, 01)', async () => {
      const { color, size, type } = await apparel();
      const combo = (c: string, s: string, sku: string) => ({
        sku,
        attributes: [entry(color, c), entry(size, s)],
      });
      const product = await t.product({
        product_type: type,
        variants: [combo('red', 's', 'RED-S'), combo('red', 'm', 'RED-M')],
      });
      const signatures = product.variants.map((variant) => variant.selection_signature);
      expect(signatures[0]).toMatch(/^[0-9a-f]{40}$/);
      expect(signatures[0]).not.toBe(signatures[1]);

      const duplicate = await t.post('/variant', {
        product: product.id,
        ...combo('red', 'm', 'RED-M2'),
      });
      expect(duplicate.status).toBe(409);
      expect(errorOf(duplicate)?.code).toBe('DUPLICATE_VARIANT_COMBINATION');
      const kept = await app.call(await app.seedKey(PERMISSIONS), 'GET', `/product/${product.id}`);
      expect((kept.body as unknown as ProductBody).variants).toHaveLength(2);

      const fresh = await t.post('/variant', {
        product: product.id,
        ...combo('blue', 'm', 'BLUE-M'),
      });
      expect(fresh.status, JSON.stringify(fresh.body)).toBe(201);
    });

    it('requires every axis on each variant and lists the nested duplicates', async () => {
      const { color, size, type } = await apparel();
      const incomplete = await t.post('/product', {
        product_type: type,
        name: 'Half',
        variants: [{ sku: 'HALF-1', attributes: [entry(color, 'red')] }],
      });
      expect(incomplete.status).toBe(422);
      expect(errorOf(incomplete)).toMatchObject({
        code: 'VARIANT_SELECTION_INCOMPLETE',
        field: 'variants[0].attributes',
      });
      const same = { attributes: [entry(color, 'red'), entry(size, 'm')] };
      const twice = await t.post('/product', {
        product_type: type,
        name: 'Twice',
        variants: [
          { sku: 'T-1', ...same },
          { sku: 'T-2', ...same },
        ],
      });
      expect(errorOf(twice)).toMatchObject({
        code: 'DUPLICATE_VARIANT_COMBINATION',
        field: 'variants[1].attributes',
      });
    });

    it('recomputes the signature when a variant changes its values', async () => {
      const { color, size, type } = await apparel();
      const product = await t.product({
        product_type: type,
        variants: [{ sku: 'U-1', attributes: [entry(color, 'red'), entry(size, 's')] }],
      });
      const variant = product.variants[0];
      const before = variant?.selection_signature;
      const updated = await t.patch(`/variant/${variant?.id as string}`, {
        attributes: [entry(size, 'l')],
      });
      expect(updated.status, JSON.stringify(updated.body)).toBe(200);
      expect(updated.body['selection_signature']).not.toBe(before);
      const [stored] = await app.inEnvironment(() =>
        db
          .select({ signature: schema.productVariant.selection_signature })
          .from(schema.productVariant)
          .where(
            eq(schema.productVariant.id, decodePublicId('var', variant?.id as string) as string),
          ),
      );
      expect(stored?.signature).toBe(updated.body['selection_signature']);
    });
  });
});
