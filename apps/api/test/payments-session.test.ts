import { decodePublicId, encodePublicId } from '@commerce/contracts';
import { db, newId, runInScope, schema, sql } from '@commerce/db';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { generateToken } from '../src/api-keys/token.js';
import { PaymentActions } from '../src/payments/actions.js';
import { currencyDecimals, exponentOf, parseAmount, toMinor } from '../src/payments/money.js';
import { containsPan, findPan, luhnValid } from '../src/payments/pan-guard.js';
import {
  ExtensionTimeout,
  resolvePaymentsDependencies,
  type ActionResponse,
  type PaymentAppExtensions,
  type PaymentTarget,
  type PaymentTargets,
  type SessionResponse,
} from '../src/payments/ports.js';
import { PaymentLedger } from '../src/payments/transactions.js';
import { startCatalogApp, type CatalogApp, type Json } from './support/catalog-app.js';

/**
 * F16.3 storefront payment session through a payment app's extension points (§8.7): app gateways,
 * gateway and transaction initialize, process, idempotency (BR-F16-16), attempts (BR-F16-15),
 * the PAN guard (BR-F16-45, AC-F16-19), minor units (§8.16, AC-F16-20), and charge/refund/cancel
 * requested (§9.6) with retries and deferred answers.
 */

const units = (value: string) => parseAmount(value);

let app: CatalogApp;
let admin: string;
let pk: string;
let channel: { uuid: string; id: string };
let gateway: string;
let blik: string;
let card: string;
let invoice: string;
const targets = new Map<string, PaymentTarget>();
const problems = new Map<string, { code: string }[]>();

const fakeTargets: PaymentTargets = {
  checkout: (id) => Promise.resolve(targets.get(id) ?? null),
  order: (id) => Promise.resolve(targets.get(id) ?? null),
  prepareCheckoutForPayment: (id) =>
    Promise.resolve({
      amountDue: targets.get(id)?.entitled ?? 0n,
      problems: problems.get(id) ?? [],
    }),
};

type Call = { point: string; payload: Json; action?: string };
const calls: Call[] = [];
let session: (payload: Json) => Promise<SessionResponse> = () =>
  Promise.resolve({ result: 'CHARGE_SUCCESS' });
let actionAnswers: (() => Promise<ActionResponse>)[] = [];

const extensions: PaymentAppExtensions = {
  gatewayInitializeSession: (_gateway, payload) => {
    calls.push({ point: 'gateway_initialize', payload: payload });
    return Promise.resolve({ data: { publishable_key: 'pk_app_test' } });
  },
  transactionInitializeSession: (_gateway, payload) => {
    calls.push({ point: 'initialize', payload: payload });
    return session(payload);
  },
  transactionProcessSession: (_gateway, payload) => {
    calls.push({ point: 'process', payload: payload });
    return session(payload);
  },
  transactionActionRequested: (_gateway, action, payload) => {
    calls.push({ point: 'action', action, payload: payload });
    const next = actionAnswers.shift();
    return next ? next() : Promise.resolve(null);
  },
};

const deps = resolvePaymentsDependencies({
  targets: fakeTargets,
  extensions,
  retryDelaysMs: [0, 0],
});

const post = (url: string, body: Json = {}) => app.call(admin, 'POST', url, body);
const shop = (method: 'GET' | 'POST', url: string, body?: Json) =>
  app.call(pk, method, url, body, 'storefront');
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
  amounts: Record<string, string>;
  events: { id: string; type: string; failure_code: string | null }[];
};
type Outcome = {
  transaction: Transaction;
  event: { type: string } | null;
  action: Json | null;
  data: Json | null;
  pending: boolean;
};

function checkout(entitled: string, currency = 'PLN'): string {
  const id = newId();
  targets.set(id, {
    kind: 'checkout',
    id,
    channelId: channel.uuid,
    currency,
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

const initialize = (body: Json) => shop('POST', '/payment/transaction-initialize', body);

beforeAll(async () => {
  app = await startCatalogApp({
    slug: 'payments-session',
    payments: { targets: fakeTargets, extensions, retryDelaysMs: [0, 0] },
  });
  channel = await app.seedChannel('PLS', 'PLN');
  admin = await app.seedKey(['payments:read', 'payments:write']);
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

  gateway = ok<{ id: string }>(
    await post('/payment-gateway', {
      name: 'App PSP',
      kind: 'app',
      app_id: encodePublicId('app', newId()),
      app_gateway_id: 'psp.gateway',
      mode: 'live',
      supported_method_types: ['blik', 'card'],
      capabilities: { authorize: true, charge: true, refund: true, void: true },
    }),
    201,
  ).id;
  blik = ok<{ id: string }>(
    await post('/channel-payment-method', {
      channel_id: channel.id,
      gateway_id: gateway,
      method_type: 'blik',
      display_name: 'BLIK',
      max_attempts_per_checkout: 2,
    }),
    201,
  ).id;
  card = ok<{ id: string }>(
    await post('/channel-payment-method', {
      channel_id: channel.id,
      gateway_id: gateway,
      method_type: 'card',
      display_name: 'Card',
    }),
    201,
  ).id;
  const manual = ok<{ id: string }>(
    await post('/payment-gateway', {
      name: 'Invoice',
      kind: 'manual',
      manual_settings: { method_type: 'invoice' },
    }),
    201,
  ).id;
  invoice = ok<{ id: string }>(
    await post('/channel-payment-method', {
      channel_id: channel.id,
      gateway_id: manual,
      method_type: 'invoice',
      display_name: 'Invoice',
    }),
    201,
  ).id;
}, 180_000);

afterAll(async () => {
  await app.stop();
});

beforeEach(() => {
  calls.length = 0;
  session = () => Promise.resolve({ result: 'CHARGE_SUCCESS' });
  actionAnswers = [];
});

describe('app gateways (§5.1)', () => {
  it('are created through the API, unique per app gateway, never offline', async () => {
    const appRef = encodePublicId('app', newId());
    const body = {
      name: 'Other PSP',
      kind: 'app',
      app_id: appRef,
      app_gateway_id: 'other.gateway',
      supported_method_types: ['card'],
    };
    ok(await post('/payment-gateway', body), 201);
    const again = await post('/payment-gateway', { ...body, name: 'Other PSP 2' });
    expect(again.status).toBe(409);
    expect(errorOf(again)).toMatchObject({ code: 'UNIQUE', field: 'app_gateway_id' });
    const offline = await post('/payment-gateway', {
      ...body,
      app_gateway_id: 'offline.gateway',
      supported_method_types: ['bank_transfer'],
    });
    expect(offline.status).toBe(422);
    const missing = await post('/payment-gateway', { name: 'No app', kind: 'app' });
    expect(missing.status).toBeGreaterThanOrEqual(400);
  });
});

describe('PAN guard (BR-F16-45)', () => {
  it('finds Luhn-valid card numbers with spaces or dashes, and nothing else', () => {
    expect(containsPan('4242 4242 4242 4242')).toBe(true);
    expect(containsPan('pay with 4242-4242-4242-4242 now')).toBe(true);
    expect(containsPan('5555555555554444')).toBe(true);
    expect(containsPan('4242 4242 4242 4241')).toBe(false);
    expect(containsPan('order 123456789012')).toBe(false);
    expect(containsPan('12345678901234567890123')).toBe(false);
    expect(findPan({ a: [{ b: 'x' }, { c: '4111 1111 1111 1111' }] })).toBe('a[1].c');
    expect(findPan({ ok: 'fine', n: 42 })).toBeUndefined();
    // Ids are never card numbers: this UUID holds the Luhn-valid run 1234-7567-8901-234566.
    const uuid = '019b3c4e-1234-7567-8901-234566abcdef';
    expect(luhnValid('123475678901234566')).toBe(true);
    expect(containsPan(uuid)).toBe(false);
    expect(findPan({ note: `order ${uuid}` })).toBeUndefined();
    expect(containsPan('ref 4111-111111-11111 and 4111 1111 1111 1111 22')).toBe(false);
    expect(containsPan('amex 3782-822463-10005')).toBe(true);
    expect(findPan({ idempotency_key: '4111111111111111', checkout_id: '4111111111111111' })).toBe(
      undefined,
    );
    expect(findPan({ note: 'card 4111111111111111' })).toBe('note');
    for (let index = 0; index < 2000; index += 1) {
      expect(findPan({ idempotency_key: newId(), checkout_id: newId() })).toBeUndefined();
    }
  });

  it('AC-F16-19: a card number in data fails with PAN_NOT_ALLOWED and is logged nowhere', async () => {
    const pan = '4242 4242 4242 4242';
    const written: string[] = [];
    const out = process.stdout.write.bind(process.stdout);
    const err = process.stderr.write.bind(process.stderr);
    const capture = (chunk: unknown) => {
      written.push(String(chunk));
      return true;
    };
    process.stdout.write = capture;
    process.stderr.write = capture;
    let result;
    try {
      result = await initialize({
        checkout_id: checkout('100'),
        payment_method_id: card,
        idempotency_key: newId(),
        data: { card: { number: pan } },
      });
    } finally {
      process.stdout.write = out;
      process.stderr.write = err;
    }
    expect(result.status).toBe(422);
    expect(errorOf(result)).toMatchObject({ code: 'PAN_NOT_ALLOWED', field: 'data.card.number' });
    const digits = /4242.?4242.?4242.?4242/;
    expect(JSON.stringify(result.body)).not.toMatch(digits);
    expect(written.join('')).not.toMatch(digits);
    expect(calls).toHaveLength(0);
    const stored = await app.inEnvironment(() =>
      db.execute<{ n: string }>(sql`select (
          (select count(*) from domain_event d where row_to_json(d)::text ~ '4242.?4242.?4242.?4242')
        + (select count(*) from audit_log_entry a where row_to_json(a)::text ~ '4242.?4242.?4242.?4242')
        + (select count(*) from payment_transaction t where row_to_json(t)::text ~ '4242.?4242.?4242.?4242')
        + (select count(*) from payment_transaction_event e where row_to_json(e)::text ~ '4242.?4242.?4242.?4242')
        )::text as n`),
    );
    expect(stored.rows[0]?.n).toBe('0');

    const processed = await shop('POST', '/payment/transaction-process', {
      checkout_id: checkout('10'),
      transaction_id: encodePublicId('txn', newId()),
      data: { pan: '4111-1111-1111-1111' },
    });
    expect(errorOf(processed)?.code).toBe('PAN_NOT_ALLOWED');
  });
});

describe('minor units (§8.16)', () => {
  it('AC-F16-20: PLN 12.345 is refused; JPY 1200 → 1200; KWD 1.234 → 1234', async () => {
    expect(() => toMinor(units('12.345'), 2)).toThrow(
      expect.objectContaining({
        items: [expect.objectContaining({ code: 'AMOUNT_PRECISION_INVALID' })],
      }),
    );
    const [pln, jpy, kwd] = await app.inEnvironment(async () => [
      await currencyDecimals('PLN'),
      await currencyDecimals('JPY'),
      await currencyDecimals('KWD'),
    ]);
    expect([pln, jpy, kwd]).toEqual([2, 0, 3]);
    expect(toMinor(units('1200'), jpy)).toBe(1200n);
    expect(toMinor(units('1.234'), kwd)).toBe(1234n);
    expect(toMinor(units('12.34'), pln)).toBe(1234n);
    const huf = exponentOf('HUF', 2, { currency_exponent_overrides: { HUF: 0 } });
    expect(toMinor(units('1500.00'), huf)).toBe(1500n);
    expect(() => toMinor(units('1500.50'), huf)).toThrow();

    const result = await initialize({
      checkout_id: checkout('100'),
      payment_method_id: card,
      amount: '12.345',
      idempotency_key: newId(),
    });
    expect(result.status).toBe(422);
    expect(errorOf(result)?.code).toBe('AMOUNT_PRECISION_INVALID');
    expect(calls).toHaveLength(0);
  });
});

describe('transaction initialize and process (§8.7)', () => {
  it('starts a payment, follows the action and finishes on process', async () => {
    const chk = checkout('249.99');
    session = (payload) => {
      const transaction = payload['transaction'] as Json;
      return Promise.resolve(
        calls.length === 1
          ? {
              result: 'CHARGE_ACTION_REQUIRED',
              psp_reference: 'PSP-S1',
              amount: '249.99',
              action: { type: 'redirect', url: 'https://psp.example.test/pay' },
              data: { echo: transaction['idempotency_key'] },
            }
          : { result: 'CHARGE_SUCCESS', psp_reference: 'PSP-S1', amount: '249.99' },
      );
    };
    const started = ok<Outcome>(
      await initialize({ checkout_id: chk, payment_method_id: blik, idempotency_key: 'attempt-1' }),
    );
    expect(started).toMatchObject({
      pending: false,
      event: { type: 'charge_action_required' },
      action: { type: 'redirect' },
      transaction: {
        state: 'action_required',
        amounts: { requested: '249.99', charge_pending: '249.99' },
      },
    });
    expect(started.transaction).not.toHaveProperty('private_metadata');
    expect(started.transaction.amounts).not.toHaveProperty('psp_fee');
    const sent = calls[0]?.payload as { action: Json; transaction: Json };
    expect(sent.action).toMatchObject({
      type: 'charge',
      amount: '249.99',
      currency: 'PLN',
      amount_minor: 24999,
    });
    expect(String(sent.transaction['idempotency_key'])).toMatch(/^txv_/);
    expect(started.data).toEqual({ echo: sent.transaction['idempotency_key'] });

    const done = ok<Outcome>(
      await shop('POST', '/payment/transaction-process', {
        checkout_id: chk,
        transaction_id: started.transaction.id,
        data: { status: 'approved' },
      }),
    );
    expect(done).toMatchObject({
      pending: false,
      event: { type: 'charge_success' },
      transaction: { state: 'charged', amounts: { charged: '249.99', charge_pending: '0.00' } },
    });
    expect(String((calls[1]?.payload['transaction'] as Json)['idempotency_key'])).toMatch(
      /:process:/,
    );

    const again = await shop('POST', '/payment/transaction-process', {
      checkout_id: chk,
      transaction_id: started.transaction.id,
    });
    expect(again.status).toBe(409);
    expect(errorOf(again)?.code).toBe('TRANSACTION_NOT_PROCESSABLE');

    const fetched = ok<Transaction>(
      await shop('GET', `/payment/transactions/${started.transaction.id}?checkout_id=${chk}`),
    );
    expect(fetched.events.map((e) => e.type)).toEqual([
      'charge_request',
      'charge_action_required',
      'charge_success',
    ]);
    const listed = ok<{ items: Transaction[] }>(
      await shop('GET', `/payment/transactions?checkout_id=${chk}`),
    );
    expect(listed.items.map((t) => t.id)).toEqual([started.transaction.id]);
    // Another checkout cannot read it (BR-F16-47).
    const foreign = await shop(
      'GET',
      `/payment/transactions/${started.transaction.id}?checkout_id=${checkout('1')}`,
    );
    expect(foreign.status).toBe(404);
    expect((await app.eventsOf('payment.transaction.charged')).length).toBeGreaterThan(0);
  });

  it('replays the same idempotency key and refuses it for another attempt (BR-F16-16)', async () => {
    const chk = checkout('80');
    const body = { checkout_id: chk, payment_method_id: card, idempotency_key: `key-${newId()}` };
    const first = ok<Outcome>(await initialize(body));
    const second = ok<Outcome>(await initialize(body));
    expect(second.transaction.id).toBe(first.transaction.id);
    expect(calls.filter((c) => c.point === 'initialize')).toHaveLength(1);
    const other = await initialize({ ...body, amount: '10' });
    expect(other.status).toBe(409);
    expect(errorOf(other)?.code).toBe('DUPLICATE_PAYMENT_ATTEMPT');
  });

  it('a timeout leaves the payment pending; an app error commits a failure (EXTENSION_FAILED)', async () => {
    session = () => Promise.reject(new ExtensionTimeout());
    const pending = ok<Outcome>(
      await initialize({
        checkout_id: checkout('30'),
        payment_method_id: card,
        idempotency_key: newId(),
      }),
    );
    expect(pending).toMatchObject({ pending: true, transaction: { state: 'pending' } });

    session = () => Promise.reject(new Error('boom'));
    const chk = checkout('30');
    const failed = await initialize({
      checkout_id: chk,
      payment_method_id: card,
      idempotency_key: newId(),
    });
    expect(failed.status).toBe(502);
    expect(errorOf(failed)).toMatchObject({
      code: 'EXTENSION_FAILED',
      details: { extension_point: 'payment.transaction_initialize_session', reason: 'error' },
    });
    const listed = ok<{ items: Transaction[] }>(
      await shop('GET', `/payment/transactions?checkout_id=${chk}`),
    );
    expect(listed.items[0]).toMatchObject({ state: 'failed' });
    expect(listed.items[0]?.events.at(-1)).toMatchObject({
      type: 'charge_failure',
      failure_code: 'extension_failed',
    });
  });

  it('a declined payment is GATEWAY_ERROR and counts toward the attempts (BR-F16-15)', async () => {
    session = () =>
      Promise.resolve({ result: 'CHARGE_FAILURE', failure_code: 'declined', message: 'Declined' });
    const chk = checkout('40');
    for (let attempt = 0; attempt < 2; attempt += 1) {
      const declined = await initialize({
        checkout_id: chk,
        payment_method_id: blik,
        idempotency_key: newId(),
      });
      expect(declined.status).toBe(422);
      expect(errorOf(declined)).toMatchObject({
        code: 'GATEWAY_ERROR',
        details: { failure_code: 'declined' },
      });
    }
    const exceeded = await initialize({
      checkout_id: chk,
      payment_method_id: blik,
      idempotency_key: newId(),
    });
    expect(errorOf(exceeded)?.code).toBe('PAYMENT_ATTEMPTS_EXCEEDED');
    // Another method of the same checkout is still allowed.
    session = () => Promise.resolve({ result: 'CHARGE_SUCCESS' });
    ok(await initialize({ checkout_id: chk, payment_method_id: card, idempotency_key: newId() }));
  });

  it('checks the amount due, the checkout and the method', async () => {
    const chk = checkout('50');
    const over = await initialize({
      checkout_id: chk,
      payment_method_id: card,
      amount: '50.01',
      idempotency_key: newId(),
    });
    expect(errorOf(over)).toMatchObject({
      code: 'AMOUNT_EXCEEDS_DUE',
      details: { remaining_due: '50.0000' },
    });
    ok(
      await initialize({
        checkout_id: chk,
        payment_method_id: card,
        amount: '20',
        idempotency_key: newId(),
      }),
    );
    const rest = ok<Outcome>(
      await initialize({
        checkout_id: chk,
        gateway_id: gateway,
        method_type: 'card',
        idempotency_key: newId(),
      }),
    );
    expect(rest.transaction.amounts['requested']).toBe('30.00');
    const nothing = await initialize({
      checkout_id: chk,
      payment_method_id: card,
      idempotency_key: newId(),
    });
    expect(errorOf(nothing)?.code).toBe('AMOUNT_EXCEEDS_DUE');

    const blocked = checkout('10');
    problems.set(decodePublicId('chk', blocked) as string, [{ code: 'shipping_method_missing' }]);
    const notReady = await initialize({
      checkout_id: blocked,
      payment_method_id: card,
      idempotency_key: newId(),
    });
    expect(errorOf(notReady)).toMatchObject({
      code: 'CHECKOUT_NOT_READY_FOR_PAYMENT',
      details: { problems: [{ code: 'shipping_method_missing' }] },
    });

    const offline = await initialize({
      checkout_id: checkout('10'),
      payment_method_id: invoice,
      idempotency_key: newId(),
    });
    // F16.6: offline methods show their instructions instead of calling anything.
    expect(ok<Outcome>(offline).action).toMatchObject({ type: 'display_info' });
    const unknown = await initialize({
      checkout_id: checkout('10'),
      payment_method_id: encodePublicId('cpy', newId()),
      idempotency_key: newId(),
    });
    expect(errorOf(unknown)?.code).toBe('PAYMENT_METHOD_NOT_AVAILABLE');
  });

  it('initializes gateways for the client, per gateway', async () => {
    const result = ok<{
      items: { gateway_id: string; data: Json | null; errors: { code: string }[] }[];
    }>(
      await shop('POST', '/payment/gateway-initialize', {
        checkout_id: checkout('25'),
        gateways: [
          { id: gateway, data: { theme: 'dark' } },
          { id: encodePublicId('pgc', newId()) },
        ],
      }),
    );
    expect(result.items[0]).toEqual({
      gateway_id: gateway,
      data: { publishable_key: 'pk_app_test' },
      errors: [],
    });
    expect(result.items[1]?.errors).toEqual([{ code: 'GATEWAY_NOT_AVAILABLE' }]);
    expect(calls[0]?.payload['action']).toMatchObject({ amount: '25.00', amount_minor: 2500 });
  });
});

describe('charge, refund and cancel requested (§9.6)', () => {
  const context = {
    requestId: 'req_payments_session',
    principal: { actor: { type: 'system', id: null } },
  };
  const actions = () => new PaymentActions(deps, new PaymentLedger(deps));

  async function recorded(events: Json[]): Promise<string> {
    const made = ok<{ id: string }>(
      await post('/transaction', {
        checkout_id: checkout('100'),
        gateway_id: gateway,
        method_type: 'card',
        events,
      }),
      201,
    );
    return decodePublicId('txn', made.id) as string;
  }

  const code = (c: string): unknown =>
    expect.objectContaining({ items: [expect.objectContaining({ code: c })] });

  it('checks the amounts, retries errors with the same key, and records the result', async () => {
    const id = await recorded([{ type: 'authorization_success', amount: '100' }]);
    await expect(
      app.inEnvironment(() =>
        actions().request(context, id, { action: 'charge', amount: units('120') }),
      ),
    ).rejects.toThrow(code('AMOUNT_EXCEEDS_AUTHORIZED'));
    await expect(
      app.inEnvironment(() =>
        actions().request(context, id, { action: 'charge', amount: units('50') }),
      ),
    ).rejects.toThrow(code('PARTIAL_CAPTURE_NOT_SUPPORTED'));

    actionAnswers = [
      () => Promise.reject(new Error('503')),
      () => Promise.reject(new Error('503')),
      () => Promise.resolve({ result: 'CHARGE_SUCCESS', psp_reference: 'CAP-1' }),
    ];
    const charged = await app.inEnvironment(() =>
      actions().request(context, id, { action: 'charge', amount: null }),
    );
    expect(charged.pending).toBe(false);
    expect(charged.transaction.state).toBe('charged');
    const keys = calls.map((c) => (c.payload['transaction'] as Json)['idempotency_key']);
    expect(keys).toHaveLength(3);
    expect(new Set(keys).size).toBe(1);
    expect(calls[0]?.payload['action']).toMatchObject({
      type: 'charge',
      amount: '100.00',
      amount_minor: 10000,
    });

    await expect(
      app.inEnvironment(() => actions().request(context, id, { action: 'cancel', amount: null })),
    ).rejects.toThrow(code('ACTION_NOT_AVAILABLE'));
    await expect(
      app.inEnvironment(() =>
        actions().request(context, id, { action: 'refund', amount: units('150') }),
      ),
    ).rejects.toThrow(code('AMOUNT_GREATER_THAN_AVAILABLE'));
  });

  it('a deferred answer leaves the request pending for a later report', async () => {
    const id = await recorded([{ type: 'charge_success', amount: '100' }]);
    actionAnswers = [() => Promise.resolve({ result: null })];
    const refund = await app.inEnvironment(() =>
      actions().request(context, id, { action: 'refund', amount: units('40') }),
    );
    expect(refund.pending).toBe(true);
    expect(refund.transaction.refund_pending_amount).toBe('40.0000');
    expect(calls[0]?.action).toBe('refund');
  });
});
