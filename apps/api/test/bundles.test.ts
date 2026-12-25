import { decodePublicId } from '@commerce/contracts';
import { db, newId, runInScope, schema, sql } from '@commerce/db';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  allocate,
  bundleUnitPrice,
  BundleResolveError,
  resolveChildren,
  roundPrice,
  toCents,
} from '../src/merchandising/bundle-pricing.js';
import { bundleHandlers } from '../src/merchandising/bundle.handlers.js';
import { bundlePricesTick } from '../src/merchandising/bundle-price-sync.js';
import { resolveMerchandisingDependencies } from '../src/merchandising/ports.js';
import { generateToken } from '../src/api-keys/token.js';
import { startCatalogApp, uniqueName, type CatalogApp, type Json } from './support/catalog-app.js';

/** F11.13 bundles core: definition, components, choice groups, prices, allocation, availability. */

describe('bundle pricing (§8.10.2, §8.10.4)', () => {
  const definition = {
    price_strategy: 'sum_minus_percent' as const,
    discount_percent: '10',
    discount_amounts: { chn_a: '50.00' },
    price_rounding: 'none' as const,
  };

  it('prices sum − 10 % and allocates it by list price (AC-F11-17)', () => {
    const sum = toCents('1299') + toCents('249') + toCents('149') + toCents('59');
    const unit = bundleUnitPrice(definition, 'chn_a', sum, null, 0);
    expect(unit).toBe(158_040);
    expect(allocate(158_040, [129_900, 24_900, 14_900, 5_900])).toEqual([
      116_910, 22_410, 13_410, 5_310,
    ]);
  });

  it('rounds without going above the computed price and keeps allocation exact', () => {
    expect(roundPrice(158_040, 'to_99')).toBe(157_999);
    expect(roundPrice(158_099, 'to_99')).toBe(158_099);
    expect(roundPrice(158_040, 'to_95')).toBe(157_995);
    expect(roundPrice(158_040, 'to_whole')).toBe(158_000);
    const amount = { ...definition, price_strategy: 'sum_minus_amount' as const };
    expect(bundleUnitPrice(amount, 'chn_a', 10_000, null, 0)).toBe(5_000);
    expect(bundleUnitPrice(amount, 'chn_b', 10_000, null, 0)).toBeNull();
    const parts = allocate(1_000, [1, 1, 1]);
    expect(parts.reduce((a, b) => a + b, 0)).toBe(1_000);
  });

  it('checks the choices of a mix-and-match group (AC-F11-21)', () => {
    const components = [
      {
        id: 'bco_1',
        component_variant_id: null,
        choice_group_id: 'bcg_1',
        quantity: 1,
        is_optional: false,
        default_selected: true,
        optional_price_deltas: {},
        allocation_weight: null,
        sort_order: 0,
      },
    ];
    const groups = new Map([
      [
        'bcg_1',
        {
          id: 'bcg_1',
          min_choices: 3,
          max_choices: 3,
          allow_duplicates: true,
          options: new Set(['var_a', 'var_b']),
          option_surcharges: { var_b: { chn_a: '20.00' } },
        },
      ],
    ]);
    expect(() =>
      resolveChildren(
        components,
        groups,
        [{ choice_group_id: 'bcg_1', variant_ids: ['var_a', 'var_b'] }],
        'chn_a',
      ),
    ).toThrow(BundleResolveError);
    expect(() => resolveChildren(components, groups, [], 'chn_a')).toThrow(
      'BUNDLE_CHOICES_REQUIRED',
    );
    const resolved = resolveChildren(
      components,
      groups,
      [{ choice_group_id: 'bcg_1', variant_ids: ['var_a', 'var_b', 'var_b'] }],
      'chn_a',
    );
    expect(resolved.children.map((child) => [child.variant_id, child.quantity])).toEqual([
      ['var_a', 1],
      ['var_b', 2],
    ]);
    expect(resolved.adjustments).toBe(4_000);
  });
});

let app: CatalogApp;
let admin: string;
let pk: string;
let channel: { uuid: string; id: string };
type Variant = {
  id: string;
  channel_listings: { channel: string; price: string | null; compare_at: string | null }[];
};
type Product = { id: string; variants: Variant[] };
let suit: Product;
let shirt: Product;
let tie: Product;
let square: Product;
let wedding: Product;
let shirts: Product;
let bundleType: string;
let categoryId: string;
let make: (
  name: string,
  price: string,
  options?: { type?: string; stock?: number },
) => Promise<Product>;

const post = (url: string, body: Json = {}) => app.call(admin, 'POST', url, body);
const put = (url: string, body: Json) => app.call(admin, 'PUT', url, body);
const patch = (url: string, body: Json) => app.call(admin, 'PATCH', url, body);
const get = (url: string) => app.call(admin, 'GET', url);
const store = (url: string) => app.call(pk, 'GET', url, undefined, 'storefront');
// eslint-disable-next-line @typescript-eslint/no-unnecessary-type-parameters -- the caller names the body shape
const ok = <T>(result: { status: number; body: Json }, status = 200): T => {
  expect(result.status, JSON.stringify(result.body)).toBe(status);
  return result.body as unknown as T;
};
const code = (result: { status: number; body: Json }) =>
  (result.body as { errors?: { code: string }[] }).errors?.[0]?.code;
const variantOf = (product: Product) => product.variants[0]?.id ?? '';

beforeAll(async () => {
  app = await startCatalogApp({ slug: 'bundles' });
  channel = await app.seedChannel('BA', 'BAM');
  await app.inEnvironment(() =>
    db
      .update(schema.channel)
      .set({ status: 'active' })
      .where(sql`${schema.channel.id} = ${channel.uuid}`),
  );
  admin = await app.seedKey([
    'channels:read',
    'channels:write',
    'categories:read',
    'categories:write',
    'products:read',
    'products:write',
    'products:publish',
    'product_types:read',
    'product_types:write',
    'warehouses:read',
    'warehouses:write',
    'inventory:read',
    'inventory:adjust',
  ]);
  const standard = ok<{ id: string }>(
    await post('/product-type', { name: uniqueName('Wear'), has_variants: false }),
    201,
  );
  bundleType = ok<{ id: string }>(
    await post('/product-type', { name: uniqueName('Set'), has_variants: false, kind: 'bundle' }),
    201,
  ).id;
  const category = ok<{ id: string }>(await post('/category', { name: uniqueName('Wear') }), 201);
  categoryId = category.id;
  const warehouse = ok<{ id: string }>(
    await post('/warehouse', {
      name: uniqueName('Main'),
      address: {
        street_address_1: 'Kralja Petra I 12',
        city: 'Banja Luka',
        postal_code: '78000',
        country: 'BA',
      },
    }),
    201,
  );
  ok(
    await post('/channel-warehouse/assign', {
      channel_id: channel.id,
      warehouse_ids: [warehouse.id],
    }),
  );
  make = async (name: string, price: string, options: { type?: string; stock?: number } = {}) => {
    const product = ok<Product>(
      await post('/product', {
        product_type: options.type ?? standard.id,
        name: uniqueName(name),
        status: 'active',
        primary_category: category.id,
        channel_listings: [
          {
            channel: channel.id,
            is_published: true,
            published_at: new Date(Date.now() - 300_000).toISOString(),
            available_for_purchase_at: new Date(Date.now() - 60_000).toISOString(),
          },
        ],
        variants: [
          {
            sku: `${name.toUpperCase()}-${String(Math.random()).slice(2, 8)}`,
            channel_listings: [{ channel: channel.id, price }],
          },
        ],
      }),
      201,
    );
    if (options.stock !== undefined) {
      ok(
        await post('/inventory/adjust', {
          items: [
            {
              variant_id: variantOf(product),
              warehouse_id: warehouse.id,
              set_quantity: options.stock,
              reason_code: 'count_correction',
            },
          ],
        }),
      );
    }
    return product;
  };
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
  pk = generated.token;
  suit = await make('Suit', '1299.00', { stock: 10 });
  shirt = await make('Shirt', '249.00', { stock: 10 });
  tie = await make('Tie', '149.00', { stock: 3 });
  square = await make('Square', '59.00', { stock: 10 });
  wedding = await make('Wedding', '1500.00', { type: bundleType });
  shirts = await make('Shirts', '399.00', { type: bundleType });
}, 240_000);

afterAll(() => app.stop());

describe('bundles (F11.13)', () => {
  it('manages the price of a sum − 10 % bundle and allocates it (AC-F11-17, BR-F11-20)', async () => {
    const set = ok<{ components: { quantity: number }[] }>(
      await put(`/variant/${variantOf(wedding)}/bundle-components`, {
        components: [suit, shirt, tie, square].map((product) => ({
          component_variant_id: variantOf(product),
        })),
      }),
    );
    expect(set.components).toHaveLength(4);
    const definition = ok<{ price_managed: boolean; components_count: number }>(
      await patch(`/product/${wedding.id}/bundle`, {
        price_strategy: 'sum_minus_percent',
        discount_percent: '10',
      }),
    );
    expect(definition.price_managed).toBe(true);
    const variant = ok<Variant>(await get(`/variant/${variantOf(wedding)}`));
    const listing = variant.channel_listings.find((entry) => entry.channel === channel.id);
    expect(listing?.price).toBe('1580.40');
    expect(listing?.compare_at).toBe('1756.00');
    const bundle = ok<{
      variants: {
        prices: { unit_price: string; savings: string; allocation: { amount: string }[] }[];
      }[];
    }>(await get(`/product/${wedding.id}/bundle`));
    const price = bundle.variants[0]?.prices[0];
    expect(price?.unit_price).toBe('1580.40');
    expect(price?.savings).toBe('175.60');
    expect(price?.allocation.map((part) => part.amount)).toEqual([
      '1169.10',
      '224.10',
      '134.10',
      '53.10',
    ]);
  });

  it('shows a bundle on the storefront with its components and savings (§9.2.2)', async () => {
    const shown = await store(`/bundle/${wedding.id}?channel=${channel.id}`);
    const bundle = ok<{
      price_strategy: string;
      variants: {
        price: { unit_price: string; compare_at: string; savings: string; currency: string };
        components: {
          quantity: number;
          product: { id: string; name: string } | null;
          variant: { unit_price: { amount: string } | null; purchasable: boolean };
        }[];
      }[];
    }>(shown);
    expect(bundle.price_strategy).toBe('sum_minus_percent');
    const [variant] = bundle.variants;
    expect(variant?.price).toEqual({
      currency: 'BAM',
      unit_price: '1580.40',
      compare_at: '1756.00',
      savings: '175.60',
    });
    expect(variant?.components.map((part) => part.product?.id)).toEqual(
      [suit, shirt, tie, square].map((product) => product.id),
    );
    expect(variant?.components[0]?.variant.unit_price?.amount).toBe('1299.00');
    expect(variant?.components.every((part) => part.variant.purchasable)).toBe(true);
    expect(code(await store(`/bundle/${suit.id}?channel=${channel.id}`))).toBe('INVALID');
  });

  it('refuses nesting and non-bundle products', async () => {
    const nested = await put(`/variant/${variantOf(shirts)}/bundle-components`, {
      components: [{ component_variant_id: variantOf(wedding) }],
    });
    expect(code(nested)).toBe('BUNDLE_NESTING_NOT_ALLOWED');
    expect(code(await get(`/product/${suit.id}/bundle`))).toBe('INVALID');
  });

  it('checks mix-and-match choices (AC-F11-21)', async () => {
    const group = ok<{ id: string }>(
      await post('/bundle-choice-group', {
        bundle_product_id: shirts.id,
        name: 'Choose 3 shirts',
        option_variant_ids: [variantOf(shirt), variantOf(tie)],
        min_choices: 3,
        max_choices: 3,
      }),
      201,
    );
    ok(
      await put(`/variant/${variantOf(shirts)}/bundle-components`, {
        components: [{ choice_group_id: group.id }],
      }),
    );
    const two = await post(`/variant/${variantOf(shirts)}/bundle-price-preview`, {
      channel_id: channel.id,
      selections: [
        { choice_group_id: group.id, variant_ids: [variantOf(shirt), variantOf(shirt)] },
      ],
    });
    expect(code(two)).toBe('BUNDLE_CHOICES_INVALID');
    const three = ok<{ unit_price: string; compare_at: string }>(
      await post(`/variant/${variantOf(shirts)}/bundle-price-preview`, {
        channel_id: channel.id,
        selections: [
          {
            choice_group_id: group.id,
            variant_ids: [variantOf(shirt), variantOf(shirt), variantOf(tie)],
          },
        ],
      }),
    );
    expect(three.unit_price).toBe('399.00');
    expect(three.compare_at).toBe('647.00');
    // §9.2.3: the storefront prices the same choices for the add-to-cart button.
    const selections = [
      {
        choice_group_id: group.id,
        variant_ids: [variantOf(shirt), variantOf(shirt), variantOf(tie)],
      },
    ];
    const shopPrice = ok<{ unit_price: string; compare_at: string; currency: string }>(
      await app.call(
        pk,
        'POST',
        `/bundle/${shirts.id}/price?channel=${channel.id}`,
        { selections },
        'storefront',
      ),
    );
    expect(shopPrice).toMatchObject({
      unit_price: '399.00',
      compare_at: '647.00',
      currency: 'BAM',
    });
    const missing = await app.call(
      pk,
      'POST',
      `/bundle/${shirts.id}/price?channel=${channel.id}`,
      { selections: [{ choice_group_id: group.id, variant_ids: [variantOf(shirt)] }] },
      'storefront',
    );
    expect(code(missing)).toBe('BUNDLE_CHOICES_INVALID');
    const used = await app.call(admin, 'DELETE', `/bundle-choice-group/${group.id}`);
    expect(code(used)).toBe('DEPENDENCY');
  });

  it('derives availability from the components (AC-F11-19)', async () => {
    ok(
      await put(`/variant/${variantOf(wedding)}/bundle-components`, {
        components: [
          { component_variant_id: variantOf(suit) },
          { component_variant_id: variantOf(tie), quantity: 2 },
        ],
      }),
    );
    const availability = ok<{ available_quantity: number; limiting_component: string }>(
      await get(`/variant/${variantOf(wedding)}/bundle-availability?channel_id=${channel.id}`),
    );
    expect(availability.available_quantity).toBe(1);
    expect(availability.limiting_component).toBe(variantOf(tie));
    const containing = ok<{ items: { bundle_variant_id: string }[] }>(
      await get(`/variant/${variantOf(tie)}/bundles`),
    );
    expect(containing.items.map((item) => item.bundle_variant_id).sort()).toEqual(
      [variantOf(wedding), variantOf(shirts)].sort(),
    );
  });

  it('translates a choice group and offers the variants a condition matches (§5.8, §5.9)', async () => {
    const extra = await make('Belts', '20.00', { type: bundleType });
    const inWear = { field: 'category', op: 'in', value: [categoryId] };
    const body = {
      bundle_product_id: extra.id,
      name: 'Any wear',
      description: 'Pick one',
      option_source: 'selector',
    };
    expect(code(await post('/bundle-choice-group', body))).toBe('INVALID');
    expect(
      code(
        await post('/bundle-choice-group', {
          ...body,
          option_selector: { field: 'nothing', op: 'in', value: [] },
        }),
      ),
    ).toBe('INVALID');
    const group = ok<{ id: string; option_selector: Json; translations: Json[] }>(
      await post('/bundle-choice-group', {
        ...body,
        option_selector: inWear,
        translations: [{ locale: 'en', name: 'Any wear (en)' }],
      }),
      201,
    );
    expect(group.option_selector).toMatchObject(inWear);
    expect(group.translations).toMatchObject([
      { locale: 'en', name: 'Any wear (en)', description: null, is_outdated: false },
    ]);
    ok(
      await put(`/variant/${variantOf(extra)}/bundle-components`, {
        components: [{ choice_group_id: group.id }],
      }),
    );
    const shown = ok<{
      choice_groups: {
        name: string;
        description: string | null;
        options: { variant: { id: string } }[];
      }[];
    }>(await store(`/bundle/${extra.id}?channel=${channel.id}`));
    // The other bundles are in the category too and are never options.
    expect(shown.choice_groups[0]?.options.map((option) => option.variant.id)).toEqual(
      [suit, shirt, tie, square].map(variantOf),
    );
    expect(shown.choice_groups[0]).toMatchObject({
      name: 'Any wear (en)',
      description: 'Pick one',
    });
    const containing = ok<{ items: { bundle_variant_id: string }[] }>(
      await get(`/variant/${variantOf(square)}/bundles`),
    );
    expect(containing.items.map((item) => item.bundle_variant_id)).toContain(variantOf(extra));

    const renamed = ok<{ translations: Json[] }>(
      await patch(`/bundle-choice-group/${group.id}`, { name: 'Any piece' }),
    );
    expect(renamed.translations).toMatchObject([{ locale: 'en', is_outdated: true }]);
    const twice = await patch(`/bundle-choice-group/${group.id}`, {
      translations: [{ locale: 'en' }, { locale: 'en' }],
    });
    expect(code(twice)).toBe('INVALID');
    const cleared = ok<{ translations: Json[]; option_selector: Json }>(
      await patch(`/bundle-choice-group/${group.id}`, { translations: [] }),
    );
    expect(cleared.translations).toEqual([]);
    expect(cleared.option_selector).toMatchObject(inWear);
  });

  it('writes managed prices again after an item price changed (`bundle_price_sync`)', async () => {
    ok(
      await post(`/variant/${variantOf(tie)}/update-channel-listings`, {
        add_or_update: [{ channel: channel.id, price: '100.00' }],
      }),
    );
    const listed = async () =>
      ok<Variant>(await get(`/variant/${variantOf(wedding)}`)).channel_listings[0];
    // Suit 1299 + 2 ties at 149, less 10 %.
    expect((await listed())?.price).toBe('1437.30');
    const runId = newId();
    await app.inEnvironment(() =>
      db.insert(schema.relationRuleRun).values({
        id: runId,
        job_type: 'bundle_price_sync',
        trigger: 'product_change',
        scope: {
          variant_ids: [decodePublicId('var', variantOf(wedding))],
          product_ids: [newId()],
        },
      }),
    );
    const handlers = app.handlers;
    const products = resolveMerchandisingDependencies().products;
    const errors: unknown[] = [];
    const { syncManagedPrices } = bundleHandlers(handlers, resolveMerchandisingDependencies());
    const tick = () => bundlePricesTick(products, syncManagedPrices, (error) => errors.push(error));
    expect(await tick()).toBe(1);
    expect(errors).toEqual([]);
    expect(await listed()).toMatchObject({ price: '1349.10', compare_at: '1499.00' });
    const [run] = await app.inEnvironment(() =>
      db
        .select()
        .from(schema.relationRuleRun)
        .where(sql`id = ${runId}`),
    );
    expect(run).toMatchObject({ status: 'completed', stats: { bundles: 1, prices_updated: 1 } });
    expect(await tick()).toBe(0);
  });
});
