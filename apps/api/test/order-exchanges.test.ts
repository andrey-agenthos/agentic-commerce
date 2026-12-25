import { decodePublicId, encodePublicId } from '@commerce/contracts';
import { db, eq, newId, schema } from '@commerce/db';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { DbEnvironmentLocales } from '../src/channels/db-ports.js';
import { provisionStoreSettings } from '../src/store-settings/provisioning.js';
import {
  errorOf,
  startCatalogApp,
  uniqueName,
  type CatalogApp,
  type Json,
} from './support/catalog-app.js';
import { MemoryPayments, numbering } from './support/order-fixtures.js';

/**
 * F18.12 exchanges (§8.13): a returned size swapped for another variant of the same product —
 * the exchange order at the current price without promotions, with the returned value as
 * exchange credit; the difference is due (AC-F18-23) or the unused credit refunded (AC-F18-24);
 * the variant checks of BR-F18-51 and `return.update_lines`.
 */

type Result = { status: number; body: Json };
type ReturnOut = {
  id: string;
  status: string;
  exchange_order_id: string | null;
  lines: {
    id: string;
    resolution: string;
    exchange_variant_id: string | null;
    exchange_order_line_id: string | null;
  }[];
};
type Refund = { method: string; amount: string; status: string; manual_reference: string | null };
type Order = Json & {
  id: string;
  number: string;
  origin: string;
  reissue_reason: string | null;
  original_order_id: string | null;
  status: string;
  lines: { variant_id: string | null; quantity: number }[];
  totals: { total: { gross: string }; shipping: { gross: string } };
  payment: {
    charge_status: string;
    amount_due: string;
    exchange_credit_tender: string;
    payment_due_at: string | null;
  };
  refunds: Refund[];
};

const ADDRESS = {
  first_name: 'Anna',
  last_name: 'Nowak',
  street_address_1: 'Marszałkowska 1',
  city: 'Warszawa',
  postal_code: '00-950',
  country: 'PL',
};
const DAY = 86_400_000;

let app: CatalogApp;
let writer: string;
let staff: string;
let pl: { uuid: string; id: string };
let productType: string;
let warehouseId: string;
let methodId: string;
let sequence = 0;
const payments = new MemoryPayments();

const ago = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString();
// eslint-disable-next-line @typescript-eslint/no-unnecessary-type-parameters -- the caller names the body shape
const ok = <T = Order>(result: Result, status = 200): T => {
  expect(result.status, JSON.stringify(result.body)).toBe(status);
  return result.body as unknown as T;
};
const post = (url: string, body: Json = {}) => app.call(staff, 'POST', url, body);
const getOrder = async (id: string) => ok(await app.call(staff, 'GET', `/order/${id}`));

/** A product with one variant per price (sizes), each listed in the channel and in stock. */
async function product(prices: string[]): Promise<{ productId: string; variants: string[] }> {
  const made = await app.call(writer, 'POST', '/product', {
    product_type: productType,
    name: uniqueName('Jacket'),
    status: 'active',
    channel_listings: [
      {
        channel: pl.id,
        is_published: true,
        published_at: ago(5),
        available_for_purchase_at: ago(1),
      },
    ],
    variants: prices.map((price) => ({
      sku: `EXC-${String((sequence += 1))}-${String(Date.now())}`,
      channel_listings: [{ channel: pl.id, price }],
    })),
  });
  expect(made.status, JSON.stringify(made.body)).toBe(201);
  const variants = (made.body['variants'] as { id: string }[]).map((entry) => entry.id);
  ok(
    await app.call(writer, 'POST', '/inventory/adjust', {
      items: variants.map((variant_id) => ({
        variant_id,
        warehouse_id: warehouseId,
        set_quantity: 10,
        reason_code: 'count_correction',
      })),
    }),
  );
  return { productId: made.body['id'] as string, variants };
}

/** A delivered order of one unit of `variant` at `total` (gross), shipped with the courier, paid. */
async function deliveredOrder(
  productId: string,
  variant: string,
  total: string,
): Promise<{ id: string; uuid: string; line: string }> {
  sequence += 1;
  const id = newId();
  const lineId = newId();
  const fulfillmentId = newId();
  const delivered = new Date(Date.now() - 2 * DAY);
  const tax = ((Number(total) * 23) / 123).toFixed(2);
  const net = (Number(total) - Number(tax)).toFixed(2);
  await app.inEnvironment(async () => {
    await db.insert(schema.salesOrder).values({
      id,
      environment_id: app.env.id,
      number: String(8000 + sequence),
      public_token: `exchange-${String(sequence)}-${id}`,
      status: 'fulfilled',
      origin: 'checkout',
      channel_id: pl.uuid,
      customer_email: `exchange${String(sequence)}@example.com`,
      customer_locale: 'pl',
      billing_address: ADDRESS,
      shipping_address: ADDRESS,
      requires_shipping: true,
      currency: 'PLN',
      prices_entered_with_tax: true,
      display_gross_prices: true,
      tax_calculation_strategy: 'flat_rates',
      shipping_method_id: decodePublicId('shm', methodId) as string,
      subtotal_gross_amount: total,
      total_gross_amount: total,
      total_net_amount: net,
      total_tax_amount: tax,
      confirmed_at: new Date(),
      placed_at: new Date(delivered.getTime() - DAY),
      shipment_status: 'delivered',
    });
    await db.insert(schema.orderLine).values({
      id: lineId,
      environment_id: app.env.id,
      order_id: id,
      product_type_kind: 'standard',
      variant_id: decodePublicId('var', variant) as string,
      product_id: decodePublicId('prd', productId) as string,
      product_name: 'Jacket',
      variant_name: 'M',
      sku: `EXO-${String(sequence)}`,
      is_shipping_required: true,
      quantity: 1,
      quantity_fulfilled: 1,
      undiscounted_unit_price_net_amount: net,
      undiscounted_unit_price_gross_amount: total,
      undiscounted_total_price_net_amount: net,
      undiscounted_total_price_gross_amount: total,
      base_unit_price_amount: total,
      unit_price_net_amount: net,
      unit_price_gross_amount: total,
      line_subtotal_net_amount: net,
      line_subtotal_gross_amount: total,
      total_price_net_amount: net,
      total_price_gross_amount: total,
      tax_amount: tax,
    });
    await db.insert(schema.orderFulfillment).values({
      id: fulfillmentId,
      environment_id: app.env.id,
      order_id: id,
      number: `${String(8000 + sequence)}-F1`,
      sequence: 1,
      status: 'delivered',
      warehouse_id: decodePublicId('wh', warehouseId) as string,
      delivery_type: 'shipping',
      fulfilled_at: delivered,
      shipped_at: delivered,
      delivered_at: delivered,
    });
    await db.insert(schema.orderFulfillmentLine).values({
      environment_id: app.env.id,
      fulfillment_id: fulfillmentId,
      order_line_id: lineId,
      quantity: 1,
    });
  });
  const ref = encodePublicId('ord', id);
  const paid = ok<{ id: string }>(
    await post('/payment-transaction/create-manual', {
      order_id: ref,
      method_type: 'cash_on_delivery',
      amount: total,
      reason: 'Test payment',
    }),
  );
  payments.pay(id, total, 'Visa •4242', decodePublicId('txn', paid.id));
  return { id: ref, uuid: id, line: encodePublicId('orl', lineId) };
}

/** A received return of the order's line with an exchange to `variant`. */
async function receivedExchange(
  order: { id: string; line: string },
  variant: string,
): Promise<ReturnOut> {
  const made = ok<ReturnOut>(
    await post('/return', {
      order_id: order.id,
      lines: [
        {
          order_line_id: order.line,
          quantity: 1,
          reason_code: 'size_too_small',
          resolution: 'exchange',
          exchange_variant_id: variant,
        },
      ],
      approve_now: true,
    }),
    201,
  );
  expect(made.lines[0]).toMatchObject({ resolution: 'exchange', exchange_variant_id: variant });
  ok(
    await post(`/return/${made.id}/receive`, {
      items: [{ return_line_id: made.lines[0]?.id, quantity_received: 1 }],
    }),
  );
  return made;
}

beforeAll(async () => {
  app = await startCatalogApp({
    slug: 'order-exchanges',
    orders: { payments, numbering: { numbering: () => Promise.resolve(numbering) } },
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
    'channels:write',
    'warehouses:read',
    'warehouses:write',
    'inventory:read',
    'inventory:write',
    'inventory:adjust',
    'discounts:read',
    'discounts:write',
    'discounts:publish',
  ]);
  staff = await app.seedKey([
    'orders:read',
    'orders:write',
    'orders:refund',
    'payments:read',
    'payments:write',
    'payments:refund',
    'payments:mark_as_paid',
    'returns:read',
    'returns:write',
    'returns:approve',
    'returns:receive',
  ]);
  ok(await app.call(writer, 'POST', '/tax-rate/prefill-eu', { overwrite: true }));
  ok(
    await post('/payment-gateway', {
      name: 'Cash on delivery',
      kind: 'manual',
      manual_settings: {
        method_type: 'cash_on_delivery',
        instructions_markdown: 'Pay the courier on delivery.',
      },
    }),
    201,
  );
  productType = ok<{ id: string }>(
    await app.call(writer, 'POST', '/product-type', {
      name: uniqueName('Jackets'),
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
}, 240_000);
afterAll(() => app.stop());

describe('F18.12 exchanges', () => {
  it('AC-F18-23: M (129.00) for L (149.00) — the credit 129.00 applied, 20.00 due in 7 days', async () => {
    const jacket = await product(['129.00', '149.00']);
    const [medium, large] = jacket.variants as [string, string];
    const order = await deliveredOrder(jacket.productId, medium, '129.00');
    const made = await receivedExchange(order, large);
    // §9.6: the preview shows the same difference before anything is done.
    expect(
      ok<Json>(await app.call(staff, 'GET', `/return/${made.id}/preview-resolution`)),
    ).toMatchObject({
      refunds: [],
      exchange: {
        total: '149.00',
        credit: '129.00',
        difference: '20.00',
        lines: [{ variant_id: large, quantity: 1, total: '149.00' }],
      },
      problems: [],
    });

    const done = ok<ReturnOut>(await post(`/return/${made.id}/complete`, {}));
    expect(done.status).toBe('completed');
    expect(done.exchange_order_id).not.toBeNull();
    expect(done.lines[0]?.exchange_order_line_id).not.toBeNull();
    const exchange = await getOrder(done.exchange_order_id as string);
    expect(exchange).toMatchObject({
      origin: 'reissue',
      reissue_reason: 'exchange',
      original_order_id: order.id,
      status: 'unfulfilled',
    });
    expect(exchange.lines).toEqual([expect.objectContaining({ variant_id: large, quantity: 1 })]);
    expect(exchange.totals.total.gross).toBe('149.00');
    // Shipped free with the original order's courier.
    expect(exchange.totals.shipping.gross).toBe('0.00');
    expect(exchange.payment).toMatchObject({
      exchange_credit_tender: '129.00',
      amount_due: '20.00',
      charge_status: 'none',
    });
    const due = Date.parse(exchange.payment.payment_due_at as string) - Date.now();
    expect(due).toBeGreaterThan(6 * DAY);
    expect(due).toBeLessThanOrEqual(7 * DAY);
    const created = (await app.eventsOf('order.created')).filter(
      (event) => event.subject_id === decodePublicId('ord', exchange.id),
    );
    expect(created).toHaveLength(1);

    const original = await getOrder(order.id);
    expect(original.refunds).toEqual([
      expect.objectContaining({
        method: 'manual',
        amount: '129.00',
        status: 'succeeded',
        manual_reference: `exchange:${exchange.number}`,
      }),
    ]);
    // No money moved: the original payment is untouched.
    expect(original.payment.charge_status).toBe('full');
  });

  it('AC-F18-24: an exchange to a cheaper variant (99.00) is covered and 30.00 is refunded', async () => {
    const jacket = await product(['129.00', '99.00']);
    const [medium, small] = jacket.variants as [string, string];
    const order = await deliveredOrder(jacket.productId, medium, '129.00');
    const made = await receivedExchange(order, small);
    const done = ok<ReturnOut>(await post(`/return/${made.id}/complete`, {}));
    const exchange = await getOrder(done.exchange_order_id as string);
    expect(exchange.payment).toMatchObject({
      exchange_credit_tender: '99.00',
      amount_due: '0.00',
      charge_status: 'full',
    });
    expect(exchange.payment.payment_due_at).toBeNull();
    const original = await getOrder(order.id);
    expect(original.refunds).toHaveLength(2);
    expect(original.refunds).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ method: 'manual', amount: '99.00', status: 'succeeded' }),
        expect.objectContaining({
          method: 'original_payment',
          amount: '30.00',
          status: 'succeeded',
        }),
      ]),
    );
  });

  it('BR-F18-51: the exchange variant is required and must be of the same product', async () => {
    const jacket = await product(['129.00']);
    const other = await product(['129.00']);
    const order = await deliveredOrder(jacket.productId, jacket.variants[0] as string, '129.00');
    const line = {
      order_line_id: order.line,
      quantity: 1,
      reason_code: 'size_too_small',
      resolution: 'exchange',
    };
    const missing = await post('/return', { order_id: order.id, lines: [line] });
    expect(missing.status).toBe(422);
    expect(errorOf(missing)?.field).toBe('lines.0.exchange_variant_id');
    const foreign = await post('/return', {
      order_id: order.id,
      lines: [{ ...line, exchange_variant_id: other.variants[0] }],
    });
    expect(errorOf(foreign)).toMatchObject({
      code: 'RESOLUTION_NOT_ALLOWED',
      field: 'lines.0.exchange_variant_id',
      details: { reason: 'exchange_other_product' },
    });
  });

  it('prices the exchange at the current price without promotions (§8.13)', async () => {
    const jacket = await product(['129.00', '149.00']);
    const [medium, large] = jacket.variants as [string, string];
    const order = await deliveredOrder(jacket.productId, medium, '129.00');
    // A catalogue promotion for everything in the channel (the last test: it stays active).
    const promotion = ok<{ id: string }>(
      await app.call(writer, 'POST', '/promotion', {
        name: uniqueName('Jackets −50 %'),
        type: 'catalogue',
        rules: [
          {
            reward_type: 'item_discount',
            reward_value_type: 'percentage',
            reward_value: 50,
            catalogue_predicate: { field: 'on_sale', op: 'eq', value: false },
            channels: [{ channel_id: pl.id }],
          },
        ],
      }),
      201,
    );
    ok(await app.call(writer, 'POST', `/promotion/${promotion.id}/activate`, {}));
    const made = await receivedExchange(order, large);
    const done = ok<ReturnOut>(await post(`/return/${made.id}/complete`, {}));
    const exchange = await getOrder(done.exchange_order_id as string);
    expect(exchange.totals.total.gross).toBe('149.00');
    expect(exchange.payment.amount_due).toBe('20.00');
  });
});
