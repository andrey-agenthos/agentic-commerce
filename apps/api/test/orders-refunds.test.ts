import { decodePublicId, encodePublicId } from '@commerce/contracts';
import { db, newId, sql } from '@commerce/db';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { EventContext } from '../src/attributes/support.js';
import { insertOrder } from '../src/orders/create.js';
import { OrderPaymentStatuses } from '../src/orders/payment-bridge.js';
import type { OrderRefundCredits } from '../src/orders/ports.js';
import { lineRefundAmount, ratioOf } from '../src/orders/refunds.js';
import { ordId } from '../src/orders/support.js';
import { parseAmount } from '../src/payments/money.js';
import { OrderPaymentService } from '../src/payments/order-payments.js';
import { resolvePaymentsDependencies } from '../src/payments/ports.js';
import { PaymentLedger } from '../src/payments/transactions.js';
import { errorOf, startCatalogApp, type CatalogApp, type Json } from './support/catalog-app.js';
import {
  MemoryPayments,
  ObservedReleases,
  ORDER_TEST_PERMISSIONS,
  numbering,
  ok,
  orderWorld,
} from './support/order-fixtures.js';

/**
 * F18.9 refunds: the §8.12.1 cumulative proportional line shares (AC-F18-05, property-based for
 * AC-F18-42), shipping refunds (AC-F18-06), caps (AC-F18-07), the split over transactions and the
 * pending → succeeded execution (AC-F18-08), failures with retry and reroute, granted refunds,
 * gift card and manual methods, and cancellation refunds through the real refund service.
 */

/** F13 gift cards and store credit, observed. */
class ObservedCredits implements OrderRefundCredits {
  readonly calls: { kind: string; amount: bigint; target?: string }[] = [];
  creditStoreCredit(_context: EventContext, input: { amount: bigint }) {
    this.calls.push({ kind: 'store_credit', amount: input.amount });
    return Promise.resolve({ transactionId: newId() });
  }
  refundToGiftCard(_context: EventContext, input: { amount: bigint; target: string }) {
    this.calls.push({ kind: 'gift_card', amount: input.amount, target: input.target });
    return Promise.resolve({ giftCardId: newId() });
  }
}

const payments = new MemoryPayments();
const credits = new ObservedCredits();
const deps = {
  numbering: { numbering: () => Promise.resolve(numbering) },
  now: () => new Date(),
  payments,
  credits,
  discounts: new ObservedReleases(),
};

type RefundBody = {
  id: string;
  status: string;
  method: string;
  amount: string;
  tax_amount: string;
  amount_net: string;
  shipping_amount: string;
  is_settlement: boolean;
  gift_card_id: string | null;
  lines: {
    order_line_id: string;
    quantity: number;
    amount: string;
    tax_amount: string;
    is_cancellation: boolean;
  }[];
  transaction_allocations: { transaction_id: string; amount: string; status: string }[];
};
type OrderBody = {
  status: string;
  lines: {
    id: string;
    quantity_refunded: number;
    quantity_cancelled: number;
    total_price: { gross: string };
  }[];
  payment: Record<string, string | null>;
  refunds: RefundBody[];
  available_actions: string[];
};

let app: CatalogApp;
let admin: string;
let world: ReturnType<typeof orderWorld>;

const get = (url: string) => app.call(admin, 'GET', url);
const post = (url: string, body: Json = {}) => app.call(admin, 'POST', url, body);
const refund = (body: Json) => post('/order-refund', body);
const timeline = async (orderId: string) =>
  ok<{ items: { type: string; data: Json }[] }>(await get(`/order/${orderId}/timeline`)).items;

/** Marks every open unit of the order fulfilled (fulfillments are F18.6's tests). */
const fulfilAll = (orderUuid: string) =>
  app.inEnvironment(() =>
    db.execute(
      sql`update order_line set quantity_fulfilled = quantity - quantity_cancelled where order_id = ${orderUuid}`,
    ),
  );

/**
 * A real `payment_transaction` of the order (manual, F16.6), so refunds can reference it; what it
 * can refund and the provider's answers are played by MemoryPayments.
 */
const pay = async (orderUuid: string, amount: string) => {
  const made = ok<{ id: string }>(
    await post('/payment-transaction/create-manual', {
      order_id: ordId(orderUuid),
      method_type: 'cash_on_delivery',
      amount,
      reason: 'Test payment',
    }),
  );
  return payments.pay(orderUuid, amount, 'Visa •4242', decodePublicId('txn', made.id));
};

/** F16 reports late results: the order's payment-status callback. */
const callback = (orderUuid: string) =>
  app.inEnvironment(() => new OrderPaymentStatuses(deps).orderStatusChanged(orderUuid));

beforeAll(async () => {
  app = await startCatalogApp({ slug: 'orders-refunds', orders: deps });
  admin = await app.seedKey([
    ...ORDER_TEST_PERMISSIONS,
    'gift_cards:write',
    'store_credit:write',
    'payments:write',
    'payments:mark_as_paid',
    'payments:refund',
  ]);
  world = orderWorld(app, () => admin, deps);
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
}, 240_000);

afterAll(async () => {
  await app.stop();
});

describe('§8.12.1 line shares (pure)', () => {
  it('AC-F18-05: three single units of 100.00 are 33.33, 33.34, 33.33 and tax adds up', () => {
    const state = {
      total: parseAmount('100'),
      tax: parseAmount('18.70'),
      units: 3,
      refundedUnits: 0,
      refundedAmount: 0n,
      refundedTax: 0n,
    };
    const amounts: bigint[] = [];
    const taxes: bigint[] = [];
    for (let i = 0; i < 3; i += 1) {
      const share = lineRefundAmount(state, 1, 2);
      amounts.push(share.gross);
      taxes.push(share.tax);
      state.refundedUnits += 1;
      state.refundedAmount += share.gross;
      state.refundedTax += share.tax;
    }
    expect(amounts).toEqual([parseAmount('33.33'), parseAmount('33.34'), parseAmount('33.33')]);
    expect(taxes.reduce((a, b) => a + b, 0n)).toBe(parseAmount('18.70'));
  });

  it('AC-F18-42: any partition of the units sums exactly to the line total and tax', () => {
    let seed = 42;
    const random = () => {
      seed = (seed * 1103515245 + 12345) % 2147483648;
      return seed / 2147483648;
    };
    for (let run = 0; run < 500; run += 1) {
      const n = 1 + Math.floor(random() * 12);
      const places = random() < 0.2 ? 0 : 2;
      const step = 10n ** BigInt(4 - places);
      const total = BigInt(Math.floor(random() * 100_000)) * step;
      const tax = ((total * BigInt(Math.floor(random() * 25))) / 100n / step) * step;
      const state = { total, tax, units: n, refundedUnits: 0, refundedAmount: 0n, refundedTax: 0n };
      while (state.refundedUnits < n) {
        const k = 1 + Math.floor(random() * (n - state.refundedUnits));
        const share = lineRefundAmount(state, k, places);
        expect(share.gross >= 0n).toBe(true);
        expect(share.gross % step).toBe(0n);
        state.refundedUnits += k;
        state.refundedAmount += share.gross;
        state.refundedTax += share.tax;
      }
      expect(state.refundedAmount).toBe(total);
      expect(state.refundedTax).toBe(tax);
    }
    expect(ratioOf(parseAmount('10'), 1n, 3n, 2)).toBe(parseAmount('3.33'));
    expect(ratioOf(parseAmount('-10'), 2n, 3n, 2)).toBe(parseAmount('-6.67'));
  });
});

describe('order_refund.create (§8.12, §8.12.4)', () => {
  it('AC-F18-05: refunds 1 + 1 + 1 units of a 100.00 line through the original payment', async () => {
    const channel = await world.channel([]);
    const order = await world.order(channel, [{ quantity: 3, unitGross: '33.3333' }], false);
    // A line of exactly 100.00 with 18.70 tax (after an order discount, say).
    await app.inEnvironment(async () => {
      await db.execute(sql`update order_line set total_price_gross_amount = 100, tax_amount = 18.70,
        total_price_net_amount = 81.30 where order_id = ${order.uuid}`);
      await db.execute(sql`update sales_order set total_gross_amount = 100, total_net_amount = 81.30,
        total_tax_amount = 18.70 where id = ${order.uuid}`);
    });
    await fulfilAll(order.uuid);
    await pay(order.uuid, '100.00');

    const amounts: string[] = [];
    const taxes: number[] = [];
    for (let i = 0; i < 3; i += 1) {
      const body = ok<RefundBody>(
        await refund({
          order_id: order.id,
          lines: [{ order_line_id: order.lines[0], quantity: 1 }],
          reason_code: 'damaged',
        }),
        201,
      );
      expect(body).toMatchObject({ status: 'succeeded', method: 'original_payment' });
      amounts.push(body.amount);
      taxes.push(Number(body.tax_amount));
    }
    expect(amounts).toEqual(['33.33', '33.34', '33.33']);
    expect(taxes.reduce((a, b) => a + b, 0)).toBeCloseTo(18.7, 2);

    const body = ok<OrderBody>(await get(`/order/${order.id}`));
    expect(body.lines[0]?.quantity_refunded).toBe(3);
    expect(body.payment).toMatchObject({
      total_refunded: '100.00',
      refund_status: 'full',
      charge_status: 'full',
      total_charged: '0.00',
      charge_basis: '0.00',
    });
    expect(body.refunds).toHaveLength(3);
    const refunded = (await app.eventsOf('order.refunded')).filter(
      (e) => e.subject_id === order.uuid,
    );
    expect(refunded).toHaveLength(3);
    expect((refunded[2]?.data as Json)['is_full']).toBe(true);
    const types = (await timeline(order.id)).map((event) => event.type);
    expect(types).toContain('refund_granted');
    expect(types).toContain('refund_succeeded');

    // Nothing left: every unit is refunded.
    expect(
      errorOf(
        await refund({
          order_id: order.id,
          lines: [{ order_line_id: order.lines[0], quantity: 1 }],
        }),
      )?.code,
    ).toBe('REFUND_UNFULFILLED_USE_CANCEL');
  });

  it('AC-F18-06: shipping refunds once; then SHIPPING_COSTS_ALREADY_GRANTED', async () => {
    const channel = await world.channel([]);
    const placed = await app.inEnvironment(async () => {
      return insertOrder(
        deps,
        {
          requestId: 'req_test',
          principal: { actor: { type: 'system', id: null } },
          environmentId: app.env.id,
          environmentKind: 'production',
        },
        {
          channelId: channel.uuid,
          channelCode: 'OR',
          currency: 'BAM',
          shippingNet: '11.3740',
          shippingGross: '13.9900',
          lines: [
            { productName: 'Tee', quantity: 1, unitPriceGross: '50.0000', unitPriceNet: '40.6504' },
          ],
        },
      );
    });
    const orderId = ordId(placed.id);
    await pay(placed.id, '63.99');
    const body = ok<RefundBody>(
      await refund({ order_id: orderId, include_shipping: true, reason_code: 'shipping_delay' }),
      201,
    );
    expect(body).toMatchObject({ amount: '13.99', shipping_amount: '13.99', status: 'succeeded' });
    expect(Number(body.tax_amount)).toBeCloseTo(2.62, 2);
    const again = errorOf(await refund({ order_id: orderId, include_shipping: true }));
    expect(again?.code).toBe('SHIPPING_COSTS_ALREADY_GRANTED');
  });

  it('AC-F18-07: more than the transactions can return is AMOUNT_GREATER_THAN_AVAILABLE', async () => {
    const channel = await world.channel([]);
    const order = await world.order(channel, [{ quantity: 1, unitGross: '100.0000' }], false);
    await pay(order.uuid, '50.00');
    const error = errorOf(
      await refund({ order_id: order.id, adjustment_amount: '80', reason_code: 'goodwill' }),
    );
    expect(error).toMatchObject({ code: 'AMOUNT_GREATER_THAN_AVAILABLE' });
    expect(parseAmount(String(error?.details?.['available']))).toBe(parseAmount('50'));
    // And more than the order is worth, whatever the method.
    const over = errorOf(
      await refund({ order_id: order.id, adjustment_amount: '120', method: 'manual' }),
    );
    expect(over?.code).toBe('AMOUNT_GREATER_THAN_AVAILABLE');

    const unpaid = await world.order(channel, [{ quantity: 1, unitGross: '10.0000' }], false);
    expect(errorOf(await refund({ order_id: unpaid.id, adjustment_amount: '5' }))?.code).toBe(
      'NOTHING_TO_REFUND',
    );
    expect(
      errorOf(
        await refund({
          order_id: unpaid.id,
          lines: [{ order_line_id: unpaid.lines[0], quantity: 1 }],
          method: 'manual',
        }),
      )?.code,
    ).toBe('REFUND_UNFULFILLED_USE_CANCEL');
  });

  it('AC-F18-08: 120 over 100 + 50 is 50 (newer) + 70, succeeded only after both', async () => {
    const channel = await world.channel([]);
    const order = await world.order(channel, [{ quantity: 1, unitGross: '150.0000' }], false);
    const older = await pay(order.uuid, '100.00');
    const newer = await pay(order.uuid, '50.00');

    const preview = ok(
      await post('/order-refund/calculate', { order_id: order.id, adjustment_amount: '120' }),
    );
    expect(preview['allocations']).toEqual([
      expect.objectContaining({ amount: '50.00', available: '50.00' }),
      expect.objectContaining({ amount: '70.00', available: '100.00' }),
    ]);
    const proportional = ok(
      await post('/order-refund/calculate', {
        order_id: order.id,
        adjustment_amount: '120',
        split_mode: 'proportional',
      }),
    );
    expect(
      (proportional['allocations'] as { amount: string }[]).map((a) => a.amount).sort(),
    ).toEqual(['40.00', '80.00']);

    payments.outcomes = ['success', 'pending'];
    const created = ok<RefundBody>(
      await refund({ order_id: order.id, adjustment_amount: '120', reason_code: 'goodwill' }),
      201,
    );
    expect(created.status).toBe('pending');
    expect(created.transaction_allocations).toEqual([
      expect.objectContaining({ amount: '50.00', status: 'succeeded' }),
      expect.objectContaining({ amount: '70.00', status: 'pending' }),
    ]);
    const [first, second] = created.transaction_allocations;
    expect(decodePublicId('txn', first?.transaction_id ?? '')).toBe(newer);
    expect(decodePublicId('txn', second?.transaction_id ?? '')).toBe(older);
    let body = ok<OrderBody>(await get(`/order/${order.id}`));
    expect(body.payment).toMatchObject({ total_refund_pending: '120.00', total_refunded: '0.00' });

    const refundUuid = decodePublicId('rfd', created.id) as string;
    payments.resolve(refundUuid, 'succeeded');
    await callback(order.uuid);
    body = ok<OrderBody>(await get(`/order/${order.id}`));
    expect(body.refunds[0]).toMatchObject({ status: 'succeeded' });
    expect(body.payment).toMatchObject({
      total_refunded: '120.00',
      refund_status: 'partial',
      charge_status: 'full',
      total_charged: '30.00',
    });
  });

  it('a failed part can be retried, or the refund rerouted', async () => {
    const channel = await world.channel([]);
    const order = await world.order(channel, [{ quantity: 1, unitGross: '80.0000' }], false);
    await pay(order.uuid, '80.00');
    payments.outcomes = ['failure'];
    const failed = ok<RefundBody>(
      await refund({ order_id: order.id, adjustment_amount: '30', reason_code: 'goodwill' }),
      201,
    );
    expect(failed.status).toBe('failed');
    expect((await timeline(order.id)).map((e) => e.type)).toContain('refund_failed');
    expect(
      (await app.eventsOf('order.refund.failed')).some((e) => e.subject_id === order.uuid),
    ).toBe(true);
    const retried = ok<RefundBody>(await post(`/order-refund/${failed.id}/retry`));
    expect(retried.status).toBe('succeeded');
    expect(retried.transaction_allocations.map((a) => a.status)).toEqual(['failed', 'succeeded']);

    payments.outcomes = ['failure'];
    const second = ok<RefundBody>(
      await refund({ order_id: order.id, adjustment_amount: '20', reason_code: 'goodwill' }),
      201,
    );
    const rerouted = ok<RefundBody>(
      await post(`/order-refund/${second.id}/retry`, { reroute_failed_to: 'manual' }),
    );
    expect(rerouted).toMatchObject({ status: 'succeeded', method: 'manual' });
    expect(errorOf(await post(`/order-refund/${second.id}/retry`))?.code).toBe('STATE_TRANSITION');
    const body = ok<OrderBody>(await get(`/order/${order.id}`));
    expect(body.payment).toMatchObject({ total_refunded: '50.00', total_charged: '50.00' });
  });

  it('a granted refund is updated, executed or cancelled', async () => {
    const channel = await world.channel([]);
    const order = await world.order(channel, [{ quantity: 2, unitGross: '25.0000' }], false);
    await fulfilAll(order.uuid);
    await pay(order.uuid, '50.00');
    const granted = ok<RefundBody>(
      await refund({
        order_id: order.id,
        lines: [{ order_line_id: order.lines[0], quantity: 1 }],
        execute: false,
        idempotency_key: `grant-${order.uuid}`,
      }),
      201,
    );
    expect(granted.status).toBe('granted');
    const again = ok<RefundBody>(
      await refund({
        order_id: order.id,
        lines: [{ order_line_id: order.lines[0], quantity: 1 }],
        execute: false,
        idempotency_key: `grant-${order.uuid}`,
      }),
      201,
    );
    expect(again.id).toBe(granted.id);
    let body = ok<OrderBody>(await get(`/order/${order.id}`));
    expect(body.payment).toMatchObject({ total_granted_refund: '25.00', total_refunded: '0.00' });

    ok(
      await app.call(admin, 'PATCH', `/order-refund/${granted.id}`, {
        reason: 'Customer called',
      }),
    );
    // The granted unit is not refundable twice.
    expect(
      errorOf(
        await refund({
          order_id: order.id,
          lines: [{ order_line_id: order.lines[0], quantity: 2 }],
        }),
      )?.code,
    ).toBe('REFUND_UNFULFILLED_USE_CANCEL');
    const executed = ok<RefundBody>(await post(`/order-refund/${granted.id}/execute`));
    expect(executed.status).toBe('succeeded');
    expect(errorOf(await post(`/order-refund/${granted.id}/execute`))?.code).toBe(
      'STATE_TRANSITION',
    );

    const other = ok<RefundBody>(
      await refund({
        order_id: order.id,
        lines: [{ order_line_id: order.lines[0], quantity: 1 }],
        execute: false,
      }),
      201,
    );
    const cancelled = ok<RefundBody>(await post(`/order-refund/${other.id}/cancel`));
    expect(cancelled.status).toBe('cancelled');
    body = ok<OrderBody>(await get(`/order/${order.id}`));
    expect(body.lines[0]?.quantity_refunded).toBe(1);
    expect(body.payment).toMatchObject({ total_granted_refund: '25.00', refund_status: 'partial' });
  });

  it('gift card, store credit and manual methods', async () => {
    const channel = await world.channel([]);
    const order = await world.order(channel, [{ quantity: 1, unitGross: '60.0000' }], false);
    await pay(order.uuid, '60.00');
    const card = ok<RefundBody>(
      await refund({ order_id: order.id, adjustment_amount: '10', method: 'gift_card' }),
      201,
    );
    expect(card).toMatchObject({ status: 'succeeded', method: 'gift_card' });
    expect(card.gift_card_id).toMatch(/^gcd_/);
    expect(credits.calls.at(-1)).toMatchObject({
      kind: 'gift_card',
      amount: parseAmount('10'),
      target: 'new',
    });
    expect(
      errorOf(await refund({ order_id: order.id, adjustment_amount: '10', method: 'store_credit' }))
        ?.code,
    ).toBe('STORE_CREDIT_REQUIRES_CUSTOMER');

    const manual = ok<RefundBody>(
      await post('/order-refund/record-manual', {
        order_id: order.id,
        amount: '15',
        manual_reference: 'Bank transfer 2026-12-16',
      }),
    );
    expect(manual).toMatchObject({ status: 'succeeded', method: 'manual', amount: '15.00' });
    const body = ok<OrderBody>(await get(`/order/${order.id}`));
    // Gift card and manual refunds leave the card payment charged.
    expect(body.payment).toMatchObject({
      total_refunded: '25.00',
      total_charged: '60.00',
      charge_status: 'full',
    });
    const limited = await app.seedKey(['orders:read', 'orders:refund']);
    const denied = await app.call(limited, 'POST', '/order-refund', {
      order_id: order.id,
      adjustment_amount: '5',
      method: 'gift_card',
    });
    expect(errorOf(denied)?.code).toBe('PERMISSION_DENIED');
  });
});

describe('cancellation refunds (§8.8 with F18.9)', () => {
  it('AC-F18-09: cancelling 1 of 2 paid units refunds 50.00 as a cancellation line', async () => {
    const channel = await world.channel([]);
    const order = await world.order(
      channel,
      [{ quantity: 2, unitGross: '50.0000', unitNet: '40.6504' }],
      false,
    );
    await pay(order.uuid, '100.00');
    const body = ok<OrderBody>(
      await post(`/order/${order.id}/cancel-lines`, {
        lines: [{ order_line_id: order.lines[0], quantity: 1 }],
      }),
    );
    expect(body.refunds).toHaveLength(1);
    expect(body.refunds[0]).toMatchObject({
      status: 'succeeded',
      amount: '50.00',
      is_settlement: true,
      lines: [expect.objectContaining({ quantity: 1, amount: '50.00', is_cancellation: true })],
    });
    expect(body.lines[0]?.quantity_refunded).toBe(0);
    expect(body.payment).toMatchObject({
      charge_status: 'full',
      charge_basis: '50.00',
      total_charged: '50.00',
      refund_status: 'partial',
    });
  });

  it('a full cancellation refunds what was charged', async () => {
    const channel = await world.channel([]);
    const order = await world.order(channel, [{ quantity: 1, unitGross: '40.0000' }], false);
    await pay(order.uuid, '40.00');
    const body = ok<OrderBody>(
      await post(`/order/${order.id}/cancel`, { reason: 'customer_request' }),
    );
    expect(body.status).toBe('cancelled');
    expect(body.refunds[0]).toMatchObject({ status: 'succeeded', amount: '40.00' });
    expect(body.payment).toMatchObject({ refund_status: 'full', total_charged: '0.00' });
  });
});

describe('F16 side of the refund contract (order-payments.ts)', () => {
  it('reports the refunds recorded for a granted refund and skips manual transactions', async () => {
    const channel = await world.channel([]);
    const order = await world.order(channel, [{ quantity: 1, unitGross: '90.0000' }], false);
    const transaction = await pay(order.uuid, '90.00');
    const granted = ok<RefundBody>(
      await refund({ order_id: order.id, adjustment_amount: '30', execute: false }),
      201,
    );
    ok(
      await post(`/payment-transaction/${encodePublicId('txn', transaction)}/record-refund`, {
        amount: '30',
        reference: 'RET-1',
        granted_refund_id: granted.id,
      }),
    );
    const paymentDeps = resolvePaymentsDependencies();
    const service = new OrderPaymentService(paymentDeps, new PaymentLedger(paymentDeps));
    const refundUuid = decodePublicId('rfd', granted.id) as string;
    const executions = await app.inEnvironment(() => service.refundExecutions(refundUuid));
    expect(executions).toEqual([
      {
        transactionId: transaction,
        requestEventId: null,
        amount: parseAmount('30'),
        status: 'succeeded',
        pspReference: 'RET-1',
        failureReason: null,
      },
    ]);
    // A manual (cash) transaction is refunded offline, not through a provider.
    expect(await app.inEnvironment(() => service.refundable(order.uuid))).toEqual([]);
  });
});
