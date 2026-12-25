import { encodePublicId } from '@commerce/contracts';
import { db, eq, schema, sql } from '@commerce/db';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { uniqueName, type Json } from './support/catalog-app.js';
import {
  ADDRESS,
  errorCode,
  ok,
  raw,
  startCheckoutApp,
  variantOf,
  type CheckoutTestApp,
  type Made,
} from './support/checkout-app.js';

/**
 * F18.16 storefront order API: an order by its link with masked or full details (AC-F18-37), the
 * signed-in shopper's order, and self-cancellation inside and after the window (AC-F18-38).
 */

type StorefrontOrder = {
  channel_id: string;
  id: string;
  number: string;
  status_label: string;
  customer_email: string | null;
  shipping_address: Json | null;
  full_details: boolean;
  lines: {
    quantity: number;
    quantity_cancelled: number;
    total_price: string;
    order_discount_allocated: string;
  }[];
  available_actions: { cancel: boolean; cancel_until: string | null };
  totals: { total: { gross: string } };
  discounts: { name: string; source: string; amount: string }[];
  invoices: { id: string; kind: string; number: string; issued_on: string }[];
  payment: { amount_due: string; gift_card_tender: string; store_credit_tender: string };
};
type Completed = { order: { id: string; number: string; token: string } };

let t: CheckoutTestApp;
let tee: Made;
let courier: string;

async function placed(token?: string): Promise<Completed['order']> {
  const checkout = await t.create(
    {
      ...(token ? {} : { email: 'guest.order@example.com' }),
      shipping_address: ADDRESS,
      lines: [{ variant_id: variantOf(tee), quantity: 1 }],
    },
    token,
  );
  const options = token ? { token } : {};
  ok(await t.sf(`/checkout/${checkout.id}/delivery`, { option_id: courier }, options));
  return ok<Completed>(await t.sf(`/checkout/${checkout.id}/complete`, {}, options)).order;
}

beforeAll(async () => {
  t = await startCheckoutApp('orders-storefront', {}, [
    'shipping:read',
    'shipping:write',
    'channels:read',
    'channels:write',
    'warehouses:read',
    'warehouses:write',
    'inventory:read',
    'inventory:adjust',
    'orders:read',
    'orders:settings',
  ]);
  const warehouseId = ok<{ id: string }>(
    await t.call('POST', '/warehouse', {
      name: uniqueName('Banja Luka'),
      address: {
        street_address_1: 'Kralja Petra I 1',
        city: 'Banja Luka',
        postal_code: '78000',
        country: 'BA',
      },
    }),
    201,
  ).id;
  ok(
    await t.call('POST', '/channel-warehouse/assign', {
      channel_id: t.ba.id,
      warehouse_ids: [warehouseId],
    }),
  );
  const zone = ok<{ id: string }>(
    await t.call('POST', '/shipping-zone', {
      name: uniqueName('Bosnia and Herzegovina'),
      countries: [{ country: 'BA' }],
      channel_ids: [t.ba.id],
      warehouse_ids: [warehouseId],
    }),
    201,
  ).id;
  courier = ok<{ id: string }>(
    await t.call('POST', '/shipping-method', {
      shipping_zone_id: zone,
      name: 'Courier',
      rate_type: 'flat',
      channel_listings: [{ channel_id: t.ba.id, price: '7.00' }],
    }),
    201,
  ).id;
  await t.settings({ require_billing_address: 'never', completion_payment_requirement: 'none' });
  ok(
    await t.call('PATCH', `/channel/${t.ba.id}/order-settings`, {
      customer_cancel_window_minutes: 30,
    }),
  );
  tee = await t.product('Tee', '49.00');
  ok(
    await t.call('POST', '/inventory/adjust', {
      items: [
        {
          variant_id: variantOf(tee),
          warehouse_id: warehouseId,
          set_quantity: 20,
          reason_code: 'count_correction',
        },
      ],
    }),
  );
}, 240_000);
afterAll(() => t.app.stop());

/** Moves the order's placed_at back by `minutes` (the clock of AC-F18-38). */
async function placedAgo(orderId: string, minutes: number) {
  await t.app.inEnvironment(() =>
    db.execute(sql`update sales_order
      set placed_at = now() - make_interval(mins => ${minutes})
      where id = ${raw('ord', orderId)}::uuid`),
  );
}

describe('order by link (AC-F18-37)', () => {
  it('masks addresses unless the email matches', async () => {
    const order = await placed();
    const masked = ok<StorefrontOrder>(await t.sf(`/orders/by-token/${order.token}`));
    expect(masked.channel_id).toMatch(/^chn_/);
    expect(masked.lines[0]).toHaveProperty('thumbnail_asset_id', null);
    expect(masked.id).toBe(order.id);
    expect(masked.full_details).toBe(false);
    expect(masked.customer_email).toBe('g***@example.com');
    expect(masked.shipping_address?.['street_address_1']).toBe('***');
    expect(masked.shipping_address?.['city']).toBe(ADDRESS.city);

    const full = ok<StorefrontOrder>(
      await t.sf(`/orders/by-token/${order.token}?email=Guest.Order%40example.com`),
    );
    expect(full.full_details).toBe(true);
    expect(full.shipping_address?.['street_address_1']).toBe(ADDRESS.street_address_1);
    expect(full.status_label).toBe('processing');

    const unknown = await t.sf(`/orders/by-token/${'x'.repeat(32)}`);
    expect(unknown.status).toBe(404);
  });
});

describe('invoices of the order (F18.13)', () => {
  it('lists documents with a file and gives them to the shopper only', async () => {
    const order = await placed();
    const environmentId = t.app.env.id;
    const [invoice] = await t.app.inEnvironment(() =>
      db
        .insert(schema.orderInvoice)
        .values(
          (['issued', 'voided', 'issued'] as const).map((status, index) => ({
            environment_id: environmentId,
            order_id: raw('ord', order.id),
            kind: index === 2 ? ('proforma' as const) : ('invoice' as const),
            status,
            number: `SF-${String(index)}`,
            issued_on: '2026-12-25',
            provider: 'external_url' as const,
            currency: 'BAM',
            // The proforma has no file yet.
            external_url: index === 2 ? null : 'https://books.example.com/1.pdf',
          })),
        )
        .returning(),
    );
    const id = encodePublicId('oin', invoice?.id ?? '');
    const masked = ok<StorefrontOrder>(await t.sf(`/orders/by-token/${order.token}`));
    expect(masked.invoices).toEqual([]);
    const email = 'guest.order@example.com';
    const full = ok<StorefrontOrder>(await t.sf(`/orders/by-token/${order.token}?email=${email}`));
    expect(full.invoices).toEqual([
      { id, kind: 'invoice', number: 'SF-0', issued_on: '2026-12-25' },
    ]);

    const download = (body: Json) => t.sf('/orders/invoice-download', { invoice_id: id, ...body });
    expect(ok(await download({ token: order.token, email }))).toEqual({
      url: 'https://books.example.com/1.pdf',
      expires_at: null,
    });
    expect((await download({ token: order.token })).status).toBe(404);
    const other = await placed();
    expect((await download({ token: other.token, email })).status).toBe(404);
    // Without the link it takes the signed-in customer of the order.
    expect((await download({})).status).toBe(401);
  });
});

describe('what was paid how (F18 §9.11, the order confirmation)', () => {
  it('names the order discounts and shows the tenders and the amount left to pay', async () => {
    const order = await placed();
    // The placed facts of a checkout that used 5,00 of points and 20,00 of store credit.
    await t.app.inEnvironment(async () => {
      const id = raw('ord', order.id);
      const [row] = await db
        .select({ environment_id: schema.salesOrder.environment_id })
        .from(schema.salesOrder)
        .where(eq(schema.salesOrder.id, id));
      await db.insert(schema.orderDiscount).values([
        {
          environment_id: row?.environment_id ?? '',
          order_id: id,
          scope: 'order',
          source: 'loyalty',
          discount_class: 'order',
          name: 'Olymp Klub',
          value_type: 'fixed',
          value: '5.00',
          amount: '5.00',
          currency: 'BAM',
        },
        {
          environment_id: row?.environment_id ?? '',
          order_id: id,
          scope: 'order',
          source: 'promotion',
          discount_class: 'order',
          name: 'Zero',
          value_type: 'fixed',
          value: '0',
          amount: '0',
          currency: 'BAM',
        },
      ]);
      await db.execute(sql`update order_line set order_discount_allocated_amount = 5
        where order_id = ${id}::uuid`);
      await db.execute(sql`update sales_order
        set store_credit_tender_amount = 20, amount_due = total_gross_amount - 20
        where id = ${id}::uuid`);
    });
    const seen = ok<StorefrontOrder>(await t.sf(`/orders/by-token/${order.token}`));
    expect(seen.discounts).toEqual([{ name: 'Olymp Klub', source: 'loyalty', amount: '5.00' }]);
    expect(Number(seen.lines[0]?.order_discount_allocated)).toBe(5);
    expect(Number(seen.payment.store_credit_tender)).toBe(20);
    expect(Number(seen.payment.gift_card_tender)).toBe(0);
    expect(Number(seen.payment.amount_due)).toBe(Number(seen.totals.total.gross) - 20);
  });
});

describe('my orders and self-cancellation (AC-F18-38)', () => {
  it('shows the signed-in shopper their own order only', async () => {
    const me = await t.shopper();
    const order = await placed(me.token);
    const mine = ok<StorefrontOrder>(
      await t.sf(`/customer/me/orders/${order.id}`, undefined, { token: me.token }),
    );
    expect(mine.full_details).toBe(true);
    expect(mine.available_actions.cancel).toBe(true);
    const other = await t.shopper();
    const foreign = await t.sf(`/customer/me/orders/${order.id}`, undefined, {
      token: other.token,
    });
    expect(foreign.status).toBe(404);
  });

  it('cancels 10 minutes after placing and refuses at 31 minutes', async () => {
    const early = await placed();
    await placedAgo(early.id, 10);
    const wrongEmail = await t.sf('/orders/cancel', {
      token: early.token,
      email: 'someone@example.com',
    });
    expect(wrongEmail.status).toBe(404);
    const cancelled = ok<StorefrontOrder>(
      await t.sf('/orders/cancel', { token: early.token, email: 'guest.order@example.com' }),
    );
    expect(cancelled.status_label).toBe('cancelled');
    expect(cancelled.lines[0]?.quantity_cancelled).toBe(1);
    const admin = ok<{ status: string; cancel_reason: string }>(
      await t.call('GET', `/order/${early.id}`),
    );
    expect(admin).toMatchObject({ status: 'cancelled', cancel_reason: 'customer_request' });

    const late = await placed();
    await placedAgo(late.id, 31);
    const closed = await t.sf('/orders/cancel', {
      token: late.token,
      email: 'guest.order@example.com',
    });
    expect(errorCode(closed)).toBe('CANCEL_WINDOW_CLOSED');
    const view = ok<StorefrontOrder>(await t.sf(`/orders/by-token/${late.token}`));
    expect(view.available_actions.cancel).toBe(false);
  });
});
