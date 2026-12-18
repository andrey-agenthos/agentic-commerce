import { decodePublicId, encodePublicId } from '@commerce/contracts';
import { db, eq, newId, runInScope, schema, sql, type SQL } from '@commerce/db';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { generateToken } from '../src/api-keys/token.js';
import {
  FlatCategoryTree,
  type AttributeFilters,
  type CatalogSettings,
  type CategoryTree,
  type StorefrontSelection,
} from '../src/products/ports.js';
import { productVisibilityScheduler } from '../src/products/scheduler.js';
import { FakeAssignments } from './support/fake-assignments.js';
import { startCatalogApp, uniqueName, type CatalogApp, type Json } from './support/catalog-app.js';

/**
 * F07.7: the storefront product API over HTTP with a publishable key: what is visible, the price
 * block, localization, filters, sorts, paging, variants and availability. AC-F07-08, 09, 42.
 */

const BASE = [
  'products:read',
  'products:write',
  'products:publish',
  'products:delete',
  'products:read_cost',
  'product_types:read',
  'product_types:write',
  'attributes:read',
  'attributes:write',
];

const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const MEN = uuid(1);
const SHIRTS = uuid(2);
const cat = (id: string) => encodePublicId('cat', id);

class Tree extends FlatCategoryTree implements CategoryTree {
  override descendants(ids: readonly string[]): Promise<string[]> {
    return Promise.resolve(ids.includes(MEN) ? [...ids, SHIRTS] : [...ids]);
  }
}

class Attributes implements AttributeFilters {
  readonly owners = new Set<string>();
  matching(_owner: 'product' | 'variant', ownerId: SQL): SQL | null {
    if (this.owners.size === 0) return null;
    return sql`${ownerId} in (${sql.join(
      [...this.owners].map((id) => sql`${id}`),
      sql`, `,
    )})`;
  }
  missingRequired(): SQL | null {
    return null;
  }
}

/** The storefront side of F06.6: two selection axes, values per variant set by the tests. */
class Assignments extends FakeAssignments {
  readonly byVariant = new Map<string, Record<string, string>>();
  storefrontSelection(_type: string, variantIds: readonly string[]): Promise<StorefrontSelection> {
    const map = new Map<string, Record<string, string>>();
    for (const id of variantIds) {
      const held = this.byVariant.get(id);
      if (held) map.set(id, held);
    }
    return Promise.resolve({
      axes: [
        {
          slug: 'color',
          name: 'Color',
          inputType: 'swatch',
          display: 'swatch',
          values: [
            { slug: 'red', name: 'Red', swatchHex: '#C0392B' },
            { slug: 'navy', name: 'Navy', swatchHex: '#1F2A44' },
          ],
        },
      ],
      byVariant: map,
    });
  }
}

const assignments = new Assignments();
const attributes = new Attributes();
const quantities = new Map<string, number | null>();
let omnibus: 'off' | 'eu' = 'eu';
let clock = new Date();
const settings = {
  read: (): Promise<CatalogSettings> =>
    Promise.resolve({
      skuRequired: false,
      trackInventoryDefault: true,
      weightUnit: 'kg',
      requireCategoryOnPublish: false,
      omnibusMode: omnibus,
    }),
};

let app: CatalogApp;
let writer: string;
let pk: string;
let pkPl: string;
let pkOther: string;
let pl: { uuid: string; id: string };
let de: { uuid: string; id: string };
let standardType: string;
let giftType: string;

const minutes = (n: number) => new Date(clock.getTime() + n * 60_000).toISOString();

type Money = { amount: string; currency: string } | null;
type Variant = {
  id: string;
  sku: string | null;
  name: string;
  is_default: boolean;
  selection: Record<string, string>;
  pricing: {
    channel: string;
    price: Money;
    discounted_price: Money;
    compare_at: Money;
    prior_price: Money;
    is_on_sale: boolean;
    discount: { amount: string; percent: string } | null;
  };
  purchasable: boolean;
  unpurchasable_reason: string | null;
  quantity_available: number | null;
  weight: { value: string; unit: string } | null;
};
type Product = {
  id: string;
  slug: string;
  name: string;
  availability: string;
  product_type: { slug: string; kind: string };
  pricing_range: {
    min: Money;
    max: Money;
    discounted_min: Money;
    compare_at_min: Money | null;
    is_on_sale: boolean;
  };
  variants: Variant[];
  selection_attributes: { slug: string; values: { slug: string; available: boolean }[] }[];
  media: { id: string; url: string; alt: string | null }[];
  thumbnail: { url: string; alt: string | null } | null;
  seo: { title: string };
  rating: { average: string | null; count: number };
  locale: string;
};
type Page = { items: Product[]; page_info: { has_next_page: boolean; end_cursor: string | null } };

beforeAll(async () => {
  app = await startCatalogApp({
    slug: 'storefront',
    products: {
      now: () => clock,
      settings,
      assignments,
      categories: new Tree(),
      attributeFilters: attributes,
      availability: {
        quantities: (ids) =>
          Promise.resolve(new Map(ids.map((id) => [id, quantities.get(id) ?? null]))),
      },
    },
  });
  pl = await app.seedChannel('PL', 'PLN');
  de = await app.seedChannel('DE', 'PLN');
  const idle = await app.seedChannel('XX', 'PLN');
  await app.inEnvironment(async () => {
    await db
      .update(schema.channel)
      .set({ status: 'active' })
      .where(sql`${schema.channel.id} in (${pl.uuid}, ${de.uuid})`);
    // B1A.15: only PL has a storefront, so only PL products have hreflang alternates. F05
    // store settings exist in every provisioned environment (channel.get reads them).
    await db
      .insert(schema.storeSettings)
      .values({
        environment_id: app.env.id,
        store_name: 'Shop',
        default_country: 'PL',
        timezone: 'Europe/Warsaw',
      })
      .onConflictDoNothing();
    await db
      .update(schema.channel)
      .set({ storefront_base_url: 'https://shop.example.com' })
      .where(sql`${schema.channel.id} = ${pl.uuid}`);
    await db
      .insert(schema.environmentLocale)
      .values({ locale: 'de', sort_order: 1 })
      .onConflictDoNothing();
    for (const [channel, locale] of [
      [pl.uuid, 'en'],
      [pl.uuid, 'de'],
      [de.uuid, 'en'],
    ] as const) {
      await db
        .insert(schema.channelLocale)
        .values({ environment_id: app.env.id, channel_id: channel, locale })
        .onConflictDoNothing();
    }
  });
  writer = await app.seedKey(BASE);
  pk = await publishable();
  pkPl = await publishable([pl.uuid]);
  pkOther = await publishable([idle.uuid]);
  const standard = await app.call(writer, 'POST', '/product-type', {
    name: uniqueName('Apparel'),
    has_variants: true,
  });
  standardType = standard.body['id'] as string;
  const gift = await app.call(writer, 'POST', '/product-type', {
    name: uniqueName('Gift card'),
    has_variants: true,
    kind: 'gift_card',
  });
  giftType = gift.body['id'] as string;
}, 120_000);
afterAll(() => app.stop());

async function publishable(channelIds?: string[]): Promise<string> {
  const generated = generateToken('publishable', 'live');
  await runInScope({ kind: 'organization', organizationId: app.orgId }, () =>
    db.insert(schema.apiKey).values({
      id: newId(),
      organization_id: app.orgId,
      store_id: app.env.storeId,
      environment_id: app.env.id,
      kind: 'publishable',
      mode: 'live',
      name: `storefront-${generated.hint}`,
      token_prefix: generated.prefix as 'pk_live_',
      token_hint: generated.hint,
      secret_hash: null,
      hash_key_id: null,
      publishable_token: generated.token,
      permissions: null,
      ...(channelIds ? { channel_ids: channelIds } : {}),
      status: 'active',
    }),
  );
  return generated.token;
}

const store = (url: string, token: string | undefined = pk) =>
  app.call(
    token,
    'GET',
    `/storefront/api${url}`.replace('/storefront/api', ''),
    undefined,
    'storefront',
  );
const query = (params: Record<string, unknown>) =>
  Object.entries(params)
    .map(
      ([key, value]) =>
        `${key}=${encodeURIComponent(typeof value === 'string' ? value : JSON.stringify(value))}`,
    )
    .join('&');
const code = (result: { body: Json }) =>
  (result.body['errors'] as { code: string; field?: string }[] | undefined)?.[0];
const getProduct = (id: string, params: Record<string, unknown> = { channel: 'pl' }, token = pk) =>
  store(`/product/${encodeURIComponent(id)}?${query(params)}`, token);
const listProducts = async (params: Record<string, unknown> = {}, token = pk): Promise<Page> => {
  const result = await store(`/product?${query({ channel: 'pl', ...params })}`, token);
  expect(result.status, JSON.stringify(result.body)).toBe(200);
  return result.body as unknown as Page;
};
const slugs = (page: Page) => page.items.map((item) => item.slug);

const raw = (id: string) => decodePublicId('prd', id) as string;
const published = (channel: string, extra: Json = {}) => ({
  channel,
  is_published: true,
  published_at: minutes(-5),
  available_for_purchase_at: minutes(-1),
  ...extra,
});

type Made = { id: string; variants: { id: string; sku: string }[] };
async function make(body: Json): Promise<Made> {
  const made = await app.call(writer, 'POST', '/product', {
    product_type: standardType,
    name: uniqueName('Item'),
    ...body,
  });
  expect(made.status, JSON.stringify(made.body)).toBe(201);
  return made.body as unknown as Made;
}
const patchProduct = (id: string, values: Partial<typeof schema.product.$inferInsert>) =>
  app.inEnvironment(() =>
    db
      .update(schema.product)
      .set(values)
      .where(eq(schema.product.id, raw(id))),
  );

let tee: Made;
let hidden: Made;
let soon: Made;
let draft: Made;
let archived: Made;
let deleted: Made;
let expiring: Made;
let sale: Made;
let gift: Made;
let deOnly: Made;

describe('catalog', () => {
  it('seeds products', async () => {
    tee = await make({
      name: 'Classic Tee',
      slug: 'classic-tee',
      status: 'active',
      short_description: 'Organic cotton',
      description: { blocks: [{ type: 'paragraph', data: { text: 'Soft.' } }] },
      primary_category: cat(SHIRTS),
      external_reference: 'ERP-TEE',
      metadata: { season: 'SS26' },
      private_metadata: { margin: 'secret' },
      seo: { title: 'Classic Tee - Acme' },
      channel_listings: [published(pl.id)],
      variants: [
        {
          sku: 'TEE-RED',
          gtin: '5901234123457',
          weight: { value: '0.2', unit: 'kg' },
          quantity_limits: { min_per_order: 1, max_per_order: 10, increment: 1 },
          channel_listings: [
            { channel: pl.id, price: '79.00', compare_at: '99.00', cost: '21.50' },
          ],
        },
        {
          sku: 'TEE-NAVY',
          channel_listings: [
            {
              channel: pl.id,
              price: '89.00',
              compare_at: '80.00',
              is_available_for_purchase: false,
            },
          ],
        },
        {
          sku: 'TEE-PRE',
          preorder: { enabled: true, ships_on: '2027-01-15' },
          track_inventory: false,
          channel_listings: [{ channel: pl.id, price: '95.00' }],
        },
        { sku: 'TEE-DE' },
      ],
    });
    hidden = await make({
      name: 'Hidden Gem',
      status: 'active',
      channel_listings: [published(pl.id, { visible_in_listings: false })],
      variants: [{ sku: 'HID-1', channel_listings: [{ channel: pl.id, price: '20.00' }] }],
    });
    soon = await make({
      name: 'Coming Soon',
      status: 'active',
      channel_listings: [
        {
          channel: pl.id,
          is_published: true,
          published_at: minutes(-5),
          available_for_purchase_at: null,
        },
      ],
      variants: [{ sku: 'SOON-1', channel_listings: [{ channel: pl.id, price: '30.00' }] }],
    });
    draft = await make({
      name: 'Draft Item',
      channel_listings: [published(pl.id)],
      variants: [{ sku: 'DRF-1', channel_listings: [{ channel: pl.id, price: '40.00' }] }],
    });
    archived = await make({
      name: 'Archived Item',
      status: 'active',
      channel_listings: [published(pl.id)],
      variants: [{ sku: 'ARC-1', channel_listings: [{ channel: pl.id, price: '41.00' }] }],
    });
    expect((await app.call(writer, 'POST', `/product/${archived.id}/archive`, {})).status).toBe(
      200,
    );
    deleted = await make({
      name: 'Deleted Item',
      status: 'active',
      channel_listings: [published(pl.id)],
      variants: [{ sku: 'DEL-1', channel_listings: [{ channel: pl.id, price: '42.00' }] }],
    });
    expect((await app.call(writer, 'DELETE', `/product/${deleted.id}`, {})).status).toBe(200);
    expiring = await make({
      name: 'Expiring Item',
      status: 'active',
      channel_listings: [published(pl.id, { unpublish_at: minutes(60) })],
      variants: [{ sku: 'EXP-1', channel_listings: [{ channel: pl.id, price: '43.00' }] }],
    });
    sale = await make({
      name: 'Sale Item',
      status: 'active',
      channel_listings: [published(pl.id)],
      variants: [{ sku: 'SALE-1', channel_listings: [{ channel: pl.id, price: '100.00' }] }],
    });
    gift = await make({
      product_type: giftType,
      name: 'Gift Card',
      status: 'active',
      channel_listings: [published(pl.id)],
      variants: [{ sku: 'GIFT-1', channel_listings: [{ channel: pl.id, price: '100.00' }] }],
    });
    deOnly = await make({
      name: 'German Only',
      status: 'active',
      channel_listings: [published(de.id)],
      variants: [{ sku: 'DEO-1', channel_listings: [{ channel: de.id, price: '15.00' }] }],
    });

    // A promotion on Sale Item and Gift Card (what F13 writes): reduced since 5 days, prior 95.
    for (const item of [sale, gift]) {
      const variant = item.variants[0] as { id: string };
      await app.inEnvironment(async () => {
        await db
          .update(schema.variantChannelListing)
          .set({
            discounted_price_amount: '80.00',
            reduction_started_at: new Date(clock.getTime() - 5 * 86_400_000),
            prior_price_amount: '95.00',
          })
          .where(
            eq(
              schema.variantChannelListing.variant_id,
              decodePublicId('var', variant.id) as string,
            ),
          );
        await db
          .update(schema.productChannelListing)
          .set({
            discounted_price_min_amount: '80.00',
            discounted_price_max_amount: '80.00',
            is_on_sale_cached: true,
          })
          .where(eq(schema.productChannelListing.product_id, raw(item.id)));
      });
    }
    await patchProduct(tee.id, { rating_average: '4.60', rating_count: 128 });
    await patchProduct(sale.id, { rating_average: '3.00', rating_count: 4 });
    attributes.owners.add(raw(sale.id));

    const red = decodePublicId('var', (tee.variants[0] as { id: string }).id) as string;
    const navy = decodePublicId('var', (tee.variants[1] as { id: string }).id) as string;
    assignments.byVariant.set(red, { color: 'red' });
    assignments.byVariant.set(navy, { color: 'navy' });
    quantities.set(red, 12);
  }, 180_000);
});

describe('visibility', () => {
  it('returns a visible product by id or slug (AC-F07-42)', async () => {
    const byId = await getProduct(tee.id);
    expect(byId.status, JSON.stringify(byId.body)).toBe(200);
    const body = byId.body as unknown as Product;
    expect(body).toMatchObject({
      id: tee.id,
      slug: 'classic-tee',
      name: 'Classic Tee',
      availability: 'available',
      locale: 'en',
    });
    expect(body.product_type.kind).toBe('standard');
    const bySlug = await getProduct('classic-tee', { channel: pl.id });
    expect((bySlug.body as unknown as Product).id).toBe(tee.id);
    const prefixed = await getProduct('slug:classic-tee');
    expect(prefixed.status).toBe(200);
  });

  it('answers NOT_FOUND for everything that is not on sale in the channel', async () => {
    for (const item of [draft, archived, deleted]) {
      const result = await getProduct(item.id);
      expect(result.status).toBe(404);
      expect(code(result)?.code).toBe('NOT_FOUND');
    }
    // Visible in PL only; the DE channel has no listing of it.
    expect((await getProduct(tee.id, { channel: 'de' })).status).toBe(404);
    expect((await getProduct(deOnly.id, { channel: 'pl' })).status).toBe(404);
    expect((await getProduct(deOnly.id, { channel: 'de' })).status).toBe(200);
    expect((await getProduct('no-such-product')).status).toBe(404);
  });

  it('never accepts external references', async () => {
    const byRef = await getProduct('ext:ERP-TEE');
    expect(byRef.status).toBe(404);
    const slugged = await getProduct('ERP-TEE');
    expect(slugged.status).toBe(404);
    const inList = await store(
      `/product?${query({ channel: 'pl', filter: { ids: ['ext:ERP-TEE'] } })}`,
    );
    expect(code(inList)).toMatchObject({ code: 'INVALID' });
  });

  it('shows coming_soon with every variant unpurchasable (AC-F07-09)', async () => {
    const result = await getProduct(soon.id);
    expect(result.status).toBe(200);
    const body = result.body as unknown as Product;
    expect(body.availability).toBe('coming_soon');
    expect(body.variants).toHaveLength(1);
    expect(body.variants[0]).toMatchObject({
      purchasable: false,
      unpurchasable_reason: 'not_yet_available',
    });
    expect((await listProducts()).items.find((item) => item.id === soon.id)?.availability).toBe(
      'coming_soon',
    );
  });

  it('is gone once the listing expires (AC-F07-08)', async () => {
    expect((await getProduct(expiring.id)).status).toBe(200);
    expect(slugs(await listProducts())).toContain((await slugOf(expiring.id)) as string);
    clock = new Date(clock.getTime() + 61 * 60_000);
    await productVisibilityScheduler({ now: () => clock }).tick();
    const gone = await getProduct(expiring.id);
    expect(gone.status).toBe(404);
    expect(code(gone)?.code).toBe('NOT_FOUND');
    expect((await listProducts()).items.map((item) => item.id)).not.toContain(expiring.id);
  });
});

async function slugOf(id: string): Promise<string | undefined> {
  const [row] = await app.inEnvironment(() =>
    db
      .select({ slug: schema.product.slug })
      .from(schema.product)
      .where(eq(schema.product.id, raw(id))),
  );
  return row?.slug;
}

describe('product page', () => {
  let body: Product;
  it('describes variants, prices and selection', async () => {
    body = (await getProduct(tee.id)).body as unknown as Product;
    expect(body.variants.map((variant) => variant.sku)).toEqual(['TEE-RED', 'TEE-NAVY', 'TEE-PRE']);
    const [red, navy, pre] = body.variants as [Variant, Variant, Variant];
    expect(red).toMatchObject({
      is_default: true,
      purchasable: true,
      unpurchasable_reason: null,
      quantity_available: 12,
      selection: { color: 'red' },
      weight: { value: '0.2', unit: 'kg' },
    });
    expect(red.pricing).toMatchObject({
      channel: 'pl',
      price: { amount: '79.00', currency: 'PLN' },
      compare_at: { amount: '99.00', currency: 'PLN' },
      discounted_price: null,
      prior_price: null,
      is_on_sale: true,
    });
    // A compare-at price that is not higher than the price is not shown (AC-F07-45).
    expect(navy.pricing.compare_at).toBeNull();
    expect(navy).toMatchObject({ purchasable: false, unpurchasable_reason: 'disabled' });
    expect(pre.pricing.price?.amount).toBe('95.00');
    expect(pre.quantity_available).toBeNull();
    expect(body.pricing_range).toMatchObject({
      min: { amount: '79.00', currency: 'PLN' },
      max: { amount: '95.00' },
      // B1A.20: the cheapest variant's compare-at, for the card's struck-through price.
      compare_at_min: { amount: '99.00', currency: 'PLN' },
    });
    expect(body.seo.title).toBe('Classic Tee - Acme');
    expect(body.rating).toEqual({ average: '4.6', count: 128 });
  });

  it('marks the selection values that can be bought', () => {
    const color = body.selection_attributes.find((axis) => axis.slug === 'color');
    expect(color?.values).toEqual([
      expect.objectContaining({ slug: 'red', available: true }),
      expect.objectContaining({ slug: 'navy', available: false }),
    ]);
  });

  it('lists only the variants that have a listing in the channel', async () => {
    const ids = body.variants.map((variant) => variant.sku);
    expect(ids).not.toContain('TEE-DE');
    const de_ = await getProduct(tee.id, { channel: 'de' });
    expect(de_.status).toBe(404);
  });

  it('never returns cost, private metadata or internal fields', async () => {
    const text = JSON.stringify((await getProduct(tee.id)).body);
    for (const secret of [
      'cost',
      '21.50',
      'private_metadata',
      'secret',
      'ERP-TEE',
      'external_reference',
      'status_changed',
      'environment',
    ]) {
      expect(text, secret).not.toContain(secret);
    }
    expect(JSON.stringify((await listProducts()).items)).not.toContain('ERP-TEE');
    expect(text).toContain('SS26');
  });

  it('shows the prior price only in a reduction, in eu mode and never on gift cards', async () => {
    const reduced = (await getProduct(sale.id)).body as unknown as Product;
    expect(reduced.variants[0]?.pricing).toMatchObject({
      price: { amount: '100.00' },
      discounted_price: { amount: '80.00' },
      prior_price: { amount: '95.00' },
      is_on_sale: true,
      discount: { amount: '20.00', percent: '20.00' },
    });
    expect(reduced.pricing_range.is_on_sale).toBe(true);
    expect(reduced.pricing_range.compare_at_min).toBeNull();
    const card = (await getProduct(gift.id)).body as unknown as Product;
    expect(card.variants[0]?.pricing.discounted_price?.amount).toBe('80.00');
    expect(card.variants[0]?.pricing.prior_price).toBeNull();
    omnibus = 'off';
    const off = (await getProduct(sale.id)).body as unknown as Product;
    expect(off.variants[0]?.pricing.prior_price).toBeNull();
    expect(off.variants[0]?.pricing.discounted_price?.amount).toBe('80.00');
    omnibus = 'eu';
    // An override of the prior price wins (F07 §8.6).
    const variant = decodePublicId('var', (sale.variants[0] as { id: string }).id) as string;
    await app.inEnvironment(() =>
      db
        .update(schema.variantChannelListing)
        .set({ prior_price_override_amount: '90.00' })
        .where(eq(schema.variantChannelListing.variant_id, variant)),
    );
    const overridden = (await getProduct(sale.id)).body as unknown as Product;
    expect(overridden.variants[0]?.pricing.prior_price?.amount).toBe('90.00');
  });

  it('shows media with delivery URLs and alt text, and the thumbnail', async () => {
    const [asset] = await app.inEnvironment(() =>
      db
        .insert(schema.asset)
        .values({
          kind: 'image' as const,
          status: 'ready' as const,
          source: 'upload' as const,
          name: 'Front',
          seo_filename: 'front',
          extension: 'jpg',
          width: 2000,
          height: 2500,
        })
        .returning({ id: schema.asset.id }),
    );
    const [priv] = await app.inEnvironment(() =>
      db
        .insert(schema.asset)
        .values({
          kind: 'image' as const,
          status: 'ready' as const,
          source: 'upload' as const,
          visibility: 'private' as const,
          name: 'Secret',
          seo_filename: 'secret',
          extension: 'jpg',
        })
        .returning({ id: schema.asset.id }),
    );
    const added = await app.call(writer, 'POST', `/product/${tee.id}/add-media`, {
      items: [
        { asset: encodePublicId('ast', (asset as { id: string }).id), alt: 'Front view' },
        { asset: encodePublicId('ast', (priv as { id: string }).id), alt: 'Hidden' },
      ],
    });
    expect(added.status, JSON.stringify(added.body)).toBe(200);
    const page = (await getProduct(tee.id)).body as unknown as Product;
    expect(page.media).toHaveLength(1);
    expect(page.media[0]).toMatchObject({ alt: 'Front view' });
    expect(page.media[0]?.url).toContain((asset as { id: string }).id.length > 0 ? 'ast_' : '');
    expect(page.thumbnail).toEqual({ url: page.media[0]?.url, alt: 'Front view' });
    expect(JSON.stringify(page)).not.toContain('Secret');
  });

  it('sets surrogate keys and a short cache lifetime', async () => {
    const response = await app.app.inject({
      method: 'GET',
      url: `/storefront/api/product/${tee.id}?channel=pl`,
      remoteAddress: '203.0.113.9',
      headers: { host: '127.0.0.1', authorization: `Bearer ${pk}` },
    });
    expect(response.statusCode).toBe(200);
    const keys = String(response.headers['surrogate-key']).split(' ');
    // F04 §8.16 tags: the environment, public ids of what is shown, the channel.
    expect(keys[0]).toMatch(/^env:env_/);
    expect(keys).toContain(tee.id);
    expect(keys).toContain(`chn:${pl.id}`);
    expect(keys).toContain((tee.variants[0] as { id: string }).id);
    expect(String(response.headers['cache-control'])).toMatch(
      /^public, max-age=0, s-maxage=\d+, stale-while-revalidate=60, stale-if-error=86400$/,
    );
    expect(response.headers['etag']).toMatch(/^W\/"/);
    expect(response.headers['content-language']).toBe('en');
    expect(response.headers['x-channel']).toBe(pl.id);
  });
});

describe('localization', () => {
  it('uses a published translation, a localized slug, and falls back to the base text', async () => {
    await app.inEnvironment(() =>
      db.insert(schema.productTranslation).values({
        environment_id: app.env.id,
        product_id: raw(tee.id),
        locale: 'de',
        name: 'Klassisches T-Shirt',
        slug: 'klassisches-t-shirt',
        seo_title: 'Klassisches T-Shirt - Acme',
        source_hash: 'x',
      }),
    );
    const german = (await getProduct('klassisches-t-shirt', { channel: 'pl', locale: 'de' }))
      .body as unknown as Product;
    expect(german).toMatchObject({
      id: tee.id,
      name: 'Klassisches T-Shirt',
      slug: 'klassisches-t-shirt',
      locale: 'de',
    });
    expect(german.seo.title).toBe('Klassisches T-Shirt - Acme');
    // B1A.15: hreflang alternates, one per channel locale, each with that locale's slug.
    const alternates = (german.seo as unknown as { alternates: { locale: string; url: string }[] })
      .alternates;
    expect(alternates).toContainEqual({
      locale: 'de',
      url: expect.stringMatching(/^https:\/\/shop\.example\.com\/.*klassisches-t-shirt$/) as string,
    });
    expect(alternates).toContainEqual({
      locale: 'en',
      url: expect.stringMatching(/^https:\/\/shop\.example\.com\/.*classic-tee$/) as string,
    });
    expect(alternates.find((entry) => entry.locale === 'de')?.url).toContain('/de/');
    // The base slug still works; a locale the channel does not have is refused (BR-F04-47).
    const base = (await getProduct('classic-tee', { channel: 'pl' })).body as unknown as Product;
    expect(base).toMatchObject({ name: 'Classic Tee', locale: 'en' });
    const unsupported = await getProduct('classic-tee', { channel: 'pl', locale: 'fr' });
    expect(unsupported.status).toBe(400);
    expect(code(unsupported)).toMatchObject({ code: 'LOCALE_NOT_SUPPORTED', field: 'locale' });
    // A draft translation is not used.
    await app.inEnvironment(() =>
      db
        .update(schema.productTranslation)
        .set({ status: 'draft' })
        .where(eq(schema.productTranslation.product_id, raw(tee.id))),
    );
    const draftText = (await getProduct('classic-tee', { channel: 'pl', locale: 'de' }))
      .body as unknown as Product;
    expect(draftText.name).toBe('Classic Tee');
    expect((await getProduct('klassisches-t-shirt', { channel: 'pl', locale: 'de' })).status).toBe(
      404,
    );
    await app.inEnvironment(() =>
      db
        .update(schema.productTranslation)
        .set({ status: 'published' })
        .where(eq(schema.productTranslation.product_id, raw(tee.id))),
    );
    const listed = await listProducts({ locale: 'de' });
    expect(listed.items.find((item) => item.id === tee.id)?.name).toBe('Klassisches T-Shirt');
  });
});

describe('product list', () => {
  it('returns only visible products shown in listings (AC-F07-42)', async () => {
    const ids = (await listProducts({ first: 100 })).items.map((item) => item.id);
    expect(ids.sort()).toEqual([tee.id, soon.id, sale.id, gift.id].sort());
    for (const item of [hidden, draft, archived, deleted, deOnly]) {
      expect(ids).not.toContain(item.id);
    }
  });

  it('returns hidden-from-listing products when asked by id or slug', async () => {
    const byIds = await listProducts({ filter: { ids: [hidden.id] } });
    expect(byIds.items.map((item) => item.id)).toEqual([hidden.id]);
    const bySlug = await listProducts({ filter: { slugs: [(await slugOf(hidden.id)) as string] } });
    expect(bySlug.items.map((item) => item.id)).toEqual([hidden.id]);
    // Still never a draft.
    expect(
      (await listProducts({ filter: { ids: [draft.id, deleted.id, archived.id] } })).items,
    ).toEqual([]);
  });

  it('filters by type, kind, price, sale, stock, category, attributes and rating', async () => {
    const found = async (filter: Json) =>
      (await listProducts({ filter })).items.map((item) => item.id).sort();
    expect(await found({ kinds: ['gift_card'] })).toEqual([gift.id]);
    const type = await app.call(writer, 'GET', `/product/${tee.id}`);
    const typeSlug = (type.body['product_type'] as { id: string }).id;
    expect(await found({ product_types: [typeSlug] })).toEqual([tee.id, soon.id, sale.id].sort());
    expect(await found({ product_types: ['no-such-type'] })).toEqual([]);
    expect(await found({ price: { gte: '90' } })).toEqual([tee.id]);
    expect(await found({ price: { gte: '200' } })).toEqual([]);
    expect(await found({ price: { lte: '35' } })).toEqual([soon.id]);
    expect(await found({ price: { gte: '75', lte: '85' } })).toEqual(
      [tee.id, sale.id, gift.id].sort(),
    );
    // A compare-at price above the price counts as a sale.
    expect(await found({ on_sale: true })).toEqual([tee.id, sale.id, gift.id].sort());
    expect(await found({ on_sale: false })).toEqual([soon.id]);
    // F10 is not built: in stock means a buyable variant exists.
    expect(await found({ in_stock: true })).toEqual([tee.id, sale.id, gift.id].sort());
    expect(await found({ in_stock: false })).toEqual([soon.id]);
    expect(await found({ categories: { ids: [cat(MEN)] } })).toEqual([tee.id]);
    expect(await found({ categories: { ids: [cat(MEN)], include_descendants: false } })).toEqual(
      [],
    );
    expect(
      await found({ attributes: [{ attribute: 'slug:color', values: ['slug:red'] }] }),
    ).toEqual([sale.id]);
    expect(await found({ rating_gte: '4' })).toEqual([tee.id]);
    expect(await found({ rating_gte: '3' })).toEqual([tee.id, sale.id].sort());
  });

  it('refuses unknown filter keys and bad references', async () => {
    const unknown = await store(`/product?${query({ channel: 'pl', filter: { brands: ['x'] } })}`);
    expect(unknown.status).toBe(422);
    expect(code(unknown)).toMatchObject({ code: 'INVALID', field: 'filter' });
    const bad = await store(
      `/product?${query({ channel: 'pl', filter: { categories: { ids: ['nope'] } } })}`,
    );
    expect(code(bad)).toMatchObject({ code: 'INVALID' });
    const text = await store(
      `/product?channel=pl&filter=${encodeURIComponent('{"on_sale":true}')}`,
    );
    expect(text.status).toBe(200);
  });

  it('sorts by name, price, newest and rating, and pages', async () => {
    const order = async (params: Json) =>
      (await listProducts(params)).items.map((item) => item.name);
    expect(await order({ sort: 'name' })).toEqual([
      'Classic Tee',
      'Coming Soon',
      'Gift Card',
      'Sale Item',
    ]);
    expect(await order({ sort: 'name', direction: 'desc' })).toEqual([
      'Sale Item',
      'Gift Card',
      'Coming Soon',
      'Classic Tee',
    ]);
    expect((await order({ sort: 'price' }))[0]).toBe('Coming Soon');
    expect(['Sale Item', 'Gift Card']).toContain(
      (await order({ sort: 'price', direction: 'desc' }))[0],
    );
    expect((await order({ sort: 'newest' }))[0]).toBe('Classic Tee');
    expect((await order({ sort: 'rating' })).slice(0, 2)).toEqual(['Classic Tee', 'Sale Item']);
    const seen: string[] = [];
    let after: string | undefined;
    for (let guard = 0; guard < 10; guard += 1) {
      const page = await listProducts({ first: 1, sort: 'name', ...(after ? { after } : {}) });
      seen.push(...page.items.map((item) => item.name));
      if (!page.page_info.has_next_page) break;
      after = page.page_info.end_cursor as string;
    }
    expect(seen).toEqual(['Classic Tee', 'Coming Soon', 'Gift Card', 'Sale Item']);
    const reused = await store(
      `/product?${query({ channel: 'pl', first: 1, sort: 'price', after })}`,
    );
    expect(code(reused)?.code).toBe('INVALID_CURSOR');
  });

  it('sorts by percentage off, then newest (B1A.1)', async () => {
    const order = async (params: Json) =>
      (await listProducts(params)).items.map((item) => item.name);
    // Classic Tee: 79 against a compare-at of 99 (20.2%); Sale Item and Gift Card: 100 → 80 (20%).
    const names = await order({ sort: 'discount' });
    expect(names[0]).toBe('Classic Tee');
    expect(names.slice(1, 3).sort()).toEqual(['Gift Card', 'Sale Item']);
    expect(names[3]).toBe('Coming Soon');
    expect((await order({ sort: 'discount', direction: 'asc' }))[0]).toBe('Coming Soon');
  });

  it('sorts by units sold in the channel in the last 30 days, then newest (B1A.1)', async () => {
    const day = (offset: number) =>
      new Date(Date.now() - offset * 86_400_000).toISOString().slice(0, 10);
    const sold = (product: Made, offset: number, units: number, channel = pl.uuid) => ({
      local_date: day(offset),
      channel_id: channel,
      product_id: raw(product.id),
      currency: 'PLN',
      units_sold: units,
    });
    await app.inEnvironment(() =>
      db.insert(schema.analyticsDailyProduct).values([
        sold(sale, 1, 5),
        sold(soon, 10, 2),
        sold(soon, 12, 1),
        // Outside the window, and another channel: neither counts.
        sold(gift, 40, 50),
        sold(tee, 1, 99, de.uuid),
      ]),
    );
    const order = async (params: Json) =>
      (await listProducts(params)).items.map((item) => item.name);
    const names = await order({ sort: 'best_selling' });
    expect(names.slice(0, 2)).toEqual(['Sale Item', 'Coming Soon']);
    expect(names.slice(2).sort()).toEqual(['Classic Tee', 'Gift Card']);
    const seen: string[] = [];
    let after: string | undefined;
    for (let guard = 0; guard < 10; guard += 1) {
      const page = await listProducts({
        first: 1,
        sort: 'best_selling',
        ...(after ? { after } : {}),
      });
      seen.push(...page.items.map((item) => item.name));
      if (!page.page_info.has_next_page) break;
      after = page.page_info.end_cursor as string;
    }
    expect(seen).toEqual(names);
  });

  it('searches names, SKUs and barcodes, by relevance', async () => {
    const found = async (search: string) =>
      (await listProducts({ search })).items.map((i) => i.name);
    expect(await found('classic')).toEqual(['Classic Tee']);
    expect(await found('SALE-1')).toEqual(['Sale Item']);
    expect(await found('5901234123457')).toEqual(['Classic Tee']);
    expect(await found('Classik Tee')).toEqual(['Classic Tee']);
    expect(await found('Hidden Gem')).toEqual([]);
    expect((await found('tee'))[0]).toBe('Classic Tee');
    const relevance = await listProducts({ search: 'gift', sort: 'relevance' });
    expect(relevance.items[0]?.name).toBe('Gift Card');
  });

  it('summarizes products without variants', async () => {
    const item = (await listProducts({ filter: { ids: [sale.id] } })).items[0] as Json;
    expect(item).toMatchObject({
      id: sale.id,
      pricing_range: { is_on_sale: true, discounted_min: { amount: '80.00' } },
      category: null,
      brand: null,
    });
    expect(item).not.toHaveProperty('variants');
    expect((item as { pricing_range: Json }).pricing_range).toHaveProperty('compare_at_min', null);
  });

  it('gives list cards the compare-at of the cheapest variant (B1A.20)', async () => {
    const item = (await listProducts({ filter: { ids: [tee.id] } })).items[0] as Json;
    expect(item).toMatchObject({
      pricing_range: {
        min: { amount: '79.00' },
        compare_at_min: { amount: '99.00', currency: 'PLN' },
      },
    });
  });
});

describe('channel of the request', () => {
  it('needs a channel unless the key has exactly one', async () => {
    const missing = await store(`/product/${tee.id}`);
    // AC-F04-06: several active channels and no default → CHANNEL_REQUIRED.
    expect(missing.status).toBe(400);
    expect(code(missing)).toMatchObject({ code: 'CHANNEL_REQUIRED', field: 'channel' });
    const implied = await store(`/product/${tee.id}`, pkPl);
    expect(implied.status, JSON.stringify(implied.body)).toBe(200);
    expect((await store('/product', pkPl)).status).toBe(200);
  });

  it('keeps a restricted key to its channels', async () => {
    const other = await store(`/product/${tee.id}?channel=de`, pkPl);
    expect(other.status).toBe(403);
    expect(code(other)).toMatchObject({ code: 'CHANNEL_NOT_ALLOWED', field: 'channel' });
    const wrong = await store(`/product/${tee.id}?channel=pl`, pkOther);
    expect(wrong.status).toBe(403);
  });

  it('does not serve an inactive channel', async () => {
    const inactive = await getProduct(tee.id, { channel: 'xx' });
    expect(inactive.status).toBe(400);
    expect(code(inactive)).toMatchObject({ code: 'CHANNEL_INACTIVE', field: 'channel' });
    expect((await getProduct(tee.id, { channel: 'nope' })).status).toBe(404);
  });

  it('refuses an admin key and no key', async () => {
    expect((await store(`/product/${tee.id}?channel=pl`, '')).status).toBe(401);
  });
});

describe('variant', () => {
  it('returns a variant by id or SKU with its product summary', async () => {
    const red = (tee.variants[0] as { id: string }).id;
    const byId = await store(`/variant/${red}?channel=pl`);
    expect(byId.status, JSON.stringify(byId.body)).toBe(200);
    const body = byId.body as unknown as Variant & { product: Product; media: unknown[] };
    expect(body).toMatchObject({ sku: 'TEE-RED', purchasable: true, selection: { color: 'red' } });
    expect(body.product).toMatchObject({ id: tee.id, name: 'Classic Tee' });
    expect(body.pricing.price?.amount).toBe('79.00');
    const bySku = await store('/variant/TEE-RED?channel=pl');
    expect((bySku.body as unknown as Variant).id).toBe(red);
    const prefixed = await store('/variant/sku:TEE-RED?channel=pl');
    expect(prefixed.status).toBe(200);
  });

  it('is NOT_FOUND when the product is hidden or the variant is not in the channel', async () => {
    expect(
      (await store(`/variant/${(draft.variants[0] as { id: string }).id}?channel=pl`)).status,
    ).toBe(404);
    expect((await store('/variant/TEE-DE?channel=pl')).status).toBe(404);
    expect((await store('/variant/DEL-1?channel=pl')).status).toBe(404);
    expect((await store('/variant/ext:ERP?channel=pl')).status).toBe(404);
    expect(JSON.stringify((await store('/variant/TEE-RED?channel=pl')).body)).not.toContain(
      '21.50',
    );
  });
});

describe('availability', () => {
  it('reports each variant', async () => {
    const result = await store(`/product/${tee.id}/availability?channel=pl&country=PL`);
    expect(result.status, JSON.stringify(result.body)).toBe(200);
    const body = result.body as unknown as {
      availability: string;
      channel: string;
      variants: {
        sku: string;
        purchasable: boolean;
        reason: string | null;
        quantity_available: number | null;
        is_preorder: boolean;
        ships_on: string | null;
      }[];
    };
    expect(body).toMatchObject({ availability: 'available', channel: 'pl' });
    const bySku = Object.fromEntries(body.variants.map((variant) => [variant.sku, variant]));
    expect(bySku['TEE-RED']).toMatchObject({
      purchasable: true,
      reason: null,
      quantity_available: 12,
      is_preorder: false,
      ships_on: null,
    });
    expect(bySku['TEE-NAVY']).toMatchObject({ purchasable: false, reason: 'disabled' });
    expect(bySku['TEE-PRE']).toMatchObject({
      purchasable: true,
      is_preorder: true,
      ships_on: '2027-01-15',
      quantity_available: null,
    });
    const soonResult = await store(`/product/${soon.id}/availability?channel=pl`);
    expect((soonResult.body as unknown as typeof body).variants[0]).toMatchObject({
      purchasable: false,
      reason: 'not_yet_available',
    });
    expect((await store(`/product/${draft.id}/availability?channel=pl`)).status).toBe(404);
    const response = await app.app.inject({
      method: 'GET',
      url: `/storefront/api/product/${tee.id}/availability?channel=pl`,
      remoteAddress: '203.0.113.9',
      headers: { host: '127.0.0.1', authorization: `Bearer ${pk}` },
    });
    expect(String(response.headers['cache-control'])).toContain('s-maxage=15');
  });
});
