import { encodePublicId } from '@commerce/contracts';
import { db, newId, schema, sql } from '@commerce/db';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { EventContext } from '../src/attributes/support.js';
import { insertOrder, type OrderSnapshot } from '../src/orders/create.js';
import { paymentFigures } from '../src/orders/payment-status.js';
import {
  LateBoundOrderPayments,
  type OrderPaymentRequest,
  type StoreNumbering,
} from '../src/orders/ports.js';
import { ordId } from '../src/orders/support.js';
import { parseAmount } from '../src/payments/money.js';
import type { ActionResponse, PaymentAppExtensions } from '../src/payments/ports.js';
import { errorOf, startCatalogApp, type CatalogApp, type Json } from './support/catalog-app.js';

/**
 * F18.3 payment aggregation: F16 transactions drive the order's charge basis, amount due and
 * statuses (§8.3), `order.paid` once (AC-F18-03), tenders reduce the charge basis (AC-F18-04),
 * auto-confirmation on payment (§8.5), and the capture / void / mark as paid operations.
 */

const numbering: StoreNumbering = {
  formats: {
    order: { format: '{seq}', start: 5001, reset: 'never', scope: 'environment' },
    draft_order: { format: 'D-{seq}', start: 1, reset: 'never', scope: 'environment' },
    invoice: { format: 'FV/{seq}', start: 1, reset: 'never', scope: 'environment' },
    credit_note: { format: 'KOR/{seq}', start: 1, reset: 'never', scope: 'environment' },
    return: { format: 'R-{seq:4}', start: 1, reset: 'never', scope: 'environment' },
    fulfillment: { format: '{order_number}-{seq}', start: 1, reset: 'per_order', scope: 'order' },
  },
  timeZone: 'Europe/Sarajevo',
  nonProductionPrefix: null,
};

/** The F16 port with `mark_as_paid` observed (manual transactions arrive with F16.6). */
class ObservedPayments extends LateBoundOrderPayments {
  readonly marked: { orderId: string; amount: bigint; reference: string }[] = [];
  override markAsPaid(
    _context: EventContext,
    input: { orderId: string; amount: bigint; reference: string },
  ): Promise<OrderPaymentRequest> {
    this.marked.push(input);
    return Promise.resolve({ transactionId: newId(), amount: input.amount, status: 'success' });
  }
}
const payments = new ObservedPayments();

const calls: string[] = [];
const extensions: PaymentAppExtensions = {
  gatewayInitializeSession: () => Promise.reject(new Error('unused')),
  transactionInitializeSession: () => Promise.reject(new Error('unused')),
  transactionProcessSession: () => Promise.reject(new Error('unused')),
  transactionActionRequested: (_gateway, action) => {
    calls.push(action);
    const result = `${action.toUpperCase()}_SUCCESS` as NonNullable<ActionResponse>['result'];
    return Promise.resolve({ result, psp_reference: `PSP-${String(calls.length)}` });
  },
};

let app: CatalogApp;
let admin: string;
let channel: { uuid: string; id: string };
let gateway: string;

const deps = {
  numbering: { numbering: () => Promise.resolve(numbering) },
  now: () => new Date(),
  payments,
};

// eslint-disable-next-line @typescript-eslint/no-unnecessary-type-parameters -- the caller names the body shape
const ok = <T = Json>(result: { status: number; body: Json }, status = 200): T => {
  expect(result.status, JSON.stringify(result.body)).toBe(status);
  return result.body as unknown as T;
};
const post = (url: string, body: Json = {}) => app.call(admin, 'POST', url, body);
const get = (url: string) => app.call(admin, 'GET', url);

type OrderBody = {
  status: string;
  paid_at: string | null;
  payment: Record<string, string | null>;
  available_actions: string[];
};

async function place(gross: string, extra: Partial<OrderSnapshot> = {}) {
  const order = await app.inEnvironment(() =>
    insertOrder(
      deps,
      {
        requestId: 'req_test',
        principal: { actor: { type: 'system', id: null } },
        environmentId: app.env.id,
        environmentKind: 'production',
      },
      {
        channelId: channel.uuid,
        channelCode: 'PAY',
        currency: 'BAM',
        customerEmail: 'ana@example.com',
        shippingNet: '8.5470',
        shippingGross: '10.0000',
        lines: [
          {
            productName: 'Linen shirt',
            sku: 'SHIRT-M',
            quantity: 1,
            unitPriceNet: gross,
            unitPriceGross: gross,
          },
        ],
        ...extra,
      },
    ),
  );
  return { uuid: order.id, id: ordId(order.id) };
}

const transaction = async (orderId: string, type: string, amount: string) =>
  ok<{ id: string }>(
    await post('/transaction', {
      order_id: orderId,
      gateway_id: gateway,
      method_type: 'card',
      name: 'Visa •4242',
      events: [{ type, amount }],
    }),
    201,
  );

const timelineTypes = async (orderId: string) =>
  ok<{ items: { type: string; data: Json }[] }>(await get(`/order/${orderId}/timeline`)).items;

beforeAll(async () => {
  app = await startCatalogApp({
    slug: 'orders-payments',
    orders: deps,
    payments: { extensions, retryDelaysMs: [0, 0] },
  });
  channel = await app.seedChannel('PAY', 'BAM');
  admin = await app.seedKey([
    'orders:read',
    'orders:write',
    'orders:settings',
    'channels:read',
    'payments:read',
    'payments:write',
    'payments:capture',
    'payments:mark_as_paid',
  ]);
  const id = newId();
  await app.inEnvironment(() =>
    db.insert(schema.paymentGatewayConfig).values({
      id,
      environment_id: app.env.id,
      name: 'App PSP',
      kind: 'app',
      provider_key: 'app:psp',
      app_id: newId(),
      app_gateway_id: 'psp.gateway',
      mode: 'live',
      supported_method_types: ['card'],
      capabilities: {
        authorize: true,
        charge: true,
        refund: true,
        void: true,
        partial_capture: true,
        multiple_captures: true,
      },
    }),
  );
  gateway = encodePublicId('pgc', id);
}, 180_000);

afterAll(async () => {
  await app.stop();
});

describe('F18.3 payment aggregation (§8.3)', () => {
  it('computes the statuses from the charge basis (pure)', () => {
    const order = {
      status: 'unfulfilled',
      total_gross_amount: '100.0000',
      gift_card_tender_amount: '0',
      store_credit_tender_amount: '0',
      total_refunded_amount: '0',
    } as Parameters<typeof paymentFigures>[0];
    const at = (charged: string, authorized = '0') =>
      paymentFigures(order, { charged: parseAmount(charged), authorized: parseAmount(authorized) });
    expect(at('0')).toMatchObject({ chargeStatus: 'none', authorizeStatus: 'none' });
    expect(at('40', '60')).toMatchObject({ chargeStatus: 'partial', authorizeStatus: 'full' });
    expect(at('100')).toMatchObject({ chargeStatus: 'full', amountDue: 0n });
    expect(at('120')).toMatchObject({ chargeStatus: 'overcharged', amountDue: parseAmount('-20') });
    // E16: covered by tenders, nothing to charge.
    const tendered = { ...order, gift_card_tender_amount: '100.0000' };
    expect(paymentFigures(tendered, { charged: 0n, authorized: 0n })).toMatchObject({
      chargeBasis: 0n,
      chargeStatus: 'full',
      authorizeStatus: 'full',
    });
    const cancelled = { ...order, status: 'cancelled' as const };
    expect(
      paymentFigures(cancelled, { charged: parseAmount('100'), authorized: 0n }),
    ).toMatchObject({ chargeBasis: 0n, chargeStatus: 'overcharged' });
  });

  it('AC-F18-03: a full charge sets paid_at, amount due 0 and emits order.paid once', async () => {
    const order = await place('176.7900');
    await transaction(order.id, 'charge_success', '186.79');
    const body = ok<OrderBody>(await get(`/order/${order.id}`));
    expect(body.payment).toMatchObject({
      charge_status: 'full',
      authorize_status: 'full',
      total_charged: '186.79',
      charge_basis: '186.79',
      amount_due: '0.00',
      payment_method_summary: 'Visa •4242',
    });
    expect(body.paid_at).not.toBeNull();
    // A second transaction event that changes nothing does not emit order.paid again.
    await transaction(order.id, 'authorization_failure', '5.00');
    const paid = (await app.eventsOf('order.paid')).filter((e) => e.subject_id === order.uuid);
    expect(paid).toHaveLength(1);
    const types = (await timelineTypes(order.id)).map((event) => event.type);
    expect(types).toContain('payment_charged');
    expect(types).toContain('fully_paid');
  });

  it('AC-F18-04: gift card tender reduces the charge basis; the card charge makes it full', async () => {
    const order = await place('176.7900');
    await app.inEnvironment(() =>
      db.execute(
        sql`update sales_order set gift_card_tender_amount = 150 where id = ${order.uuid}`,
      ),
    );
    await transaction(order.id, 'charge_success', '20.00');
    let body = ok<OrderBody>(await get(`/order/${order.id}`));
    expect(body.payment).toMatchObject({
      charge_basis: '36.79',
      charge_status: 'partial',
      amount_due: '16.79',
    });
    await transaction(order.id, 'charge_success', '16.79');
    body = ok<OrderBody>(await get(`/order/${order.id}`));
    expect(body.payment).toMatchObject({ charge_status: 'full', amount_due: '0.00' });
  });

  it('overcharge is reported on the timeline', async () => {
    const order = await place('90.0000');
    await transaction(order.id, 'charge_success', '120.00');
    const body = ok<OrderBody>(await get(`/order/${order.id}`));
    expect(body.payment).toMatchObject({ charge_status: 'overcharged', amount_due: '-20.00' });
    expect((await timelineTypes(order.id)).map((event) => event.type)).toContain('overcharged');
  });

  it('§8.5: an unconfirmed order waiting for payment confirms itself when authorized', async () => {
    ok(
      await app.call(admin, 'PATCH', `/channel/${channel.id}/order-settings`, {
        auto_confirm_requires_payment: true,
      }),
    );
    const order = await place('90.0000');
    expect(ok<OrderBody>(await get(`/order/${order.id}`)).status).toBe('unconfirmed');
    await transaction(order.id, 'authorization_success', '100.00');
    const body = ok<OrderBody>(await get(`/order/${order.id}`));
    expect(body.status).toBe('unfulfilled');
    expect(body.payment).toMatchObject({ authorize_status: 'full', charge_status: 'none' });
    const confirmed = (await app.eventsOf('order.confirmed')).filter(
      (event) => event.subject_id === order.uuid,
    );
    expect(confirmed).toHaveLength(1);
    const timeline = await timelineTypes(order.id);
    expect(timeline.find((event) => event.type === 'confirmed')?.data).toMatchObject({
      mode: 'auto',
    });
    ok(
      await app.call(admin, 'PATCH', `/channel/${channel.id}/order-settings`, {
        auto_confirm_requires_payment: false,
      }),
    );
  });
});

describe('F18.3 payment operations', () => {
  it('captures the authorization up to the amount due', async () => {
    const order = await place('90.0000');
    await transaction(order.id, 'authorization_success', '100.00');
    let body = ok<OrderBody>(await get(`/order/${order.id}`));
    expect(body.available_actions).toEqual(
      expect.arrayContaining(['capture', 'void', 'mark_as_paid']),
    );
    body = ok<OrderBody>(await post(`/order/${order.id}/capture`));
    expect(calls.at(-1)).toBe('charge');
    expect(body.payment).toMatchObject({
      charge_status: 'full',
      total_charged: '100.00',
      total_authorized: '0.00',
      amount_due: '0.00',
    });
    const types = (await timelineTypes(order.id)).map((event) => event.type);
    expect(types).toEqual(expect.arrayContaining(['payment_charge_requested', 'payment_charged']));
    expect(errorOf(await post(`/order/${order.id}/capture`))?.code).toBe('NOTHING_TO_CAPTURE');
  });

  it('AC-F18-14 (capture): a hold blocks capture', async () => {
    const order = await place('90.0000');
    await transaction(order.id, 'authorization_success', '100.00');
    await app.inEnvironment(() =>
      db.execute(
        sql`update sales_order set is_on_hold = true, hold_reason = 'risk_review' where id = ${order.uuid}`,
      ),
    );
    expect(errorOf(await post(`/order/${order.id}/capture`))?.code).toBe('ORDER_ON_HOLD');
    await app.inEnvironment(() =>
      db.execute(
        sql`update sales_order set is_on_hold = false, hold_reason = null where id = ${order.uuid}`,
      ),
    );
    ok(await post(`/order/${order.id}/capture`));
  });

  it('voids the remaining authorizations', async () => {
    const order = await place('90.0000');
    await transaction(order.id, 'authorization_success', '60.00');
    const body = ok<OrderBody>(await post(`/order/${order.id}/void`));
    expect(calls.at(-1)).toBe('cancel');
    expect(body.payment).toMatchObject({ total_authorized: '0.00', authorize_status: 'none' });
    expect((await timelineTypes(order.id)).map((event) => event.type)).toContain('payment_voided');
    expect(errorOf(await post(`/order/${order.id}/void`))?.code).toBe('NOTHING_TO_VOID');
  });

  it('marks an order as paid for the amount due, and refuses when disabled or paid', async () => {
    const order = await place('90.0000');
    ok(await post(`/order/${order.id}/mark-as-paid`, { reference: 'SB-2026-0042' }));
    expect(payments.marked.at(-1)).toMatchObject({
      orderId: order.uuid,
      amount: parseAmount('100'),
      reference: 'SB-2026-0042',
    });
    const marked = (await timelineTypes(order.id)).find((event) => event.type === 'marked_as_paid');
    expect(marked?.data).toMatchObject({
      amount: '100.0000',
      transaction_reference: 'SB-2026-0042',
    });

    const paid = await place('90.0000');
    await transaction(paid.id, 'charge_success', '100.00');
    expect(errorOf(await post(`/order/${paid.id}/mark-as-paid`, { reference: 'X' }))?.code).toBe(
      'NOTHING_DUE',
    );

    ok(
      await app.call(admin, 'PATCH', `/channel/${channel.id}/order-settings`, {
        allow_mark_as_paid: false,
      }),
    );
    expect(errorOf(await post(`/order/${order.id}/mark-as-paid`, { reference: 'X' }))?.code).toBe(
      'MARK_AS_PAID_DISABLED',
    );
    ok(
      await app.call(admin, 'PATCH', `/channel/${channel.id}/order-settings`, {
        allow_mark_as_paid: true,
      }),
    );
  });
});
