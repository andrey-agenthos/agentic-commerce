import { randomUUID } from 'node:crypto';
import { decodePublicId, encodePublicId } from '@commerce/contracts';
import { db, eq, schema } from '@commerce/db';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  errorOf,
  startCatalogApp,
  uniqueName,
  type CatalogApp,
  type Json,
} from './support/catalog-app.js';

/**
 * F07.5: product and variant media: roles and their limits, order, alt text and translations,
 * the media a variant shows, thumbnails and the asset usage report.
 */

const PERMISSIONS = [
  'products:read',
  'products:write',
  'product_types:read',
  'product_types:write',
  'attributes:read',
  'attributes:write',
];

type Media = {
  id: string;
  asset: string;
  role: string;
  sort_order: number;
  alt: string | null;
  is_asset_missing: boolean;
  asset_kind: string | null;
  translations: { locale: string; alt: string | null }[];
};
type VariantBody = { id: string; media: string[]; thumbnail: string | null };
type ProductBody = {
  id: string;
  media: Media[];
  thumbnail: string | null;
  variants: VariantBody[];
};

const usages: { product: string; assets: string[] }[] = [];

let app: CatalogApp;
let key: string;
let typeId: string;

beforeAll(async () => {
  app = await startCatalogApp({
    slug: 'media',
    products: {
      assetUsages: {
        sync: (entity, _field, assetIds) => {
          usages.push({ product: entity.id, assets: [...assetIds] });
          return Promise.resolve();
        },
      },
    },
  });
  await app.seedChannel('PL', 'PLN');
  key = await app.seedKey(PERMISSIONS);
  const made = await app.call(key, 'POST', '/product-type', {
    name: uniqueName('Type'),
    has_variants: true,
  });
  typeId = made.body['id'] as string;
}, 120_000);
afterAll(() => app.stop());

const post = (url: string, body: Json) => app.call(key, 'POST', url, body);
let sequence = 0;
const sku = () => `M-${String((sequence += 1))}`;

type AssetValues = Partial<typeof schema.asset.$inferInsert>;
async function assets(count: number, values: AssetValues = {}): Promise<string[]> {
  const rows = await app.inEnvironment(() =>
    db
      .insert(schema.asset)
      .values(
        Array.from({ length: count }, () => ({
          kind: 'image' as const,
          status: 'ready' as const,
          source: 'upload' as const,
          name: 'Photo',
          seo_filename: 'photo',
          ...values,
        })),
      )
      .returning({ id: schema.asset.id }),
  );
  return rows.map((row) => encodePublicId('ast', row.id));
}
const asset = async (values: AssetValues = {}) => (await assets(1, values))[0] as string;

async function product(variants = 1): Promise<ProductBody> {
  const made = await post('/product', {
    product_type: typeId,
    name: uniqueName('Item'),
    primary_category: encodePublicId('cat', randomUUID()),
    variants: Array.from({ length: variants }, () => ({ sku: sku() })),
  });
  expect(made.status, JSON.stringify(made.body)).toBe(201);
  return made.body as unknown as ProductBody;
}
const get = async (id: string) =>
  (await app.call(key, 'GET', `/product/${id}`)).body as unknown as ProductBody;

async function addMedia(id: string, items: Json[]) {
  const result = await post(`/product/${id}/add-media`, { items });
  expect(result.status, JSON.stringify(result.body)).toBe(200);
  return result.body as unknown as ProductBody;
}
const addResult = (id: string, items: Json[]) => post(`/product/${id}/add-media`, { items });
const order = (body: ProductBody) => body.media.map((media) => media.asset);

describe('adding media (BR-F07-40)', () => {
  it('attaches library assets in order and reports them as used (BR-F07-42)', async () => {
    const item = await product();
    const [a, b, c] = await assets(3);
    const added = await addMedia(item.id, [
      { asset: a, alt: 'Front' },
      { asset: b, caption: 'Back' },
    ]);
    expect(added.media.map((media) => [media.asset, media.role, media.sort_order])).toEqual([
      [a, 'gallery', 0],
      [b, 'gallery', 1],
    ]);
    expect(added.media[0]).toMatchObject({ alt: 'Front', is_asset_missing: false });
    // An explicit position goes there; the others move on.
    const third = await addMedia(item.id, [{ asset: c, sort_order: 0 }]);
    expect(order(third)).toEqual([c as string, a as string, b as string]);
    expect(third.media.map((media) => media.sort_order)).toEqual([0, 1, 2]);

    expect(usages.at(-1)?.assets).toHaveLength(3);

    const events = (await app.eventsOf('product.media.updated')).filter(
      (event) => (event.data as { product_id: string }).product_id === item.id,
    );
    expect(events).toHaveLength(2);
  });

  it('shows the thumbnail: the thumbnail role, else the first gallery image (BR-F07-43)', async () => {
    const item = await product();
    const [first, second, small] = await assets(3);
    await addMedia(item.id, [{ asset: first }, { asset: second }]);
    expect((await get(item.id)).thumbnail).toBe(first);
    await addMedia(item.id, [{ asset: small, role: 'thumbnail' }]);
    expect((await get(item.id)).thumbnail).toBe(small);
    // A video is no thumbnail.
    const clip = await asset({ kind: 'video' });
    const other = await product();
    await addMedia(other.id, [{ asset: clip }]);
    expect((await get(other.id)).thumbnail).toBeNull();
  });

  it('refuses an asset that does not fit the role (INVALID_MEDIA_ROLE)', async () => {
    const item = await product();
    const clip = await asset({ kind: 'video' });
    const sheet = await asset({ kind: 'document' });
    const wrong = await addResult(item.id, [{ asset: clip, role: 'thumbnail' }]);
    expect(wrong.status).toBe(422);
    expect(errorOf(wrong)).toMatchObject({ code: 'INVALID_MEDIA_ROLE', field: 'items[0].asset' });
    expect(errorOf(await addResult(item.id, [{ asset: sheet }]))?.code).toBe('INVALID_MEDIA_ROLE');
    // A document is a size chart; a video a video.
    const fine = await addMedia(item.id, [
      { asset: sheet, role: 'size_chart' },
      { asset: clip, role: 'video' },
    ]);
    expect(fine.media.map((media) => media.role)).toEqual(['size_chart', 'video']);
  });

  it('needs a ready asset that exists', async () => {
    const item = await product();
    const pending = await asset({ status: 'pending_upload' });
    const processing = await asset({ status: 'processing' });
    const processingVideo = await asset({ kind: 'video', status: 'processing' });
    const trashed = await asset({ deleted_at: new Date() });
    const missing = encodePublicId('ast', randomUUID());
    expect(errorOf(await addResult(item.id, [{ asset: pending }]))).toMatchObject({
      code: 'INVALID',
      field: 'items[0].asset',
    });
    expect(errorOf(await addResult(item.id, [{ asset: processing }]))?.code).toBe('INVALID');
    expect(errorOf(await addResult(item.id, [{ asset: trashed }]))?.code).toBe('NOT_FOUND');
    expect(errorOf(await addResult(item.id, [{ asset: missing }]))?.code).toBe('NOT_FOUND');
    expect(errorOf(await addResult(item.id, [{ asset: 'nope' }]))?.code).toBe('INVALID');
    // A video may still be processed (BR-F07-40).
    expect((await addMedia(item.id, [{ asset: processingVideo }])).media).toHaveLength(1);
    expect((await get(item.id)).media).toHaveLength(1);
  });

  it('lists every problem of a batch and keeps nothing', async () => {
    const item = await product();
    const [good] = await assets(1);
    const clip = await asset({ kind: 'video' });
    const result = await addResult(item.id, [
      { asset: good },
      { asset: clip, role: 'swatch' },
      { asset: encodePublicId('ast', randomUUID()) },
    ]);
    expect(result.status).toBe(422);
    expect(
      (result.body['errors'] as { field: string }[]).map((error) => error.field).sort(),
    ).toEqual(['items[1].asset', 'items[2].asset']);
    expect((await get(item.id)).media).toHaveLength(0);
  });

  it('refuses the same asset twice in a role', async () => {
    const item = await product();
    const [one] = await assets(1);
    await addMedia(item.id, [{ asset: one }]);
    const again = await addResult(item.id, [{ asset: one }]);
    expect(again.status).toBe(409);
    expect(errorOf(again)?.code).toBe('UNIQUE');
    // The same asset in another role is fine.
    expect((await addMedia(item.id, [{ asset: one, role: 'thumbnail' }])).media).toHaveLength(2);
  });

  it('limits the media per role and per product (BR-F07-41)', async () => {
    const item = await product();
    const [a, b] = await assets(2);
    await addMedia(item.id, [{ asset: a, role: 'thumbnail' }]);
    const second = await addResult(item.id, [{ asset: b, role: 'thumbnail' }]);
    expect(errorOf(second)).toMatchObject({
      code: 'MEDIA_LIMIT_EXCEEDED',
      details: { role: 'thumbnail', limit: 1 },
    });

    const big = await product();
    const many = await assets(251);
    for (let from = 0; from < 250; from += 50) {
      await addMedia(
        big.id,
        many.slice(from, from + 50).map((id) => ({ asset: id })),
      );
    }
    const over = await addResult(big.id, [{ asset: many[250] }]);
    expect(errorOf(over)).toMatchObject({ code: 'MEDIA_LIMIT_EXCEEDED', details: { limit: 250 } });
    // A variant shows at most 50 of them.
    const variant = (await get(big.id)).variants[0] as VariantBody;
    const ids = (await get(big.id)).media.map((media) => media.id);
    const tooMany = await post(`/variant/${variant.id}/set-media`, {
      product_media_ids: ids.slice(0, 51),
    });
    expect(errorOf(tooMany)).toMatchObject({
      code: 'MEDIA_LIMIT_EXCEEDED',
      details: { limit: 50 },
    });
    const fifty = await post(`/variant/${variant.id}/set-media`, {
      product_media_ids: ids.slice(0, 50),
    });
    expect(fifty.status).toBe(200);
  }, 60_000);

  it('adds media to variants in the same call', async () => {
    const item = await product(2);
    const [one, two] = item.variants as [VariantBody, VariantBody];
    const [a, b] = await assets(2);
    const added = await addMedia(item.id, [
      { asset: a, variants: [one.id] },
      { asset: b, variants: [one.id, two.id] },
    ]);
    const [first, second] = added.variants as [VariantBody, VariantBody];
    expect(first.media).toHaveLength(2);
    expect(second.media).toEqual([added.media[1]?.id]);
    expect(first.thumbnail).toBe(a);
  });
});

describe('changing media', () => {
  it('changes alt text, caption, role and the translations of a media', async () => {
    const item = await product();
    const [a] = await assets(1);
    const added = await addMedia(item.id, [{ asset: a, alt: 'Front' }]);
    const media = added.media[0] as Media;
    const updated = await post(`/product/${item.id}/update-media`, {
      media: media.id,
      alt: 'Front view',
      caption: 'Blue',
      is_hidden_from_gallery: true,
      translations: [{ locale: 'en', alt: 'Front view (en)' }],
    });
    expect(updated.status, JSON.stringify(updated.body)).toBe(200);
    const body = updated.body as unknown as ProductBody;
    expect(body.media[0]).toMatchObject({
      alt: 'Front view',
      caption: 'Blue',
      is_hidden_from_gallery: true,
      translations: [{ locale: 'en', alt: 'Front view (en)' }],
    });
    const role = await post(`/product/${item.id}/update-media`, {
      media: media.id,
      role: 'thumbnail',
    });
    expect((role.body as unknown as ProductBody).media[0]?.role).toBe('thumbnail');
    // Translations are replaced per locale.
    const again = await post(`/product/${item.id}/update-media`, {
      media: media.id,
      translations: [{ locale: 'en', alt: 'Changed' }],
    });
    expect((again.body as unknown as ProductBody).media[0]?.translations).toEqual([
      expect.objectContaining({ locale: 'en', alt: 'Changed' }),
    ]);
  });

  it('checks the new role and the locale', async () => {
    const item = await product();
    const clip = await asset({ kind: 'video' });
    const [a] = await assets(1);
    const added = await addMedia(item.id, [{ asset: clip }, { asset: a }]);
    const [video, image] = added.media as [Media, Media];
    expect(
      errorOf(await post(`/product/${item.id}/update-media`, { media: video.id, role: 'swatch' }))
        ?.code,
    ).toBe('INVALID_MEDIA_ROLE');
    expect(
      errorOf(
        await post(`/product/${item.id}/update-media`, {
          media: image.id,
          translations: [{ locale: 'xx', alt: 'x' }],
        }),
      ),
    ).toMatchObject({ code: 'INVALID', field: 'translations[0].locale' });
    expect(
      errorOf(
        await post(`/product/${item.id}/update-media`, {
          media: encodePublicId('pmd', randomUUID()),
          alt: 'x',
        }),
      )?.code,
    ).toBe('NOT_FOUND');
  });

  it('reorders the media; the list must name every one', async () => {
    const item = await product();
    const [a, b, c] = await assets(3);
    const added = await addMedia(item.id, [{ asset: a }, { asset: b }, { asset: c }]);
    const ids = added.media.map((media) => media.id);
    const reordered = await post(`/product/${item.id}/reorder-media`, {
      media_ids: [ids[2], ids[0], ids[1]],
    });
    expect(reordered.status).toBe(200);
    expect(order(reordered.body as unknown as ProductBody)).toEqual([c, a, b]);
    expect(
      errorOf(await post(`/product/${item.id}/reorder-media`, { media_ids: [ids[0], ids[1]] })),
    ).toMatchObject({ code: 'INVALID', field: 'media_ids' });
  });

  it('removes media from the product and its variants; the asset stays (BR-F07-42)', async () => {
    const item = await product();
    const variant = item.variants[0] as VariantBody;
    const [a, b] = await assets(2);
    const added = await addMedia(item.id, [
      { asset: a, variants: [variant.id] },
      { asset: b, variants: [variant.id] },
    ]);
    const [first, second] = added.media as [Media, Media];
    const removed = await post(`/product/${item.id}/remove-media`, { media_ids: [first.id] });
    expect(removed.status).toBe(200);
    const body = removed.body as unknown as ProductBody;
    expect(body.media.map((media) => [media.asset, media.sort_order])).toEqual([[b, 0]]);
    expect(body.variants[0]?.media).toEqual([second.id]);
    expect(usages.at(-1)?.assets).toHaveLength(1);
    const kept = await app.inEnvironment(() =>
      db
        .select({ id: schema.asset.id })
        .from(schema.asset)
        .where(eq(schema.asset.id, uuidOf(a as string))),
    );
    expect(kept).toHaveLength(1);
    expect(
      errorOf(await post(`/product/${item.id}/remove-media`, { media_ids: [first.id] }))?.code,
    ).toBe('NOT_FOUND');
  });

  it('shows a media whose asset was trashed as missing and leaves it out of thumbnails (EC-11)', async () => {
    const item = await product();
    const [gone, kept] = await assets(2);
    await addMedia(item.id, [{ asset: gone }, { asset: kept }]);
    await app.inEnvironment(() =>
      db
        .update(schema.asset)
        .set({ deleted_at: new Date() })
        .where(eq(schema.asset.id, uuidOf(gone as string))),
    );
    const body = await get(item.id);
    expect(body.media.map((media) => media.is_asset_missing)).toEqual([true, false]);
    expect(body.thumbnail).toBe(kept);
  });
});

describe('the media of a variant (BR-F07-41, 43, 44)', () => {
  it('sets the subset a variant shows, in order, and falls back to the product (AC-F07-36)', async () => {
    const item = await product(2);
    const [one, two] = item.variants as [VariantBody, VariantBody];
    const [a, b, c] = await assets(3);
    const added = await addMedia(item.id, [{ asset: a }, { asset: b }, { asset: c }]);
    const ids = added.media.map((media) => media.id);

    const set = await post(`/variant/${one.id}/set-media`, {
      product_media_ids: [ids[2], ids[1]],
    });
    expect(set.status, JSON.stringify(set.body)).toBe(200);
    expect(set.body).toMatchObject({ media: [ids[2], ids[1]], thumbnail: c });
    const events = (await app.eventsOf('variant.updated')).filter(
      (event) => (event.data as { id?: string }).id === one.id,
    );
    expect(events.length).toBeGreaterThan(0);
    // Variant two has none: the product gallery shows, its thumbnail is the product's.
    const other = (await get(item.id)).variants[1] as VariantBody;
    expect(other.media).toEqual([]);
    expect(other.thumbnail).toBe(a);
    expect(two.id).toBe(other.id);
    // Replacing with nothing goes back to the product gallery.
    const cleared = await post(`/variant/${one.id}/set-media`, { product_media_ids: [] });
    expect(cleared.body).toMatchObject({ media: [], thumbnail: a });
  });

  it('refuses media of another product (AC-F07-36)', async () => {
    const mine = await product();
    const theirs = await product();
    const [a, b] = await assets(2);
    await addMedia(mine.id, [{ asset: a }]);
    const foreign = (await addMedia(theirs.id, [{ asset: b }])).media[0] as Media;
    const variant = mine.variants[0] as VariantBody;
    const result = await post(`/variant/${variant.id}/set-media`, {
      product_media_ids: [foreign.id],
    });
    expect(result.status).toBe(422);
    expect(errorOf(result)).toMatchObject({
      code: 'MEDIA_NOT_IN_PRODUCT',
      field: 'product_media_ids[0]',
    });
    expect(
      errorOf(await post(`/variant/${variant.id}/set-media`, { product_media_ids: ['nope'] }))
        ?.code,
    ).toBe('INVALID');
  });
});

describe('permissions', () => {
  it('needs products:write', async () => {
    const reader = await app.seedKey(['products:read']);
    const item = await product();
    const [a] = await assets(1);
    const result = await app.call(reader, 'POST', `/product/${item.id}/add-media`, {
      items: [{ asset: a }],
    });
    expect(result.status).toBe(403);
  });
});

function uuidOf(publicId: string): string {
  return decodePublicId('ast', publicId) as string;
}
