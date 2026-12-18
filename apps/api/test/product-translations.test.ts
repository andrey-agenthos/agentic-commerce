import { randomUUID } from 'node:crypto';
import { db, schema } from '@commerce/db';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { DbEnvironmentLocales } from '../src/channels/db-ports.js';
import { provisionStoreSettings } from '../src/store-settings/provisioning.js';
import {
  errorOf,
  startCatalogApp,
  uniqueName,
  type CatalogApp,
  type Json,
} from './support/catalog-app.js';

/**
 * F07.17: products, variants and product media in the translation registry, so the generic
 * `translation.*` operations read and write their translations: localized slugs (format and
 * uniqueness), outdated detection when the source changes, coverage per locale.
 */

let app: CatalogApp;
let admin: string;
let productType: string;

const call = (method: 'GET' | 'POST' | 'PATCH' | 'PUT', url: string, body?: Json) =>
  app.call(admin, method, url, body);
// eslint-disable-next-line @typescript-eslint/no-unnecessary-type-parameters -- the caller names the body shape
const ok = <T>(result: { status: number; body: Json }, status = 200): T => {
  expect(result.status, JSON.stringify(result.body)).toBe(status);
  return result.body as unknown as T;
};
const upsert = (entityType: string, entityId: string, fields: Json) =>
  call('PUT', '/translation', {
    entity_type: entityType,
    entity_id: entityId,
    locale: 'de',
    fields,
  });

type Made = { id: string; variants: { id: string }[] };
async function product(name: string): Promise<Made> {
  return ok<Made>(
    await call('POST', '/product', {
      product_type: productType,
      name: uniqueName(name),
      variants: [{ sku: `TR-${randomUUID().slice(0, 8)}`, name: 'Red / M' }],
    }),
    201,
  );
}

beforeAll(async () => {
  app = await startCatalogApp({ slug: 'product-translations' });
  await app.inEnvironment(async () => {
    await provisionStoreSettings(
      { storeName: 'Example Shop', timezone: 'Europe/Sarajevo', regionCode: 'eu-central' },
      new DbEnvironmentLocales(),
    );
    await db
      .insert(schema.environmentLocale)
      .values({ locale: 'de', sort_order: 1 })
      .onConflictDoNothing();
  });
  admin = await app.seedKey([
    'products:read',
    'products:write',
    'product_types:read',
    'product_types:write',
    'translations:read',
    'translations:write',
    'translations:publish',
  ]);
  productType = ok<{ id: string }>(
    await call('POST', '/product-type', { name: uniqueName('Apparel'), has_variants: true }),
    201,
  ).id;
}, 180_000);
afterAll(() => app.stop());

describe('product translations (F07.17)', () => {
  it('saves a product translation with a localized slug and marks it outdated on rename', async () => {
    const tee = await product('Classic Tee');
    const saved = ok<{ status: string; outdated: boolean; fields: Json }>(
      await upsert('product', tee.id, {
        name: 'Klassisches T-Shirt',
        slug: 'klassisches-t-shirt',
        seo_title: 'Klassisches T-Shirt',
      }),
    );
    expect(saved).toMatchObject({
      status: 'published',
      outdated: false,
      fields: { name: 'Klassisches T-Shirt', slug: 'klassisches-t-shirt' },
    });
    ok(await call('PATCH', `/product/${tee.id}`, { name: uniqueName('Classic Tee v2') }));
    const got = ok<{ translations: { locale: string; outdated: boolean }[] }>(
      await call('POST', '/translation/get', { entity_type: 'product', entity_id: tee.id }),
    );
    expect(got.translations.find((row) => row.locale === 'de')?.outdated).toBe(true);
  });

  it('checks the slug format and its uniqueness per locale', async () => {
    const shirt = await product('Shirt');
    const malformed = await upsert('product', shirt.id, { slug: 'Not A Slug' });
    expect(malformed.status).toBe(422);
    expect(errorOf(malformed)).toMatchObject({ code: 'INVALID_FORMAT', field: 'fields.slug' });
    const taken = await upsert('product', shirt.id, { slug: 'klassisches-t-shirt' });
    expect(errorOf(taken)).toMatchObject({ code: 'UNIQUE', field: 'fields.slug' });
  });

  it('translates variant names and lists untranslated products', async () => {
    const hat = await product('Hat');
    const variant = hat.variants[0]?.id ?? '';
    const saved = ok<{ fields: Json }>(
      await upsert('product_variant', variant, { name: 'Rot / M' }),
    );
    expect(saved.fields).toMatchObject({ name: 'Rot / M' });
    const missing = ok<{ items: { entity_id: string }[] }>(
      await call('POST', '/translation/list', {
        entity_type: 'product',
        locale: 'de',
        state: 'missing',
      }),
    );
    expect(missing.items.map((item) => item.entity_id)).toContain(hat.id);
  });
});
