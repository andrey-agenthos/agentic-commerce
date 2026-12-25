import { decodePublicId, encodePublicId } from '@commerce/contracts';
import { db, eq, newId, schema, sql } from '@commerce/db';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { DbEnvironmentLocales } from '../src/channels/db-ports.js';
import type { ActionResponse, PaymentAppExtensions } from '../src/payments/ports.js';
import { provisionStoreSettings } from '../src/store-settings/provisioning.js';
import { startCatalogApp, uniqueName, type CatalogApp, type Json } from './support/catalog-app.js';

/**
 * F18.10 order edits (§8.7, §9.4): staged changes previewed with the draft pricing, committed
 * with stock and the balance settled — collected (AC-F18-29) or refunded (AC-F18-30) — the edit
 * window (AC-F18-31) and the version check (AC-F18-32).
 */

type Result = { status: number; body: Json };
type Totals = { subtotal: string; discount: string; shipping: string; tax: string; total: string };
type Preview = {
  lines: { order_line_id: string; change: string; quantity_after: number }[];
  totals_before: Totals;
  totals_after: Totals;
  stock_problems: { code: string }[];
  balance: string;
  suggested_balance_action: { type: string; mode: string | null; amount: string };
};
type Edit = { id: string; status: string; operations: Json[]; preview: Preview | null };
type Order = Json & {
  id: string;
  version: number;
  status: string;
  available_actions: string[];
  lines: { id: string; quantity: number; quantity_cancelled: number }[];
  totals: { total: { gross: string } };
  payment: Json;
};

const ADDRESS = {
  first_name: 'Anna',
  last_name: 'Nowak',
  street_address_1: 'Marszałkowska 1',
  city: 'Warszawa',
  postal_code: '00-950',
  country: 'PL',
};

let app: CatalogApp;
let writer: string;
let staff: string;
let editor: string;
let pl: { uuid: string; id: string };
let productType: string;
let warehouseId: string;
let methodId: string;
let gateway: string;
let now = new Date();
let sequence = 0;

const ago = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString();
// eslint-disable-next-line @typescript-eslint/no-unnecessary-type-parameters -- the caller names the body shape
const ok = <T = Order>(result: Result, status = 200): T => {
  expect(result.status, JSON.stringify(result.body)).toBe(status);
  return result.body as unknown as T;
};
const code = (result: Result) =>
  (result.body['errors'] as { code: string; details?: Json }[] | undefined)?.[0];
const post = (url: string, body: Json = {}, key = staff) => app.call(key, 'POST', url, body);

const extensions: PaymentAppExtensions = {
  gatewayInitializeSession: () => Promise.reject(new Error('unused')),
  transactionInitializeSession: () => Promise.reject(new Error('unused')),
  transactionProcessSession: () => Promise.reject(new Error('unused')),
  transactionActionRequested: (_gateway, action) => {
    const result = `${action.toUpperCase()}_SUCCESS` as NonNullable<ActionResponse>['result'];
    return Promise.resolve({ result, psp_reference: `PSP-${newId()}` });
  },
};

async function variant(price: string, stock = 10): Promise<string> {
  const made = await app.call(writer, 'POST', '/product', {
    product_type: productType,
    name: uniqueName('Shoe'),
    status: 'active',
    channel_listings: [
      {
        channel: pl.id,
        is_published: true,
        // A day back: AC-F18-31 places its order two hours in the past.
        published_at: ago(24 * 60),
        available_for_purchase_at: ago(24 * 60),
      },
    ],
    variants: [
      {
        sku: `EDT-${String((sequence += 1))}-${String(Date.now())}`,
        channel_listings: [{ channel: pl.id, price }],
      },
    ],
  });
  expect(made.status, JSON.stringify(made.body)).toBe(201);
  const id = (made.body['variants'] as { id: string }[])[0]?.id as string;
  ok(
    await app.call(writer, 'POST', '/inventory/adjust', {
      items: [
        {
          variant_id: id,
          warehouse_id: warehouseId,
          set_quantity: stock,
          reason_code: 'count_correction',
        },
      ],
    }),
  );
  return id;
}

/** A placed order (through a completed draft) with the given lines and the 15.00 courier. */
async function placeOrder(
  lines: { variant_id: string; quantity: number }[],
  extra: Json = {},
): Promise<Order> {
  const draft = ok<{ id: string }>(
    await post('/draft-order', {
      channel_id: pl.id,
      customer_email: 'anna@example.com',
      billing_address: ADDRESS,
      shipping_address: ADDRESS,
      lines,
      delivery: { option_id: methodId },
      ...extra,
    }),
    201,
  );
  return ok(await post(`/draft-order/${draft.id}/complete`, {}));
}

async function charge(orderId: string, amount: string): Promise<void> {
  ok(
    await post('/transaction', {
      order_id: orderId,
      gateway_id: gateway,
      method_type: 'card',
      events: [{ type: 'charge_success', amount }],
    }),
    201,
  );
}

const orderRow = (ref: string) =>
  app.inEnvironment(async () => {
    const [row] = await db
      .select()
      .from(schema.salesOrder)
      .where(eq(schema.salesOrder.id, decodePublicId('ord', ref) ?? ''));
    return row as schema.SalesOrderRow;
  });
const eventsFor = async (type: string, ref: string) =>
  (await app.eventsOf(type)).filter((event) => event.subject_id === decodePublicId('ord', ref));
const allocations = async (orderRef: string) =>
  (
    await app.inEnvironment(() =>
      db.execute<{ allocated_delta: number }>(sql`
        select allocated_delta from stock_movement
        where order_id = ${decodePublicId('ord', orderRef)}::uuid and reason in ('allocation', 'allocation_release')
        order by occurred_at, allocated_delta desc`),
    )
  ).rows.map((row) => row.allocated_delta);

beforeAll(async () => {
  app = await startCatalogApp({
    slug: 'order-edits',
    orders: { now: () => now },
    payments: { extensions, retryDelaysMs: [0, 0] },
    products: {
      settings: {
        read: () =>
          Promise.resolve({
            skuRequired: false,
            trackInventoryDefault: true,
            weightUnit: 'kg',
            requireCategoryOnPublish: false,
            omnibusMode: 'off',
          }),
      },
    },
  });
  await app.inEnvironment(() =>
    provisionStoreSettings(
      { storeName: 'Olymp', timezone: 'Europe/Warsaw', regionCode: 'eu-central' },
      new DbEnvironmentLocales(),
    ),
  );
  pl = await app.seedChannel('PL', 'PLN');
  await app.inEnvironment(async () => {
    await db.update(schema.channel).set({ status: 'active' }).where(eq(schema.channel.id, pl.uuid));
    await db
      .insert(schema.channelCountry)
      .values({ environment_id: app.env.id, channel_id: pl.uuid, country_code: 'PL' });
  });
  writer = await app.seedKey([
    'products:read',
    'products:write',
    'products:publish',
    'product_types:read',
    'product_types:write',
    'taxes:read',
    'taxes:write',
    'shipping:read',
    'shipping:write',
    'channels:read',
    'channels:write',
    'warehouses:read',
    'warehouses:write',
    'inventory:read',
    'inventory:write',
    'inventory:adjust',
    'orders:settings',
  ]);
  staff = await app.seedKey([
    'draft_orders:read',
    'draft_orders:write',
    'draft_orders:complete',
    'draft_orders:override_price',
    'discounts:apply_manual',
    'orders:read',
    'orders:write',
    'orders:edit',
    'orders:edit_override',
    'orders:refund',
    'payments:read',
    'payments:write',
    'payments:refund',
    'inventory:adjust',
  ]);
  editor = await app.seedKey(['orders:read', 'orders:edit']);
  ok(await app.call(writer, 'POST', '/tax-rate/prefill-eu', { overwrite: true }));
  productType = ok<{ id: string }>(
    await app.call(writer, 'POST', '/product-type', {
      name: uniqueName('Shoes'),
      has_variants: true,
    }),
    201,
  ).id;
  warehouseId = ok<{ id: string }>(
    await app.call(writer, 'POST', '/warehouse', {
      name: uniqueName('Warsaw'),
      address: {
        street_address_1: 'Prosta 1',
        city: 'Warszawa',
        postal_code: '00-850',
        country: 'PL',
      },
    }),
    201,
  ).id;
  ok(
    await app.call(writer, 'POST', '/channel-warehouse/assign', {
      channel_id: pl.id,
      warehouse_ids: [warehouseId],
    }),
  );
  const zone = ok<{ id: string }>(
    await app.call(writer, 'POST', '/shipping-zone', {
      name: uniqueName('Poland'),
      countries: [{ country: 'PL' }],
      channel_ids: [pl.id],
      warehouse_ids: [warehouseId],
    }),
    201,
  );
  methodId = ok<{ id: string }>(
    await app.call(writer, 'POST', '/shipping-method', {
      shipping_zone_id: zone.id,
      name: uniqueName('Courier'),
      rate_type: 'flat',
      channel_listings: [{ channel_id: pl.id, price: '15.00' }],
    }),
    201,
  ).id;
  const gatewayId = newId();
  await app.inEnvironment(() =>
    db.insert(schema.paymentGatewayConfig).values({
      id: gatewayId,
      environment_id: app.env.id,
      name: 'Edit PSP',
      kind: 'app',
      provider_key: 'app:psp',
      app_id: newId(),
      app_gateway_id: 'psp.gateway',
      mode: 'live',
      supported_method_types: ['card'],
      capabilities: { authorize: true, charge: true, refund: true, void: true },
    }),
  );
  gateway = encodePublicId('pgc', gatewayId);
}, 240_000);
afterAll(() => app.stop());

describe('F18.10 order edits', () => {
  it('AC-F18-29: an added 49.00 line on a paid order leaves 49.00 due and reports the lines', async () => {
    const shoe = await variant('100.00');
    const sock = await variant('49.00');
    const order = await placeOrder([{ variant_id: shoe, quantity: 1 }]);
    expect(order.available_actions).toContain('edit');
    await charge(order.id, '115.00');
    expect((await orderRow(order.id)).charge_status).toBe('full');

    const edit = ok<Edit>(await post(`/order/${order.id}/edit`, { reason: 'Customer called' }));
    expect(edit.status).toBe('open');
    const staged = ok<Edit>(
      await post(`/order-edit/${edit.id}/stage`, {
        operations: [{ op: 'add_line', variant_id: sock, quantity: 1 }],
      }),
    );
    const preview = staged.preview as Preview;
    expect(preview.totals_before.total).toBe('115.0000');
    expect(preview.totals_after.total).toBe('164.0000');
    expect(preview.balance).toBe('49.0000');
    expect(preview.suggested_balance_action).toEqual({
      type: 'collect',
      mode: 'payment_link',
      amount: '49.0000',
    });
    expect(preview.lines.map((line) => line.change)).toEqual(['unchanged', 'added']);
    // Nothing changes before the commit.
    expect((await orderRow(order.id)).total_gross_amount).toBe('115.0000');

    const committed = ok<Order & { edit_id: string; refund_id: string | null }>(
      await post(`/order-edit/${edit.id}/commit`, {}),
    );
    expect(committed.edit_id).toBe(edit.id);
    expect(committed.refund_id).toBeNull();
    expect(committed.lines).toHaveLength(2);
    const row = await orderRow(order.id);
    expect(row.total_gross_amount).toBe('164.0000');
    expect(row.amount_due).toBe('49.0000');
    expect(row.charge_status).toBe('partial');
    expect(row.edit_count).toBe(1);
    expect(row.payment_due_at).not.toBeNull();
    expect(await allocations(order.id)).toEqual([1, 1]);

    const updated = (await eventsFor('order.updated', order.id)).find(
      (event) => event.changes?.['lines'] !== undefined,
    );
    const [before, after] = (updated?.changes as { lines: [Json[], Json[]] }).lines;
    expect(before).toHaveLength(1);
    expect(after).toHaveLength(2);
    const edited = await eventsFor('order.edited', order.id);
    expect(edited).toHaveLength(1);
    expect((edited[0]?.data as { balance: string }).balance).toBe('49.0000');
    const again = await post(`/order-edit/${edit.id}/stage`, { operations: [] });
    expect(code(again)?.code).toBe('EDIT_EXPIRED');
  });

  it('AC-F18-30: removing a 30.00 line grants a refund of it for review (grant_only)', async () => {
    const shoe = await variant('70.00');
    const cap = await variant('30.00');
    const order = await placeOrder([
      { variant_id: shoe, quantity: 1 },
      { variant_id: cap, quantity: 1 },
    ]);
    await charge(order.id, '115.00');
    const capLine = order.lines[1]?.id as string;
    const edit = ok<Edit>(await post(`/order/${order.id}/edit`));
    expect(edit.preview?.totals_after.total).toBe('115.0000');
    const staged = ok<Edit>(
      await post(`/order-edit/${edit.id}/stage`, {
        operations: [{ op: 'remove_line', order_line_id: capLine }],
      }),
    );
    expect(staged.preview?.balance).toBe('-30.0000');
    expect(staged.preview?.suggested_balance_action).toEqual({
      type: 'refund',
      mode: 'grant_only',
      amount: '30.0000',
    });
    const committed = ok<Order & { refund_id: string }>(
      await post(`/order-edit/${edit.id}/commit`, {}),
    );
    const refund = ok<Order & { refunds: Json[] }>(
      await app.call(staff, 'GET', `/order/${order.id}`),
    ).refunds.find((entry) => entry['id'] === committed.refund_id);
    expect(refund).toMatchObject({ status: 'granted', amount: '30.00', reason_code: 'order_edit' });
    const line = committed.lines.find((entry) => entry.id === capLine);
    expect(line).toMatchObject({ quantity: 1, quantity_cancelled: 1 });
    const row = await orderRow(order.id);
    expect(row.total_gross_amount).toBe('85.0000');
    expect(row.charge_status).toBe('overcharged');
    expect(await allocations(order.id)).toEqual([1, 1, -1]);
  });

  it('refunds the difference at once with auto_refund; the order is paid in full again', async () => {
    const shoe = await variant('70.00');
    const order = await placeOrder([{ variant_id: shoe, quantity: 2 }]);
    await charge(order.id, '155.00');
    const edit = ok<Edit>(await post(`/order/${order.id}/edit`));
    ok<Edit>(
      await post(`/order-edit/${edit.id}/stage`, {
        operations: [{ op: 'update_quantity', order_line_id: order.lines[0]?.id, quantity: 1 }],
      }),
    );
    const denied = await post(`/order-edit/${edit.id}/commit`, {
      balance_action: { type: 'collect', mode: 'manual' },
    });
    expect(denied.status).toBe(422);
    const committed = ok<Order & { refund_id: string }>(
      await post(`/order-edit/${edit.id}/commit`, {
        balance_action: { type: 'refund', mode: 'auto_refund' },
      }),
    );
    const refund = ok<Order & { refunds: Json[] }>(
      await app.call(staff, 'GET', `/order/${order.id}`),
    ).refunds.find((entry) => entry['id'] === committed.refund_id);
    expect(refund).toMatchObject({ status: 'succeeded', amount: '70.00' });
    const row = await orderRow(order.id);
    expect(row.total_gross_amount).toBe('85.0000');
    expect(row.charge_status).toBe('full');
    expect(row.amount_due).toBe('0.0000');
  });

  it('AC-F18-31: past the edit window only orders:edit_override may begin an edit', async () => {
    const shoe = await variant('20.00');
    now = new Date(Date.now() - 2 * 3_600_000);
    const order = await placeOrder([{ variant_id: shoe, quantity: 1 }]);
    now = new Date();
    ok(
      await app.call(writer, 'PATCH', `/channel/${pl.id}/order-settings`, {
        edit_window_minutes: 60,
      }),
    );
    try {
      const refused = await post(`/order/${order.id}/edit`, {}, editor);
      expect(refused.status).toBe(409);
      expect(code(refused)).toMatchObject({
        code: 'EDIT_NOT_ALLOWED',
        details: { reason: 'window' },
      });
      ok<Edit>(await post(`/order/${order.id}/edit`));
    } finally {
      const settings = ok<{ version: number }>(
        await app.call(writer, 'GET', `/channel/${pl.id}/order-settings`),
      );
      ok(
        await app.call(writer, 'PATCH', `/channel/${pl.id}/order-settings`, {
          edit_window_minutes: null,
          expected_version: settings.version,
        }),
      );
    }
  });

  it('AC-F18-32: a commit after the order changed is a CONFLICT', async () => {
    const shoe = await variant('20.00');
    const order = await placeOrder([{ variant_id: shoe, quantity: 1 }]);
    const edit = ok<Edit>(await post(`/order/${order.id}/edit`));
    ok<Edit>(
      await post(`/order-edit/${edit.id}/stage`, {
        operations: [{ op: 'update_quantity', order_line_id: order.lines[0]?.id, quantity: 2 }],
      }),
    );
    ok(await post(`/order/${order.id}/place-hold`, { reason: 'manual' }));
    const conflict = await post(`/order-edit/${edit.id}/commit`, {});
    expect(conflict.status).toBe(409);
    expect(code(conflict)?.code).toBe('CONFLICT');
  });

  it('one open edit per order; staged operations are checked; discard closes it', async () => {
    const shoe = await variant('25.00');
    const order = await placeOrder([{ variant_id: shoe, quantity: 1 }]);
    const edit = ok<Edit>(await post(`/order/${order.id}/edit`));
    const second = await post(`/order/${order.id}/edit`);
    expect(code(second)).toMatchObject({
      code: 'EDIT_SESSION_EXISTS',
      details: { edit_id: edit.id },
    });
    const unknown = await post(`/order-edit/${edit.id}/stage`, {
      operations: [{ op: 'remove_line', order_line_id: encodePublicId('orl', newId()) }],
    });
    expect(code(unknown)).toMatchObject({
      code: 'INVALID_EDIT_OPERATION',
      details: { index: 0, code: 'LINE_NOT_FOUND' },
    });
    const override = await post(
      `/order-edit/${edit.id}/stage`,
      {
        operations: [
          {
            op: 'override_price',
            order_line_id: order.lines[0]?.id,
            unit_price: '10.00',
            reason: 'Price match',
          },
        ],
      },
      editor,
    );
    expect(override.status).toBe(403);
    const discarded = ok<Edit>(await post(`/order-edit/${edit.id}/discard`));
    expect(discarded.status).toBe('discarded');
    ok<Edit>(await post(`/order/${order.id}/edit`));
  });

  it('rescales a percentage order discount to the new subtotal and keeps line prices', async () => {
    const shoe = await variant('100.00');
    const order = await placeOrder([{ variant_id: shoe, quantity: 1 }], {
      manual_discounts: [
        { scope: 'order', value_type: 'percentage', value: '10', reason: 'Loyalty' },
      ],
    });
    expect(order.totals.total.gross).toBe('105.00');
    const edit = ok<Edit>(await post(`/order/${order.id}/edit`));
    const staged = ok<Edit>(
      await post(`/order-edit/${edit.id}/stage`, {
        operations: [{ op: 'update_quantity', order_line_id: order.lines[0]?.id, quantity: 2 }],
      }),
    );
    // 2 × 100 − 10 % + 15 shipping.
    expect(staged.preview?.totals_after.total).toBe('195.0000');
    const committed = ok(await post(`/order-edit/${edit.id}/commit`, {}));
    expect(committed.totals.total.gross).toBe('195.00');
    const discount = (committed['discounts'] as { scope: string; amount: string }[]).find(
      (entry) => entry.scope === 'order',
    );
    expect(discount?.amount).toBe('20.00');
  });

  it('changes the delivery to collection at a store, which then holds the stock', async () => {
    const store = ok<{ id: string }>(
      await app.call(writer, 'POST', '/warehouse', {
        name: uniqueName('Store'),
        address: {
          street_address_1: 'Prosta 2',
          city: 'Warszawa',
          postal_code: '00-850',
          country: 'PL',
        },
        opening_hours: { regular: { mon: [{ open: '08:00', close: '20:00' }] } },
        click_and_collect_option: 'local_stock',
      }),
      201,
    ).id;
    ok(
      await app.call(writer, 'POST', '/channel-warehouse/assign', {
        channel_id: pl.id,
        warehouse_ids: [store],
      }),
    );
    const shoe = await variant('100.00');
    ok(
      await app.call(writer, 'POST', '/inventory/adjust', {
        items: [
          {
            variant_id: shoe,
            warehouse_id: store,
            set_quantity: 5,
            reason_code: 'count_correction',
          },
        ],
      }),
    );
    const order = await placeOrder([{ variant_id: shoe, quantity: 1 }]);
    const edit = ok<Edit>(await post(`/order/${order.id}/edit`));
    const { options } = ok<{ options: { id: string; type: string }[] }>(
      await post(`/order-edit/${edit.id}/delivery-options`),
    );
    expect(options.map((option) => option.id)).toEqual(expect.arrayContaining([methodId, store]));

    const staged = ok<Edit>(
      await post(`/order-edit/${edit.id}/stage`, {
        operations: [
          { op: 'set_delivery', option_id: store },
          { op: 'add_line', variant_id: shoe, quantity: 1 },
        ],
      }),
    );
    // The courier's 15.00 goes, a second pair comes.
    expect(staged.preview?.balance).toBe('85.0000');
    const saved = ok(await post(`/order-edit/${edit.id}/commit`));
    expect(saved.totals.total.gross).toBe('200.00');
    const row = await orderRow(order.id);
    expect(row).toMatchObject({
      delivery_type: 'collection_point',
      collection_point_warehouse_id: decodePublicId('wh', store),
    });
    const added = await app.inEnvironment(() =>
      db.execute<{ warehouse_id: string }>(sql`
        select warehouse_id from stock_movement
        where order_id = ${row.id}::uuid and reason = 'allocation'
        order by occurred_at desc limit 1`),
    );
    expect(added.rows[0]?.warehouse_id).toBe(decodePublicId('wh', store));

    // A later edit keeps the collection point as it is.
    const again = ok<Edit>(await post(`/order/${order.id}/edit`));
    expect(again.preview?.balance).toBe('0.0000');
  });

  it('takes a staff price for the delivery, with a reason', async () => {
    const shoe = await variant('100.00');
    const order = await placeOrder([{ variant_id: shoe, quantity: 1 }]);
    const edit = ok<Edit>(await post(`/order/${order.id}/edit`));
    const stage = (operation: Json) =>
      post(`/order-edit/${edit.id}/stage`, {
        operations: [
          { op: 'set_delivery', option_id: methodId, price_override: '4', ...operation },
        ],
        replace: true,
      });
    expect(code(await stage({}))?.details).toMatchObject({ code: 'REASON_REQUIRED' });
    expect(ok<Edit>(await stage({ reason: 'Regular' })).preview?.balance).toBe('-11.0000');
    ok(await post(`/order-edit/${edit.id}/commit`));
    expect(await orderRow(order.id)).toMatchObject({
      shipping_gross_amount: '4.0000',
      delivery_snapshot: { price_overridden: true, price_override_reason: 'Regular' },
    });
  });

  it('a pickup-point delivery needs its point', async () => {
    const zone = ok<{ id: string }>(
      await app.call(writer, 'GET', `/shipping-method/${methodId}`),
    ) as unknown as { shipping_zone_id: string };
    const locker = ok<{ id: string }>(
      await app.call(writer, 'POST', '/shipping-method', {
        shipping_zone_id: zone.shipping_zone_id,
        name: uniqueName('Locker'),
        rate_type: 'flat',
        fulfillment_type: 'pickup_point',
        pickup_point_provider: 'inpost',
        pickup_point_types: ['locker'],
        channel_listings: [{ channel_id: pl.id, price: '9.00' }],
      }),
      201,
    ).id;
    await app.inEnvironment(() =>
      db.insert(schema.pickupPoint).values({
        environment_id: app.env.id,
        provider: 'inpost',
        external_id: 'WAW1',
        name: 'WAW1',
        type: 'locker',
        address: { city: 'Warszawa', postal_code: '00-950', country: 'PL' },
        latitude: '52.229700',
        longitude: '21.012200',
        is_24_7: true,
      }),
    );
    const shoe = await variant('100.00');
    const order = await placeOrder([{ variant_id: shoe, quantity: 1 }]);
    const edit = ok<Edit>(await post(`/order/${order.id}/edit`));
    const stage = (operation: Json) =>
      post(`/order-edit/${edit.id}/stage`, {
        operations: [{ op: 'set_delivery', option_id: locker, ...operation }],
        replace: true,
      });
    expect(code(await stage({}))?.details).toMatchObject({
      code: 'DELIVERY_OPTION_REQUIRED',
      reason: 'PICKUP_POINT_REQUIRED',
    });
    ok(await stage({ pickup_point_id: 'inpost:WAW1' }));
    ok(await post(`/order-edit/${edit.id}/commit`));
    expect(await orderRow(order.id)).toMatchObject({
      delivery_type: 'pickup_point',
      delivery_snapshot: { pickup_point_external_id: 'WAW1' },
    });
    // The next edit prices the same point again.
    const again = ok<Edit>(await post(`/order/${order.id}/edit`));
    expect(again.preview).not.toBeNull();
  });

  it('draft orders are edited as drafts (NOT_FOUND: order lookups do not see drafts)', async () => {
    const shoe = await variant('10.00');
    const draft = ok<{ id: string }>(
      await post('/draft-order', {
        channel_id: pl.id,
        lines: [{ variant_id: shoe, quantity: 1 }],
      }),
      201,
    );
    const refused = await post(`/order/${draft.id}/edit`);
    expect(code(refused)).toMatchObject({ code: 'NOT_FOUND' });
  });
});
