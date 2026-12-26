import { decodePublicId, encodePublicId } from '@commerce/contracts';
import { db, newId, runInScope, schema, sql } from '@commerce/db';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { generateToken } from '../src/api-keys/token.js';
import { startCatalogApp, uniqueName, type CatalogApp, type Json } from './support/catalog-app.js';

/**
 * F06.9 over HTTP with a publishable key and the real assignment service: facets with
 * disjunctive counts, same-variant semantics, channel visibility, unit conversion, the ignored
 * filters, and the hidden attribute (AC-F06-44 … AC-F06-49), plus the attribute operations and
 * the attribute projections of the product.
 */

const PERMISSIONS = [
  'products:read',
  'products:write',
  'products:publish',
  'attributes:read',
  'attributes:write',
  'product_types:read',
  'product_types:write',
];

let app: CatalogApp;
let writer: string;
let pk: string;
let pl: { uuid: string; id: string };
let colorId: string;
let sizeId: string;
let screenId: string;
let organicId: string;
let secretId: string;
let apparel: string;
let laptop: string;

const post = (url: string, body: Json) => app.call(writer, 'POST', url, body);
const store = (url: string) => app.call(pk, 'GET', url, undefined, 'storefront');
const query = (params: Record<string, unknown>) =>
  Object.entries(params)
    .map(
      ([key, value]) =>
        `${key}=${encodeURIComponent(typeof value === 'string' ? value : JSON.stringify(value))}`,
    )
    .join('&');
const sku = (base: string) => uniqueName(base).replace(/\s+/g, '-');

type Facet = {
  key: string;
  kind: string;
  values?: { slug: string; count: number; selected: boolean }[];
  true_count?: number;
  false_count?: number;
  min?: string;
  max?: string;
  unit?: string;
  buckets?: { label: string; count: number }[];
};
type Facets = {
  total_count: number;
  facets: Facet[];
  ignored_filters: { slug: string; reason: string }[];
};
async function facets(params: Json = {}): Promise<Facets> {
  const result = await store(`/product/facets?${query({ channel: 'pl', ...params })}`);
  expect(result.status, JSON.stringify(result.body)).toBe(200);
  return result.body as unknown as Facets;
}
const counts = (facet: Facet | undefined) =>
  Object.fromEntries((facet?.values ?? []).map((value) => [value.slug, value.count]));
const facetOf = (result: Facets, slug: string) =>
  result.facets.find((facet) => facet.key === `attr:${slug}`);

async function attribute(body: Json): Promise<string> {
  const made = await post('/attribute', { name: uniqueName('Attr'), ...body });
  expect(made.status, JSON.stringify(made.body)).toBe(201);
  return made.body['id'] as string;
}
const choose = (attr: string, key: string, value: string) => ({
  attribute: attr,
  [key]: { value: `slug:${value}` },
});
const minutes = (n: number) => new Date(Date.now() + n * 60_000).toISOString();

async function make(body: Json) {
  const made = await post('/product', {
    name: uniqueName('Item'),
    primary_category: encodePublicId('cat', randomUUID()),
    ...body,
  });
  expect(made.status, JSON.stringify(made.body)).toBe(201);
  return made.body as unknown as { id: string; variants: { id: string }[] };
}
const listing = () => ({
  channel: pl.id,
  is_published: true,
  published_at: minutes(-5),
  available_for_purchase_at: minutes(-1),
});
const variant = (color: string, size: string) => ({
  sku: sku('V'),
  attributes: [choose(colorId, 'swatch', color), choose(sizeId, 'dropdown', size)],
  channel_listings: [{ channel: pl.id, price: '10.00' }],
});
const shirt = (variants: Json[], extra: Json = {}) =>
  make({
    product_type: apparel,
    status: 'active',
    channel_listings: [listing()],
    variants,
    ...extra,
  });
const laptopOf = (inches: string) =>
  make({
    product_type: laptop,
    status: 'active',
    channel_listings: [listing()],
    attributes: [{ attribute: screenId, numeric: inches }],
    variants: [{ sku: sku('LT'), channel_listings: [{ channel: pl.id, price: '900.00' }] }],
  });

async function publishableKey(): Promise<string> {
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
      status: 'active',
    }),
  );
  return generated.token;
}

let p1: { id: string; variants: { id: string }[] };

beforeAll(async () => {
  app = await startCatalogApp({ slug: 'attr-storefront' });
  pl = await app.seedChannel('PL', 'PLN');
  await app.inEnvironment(async () => {
    await db
      .update(schema.channel)
      .set({ status: 'active' })
      .where(sql`${schema.channel.id} = ${pl.uuid}`);
    await db
      .insert(schema.channelLocale)
      .values({ environment_id: app.env.id, channel_id: pl.uuid, locale: 'en' })
      .onConflictDoNothing();
  });
  writer = await app.seedKey(PERMISSIONS);
  pk = await publishableKey();

  colorId = await attribute({
    input_type: 'swatch',
    name: 'Color',
    filterable_in_storefront: true,
    values: [
      { name: 'Red', swatch_hex: '#D0021B' },
      { name: 'Blue', swatch_hex: '#1F2A44' },
      { name: 'Green', swatch_hex: '#2E7D32' },
      { name: 'Teal', swatch_hex: '#008080' },
    ],
  });
  sizeId = await attribute({
    input_type: 'dropdown',
    name: 'Size',
    filterable_in_storefront: true,
    value_sort: 'numeric_aware',
    values: [{ name: 'XL' }, { name: 'S' }, { name: 'M' }, { name: 'L' }],
  });
  screenId = await attribute({
    input_type: 'numeric',
    name: 'Screen size',
    unit_system: 'length',
    unit: 'in',
    input_config: { decimal_places: 1 },
    filterable_in_storefront: true,
  });
  organicId = await attribute({
    input_type: 'boolean',
    name: 'Organic',
    filterable_in_storefront: true,
  });
  secretId = await attribute({
    input_type: 'dropdown',
    name: 'Internal grade',
    visible_in_storefront: false,
    values: [{ name: 'A-grade' }],
  });
  const made = await post('/product-type', {
    name: uniqueName('Apparel'),
    has_variants: true,
    product_attributes: [{ attribute: organicId }, { attribute: secretId }],
    variant_attributes: [
      { attribute: colorId, is_variant_selection: true },
      { attribute: sizeId, is_variant_selection: true },
    ],
  });
  expect(made.status, JSON.stringify(made.body)).toBe(201);
  apparel = made.body['id'] as string;
  const lap = await post('/product-type', {
    name: uniqueName('Laptop'),
    has_variants: true,
    product_attributes: [{ attribute: screenId }],
  });
  expect(lap.status, JSON.stringify(lap.body)).toBe(201);
  laptop = lap.body['id'] as string;

  // P1 has (Red, S) and (Blue, M); P2 is red; P3 is green; the draft holds Teal.
  p1 = await shirt([variant('red', 's'), variant('blue', 'm')], {
    attributes: [{ attribute: organicId, boolean: true }, choose(secretId, 'dropdown', 'a-grade')],
  });
  await shirt([variant('red', 'l')]);
  await shirt([variant('green', 's')]);
  await make({
    product_type: apparel,
    channel_listings: [listing()],
    variants: [variant('teal', 'xl')],
  });
  await laptopOf('13.3');
  await laptopOf('15.6');
  await laptopOf('17.3');
}, 180_000);
afterAll(() => app.stop());

it('refuses facet input of the wrong shape as a field error', async () => {
  for (const params of [
    { facets: JSON.stringify(['']) },
    { context: JSON.stringify({ bs: [] }) },
  ]) {
    const refused = await store(`/product/facets?${query({ channel: 'pl', ...params })}`);
    expect(refused.status, JSON.stringify(refused.body)).toBe(422);
  }
});

describe('facets', () => {
  it('counts disjunctively and reports the total (AC-F06-44)', async () => {
    const result = await facets({ filter: { attributes: [{ slug: 'color', values: ['red'] }] } });
    expect(result.total_count).toBe(2);
    expect(counts(facetOf(result, 'color'))).toEqual({ red: 2, blue: 1, green: 1 });
    expect(facetOf(result, 'color')?.values?.find((value) => value.slug === 'red')?.selected).toBe(
      true,
    );
    // The other facets follow the filter: only red products remain for sizes.
    expect(counts(facetOf(result, 'size'))).toEqual({ s: 1, l: 1 });
  });

  it('needs one variant to satisfy every variant-level filter (AC-F06-45)', async () => {
    const result = await facets({
      filter: {
        attributes: [
          { slug: 'color', values: ['red'] },
          { slug: 'size', values: ['m'] },
        ],
      },
    });
    // P1 has a red variant and an M variant, but no red M.
    expect(result.total_count).toBe(0);
    const both = await facets({
      filter: {
        attributes: [
          { slug: 'color', values: ['red'] },
          { slug: 'size', values: ['s'] },
        ],
      },
    });
    expect(both.total_count).toBe(1);
  });

  it('shows nothing of products the channel does not show (AC-F06-46)', async () => {
    const result = await facets();
    expect(counts(facetOf(result, 'color'))).toEqual({ red: 2, blue: 1, green: 1 });
    expect(Object.keys(counts(facetOf(result, 'color')))).not.toContain('teal');
  });

  it('orders sizes with the size-aware table', async () => {
    const result = await facets();
    expect(facetOf(result, 'size')?.values?.map((value) => value.slug)).toEqual(['s', 'm', 'l']);
  });

  it('converts the bounds of a range filter from the unit asked (AC-F06-47)', async () => {
    const result = await facets({
      filter: {
        attributes: [{ slug: 'screen-size', range: { gte: '33', lte: '40', unit: 'cm' } }],
      },
    });
    expect(result.total_count).toBe(2);
    const screen = facetOf(result, 'screen-size');
    expect(screen?.kind).toBe('range');
    expect(screen?.min).toBe('13.3');
    expect(screen?.max).toBe('17.3');
    expect(screen?.buckets?.reduce((sum, bucket) => sum + bucket.count, 0)).toBe(3);

    const metric = await facets({ unit_system: 'metric' });
    expect(facetOf(metric, 'screen-size')?.unit).toBe('cm');
    expect(facetOf(metric, 'screen-size')?.min).toBe('33.782');
  });

  it('ignores unknown attributes and values without failing (AC-F06-48)', async () => {
    const result = await facets({
      filter: {
        attributes: [
          { slug: 'colour', values: ['red'] },
          { slug: 'color', values: ['mauve'] },
        ],
      },
    });
    expect(result.total_count).toBe(6);
    expect(result.ignored_filters).toEqual(
      expect.arrayContaining([
        { slug: 'colour', reason: 'unknown_attribute' },
        { slug: 'color', reason: 'unknown_value', value: 'mauve' },
      ]),
    );
  });

  it('counts the two answers of a boolean', async () => {
    const result = await facets();
    expect(facetOf(result, 'organic')).toMatchObject({ kind: 'boolean', true_count: 1 });
  });

  it('adds the price, on_sale and in_stock system facets when asked, each disjunctive (B1A.2)', async () => {
    const system = (result: Facets, key: string) =>
      result.facets.find((facet) => facet.key === key);
    const sum = (facet: Facet | undefined) =>
      (facet?.buckets ?? []).reduce((total, bucket) => total + bucket.count, 0);
    const all = await facets({ facets: ['price', 'on_sale', 'in_stock'] });
    expect(all.facets.map((facet) => facet.key)).toEqual(['price', 'on_sale', 'in_stock']);
    const total = all.total_count;
    expect(total).toBeGreaterThan(1);
    const price = system(all, 'price');
    expect(price).toMatchObject({ kind: 'range', attribute: null, min: '10', max: '900' });
    expect(sum(price)).toBe(total);
    const stock = system(all, 'in_stock');
    expect((stock?.true_count ?? 0) + (stock?.false_count ?? 0)).toBe(total);
    const sale = system(all, 'on_sale');
    expect((sale?.true_count ?? 0) + (sale?.false_count ?? 0)).toBe(total);

    // A price filter narrows the total and the other facets, but not the price facet itself.
    const cheap = await facets({
      facets: ['price', 'in_stock'],
      filter: { price: { lte: '100' } },
    });
    expect(cheap.total_count).toBeLessThan(total);
    expect(sum(system(cheap, 'price'))).toBe(total);
    expect(system(cheap, 'price')).toMatchObject({ selected: { lte: '100' } });
    const cheapStock = system(cheap, 'in_stock');
    expect((cheapStock?.true_count ?? 0) + (cheapStock?.false_count ?? 0)).toBe(cheap.total_count);

    // The in_stock filter selects what the facet counted.
    const inStock = await facets({ facets: ['in_stock'], filter: { in_stock: true } });
    expect(inStock.total_count).toBe(stock?.true_count);
    expect(system(inStock, 'in_stock')).toMatchObject({ true_count: stock?.true_count });
    // Without `facets`, the attribute facets come alone, as before.
    expect((await facets()).facets.every((facet) => facet.key.startsWith('attr:'))).toBe(true);
  });

  it('never shows an attribute that is hidden from the storefront (AC-F06-49)', async () => {
    const result = await facets({ facets: ['internal-grade'] });
    expect(result.facets).toEqual([]);
    expect(result.ignored_filters).toEqual([
      { slug: 'internal-grade', reason: 'unknown_attribute' },
    ]);
    const list = await store(`/attribute?${query({ channel: 'pl' })}`);
    const slugs = (list.body['items'] as { slug: string }[]).map((item) => item.slug);
    expect(slugs).toEqual(expect.arrayContaining(['color', 'size']));
    expect(slugs).not.toContain('internal-grade');
    const product = await store(
      `/product/${encodeURIComponent(p1.id)}?${query({ channel: 'pl' })}`,
    );
    expect(JSON.stringify(product.body)).not.toContain('Internal grade');
    expect(
      (await store(`/attribute/get?${query({ slug: 'internal-grade', channel: 'pl' })}`)).status,
    ).toBe(404);
  });
});

describe('the product list', () => {
  it('filters by attribute slugs, at the level of the attribute and on one variant', async () => {
    const list = async (attributes: Json[]) => {
      const result = await store(`/product?${query({ channel: 'pl', filter: { attributes } })}`);
      expect(result.status, JSON.stringify(result.body)).toBe(200);
      return (result.body['items'] as unknown[]).length;
    };
    expect(await list([{ attribute: 'color', values: ['red'] }])).toBe(2);
    expect(
      await list([
        { attribute: 'color', values: ['red'] },
        { attribute: 'size', values: ['m'] },
      ]),
    ).toBe(0);
    expect(await list([{ attribute: 'organic', boolean: true }])).toBe(1);
  });
});

describe('attribute operations', () => {
  it('lists attributes, filterable ones only on request', async () => {
    const all = await store(`/attribute?${query({ channel: 'pl', filter: { filterable: true } })}`);
    expect(all.status, JSON.stringify(all.body)).toBe(200);
    const slugs = (all.body['items'] as { slug: string }[]).map((item) => item.slug);
    expect(slugs.sort()).toEqual(['color', 'organic', 'screen-size', 'size']);
    const typed = await store(
      `/attribute?${query({ channel: 'pl', filter: { product_type: 'nothing-like-this' } })}`,
    );
    expect((typed.body['items'] as unknown[]).length).toBe(0);
  });

  it('gets an attribute with its values in order, and the values with counts', async () => {
    const got = await store(`/attribute/get?${query({ slug: 'size', channel: 'pl' })}`);
    expect(got.status, JSON.stringify(got.body)).toBe(200);
    expect((got.body['values'] as { slug: string }[]).map((value) => value.slug)).toEqual([
      's',
      'm',
      'l',
      'xl',
    ]);
    const values = await store(`/attribute/values?${query({ attribute: 'color', channel: 'pl' })}`);
    const items = values.body['items'] as { slug: string; product_count: number }[];
    expect(Object.fromEntries(items.map((item) => [item.slug, item.product_count]))).toEqual({
      red: 2,
      blue: 1,
      green: 1,
    });
    const all = await store(
      `/attribute/values?${query({ attribute: 'color', channel: 'pl', only_with_products: false })}`,
    );
    expect((all.body['items'] as unknown[]).length).toBe(4);
  });
});

describe('attributes of a product', () => {
  it('projects values by input type, with the display value and the variant picks', async () => {
    const got = await store(`/product/${encodeURIComponent(p1.id)}?${query({ channel: 'pl' })}`);
    expect(got.status, JSON.stringify(got.body)).toBe(200);
    const attributes = got.body['attributes'] as {
      attribute: { slug: string };
      values: Record<string, unknown>[];
      display_value: string;
    }[];
    expect(attributes.map((entry) => entry.attribute.slug)).toEqual(['organic']);
    expect(attributes[0]).toMatchObject({ display_value: 'Yes', values: [{ boolean: true }] });
    const axes = got.body['selection_attributes'] as {
      slug: string;
      values: { slug: string; available: boolean; swatch_hex?: string }[];
    }[];
    expect(axes.map((axis) => axis.slug)).toEqual(['color', 'size']);
    expect(axes[0]?.values.map((value) => value.slug).sort()).toEqual(['blue', 'red']);
    const variants = got.body['variants'] as { selection: Record<string, string> }[];
    expect(
      variants
        .map((entry) => entry.selection)
        .sort((a, b) => (a['size'] ?? '').localeCompare(b['size'] ?? '')),
    ).toEqual([
      { color: 'blue', size: 'm' },
      { color: 'red', size: 's' },
    ]);
  });

  it('groups the attributes by attribute group when asked', async () => {
    const got = await store(
      `/product/${encodeURIComponent(p1.id)}?${query({ channel: 'pl', group_by: 'attribute_group' })}`,
    );
    expect(got.status, JSON.stringify(got.body)).toBe(200);
    const groups = got.body['attribute_groups'] as {
      group: unknown;
      attributes: { attribute: { slug: string } }[];
    }[];
    expect(groups.map((entry) => entry.group)).toEqual([null]);
    expect(groups[0]?.attributes.map((entry) => entry.attribute.slug)).toEqual(['organic']);
    expect(decodePublicId('prd', p1.id)).toBeTruthy();
  });

  it('flags key specifications and badges of the product attributes (B1A.4)', async () => {
    const marked = await post(`/product-type/${apparel}/update-attribute-assignment`, {
      attribute: organicId,
      is_key_spec: true,
    });
    expect(marked.status, JSON.stringify(marked.body)).toBe(200);
    const badge = await app.call(writer, 'PATCH', `/attribute/${organicId}`, {
      badge_in_storefront: true,
    });
    expect(badge.status, JSON.stringify(badge.body)).toBe(200);
    const got = await store(`/product/${encodeURIComponent(p1.id)}?${query({ channel: 'pl' })}`);
    const attributes = got.body['attributes'] as { attribute: Record<string, unknown> }[];
    expect(attributes[0]?.attribute).toMatchObject({
      slug: 'organic',
      key_spec: true,
      badge: true,
    });
  });

  it('uses the default group of the attribute unless the assignment overrides it', async () => {
    const group = async (body: Json) => {
      const made = await post('/attribute-group', { name: uniqueName('Group'), ...body });
      expect(made.status, JSON.stringify(made.body)).toBe(201);
      return made.body as unknown as { id: string; slug: string };
    };
    const specs = await group({ sort_order: 1 });
    const care = await group({ sort_order: 2 });
    const hidden = await group({ sort_order: 3, visible_in_storefront: false });
    const flag = async (body: Json) => {
      const made = await post('/attribute', {
        name: uniqueName('Flag'),
        input_type: 'boolean',
        ...body,
      });
      expect(made.status, JSON.stringify(made.body)).toBe(201);
      return made.body as unknown as { id: string; slug: string };
    };
    const byDefault = await flag({ group_id: specs.id });
    const overridden = await flag({ group_id: specs.id });
    const inHidden = await flag({ group_id: hidden.id });
    const ungrouped = await flag({});
    const type = await post('/product-type', {
      name: uniqueName('Grouped'),
      has_variants: true,
      product_attributes: [
        { attribute: byDefault.id },
        { attribute: overridden.id, group_id: care.id },
        { attribute: inHidden.id },
        { attribute: ungrouped.id },
      ],
    });
    expect(type.status, JSON.stringify(type.body)).toBe(201);
    const product = await make({
      product_type: type.body['id'],
      status: 'active',
      channel_listings: [listing()],
      attributes: [byDefault, overridden, inHidden, ungrouped].map((made) => ({
        attribute: made.id,
        boolean: true,
      })),
      variants: [{ sku: sku('GR'), channel_listings: [{ channel: pl.id, price: '5.00' }] }],
    });

    const grouped = async () => {
      const got = await store(
        `/product/${encodeURIComponent(product.id)}?${query({ channel: 'pl', group_by: 'attribute_group' })}`,
      );
      expect(got.status, JSON.stringify(got.body)).toBe(200);
      const groups = got.body['attribute_groups'] as {
        group: { slug: string } | null;
        attributes: { attribute: { slug: string; group: string | null } }[];
      }[];
      return groups.map((entry) => ({
        group: entry.group?.slug ?? null,
        attributes: entry.attributes.map((item) => item.attribute.slug).sort(),
      }));
    };
    expect(await grouped()).toEqual([
      { group: specs.slug, attributes: [byDefault.slug] },
      { group: care.slug, attributes: [overridden.slug] },
      { group: null, attributes: [inHidden.slug, ungrouped.slug].sort() },
    ]);

    // An override set later wins too; an override to a hidden group hides the default one.
    const assign = async (attributeId: string, groupId: string | null) => {
      const changed = await post(
        `/product-type/${type.body['id'] as string}/update-attribute-assignment`,
        { attribute: attributeId, group_id: groupId },
      );
      expect(changed.status, JSON.stringify(changed.body)).toBe(200);
    };
    await assign(byDefault.id, care.id);
    await assign(overridden.id, hidden.id);
    await assign(inHidden.id, specs.id);
    expect(await grouped()).toEqual([
      { group: specs.slug, attributes: [inHidden.slug] },
      { group: care.slug, attributes: [byDefault.slug] },
      { group: null, attributes: [overridden.slug, ungrouped.slug].sort() },
    ]);
  });
});
