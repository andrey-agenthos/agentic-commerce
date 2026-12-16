import { encodePublicId } from '@commerce/contracts';
import { db, newId, runInScope, schema } from '@commerce/db';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { generateToken } from '../src/api-keys/token.js';
import { recompute, type LedgerEvent, type PaymentStatuses } from '../src/payments/ledger.js';
import { renderReference } from '../src/payments/manual-settings.js';
import { parseAmount } from '../src/payments/money.js';
import { OfflinePayments } from '../src/payments/offline.js';
import type {
  GrantedRefund,
  OrderRefunds,
  PaymentStatusListener,
  PaymentTarget,
  PaymentTargets,
} from '../src/payments/ports.js';
import { systemContext } from '../src/payments/webhooks.js';
import { startCatalogApp, type CatalogApp, type Json } from './support/catalog-app.js';

/**
 * F16.6 offline payments: bank transfer at checkout with instructions and a reference rendered
 * again for the order, mark as paid (AC-F16-14, BR-F16-31), partial and over payments (E17),
 * cash on delivery canceled when the order is (BR-F16-32, E18), manual refunds (§8.8) and manual
 * transactions.
 */

const units = (value: string) => parseAmount(value);
const DAY = 86_400_000;

let app: CatalogApp;
let admin: string;
let reader: string;
let pk: string;
let channel: { uuid: string; id: string };
let strict: { uuid: string; id: string };
let transfer: string;
let cod: string;
let strictTransfer: string;
const now = new Date('2026-12-02T10:00:00.000Z');
const targets = new Map<string, PaymentTarget>();
const orderStatuses = new Map<string, PaymentStatuses>();
const refunds = new Map<string, GrantedRefund>();
const executed: { id: string; succeeded: bigint }[] = [];

const fakeTargets: PaymentTargets = {
  checkout: (id) => Promise.resolve(targets.get(id) ?? null),
  order: (id) => Promise.resolve(targets.get(id) ?? null),
  prepareCheckoutForPayment: (id) =>
    Promise.resolve({ amountDue: targets.get(id)?.entitled ?? 0n, problems: [] }),
};
const statuses: PaymentStatusListener = {
  checkoutStatusChanged: () => Promise.resolve(),
  orderStatusChanged: (id, value) => {
    orderStatuses.set(id, value);
    return Promise.resolve();
  },
};
const orderRefunds: OrderRefunds = {
  get: (id) => Promise.resolve(refunds.get(id) ?? null),
  executionUpdated: (id, summary) => {
    executed.push({ id, succeeded: summary.succeeded });
    return Promise.resolve();
  },
};

const post = (url: string, body: Json = {}, key = admin) => app.call(key, 'POST', url, body);
const shop = (url: string, body: Json) => app.call(pk, 'POST', url, body, 'storefront');
// eslint-disable-next-line @typescript-eslint/no-unnecessary-type-parameters -- the caller names the body shape
const ok = <T>(result: { status: number; body: Json }, status = 200): T => {
  expect(result.status, JSON.stringify(result.body)).toBe(status);
  return result.body as unknown as T;
};
const errorOf = (result: { body: Json }) =>
  (result.body['errors'] as { code: string; field?: string; details?: Json }[] | undefined)?.[0];

type Transaction = {
  id: string;
  state: string;
  kind?: string;
  payment_reference: string | null;
  payment_due_at: string | null;
  available_actions: string[];
  method_details: Json;
  amounts: Record<string, string>;
  events: { type: string; source?: string; psp_reference?: string | null; amount: string }[];
};
type Outcome = {
  transaction: Transaction;
  event: { type: string } | null;
  action: { type: string; data: Json } | null;
  pending: boolean;
};

function target(kind: 'checkout' | 'order', entitled: string, extra: Partial<PaymentTarget> = {}) {
  const uuid = newId();
  targets.set(uuid, {
    kind,
    id: uuid,
    channelId: channel.uuid,
    currency: 'PLN',
    entitled: units(entitled),
    billingCountry: 'PL',
    shippingCountry: 'PL',
    customerId: null,
    customerGroupIds: [],
    deliveryKind: 'shipping',
    status: kind === 'checkout' ? 'active' : 'unfulfilled',
    isCancelled: false,
    ...extra,
  });
  return { uuid, id: encodePublicId(kind === 'checkout' ? 'chk' : 'ord', uuid) };
}

const getTxn = async (id: string) =>
  ok<Transaction>(await app.call(admin, 'GET', `/payment-transaction/${id}`));

async function payOffline(methodId: string, kind: 'checkout' | 'order', entitled: string) {
  const made = target(kind, entitled, { number: kind === 'order' ? '2001' : null });
  const outcome = ok<Outcome>(
    await shop('/payment/transaction-initialize', {
      [kind === 'checkout' ? 'checkout_id' : 'order_id']: made.id,
      payment_method_id: methodId,
      idempotency_key: newId(),
    }),
  );
  return { target: made, outcome };
}

beforeAll(async () => {
  app = await startCatalogApp({
    slug: 'payments-offline',
    payments: { targets: fakeTargets, statuses, orderRefunds, now: () => now },
  });
  channel = await app.seedChannel('PLO', 'PLN');
  strict = await app.seedChannel('PLP', 'PLN');
  admin = await app.seedKey([
    'payments:read',
    'payments:write',
    'payments:capture',
    'payments:refund',
    'payments:mark_as_paid',
  ]);
  reader = await app.seedKey(['payments:read']);
  const generated = generateToken('publishable', 'live');
  await runInScope({ kind: 'organization', organizationId: app.orgId }, () =>
    db.insert(schema.apiKey).values({
      id: newId(),
      organization_id: app.orgId,
      store_id: app.env.storeId,
      environment_id: app.env.id,
      kind: 'publishable',
      mode: 'live',
      name: `storefront-${generated.hint}`,
      token_prefix: generated.prefix as 'pk_live_',
      token_hint: generated.hint,
      secret_hash: null,
      hash_key_id: null,
      publishable_token: generated.token,
      permissions: null,
      status: 'active',
    }),
  );
  pk = generated.token;

  const bank = ok<{ id: string }>(
    await post('/payment-gateway', {
      name: 'Bank transfer',
      kind: 'manual',
      manual_settings: {
        method_type: 'bank_transfer',
        instructions_markdown:
          'Transfer {{amount}} {{currency}} to {{iban}} within {{due_days}} days, quoting {{payment_reference}}.',
        bank_account: {
          account_holder: 'ACME d.o.o.',
          iban: 'PL61109010140000071219812874',
          bic: 'WBKPPLPP',
        },
        payment_reference_template: 'ORDER-{order_number}',
        due_days: 7,
      },
    }),
    201,
  ).id;
  const cash = ok<{ id: string }>(
    await post('/payment-gateway', {
      name: 'Cash on delivery',
      kind: 'manual',
      manual_settings: {
        method_type: 'cash_on_delivery',
        instructions_markdown: 'Pay the courier on delivery.',
      },
    }),
    201,
  ).id;
  const method = async (channelId: string, gatewayId: string, type: string, name: string) =>
    ok<{ id: string }>(
      await post('/channel-payment-method', {
        channel_id: channelId,
        gateway_id: gatewayId,
        method_type: type,
        display_name: name,
      }),
      201,
    ).id;
  transfer = await method(channel.id, bank, 'bank_transfer', 'Bank transfer');
  cod = await method(channel.id, cash, 'cash_on_delivery', 'Cash on delivery');
  strictTransfer = await method(strict.id, bank, 'bank_transfer', 'Bank transfer');
  ok(
    await app.call(admin, 'PATCH', `/channel/${strict.id}/payment-settings`, {
      require_proof_for_mark_as_paid: true,
    }),
  );
}, 180_000);

afterAll(async () => {
  await app.stop();
});

describe('reference rendering (§5.1.3)', () => {
  it('fills the placeholders and keeps SEPA characters within 35', () => {
    const context = {
      orderNumber: '#1042',
      orderId: 'ord_01ABCDEFGH',
      checkoutId: null,
      customerId: null,
      now,
      random: () => 'ZX42QP',
    };
    expect(renderReference('ORDER-{order_number}', context)).toBe('ORDER-1042');
    expect(renderReference('{yyyy}/{order_id_short}/{random6}', context)).toBe(
      '2026/ABCDEFGH/ZX42QP',
    );
    expect(renderReference('X'.repeat(40), context)).toHaveLength(35);
  });

  it('a cancel naming an offline charge request settles it (BR-F16-32)', () => {
    const at = (s: number) => new Date(now.getTime() + s * 1000);
    const event = (id: string, type: LedgerEvent['type'], related: string | null, s: number) => ({
      id,
      type,
      amount: units('100'),
      psp_reference: null,
      related_event_id: related,
      occurred_at: at(s),
      created_at: at(s),
    });
    const result = recompute([
      event('a', 'charge_request', null, 1),
      event('b', 'charge_action_required', 'a', 2),
      event('c', 'cancel_success', 'a', 3),
    ]);
    expect(result).toMatchObject({ chargePending: 0n, canceled: units('100'), state: 'canceled' });
  });
});

describe('bank transfer (AC-F16-14)', () => {
  it('shows instructions, renders the order reference, completes unpaid and is marked paid', async () => {
    const { target: checkout, outcome } = await payOffline(transfer, 'checkout', '300');
    expect(outcome.pending).toBe(false);
    expect(outcome.event?.type).toBe('charge_action_required');
    expect(outcome.action?.type).toBe('display_info');
    expect(outcome.transaction.state).toBe('action_required');
    expect(outcome.transaction.amounts['charge_pending']).toBe('300.00');
    const reference = outcome.transaction.payment_reference as string;
    expect(reference).toMatch(/^ORDER-/);
    expect(outcome.action?.data).toMatchObject({
      payment_reference: reference,
      bank_account: { iban: 'PL61109010140000071219812874' },
      instructions: `Transfer 300.00 PLN to PL61109010140000071219812874 within 7 days, quoting ${reference}.`,
    });

    // The checkout completes unpaid: the offline amount covers it, charge_status stays none.
    const offline = app.app.get(OfflinePayments, { strict: false });
    const order = target('order', '300', { number: '1042' });
    const statusesAtCompletion = await app.inEnvironment(() =>
      offline.reassignToOrder(checkout.uuid, order.uuid),
    );
    expect(statusesAtCompletion).toMatchObject({ charge_status: 'none', pending: units('300') });

    const moved = await getTxn(outcome.transaction.id);
    expect(moved.payment_reference).toBe('ORDER-1042');
    expect(new Date(moved.payment_due_at as string).getTime()).toBe(now.getTime() + 7 * DAY);
    expect(moved.method_details).toMatchObject({
      type: 'bank_transfer',
      offline: { payment_reference: 'ORDER-1042' },
    });
    expect(moved.available_actions).toContain('cancel');

    const paid = ok<Transaction>(
      await post('/payment-transaction/mark-as-paid', {
        order_id: order.id,
        reference: 'ORDER-1042',
      }),
    );
    expect(paid.state).toBe('charged');
    expect(paid.amounts['charged']).toBe('300.00');
    expect(paid.amounts['charge_pending']).toBe('0.00');
    expect(paid.events.at(-1)).toMatchObject({
      type: 'charge_success',
      source: 'staff',
      psp_reference: 'ORDER-1042',
    });
    expect(orderStatuses.get(order.uuid)?.charge_status).toBe('full');
    expect(await app.eventsOf('payment.transaction.charged')).not.toHaveLength(0);

    const again = await post('/payment-transaction/mark-as-paid', {
      transaction_id: paid.id,
      reference: 'ORDER-1042',
    });
    expect(errorOf(again)?.code).toBe('ALREADY_PAID');
  });

  it('keeps the rest pending after a partial payment and allows overpayment (E17)', async () => {
    const { target: order, outcome } = await payOffline(transfer, 'order', '200');
    expect(outcome.transaction.payment_reference).toBe('ORDER-2001');
    const id = outcome.transaction.id;
    const partial = ok<Transaction>(
      await post('/payment-transaction/mark-as-paid', {
        transaction_id: id,
        amount: '50',
        reference: 'ORDER-2001',
      }),
    );
    expect(partial.amounts).toMatchObject({ charged: '50.00', charge_pending: '150.00' });
    expect(partial.state).toBe('charged');
    expect(orderStatuses.get(order.uuid)?.charge_status).toBe('partial');

    const over = ok<Transaction>(
      await post('/payment-transaction/mark-as-paid', {
        transaction_id: id,
        amount: '160',
        reference: 'ORDER-2001',
      }),
    );
    expect(over.amounts).toMatchObject({ charged: '210.00', charge_pending: '0.00' });
    expect(orderStatuses.get(order.uuid)?.charge_status).toBe('overcharged');
  });

  it('checks the channel settings and the permission (BR-F16-31)', async () => {
    const made = target('order', '80', { channelId: strict.uuid, number: '3001' });
    const initialized = ok<Outcome>(
      await shop('/payment/transaction-initialize', {
        order_id: made.id,
        payment_method_id: strictTransfer,
        idempotency_key: newId(),
      }),
    );
    const id = initialized.transaction.id;
    const noProof = await post('/payment-transaction/mark-as-paid', {
      transaction_id: id,
      reference: 'ORDER-3001',
    });
    expect(errorOf(noProof)).toMatchObject({ code: 'PROOF_REQUIRED', field: 'proof_asset_id' });
    const missingAsset = await post('/payment-transaction/mark-as-paid', {
      transaction_id: id,
      reference: 'ORDER-3001',
      proof_asset_id: encodePublicId('ast', newId()),
    });
    expect(errorOf(missingAsset)).toMatchObject({ code: 'NOT_FOUND', field: 'proof_asset_id' });
    const denied = await post(
      '/payment-transaction/mark-as-paid',
      { transaction_id: id, reference: 'ORDER-3001' },
      reader,
    );
    expect(denied.status).toBe(403);

    ok(
      await app.call(admin, 'PATCH', `/channel/${strict.id}/payment-settings`, {
        allow_mark_as_paid: false,
      }),
    );
    const disabled = await post('/payment-transaction/mark-as-paid', {
      transaction_id: id,
      reference: 'ORDER-3001',
    });
    expect(errorOf(disabled)?.code).toBe('MARK_AS_PAID_DISABLED');
  });
});

describe('cash on delivery (BR-F16-32, E18)', () => {
  it('cancels the awaited amount when the order is cancelled; staff can cancel too', async () => {
    const { target: order, outcome } = await payOffline(cod, 'order', '120');
    expect(outcome.transaction.payment_reference).toBeNull();
    expect(outcome.transaction.payment_due_at).toBeNull();
    expect(outcome.action?.data).toMatchObject({ instructions: 'Pay the courier on delivery.' });

    const offline = app.app.get(OfflinePayments, { strict: false });
    const canceled = await app.inEnvironment(() =>
      offline.cancelForOrder(systemContext(), order.uuid),
    );
    expect(canceled).toHaveLength(1);
    const after = await getTxn(outcome.transaction.id);
    expect(after.state).toBe('canceled');
    expect(after.amounts).toMatchObject({ charge_pending: '0.00', canceled: '120.00' });
    expect(after.available_actions).toEqual([]);

    const second = await payOffline(cod, 'order', '40');
    const staff = ok<Transaction>(
      await post(`/payment-transaction/${second.outcome.transaction.id}/cancel`),
    );
    expect(staff.state).toBe('canceled');
    expect(staff.events.at(-1)).toMatchObject({ type: 'cancel_success', source: 'staff' });
  });
});

describe('manual transactions and refunds', () => {
  it('records a manual payment, a manual refund and executes a granted refund', async () => {
    const order = target('order', '90');
    const made = ok<Transaction>(
      await post('/payment-transaction/create-manual', {
        order_id: order.id,
        method_type: 'cash_on_delivery',
        amount: '90',
        reference: 'CASH-1',
        reason: 'Paid in the shop',
      }),
    );
    expect(made.state).toBe('charged');
    expect(made.amounts['charged']).toBe('90.00');
    expect(orderStatuses.get(order.uuid)?.charge_status).toBe('full');

    const tooMuch = await post(`/payment-transaction/${made.id}/record-refund`, {
      amount: '100',
      reference: 'RET-1',
    });
    expect(errorOf(tooMuch)?.code).toBe('AMOUNT_GREATER_THAN_AVAILABLE');

    const refundId = newId();
    refunds.set(refundId, {
      id: refundId,
      orderId: order.uuid,
      currency: 'PLN',
      amountToExecute: units('30'),
      reason: null,
    });
    const refunded = ok<Transaction>(
      await post(`/payment-transaction/${made.id}/record-refund`, {
        amount: '30',
        reference: 'RET-1',
        granted_refund_id: encodePublicId('rfd', refundId),
      }),
    );
    expect(refunded.state).toBe('partially_refunded');
    expect(refunded.amounts).toMatchObject({ charged: '60.00', refunded: '30.00' });
    expect(executed.at(-1)).toEqual({ id: refundId, succeeded: units('30') });
  });

  it('captures a manual authorization and marks an order without offline payment paid', async () => {
    const order = target('order', '70');
    const reserved = ok<Transaction>(
      await post('/payment-transaction/create-manual', {
        order_id: order.id,
        method_type: 'cash_on_delivery',
        amount: '70',
        event_type: 'authorization_success',
        reason: 'Deposit held at the counter',
      }),
    );
    expect(reserved.state).toBe('authorized');
    expect(reserved.available_actions).toContain('charge');
    const captured = ok<Transaction>(
      await post(`/payment-transaction/${reserved.id}/charge`, { amount: '70' }),
    );
    expect(captured.state).toBe('charged');

    const unpaid = target('order', '55');
    const marked = ok<Transaction>(
      await post('/payment-transaction/mark-as-paid', {
        order_id: unpaid.id,
        reference: 'WIRE-77',
      }),
    );
    expect(marked.amounts['charged']).toBe('55.00');
    expect(orderStatuses.get(unpaid.uuid)?.charge_status).toBe('full');
    const twice = await post('/payment-transaction/mark-as-paid', {
      order_id: unpaid.id,
      reference: 'WIRE-77',
    });
    expect(errorOf(twice)?.code).toBe('ALREADY_PAID');
  });
});
