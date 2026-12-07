import { randomUUID } from 'node:crypto';
import { encodePublicId } from '@commerce/contracts';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { priceListScheduler } from '../src/price-lists/scheduler.js';
import {
  errorOf,
  startCatalogApp,
  uniqueName,
  type CatalogApp,
  type Json,
} from './support/catalog-app.js';

/**
 * F12.7 price lists core: CRUD, assignments, entries with tiers, `price.resolve` (priority, ties,
 * tiers, product-basis tiers, percent adjustments with rounding, cap at the base price, audience),
 * `price.explain`, the scheduler, events, audit and permissions. AC-F12-14..19, 21.
 */

const CATALOG = [
  'products:read',
  'products:write',
  'products:publish',
  'product_types:read',
  'product_types:write',
  'attributes:read',
  'attributes:write',
  'customers:read',
  'customers:write',
];
const PRICING = ['price_lists:read', 'price_lists:write', 'price_lists:delete', 'customers:read'];

type ListBody = {
  id: string;
  code: string;
  status: string;
  effective_state: string;
  version: number;
  currency: string;
  channel_id: string | null;
  entry_count: number;
  assignment_summary: {
    customers: number;
    customer_groups: number;
    channel_audience: string | null;
  };
  assignments: {
    assignee_type: string;
    customer_id: string | null;
    audience_scope: string | null;
  }[];
};
type Resolution = {
  variant_id: string;
  available: boolean;
  base_unit_price: string | null;
  listing_price: string | null;
  source: string;
  price_list_id: string | null;
  tier_min_quantity: number | null;
  capped: boolean;
  next_tier: { min_quantity: number; unit_price: string } | null;
};

let app: CatalogApp;
let admin: string;
let pricing: string;
let reader: string;
let bam: { uuid: string; id: string };
let eur: { uuid: string; id: string };
let typeId: string;
let sequence = 0;
const sku = (base: string) => `${base}-${String((sequence += 1))}`;

beforeAll(async () => {
  app = await startCatalogApp({ slug: 'price-lists' });
  bam = await app.seedChannel('BA', 'BAM');
  eur = await app.seedChannel('EU', 'EUR');
  admin = await app.seedKey([...CATALOG, ...PRICING]);
  pricing = await app.seedKey(PRICING);
  reader = await app.seedKey(['price_lists:read']);
  const made = await app.call(admin, 'POST', '/product-type', {
    name: uniqueName('Type'),
    has_variants: true,
  });
  typeId = made.body['id'] as string;
}, 120_000);
afterAll(() => app.stop());

const post = (url: string, body: Json, key = admin) => app.call(key, 'POST', url, body);
// eslint-disable-next-line @typescript-eslint/no-unnecessary-type-parameters -- the caller names the body shape
const ok = <T>(result: { status: number; body: Json }, status = 200): T => {
  expect(result.status, JSON.stringify(result.body)).toBe(status);
  return result.body as unknown as T;
};

/** A product with `count` variants listed in BAM at the given prices. */
async function product(prices: string[]): Promise<{ id: string; variants: string[] }> {
  const made = ok<{ id: string; variants: { id: string }[] }>(
    await post('/product', {
      product_type: typeId,
      name: uniqueName('Item'),
      primary_category: encodePublicId('cat', randomUUID()),
      variants: prices.map(() => ({ sku: sku('PL') })),
    }),
    201,
  );
  ok(
    await post(`/product/${made.id}/update-channel-listings`, {
      add_or_update: [{ channel: bam.id }],
    }),
  );
  for (const [index, variant] of made.variants.entries()) {
    ok(
      await post(`/variant/${variant.id}/update-channel-listings`, {
        add_or_update: [{ channel: bam.id, price: prices[index] }],
      }),
    );
  }
  return { id: made.id, variants: made.variants.map((variant) => variant.id) };
}

async function customer(): Promise<string> {
  const made = ok<{ id: string }>(
    await post('/customer', { email: `${randomUUID()}@example.com` }),
    201,
  );
  return made.id;
}

async function priceList(extra: Json = {}, assignments: Json[] = []): Promise<ListBody> {
  return ok<ListBody>(
    await post('/price-list', {
      name: uniqueName('List'),
      channel_id: bam.id,
      assignments,
      activate: true,
      ...extra,
    }),
    201,
  );
}

const entries = (list: string, items: Json[], extra: Json = {}) =>
  post(`/price-list/${list}/entries`, { items, ...extra });

async function resolve(variant: string, extra: Json = {}): Promise<Resolution> {
  const result = ok<{ items: Resolution[] }>(
    await post('/price/resolve', { channel_id: bam.id, variant_ids: [variant], ...extra }),
  );
  return result.items[0] as Resolution;
}

const forCustomer = (id: string) => ({ type: 'customer', id });

describe('price list CRUD', () => {
  it('creates, reads, updates and deletes a list with an event and audit trail', async () => {
    const created = await priceList({ code: 'vip-ba', activate: false, priority: 3 });
    expect(created).toMatchObject({
      code: 'vip-ba',
      status: 'draft',
      effective_state: 'draft',
      currency: 'BAM',
      channel_id: bam.id,
      entry_count: 0,
    });
    const got = ok<ListBody>(await app.call(admin, 'GET', `/price-list/${created.id}`));
    expect(got.id).toBe(created.id);
    const byCode = ok<ListBody>(await app.call(admin, 'GET', `/price-list/vip-ba`));
    expect(byCode.id).toBe(created.id);

    const updated = ok<ListBody>(
      await app.call(admin, 'PATCH', `/price-list/${created.id}`, {
        priority: 7,
        expected_version: created.version,
      }),
    );
    expect(updated.version).toBe(created.version + 1);
    const stale = await app.call(admin, 'PATCH', `/price-list/${created.id}`, {
      priority: 8,
      expected_version: created.version,
    });
    expect(stale.status).toBe(409);

    const activated = ok<ListBody>(await post(`/price-list/${created.id}/activate`, {}));
    expect(activated).toMatchObject({ status: 'active', effective_state: 'live' });

    const listed = ok<{ items: ListBody[] }>(
      await app.call(reader, 'GET', `/price-list?search=${encodeURIComponent('vip-ba')}`),
    );
    expect(listed.items.map((item) => item.id)).toContain(created.id);

    ok(await app.call(admin, 'DELETE', `/price-list/${created.id}`, {}));
    expect((await app.call(admin, 'GET', `/price-list/${created.id}`)).status).toBe(404);

    const types = [
      'price_list.created',
      'price_list.updated',
      'price_list.activated',
      'price_list.deleted',
    ];
    for (const type of types) {
      const events = await app.eventsOf(type);
      expect(events.length, type).toBeGreaterThan(0);
    }
  });

  it('rejects a channel whose currency differs from the list currency (CURRENCY_MISMATCH)', async () => {
    const result = await post('/price-list', {
      name: uniqueName('Wrong'),
      channel_id: eur.id,
      currency: 'BAM',
    });
    expect(result.status).toBe(422);
    expect(errorOf(result)?.code).toBe('CURRENCY_MISMATCH');
  });

  it('requires adjust_percent for a percent_adjust list', async () => {
    const result = await post('/price-list', {
      name: uniqueName('Pct'),
      channel_id: bam.id,
      type: 'percent_adjust',
    });
    expect(result.status).toBe(422);
    expect(errorOf(result)?.field).toBe('adjust_percent');
  });

  it('refuses writes to a read-only key and channel-restricted keys outside their channel', async () => {
    const denied = await post(
      '/price-list',
      { name: uniqueName('Ro'), channel_id: bam.id },
      reader,
    );
    expect(denied.status).toBe(403);
    const allowed = await post(
      '/price-list',
      { name: uniqueName('Pr'), channel_id: bam.id },
      pricing,
    );
    expect(allowed.status).toBe(201);
    const restricted = await app.seedKey(PRICING, [eur.uuid]);
    const outside = await post(
      '/price-list',
      { name: uniqueName('Out'), channel_id: bam.id },
      restricted,
    );
    expect(outside.status).toBe(403);
    expect(errorOf(outside)?.code).toBe('CHANNEL_NOT_ALLOWED');
  });

  it('replaces assignments and emits price_list.assignment_changed', async () => {
    const shopper = await customer();
    const list = await priceList({}, [{ type: 'channel_audience', audience_scope: 'everyone' }]);
    const result = ok<{ assignments: { assignee_type: string }[] }>(
      await post(`/price-list/${list.id}/set-assignments`, {
        add: [forCustomer(shopper)],
        remove: [{ type: 'channel_audience', audience_scope: 'everyone' }],
      }),
    );
    expect(result.assignments.map((item) => item.assignee_type)).toEqual(['customer']);
    const events = await app.eventsOf('price_list.assignment_changed');
    expect(
      events.some((event) => (event.data as { price_list_id: string }).price_list_id === list.id),
    ).toBe(true);
    const missing = await post(`/price-list/${list.id}/set-assignments`, {
      add: [forCustomer(encodePublicId('cus', randomUUID()))],
    });
    expect(missing.status).toBe(404);
  });
});

describe('entries', () => {
  it('upserts by sku and variant, reports failures per item and lists entries', async () => {
    const item = await product(['10.00']);
    const variant = item.variants[0] as string;
    const list = await priceList();
    const first = ok<{
      created: number;
      failed: number;
      results: { status: string; error: { code: string } | null }[];
    }>(
      await entries(list.id, [
        { variant_id: variant, price_amount: '9.00' },
        { variant_id: variant, min_quantity: 10, price_amount: '8.00' },
        { variant_id: variant, min_quantity: 20, price_amount: '8.50' },
        { variant_id: variant, min_quantity: 30 },
      ]),
    );
    expect(first.created, JSON.stringify(first)).toBe(2);
    expect(first.failed).toBe(2);
    expect(first.results[2]?.error?.code).toBe('TIER_PRICE_NOT_DESCENDING');
    expect(first.results[3]?.error?.code).toBe('ENTRY_VALUE_REQUIRED');

    const again = ok<{ updated: number; results: { status: string }[] }>(
      await entries(list.id, [{ variant_id: variant, price_amount: '9.50' }]),
    );
    expect(again.results[0]?.status).toBe('updated');

    const page = ok<{
      items: { min_quantity: number; price_amount: string; base_price: string | null }[];
    }>(await app.call(admin, 'GET', `/price-list/${list.id}/entries`));
    expect(page.items.map((entry) => [entry.min_quantity, entry.price_amount])).toEqual(
      expect.arrayContaining([
        [1, '9.50'],
        [10, '8.00'],
      ]),
    );
    expect(page.items[0]?.base_price).toBe('10.00');

    const removed = ok<{ deleted: number }>(
      await post(`/price-list/${list.id}/entries/delete`, {
        items: [{ variant_id: variant, min_quantity: 10 }],
      }),
    );
    expect(removed.deleted).toBe(1);
    const changed = await app.eventsOf('price_list.entries_changed');
    expect(changed.length).toBeGreaterThan(0);
  });
});

describe('price.resolve', () => {
  it('AC-F12-14: the higher priority list wins', async () => {
    const shopper = await customer();
    const item = await product(['100.00']);
    const variant = item.variants[0] as string;
    const a = await priceList({ priority: 10 }, [forCustomer(shopper)]);
    const b = await priceList({ priority: 5 }, [forCustomer(shopper)]);
    ok(await entries(a.id, [{ variant_id: variant, price_amount: '80.00' }]));
    ok(await entries(b.id, [{ variant_id: variant, price_amount: '70.00' }]));
    const price = await resolve(variant, { customer_id: shopper });
    expect(price).toMatchObject({
      base_unit_price: '80.00',
      source: 'price_list',
      price_list_id: a.id,
    });
    // Without the customer the channel price applies.
    expect(await resolve(variant)).toMatchObject({
      base_unit_price: '100.00',
      source: 'channel_listing',
    });
  });

  it('AC-F12-15: on equal priority the lowest price wins', async () => {
    const shopper = await customer();
    const item = await product(['100.00']);
    const variant = item.variants[0] as string;
    const a = await priceList({ priority: 10 }, [forCustomer(shopper)]);
    const b = await priceList({ priority: 10 }, [forCustomer(shopper)]);
    ok(await entries(a.id, [{ variant_id: variant, price_amount: '80.00' }]));
    ok(await entries(b.id, [{ variant_id: variant, price_amount: '70.00' }]));
    expect(await resolve(variant, { customer_id: shopper })).toMatchObject({
      base_unit_price: '70.00',
      price_list_id: b.id,
    });
  });

  it('AC-F12-16: quantity tiers', async () => {
    const item = await product(['12.00']);
    const variant = item.variants[0] as string;
    const list = await priceList({}, [{ type: 'channel_audience', audience_scope: 'everyone' }]);
    ok(
      await entries(list.id, [
        { variant_id: variant, price_amount: '10.00' },
        { variant_id: variant, min_quantity: 10, price_amount: '8.50' },
        { variant_id: variant, min_quantity: 50, price_amount: '7.90' },
      ]),
    );
    expect(await resolve(variant, { quantity: 12 })).toMatchObject({
      base_unit_price: '8.50',
      tier_min_quantity: 10,
      next_tier: { min_quantity: 50, unit_price: '7.90' },
    });
    expect(await resolve(variant, { quantity: 50 })).toMatchObject({ base_unit_price: '7.90' });
    expect(await resolve(variant, { quantity: 1 })).toMatchObject({ base_unit_price: '10.00' });
  });

  it('AC-F12-17: product-basis tiers count every variant of the product in the cart', async () => {
    const item = await product(['12.00', '12.00']);
    const [m, l] = item.variants as [string, string];
    const list = await priceList({ tier_quantity_basis: 'product' }, [
      { type: 'channel_audience', audience_scope: 'everyone' },
    ]);
    ok(
      await entries(list.id, [
        { product_id: item.id, price_amount: '10.00' },
        { product_id: item.id, min_quantity: 10, price_amount: '9.00' },
      ]),
    );
    const cart = [
      { variant_id: m, quantity: 6 },
      { variant_id: l, quantity: 5 },
    ];
    const result = ok<{ items: Resolution[] }>(
      await post('/price/resolve', { channel_id: bam.id, variant_ids: [m, l], cart_lines: cart }),
    );
    expect(result.items.map((price) => price.base_unit_price)).toEqual(['9.00', '9.00']);
    // Per variant basis the same cart stays on the first tier.
    ok(
      await app.call(admin, 'PATCH', `/price-list/${list.id}`, { tier_quantity_basis: 'variant' }),
    );
    const perVariant = ok<{ items: Resolution[] }>(
      await post('/price/resolve', { channel_id: bam.id, variant_ids: [m, l], cart_lines: cart }),
    );
    expect(perVariant.items.map((price) => price.base_unit_price)).toEqual(['10.00', '10.00']);
  });

  it('AC-F12-18: percent adjustment with up_to_99 rounding', async () => {
    const item = await product(['49.00']);
    const variant = item.variants[0] as string;
    await priceList(
      {
        type: 'percent_adjust',
        adjust_percent: '-30',
        rounding: 'up_to_99',
        priority: 900,
        adjust_scope: { all: false, product_ids: [item.id] },
      },
      [{ type: 'channel_audience', audience_scope: 'everyone' }],
    );
    expect(await resolve(variant)).toMatchObject({
      base_unit_price: '34.99',
      source: 'price_list',
    });
  });

  it('AC-F12-19: cap at the base price', async () => {
    const item = await product(['100.00']);
    const variant = item.variants[0] as string;
    const list = await priceList({ cap_at_base_price: true, priority: 901 }, [
      { type: 'channel_audience', audience_scope: 'everyone' },
    ]);
    ok(await entries(list.id, [{ variant_id: variant, price_amount: '120.00' }]));
    expect(await resolve(variant)).toMatchObject({ base_unit_price: '100.00', capped: true });
  });

  it('AC-F12-21: a guest does not get a logged_in list', async () => {
    const shopper = await customer();
    const item = await product(['100.00']);
    const variant = item.variants[0] as string;
    const list = await priceList({ priority: 902 }, [
      { type: 'channel_audience', audience_scope: 'logged_in' },
    ]);
    ok(await entries(list.id, [{ variant_id: variant, price_amount: '60.00' }]));
    expect(await resolve(variant)).toMatchObject({
      base_unit_price: '100.00',
      source: 'channel_listing',
    });
    expect(await resolve(variant, { customer_id: shopper })).toMatchObject({
      base_unit_price: '60.00',
      price_list_id: list.id,
    });
  });

  it('applies validity windows and ignores draft lists', async () => {
    const shopper = await customer();
    const item = await product(['100.00']);
    const variant = item.variants[0] as string;
    const from = new Date(Date.now() + 3_600_000).toISOString();
    const scheduled = await priceList({ valid_from: from }, [forCustomer(shopper)]);
    expect(scheduled.effective_state).toBe('scheduled');
    ok(await entries(scheduled.id, [{ variant_id: variant, price_amount: '50.00' }]));
    const draft = await priceList({ activate: false }, [forCustomer(shopper)]);
    ok(await entries(draft.id, [{ variant_id: variant, price_amount: '40.00' }]));
    expect(await resolve(variant, { customer_id: shopper })).toMatchObject({
      base_unit_price: '100.00',
    });
    const later = new Date(Date.now() + 2 * 3_600_000).toISOString();
    expect(await resolve(variant, { customer_id: shopper, at: later })).toMatchObject({
      base_unit_price: '50.00',
    });
  });

  it('explains which lists were considered and why the others lost', async () => {
    const shopper = await customer();
    const item = await product(['100.00']);
    const variant = item.variants[0] as string;
    const a = await priceList({ priority: 10 }, [forCustomer(shopper)]);
    const b = await priceList({ priority: 5 }, [forCustomer(shopper)]);
    ok(await entries(a.id, [{ variant_id: variant, price_amount: '80.00' }]));
    ok(await entries(b.id, [{ variant_id: variant, price_amount: '70.00' }]));
    const result = ok<{
      result: Resolution;
      considered: {
        price_list: { id: string };
        winner: boolean;
        excluded_reason: string | null;
        matched_by: string | null;
      }[];
      promotion_interplay: { catalogue_promotions: string };
    }>(
      await post('/price/explain', {
        channel_id: bam.id,
        variant_id: variant,
        customer_id: shopper,
      }),
    );
    expect(result.result.base_unit_price).toBe('80.00');
    const byId = new Map(result.considered.map((item) => [item.price_list.id, item]));
    expect(byId.get(a.id)).toMatchObject({
      winner: true,
      matched_by: 'customer',
      excluded_reason: null,
    });
    expect(byId.get(b.id)).toMatchObject({ winner: false, excluded_reason: 'lower_priority' });
    expect(result.promotion_interplay.catalogue_promotions).toBe('not_applied');
  });
});

describe('scheduler', () => {
  it('announces lists that reached valid_from and valid_until once', async () => {
    const from = new Date(Date.now() + 60_000);
    const until = new Date(Date.now() + 120_000);
    const list = await priceList({
      valid_from: from.toISOString(),
      valid_until: until.toISOString(),
    });
    const ofList = async (type: string) =>
      (await app.eventsOf(type)).filter(
        (event) => (event.data as { price_list_id: string }).price_list_id === list.id,
      );
    expect(await ofList('price_list.activated')).toHaveLength(0);

    await priceListScheduler(() => new Date(from.getTime() + 1000)).tick();
    expect(await ofList('price_list.activated')).toHaveLength(1);
    await priceListScheduler(() => new Date(from.getTime() + 2000)).tick();
    expect(await ofList('price_list.activated')).toHaveLength(1);

    await priceListScheduler(() => new Date(until.getTime() + 1000)).tick();
    expect(await ofList('price_list.expired')).toHaveLength(1);
  });
});
