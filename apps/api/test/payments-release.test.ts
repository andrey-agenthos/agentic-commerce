import { encodePublicId } from '@commerce/contracts';
import { db, newId, schema } from '@commerce/db';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { FundsRelease } from '../src/payments/funds-release.js';
import { parseAmount } from '../src/payments/money.js';
import type {
  ActionResponse,
  PaymentAppExtensions,
  PaymentTarget,
  PaymentTargets,
} from '../src/payments/ports.js';
import { startCatalogApp, type CatalogApp, type Json } from './support/catalog-app.js';

/**
 * F16.7 funds release for unfinished checkouts (§8.9): an authorization on a checkout inactive
 * for longer than the TTL, with no order, is cancelled (AC-F16-15); a charge is refunded; a
 * recent, completed or opted-out checkout keeps its funds.
 */

const HOUR = 60 * 60 * 1000;
let app: CatalogApp;
let admin: string;
let channel: { uuid: string; id: string };
let gateway: string;
let now = new Date();
const targets = new Map<string, PaymentTarget>();
const calls: { action: string }[] = [];

const fakeTargets: PaymentTargets = {
  checkout: (id) => Promise.resolve(targets.get(id) ?? null),
  order: () => Promise.resolve(null),
  prepareCheckoutForPayment: () => Promise.resolve({ amountDue: 0n, problems: [] }),
};
const extensions: PaymentAppExtensions = {
  gatewayInitializeSession: () => Promise.reject(new Error('unused')),
  transactionInitializeSession: () => Promise.reject(new Error('unused')),
  transactionProcessSession: () => Promise.reject(new Error('unused')),
  transactionActionRequested: (_gateway, action) => {
    calls.push({ action });
    const result = `${action.toUpperCase()}_SUCCESS` as NonNullable<ActionResponse>['result'];
    return Promise.resolve({ result, psp_reference: `PSP-${String(calls.length)}` });
  },
};

// eslint-disable-next-line @typescript-eslint/no-unnecessary-type-parameters -- the caller names the body shape
const ok = <T>(result: { status: number; body: Json }, status = 200): T => {
  expect(result.status, JSON.stringify(result.body)).toBe(status);
  return result.body as unknown as T;
};
type Transaction = { id: string; state: string; amounts: Record<string, string> };

function checkout(fields: Partial<PaymentTarget> = {}): { uuid: string; id: string } {
  const uuid = newId();
  targets.set(uuid, {
    kind: 'checkout',
    id: uuid,
    channelId: channel.uuid,
    currency: 'PLN',
    entitled: parseAmount('300'),
    billingCountry: 'PL',
    shippingCountry: 'PL',
    customerId: null,
    customerGroupIds: [],
    deliveryKind: 'shipping',
    status: 'active',
    isCancelled: false,
    orderId: null,
    lastActivityAt: new Date(now.getTime() - 7 * HOUR),
    createdAt: new Date(now.getTime() - 8 * HOUR),
    ...fields,
  });
  return { uuid, id: encodePublicId('chk', uuid) };
}

async function transaction(checkoutId: string, type: string, amount: string) {
  return ok<Transaction>(
    await app.call(admin, 'POST', '/transaction', {
      checkout_id: checkoutId,
      gateway_id: gateway,
      method_type: 'card',
      events: [{ type, amount }],
    }),
    201,
  );
}
const get = async (id: string) =>
  ok<Transaction>(await app.call(admin, 'GET', `/payment-transaction/${id}`));
const tick = () => app.app.get(FundsRelease).tick();

beforeAll(async () => {
  app = await startCatalogApp({
    slug: 'payments-release',
    payments: { targets: fakeTargets, extensions, retryDelaysMs: [0, 0], now: () => now },
  });
  channel = await app.seedChannel('PLR', 'PLN');
  admin = await app.seedKey(['payments:read', 'payments:write', 'payments:refund']);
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
      capabilities: { authorize: true, charge: true, refund: true, void: true },
    }),
  );
  gateway = encodePublicId('pgc', id);
}, 240_000);
afterAll(() => app.stop());

describe('funds release (§8.9)', () => {
  it('AC-F16-15: cancels the authorization of an inactive checkout without an order', async () => {
    now = new Date();
    const stale = checkout();
    const made = await transaction(stale.id, 'authorization_success', '120');
    const fresh = checkout({ lastActivityAt: new Date(now.getTime() - HOUR) });
    const kept = await transaction(fresh.id, 'authorization_success', '80');
    const completed = checkout({ orderId: newId() });
    const attached = await transaction(completed.id, 'authorization_success', '50');

    await tick();
    const released = await get(made.id);
    expect(released.state).toBe('canceled');
    expect(released.amounts['canceled']).toBe('120.00');
    expect((await get(kept.id)).state).not.toBe('canceled');
    expect((await get(attached.id)).state).not.toBe('canceled');

    // The fresh checkout goes past the TTL (6 h by default) and is released on the next run.
    now = new Date(now.getTime() + 6 * HOUR);
    await tick();
    expect((await get(kept.id)).state).toBe('canceled');
  });

  it('refunds a charge, and leaves channels that opted out alone', async () => {
    now = new Date();
    const paid = checkout();
    const charged = await transaction(paid.id, 'charge_success', '60');
    await tick();
    const refunded = await get(charged.id);
    expect(refunded.amounts['refunded']).toBe('60.00');

    ok(
      await app.call(admin, 'PATCH', `/channel/${channel.id}/payment-settings`, {
        release_funds_for_unfinished_checkouts: false,
      }),
    );
    const other = checkout();
    const kept = await transaction(other.id, 'authorization_success', '30');
    await tick();
    expect((await get(kept.id)).state).not.toBe('canceled');
  });
});
