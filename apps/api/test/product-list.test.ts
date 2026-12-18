import { decodePublicId, encodePublicId } from '@commerce/contracts';
import { db, eq, schema, sql, type SQL } from '@commerce/db';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  FlatCategoryTree,
  NoAttributeFilters,
  type AttributeFilter,
  type AttributeFilters,
  type CategoryTree,
} from '../src/products/ports.js';
import {
  errorOf,
  startCatalogApp,
  uniqueName,
  type CatalogApp,
  type Json,
} from './support/catalog-app.js';

/**
 * F07.6: the admin product and variant lists: predicate filters, the catalog filter (categories
 * with descendants, availability, price, attributes, missing information), sorts, search,
 * pagination, channel restriction, the trash view and what a reader may see.
 */

const BASE = [
  'products:read',
  'products:write',
  'products:publish',
  'products:delete',
  'product_types:read',
  'product_types:write',
  'attributes:read',
  'attributes:write',
];

// Fixed ids for the F08 entities the tests stand in for.
const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const MEN = uuid(1);
const SHIRTS = uuid(2); // child of Men
const POLOS = uuid(3); // child of Shirts
const WOMEN = uuid(4);
const BRAND_A = uuid(10);
const BRAND_B = uuid(11);
const cat = (id: string) => encodePublicId('cat', id);

/** A tree stub: Men > Shirts > Polos, and additional-category memberships kept in memory. */
class StubTree implements CategoryTree {
  readonly children = new Map<string, string[]>([
    [MEN, [SHIRTS]],
    [SHIRTS, [POLOS]],
  ]);
  readonly additional = new Map<string, string[]>(); // product uuid -> categories

  descendants(ids: readonly string[]): Promise<string[]> {
    const out = new Set<string>(ids);
    const queue = [...ids];
    while (queue.length > 0) {
      for (const child of this.children.get(queue.shift() as string) ?? []) {
        if (!out.has(child)) {
          out.add(child);
          queue.push(child);
        }
      }
    }
    return Promise.resolve([...out]);
  }

  additionalMembership(productId: SQL, categoryIds: readonly string[]): SQL | null {
    const members = [...this.additional]
      .filter(([, cats]) => cats.some((id) => categoryIds.includes(id)))
      .map(([product]) => product);
    if (members.length === 0) return sql`false`;
    return sql`${productId} in (${sql.join(
      members.map((id) => sql`${id}`),
      sql`, `,
    )})`;
  }
}

/** Attribute values kept in memory: `<attribute>=<value>` per product or variant uuid. */
class StubAttributes implements AttributeFilters {
  readonly values = new Map<string, Set<string>>();
  readonly incomplete = new Set<string>();

  set(owner: string, attribute: string, value: string): void {
    const held = this.values.get(owner) ?? new Set<string>();
    held.add(`${attribute}=${value}`);
    this.values.set(owner, held);
  }

  matching(
    _owner: 'product' | 'variant',
    ownerId: SQL,
    filters: readonly AttributeFilter[],
  ): SQL | null {
    const ids = [...this.values]
      .filter(([, held]) =>
        filters.every((filter) =>
          (filter.values ?? []).some((value) => held.has(`${filter.attribute}=${value}`)),
        ),
      )
      .map(([id]) => id);
    if (ids.length === 0) return sql`false`;
    return sql`${ownerId} in (${sql.join(
      ids.map((id) => sql`${id}`),
      sql`, `,
    )})`;
  }

  missingRequired(ownerId: SQL): SQL | null {
    // Nothing marked: the port has no opinion and the column `missing_required_count` is used.
    if (this.incomplete.size === 0) return null;
    return sql`${ownerId} in (${sql.join(
      [...this.incomplete].map((id) => sql`${id}`),
      sql`, `,
    )})`;
  }
}

type ListedChannel = {
  channel: string;
  is_visible: boolean;
  availability: string;
  price_min: string | null;
  price_max: string | null;
  discounted_price_min: string | null;
  is_on_sale: boolean;
  currency: string;
};
type Item = {
  id: string;
  name: string;
  slug: string;
  status: string;
  product_type: { id: string; kind: string };
  primary_category: string | null;
  brand: string | null;
  thumbnail: string | null;
  variants_count: number;
  default_sku: string | null;
  external_reference: string | null;
  channels: ListedChannel[];
  deleted_at: string | null;
  purge_after: string | null;
  rating: { average: string | null; count: number };
  missing_required_count: number;
};
type Page = {
  items: Item[];
  page_info: { has_next_page: boolean; end_cursor: string | null };
  total_count?: number;
};
type VariantItem = {
  id: string;
  sku: string | null;
  product_id: string;
  channel_listings: { channel: string; price: string | null; cost?: string | null }[];
};

let app: CatalogApp;
const clock = new Date();
const tree = new StubTree();
const attributes = new StubAttributes();
let writer: string;
let reader: string;
let restricted: string;
let nobody: string;
let pl: { uuid: string; id: string };
let de: { uuid: string; id: string };
let standardType: string;
let digitalType: string;

const minutes = (n: number) => new Date(clock.getTime() + n * 60_000).toISOString();
const names = (page: Page) => page.items.map((item) => item.name);

beforeAll(async () => {
  app = await startCatalogApp({
    slug: 'plist',
    products: { now: () => clock, categories: tree, attributeFilters: attributes },
  });
  pl = await app.seedChannel('PL', 'PLN');
  de = await app.seedChannel('DE', 'PLN');
  writer = await app.seedKey([...BASE, 'products:read_cost']);
  reader = await app.seedKey(['products:read']);
  restricted = await app.seedKey(['products:read', 'products:read_cost'], [pl.uuid]);
  nobody = await app.seedKey(['product_types:read']);
  const standard = await app.call(writer, 'POST', '/product-type', {
    name: uniqueName('Standard'),
    has_variants: true,
  });
  standardType = standard.body['id'] as string;
  const digital = await app.call(writer, 'POST', '/product-type', {
    name: uniqueName('Digital'),
    has_variants: false,
    kind: 'digital',
  });
  digitalType = digital.body['id'] as string;
}, 120_000);
afterAll(() => app.stop());

const query = (params: Record<string, unknown>) =>
  Object.entries(params)
    .map(
      ([key, value]) =>
        `${key}=${encodeURIComponent(typeof value === 'string' ? value : JSON.stringify(value))}`,
    )
    .join('&');
const list = (params: Record<string, unknown> = {}, token = writer) =>
  app.call(token, 'GET', `/product?${query(params)}`);
const page = async (params: Record<string, unknown> = {}, token = writer): Promise<Page> => {
  const result = await list(params, token);
  expect(result.status, JSON.stringify(result.body)).toBe(200);
  return result.body as unknown as Page;
};
const variants = async (params: Record<string, unknown> = {}, token = writer) => {
  const result = await app.call(token, 'GET', `/variant?${query(params)}`);
  expect(result.status, JSON.stringify(result.body)).toBe(200);
  return result.body as unknown as { items: VariantItem[]; page_info: Page['page_info'] };
};

async function make(body: Json): Promise<Item> {
  const made = await app.call(writer, 'POST', '/product', {
    product_type: standardType,
    primary_category: cat(WOMEN),
    ...body,
  });
  expect(made.status, JSON.stringify(made.body)).toBe(201);
  return made.body as unknown as Item;
}
const raw = (id: string) => decodePublicId('prd', id) as string;
const patchRow = (id: string, values: Partial<typeof schema.product.$inferInsert>) =>
  app.inEnvironment(() =>
    db
      .update(schema.product)
      .set(values)
      .where(eq(schema.product.id, raw(id))),
  );

const published = (channel: string, extra: Json = {}) => ({
  channel,
  is_published: true,
  published_at: minutes(-5),
  available_for_purchase_at: minutes(-1),
  ...extra,
});

let alpha: Item;
let beta: Item;
let gamma: Item;
let delta: Item;
let epsilon: Item;
let zeta: Item;

/** A small catalog every test below reads; written once. */
describe('catalog', () => {
  it('seeds products', async () => {
    alpha = await make({
      name: 'Alpha Tee',
      status: 'active',
      primary_category: cat(SHIRTS),
      brand: encodePublicId('brd', BRAND_A),
      external_reference: 'ERP-1',
      metadata: { season: 'SS26' },
      channel_listings: [published(pl.id)],
      variants: [
        {
          sku: 'ALP-1',
          gtin: '5901234123457',
          channel_listings: [{ channel: pl.id, price: '50.00', cost: '20.00' }],
        },
        { sku: 'ALP-2', channel_listings: [{ channel: pl.id, price: '70.00', cost: '25.00' }] },
      ],
    });
    beta = await make({
      name: 'Beta Hoodie',
      status: 'active',
      primary_category: cat(MEN),
      brand: encodePublicId('brd', BRAND_B),
      channel_listings: [
        { channel: pl.id, is_published: true, published_at: minutes(-5) },
        { channel: de.id, is_published: true, published_at: minutes(60) },
      ],
      variants: [
        {
          sku: 'BET-1',
          channel_listings: [{ channel: pl.id, price: '200.00', compare_at: '250.00' }],
        },
      ],
    });
    gamma = await make({
      name: 'Gamma Cap',
      primary_category: null,
      variants: [{ sku: 'GAM-1' }],
    });
    const course = await app.call(writer, 'POST', '/product', {
      product_type: digitalType,
      name: 'Delta Course',
      primary_category: cat(WOMEN),
      external_reference: 'ERP-2',
    });
    expect(course.status, JSON.stringify(course.body)).toBe(201);
    delta = course.body as unknown as Item;
    epsilon = await make({ name: 'Epsilon Socks', status: 'active', variants: [{ sku: 'EPS-1' }] });
    expect((await app.call(writer, 'POST', `/product/${epsilon.id}/archive`, {})).status).toBe(200);
    zeta = await make({ name: 'Zeta Scarf', variants: [{ sku: 'ZET-1' }, { sku: 'ZET-2' }] });
    expect((await app.call(writer, 'DELETE', `/product/${zeta.id}`, {})).status).toBe(200);

    await patchRow(alpha.id, { rating_average: '4.50', rating_count: 10 });
    await patchRow(beta.id, { rating_average: '3.00', rating_count: 2, missing_required_count: 2 });
    tree.additional.set(raw(gamma.id), [WOMEN]);
    tree.additional.set(raw(delta.id), [SHIRTS]);
  }, 120_000);
});

describe('predicate filter', () => {
  it('filters by status, kind and product type', async () => {
    expect(names(await page({ filter: { status: { in: ['active'] } } })).sort()).toEqual([
      'Alpha Tee',
      'Beta Hoodie',
    ]);
    expect(names(await page({ filter: { status: { eq: 'archived' } } }))).toEqual([
      'Epsilon Socks',
    ]);
    expect(names(await page({ filter: { kind: { eq: 'digital' } } }))).toEqual(['Delta Course']);
    const byType = await page({ filter: { product_type: { eq: digitalType } } });
    expect(names(byType)).toEqual(['Delta Course']);
    expect(byType.items[0]?.product_type.kind).toBe('digital');
  });

  it('filters by brand, primary category, name, slug and external reference', async () => {
    const brand = encodePublicId('brd', BRAND_B);
    expect(names(await page({ filter: { brand: { eq: brand } } }))).toEqual(['Beta Hoodie']);
    expect(names(await page({ filter: { brand: { is_null: false } } })).sort()).toEqual([
      'Alpha Tee',
      'Beta Hoodie',
    ]);
    expect(names(await page({ filter: { primary_category: { eq: cat(MEN) } } }))).toEqual([
      'Beta Hoodie',
    ]);
    expect(names(await page({ filter: { name: { starts_with: 'gam' } } }))).toEqual(['Gamma Cap']);
    expect(names(await page({ filter: { slug: { contains: 'hood' } } }))).toEqual(['Beta Hoodie']);
    expect(names(await page({ filter: { external_reference: { eq: 'ERP-2' } } }))).toEqual([
      'Delta Course',
    ]);
    expect(
      names(await page({ filter: { external_reference: { starts_with: 'ERP' } } })).sort(),
    ).toEqual(['Alpha Tee', 'Delta Course']);
  });

  it('filters by counts, ids, dates and metadata', async () => {
    expect(names(await page({ filter: { variants_count: { gte: 2 } } })).sort()).toEqual([
      'Alpha Tee',
    ]);
    expect(names(await page({ filter: { missing_required_count: { gt: 0 } } }))).toEqual([
      'Beta Hoodie',
    ]);
    expect(names(await page({ filter: { id: { in: [alpha.id, gamma.id] } } })).sort()).toEqual([
      'Alpha Tee',
      'Gamma Cap',
    ]);
    expect(
      (
        await page({
          filter: {
            and: [{ created_at: { gte: minutes(-60) } }, { created_at: { lte: minutes(60) } }],
          },
        })
      ).items,
    ).toHaveLength(5);
    expect(
      (await page({ filter: { updated_at: { lt: '2000-01-01T00:00:00Z' } } })).items,
    ).toHaveLength(0);
    expect(names(await page({ filter: { 'metadata.season': { eq: 'SS26' } } }))).toEqual([
      'Alpha Tee',
    ]);
    expect(
      names(
        await page({
          filter: { or: [{ name: { eq: 'Alpha Tee' } }, { not: { status: { neq: 'draft' } } }] },
        }),
      ).sort(),
    ).toEqual(['Alpha Tee', 'Delta Course', 'Gamma Cap']);
  });

  it('rejects fields and values it cannot filter on', async () => {
    const unknown = await list({ filter: { cost: { eq: '1' } } });
    expect(unknown.status).toBe(422);
    expect(errorOf(unknown)).toMatchObject({ code: 'INVALID', field: 'filter.cost' });
    const badId = await list({ filter: { id: { eq: 'nope' } } });
    expect(errorOf(badId)).toMatchObject({ code: 'INVALID', field: 'filter.id' });
    const badCatalog = await list({ catalog_filter: { categories: { ids: [] } } });
    expect(errorOf(badCatalog)).toMatchObject({ code: 'INVALID', field: 'catalog_filter' });
    const emptyTags = await list({ catalog_filter: { tags: { ids: [], match: 'any' } } });
    expect(emptyTags.status).toBe(200);
  });
});

describe('catalog filter', () => {
  it('matches a category and its descendants, primary or additional (AC-F07-41)', async () => {
    const withDescendants = await page({
      catalog_filter: { categories: { ids: [cat(MEN)], include_descendants: true } },
    });
    // Alpha: primary Shirts (child of Men); Beta: primary Men; Delta: additional Shirts.
    expect(names(withDescendants).sort()).toEqual(['Alpha Tee', 'Beta Hoodie', 'Delta Course']);

    const own = await page({
      catalog_filter: { categories: { ids: [cat(MEN)], include_descendants: false } },
    });
    expect(names(own)).toEqual(['Beta Hoodie']);

    const primaryOnly = await page({
      catalog_filter: { categories: { ids: [cat(MEN)], match: 'primary' } },
    });
    expect(names(primaryOnly).sort()).toEqual(['Alpha Tee', 'Beta Hoodie']);

    const deep = await page({ catalog_filter: { categories: { ids: [cat(POLOS)] } } });
    expect(deep.items).toHaveLength(0);

    const women = await page({ catalog_filter: { categories: { ids: [cat(WOMEN)] } } });
    // Delta and Epsilon have it as primary, Gamma as an additional category; Zeta is in the trash.
    expect(names(women).sort()).toEqual(['Delta Course', 'Epsilon Socks', 'Gamma Cap']);
  });

  it('filters on having a category', async () => {
    expect(names(await page({ catalog_filter: { has_category: false } }))).toEqual(['Gamma Cap']);
    expect((await page({ catalog_filter: { has_category: true } })).items).toHaveLength(4);
  });

  it('filters on the availability in a channel', async () => {
    const state = async (value: string[], channel = pl.id) =>
      names(
        await page({ catalog_filter: { channel_availability: { channel, state: value } } }),
      ).sort();
    expect(await state(['available'])).toEqual(['Alpha Tee']);
    expect(await state(['coming_soon'])).toEqual(['Beta Hoodie']);
    expect(await state(['not_listed'])).toEqual(['Delta Course', 'Epsilon Socks', 'Gamma Cap']);
    expect(await state(['scheduled'], de.id)).toEqual(['Beta Hoodie']);
    expect(await state(['available', 'coming_soon'])).toEqual(['Alpha Tee', 'Beta Hoodie']);
    expect(await state(['hidden'])).toEqual([]);
  });

  it('filters on price and on sale, per channel', async () => {
    const price = async (range: Json) =>
      names(await page({ catalog_filter: { price: { channel: pl.id, ...range } } }));
    expect(await price({ gte: '100' })).toEqual(['Beta Hoodie']);
    expect(await price({ lte: '60' })).toEqual(['Alpha Tee']);
    expect((await price({ gte: '40', lte: '300' })).sort()).toEqual(['Alpha Tee', 'Beta Hoodie']);
    expect(await price({ gte: '500' })).toEqual([]);
    expect(
      names(await page({ catalog_filter: { on_sale: { channel: pl.id, value: true } } })),
    ).toEqual(['Beta Hoodie']);
    expect(
      names(await page({ catalog_filter: { on_sale: { channel: pl.id, value: false } } })),
    ).not.toContain('Beta Hoodie');
  });

  it('filters on attribute values through the port', async () => {
    attributes.set(raw(alpha.id), 'slug:color', 'slug:red');
    attributes.set(raw(gamma.id), 'slug:color', 'slug:blue');
    const filtered = await page({
      catalog_filter: { attributes: [{ attribute: 'slug:color', values: ['slug:red'] }] },
    });
    expect(names(filtered)).toEqual(['Alpha Tee']);
    const none = await page({
      catalog_filter: { attributes: [{ attribute: 'slug:size', values: ['slug:m'] }] },
    });
    expect(none.items).toHaveLength(0);
  });

  it('finds products by what they miss', async () => {
    const missing = async (...fields: string[]) =>
      names(await page({ catalog_filter: { missing: fields } })).sort();
    expect(await missing('primary_category')).toEqual(['Gamma Cap']);
    expect(await missing('media')).toHaveLength(5);
    expect(await missing('seo_description', 'primary_category')).toEqual(['Gamma Cap']);
    // A product is missing a GTIN when any live variant lacks one: Alpha's second does.
    expect(await missing('gtin')).toHaveLength(5);
    expect(await missing('required_attributes')).toEqual(['Beta Hoodie']);
    attributes.incomplete.add(raw(gamma.id));
    expect(await missing('required_attributes')).toEqual(['Gamma Cap']);
    attributes.incomplete.clear();
    // Beta and Alpha are listed in PL; every variant of Alpha is priced, Beta's is too.
    expect(await missing(`price:${pl.id}`)).toEqual([]);
    expect(await missing('translation:de')).toHaveLength(5);
  });

  it('finds products by SKU prefix and GTIN', async () => {
    expect(names(await page({ catalog_filter: { has_variants_with_sku: 'alp*' } }))).toEqual([
      'Alpha Tee',
    ]);
    expect(names(await page({ catalog_filter: { has_variants_with_sku: 'BET-1' } }))).toEqual([
      'Beta Hoodie',
    ]);
    expect(names(await page({ catalog_filter: { gtin: '5901234123457' } }))).toEqual(['Alpha Tee']);
  });

  it('accepts the catalog filter as JSON text', async () => {
    const result = await list({ catalog_filter: JSON.stringify({ has_category: false }) });
    expect(names(result.body as unknown as Page)).toEqual(['Gamma Cap']);
    const broken = await app.call(writer, 'GET', '/product?catalog_filter=%7Bnope');
    expect(errorOf(broken)).toMatchObject({ code: 'INVALID_FORMAT', field: 'catalog_filter' });
  });
});

describe('sorting', () => {
  const order = async (sort: Json[], extra: Json = {}) => names(await page({ sort, ...extra }));

  it('sorts by name, status and type', async () => {
    expect(await order([{ field: 'name' }])).toEqual([
      'Alpha Tee',
      'Beta Hoodie',
      'Delta Course',
      'Epsilon Socks',
      'Gamma Cap',
    ]);
    expect((await order([{ field: 'name', direction: 'desc' }]))[0]).toBe('Gamma Cap');
    const byStatus = await order([{ field: 'status' }, { field: 'name' }]);
    expect(byStatus).toEqual([
      'Alpha Tee',
      'Beta Hoodie',
      'Epsilon Socks',
      'Delta Course',
      'Gamma Cap',
    ]);
    const byType = await order([{ field: 'product_type' }, { field: 'name' }]);
    expect(byType[0]).toBe('Delta Course');
  });

  it('sorts by created and updated time', async () => {
    expect((await order([{ field: 'created_at', direction: 'desc' }]))[0]).toBe('Epsilon Socks');
    expect((await order([{ field: 'created_at' }]))[0]).toBe('Alpha Tee');
    expect((await page()).items[0]?.name).toBe('Epsilon Socks'); // default: newest first
    const touched = await app.call(writer, 'PATCH', `/product/${gamma.id}`, {
      short_description: 'A cap',
    });
    expect(touched.status, JSON.stringify(touched.body)).toBe(200);
    expect((await order([{ field: 'updated_at', direction: 'desc' }]))[0]).toBe('Gamma Cap');
  });

  it('sorts by price in a channel, nulls last', async () => {
    const asc = await order([{ field: 'price' }], { channel: pl.id });
    expect(asc.slice(0, 2)).toEqual(['Alpha Tee', 'Beta Hoodie']);
    const desc = await order([{ field: 'price', direction: 'desc' }], { channel: pl.id });
    expect(desc.slice(0, 2)).toEqual(['Beta Hoodie', 'Alpha Tee']);
    const noChannel = await list({ sort: [{ field: 'price' }] });
    expect(errorOf(noChannel)).toMatchObject({ code: 'INVALID', field: 'channel' });
  });

  it('sorts by rating, variants and brand', async () => {
    expect((await order([{ field: 'rating', direction: 'desc' }]))[0]).toBe('Alpha Tee');
    expect((await order([{ field: 'variants_count', direction: 'desc' }]))[0]).toBe('Alpha Tee');
    const brands = await order([{ field: 'brand' }]);
    expect(brands.slice(0, 2)).toEqual(['Alpha Tee', 'Beta Hoodie']);
  });

  it('refuses sorts it does not have', async () => {
    const unknown = await list({ sort: [{ field: 'stock' }] });
    expect(errorOf(unknown)).toMatchObject({ code: 'INVALID' });
    const rank = await list({ sort: [{ field: 'rank' }] });
    expect(errorOf(rank)).toMatchObject({ code: 'INVALID', field: 'sort' });
  });
});

describe('search', () => {
  const found = async (search: string) => names(await page({ search })).sort();

  it('matches name, slug, SKU, GTIN, ISBN-style identifiers and external reference', async () => {
    expect(await found('alpha')).toEqual(['Alpha Tee']);
    expect(await found('hoodie')).toEqual(['Beta Hoodie']);
    expect(await found('gamma-cap')).toEqual(['Gamma Cap']);
    expect(await found('ALP-2')).toEqual(['Alpha Tee']);
    expect(await found('bet')).toEqual(['Beta Hoodie']);
    expect(await found('5901234123457')).toEqual(['Alpha Tee']);
    expect(await found('erp-')).toEqual(['Alpha Tee', 'Delta Course']);
    expect(await found('nothing like it')).toEqual([]);
  });

  it('falls back to trigram similarity on the name', async () => {
    expect(await found('Alpah Tee')).toEqual(['Alpha Tee']);
  });

  it('ranks by relevance by default and on request', async () => {
    const result = await page({ search: 'epsilon' });
    expect(result.items[0]?.name).toBe('Epsilon Socks');
    const ranked = await page({ search: 'tee', sort: [{ field: 'rank', direction: 'desc' }] });
    expect(ranked.items[0]?.name).toBe('Alpha Tee');
    // An exact SKU outranks a name hit.
    const bySku = await page({ search: 'GAM-1', sort: [{ field: 'rank', direction: 'desc' }] });
    expect(bySku.items[0]?.name).toBe('Gamma Cap');
  });
});

describe('paging', () => {
  it('pages with a cursor and counts', async () => {
    const seen: string[] = [];
    let after: string | undefined;
    let pages = 0;
    for (;;) {
      const result = await page({
        first: 2,
        sort: [{ field: 'name' }],
        include_total: true,
        ...(after ? { after } : {}),
      });
      expect(result.total_count).toBe(5);
      seen.push(...names(result));
      pages += 1;
      if (!result.page_info.has_next_page) break;
      after = result.page_info.end_cursor as string;
    }
    expect(pages).toBe(3);
    expect(seen).toEqual([
      'Alpha Tee',
      'Beta Hoodie',
      'Delta Course',
      'Epsilon Socks',
      'Gamma Cap',
    ]);
  });

  it('pages through nulls in a sort on price', async () => {
    const seen: string[] = [];
    let after: string | undefined;
    for (let guard = 0; guard < 10; guard += 1) {
      const result = await page({
        first: 2,
        channel: pl.id,
        sort: [{ field: 'price' }],
        ...(after ? { after } : {}),
      });
      seen.push(...names(result));
      if (!result.page_info.has_next_page) break;
      after = result.page_info.end_cursor as string;
    }
    expect(seen).toHaveLength(5);
    expect(new Set(seen).size).toBe(5);
    expect(seen.slice(0, 2)).toEqual(['Alpha Tee', 'Beta Hoodie']);
  });

  it('refuses a cursor from another query', async () => {
    const first = await page({ first: 1, sort: [{ field: 'name' }] });
    const reused = await list({
      first: 1,
      sort: [{ field: 'name', direction: 'desc' }],
      after: first.page_info.end_cursor,
    });
    expect(errorOf(reused)).toMatchObject({ code: 'INVALID_CURSOR' });
    const other = await list({
      first: 1,
      sort: [{ field: 'name' }],
      filter: { status: { eq: 'draft' } },
      after: first.page_info.end_cursor,
    });
    expect(errorOf(other)).toMatchObject({ code: 'INVALID_CURSOR' });
  });
});

describe('output', () => {
  it('summarizes a product without its variants', async () => {
    const result = await page({ filter: { id: { eq: alpha.id } }, channel: pl.id });
    const item = result.items[0] as Item & Json;
    expect(item).toMatchObject({
      name: 'Alpha Tee',
      slug: 'alpha-tee',
      status: 'active',
      variants_count: 2,
      default_sku: 'ALP-1',
      brand: encodePublicId('brd', BRAND_A),
      primary_category: cat(SHIRTS),
      external_reference: 'ERP-1',
      deleted_at: null,
      purge_after: null,
    });
    expect(item.rating).toEqual({ average: '4.5', count: 10 });
    expect(item.channels).toHaveLength(1);
    expect(item.channels[0]).toMatchObject({
      channel: pl.id,
      is_visible: true,
      availability: 'available',
      price_min: '50.00',
      price_max: '70.00',
      currency: 'PLN',
      is_on_sale: false,
    });
    expect(item).not.toHaveProperty('variants');
    expect(item).not.toHaveProperty('private_metadata');
  });

  it('reports every channel, or the one asked for', async () => {
    const all = await page({ filter: { id: { eq: beta.id } } });
    expect(all.items[0]?.channels.map((channel) => channel.channel).sort()).toEqual(
      [pl.id, de.id].sort(),
    );
    const de_ = all.items[0]?.channels.find((channel) => channel.channel === de.id);
    expect(de_?.availability).toBe('scheduled');
    const one = await page({ filter: { id: { eq: beta.id } }, channel: de.id });
    expect(one.items[0]?.channels).toHaveLength(1);
    const unknown = await list({ channel: encodePublicId('chn', uuid(99)) });
    expect(errorOf(unknown)).toMatchObject({ code: 'NOT_FOUND', field: 'channel' });
  });

  it('shows the thumbnail asset of the media', async () => {
    const asset = await app.inEnvironment(() =>
      db
        .insert(schema.asset)
        .values({
          kind: 'image' as const,
          status: 'ready' as const,
          source: 'upload' as const,
          name: 'Photo',
          seo_filename: 'photo',
        })
        .returning({ id: schema.asset.id }),
    );
    const assetId = encodePublicId('ast', (asset[0] as { id: string }).id);
    const added = await app.call(writer, 'POST', `/product/${alpha.id}/add-media`, {
      items: [{ asset: assetId }],
    });
    expect(added.status, JSON.stringify(added.body)).toBe(200);
    const result = await page({ filter: { id: { eq: alpha.id } } });
    expect(result.items[0]?.thumbnail).toBe(assetId);
    expect((await page({ filter: { id: { eq: beta.id } } })).items[0]?.thumbnail).toBeNull();
  });
});

describe('channel restriction (BR-F07-18)', () => {
  it('lists only the listings of the allowed channels', async () => {
    const result = await page({ filter: { id: { eq: beta.id } } }, restricted);
    expect(result.items[0]?.channels.map((channel) => channel.channel)).toEqual([pl.id]);
    expect((await page({}, restricted)).items).toHaveLength(5);
  });

  it('refuses a channel the caller may not read', async () => {
    const asked = await list({ channel: de.id }, restricted);
    expect(asked.status).toBe(403);
    expect(errorOf(asked)).toMatchObject({ code: 'PERMISSION_DENIED', field: 'channel' });
    const filtered = await list(
      { catalog_filter: { channel_availability: { channel: de.id, state: ['scheduled'] } } },
      restricted,
    );
    expect(errorOf(filtered)).toMatchObject({ code: 'PERMISSION_DENIED' });
    expect((await list({ channel: pl.id }, restricted)).status).toBe(200);
  });
});

describe('trash', () => {
  it('lists deleted products with their purge date', async () => {
    const live = await page();
    expect(names(live)).not.toContain('Zeta Scarf');
    const trash = await page({ include_deleted: true });
    expect(names(trash)).toEqual(['Zeta Scarf']);
    const item = trash.items[0] as Item;
    expect(item.deleted_at).toEqual(expect.any(String));
    expect(item.variants_count).toBe(2);
    const purge = new Date(item.purge_after as string).getTime();
    const deleted = new Date(item.deleted_at as string).getTime();
    expect(Math.round((purge - deleted) / 86_400_000)).toBe(30);
    const searched = await page({ include_deleted: true, search: 'ZET-2' });
    expect(names(searched)).toEqual(['Zeta Scarf']);
  });
});

describe('what the caller may see', () => {
  it('needs products:read', async () => {
    const denied = await list({}, nobody);
    expect(denied.status).toBe(403);
    expect(errorOf(denied)).toMatchObject({ code: 'PERMISSION_DENIED' });
    const unauthenticated = await app.call(undefined, 'GET', '/product');
    expect(unauthenticated.status).toBe(401);
    expect((await variants({}, reader)).items.length).toBeGreaterThan(0);
    expect((await app.call(nobody, 'GET', '/variant')).status).toBe(403);
  });

  it('never exposes cost in the product list', async () => {
    // The items only: the signed cursors of page_info are random text and may hold "21.50".
    const text = JSON.stringify((await list({})).body.items);
    expect(text).not.toContain('cost');
    expect(text).not.toContain('21.50');
  });
});

describe('variant list', () => {
  it('lists the variants of live products, or of one product', async () => {
    const all = await variants({ first: 100 });
    const skus = all.items
      .map((item) => item.sku)
      .filter(Boolean)
      .sort();
    expect(skus).toEqual(['ALP-1', 'ALP-2', 'BET-1', 'EPS-1', 'GAM-1']);
    const of = await variants({ product: alpha.id, sort: [{ field: 'sku' }] });
    expect(of.items.map((item) => item.sku)).toEqual(['ALP-1', 'ALP-2']);
    expect(of.items.every((item) => item.product_id === alpha.id)).toBe(true);
    const bySlug = await variants({ product: 'slug:beta-hoodie' });
    expect(bySlug.items.map((item) => item.sku)).toEqual(['BET-1']);
    const missing = await app.call(writer, 'GET', `/variant?${query({ product: 'slug:nope' })}`);
    expect(errorOf(missing)).toMatchObject({ code: 'NOT_FOUND', field: 'product' });
  });

  it('filters by predicate, search and catalog filter', async () => {
    const skus = async (params: Json) =>
      (await variants({ sort: [{ field: 'sku' }], ...params })).items.map((item) => item.sku);
    expect(await skus({ filter: { sku: { starts_with: 'alp' } } })).toEqual(['ALP-1', 'ALP-2']);
    expect(
      await skus({
        filter: { and: [{ track_inventory: { eq: true } }, { sku: { eq: 'bet-1' } }] },
      }),
    ).toEqual(['BET-1']);
    expect(await skus({ filter: { product: { eq: beta.id } } })).toEqual(['BET-1']);
    expect(await skus({ search: '5901234123457' })).toEqual(['ALP-1']);
    expect(await skus({ search: 'beta' })).toEqual(['BET-1']);
    expect(await skus({ catalog_filter: { skus: ['GAM-1', 'EPS-1'] } })).toEqual([
      'EPS-1',
      'GAM-1',
    ]);
    expect(await skus({ catalog_filter: { gtins: ['5901234123457'] } })).toEqual(['ALP-1']);
    expect(
      await skus({ catalog_filter: { purchasable: { channel: pl.id, value: true } } }),
    ).toEqual(['ALP-1', 'ALP-2']);
    expect(
      await skus({ catalog_filter: { purchasable: { channel: pl.id, value: false } } }),
    ).toEqual(['BET-1', 'EPS-1', 'GAM-1', null]);
    expect(await skus({ catalog_filter: { missing_price_in_channel: de.id } })).toEqual(['BET-1']);
    attributes.set(uuidOfVariant(await variantId('ALP-2')), 'slug:size', 'slug:m');
    expect(
      await skus({
        catalog_filter: { attributes: [{ attribute: 'slug:size', values: ['slug:m'] }] },
      }),
    ).toEqual(['ALP-2']);
  });

  it('sorts, pages and limits listings to the channel', async () => {
    const priced = await variants({
      channel: pl.id,
      sort: [{ field: 'price', direction: 'desc' }],
    });
    expect(priced.items.slice(0, 3).map((item) => item.sku)).toEqual(['BET-1', 'ALP-2', 'ALP-1']);
    expect(priced.items[0]?.channel_listings.map((listing) => listing.channel)).toEqual([pl.id]);
    const seen: (string | null)[] = [];
    let after: string | undefined;
    for (let guard = 0; guard < 10; guard += 1) {
      const result = await variants({
        first: 2,
        sort: [{ field: 'sku' }],
        ...(after ? { after } : {}),
      });
      seen.push(...result.items.map((item) => item.sku));
      if (!result.page_info.has_next_page) break;
      after = result.page_info.end_cursor as string;
    }
    // The digital product's default variant has no SKU: nulls sort last.
    expect(seen).toEqual(['ALP-1', 'ALP-2', 'BET-1', 'EPS-1', 'GAM-1', null]);
    const noChannel = await app.call(
      writer,
      'GET',
      `/variant?${query({ sort: [{ field: 'price' }] })}`,
    );
    expect(errorOf(noChannel)).toMatchObject({ code: 'INVALID', field: 'channel' });
  });

  it('shows cost only with products:read_cost and respects channel restriction', async () => {
    const withCost = await variants({ product: alpha.id, sort: [{ field: 'sku' }] });
    expect(withCost.items[0]?.channel_listings[0]?.cost).toBe('20.00');
    const without = await variants({ product: alpha.id }, reader);
    expect(JSON.stringify(without)).not.toContain('"cost"');
    const betaVariants = await variants({ product: beta.id }, restricted);
    expect(betaVariants.items[0]?.channel_listings.map((listing) => listing.channel)).toEqual([
      pl.id,
    ]);
    const denied = await app.call(restricted, 'GET', `/variant?${query({ channel: de.id })}`);
    expect(errorOf(denied)).toMatchObject({ code: 'PERMISSION_DENIED', field: 'channel' });
  });
});

async function variantId(sku: string): Promise<string> {
  const result = await variants({ filter: { sku: { eq: sku } } });
  return (result.items[0] as VariantItem).id;
}
const uuidOfVariant = (id: string) => decodePublicId('var', id) as string;

describe('ports before F06.6 and F08 exist', () => {
  it('knows no descendants, no additional categories and no attribute values', async () => {
    const tree = new FlatCategoryTree();
    expect(await tree.descendants([MEN])).toEqual([MEN]);
    expect(tree.additionalMembership()).toBeNull();
    const none = new NoAttributeFilters();
    expect(none.matching()).toBeNull();
    expect(none.missingRequired()).toBeNull();
  });
});
