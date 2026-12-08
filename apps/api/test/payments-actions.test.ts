import { encodePublicId } from '@commerce/contracts';
import { db, eq, newId, schema } from '@commerce/db';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { CapturePolicies } from '../src/payments/action.handlers.js';
import { parseAmount } from '../src/payments/money.js';
import type {
  ActionResponse,
  GrantedRefund,
  OrderRefunds,
  PaymentAppExtensions,
  PaymentStaffNotifier,
  PaymentTarget,
  PaymentTargets,
} from '../src/payments/ports.js';
import { uuidOf } from '../src/payments/support.js';
import { PaymentWebhooks, systemContext } from '../src/payments/webhooks.js';
import { startCatalogApp, type CatalogApp, type Json } from './support/catalog-app.js';

/**
 * F16.5 staff actions and capture policies: partial capture on fulfillment (AC-F16-10), the
 * authorization limit (AC-F16-11), granted refunds executed largest first (AC-F16-12), and
 * requests without a result flagged after 24 h and retried with the same key (AC-F16-13).
 */

const units = (value: string) => parseAmount(value);

let app: CatalogApp;
let admin: string;
let reader: string;
let channel: { uuid: string; id: string };
let gateway: string;
let now = new Date();
const targets = new Map<string, PaymentTarget>();
const refunds = new Map<string, GrantedRefund>();
const executed: { id: string; succeeded: bigint; pending: bigint; failed: bigint }[] = [];
const notified: { id: string; reason: string }[] = [];

type Call = { action: string; payload: Record<string, unknown> };
const calls: Call[] = [];
/** The app's answer: settle at once, or defer (null result, the app reports later). */
let answer: 'settle' | 'defer' = 'settle';

const fakeTargets: PaymentTargets = {
  checkout: () => Promise.resolve(null),
  order: (id) => Promise.resolve(targets.get(id) ?? null),
  prepareCheckoutForPayment: () => Promise.resolve({ amountDue: 0n, problems: [] }),
};
const extensions: PaymentAppExtensions = {
  gatewayInitializeSession: () => Promise.reject(new Error('unused')),
  transactionInitializeSession: () => Promise.reject(new Error('unused')),
  transactionProcessSession: () => Promise.reject(new Error('unused')),
  transactionActionRequested: (_gateway, action, payload) => {
    calls.push({ action, payload });
    if (answer === 'defer') return Promise.resolve({ result: null });
    const result = `${action.toUpperCase()}_SUCCESS` as NonNullable<ActionResponse>['result'];
    return Promise.resolve({ result, psp_reference: `PSP-${String(calls.length)}` });
  },
};
const orderRefunds: OrderRefunds = {
  get: (id) => Promise.resolve(refunds.get(id) ?? null),
  executionUpdated: (id, summary) => {
    executed.push({ id, ...summary });
    return Promise.resolve();
  },
};
const notifier: PaymentStaffNotifier = {
  attentionRequired: (transaction, reason) => {
    notified.push({ id: transaction.id, reason });
    return Promise.resolve();
  },
};

const post = (url: string, body: Json = {}, key = admin) => app.call(key, 'POST', url, body);
// eslint-disable-next-line @typescript-eslint/no-unnecessary-type-parameters -- the caller names the body shape
const ok = <T>(result: { status: number; body: Json }, status = 200): T => {
  expect(result.status, JSON.stringify(result.body)).toBe(status);
  return result.body as unknown as T;
};
const errorOf = (result: { body: Json }) =>
  (result.body['errors'] as { code: string; field?: string }[] | undefined)?.[0];

type Transaction = {
  id: string;
  state: string;
  attention_required: boolean;
  amounts: Record<string, string>;
  events: { id: string; type: string }[];
};

function order(): { uuid: string; id: string } {
  const uuid = newId();
  targets.set(uuid, {
    kind: 'order',
    id: uuid,
    channelId: channel.uuid,
    currency: 'PLN',
    entitled: units('300'),
    billingCountry: 'PL',
    shippingCountry: 'PL',
    customerId: null,
    customerGroupIds: [],
    deliveryKind: 'shipping',
    status: 'unfulfilled',
    isCancelled: false,
  });
  return { uuid, id: encodePublicId('ord', uuid) };
}

async function transaction(orderId: string, type: string, amount: string): Promise<Transaction> {
  return ok<Transaction>(
    await post('/transaction', {
      order_id: orderId,
      gateway_id: gateway,
      method_type: 'card',
      events: [{ type, amount }],
    }),
    201,
  );
}

const get = async (id: string) =>
  ok<Transaction>(await app.call(admin, 'GET', `/payment-transaction/${id}`));

beforeAll(async () => {
  app = await startCatalogApp({
    slug: 'payments-actions',
    payments: {
      targets: fakeTargets,
      extensions,
      orderRefunds,
      notifier,
      retryDelaysMs: [0, 0],
      now: () => now,
    },
  });
  channel = await app.seedChannel('PLA', 'PLN');
  admin = await app.seedKey([
    'payments:read',
    'payments:write',
    'payments:capture',
    'payments:refund',
  ]);
  reader = await app.seedKey(['payments:read']);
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
  ok(
    await app.call(admin, 'PATCH', `/channel/${channel.id}/payment-settings`, {
      capture_trigger: 'on_fulfillment',
      partial_capture_on_partial_fulfillment: true,
      capture_shipping_with: 'first_fulfillment',
    }),
  );
}, 180_000);

afterAll(async () => {
  await app.stop();
});

describe('capture policies and staff capture', () => {
  it('AC-F16-10: the first partial fulfillment captures its value plus shipping', async () => {
    const target = order();
    const made = await transaction(target.id, 'authorization_success', '300');
    const policies = app.app.get(CapturePolicies, { strict: false });
    const outcomes = await app.inEnvironment(() =>
      policies.onFulfillment(systemContext(), {
        orderId: target.uuid,
        value: units('120'),
        shipping: units('15'),
        first: true,
        orderFulfilled: false,
      }),
    );
    expect(outcomes).toHaveLength(1);
    expect(outcomes[0]?.request).toMatchObject({ type: 'charge_request' });
    expect(parseAmount(outcomes[0]?.request.amount ?? '0')).toBe(units('135'));
    expect(calls.at(-1)).toMatchObject({
      action: 'charge',
      payload: { action: { amount: '135.00' } },
    });
    const after = await get(made.id);
    expect(after.amounts).toMatchObject({ authorized: '165.00', charged: '135.00' });
  });

  it('AC-F16-11: capturing more than authorized is refused', async () => {
    const made = await transaction(order().id, 'authorization_success', '300');
    const before = calls.length;
    const result = await post(`/payment-transaction/${made.id}/charge`, { amount: '350' });
    expect(errorOf(result)).toMatchObject({ code: 'AMOUNT_EXCEEDS_AUTHORIZED', field: 'amount' });
    expect(calls).toHaveLength(before);
    const captured = ok<Transaction>(
      await post(`/payment-transaction/${made.id}/charge`, { amount: '100' }),
    );
    expect(captured.amounts).toMatchObject({ authorized: '200.00', charged: '100.00' });
  });
});

describe('granted refunds', () => {
  it('AC-F16-12: a granted refund of 80 goes to the 100 transaction and F18 hears success', async () => {
    const target = order();
    const small = await transaction(target.id, 'charge_success', '50');
    const large = await transaction(target.id, 'charge_success', '100');
    const refundId = newId();
    refunds.set(refundId, {
      id: refundId,
      orderId: target.uuid,
      currency: 'PLN',
      amountToExecute: units('80'),
      reason: null,
    });
    const result = ok<{ executions: { transaction_id: string; amount: string; status: string }[] }>(
      await post('/payment/refund-for-granted-refund', {
        order_refund_id: encodePublicId('rfd', refundId),
      }),
    );
    expect(result.executions).toHaveLength(1);
    expect(result.executions[0]).toMatchObject({ transaction_id: large.id, status: 'success' });
    expect(parseAmount(result.executions[0]?.amount ?? '0')).toBe(units('80'));
    expect((await get(large.id)).amounts).toMatchObject({ charged: '20.00', refunded: '80.00' });
    expect((await get(small.id)).amounts).toMatchObject({ charged: '50.00', refunded: '0.00' });
    expect(executed.at(-1)).toEqual({
      id: refundId,
      succeeded: units('80'),
      pending: 0n,
      failed: 0n,
    });
  });

  it('refuses a granted refund it does not know', async () => {
    const missing = await post('/payment/refund-for-granted-refund', {
      order_refund_id: encodePublicId('rfd', newId()),
    });
    expect(missing.status).toBe(404);
  });
});

describe('requests without a result', () => {
  it('AC-F16-13: flagged after 24 h, notified, and retried with the same key', async () => {
    const made = await transaction(order().id, 'charge_success', '100');
    answer = 'defer';
    const pending = ok<Transaction>(
      await post(`/payment-transaction/${made.id}/refund`, { amount: '30' }),
    );
    expect(pending.amounts).toMatchObject({ refund_pending: '30.00', refunded: '0.00' });
    const request = pending.events.find((event) => event.type === 'refund_request');
    if (!request) throw new Error('no refund request');
    const firstKey = (calls.at(-1)?.payload['transaction'] as { idempotency_key: string })
      .idempotency_key;

    // Not yet 24 h: nothing flagged.
    const webhooks = app.app.get(PaymentWebhooks, { strict: false });
    now = new Date(Date.now() + 23 * 3_600_000);
    await webhooks.pollTick();
    expect((await get(made.id)).attention_required).toBe(false);

    now = new Date(Date.now() + 25 * 3_600_000);
    await webhooks.pollTick();
    const flagged = await get(made.id);
    expect(flagged.attention_required).toBe(true);
    expect(notified.filter((n) => n.id === made.id)).toHaveLength(1);
    expect((await app.eventsOf('payment.transaction.attention_required')).length).toBeGreaterThan(
      0,
    );
    now = new Date();

    // The retry needs the original action's permission.
    const denied = await post(
      `/payment-transaction/${made.id}/retry-request`,
      { event_id: request.id },
      reader,
    );
    expect(errorOf(denied)).toMatchObject({ code: 'PERMISSION_DENIED' });

    answer = 'settle';
    const retried = ok<Transaction>(
      await post(`/payment-transaction/${made.id}/retry-request`, { event_id: request.id }),
    );
    const secondKey = (calls.at(-1)?.payload['transaction'] as { idempotency_key: string })
      .idempotency_key;
    expect(secondKey).toBe(firstKey);
    expect(secondKey).toBe(request.id);
    expect(retried.amounts).toMatchObject({ refund_pending: '0.00', refunded: '30.00' });
    expect(retried.events.filter((event) => event.type === 'refund_request')).toHaveLength(1);

    const again = await post(`/payment-transaction/${made.id}/retry-request`, {
      event_id: request.id,
    });
    expect(errorOf(again)).toMatchObject({ code: 'REQUEST_NOT_PENDING' });
  });

  it('resolves a request by hand with a reason', async () => {
    const made = await transaction(order().id, 'authorization_success', '50');
    answer = 'defer';
    const pending = ok<Transaction>(await post(`/payment-transaction/${made.id}/cancel`, {}));
    answer = 'settle';
    const request = pending.events.find((event) => event.type === 'cancel_request');
    if (!request) throw new Error('no cancel request');
    const resolved = ok<Transaction>(
      await post(`/payment-transaction/${made.id}/resolve-manually`, {
        event_id: request.id,
        result: 'success',
        reason: 'Confirmed in the PSP dashboard',
      }),
    );
    expect(resolved.state).toBe('canceled');
  });
});

describe('authorization expiry warnings', () => {
  it('warns once when the authorization enters the warning window', async () => {
    const made = await transaction(order().id, 'authorization_success', '80');
    const id = uuidOf('txn', made.id) as string;
    await app.inEnvironment(() =>
      db
        .update(schema.paymentTransaction)
        .set({ authorization_expires_at: new Date(Date.now() + 10 * 3_600_000) })
        .where(eq(schema.paymentTransaction.id, id)),
    );
    const webhooks = app.app.get(PaymentWebhooks, { strict: false });
    const warned = async () =>
      (await app.eventsOf('payment.transaction.authorization_expiring')).filter(
        (event) => event.subject_id === id,
      ).length;
    await webhooks.expiryTick();
    await webhooks.expiryTick();
    expect(await warned()).toBe(1);
    const after = await get(made.id);
    expect(after.events.filter((event) => event.type === 'info')).toHaveLength(1);
    expect(after.attention_required).toBe(false);
  });
});
