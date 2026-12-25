import { decodePublicId } from '@commerce/contracts';
import { db, eq, newId, runInScope, schema } from '@commerce/db';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { generateToken } from '../src/api-keys/token.js';
import {
  buyAgainScore,
  cartNudgesOf,
  compareAttributes,
  conditionAttributes,
  fillerScore,
  fillerWindow,
  nearestGap,
  type Gap,
} from '../src/merchandising/nudges.js';
import type { CatalogueVariant } from '../src/merchandising/ports.js';
import { startCatalogApp, uniqueName, type CatalogApp, type Json } from './support/catalog-app.js';

/**
 * F11.16 cart nudges and upsell flavors: `cart_threshold_fillers` with `progress` against the F17
 * free-shipping threshold (AC-F11-22), the upgrade `comparison`, the add-on `attachment`, the
 * `buy_again` source and the customer context without a customer.
 */

let app: CatalogApp;
let admin: string;
let pk: string;
let pl: { uuid: string; id: string };
type Product = { id: string; variants: { id: string }[] };
let jacket: Product;
let belt: Product;
let cufflinks: Product;
let socks: Product;
let scarf: Product;
let premium: Product;
let tailoring: Product;

const post = (url: string, body: Json = {}) => app.call(admin, 'POST', url, body);
const store = (url: string) => app.call(pk, 'GET', url, undefined, 'storefront');
// eslint-disable-next-line @typescript-eslint/no-unnecessary-type-parameters -- the caller names the body shape
const ok = <T>(result: { status: number; body: Json }, status = 200): T => {
  expect(result.status, JSON.stringify(result.body)).toBe(status);
  return result.body as unknown as T;
};
const raw = (id: string) => decodePublicId('prd', id) as string;

type Money = { amount: string; currency: string };
type Item = {
  product: { id: string };
  reason: { code: string; label: string; message_key: string | null } | null;
  comparison?: {
    target_product_id: string;
    price_delta: Money | null;
    rating_delta: number | null;
    attributes: { attribute: string; anchor_value: string | null; target_value: string | null }[];
  };
  attachment?: {
    anchor_product_id: string;
    anchor_variant_id: string | null;
    anchor_line_id: string | null;
    quantity_per_anchor_unit: number;
    line_metadata: Record<string, string>;
  };
};
type Recommendations = {
  items: Item[];
  progress: {
    kind: string;
    threshold: Money;
    current: Money;
    missing: Money;
    ratio: number;
    reward_label: string;
    message_key: string | null;
  } | null;
  comparison: { target_product_id: string; price_delta: Money | null } | null;
  empty_reason: string | null;
};
type Preview = Recommendations & {
  filtered_out: { product_id: string; reason: string }[];
  steps: { source: string; skipped: string | null }[];
};

const recommend = (placement: string, context: Json) =>
  store(
    `/recommendations?placement=${placement}&channel=${pl.id}&context=${encodeURIComponent(JSON.stringify(context))}`,
  );
const preview = (body: Json) => post('/placement/preview', { channel_id: pl.id, ...body });
const lines = (product: Product, extra: Json = {}) => [
  { variant_id: product.variants[0]?.id, quantity: 1, ...(extra as object) },
];

async function edge(source: Product, target: Product, values: Json = {}) {
  await app.inEnvironment(() =>
    db.insert(schema.productRelation).values({
      id: newId(),
      environment_id: app.env.id,
      source_product_id: raw(source.id),
      target_product_id: raw(target.id),
      relation_type: 'complementary',
      origin: 'manual',
      origin_detail: 'manual',
      status: 'active',
      score: '0.8',
      ...(values as object),
    }),
  );
}

beforeAll(async () => {
  app = await startCatalogApp({ slug: 'merch-nudges' });
  pl = await app.seedChannel('PLN', 'PLN');
  await app.inEnvironment(async () => {
    await db.update(schema.channel).set({ status: 'active' }).where(eq(schema.channel.id, pl.uuid));
    await db.insert(schema.channelCountry).values([{ channel_id: pl.uuid, country_code: 'PL' }]);
  });
  admin = await app.seedKey([
    'merchandising:read',
    'merchandising:write',
    'products:read',
    'products:write',
    'products:publish',
    'product_types:read',
    'product_types:write',
    'attributes:read',
    'attributes:write',
    'categories:read',
    'categories:write',
    'channels:read',
    'channels:write',
    'warehouses:read',
    'warehouses:write',
    'inventory:read',
    'inventory:adjust',
    'shipping:read',
    'shipping:write',
  ]);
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
  const warehouse = ok<{ id: string }>(
    await post('/warehouse', {
      name: uniqueName('Main'),
      address: {
        street_address_1: 'ul. Prosta 1',
        city: 'Warszawa',
        postal_code: '00-950',
        country: 'PL',
      },
    }),
    201,
  );
  ok(await post('/channel-warehouse/assign', { channel_id: pl.id, warehouse_ids: [warehouse.id] }));
  const zone = ok<{ id: string }>(
    await post('/shipping-zone', {
      name: uniqueName('Poland'),
      countries: [{ country: 'PL' }],
      channel_ids: [pl.id],
      warehouse_ids: [warehouse.id],
    }),
    201,
  );
  ok(
    await post('/shipping-method', {
      shipping_zone_id: zone.id,
      name: uniqueName('Courier'),
      rate_type: 'flat',
      channel_listings: [{ channel_id: pl.id, price: '15.00', free_above: '200.00' }],
    }),
    201,
  );
  const attribute = async (slug: string, values: string[], extra: Json = {}) => {
    const { id } = ok<{ id: string }>(
      await post('/attribute', { name: slug, slug, input_type: 'dropdown', ...(extra as object) }),
      201,
    );
    const valueIds = new Map<string, string>();
    for (const value of values) {
      const made = ok<{ id: string }>(
        await post('/attribute-value', { attribute: id, name: value }),
        201,
      );
      valueIds.set(value, made.id);
    }
    return {
      id,
      pick: (value: string) => ({ attribute: id, dropdown: { value: valueIds.get(value) } }),
    };
  };
  const fabric = await attribute('fabric', ['wool', 'cashmere']);
  const fit = await attribute('fit', ['slim']);
  const care = await attribute('care', ['wash', 'dry-clean']);
  const supplier = await attribute('supplier', ['north', 'south'], {
    visible_in_storefront: false,
  });
  const type = ok<{ id: string }>(
    await post('/product-type', {
      name: uniqueName('Wear'),
      has_variants: false,
      product_attributes: [fabric, fit, care, supplier].map((entry) => ({ attribute: entry.id })),
    }),
    201,
  ).id;
  ok(
    await post(`/product-type/${type}/update-attribute-assignment`, {
      attribute: fabric.id,
      is_key_spec: true,
    }),
  );
  const categories = new Map<string, string>();
  const make = async (name: string, price: string, attributes: unknown[] = []) => {
    const category =
      categories.get(name) ??
      ok<{ id: string }>(await post('/category', { name: uniqueName(name) }), 201).id;
    categories.set(name, category);
    const product = ok<Product>(
      await post('/product', {
        product_type: type,
        name: uniqueName(name),
        status: 'active',
        primary_category: category,
        attributes,
        channel_listings: [
          {
            channel: pl.id,
            is_published: true,
            published_at: new Date(Date.now() - 300_000).toISOString(),
            available_for_purchase_at: new Date(Date.now() - 60_000).toISOString(),
          },
        ],
        variants: [
          { sku: `NU-${newId().slice(-12)}`, channel_listings: [{ channel: pl.id, price }] },
        ],
      }),
      201,
    );
    ok(
      await post('/inventory/adjust', {
        items: [
          {
            variant_id: product.variants[0]?.id,
            warehouse_id: warehouse.id,
            set_quantity: 5,
            reason_code: 'count_correction',
          },
        ],
      }),
    );
    return product;
  };
  jacket = await make('Jacket', '170.00', [
    fabric.pick('wool'),
    fit.pick('slim'),
    care.pick('wash'),
    supplier.pick('north'),
  ]);
  belt = await make('Belt', '35.00');
  cufflinks = await make('Cufflinks', '44.00');
  socks = await make('Socks', '10.00');
  scarf = await make('Scarf', '80.00');
  premium = await make('Premium jacket', '250.00', [
    fabric.pick('cashmere'),
    fit.pick('slim'),
    care.pick('dry-clean'),
    supplier.pick('south'),
  ]);
  tailoring = await make('Tailoring', '20.00');
  for (const target of [belt, cufflinks, socks, scarf]) await edge(jacket, target);
  const ruleId = newId();
  await app.inEnvironment(async () => {
    await db.insert(schema.relationRule).values({
      id: ruleId,
      environment_id: app.env.id,
      name: 'Better jacket',
      relation_type: 'upsell',
      source_selector: {},
      target_selector: {},
      match_conditions: [
        { kind: 'attribute_equal', source_attribute: 'fit', target_attribute: 'fit' },
      ],
    });
    for (const [product, average] of [
      [jacket, '4.00'],
      [premium, '4.50'],
    ] as const) {
      await db
        .update(schema.product)
        .set({ rating_average: average, rating_count: 3 })
        .where(eq(schema.product.id, raw(product.id)));
    }
  });
  await edge(jacket, premium, { relation_type: 'upsell', origin: 'rule', rule_id: ruleId });
  await edge(jacket, tailoring, { relation_type: 'add_on', suggested_quantity: 1 });
}, 300_000);

afterAll(() => app.stop());

describe('nudge helpers (§8.11.3, §8.8.2, §8.9.2)', () => {
  const gap = (kind: Gap['kind'], missing: number, sourceId = 'x'): Gap => ({
    kind,
    sourceId,
    threshold: 20_000,
    current: 20_000 - missing,
    missing,
    rewardLabel: null,
  });

  it('takes the smallest missing amount and prices fillers against it', () => {
    expect(
      nearestGap([gap('subtotal_threshold', 5000), gap('free_shipping_threshold', 3000)])?.kind,
    ).toBe('free_shipping_threshold');
    expect(nearestGap([gap('subtotal_threshold', 0)])).toBeNull();
    expect(fillerWindow(gap('free_shipping_threshold', 3000), 1.5)).toEqual({
      min: 3000,
      max: 4500,
    });
    expect(fillerScore(1, 3000, 3000)).toBe(1);
    expect(fillerScore(0.5, 4500, 3000)).toBeCloseTo(0.3 + 0.4 * 0.5, 6);
    expect(cartNudgesOf(undefined)).toEqual({
      enabled: true,
      fillerPriceSlack: 1.5,
      maxFillers: 6,
    });
    expect(cartNudgesOf({ enabled: false, filler_price_slack: 2, max_fillers: 3 })).toEqual({
      enabled: false,
      fillerPriceSlack: 2,
      maxFillers: 3,
    });
  });

  it('scores buy-again by the share of the replenish cycle elapsed', () => {
    const now = new Date('2026-12-24T00:00:00Z');
    expect(buyAgainScore(new Date('2026-12-09T00:00:00Z'), now, 30)).toBeCloseTo(0.5, 6);
    expect(buyAgainScore(new Date('2026-10-01T00:00:00Z'), now, 30)).toBe(1);
    expect(buyAgainScore(new Date('2026-12-14T00:00:00Z'), now, null)).toBeCloseTo(1 / 3, 6);
  });

  it('compares the attributes both products have, differences first, at most six', () => {
    const variant = (values: Record<string, string>): CatalogueVariant =>
      ({
        attributes: Object.entries(values).map(([slug, value]) => ({
          attribute_id: slug,
          attribute_slug: slug,
          level: 'product',
          value_ids: [],
          value_slugs: [value],
          numbers: [],
          booleans: [],
        })),
      }) as unknown as CatalogueVariant;
    const compared = (attributes: Record<string, boolean>, ruleKeys: string[] = []) =>
      compareAttributes(
        variant({ fabric: 'wool', fit: 'slim', color: 'navy', supplier: 'a' }),
        variant({ fabric: 'wool-silk', fit: 'slim', lining: 'silk', supplier: 'b' }),
        { attributes: new Map(Object.entries(attributes)), ruleKeys: new Set(ruleKeys) },
      );
    const visible = { fabric: false, fit: false, color: false, lining: false };
    const fabric = { attribute: 'fabric', anchor_value: 'wool', target_value: 'wool-silk' };
    const fit = { attribute: 'fit', anchor_value: 'slim', target_value: 'slim' };
    // `supplier` is hidden from the storefront.
    expect(compared(visible)).toEqual([
      fabric,
      fit,
      { attribute: 'color', anchor_value: 'navy', target_value: null },
      { attribute: 'lining', anchor_value: null, target_value: 'silk' },
    ]);
    expect(compared({ ...visible, fit: true })).toEqual([fit]);
    expect(compared({ ...visible, fit: true }, ['fabric', 'supplier'])).toEqual([fabric, fit]);
    expect(
      conditionAttributes([
        { kind: 'attribute_equal', source_attribute: 'fabric', target_attribute: 'material' },
        { kind: 'next_value', attribute: 'size' },
        { kind: 'same_brand' },
      ]),
    ).toEqual(['fabric', 'material', 'size']);
  });
});

describe('cart_threshold_fillers (AC-F11-22)', () => {
  it('answers complements priced 30–45 with the free-shipping progress', async () => {
    const answer = ok<Recommendations>(
      await recommend('cart_threshold_fillers', { lines: lines(jacket) }),
    );
    expect(answer.progress).toEqual({
      kind: 'free_shipping_threshold',
      source_id: expect.stringMatching(/^shm_/) as string,
      threshold: { amount: '200.00', currency: 'PLN' },
      current: { amount: '170.00', currency: 'PLN' },
      missing: { amount: '30.00', currency: 'PLN' },
      ratio: 0.85,
      reward_label: 'free shipping',
      message_key: 'merch.nudge.free_shipping',
    });
    // Belt 35 is closer to the missing 30 than cufflinks 44; socks 10 and scarf 80 are outside.
    expect(answer.items.map((item) => item.product.id)).toEqual([belt.id, cufflinks.id]);
    expect(answer.items[0]?.reason).toMatchObject({
      code: 'threshold_filler',
      message_key: 'merch.reason.threshold_filler',
    });
    expect(answer.items[0]?.reason?.label).toContain('free shipping');
    expect(answer.items[0]?.reason?.label).toContain('30');

    const explained = ok<Preview>(
      await preview({ placement: 'cart_threshold_fillers', context: { lines: lines(jacket) } }),
    );
    const reasons = Object.fromEntries(
      explained.filtered_out.map((entry) => [entry.product_id, entry.reason]),
    );
    expect(reasons[socks.id]).toBe('threshold_price');
    expect(reasons[scarf.id]).toBe('threshold_price');
  });

  it('has no fillers and no progress once the cart qualifies', async () => {
    const lines2 = [
      { variant_id: jacket.variants[0]?.id, quantity: 1 },
      { variant_id: premium.variants[0]?.id, quantity: 1 },
    ];
    const explained = ok<Preview>(
      await preview({ placement: 'cart_threshold_fillers', context: { lines: lines2 } }),
    );
    expect(explained.progress).toBeNull();
    expect(explained.items).toEqual([]);
    expect(explained.steps).toEqual([expect.objectContaining({ skipped: 'no_gap' })]);
  });
});

describe('upsell flavors (§8.9)', () => {
  it('compares an upgrade with the anchor (§8.9.2)', async () => {
    const answer = ok<Recommendations>(await recommend('pdp_upgrade', { product_id: jacket.id }));
    expect(answer.items.map((item) => item.product.id)).toEqual([premium.id]);
    expect(answer.items[0]?.comparison).toMatchObject({
      target_product_id: premium.id,
      price_delta: { amount: '80.00', currency: 'PLN' },
      rating_delta: 0.5,
      // A key specification and the rule's attribute; not `care`, and never the hidden `supplier`.
      attributes: [
        { attribute: 'fabric', anchor_value: 'wool', target_value: 'cashmere' },
        { attribute: 'fit', anchor_value: 'slim', target_value: 'slim' },
      ],
    });
    expect(answer.comparison).toEqual(answer.items[0]?.comparison);
    const look = ok<Recommendations>(
      await recommend('pdp_complete_the_look', { product_id: jacket.id }),
    );
    expect(look.comparison).toBeNull();
    expect(look.items.every((item) => item.comparison === undefined)).toBe(true);
  });

  it('attaches an add-on to the cart line of its anchor (§8.9.1)', async () => {
    const answer = ok<Recommendations>(
      await recommend('checkout_addons', { lines: lines(jacket, { line_id: 'chl_line1' }) }),
    );
    expect(answer.items.map((item) => item.product.id)).toEqual([tailoring.id]);
    expect(answer.items[0]?.attachment).toEqual({
      anchor_product_id: jacket.id,
      anchor_variant_id: jacket.variants[0]?.id,
      anchor_line_id: 'chl_line1',
      quantity_per_anchor_unit: 1,
      line_metadata: { _attached_to_line_id: 'chl_line1' },
    });
    const noLine = ok<Recommendations>(
      await recommend('add_to_cart_addons', { product_id: jacket.id }),
    );
    expect(noLine.items[0]?.attachment).toMatchObject({
      anchor_line_id: null,
      line_metadata: {},
    });
  });
});

describe('buy_again and the customer context', () => {
  it('needs a signed-in customer', async () => {
    const answer = await recommend('account_reorder_parts', {});
    expect(answer.status).toBe(422);
    expect(JSON.stringify(answer.body)).toContain('INVALID_CONTEXT');
    await app.inEnvironment(() =>
      db.insert(schema.recommendationPlacement).values({
        environment_id: app.env.id,
        key: 'cart_reorder',
        name: 'cart_reorder',
        surface: 'cart',
        context_type: 'cart',
        relation_types: ['spare_part', 'complementary'],
        strategy: { steps: [{ source: 'buy_again' }, { source: 'manual' }] },
        filters: {},
      }),
    );
    const explained = ok<Preview>(
      await preview({ placement: 'cart_reorder', context: { lines: lines(jacket) } }),
    );
    expect(explained.steps.map((step) => step.skipped)).toEqual(['no_customer', null]);
  });
});
