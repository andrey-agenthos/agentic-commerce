import { decodePublicId } from '@commerce/contracts';
import { db, eq, schema, sql } from '@commerce/db';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { DbEnvironmentLocales } from '../src/channels/db-ports.js';
import { resolveOrderDependencies } from '../src/orders/ports.js';
import { defaultLocale } from '../src/orders/settings.js';
import { unpaidOrders } from '../src/orders/unpaid.js';
import { provisionMedia } from '../src/media/provisioning.js';
import { provisionStoreSettings } from '../src/store-settings/provisioning.js';
import { startCatalogApp, uniqueName, type CatalogApp, type Json } from './support/catalog-app.js';

/**
 * F18.4 draft orders (§8.6, §9.3): prices from the checkout pipeline (F15.15), staff price
 * overrides (AC-F18-25), the completeness check (AC-F18-26), completion into an order with
 * stock allocated and the events (AC-F18-27), vouchers and manual discounts, delivery,
 * deletion and the expiry of BR-F18-26.
 */

type Result = { status: number; body: Json };
type Draft = Json & {
  id: string;
  version: number;
  status: string;
  lines: (Json & { id: string; unit_price: Json })[];
  totals: { subtotal: { gross: string }; total: { gross: string } };
  draft: Json & {
    missing: string[];
    warnings: { code: string }[];
    voucher_codes: { code: string; status: string }[];
    tax_status: string;
    expires_at: string | null;
  };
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
let clerk: string;
let pl: { uuid: string; id: string };
let productType: string;
let warehouseId: string;
let methodId: string;
let zoneId: string;
const now = new Date();
let sequence = 0;

const ago = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString();

// eslint-disable-next-line @typescript-eslint/no-unnecessary-type-parameters -- the caller names the body shape
const ok = <T = Draft>(result: Result, status = 200): T => {
  expect(result.status, JSON.stringify(result.body)).toBe(status);
  return result.body as unknown as T;
};
const code = (result: Result) =>
  (result.body['errors'] as { code: string }[] | undefined)?.[0]?.code;

async function variant(price: string, stock = 10, listed = true): Promise<string> {
  const made = await app.call(writer, 'POST', '/product', {
    product_type: productType,
    name: uniqueName('Shoe'),
    status: 'active',
    channel_listings: listed
      ? [
          {
            channel: pl.id,
            is_published: true,
            published_at: ago(5),
            available_for_purchase_at: ago(1),
          },
        ]
      : [],
    variants: [
      {
        sku: `DRF-${String((sequence += 1))}-${String(Date.now())}`,
        ...(listed ? { channel_listings: [{ channel: pl.id, price }] } : {}),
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

const create = (body: Json, key = staff) =>
  app.call(key, 'POST', '/draft-order', { channel_id: pl.id, ...body });

const allocated = async (orderRef: string) =>
  (
    await app.inEnvironment(() =>
      db.execute<{ allocated_delta: number }>(sql`
        select allocated_delta from stock_movement
        where order_id = ${decodePublicId('ord', orderRef)}::uuid and reason = 'allocation'`),
    )
  ).rows;

const eventsFor = async (type: string, ref: string) =>
  (await app.eventsOf(type)).filter((event) => event.subject_id === decodePublicId('ord', ref));

beforeAll(async () => {
  app = await startCatalogApp({
    slug: 'draft-orders',
    orders: { now: () => now },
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
  await app.inEnvironment(() => provisionMedia());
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
    'channels:write',
    'warehouses:read',
    'warehouses:write',
    'inventory:read',
    'inventory:write',
    'inventory:adjust',
  ]);
  staff = await app.seedKey([
    'draft_orders:read',
    'draft_orders:write',
    'draft_orders:complete',
    'draft_orders:delete',
    'draft_orders:override_price',
    'discounts:apply_manual',
    'orders:read',
    'orders:write',
    'customers:write',
    'customers:erase',
    'imports:run',
    'inventory:adjust',
  ]);
  clerk = await app.seedKey(['draft_orders:read', 'draft_orders:write']);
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
  zoneId = zone.id;
  methodId = ok<{ id: string }>(
    await app.call(writer, 'POST', '/shipping-method', {
      shipping_zone_id: zone.id,
      name: uniqueName('Courier'),
      rate_type: 'flat',
      channel_listings: [{ channel_id: pl.id, price: '15.00' }],
    }),
    201,
  ).id;
}, 240_000);
afterAll(() => app.stop());

describe('F18.4 draft orders', () => {
  it('prices a draft through the checkout pipeline and lists it apart from orders', async () => {
    const shoe = await variant('100.00');
    const draft = ok(
      await create({
        customer_email: 'anna@example.com',
        lines: [{ variant_id: shoe, quantity: 2 }],
      }),
      201,
    );
    expect(draft.status).toBe('draft');
    expect(draft['draft_number']).toMatch(/\S/);
    expect(draft.totals.subtotal.gross).toBe('200.00');
    expect(draft.draft.tax_status).toBe('estimated');
    expect(draft.draft.expires_at).not.toBeNull();
    expect(draft.draft.missing).toEqual(['billing_address', 'shipping_address', 'delivery']);
    expect(await eventsFor('draft_order.created', draft.id)).toHaveLength(1);

    const drafts = ok<{ items: { id: string }[] }>(await app.call(staff, 'GET', '/draft-order'));
    expect(drafts.items.map((item) => item.id)).toContain(draft.id);
    const orders = ok<{ items: { id: string }[] }>(await app.call(staff, 'GET', '/order'));
    expect(orders.items.map((item) => item.id)).not.toContain(draft.id);
  });

  it('refuses a variant without a channel listing (VARIANT_NOT_IN_CHANNEL)', async () => {
    const hidden = await variant('10.00', 5, false);
    const refused = await create({ lines: [{ variant_id: hidden, quantity: 1 }] });
    expect(refused.status).toBe(422);
    expect(code(refused)).toBe('VARIANT_NOT_IN_CHANNEL');
  });

  it('AC-F18-25: an overridden price needs a reason and the override permission', async () => {
    const shoe = await variant('80.00');
    const noReason = await create({
      lines: [{ variant_id: shoe, quantity: 1, price_override: '60.00' }],
    });
    expect(noReason.status).toBe(422);
    expect(code(noReason)).toBe('PRICE_OVERRIDE_REASON_REQUIRED');

    const draft = ok(await create({ lines: [{ variant_id: shoe, quantity: 1 }] }), 201);
    const line = draft.lines[0]?.id as string;
    const update = await app.call(staff, 'POST', `/draft-order/${draft.id}/line-update`, {
      line_id: line,
      price_override: '60.00',
    });
    expect(update.status).toBe(422);
    expect(code(update)).toBe('PRICE_OVERRIDE_REASON_REQUIRED');

    const denied = await app.call(clerk, 'POST', `/draft-order/${draft.id}/line-update`, {
      line_id: line,
      price_override: '60.00',
      reason: 'Loyal customer',
    });
    expect(denied.status).toBe(403);

    const overridden = ok(
      await app.call(staff, 'POST', `/draft-order/${draft.id}/line-update`, {
        line_id: line,
        price_override: '60.00',
        reason: 'Loyal customer',
      }),
    );
    expect(overridden.lines[0]?.['is_price_overridden']).toBe(true);
    expect(overridden.totals.subtotal.gross).toBe('60.00');
    expect(overridden.version).toBe(draft.version + 1);
  });

  it('manual discounts need their permission and come off after the catalogue price', async () => {
    const shoe = await variant('50.00');
    const draft = ok(await create({ lines: [{ variant_id: shoe, quantity: 2 }] }), 201);
    const denied = await app.call(clerk, 'POST', `/draft-order/${draft.id}/manual-discount`, {
      scope: 'order',
      value_type: 'percentage',
      value: '10',
      reason: 'Complaint',
    });
    expect(denied.status).toBe(403);
    const discounted = ok(
      await app.call(staff, 'POST', `/draft-order/${draft.id}/manual-discount`, {
        scope: 'order',
        value_type: 'percentage',
        value: '10',
        reason: 'Complaint',
      }),
    );
    expect(discounted.totals.subtotal.gross).toBe('90.00');
    const lineOff = ok(
      await app.call(staff, 'POST', `/draft-order/${draft.id}/manual-discount`, {
        scope: 'line',
        line_id: draft.lines[0]?.id,
        value_type: 'fixed',
        value: '20.00',
        reason: 'Scuffed box',
      }),
    );
    // 100 − 20 on the line, then 10 % of 80 on the order.
    expect(lineOff.totals.subtotal.gross).toBe('72.00');
    const cleared = ok(
      await app.call(staff, 'POST', `/draft-order/${draft.id}/manual-discount-remove`, {
        scope: 'order',
      }),
    );
    expect(cleared.totals.subtotal.gross).toBe('80.00');
  });

  it('an unknown voucher code is refused; the draft keeps no trace of it', async () => {
    const shoe = await variant('40.00');
    const draft = ok(await create({ lines: [{ variant_id: shoe, quantity: 1 }] }), 201);
    const refused = await app.call(staff, 'POST', `/draft-order/${draft.id}/voucher`, {
      code: 'NOPE-123',
    });
    expect(refused.status).toBe(422);
    expect(code(refused)).toBe('VOUCHER_NOT_APPLICABLE');
    const again = ok(await app.call(staff, 'GET', `/draft-order/${draft.id}`));
    expect(again.draft.voucher_codes).toEqual([]);
    expect(again.version).toBe(draft.version);
  });

  it('AC-F18-26: completing without a shipping address lists shipping_address and delivery', async () => {
    const shoe = await variant('30.00');
    const draft = ok(
      await create({
        customer_email: 'anna@example.com',
        billing_address: ADDRESS,
        lines: [{ variant_id: shoe, quantity: 1 }],
      }),
      201,
    );
    const refused = await app.call(staff, 'POST', `/draft-order/${draft.id}/complete`, {});
    expect(refused.status).toBe(422);
    expect(code(refused)).toBe('DRAFT_INCOMPLETE');
    const details = (refused.body['errors'] as { details: { missing: string[] } }[])[0]?.details;
    expect(details?.missing).toEqual(['shipping_address', 'delivery']);
  });

  it('AC-F18-27: a complete draft becomes an order with a number, stock and the events', async () => {
    const shoe = await variant('120.00', 3);
    let draft = ok(
      await create({
        customer_email: 'anna@example.com',
        billing_address: ADDRESS,
        shipping_address: ADDRESS,
        lines: [{ variant_id: shoe, quantity: 2 }],
      }),
      201,
    );
    const options = ok<{ options: { id: string; price: Json }[] }>(
      await app.call(staff, 'POST', `/draft-order/${draft.id}/delivery-options`, {}),
    );
    // A shipping method's option id is the method id (F17 `delivery.list`).
    expect(options.options.map((option) => option.id)).toContain(methodId);
    draft = ok(
      await app.call(staff, 'POST', `/draft-order/${draft.id}/delivery`, { option_id: methodId }),
    );
    expect(draft.draft.missing).toEqual([]);
    expect(draft.totals.total.gross).toBe('255.00');

    const stale = await app.call(staff, 'POST', `/draft-order/${draft.id}/complete`, {
      expected_version: draft.version - 1,
    });
    expect(stale.status).toBe(409);

    const order = ok<Json & { id: string; number: string; status: string; origin: string }>(
      await app.call(staff, 'POST', `/draft-order/${draft.id}/complete`, {
        expected_version: draft.version,
      }),
    );
    expect(order.id).toBe(draft.id);
    expect(order.origin).toBe('draft');
    expect(order.number).toMatch(/\S/);
    expect(order.status).toBe('unfulfilled');
    expect(await allocated(order.id)).toEqual([{ allocated_delta: 2 }]);
    expect(await eventsFor('draft_order.completed', order.id)).toHaveLength(1);
    expect(await eventsFor('order.created', order.id)).toHaveLength(1);
    expect(await eventsFor('order.confirmed', order.id)).toHaveLength(1);
    const gone = await app.call(staff, 'GET', `/draft-order/${draft.id}`);
    expect(gone.status).toBe(404);
  });

  it('a shortage fails completion unless allow_oversell', async () => {
    const shoe = await variant('10.00', 1);
    let draft = ok(
      await create({
        customer_email: 'anna@example.com',
        billing_address: ADDRESS,
        shipping_address: ADDRESS,
        lines: [{ variant_id: shoe, quantity: 3 }],
        delivery: { option_id: methodId },
      }),
      201,
    );
    const short = await app.call(staff, 'POST', `/draft-order/${draft.id}/complete`, {});
    expect(short.status).toBe(409);
    expect(code(short)).toBe('INSUFFICIENT_STOCK');
    draft = ok(await app.call(staff, 'GET', `/draft-order/${draft.id}`));
    expect(draft.status).toBe('draft');
    const order = ok<Json & { status: string }>(
      await app.call(staff, 'POST', `/draft-order/${draft.id}/complete`, { allow_oversell: true }),
    );
    expect(order.status).toBe('unfulfilled');
  });

  it('delivers to a pickup point: point and phone are checked and kept on the order', async () => {
    const shoe = await variant('100.00');
    const locker = ok<{ id: string }>(
      await app.call(writer, 'POST', '/shipping-method', {
        shipping_zone_id: zoneId,
        name: uniqueName('Locker'),
        rate_type: 'flat',
        fulfillment_type: 'pickup_point',
        pickup_point_provider: 'inpost',
        pickup_point_types: ['locker'],
        requires_phone: true,
        channel_listings: [{ channel_id: pl.id, price: '9.00' }],
      }),
      201,
    ).id;
    const point = (external_id: string, type: 'locker' | 'shop') => ({
      environment_id: app.env.id,
      provider: 'inpost',
      external_id,
      name: external_id,
      type,
      address: { city: 'Warszawa', postal_code: '00-950', country: 'PL' },
      latitude: '52.229700',
      longitude: '21.012200',
      is_24_7: true,
    });
    await app.inEnvironment(() =>
      db.insert(schema.pickupPoint).values([point('WAW1', 'locker'), point('WAW2', 'shop')]),
    );
    const draft = ok(
      await create({
        customer_email: 'anna@example.com',
        billing_address: ADDRESS,
        shipping_address: ADDRESS,
        lines: [{ variant_id: shoe, quantity: 1 }],
      }),
      201,
    );
    const { options } = ok<{ options: { id: string; requires_pickup_point: boolean }[] }>(
      await app.call(staff, 'POST', `/draft-order/${draft.id}/delivery-options`),
    );
    expect(options.find((option) => option.id === locker)?.requires_pickup_point).toBe(true);

    const choose = (body: Json) =>
      app.call(staff, 'POST', `/draft-order/${draft.id}/delivery`, {
        option_id: locker,
        ...body,
      });
    const first = (result: Result) =>
      (result.body['errors'] as { code: string; field?: string }[] | undefined)?.[0];
    expect(first(await choose({ pickup_point_id: 'inpost:WAW1' }))).toMatchObject({
      code: 'PHONE_REQUIRED',
      field: 'customer_phone',
    });
    ok(
      await app.call(staff, 'PATCH', `/draft-order/${draft.id}`, {
        customer_phone: '+48600100200',
      }),
    );
    expect(first(await choose({}))).toMatchObject({
      code: 'PICKUP_POINT_REQUIRED',
      field: 'pickup_point_id',
    });
    expect(first(await choose({ pickup_point_id: 'inpost:WAW2' }))?.code).toBe(
      'PICKUP_POINT_INCOMPATIBLE',
    );
    const chosen = ok(await choose({ pickup_point_id: 'inpost:WAW1' }));
    expect(chosen.draft.warnings).toEqual([]);
    expect(chosen.totals.total.gross).toBe('109.00');

    const placed = ok(await app.call(staff, 'POST', `/draft-order/${draft.id}/complete`, {}));
    const [row] = await app.inEnvironment(() =>
      db
        .select()
        .from(schema.salesOrder)
        .where(eq(schema.salesOrder.id, decodePublicId('ord', placed.id) ?? '')),
    );
    expect(row).toMatchObject({
      delivery_type: 'pickup_point',
      delivery_snapshot: { pickup_point_external_id: 'WAW1' },
    });
  });

  it('keeps staff notes on the draft and on the order, without an event for the draft', async () => {
    const shoe = await variant('100.00');
    const draft = ok(
      await create({
        customer_email: 'anna@example.com',
        billing_address: ADDRESS,
        shipping_address: ADDRESS,
        lines: [{ variant_id: shoe, quantity: 1 }],
        delivery: { option_id: methodId },
      }),
      201,
    );
    // The language of the store, when nobody chose one.
    expect(draft['customer_locale']).toBe(await app.inEnvironment(() => defaultLocale()));

    const note = (key: string) =>
      app.call(key, 'POST', `/order/${draft.id}/notes`, { message: 'Call before delivery' });
    // Someone who only works on orders does not see drafts.
    const orders = await app.seedKey(['orders:read', 'orders:write']);
    expect((await note(orders)).status).toBe(404);
    expect((await app.call(orders, 'GET', `/order/${draft.id}/timeline`)).status).toBe(404);

    ok(await note(staff), 201);
    expect(await eventsFor('order.note_added', draft.id)).toHaveLength(0);
    const messages = async () =>
      ok<{ items: { type: string; message: string | null }[] }>(
        await app.call(staff, 'GET', `/order/${draft.id}/timeline?types=note_added`),
      ).items.map((entry) => entry.message);
    expect(await messages()).toEqual(['Call before delivery']);
    ok(await app.call(staff, 'POST', `/draft-order/${draft.id}/complete`, {}));
    expect(await messages()).toEqual(['Call before delivery']);
  });

  it('BR-F18-23: "No shipping required" completes without an address and a delivery', async () => {
    const shoe = await variant('120.00');
    const draft = ok(
      await create({
        customer_email: 'anna@example.com',
        billing_address: ADDRESS,
        lines: [{ variant_id: shoe, quantity: 1 }],
      }),
      201,
    );
    const deliver = (body: Json, key = staff) =>
      app.call(key, 'POST', `/draft-order/${draft.id}/delivery`, body);
    const choice = { option_id: null, no_shipping: true };
    expect((await deliver(choice, clerk)).status).toBe(403);
    expect(code(await deliver({ ...choice, option_id: methodId }))).toBe('INVALID');
    expect(ok(await deliver(choice)).draft).toMatchObject({ no_shipping: true, missing: [] });
    // Taking it back asks for both again.
    expect(ok(await deliver({ option_id: null })).draft.missing).toEqual([
      'shipping_address',
      'delivery',
    ]);
    ok(await deliver(choice));
    const order = ok(await app.call(staff, 'POST', `/draft-order/${draft.id}/complete`, {}));
    expect(order).toMatchObject({ requires_shipping: false, shipment_status: 'not_applicable' });
    expect(order.totals.total.gross).toBe('120.00');

    // An edit keeps it so, and the units are handed over in a fulfillment that is not shipped.
    const editor = await app.seedKey(['orders:read', 'orders:edit', 'orders:write']);
    const edit = ok<{ id: string }>(await app.call(editor, 'POST', `/order/${order.id}/edit`));
    ok(
      await app.call(editor, 'POST', `/order-edit/${edit.id}/stage`, {
        operations: [{ op: 'add_line', variant_id: shoe, quantity: 1 }],
      }),
    );
    const edited = ok(await app.call(editor, 'POST', `/order-edit/${edit.id}/commit`, {}));
    expect(edited).toMatchObject({ requires_shipping: false });
    const shipper = await app.seedKey(['orders:read', 'orders:fulfill']);
    await app.inEnvironment(() =>
      db
        .insert(schema.channelOrderSettings)
        .values({ channel_id: pl.uuid, environment_id: app.env.id, allow_unpaid_fulfillment: true })
        .onConflictDoUpdate({
          target: schema.channelOrderSettings.channel_id,
          set: { allow_unpaid_fulfillment: true },
        }),
    );
    const { fulfillments } = ok<{ fulfillments: Json[] }>(
      await app.call(shipper, 'POST', `/order/${order.id}/fulfill`, {
        lines: edited.lines.map((line) => ({ order_line_id: line.id, quantity: 1 })),
      }),
    );
    expect(fulfillments).toEqual([expect.objectContaining({ delivery_type: 'none' })]);
  });

  it('sends a proforma of a complete draft; a draft with an invoice is kept (§9.5)', async () => {
    const shoe = await variant('120.00');
    const draft = ok(
      await create({
        customer_email: 'anna@example.com',
        billing_address: ADDRESS,
        shipping_address: ADDRESS,
        lines: [{ variant_id: shoe, quantity: 1 }],
      }),
      201,
    );
    const send = (body: Json = {}, key = staff) =>
      app.call(key, 'POST', `/draft-order/${draft.id}/send-invoice`, body);
    const incomplete = await send();
    expect(incomplete.status).toBe(422);
    expect(code(incomplete)).toBe('DRAFT_INCOMPLETE');
    ok(await app.call(staff, 'POST', `/draft-order/${draft.id}/delivery`, { option_id: methodId }));
    expect(code(await send())).toBe('INVOICE_PROVIDER_NOT_CONFIGURED');
    await app.inEnvironment(() =>
      db
        .insert(schema.channelOrderSettings)
        .values({ channel_id: pl.uuid, environment_id: app.env.id, invoice_provider: 'internal' })
        .onConflictDoUpdate({
          target: schema.channelOrderSettings.channel_id,
          set: { invoice_provider: 'internal' },
        }),
    );
    expect((await send({}, clerk)).status).toBe(403);

    const proforma = ok<Json & { id: string }>(await send(), 201);
    expect(proforma).toMatchObject({
      kind: 'proforma',
      status: 'issued',
      sent_to: 'anna@example.com',
      sent_count: 1,
      has_document: true,
      total_gross_amount: '135.00',
    });
    const [event] = await app.eventsOf('order.invoice.sent', decodePublicId('oin', proforma.id));
    expect(event?.data).toMatchObject({ order: { id: draft.id, number: draft.draft_number } });
    // Listed for who may see drafts.
    const listed = ok<{ items: { id: string }[] }>(
      await app.call(staff, 'GET', `/order-invoice?order_id=${draft.id}`),
    );
    expect(listed.items.map((item) => item.id)).toEqual([proforma.id]);
    const blind = await app.seedKey(['orders:read']);
    expect((await app.call(blind, 'GET', `/order-invoice/${proforma.id}`)).status).toBe(404);

    ok(await send({ kind: 'invoice' }), 201);
    expect(code(await send({ kind: 'invoice' }))).toBe('INVOICE_ALREADY_EXISTS');
    const kept = await app.call(staff, 'DELETE', `/draft-order/${draft.id}`);
    expect(kept.status).toBe(409);
  });

  it('deletes a draft, and the expiry job deletes drafts past their expiry (BR-F18-26)', async () => {
    const shoe = await variant('20.00');
    const first = ok(await create({ lines: [{ variant_id: shoe, quantity: 1 }] }), 201);
    ok(await app.call(staff, 'DELETE', `/draft-order/${first.id}`));
    expect(await eventsFor('draft_order.deleted', first.id)).toHaveLength(1);
    expect((await app.call(staff, 'GET', `/draft-order/${first.id}`)).status).toBe(404);

    const second = ok(await create({ lines: [{ variant_id: shoe, quantity: 1 }] }), 201);
    // Main's `orders.unpaid` job deletes drafts past `draft_expires_at` (BR-F18-26).
    const jobs = unpaidOrders(resolveOrderDependencies({ now: () => now }));
    await jobs.tick(new Date());
    expect((await app.call(staff, 'GET', `/draft-order/${second.id}`)).status).toBe(200);
    await jobs.tick(new Date(Date.now() + 31 * 86_400_000));
    expect((await app.call(staff, 'GET', `/draft-order/${second.id}`)).status).toBe(404);
    const deleted = await eventsFor('draft_order.deleted', second.id);
    expect((deleted[0]?.data as { reason: string }).reason).toBe('expired');
  });
});

/** A placed order through a completed draft (F18.17 tests below). */
async function placeOrder(lines: Json[], extra: Json = {}) {
  const draft = ok(
    await create({
      customer_email: 'anna@example.com',
      billing_address: ADDRESS,
      shipping_address: ADDRESS,
      lines,
      delivery: { option_id: methodId },
      ...extra,
    }),
    201,
  );
  return ok<Draft & { customer_email: string; customer_phone: string | null }>(
    await app.call(staff, 'POST', `/draft-order/${draft.id}/complete`, {}),
  );
}

describe('customers and personal data (F18.17, §8.19)', () => {
  it('moves orders to a customer with a per-order result and order.updated', async () => {
    const shoe = await variant('50.00');
    const order = await placeOrder([{ variant_id: shoe, quantity: 1 }]);
    const customer = ok<{ id: string }>(
      await app.call(staff, 'POST', '/customer', {
        email: `claim-${String(Date.now())}@example.com`,
      }),
      201,
    );
    const moved = ok<{ results: { id: string; ok: boolean; error_code: string | null }[] }>(
      await app.call(staff, 'POST', '/order/reassign-customer', {
        order_ids: [order.id, 'ord_unknown'],
        customer_id: customer.id,
      }),
    );
    expect(moved.results).toEqual([
      { id: order.id, ok: true, error_code: null },
      { id: 'ord_unknown', ok: false, error_code: 'NOT_FOUND' },
    ]);
    const [row] = await app.inEnvironment(() =>
      db
        .select({ customer_id: schema.salesOrder.customer_id })
        .from(schema.salesOrder)
        .where(eq(schema.salesOrder.id, decodePublicId('ord', order.id) ?? '')),
    );
    expect(row?.customer_id).toBe(decodePublicId('cus', customer.id));
    const updated = await eventsFor('order.updated', order.id);
    expect(updated.at(-1)?.changes).toMatchObject({ customer_id: [null, customer.id] });
  });

  it('anonymizes an order once: email, phone and address details go, amounts stay', async () => {
    const shoe = await variant('50.00');
    const order = await placeOrder([{ variant_id: shoe, quantity: 1 }], {
      customer_phone: '+48123456789',
    });
    ok(
      await app.call(staff, 'POST', `/order/${order.id}/notes`, {
        message: 'Call Anna at home',
        is_customer_visible: false,
      }),
      201,
    );
    const anonymized = ok<Draft & { customer_email: string; customer_phone: string | null }>(
      await app.call(staff, 'POST', `/order/${order.id}/anonymize`, {}),
    );
    expect(anonymized.customer_email).toMatch(/^anon-[0-9a-f]{8}@anonymized\.invalid$/);
    expect(anonymized.customer_phone).toBeNull();
    expect(anonymized['billing_address']).toMatchObject({
      first_name: '—',
      street_address_1: '—',
      city: 'Warszawa',
      postal_code: '00',
      country: 'PL',
    });
    expect(anonymized.totals.total.gross).toBe(order.totals.total.gross);
    const events = await app.inEnvironment(() =>
      db
        .select()
        .from(schema.orderEvent)
        .where(eq(schema.orderEvent.order_id, decodePublicId('ord', order.id) ?? '')),
    );
    expect(events.find((event) => event.type === 'note_added')?.message).toBe('[redacted]');
    const again = ok<Draft & { customer_email: string }>(
      await app.call(staff, 'POST', `/order/${order.id}/anonymize`, {}),
    );
    expect(again.customer_email).toBe(anonymized.customer_email);
    expect(await eventsFor('order.anonymized', order.id)).toHaveLength(1);
  });
});

const firstError = (result: Result) =>
  (result.body['errors'] as (Json & { code: string; field?: string })[] | undefined)?.[0];

/** Marks every unit of an order as fulfilled (the reissue tests only need the quantities). */
const markFulfilled = (order: Draft) =>
  app.inEnvironment(() =>
    db
      .update(schema.orderLine)
      .set({ quantity_fulfilled: sql`${schema.orderLine.quantity}` })
      .where(eq(schema.orderLine.order_id, decodePublicId('ord', order.id) ?? '')),
  );

describe('order.create (F18.17)', () => {
  it('places an API order in one call: origin api, stock allocated, no draft events', async () => {
    const shoe = await variant('100.00');
    const created = ok(
      await app.call(staff, 'POST', '/order', {
        channel_id: pl.id,
        customer_email: 'api@example.com',
        billing_address: ADDRESS,
        shipping_address: ADDRESS,
        lines: [{ variant_id: shoe, quantity: 2 }],
        delivery: { option_id: methodId },
      }),
      201,
    );
    expect(created).toMatchObject({ origin: 'api', status: 'unfulfilled' });
    expect(created['number']).not.toBeNull();
    expect(created.totals.total.gross).toBe('215.00');
    expect(await allocated(created.id)).toHaveLength(1);
    expect(await eventsFor('order.created', created.id)).toHaveLength(1);
    expect(await eventsFor('draft_order.created', created.id)).toHaveLength(0);
    expect(await eventsFor('draft_order.completed', created.id)).toHaveLength(0);
  });

  it('refuses an incomplete order like a draft completion and keeps nothing', async () => {
    const shoe = await variant('100.00');
    const email = `incomplete-${String(Date.now())}@example.com`;
    const refused = await app.call(staff, 'POST', '/order', {
      channel_id: pl.id,
      customer_email: email,
      lines: [{ variant_id: shoe, quantity: 1 }],
    });
    expect(firstError(refused)).toMatchObject({
      code: 'DRAFT_INCOMPLETE',
      details: { missing: expect.arrayContaining(['billing_address']) as unknown },
    });
    const rows = await app.inEnvironment(() =>
      db
        .select({ id: schema.salesOrder.id })
        .from(schema.salesOrder)
        .where(eq(schema.salesOrder.customer_email, email)),
    );
    expect(rows).toHaveLength(0);
  });

  it('needs orders:write as well as draft_orders:write', async () => {
    const shoe = await variant('100.00');
    const refused = await app.call(clerk, 'POST', '/order', {
      channel_id: pl.id,
      lines: [{ variant_id: shoe, quantity: 1 }],
    });
    expect(refused.status).toBe(403);
  });
});

describe('order.reissue (F18.17)', () => {
  it('reissues fulfilled units for free as a draft linked to the order', async () => {
    const shoe = await variant('100.00');
    const order = await placeOrder([{ variant_id: shoe, quantity: 2 }]);
    await markFulfilled(order);
    const line = order.lines[0] as Draft['lines'][number];
    const draft = ok(
      await app.call(staff, 'POST', `/order/${order.id}/reissue`, {
        reason: 'replacement',
        lines: [{ order_line_id: line.id, quantity: 1 }],
      }),
    );
    expect(draft).toMatchObject({
      status: 'draft',
      origin: 'reissue',
      reissue_reason: 'replacement',
      original_order_id: order.id,
      customer_email: 'anna@example.com',
    });
    expect(draft.totals.total.gross).toBe('0.00');
    expect(await eventsFor('draft_order.created', draft.id)).toHaveLength(1);
    const events = await app.inEnvironment(() =>
      db
        .select({ type: schema.orderEvent.type })
        .from(schema.orderEvent)
        .where(eq(schema.orderEvent.order_id, decodePublicId('ord', order.id) ?? '')),
    );
    expect(events.map((event) => event.type)).toContain('reissued');
    const placed = ok(await app.call(staff, 'POST', `/draft-order/${draft.id}/complete`, {}));
    expect(placed).toMatchObject({ origin: 'reissue', original_order_id: order.id });
    expect(placed['payment']).toMatchObject({ charge_status: 'full' });
  });

  it('charges the paid unit price with full_price and refuses more than was fulfilled', async () => {
    const shoe = await variant('80.00');
    const order = await placeOrder([{ variant_id: shoe, quantity: 1 }]);
    const line = order.lines[0] as Draft['lines'][number];
    const early = await app.call(staff, 'POST', `/order/${order.id}/reissue`, {
      reason: 'reship',
      lines: [{ order_line_id: line.id, quantity: 1 }],
    });
    expect(firstError(early)).toMatchObject({
      field: 'lines[0].quantity',
      details: { reason: 'quantity_exceeded' },
    });
    await markFulfilled(order);
    const draft = ok(
      await app.call(staff, 'POST', `/order/${order.id}/reissue`, {
        reason: 'reship',
        charge: 'full_price',
        lines: [{ order_line_id: line.id, quantity: 1 }],
      }),
    );
    expect(draft['reissue_reason']).toBe('reship');
    expect(draft.totals.total.gross).toBe('95.00');
  });
});

describe('order.import (F18.17)', () => {
  type ImportResult = Json & { ok: boolean; id: string; number: string };
  const historical = (extra: Json = {}): Json => ({
    channel_id: pl.id,
    placed_at: '2025-03-01T10:00:00+01:00',
    customer_email: 'old@example.com',
    billing_address: ADDRESS,
    shipping_address: ADDRESS,
    lines: [
      {
        product_name: 'Old shoe',
        sku: 'OLD-1',
        quantity: 2,
        quantity_fulfilled: 2,
        unit_price_gross: '123.00',
        tax_rate: '23',
      },
    ],
    shipping_gross: '12.30',
    shipping_tax_rate: '23',
    paid_amount: '258.30',
    ...extra,
  });
  const importOrders = (body: Json, key = staff) => app.call(key, 'POST', '/order/import', body);

  it('imports with snapshot prices, computed status, no stock and order.imported only', async () => {
    const number = `WC-${String(Date.now())}`;
    const outcome = ok<{ results: ImportResult[] }>(
      await importOrders({ orders: [historical({ number })] }),
    );
    const result = outcome.results[0] as ImportResult;
    expect(result).toMatchObject({ ok: true, number });
    const order = ok(await app.call(staff, 'GET', `/order/${result.id}`));
    expect(order).toMatchObject({ origin: 'import', status: 'fulfilled', number });
    expect(order.totals.total).toMatchObject({ net: '210.00', gross: '258.30' });
    expect(order['payment']).toMatchObject({ charge_status: 'full' });
    expect(await allocated(result.id)).toHaveLength(0);
    expect(await eventsFor('order.imported', result.id)).toHaveLength(1);
    expect(await eventsFor('order.created', result.id)).toHaveLength(0);
  });

  it('gives per-item results: a taken number fails alone', async () => {
    const number = `WC-${String(Date.now())}-d`;
    ok(await importOrders({ orders: [historical({ number })] }));
    const outcome = ok<{ results: ImportResult[] }>(
      await importOrders({
        orders: [
          historical({ number }),
          historical({
            cancelled: true,
            paid_amount: '0',
            lines: [{ product_name: 'Cap', quantity: 1, unit_price_gross: '10.00' }],
          }),
        ],
        emit_created: true,
      }),
    );
    expect(outcome.results[0]).toMatchObject({
      ok: false,
      error: { code: 'UNIQUE', field: 'orders[0].number' },
    });
    expect(outcome.results[1]).toMatchObject({ ok: true });
    const second = outcome.results[1] as ImportResult;
    const order = ok(await app.call(staff, 'GET', `/order/${second.id}`));
    expect(order.status).toBe('cancelled');
    expect(await eventsFor('order.created', second.id)).toHaveLength(1);
  });

  it('needs imports:run', async () => {
    const refused = await importOrders({ orders: [historical()] }, clerk);
    expect(refused.status).toBe(403);
  });
});
