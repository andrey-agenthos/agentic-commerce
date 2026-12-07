import { randomUUID } from 'node:crypto';
import { decodePublicId, encodePublicId, type Availability } from '@commerce/contracts';
import { db, sql } from '@commerce/db';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  INF,
  backorderHeadroomOf,
  bundleComputed,
  shopperView,
  sellableOfRow,
  thresholdOf,
  type ChannelRules,
  type Computed,
  type RowFacts,
} from '../src/inventory/availability-rules.js';
import { availabilityRecomputer } from '../src/inventory/availability-queue.js';
import {
  AllChannelWarehouses,
  NoBundles,
  NoCommitments,
  type BundleComponents,
  type StockCommitments,
  type ZoneCoverage,
  type ZoneMatch,
} from '../src/inventory/ports.js';
import { EngineStockAvailability } from '../src/inventory/storefront-availability.js';
import {
  errorOf,
  startCatalogApp,
  uniqueName,
  type CatalogApp,
  type Json,
} from './support/catalog-app.js';

/**
 * F10.5 availability engine: AC-F10-18 (untracked), AC-F10-19 (bundle), AC-F10-20 (destination),
 * AC-F10-35 (display modes), AC-F10-36 (private warehouses count, never listed), backorder
 * headroom (§8.1, AC-F10-14), preorder thresholds (AC-F10-16), the recompute queue and the
 * explain tool.
 */

const row = (over: Partial<RowFacts> = {}): RowFacts => ({
  onHand: 10,
  allocated: 0,
  reserved: 0,
  safetyStock: 0,
  lowStockThreshold: null,
  allowBackorder: null,
  backorderLimit: null,
  ...over,
});
const rules = (over: Partial<ChannelRules> = {}): ChannelRules => ({
  backorderPolicy: 'disallow',
  backorderLimitDefault: null,
  lowStockThresholdDefault: 5,
  ...over,
});
const computed = (over: Partial<Computed>): Computed => ({
  state: 'in_stock',
  quantity: 10,
  backorder: 0,
  isAvailable: true,
  maxPurchasable: 10,
  ...over,
});

describe('availability rules (§8.1, §8.3, §8.18)', () => {
  it('keeps safety stock from shoppers but not from staff', () => {
    const r = row({ onHand: 10, allocated: 2, reserved: 1, safetyStock: 4 });
    expect(sellableOfRow(r)).toBe(3);
    expect(sellableOfRow(r, true)).toBe(7);
    expect(sellableOfRow(row({ onHand: 1, safetyStock: 4 }))).toBe(0);
  });

  it('resolves the backorder limit from the row, then the channel', () => {
    expect(backorderHeadroomOf(row(), rules(), 0)).toBe(0);
    expect(backorderHeadroomOf(row(), rules({ backorderPolicy: 'allow' }), 3)).toBe(INF);
    const limited = rules({ backorderPolicy: 'allow_with_limit', backorderLimitDefault: 5 });
    expect(backorderHeadroomOf(row(), limited, 2)).toBe(3);
    expect(backorderHeadroomOf(row({ backorderLimit: 9 }), limited, 2)).toBe(7);
    expect(backorderHeadroomOf(row({ allowBackorder: false }), limited, 0)).toBe(0);
    expect(backorderHeadroomOf(row({ allowBackorder: true }), rules(), 0)).toBe(INF);
    expect(backorderHeadroomOf(row(), limited, 9)).toBe(0);
  });

  it('uses the channel threshold unless every row has its own', () => {
    expect(thresholdOf([row({ lowStockThreshold: 2 }), row()], rules())).toEqual({
      value: 5,
      source: 'channel_default',
    });
    expect(
      thresholdOf([row({ lowStockThreshold: 2 }), row({ lowStockThreshold: 3 })], rules()),
    ).toEqual({ value: 5, source: 'row_overrides' });
    expect(thresholdOf([row({ lowStockThreshold: 1 })], rules())).toEqual({
      value: 1,
      source: 'row_overrides',
    });
  });

  it('derives a bundle from its components (AC-F10-19)', () => {
    const x = computed({ quantity: 5, maxPurchasable: 5 });
    const y = computed({ quantity: 10, maxPurchasable: 10 });
    const bundle = bundleComputed(
      [
        { quantity: 2, computed: x },
        { quantity: 1, computed: y },
      ],
      5,
    );
    expect(bundle).toMatchObject({ quantity: 2, state: 'low_stock', isAvailable: true });
    expect(bundleComputed([{ quantity: 6, computed: x }], 1)).toMatchObject({
      quantity: 0,
      state: 'out_of_stock',
      isAvailable: false,
    });
    expect(
      bundleComputed(
        [
          {
            quantity: 1,
            computed: computed({ state: 'preorder', maxPurchasable: 4, quantity: 4 }),
          },
          { quantity: 1, computed: y },
        ],
        1,
      ).state,
    ).toBe('preorder');
  });

  it('shapes what a shopper sees by the display mode (AC-F10-35)', () => {
    const plenty = computed({ state: 'in_stock', quantity: 12, maxPurchasable: 12 });
    const few = computed({ state: 'low_stock', quantity: 3, maxPurchasable: 3 });
    expect(shopperView(plenty, 'low_stock_hint', null)).toMatchObject({
      quantity_available: null,
      stock_status: 'in_stock',
      is_low_stock: false,
    });
    expect(shopperView(few, 'low_stock_hint', null)).toMatchObject({
      quantity_available: 3,
      stock_status: 'low_stock',
      is_low_stock: true,
    });
    expect(shopperView(few, 'in_out_only', null)).toMatchObject({
      quantity_available: null,
      stock_status: 'in_stock',
      is_low_stock: false,
      max_quantity_per_checkout: null,
    });
    expect(shopperView(plenty, 'exact', 5)).toMatchObject({
      quantity_available: 12,
      max_quantity_per_checkout: 5,
    });
    expect(
      shopperView(computed({ quantity: 50_000, maxPurchasable: 50_000 }), 'exact', null)
        .quantity_available,
    ).toBe(9999);
    expect(
      shopperView(
        computed({ state: 'not_tracked', quantity: null, maxPurchasable: INF }),
        'in_out_only',
        null,
      ).stock_status,
    ).toBe('in_stock');
  });
});

// ---------------------------------------------------------------------------------------------
// With the database

let app: CatalogApp;
let admin: string;
let reader: string;
let typeId: string;
let channel: { uuid: string; id: string };
let sequence = 0;

/** F17 zones, as the test wants them. */
class TestZones implements ZoneCoverage {
  readonly source = 'f17' as const;
  readonly byCountry = new Map<string, { zoneIds: string[]; warehouses: string[] }>();
  zonesCovering(_channelId: string, destination: { country: string }): Promise<ZoneMatch | null> {
    if (this.byCountry.size === 0) return Promise.resolve(null);
    const entry = this.byCountry.get(destination.country);
    return Promise.resolve(
      entry
        ? { zoneIds: entry.zoneIds, warehouseIds: new Set(entry.warehouses) }
        : { zoneIds: [], warehouseIds: new Set<string>() },
    );
  }
}
class TestBundles implements BundleComponents {
  readonly parts = new Map<string, { variantId: string; quantity: number }[]>();
  components(ids: readonly string[]) {
    const found = new Map<string, { variantId: string; quantity: number }[]>();
    for (const id of ids) {
      const parts = this.parts.get(id);
      if (parts) found.set(id, parts);
    }
    return Promise.resolve(found);
  }
  containing() {
    return Promise.resolve([]);
  }
}
class TestCommitments implements StockCommitments {
  readonly used = new Map<string, { channel: number; global: number }>();
  readonly none: StockCommitments = new NoCommitments();
  backordered(ids: readonly string[]) {
    return this.none.backordered(ids);
  }
  ownReservations(checkoutId: string, ids: readonly string[]) {
    return this.none.ownReservations(checkoutId, ids);
  }
  expiredReservations(ids: readonly string[]) {
    return this.none.expiredReservations(ids);
  }
  rowSummary(stockId: string) {
    return this.none.rowSummary(stockId);
  }
  preorderUsed(ids: readonly string[]) {
    const found = new Map<string, { channel: number; global: number }>();
    for (const id of ids) {
      const entry = this.used.get(id);
      if (entry) found.set(id, entry);
    }
    return Promise.resolve(found);
  }
}
const zones = new TestZones();
const bundles = new TestBundles();
const commitments = new TestCommitments();

const post = (url: string, body: Json = {}, token = admin) => app.call(token, 'POST', url, body);
const patch = (url: string, body: Json) => app.call(admin, 'PATCH', url, body);
const get = (url: string) => app.call(admin, 'GET', url);
// eslint-disable-next-line @typescript-eslint/no-unnecessary-type-parameters -- the caller names the body shape
const ok = <T>(result: { status: number; body: Json }, status = 200): T => {
  expect(result.status, JSON.stringify(result.body)).toBe(status);
  return result.body as unknown as T;
};

const HOURS = { regular: { mon: [{ open: '09:00', close: '17:00' }] } };
const warehouse = async (extra: Json = {}) =>
  ok<{ id: string; name: string }>(
    await post('/warehouse', {
      name: uniqueName('Avail WH'),
      address: {
        street_address_1: 'Kralja Petra I 12',
        city: 'Banja Luka',
        postal_code: '78000',
        country: 'BA',
      },
      opening_hours: HOURS,
      ...extra,
    }),
    201,
  );
const variant = async () => {
  const made = await post('/product', {
    product_type: typeId,
    name: uniqueName('Item'),
    primary_category: encodePublicId('cat', randomUUID()),
    variants: [{ sku: `AV-${String((sequence += 1))}-${randomUUID().slice(0, 6)}` }],
  });
  const body = ok<{ variants: { id: string; sku: string }[] }>(made, 201);
  return body.variants[0] as { id: string; sku: string };
};
const assign = async (...warehouses: { id: string }[]) =>
  ok(
    await post('/channel-warehouse/assign', {
      channel_id: channel.id,
      warehouse_ids: warehouses.map((w) => w.id),
    }),
  );
const setStock = async (
  variantId: string,
  warehouseId: string,
  quantity: number,
  extra: Json = {},
) =>
  ok(
    await post('/inventory/adjust', {
      items: [
        {
          variant_id: variantId,
          warehouse_id: warehouseId,
          set_quantity: quantity,
          reason_code: 'count_correction',
          ...extra,
        },
      ],
    }),
  );
const settings = async (body: Json) =>
  ok(await patch(`/channel-inventory-settings/${channel.id}`, body));
const availability = async (variantIds: string[], extra: Json = {}) =>
  ok<{ items: Availability[] }>(
    await post('/inventory/availability', {
      variant_ids: variantIds,
      channel_id: channel.id,
      ...extra,
    }),
  ).items;
const one = async (variantId: string, extra: Json = {}) =>
  (await availability([variantId], extra))[0] as Availability;
const sql_ = (text: ReturnType<typeof sql>) => app.inEnvironment(() => db.execute(text));
const drain = () =>
  app.inEnvironment(() =>
    availabilityRecomputer({ zones, bundles, commitments }).drainEnvironment(),
  );

beforeAll(async () => {
  app = await startCatalogApp({
    slug: 'inventory-availability',
    inventory: { zones, bundles, commitments },
  });
  channel = await app.seedChannel('AVL', 'PLN');
  const base = [
    'warehouses:read',
    'warehouses:write',
    'inventory:read',
    'inventory:adjust',
    'inventory:settings',
    'channels:read',
    'channels:write',
    'products:read',
    'products:write',
    'product_types:read',
    'product_types:write',
    'attributes:read',
    'attributes:write',
  ];
  admin = await app.seedKey(base);
  reader = await app.seedKey(['inventory:read']);
  typeId = ok<{ id: string }>(
    await post('/product-type', { name: uniqueName('Type'), has_variants: true }),
    201,
  ).id;
}, 240_000);

afterAll(async () => {
  await app.stop();
});

describe('inventory.availability (§8.3)', () => {
  it('sums sellable over the channel warehouses and respects safety stock and states', async () => {
    const a = await warehouse();
    const b = await warehouse();
    await assign(a, b);
    const v = await variant();
    expect((await one(v.id)).state).toBe('out_of_stock');
    await setStock(v.id, a.id, 8);
    await setStock(v.id, b.id, 4);
    expect(await one(v.id)).toMatchObject({
      state: 'in_stock',
      quantity: 12,
      is_available: true,
      max_purchasable: 12,
      backorder_quantity: 0,
    });
    await settings({ low_stock_threshold_default: 20 });
    expect((await one(v.id)).state).toBe('low_stock');
    await settings({ low_stock_threshold_default: 5 });
    const stock = ok<{ items: { id: string }[] }>(
      await get(
        `/stock?filter=${encodeURIComponent(JSON.stringify({ variant_id: { eq: v.id } }))}`,
      ),
    ).items[0] as { id: string };
    ok(await patch(`/stock/${stock.id}`, { safety_stock: 6 }));
    const shopper = await one(v.id);
    expect(shopper.quantity).toBeLessThan(12);
    const staff = await one(v.id, { for_staff: true });
    expect(staff.quantity).toBeGreaterThan(shopper.quantity as number);
  });

  it('answers not_tracked and available for a variant that does not track inventory (AC-F10-18)', async () => {
    const a = await warehouse();
    await assign(a);
    const v = await variant();
    await sql_(
      sql`update product_variant set track_inventory = false where id = ${decodePublicId('var', v.id)}`,
    );
    expect(await one(v.id)).toMatchObject({
      state: 'not_tracked',
      quantity: null,
      is_available: true,
      max_purchasable: null,
    });
  });

  it('adds backorder headroom when stock runs out (§8.1, AC-F10-14)', async () => {
    const a = await warehouse();
    await assign(a);
    const v = await variant();
    await setStock(v.id, a.id, 0);
    await settings({ backorder_policy: 'allow_with_limit', backorder_limit_default: 5 });
    expect(await one(v.id)).toMatchObject({
      state: 'backorder',
      quantity: 0,
      backorder_quantity: 5,
      is_available: true,
      max_purchasable: 5,
    });
    const row = ok<{ items: { id: string }[] }>(
      await get(
        `/stock?filter=${encodeURIComponent(JSON.stringify({ variant_id: { eq: v.id } }))}`,
      ),
    ).items[0] as { id: string };
    ok(await patch(`/stock/${row.id}`, { allow_backorder: false }));
    expect(await one(v.id)).toMatchObject({ state: 'out_of_stock', is_available: false });
    ok(await patch(`/stock/${row.id}`, { allow_backorder: null }));
    await settings({ backorder_policy: 'disallow', backorder_limit_default: null });
  });

  it('only counts the warehouses of the zones that cover the destination (AC-F10-20)', async () => {
    const pl = await warehouse();
    const de = await warehouse();
    await assign(pl, de);
    const v = await variant();
    await setStock(v.id, pl.id, 3);
    await setStock(v.id, de.id, 7);
    zones.byCountry.set('DE', {
      zoneIds: ['shz_germany'],
      warehouses: [decodePublicId('wh', de.id) as string],
    });
    zones.byCountry.set('PL', {
      zoneIds: ['shz_poland'],
      warehouses: [decodePublicId('wh', pl.id) as string],
    });
    const all = await one(v.id);
    const german = await one(v.id, { destination: { country: 'DE' } });
    const polish = await one(v.id, { destination: { country: 'PL' } });
    expect(all.quantity).toBeGreaterThanOrEqual(10);
    expect(german.quantity).toBe(7);
    expect(polish.quantity).toBe(3);
    const nowhere = await one(v.id, { destination: { country: 'FR' } });
    expect(nowhere).toMatchObject({ state: 'out_of_stock', quantity: 0, is_available: false });
    // The channel scope ignores the destination.
    await settings({ availability_scope: 'channel' });
    expect((await one(v.id, { destination: { country: 'FR' } })).quantity).toBe(all.quantity);
    await settings({ availability_scope: 'channel_and_destination' });
    zones.byCountry.clear();
  });

  it('derives a bundle from its components through the F11 contract (AC-F10-19)', async () => {
    const a = await warehouse();
    await assign(a);
    const bundleType = ok<{ id: string }>(
      await post('/product-type', { name: uniqueName('Bundle'), kind: 'bundle' }),
      201,
    ).id;
    const made = ok<{ variants: { id: string }[] }>(
      await post('/product', {
        product_type: bundleType,
        name: uniqueName('Kit'),
        primary_category: encodePublicId('cat', randomUUID()),
        variants: [{ sku: `KIT-${randomUUID().slice(0, 6)}` }],
      }),
      201,
    );
    const kit = made.variants[0] as { id: string };
    const x = await variant();
    const y = await variant();
    await setStock(x.id, a.id, 5);
    await setStock(y.id, a.id, 10);
    bundles.parts.set(decodePublicId('var', kit.id) as string, [
      { variantId: decodePublicId('var', x.id) as string, quantity: 2 },
      { variantId: decodePublicId('var', y.id) as string, quantity: 1 },
    ]);
    const result = await one(kit.id);
    expect(result).toMatchObject({ quantity: 2, is_available: true, max_purchasable: 2 });
    const explained = ok<{ kind: string; components: { quantity: number; units: number }[] }>(
      await post('/inventory/explain-availability', { variant_id: kit.id, channel_id: channel.id }),
    );
    expect(explained.kind).toBe('bundle');
    expect(explained.components.map((c) => [c.quantity, c.units])).toEqual([
      [2, 2],
      [1, 10],
    ]);
    bundles.parts.clear();
  });

  it('limits a preorder by its thresholds (AC-F10-16)', async () => {
    const a = await warehouse();
    await assign(a);
    const v = await variant();
    const id = decodePublicId('var', v.id) as string;
    await sql_(
      sql`update product_variant set is_preorder = true, preorder_global_threshold = 10 where id = ${id}`,
    );
    commitments.used.set(id, { channel: 0, global: 4 });
    expect(await one(v.id)).toMatchObject({ state: 'preorder', quantity: 6, max_purchasable: 6 });
    commitments.used.set(id, { channel: 0, global: 10 });
    expect(await one(v.id)).toMatchObject({ state: 'out_of_stock', is_available: false });
    await sql_(sql`update product_variant set preorder_global_threshold = null where id = ${id}`);
    expect(await one(v.id)).toMatchObject({
      state: 'preorder',
      quantity: null,
      max_purchasable: null,
    });
    await sql_(
      sql`update product_variant set preorder_end_at = now() - interval '1 hour' where id = ${id}`,
    );
    expect((await one(v.id)).state).not.toBe('preorder');
    commitments.used.clear();
  });

  it('counts private warehouses for availability and click and collect only from the pickup point (AC-F10-36)', async () => {
    const hidden = await warehouse({ is_private: true });
    const pickup = await warehouse({ click_and_collect_option: 'local_stock' });
    await assign(hidden, pickup);
    const v = await variant();
    await setStock(v.id, hidden.id, 4);
    await setStock(v.id, pickup.id, 1);
    const result = await one(v.id);
    expect(result.quantity).toBe(5);
    expect(result.is_available).toBe(true);
    expect(result.click_and_collect_quantity).toBe(1);
    const atPickup = await one(v.id, { pickup_warehouse_id: pickup.id });
    expect(atPickup.quantity).toBe(1);
    const invalid = await post('/inventory/availability', {
      variant_ids: [v.id],
      channel_id: channel.id,
      pickup_warehouse_id: hidden.id,
    });
    expect(invalid.status).toBe(422);
    expect(errorOf(invalid)?.field).toBe('pickup_warehouse_id');
    // The shopper's view never carries a warehouse.
    const described = await app.inEnvironment(() =>
      new EngineStockAvailability({ zones, bundles, commitments }).describe(
        [decodePublicId('var', v.id) as string],
        channel.uuid,
        'PL',
      ),
    );
    expect(Object.keys(described.get(decodePublicId('var', v.id) as string) ?? {})).not.toContain(
      'warehouses',
    );
  });

  it('needs inventory:read and a known channel', async () => {
    const v = await variant();
    const denied = await app.call(
      await app.seedKey(['products:read']),
      'POST',
      '/inventory/availability',
      { variant_ids: [v.id], channel_id: channel.id },
    );
    expect(denied.status).toBe(403);
    const missing = await app.call(reader, 'POST', '/inventory/availability', {
      variant_ids: [v.id],
      channel_id: encodePublicId('chn', randomUUID()),
    });
    expect(missing.status).toBe(404);
  });
});

describe('storefront availability and display modes (§8.18, AC-F10-35)', () => {
  it('shows exact quantity, a low-stock hint or only in/out per channel mode', async () => {
    const a = await warehouse();
    await assign(a);
    const v = await variant();
    const id = decodePublicId('var', v.id) as string;
    const describe_ = () =>
      app.inEnvironment(async () => {
        const map = await new EngineStockAvailability({ zones, bundles, commitments }).describe(
          [id],
          channel.uuid,
          undefined,
        );
        return map.get(id);
      });
    await settings({ stock_display_mode: 'low_stock_hint', low_stock_threshold_default: 5 });
    await setStock(v.id, a.id, 12);
    expect(await describe_()).toMatchObject({
      quantity_available: null,
      stock_status: 'in_stock',
      is_low_stock: false,
    });
    await setStock(v.id, a.id, 3);
    expect(await describe_()).toMatchObject({
      quantity_available: 3,
      stock_status: 'low_stock',
      is_low_stock: true,
    });
    await settings({ stock_display_mode: 'exact' });
    expect(await describe_()).toMatchObject({
      quantity_available: 3,
      max_quantity_per_checkout: 3,
    });
    await settings({ stock_display_mode: 'in_out_only' });
    expect(await describe_()).toMatchObject({
      quantity_available: null,
      stock_status: 'in_stock',
      is_low_stock: false,
    });
    await setStock(v.id, a.id, 0);
    expect(await describe_()).toMatchObject({ stock_status: 'out_of_stock', is_available: false });
  });
});

describe('recompute queue and variant_channel_availability (§8.12)', () => {
  const stored = async (variantId: string) => {
    const found = await sql_(
      sql`select * from variant_channel_availability
        where variant_id = ${decodePublicId('var', variantId)} and channel_id = ${channel.uuid}`,
    );
    return found.rows[0] as
      | {
          state: string;
          published_state: string;
          pending_state_since: Date | null;
          quantity_sellable: number;
          low_stock_threshold: number;
        }
      | undefined;
  };

  it('queues a change of stock once and keeps the materialized row current', async () => {
    const a = await warehouse();
    await assign(a);
    await drain();
    const v = await variant();
    await setStock(v.id, a.id, 9);
    await setStock(v.id, a.id, 10);
    const queued = await sql_(
      sql`select count(*)::int as n from availability_recompute where variant_id = ${decodePublicId('var', v.id)}`,
    );
    expect((queued.rows[0] as { n: number }).n).toBe(1);
    await drain();
    expect(await stored(v.id)).toMatchObject({
      state: 'in_stock',
      published_state: 'in_stock',
      quantity_sellable: 10,
      pending_state_since: null,
    });
    const after = await sql_(
      sql`select count(*)::int as n from availability_recompute where variant_id = ${decodePublicId('var', v.id)}`,
    );
    expect((after.rows[0] as { n: number }).n).toBe(0);
  });

  it('marks a purchasable-to-out-of-stock change pending until the debounce passes', async () => {
    const a = await warehouse();
    await assign(a);
    const v = await variant();
    await setStock(v.id, a.id, 10);
    await drain();
    await setStock(v.id, a.id, 0);
    await drain();
    const gone = await stored(v.id);
    expect(gone).toMatchObject({ state: 'out_of_stock', published_state: 'in_stock' });
    expect(gone?.pending_state_since).not.toBeNull();
    // It flaps back: nothing is published and the pending mark clears.
    await setStock(v.id, a.id, 10);
    await drain();
    expect(await stored(v.id)).toMatchObject({
      state: 'in_stock',
      published_state: 'in_stock',
      pending_state_since: null,
    });
    // Entering low stock from in stock is a candidate for variant.low_stock (F10.11).
    await setStock(v.id, a.id, 4);
    await drain();
    const low = await stored(v.id);
    expect(low).toMatchObject({ state: 'low_stock', published_state: 'in_stock' });
    expect(low?.pending_state_since).not.toBeNull();
  });

  it('recomputes a channel when its settings change, and drops the row of a deleted variant', async () => {
    const a = await warehouse();
    await assign(a);
    const v = await variant();
    await setStock(v.id, a.id, 8);
    await drain();
    expect((await stored(v.id))?.state).toBe('in_stock');
    await settings({ low_stock_threshold_default: 50 });
    await drain();
    expect(await stored(v.id)).toMatchObject({ state: 'low_stock', low_stock_threshold: 50 });
    await settings({ low_stock_threshold_default: 5 });
    await sql_(
      sql`update product_variant set deleted_at = now() where id = ${decodePublicId('var', v.id)}`,
    );
    await sql_(
      sql`insert into availability_recompute (environment_id, variant_id, channel_id)
        values (${app.env.id}, ${decodePublicId('var', v.id)}, ${channel.uuid})
        on conflict do nothing`,
    );
    await drain();
    expect(await stored(v.id)).toBeUndefined();
  });
});

describe('inventory.explain_availability', () => {
  it('shows every channel warehouse, why one is left out and the numbers behind the answer', async () => {
    const live = await warehouse();
    const dark = await warehouse({ is_shipping_enabled: false });
    await assign(live, dark);
    const v = await variant();
    await setStock(v.id, live.id, 6);
    await setStock(v.id, dark.id, 9);
    const explained = ok<{
      kind: string;
      purpose: string;
      warehouses: {
        warehouse_id: string;
        considered: boolean;
        excluded_reason: string | null;
        stock: { sellable: number; quantity_on_hand: number } | null;
      }[];
      threshold: { value: number; source: string };
      steps: { code: string }[];
      result: Availability;
    }>(
      await post(
        '/inventory/explain-availability',
        { variant_id: v.id, channel_id: channel.id },
        reader,
      ),
    );
    expect(explained.kind).toBe('stock');
    const dim = explained.warehouses.find((w) => w.warehouse_id === dark.id);
    expect(dim).toMatchObject({ considered: false, excluded_reason: 'shipping_disabled' });
    expect(dim?.stock?.quantity_on_hand).toBe(9);
    const lit = explained.warehouses.find((w) => w.warehouse_id === live.id);
    expect(lit).toMatchObject({ considered: true, excluded_reason: null });
    expect(explained.result.quantity).toBe(6);
    expect(explained.threshold).toEqual({ value: 5, source: 'channel_default' });
    expect(explained.steps.map((s) => s.code)).toEqual(
      expect.arrayContaining(['tracking', 'warehouses', 'sellable', 'state']),
    );
  });
});

describe('defaults', () => {
  it('has no zone data, bundles or commitments until the owning slices land', async () => {
    expect(await new AllChannelWarehouses().zonesCovering()).toBeNull();
    expect((await new NoBundles().components()).size).toBe(0);
    expect((await new NoCommitments().rowSummary()).reservations.count).toBe(0);
  });
});
