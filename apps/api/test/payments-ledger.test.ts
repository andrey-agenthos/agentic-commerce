import { encodePublicId } from '@commerce/contracts';
import { db, newId, schema, sql } from '@commerce/db';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { OperationContext } from '../src/gateway/handlers.js';
import {
  computeStatuses,
  deriveActions,
  recompute,
  type LedgerEvent,
  type LedgerEventType,
} from '../src/payments/ledger.js';
import { parseAmount } from '../src/payments/money.js';
import type {
  PaymentStatusListener,
  PaymentTarget,
  PaymentTargets,
} from '../src/payments/ports.js';
import { assertGatewayAccess } from '../src/payments/transaction.handlers.js';
import { startCatalogApp, type CatalogApp, type Json } from './support/catalog-app.js';

/**
 * F16.2 transaction ledger: the order-independent recompute (§8.2, AC-F16-03/04), display state
 * and actions (§8.3, §8.4), payment statuses (§8.5, AC-F16-05/06), and the app-facing operations
 * with duplicate reports (AC-F16-22).
 */

const units = (value: string) => parseAmount(value);
let clock = Date.parse('2026-12-07T10:00:00Z');

function event(
  type: LedgerEventType,
  amount: string | null,
  extra: Partial<LedgerEvent> = {},
): LedgerEvent {
  clock += 1000;
  return {
    id: newId(),
    type,
    amount: amount === null ? null : units(amount),
    psp_reference: null,
    related_event_id: null,
    occurred_at: new Date(clock),
    created_at: new Date(clock),
    ...extra,
  };
}

const view = (events: LedgerEvent[]) => {
  const r = recompute(events);
  return {
    authorized: r.authorized,
    charged: r.charged,
    refunded: r.refunded,
    pending: [r.authorizePending, r.chargePending, r.refundPending],
  };
};

describe('recompute (§8.2)', () => {
  it('AC-F16-03: follows the worked example row by row', () => {
    const rows: [LedgerEventType, string, [string, string, string, [string, string, string]]][] = [
      ['authorization_request', '300', ['0', '0', '0', ['300', '0', '0']]],
      ['authorization_success', '300', ['300', '0', '0', ['0', '0', '0']]],
      ['charge_request', '120', ['300', '0', '0', ['0', '120', '0']]],
      ['charge_success', '120', ['180', '120', '0', ['0', '0', '0']]],
      ['charge_request', '180', ['180', '120', '0', ['0', '180', '0']]],
      ['charge_success', '180', ['0', '300', '0', ['0', '0', '0']]],
      ['refund_request', '50', ['0', '300', '0', ['0', '0', '50']]],
      ['refund_success', '50', ['0', '250', '50', ['0', '0', '0']]],
    ];
    const events: LedgerEvent[] = [];
    for (const [type, amount, [authorized, charged, refunded, pending]] of rows) {
      events.push(event(type, amount));
      expect(view(events), `after ${type} ${amount}`).toEqual({
        authorized: units(authorized),
        charged: units(charged),
        refunded: units(refunded),
        pending: pending.map(units),
      });
    }
    const final = recompute(events);
    expect(final.state).toBe('partially_refunded');
    expect(final.capturedTotal).toBe(units('300'));
  });

  it('AC-F16-04: events arriving in reverse order give the in-order result', () => {
    const inOrder = [
      event('charge_request', '100', { psp_reference: 'c1' }),
      event('charge_success', '100', { psp_reference: 'c1' }),
      event('refund_request', '40', { psp_reference: 'r1' }),
      event('refund_success', '40', { psp_reference: 'r1' }),
    ];
    // Same events, but the refund result arrives first and the request last.
    let at = Date.parse('2026-12-08T10:00:00Z');
    const reversed = [...inOrder].reverse().map((e) => {
      at += 1000;
      return { ...e, created_at: new Date(at) };
    });
    expect(view(reversed)).toEqual(view(inOrder));
    expect(recompute(reversed).state).toBe(recompute(inOrder).state);
    // While only the refund has arrived, the clamp shows an anomaly.
    expect(recompute(reversed.slice(0, 1)).anomalies).toContain('charged');
  });

  it('matches results to requests by related id, reference and amount fallback', () => {
    const request = event('charge_request', '50');
    const action = event('charge_action_required', '50', { psp_reference: 'p-1' });
    const withAction = recompute([request, action]);
    expect(withAction.chargePending).toBe(units('50'));
    expect(withAction.state).toBe('action_required');
    const success = event('charge_success', '50', { psp_reference: 'p-1' });
    expect(recompute([request, action, success]).chargePending).toBe(0n);
    const linked = event('charge_failure', '50', { related_event_id: request.id });
    const failed = recompute([request, linked]);
    expect(failed.chargePending).toBe(0n);
    expect(failed.state).toBe('failed');
  });

  it('applies authorization adjustments by PSP time, expiry and cancel', () => {
    const success = event('authorization_success', '100');
    const adjust = event('authorization_adjustment', '80');
    expect(recompute([success, adjust]).authorized).toBe(units('80'));
    const canceled = recompute([success, event('cancel_success', '100')]);
    expect(canceled.state).toBe('canceled');
    expect(recompute([success, event('authorization_expired', '100')]).state).toBe('expired');
  });

  it('derives the available actions (§8.4)', () => {
    const authorized = recompute([event('authorization_success', '100')]);
    expect(
      deriveActions(authorized, { kind: 'app', capabilities: { charge: true, void: true } }, null),
    ).toEqual(['charge', 'cancel']);
    expect(
      deriveActions(authorized, { kind: 'app', capabilities: { charge: true, void: true } }, [
        'charge',
      ]),
    ).toEqual(['charge']);
    const charged = recompute([event('charge_success', '100')]);
    expect(deriveActions(charged, { kind: 'app', capabilities: { refund: true } }, null)).toEqual([
      'refund',
    ]);
    const old = { ...charged, firstChargedAt: new Date(Date.now() - 40 * 86_400_000) };
    expect(
      deriveActions(
        old,
        { kind: 'app', capabilities: { refund: true, refund_after_days: 30 } },
        null,
      ),
    ).toEqual([]);
    const offline = recompute([event('charge_action_required', '70')]);
    expect(deriveActions(offline, { kind: 'manual', capabilities: {} }, null)).toEqual(['cancel']);
  });
});

describe('compute_statuses (§8.5)', () => {
  const txn = (charged: string, authorized = '0') => ({
    charged: units(charged),
    authorized: units(authorized),
    authorizePending: 0n,
    chargePending: 0n,
  });

  it('AC-F16-05: gift card, charges and a granted refund to payments', () => {
    // Order total 300.00, gift card 50.00 → entitled 250.00.
    expect(computeStatuses(units('250'), [txn('250')]).charge_status).toBe('full');
    // Granted refund 50.00 to payments, executed: entitled 200.00, charged 200.00.
    expect(computeStatuses(units('200'), [txn('200')]).charge_status).toBe('full');
    // Granted but not executed yet: charged 250.00 against entitled 200.00.
    const before = computeStatuses(units('200'), [txn('250')]);
    expect(before.charge_status).toBe('overcharged');
    expect(before.balance).toBe(units('50'));
  });

  it('AC-F16-06: nothing entitled and no transactions is fully paid and authorized', () => {
    expect(computeStatuses(0n, [])).toMatchObject({
      charge_status: 'full',
      authorize_status: 'full',
    });
  });

  it('covers partial and authorized coverage', () => {
    expect(computeStatuses(units('100'), [txn('40')]).charge_status).toBe('partial');
    expect(computeStatuses(units('100'), [txn('0', '100')]).authorize_status).toBe('full');
    expect(computeStatuses(units('100'), [])).toMatchObject({
      charge_status: 'none',
      authorize_status: 'none',
    });
  });
});

describe('gateway ownership (§9.5)', () => {
  const as = (type: string, id: string | null) =>
    ({ principal: { actor: { type, id } } }) as unknown as OperationContext;
  const owner = newId();

  it('lets the owning app and staff act, and refuses other apps', () => {
    expect(() => {
      assertGatewayAccess(as('app', owner), { app_id: owner });
    }).not.toThrow();
    expect(() => {
      assertGatewayAccess(as('user', newId()), { app_id: owner });
    }).not.toThrow();
    expect(() => {
      assertGatewayAccess(as('app', newId()), { app_id: owner });
    }).toThrow(
      expect.objectContaining({ items: [expect.objectContaining({ code: 'PERMISSION_DENIED' })] }),
    );
  });
});

// ---------------------------------------------------------------------------------------------

let app: CatalogApp;
let admin: string;
let channel: { uuid: string; id: string };
let gateway: string;
const targets = new Map<string, PaymentTarget>();
const notified: { id: string; charge_status: string }[] = [];

const fakeTargets: PaymentTargets = {
  checkout: (id) => Promise.resolve(targets.get(id) ?? null),
  order: (id) => Promise.resolve(targets.get(id) ?? null),
  prepareCheckoutForPayment: () => Promise.resolve({ amountDue: 0n, problems: [] }),
};
const listener: PaymentStatusListener = {
  checkoutStatusChanged: (id, statuses) => {
    notified.push({ id, charge_status: statuses.charge_status });
    return Promise.resolve();
  },
  orderStatusChanged: () => Promise.resolve(),
};

const post = (url: string, body: Json = {}) => app.call(admin, 'POST', url, body);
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
  available_actions: string[];
  amounts: Record<string, string>;
  events: { id: string; type: string }[];
};

function checkout(entitled: string): string {
  const id = newId();
  targets.set(id, {
    kind: 'checkout',
    id,
    channelId: channel.uuid,
    currency: 'PLN',
    entitled: units(entitled),
    billingCountry: 'PL',
    shippingCountry: 'PL',
    customerId: null,
    customerGroupIds: [],
    deliveryKind: 'shipping',
    status: 'active',
    isCancelled: false,
  });
  return encodePublicId('chk', id);
}

beforeAll(async () => {
  app = await startCatalogApp({
    slug: 'payments-ledger',
    payments: { targets: fakeTargets, statuses: listener },
  });
  channel = await app.seedChannel('PLL', 'PLN');
  admin = await app.seedKey(['payments:read', 'payments:write']);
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
      supported_method_types: ['blik', 'card'],
      capabilities: { authorize: true, charge: true, refund: true, void: true },
    }),
  );
  gateway = encodePublicId('pgc', id);
}, 180_000);

afterAll(async () => {
  await app.stop();
});

describe('app-facing transactions', () => {
  it('records a transaction with its events, emits and notifies F15', async () => {
    const chk = checkout('300');
    const made = ok<Transaction>(
      await post('/transaction', {
        checkout_id: chk,
        gateway_id: gateway,
        method_type: 'blik',
        psp_reference: 'PSP-1',
        events: [{ type: 'charge_success', amount: '300.00', psp_reference: 'PSP-1' }],
      }),
      201,
    );
    expect(made).toMatchObject({
      state: 'charged',
      available_actions: ['refund'],
      amounts: { charged: '300.00', requested: '300.00' },
    });
    expect(made.events.map((e) => e.type)).toEqual(['charge_success']);
    expect(notified.at(-1)).toMatchObject({ charge_status: 'full' });
    const types = (await app.eventsOf('payment.transaction.charged')).map((e) => e.type);
    expect(types.length).toBeGreaterThan(0);
    expect((await app.eventsOf('payment.transaction.created')).length).toBeGreaterThan(0);
  });

  it('AC-F16-22: a duplicate refund_success report is processed once', async () => {
    const made = ok<Transaction>(
      await post('/transaction', {
        checkout_id: checkout('100'),
        gateway_id: gateway,
        method_type: 'card',
        psp_reference: 'PSP-22',
        events: [{ type: 'charge_success', amount: '100', psp_reference: 'PSP-22' }],
      }),
      201,
    );
    const report = {
      transaction_id: made.id,
      type: 'refund_success',
      amount: '40',
      psp_reference: 'RF-1',
    };
    const first = ok<{
      already_processed: boolean;
      transaction: Transaction;
      event: { id: string };
    }>(await post('/transaction/event-report', report));
    expect(first.already_processed).toBe(false);
    expect(first.transaction.amounts).toMatchObject({ charged: '60.00', refunded: '40.00' });
    const second = ok<{
      already_processed: boolean;
      transaction: Transaction;
      event: { id: string };
    }>(await post('/transaction/event-report', report));
    expect(second.already_processed).toBe(true);
    expect(second.event.id).toBe(first.event.id);
    expect(second.transaction.amounts).toMatchObject({ charged: '60.00', refunded: '40.00' });
    const refunds = await app.inEnvironment(() =>
      db
        .select()
        .from(schema.paymentTransactionEvent)
        .where(sql`${schema.paymentTransactionEvent.type} = 'refund_success'`),
    );
    expect(refunds.filter((row) => row.psp_reference === 'RF-1')).toHaveLength(1);
    // Found by the gateway and the transaction's PSP reference as well.
    const byReference = ok<{ already_processed: boolean }>(
      await post('/transaction/event-report', {
        gateway_id: gateway,
        transaction_psp_reference: 'PSP-22',
        type: 'refund_success',
        amount: '40',
        psp_reference: 'RF-1',
      }),
    );
    expect(byReference.already_processed).toBe(true);
  });

  it('rejects amounts finer than the currency and restricts actions on update', async () => {
    const made = ok<Transaction>(
      await post('/transaction', {
        checkout_id: checkout('100'),
        gateway_id: gateway,
        method_type: 'card',
        events: [{ type: 'authorization_success', amount: '100' }],
      }),
      201,
    );
    expect(made.available_actions).toEqual(['charge', 'cancel']);
    const fine = await post('/transaction/event-report', {
      transaction_id: made.id,
      type: 'charge_success',
      amount: '10.001',
    });
    expect(errorOf(fine)).toMatchObject({ code: 'AMOUNT_PRECISION_INVALID' });
    const restricted = ok<Transaction>(
      await app.call(admin, 'PATCH', `/transaction/${made.id}`, { available_actions: ['charge'] }),
    );
    expect(restricted.available_actions).toEqual(['charge']);
    const list = ok<{ items: { type: string }[] }>(
      await app.call(admin, 'GET', `/transaction/${made.id}/events`),
    );
    expect(list.items.map((item) => item.type)).toEqual(['authorization_success']);
  });

  it('lists and gets transactions for staff, and blocks deleting a gateway with open money', async () => {
    const list = ok<{ items: Transaction[] }>(
      await app.call(admin, 'GET', '/payment-transaction?filter[state]=authorized'),
    );
    expect(list.items.length).toBeGreaterThan(0);
    const first = list.items[0] as Transaction;
    const one = ok<Transaction>(await app.call(admin, 'GET', `/payment-transaction/${first.id}`));
    expect(one.events.length).toBeGreaterThan(0);
    const blocked = await app.call(admin, 'DELETE', `/payment-gateway/${gateway}`);
    expect(errorOf(blocked)).toMatchObject({ code: 'DEPENDENCY' });
  });

  it('refuses unknown checkouts and manual gateways', async () => {
    const missing = await post('/transaction', {
      checkout_id: encodePublicId('chk', newId()),
      gateway_id: gateway,
      method_type: 'card',
    });
    expect(missing.status).toBe(404);
    const manual = ok<{ id: string }>(
      await post('/payment-gateway', {
        name: 'Transfer',
        kind: 'manual',
        manual_settings: { method_type: 'bank_transfer' },
      }),
      201,
    );
    const wrong = await post('/transaction', {
      checkout_id: checkout('10'),
      gateway_id: manual.id,
      method_type: 'bank_transfer',
    });
    expect(errorOf(wrong)).toMatchObject({ code: 'INVALID', field: 'gateway_id' });
  });
});
