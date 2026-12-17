import { newId } from '@commerce/db';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { CheckoutModule } from '../src/checkout/checkout.module.js';
import { uniqueName, type Json } from './support/catalog-app.js';
import {
  ADDRESS,
  ok,
  startCheckoutApp,
  variantOf,
  type CheckoutBody,
  type CheckoutTestApp,
  type Made,
} from './support/checkout-app.js';

/**
 * F15.9 payments coupling with the real F16 module: the checkout as a payment target,
 * `prepare_for_payment` refusing a checkout with blocking problems, the cached payment statuses
 * (`on_payment_status_changed`), completion against a charge recorded on the checkout and an
 * offline bank transfer whose reference names the order after completion.
 */

type Completed = { order: { id: string; number: string }; checkout: CheckoutBody };
type Payment = { authorize_status: string; charge_status: string; charged: string };
type Transaction = {
  id: string;
  order_id?: string | null;
  payment_reference: string | null;
  amounts: Record<string, string>;
};

let t: CheckoutTestApp;
let tee: Made;
let courier: string;
let transfer: string;

const errorOf = (result: { body: Json }) =>
  (result.body['errors'] as { code: string; details?: Json }[] | undefined)?.[0];

async function ready(): Promise<CheckoutBody> {
  const checkout = await t.create({
    email: 'pay@example.com',
    shipping_address: ADDRESS,
    lines: [{ variant_id: variantOf(tee), quantity: 1 }],
  });
  return ok(await t.sf(`/checkout/${checkout.id}/delivery`, { option_id: courier }));
}

const initialize = (checkoutId: string) =>
  t.sf('/payment/transaction-initialize', {
    checkout_id: checkoutId,
    payment_method_id: transfer,
    idempotency_key: newId(),
  });

beforeAll(async () => {
  t = await startCheckoutApp('checkout-payments', {}, [
    'shipping:read',
    'shipping:write',
    'channels:read',
    'channels:write',
    'payments:read',
    'payments:write',
    'payments:mark_as_paid',
    'orders:read',
    'discounts:read',
    'discounts:write',
    'discounts:publish',
    'orders:write',
  ]);
  const zone = ok<{ id: string }>(
    await t.call('POST', '/shipping-zone', {
      name: uniqueName('Bosnia and Herzegovina'),
      countries: [{ country: 'BA' }],
      channel_ids: [t.ba.id],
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
  const bank = ok<{ id: string }>(
    await t.call('POST', '/payment-gateway', {
      name: 'Bank transfer',
      kind: 'manual',
      manual_settings: {
        method_type: 'bank_transfer',
        instructions_markdown: 'Transfer {{amount}} {{currency}} quoting {{payment_reference}}.',
        bank_account: {
          account_holder: 'ACME d.o.o.',
          iban: 'BA391290079401028494',
          bic: 'UNCRBA22',
        },
        payment_reference_template: 'ORDER-{order_number}',
        due_days: 7,
      },
    }),
    201,
  ).id;
  transfer = ok<{ id: string }>(
    await t.call('POST', '/channel-payment-method', {
      channel_id: t.ba.id,
      gateway_id: bank,
      method_type: 'bank_transfer',
      display_name: 'Bank transfer',
    }),
    201,
  ).id;
  await t.settings({ require_billing_address: 'never' });
  // Stock is not under test here: an untracked product never blocks.
  tee = await t.product('Tee', '49.00', {
    variants: [
      {
        sku: `PAY-${newId().slice(0, 8)}`,
        track_inventory: false,
        channel_listings: [{ channel: t.ba.id, price: '49.00' }],
      },
    ],
  });
}, 240_000);
afterAll(() => t.app.stop());

describe('prepare_for_payment (§9.3)', () => {
  it('refuses a checkout with blocking problems', async () => {
    const checkout = await t.create({ lines: [{ variant_id: variantOf(tee), quantity: 1 }] });
    const refused = await initialize(checkout.id);
    expect(errorOf(refused)?.code).toBe('CHECKOUT_NOT_READY_FOR_PAYMENT');
    expect(JSON.stringify(errorOf(refused)?.details)).toContain('EMAIL_REQUIRED');
  });
});

describe('payments and completion', () => {
  it('caches the statuses of a charge on the checkout and completes against it', async () => {
    const checkout = await ready();
    const charged = ok<Transaction>(
      await t.call('POST', '/payment-transaction/create-manual', {
        checkout_id: checkout.id,
        method_type: 'cash_on_delivery',
        amount: '56.00',
        reference: 'CASH-1',
        reason: 'Paid in the shop',
      }),
    );
    const read = ok<CheckoutBody & { payment: Payment }>(await t.sf(`/checkout/${checkout.id}`));
    expect(read.payment).toMatchObject({ charge_status: 'full', charged: '56.00' });

    const done = ok<Completed>(await t.sf(`/checkout/${checkout.id}/complete`, {}));
    const moved = ok<Transaction & { order_id: string | null }>(
      await t.call('GET', `/payment-transaction/${charged.id}`),
    );
    expect(moved.order_id).toBe(done.order.id);
    const order = ok<{ payment?: { charge_status?: string }; charge_status?: string }>(
      await t.call('GET', `/order/${done.order.id}`),
    );
    expect(JSON.stringify(order)).toContain('"charge_status":"full"');
  });

  it('completes on an offline bank transfer and names the order in its reference', async () => {
    const checkout = await ready();
    const outcome = ok<{ transaction: Transaction }>(await initialize(checkout.id));
    expect(outcome.transaction.amounts['charge_pending']).toBe('56.00');

    const done = ok<Completed>(await t.sf(`/checkout/${checkout.id}/complete`, {}));
    const moved = ok<Transaction>(
      await t.call('GET', `/payment-transaction/${outcome.transaction.id}`),
    );
    expect(moved.payment_reference).toBe(`ORDER-${done.order.number.replace(/^#/, '')}`);
  });

  it('F18.2: a single-use voucher reserved at payment start and completion lands on the order', async () => {
    const code = `ONCE${newId().slice(0, 6)}`.toUpperCase();
    const voucher = ok<{ id: string }>(
      await t.call('POST', '/voucher', {
        name: uniqueName('Once'),
        type: 'entire_order',
        reward_value_type: 'percentage',
        reward_value: '10',
        usage_limit: 1,
        channel_listings: [{ channel_id: t.ba.id }],
        code,
      }),
      201,
    );
    ok(await t.call('POST', `/voucher/${voucher.id}/activate`));
    const checkout = await ready();
    const applied = ok(await t.sf(`/checkout/${checkout.id}/promo-codes`, { code }));
    expect(applied.totals.order_discount).toBe('4.90');
    // Payment start reserves the code (F13 §8.16); completion reserves it again, then commits.
    ok<{ transaction: Transaction }>(await initialize(checkout.id));
    const done = ok<Completed>(await t.sf(`/checkout/${checkout.id}/complete`, {}));
    const order = ok<{
      discounts: { source: string; voucher_code: string | null; amount: string; scope: string }[];
      totals: { total: { gross: string } };
      payment: { charge_basis: string; store_credit_tender: string };
    }>(await t.call('GET', `/order/${done.order.id}`));
    expect(order.discounts).toEqual([
      expect.objectContaining({
        source: 'voucher',
        voucher_code: code,
        amount: '4.90',
        scope: 'order',
      }),
    ]);
    expect(order.totals.total.gross).toBe('51.10');
    expect(order.payment).toMatchObject({ charge_basis: '51.10', store_credit_tender: '0.00' });
    // The single use is spent: another checkout cannot apply it.
    const next = await ready();
    const refused = await t.sf(`/checkout/${next.id}/promo-codes`, { code });
    expect(refused.status).toBeGreaterThanOrEqual(400);
  });
});

describe('automatic completion (§8.9)', () => {
  const tick = () => t.app.app.get(CheckoutModule).autoCompleteTick();
  const charge = (checkoutId: string, amount: string) =>
    t.call('POST', '/payment-transaction/create-manual', {
      checkout_id: checkoutId,
      method_type: 'cash_on_delivery',
      amount,
      reference: `CASH-${newId().slice(0, 6)}`,
      reason: 'Paid by phone',
    });
  const eventsFor = async (type: string, checkoutId: string) =>
    (await t.app.eventsOf(type)).filter((row) => (row.data as Json)['checkout_id'] === checkoutId);

  it('AC-F15-12: a fully paid checkout the shopper left is completed by the job', async () => {
    const checkout = await ready();
    ok(await charge(checkout.id, '56.00'));
    expect(await eventsFor('checkout.fully_paid', checkout.id)).toHaveLength(1);
    await tick();
    const read = ok(await t.call('GET', `/checkout/${checkout.id}`));
    expect(read.status).toBe('completed');
    const completed = await eventsFor('checkout.completed', checkout.id);
    expect(completed).toHaveLength(1);
    expect(completed[0]?.data).toMatchObject({ completed_by: 'auto' });
    // Another tick does nothing more.
    await tick();
    expect(await eventsFor('checkout.completed', checkout.id)).toHaveLength(1);
  });

  it('a failed automatic completion stops retrying and emits checkout.completion_failed', async () => {
    const checkout = await ready();
    ok(await charge(checkout.id, '56.00'));
    // The cart grows after the payment: the payment no longer covers it.
    ok(
      await t.sf(`/checkout/${checkout.id}/lines`, {
        lines: [{ variant_id: variantOf(tee), quantity: 1 }],
      }),
    );
    await tick();
    const read = ok(await t.call('GET', `/checkout/${checkout.id}`));
    expect(read.status).toBe('active');
    const failed = await eventsFor('checkout.completion_failed', checkout.id);
    expect(failed).toHaveLength(1);
    expect(failed[0]?.data).toMatchObject({ auto: true, code: 'CHECKOUT_NOT_FULLY_PAID' });
    await tick();
    expect(await eventsFor('checkout.completion_failed', checkout.id)).toHaveLength(1);
  });
});

describe('checkout.complete (admin, §9.4)', () => {
  it('staff complete an unpaid checkout only with the override and orders:write', async () => {
    const checkout = await ready();
    const unpaid = await t.call('POST', `/checkout/${checkout.id}/complete`, {});
    expect(errorOf(unpaid)?.code).toBe('CHECKOUT_NOT_FULLY_PAID');

    // A key with checkouts:write but without orders:write may not override.
    const clerk = await t.app.seedKey(['checkouts:read', 'checkouts:write']);
    const denied = await t.app.call(clerk, 'POST', `/checkout/${checkout.id}/complete`, {
      payment_requirement_override: 'none',
    });
    expect(denied.status).toBe(403);
    expect(errorOf(denied)?.code).toBe('PERMISSION_DENIED');

    const done = ok<Completed & { checkout: { status: string } }>(
      await t.call('POST', `/checkout/${checkout.id}/complete`, {
        payment_requirement_override: 'none',
        expected_total_gross: '56.00',
      }),
    );
    expect(done.checkout.status).toBe('completed');
    const completed = (await t.app.eventsOf('checkout.completed')).filter(
      (row) => (row.data as Json)['checkout_id'] === checkout.id,
    );
    expect(completed[0]?.data).toMatchObject({ completed_by: 'staff' });
    const order = ok<{ payment: { charge_status: string; amount_due: string } }>(
      await t.call('GET', `/order/${done.order.id}`),
    );
    expect(order.payment).toMatchObject({ charge_status: 'none', amount_due: '56.00' });

    const again = ok<Completed & { already_completed: boolean }>(
      await t.call('POST', `/checkout/${checkout.id}/complete`, {}),
    );
    expect(again.already_completed).toBe(true);
    expect(again.order.id).toBe(done.order.id);
  });
});
