import { randomUUID } from 'node:crypto';
import { decodePublicId, encodePublicId } from '@commerce/contracts';
import { db, sql } from '@commerce/db';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { availabilityRecomputer } from '../src/inventory/availability-queue.js';
import { resolveInventoryDependencies } from '../src/inventory/ports.js';
import { reconcileEnvironment } from '../src/inventory/reconciliation.js';
import { startCatalogApp, uniqueName, type CatalogApp, type Json } from './support/catalog-app.js';

/**
 * F10.11: debounced availability events (AC-F10-27, AC-F10-28, `variant.low_stock`) and the
 * reconciliation job (AC-F10-38).
 */

let app: CatalogApp;
let admin: string;
let typeId: string;
let sequence = 0;

const post = (url: string, body: Json = {}) => app.call(admin, 'POST', url, body);
const patch = (url: string, body: Json) => app.call(admin, 'PATCH', url, body);
// eslint-disable-next-line @typescript-eslint/no-unnecessary-type-parameters -- the caller names the body shape
const ok = <T>(result: { status: number; body: Json }, status = 200): T => {
  expect(result.status, JSON.stringify(result.body)).toBe(status);
  return result.body as unknown as T;
};
const query = <T extends Record<string, unknown>>(text: ReturnType<typeof sql>) =>
  app.inEnvironment(() => db.execute<T>(text));
const recomputer = availabilityRecomputer(resolveInventoryDependencies({}));
const drain = () => app.inEnvironment(() => recomputer.drainEnvironment());

const warehouse = async () =>
  ok<{ id: string }>(
    await post('/warehouse', {
      name: uniqueName('Events WH'),
      address: {
        street_address_1: 'Kralja Petra I 12',
        city: 'Banja Luka',
        postal_code: '78000',
        country: 'BA',
      },
      opening_hours: { regular: { mon: [{ open: '09:00', close: '17:00' }] } },
    }),
    201,
  );
const variant = async () => {
  const made = await post('/product', {
    product_type: typeId,
    name: uniqueName('Item'),
    primary_category: encodePublicId('cat', randomUUID()),
    variants: [{ sku: `EV-${String((sequence += 1))}-${randomUUID().slice(0, 6)}` }],
  });
  return (ok<{ variants: { id: string }[] }>(made, 201).variants[0] as { id: string }).id;
};
const setStock = async (variantId: string, warehouseId: string, quantity: number) =>
  ok(
    await post('/inventory/adjust', {
      items: [
        {
          variant_id: variantId,
          warehouse_id: warehouseId,
          set_quantity: quantity,
          reason_code: 'count_correction',
        },
      ],
    }),
  );
let channelSeq = 0;
async function channelWith(warehouseId: string, debounce: number) {
  const channel = await app.seedChannel(`EV${String((channelSeq += 1))}`, 'BAM');
  ok(
    await post('/channel-warehouse/assign', {
      channel_id: channel.id,
      warehouse_ids: [warehouseId],
    }),
  );
  ok(
    await patch(`/channel-inventory-settings/${channel.id}`, {
      availability_event_debounce_seconds: debounce,
    }),
  );
  return channel;
}
const eventsFor = async (type: string, variantId: string, channelId: string) =>
  (await app.eventsOf(type)).filter((event) => {
    const data = event.data as { variant_id: string; channel_id: string };
    return data.variant_id === variantId && data.channel_id === channelId;
  });
/** As if the crossing had started `seconds` earlier (on the application clock that stamped it). */
const age = (variantId: string, seconds: number) =>
  query(sql`update variant_channel_availability
    set pending_state_since = pending_state_since - make_interval(secs => ${seconds})
    where variant_id = ${decodePublicId('var', variantId)}::uuid and pending_state_since is not null`);

beforeAll(async () => {
  app = await startCatalogApp({ slug: 'inventory-availability-events' });
  admin = await app.seedKey([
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
  ]);
  typeId = ok<{ id: string }>(
    await post('/product-type', { name: uniqueName('Type'), has_variants: true }),
    201,
  ).id;
}, 240_000);

afterAll(async () => {
  await app.stop();
});

describe('debounced availability events (§8.12)', () => {
  it('publishes nothing when a variant flaps within the debounce (AC-F10-27)', async () => {
    const a = await warehouse();
    const channel = await channelWith(a.id, 300);
    const v = await variant();
    await setStock(v, a.id, 10);
    await drain();
    await setStock(v, a.id, 0);
    await drain();
    await age(v, 120);
    await drain();
    await setStock(v, a.id, 10);
    await drain();
    await age(v, 600);
    await drain();
    expect(await eventsFor('variant.out_of_stock', v, channel.id)).toEqual([]);
    expect(await eventsFor('variant.back_in_stock', v, channel.id)).toEqual([]);
  });

  it('publishes one out-of-stock per channel after the debounce, then back in stock (AC-F10-28)', async () => {
    const a = await warehouse();
    const channel = await channelWith(a.id, 300);
    const other = await channelWith(a.id, 300);
    const v = await variant();
    await setStock(v, a.id, 10);
    await drain();
    await setStock(v, a.id, 0);
    await drain();
    expect(await eventsFor('variant.out_of_stock', v, channel.id)).toEqual([]);
    await age(v, 301);
    await drain();
    await drain();
    const gone = await eventsFor('variant.out_of_stock', v, channel.id);
    expect(gone).toHaveLength(1);
    expect(gone[0]?.data).toMatchObject({
      scope: 'channel',
      previous_state: 'in_stock',
      state: 'out_of_stock',
    });
    expect(gone[0]?.channel_id).toBe(decodePublicId('chn', channel.id));
    expect(await eventsFor('variant.out_of_stock', v, other.id)).toHaveLength(1);

    await setStock(v, a.id, 20);
    await drain();
    await age(v, 301);
    await drain();
    const back = await eventsFor('variant.back_in_stock', v, channel.id);
    expect(back).toHaveLength(1);
    expect(back[0]?.data).toMatchObject({ state: 'in_stock', quantity_sellable: 20 });
  });

  it('publishes at once with debounce 0, and variant.low_stock on entering low stock', async () => {
    const a = await warehouse();
    const channel = await channelWith(a.id, 0);
    const v = await variant();
    await setStock(v, a.id, 10);
    await drain();
    await setStock(v, a.id, 3);
    await drain();
    const low = await eventsFor('variant.low_stock', v, channel.id);
    expect(low).toHaveLength(1);
    expect(low[0]?.data).toMatchObject({ quantity_sellable: 3, threshold: 5 });
    await setStock(v, a.id, 0);
    await drain();
    expect(await eventsFor('variant.out_of_stock', v, channel.id)).toHaveLength(1);
  });
});

describe('reconciliation (§8.19)', () => {
  it('corrects allocated drift with a correction movement and reports it (AC-F10-38)', async () => {
    const a = await warehouse();
    const v = await variant();
    await setStock(v, a.id, 10);
    const stock = await query<{ id: string }>(sql`
      select id from stock where variant_id = ${decodePublicId('var', v)}::uuid`);
    const stockId = (stock.rows[0] as { id: string }).id;
    // Drift as a bug or a manual database change would leave it.
    await query(sql`update stock set quantity_allocated = 4, quantity_reserved = 2,
      quantity_on_hand = 11 where id = ${stockId}::uuid`);
    const result = ok<{
      rows_checked: number;
      drifts: { field: string; cached: number; computed: number }[];
    }>(await post('/inventory/reconcile', { warehouse_id: a.id }));
    expect(result.rows_checked).toBe(1);
    expect(result.drifts).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ field: 'quantity_on_hand', cached: 11, computed: 10 }),
        expect.objectContaining({ field: 'quantity_allocated', cached: 4, computed: 0 }),
        expect.objectContaining({ field: 'quantity_reserved', cached: 2, computed: 0 }),
      ]),
    );
    const row = await query<{ on_hand: number; allocated: number; reserved: number }>(sql`
      select quantity_on_hand as on_hand, quantity_allocated as allocated, quantity_reserved as reserved
      from stock where id = ${stockId}::uuid`);
    expect(row.rows[0]).toEqual({ on_hand: 10, allocated: 0, reserved: 0 });
    const corrections = await query<{ allocated_delta: number; on_hand_after: number }>(sql`
      select allocated_delta, on_hand_after from stock_movement
      where stock_id = ${stockId}::uuid and reason = 'correction'`);
    expect(corrections.rows).toEqual([{ allocated_delta: -4, on_hand_after: 10 }]);
    const drift = (await app.eventsOf('inventory.reconciliation.drift_detected')).filter(
      (event) => (event.data as { stock_id: string }).stock_id === encodePublicId('stk', stockId),
    );
    expect(drift.map((event) => (event.data as { field: string }).field).sort()).toEqual([
      'quantity_allocated',
      'quantity_on_hand',
    ]);
    // A second run finds nothing.
    const again = await app.inEnvironment(() =>
      reconcileEnvironment(
        { requestId: 'req_test', principal: { actor: { type: 'system', id: null } } },
        { full: true },
      ),
    );
    expect(again.drifts.filter((d) => d.stockId === stockId)).toEqual([]);
  });
});
