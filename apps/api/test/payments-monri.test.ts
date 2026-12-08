import { createHash } from 'node:crypto';
import { decodePublicId, encodePublicId } from '@commerce/contracts';
import { db, newId, runInScope, schema, sql } from '@commerce/db';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { generateToken } from '../src/api-keys/token.js';
import { AdapterRegistry } from '../src/integrations/adapters.js';
import {
  createMonriConnector,
  MONRI_HOSTS,
  readFlatXml,
  wp3Authorization,
  type MonriHttpRequest,
  type MonriHttpResponse,
} from '../src/integrations/connectors/monri.js';
import { paymentConnectorAdapter } from '../src/integrations/payment-contract.js';
import { IntegrationService } from '../src/integrations/service.js';
import { PaymentActions } from '../src/payments/actions.js';
import { parseAmount } from '../src/payments/money.js';
import {
  resolvePaymentsDependencies,
  type PaymentConnectors,
  type PaymentStatusListener,
  type PaymentTarget,
  type PaymentTargets,
} from '../src/payments/ports.js';
import { PaymentLedger } from '../src/payments/transactions.js';
import { PaymentWebhooks } from '../src/payments/webhooks.js';
import { startCatalogApp, type CatalogApp, type Json } from './support/catalog-app.js';

/**
 * F16.4 / F24.11 the Monri connector gateway against a fake Monri (no network): connector gateway
 * creation and mode checks (AC-F16-01), the Components session with process and callback
 * (AC-F16-25), webhook idempotency (AC-F16-08), signature checks (AC-F16-09), capture and void on a
 * gateway without partial capture (AC-F16-26) and the status poll (§8.11).
 */

const TEST_KEY = {
  merchant_key: 'mk_test_secret_1',
  authenticity_token: 'at_test_1',
  shop_id: 'shop-1',
};
const LIVE_KEY = {
  merchant_key: 'mk_live_secret_9',
  authenticity_token: 'at_live_9',
  shop_id: 'shop-9',
};

// ----------------------------------------------------------------------------------------------
// Fake Monri: answers by host, path and authenticity token; payments are kept by order number.

type Payment = {
  status: string;
  response_code: string;
  amount: number;
  currency: string;
  type: string;
};
const monri = {
  requests: [] as MonriHttpRequest[],
  payments: new Map<string, Payment>(),
  /** Status answers that wait for the shopper (404 until set). */
  unknown: new Set<string>(),
};

function tokenOf(request: MonriHttpRequest): string | undefined {
  const auth = request.headers['authorization'];
  if (auth?.startsWith('WP3-v2 ')) return auth.split(' ')[1];
  return /<authenticity-token>([^<]*)</.exec(request.body ?? '')?.[1];
}

function fakeMonri(request: MonriHttpRequest): Promise<MonriHttpResponse> {
  monri.requests.push(request);
  const url = new URL(request.url);
  const token = tokenOf(request);
  const host = `${url.protocol}//${url.host}`;
  const allowed =
    host === MONRI_HOSTS.test ? TEST_KEY.authenticity_token : LIVE_KEY.authenticity_token;
  const answer = (status: number, body: unknown) =>
    Promise.resolve({ status, body: typeof body === 'string' ? body : JSON.stringify(body) });
  if (token !== allowed) return answer(401, { error: 'unauthorized' });
  if (url.pathname === '/v2/payment/new') {
    const body = JSON.parse(request.body ?? '{}') as {
      order_number: string;
      amount: number;
      currency: string;
      transaction_type: string;
    };
    monri.payments.set(body.order_number, {
      status: 'pending',
      response_code: '',
      amount: body.amount,
      currency: body.currency,
      type: body.transaction_type,
    });
    return answer(200, {
      status: 'approved',
      id: `pi_${body.order_number}`,
      client_secret: `cs_${body.order_number}`,
    });
  }
  const status = /^\/v2\/transaction\/([^/]+)\/status$/.exec(url.pathname);
  if (status?.[1]) {
    const order = decodeURIComponent(status[1]);
    const payment = monri.payments.get(order);
    if (!payment || payment.status === 'pending') return answer(404, { status: 'not_found' });
    return answer(200, {
      status: 'approved',
      payment_result: {
        order_number: order,
        status: payment.status,
        response_code: payment.response_code,
        amount: payment.amount,
        currency: payment.currency,
        transaction_type: payment.type,
        id: 77,
        masked_pan: '411111******1111',
        cc_type: 'visa',
        response_message: 'approved',
      },
    });
  }
  const manage = /^\/transactions\/([^/]+)\/(capture|refund|void)\.xml$/.exec(url.pathname);
  if (manage?.[1] && manage[2]) {
    const xml = readFlatXml(request.body ?? '');
    return answer(
      200,
      `<?xml version="1.0" encoding="UTF-8"?><transaction><id>${String(monri.requests.length)}</id>` +
        `<amount>${xml['amount'] ?? ''}</amount><currency>${xml['currency'] ?? ''}</currency>` +
        `<status>approved</status><response-code>0000</response-code>` +
        `<transaction-type>${manage[2]}</transaction-type></transaction>`,
    );
  }
  return answer(404, {});
}

/** The shopper finished 3-D Secure at Monri: the payment is approved there. */
function approve(order: string) {
  const payment = monri.payments.get(order);
  if (!payment) throw new Error(`unknown order ${order}`);
  payment.status = 'approved';
  payment.response_code = '0000';
}

// ----------------------------------------------------------------------------------------------

let app: CatalogApp;
let admin: string;
let pk: string;
let now = new Date();
const targets = new Map<string, PaymentTarget>();
const chargeStatuses = new Map<string, string>();
const fakeTargets: PaymentTargets = {
  checkout: (id) => Promise.resolve(targets.get(id) ?? null),
  order: (id) => Promise.resolve(targets.get(id) ?? null),
  prepareCheckoutForPayment: (id) =>
    Promise.resolve({ amountDue: targets.get(id)?.entitled ?? 0n, problems: [] }),
};
const statuses: PaymentStatusListener = {
  checkoutStatusChanged: (id, s) => {
    chargeStatuses.set(id, s.charge_status);
    return Promise.resolve();
  },
  orderStatusChanged: () => Promise.resolve(),
};
let service: IntegrationService;
const connectors: PaymentConnectors = {
  invoke: (...args) => service.invoke(...args),
  describe: (id) => service.findConnectionInfo(id),
};
const deps = resolvePaymentsDependencies({
  targets: fakeTargets,
  statuses,
  connectors,
  retryDelaysMs: [0, 0],
  now: () => now,
});

const post = (url: string, body: Json = {}) => app.call(admin, 'POST', url, body);
const shop = (url: string, body: Json) => app.call(pk, 'POST', url, body, 'storefront');
// eslint-disable-next-line @typescript-eslint/no-unnecessary-type-parameters -- the caller names the body shape
const ok = <T>(result: { status: number; body: Json }, status = 200): T => {
  expect(result.status, JSON.stringify(result.body)).toBe(status);
  return result.body as unknown as T;
};
const errorOf = (result: { body: Json }) =>
  (result.body['errors'] as { code: string; field?: string }[] | undefined)?.[0];

type Outcome = {
  transaction: {
    id: string;
    state: string;
    amounts: Record<string, string>;
    events: { type: string }[];
  };
  event: { type: string } | null;
  action: { type: string; data?: Json } | null;
  pending: boolean;
};

let connection: string;
let gateway: { id: string; webhook_url: string };
let channel: { uuid: string; id: string };
let card: string;

function checkout(entitled: string, currency: string, channelUuid: string): string {
  const id = newId();
  targets.set(id, {
    kind: 'checkout',
    id,
    channelId: channelUuid,
    currency,
    entitled: parseAmount(entitled),
    billingCountry: 'BA',
    shippingCountry: 'BA',
    customerId: null,
    customerGroupIds: [],
    deliveryKind: 'shipping',
    status: 'active',
    isCancelled: false,
    locale: 'bs',
  });
  return encodePublicId('chk', id);
}

/** Sends a Monri callback to the gateway's webhook URL. */
async function callback(body: Json, key = TEST_KEY.merchant_key, signature?: string) {
  const raw = JSON.stringify(body);
  const digest = signature ?? createHash('sha512').update(`${key}${raw}`).digest('hex');
  const path = new URL(gateway.webhook_url).pathname;
  const response = await app.app.inject({
    method: 'POST',
    url: path,
    headers: { 'content-type': 'application/json', authorization: `WP3-callback ${digest}` },
    payload: raw,
  });
  if (response.statusCode >= 500) console.error(response.body);
  return response.statusCode;
}

const callbackBody = (order: string, amount: number, currency = 'BAM', type = 'purchase') => ({
  order_number: order,
  status: 'approved',
  response_code: '0000',
  response_message: 'approved',
  amount,
  currency,
  transaction_type: type,
  id: 4401,
  masked_pan: '411111******1111',
  cc_type: 'visa',
});

const eventsOf = (transaction: string) =>
  app.inEnvironment(async () => {
    const rows = await db.execute<{ type: string; source: string; amount: string | null }>(
      sql`select type, source, amount::text from payment_transaction_event
        where transaction_id = ${decodePublicId('txn', transaction) as string} order by created_at, id`,
    );
    return rows.rows;
  });

beforeAll(async () => {
  const adapters = new AdapterRegistry().register(
    'monri',
    paymentConnectorAdapter(createMonriConnector({ http: fakeMonri })),
  );
  app = await startCatalogApp({
    slug: 'payments-monri',
    kind: 'staging',
    payments: { targets: fakeTargets, statuses, retryDelaysMs: [0, 0], now: () => now },
    integrations: { adapters },
  });
  service = app.app.get(IntegrationService, { strict: false });
  admin = await app.seedKey([
    'payments:read',
    'payments:write',
    'integrations:read',
    'integrations:write',
    'integrations:manage_credentials',
  ]);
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
  const created = ok<{ id: string; status: string }>(
    await post('/integration-connection', {
      name: 'Monri test',
      definition_key: 'monri',
      mode: 'test',
      credentials: TEST_KEY,
    }),
    201,
  );
  expect(created.status).toBe('active');
  connection = created.id;
  channel = await app.seedChannel('BAS', 'BAM');
}, 240_000);
afterAll(async () => {
  await app.stop();
});

describe('Monri adapter (F24.11)', () => {
  it('signs v2 calls with WP3-v2 and never sends the merchant key', () => {
    const header = wp3Authorization(
      { merchantKey: 'k', authenticityToken: 't', shopId: 's' },
      1700000000,
      '{}',
    );
    const digest = createHash('sha512').update('k1700000000t{}').digest('hex');
    expect(header).toBe(`WP3-v2 t 1700000000 ${digest}`);
    for (const request of monri.requests) {
      expect(JSON.stringify(request)).not.toContain(TEST_KEY.merchant_key);
    }
  });
});

describe('connector gateways (F16.4, AC-F16-01)', () => {
  it('refuses live mode in staging and credentials of the other mode', async () => {
    const live = ok<{ id: string; status: string }>(
      await post('/integration-connection', {
        name: 'Monri wrong',
        definition_key: 'monri',
        mode: 'test',
        credentials: LIVE_KEY,
      }),
      201,
    );
    expect(live.status).toBe('draft');
    const refused = await post('/payment-gateway', {
      name: 'Monri wrong mode',
      kind: 'connector',
      integration_connection_id: live.id,
      mode: 'test',
    });
    expect(refused.status).toBe(422);
    expect(errorOf(refused)?.code).toBe('CREDENTIALS_MODE_MISMATCH');
    const liveGateway = await post('/payment-gateway', {
      name: 'Monri live',
      kind: 'connector',
      integration_connection_id: connection,
      mode: 'live',
    });
    // A staging environment takes no live gateways (BR-F16-01).
    expect(errorOf(liveGateway)?.code).toBe('LIVE_MODE_NOT_ALLOWED');
  });

  it('creates a Monri gateway with its capabilities and webhook URL', async () => {
    gateway = ok<
      typeof gateway & {
        provider_key: string;
        capabilities: Json;
        supported_method_types: string[];
        integration_connection_id: string;
        supported_currencies: string[];
      }
    >(
      await post('/payment-gateway', {
        name: 'Monri',
        kind: 'connector',
        integration_connection_id: connection,
        mode: 'test',
      }),
      201,
    );
    const presented = gateway as unknown as Json;
    expect(presented['provider_key']).toBe('monri');
    expect(presented['integration_connection_id']).toBe(connection);
    expect(presented['supported_method_types']).toEqual(['card']);
    expect(presented['supported_currencies']).toEqual(expect.arrayContaining(['BAM', 'EUR']));
    expect((presented['capabilities'] as Json)['partial_capture']).toBe(false);
    expect(gateway.webhook_url).toMatch(
      new RegExp(`/payments/webhooks/${gateway.id}/[0-9A-Za-z]{32}$`),
    );
    card = ok<{ id: string }>(
      await post('/channel-payment-method', {
        channel_id: channel.id,
        gateway_id: gateway.id,
        method_type: 'card',
        display_name: 'Kartica',
      }),
      201,
    ).id;
  });
});

describe('the Components session (AC-F16-25)', () => {
  it('charges 97.50 BAM after 3-D Secure and ignores the duplicate callback', async () => {
    const chk = checkout('97.50', 'BAM', channel.uuid);
    const init = ok<{ items: { data: Json | null; errors: unknown[] }[] }>(
      await shop('/payment/gateway-initialize', {
        checkout_id: chk,
        gateways: [{ id: gateway.id }],
      }),
    );
    expect(init.items[0]?.data?.['authenticity_token']).toBe(TEST_KEY.authenticity_token);

    const started = ok<Outcome>(
      await shop('/payment/transaction-initialize', { checkout_id: chk, payment_method_id: card }),
    );
    expect(started.action?.type).toBe('sdk');
    expect(JSON.stringify(started.action)).toContain('cs_txn_');
    const txn = started.transaction.id;
    const sent = monri.requests.find((r) => r.url.endsWith('/v2/payment/new'));
    expect(JSON.parse(sent?.body ?? '{}')).toEqual(
      expect.objectContaining({ amount: 9750, currency: 'BAM', order_number: txn }),
    );

    approve(txn);
    const processed = ok<Outcome>(
      await shop('/payment/transaction-process', {
        checkout_id: chk,
        transaction_id: txn,
        data: {},
      }),
    );
    const type = processed.event?.type;
    expect(['charge_success', 'authorization_success']).toContain(type);
    expect(
      processed.transaction.amounts[type === 'charge_success' ? 'charged' : 'authorized'],
    ).toBe('97.50');
    if (type === 'charge_success') {
      expect(chargeStatuses.get(decodePublicId('chk', chk) as string)).toBe('full');
    }

    const kind = type === 'charge_success' ? 'purchase' : 'authorize';
    expect(await callback(callbackBody(txn, 9750, 'BAM', kind))).toBe(200);
    const events = await eventsOf(txn);
    expect(events.filter((e) => e.type === type)).toHaveLength(1);
    const receipts = await app.inEnvironment(() =>
      db.execute<{ status: string }>(sql`select status from payment_webhook_receipt
        where related_transaction_id = ${decodePublicId('txn', txn) as string}`),
    );
    expect(receipts.rows.map((r) => r.status)).toEqual(['processed']);
  });
});

describe('PSP webhooks (AC-F16-08, AC-F16-09)', () => {
  it('records the same callback three times as one charge', async () => {
    const chk = checkout('40.00', 'BAM', channel.uuid);
    const started = ok<Outcome>(
      await shop('/payment/transaction-initialize', { checkout_id: chk, payment_method_id: card }),
    );
    const txn = started.transaction.id;
    const flow =
      (await eventsOf(txn))[0]?.type === 'authorization_request' ? 'authorize' : 'purchase';
    for (let i = 0; i < 3; i += 1)
      expect(await callback(callbackBody(txn, 4000, 'BAM', flow))).toBe(200);
    const events = await eventsOf(txn);
    const success = flow === 'purchase' ? 'charge_success' : 'authorization_success';
    expect(events.filter((e) => e.type === success)).toEqual([
      expect.objectContaining({ source: 'psp_webhook', amount: '40.0000' }),
    ]);
    const receipts = await app.inEnvironment(() =>
      db.execute<{ n: string }>(sql`select count(*)::text as n from payment_webhook_receipt
        where related_transaction_id = ${decodePublicId('txn', txn) as string}`),
    );
    expect(receipts.rows[0]?.n).toBe('1');
  });

  it('answers 401 to a bad signature, stores nothing and emits one security event', async () => {
    const before = await app.inEnvironment(() =>
      db.execute<{ n: string }>(sql`select count(*)::text as n from payment_webhook_receipt`),
    );
    const body = callbackBody('txn_unknown', 100);
    expect(await callback(body, 'wrong-key')).toBe(401);
    expect(await callback(body, TEST_KEY.merchant_key, 'nothex')).toBe(401);
    const after = await app.inEnvironment(() =>
      db.execute<{ n: string }>(sql`select count(*)::text as n from payment_webhook_receipt`),
    );
    expect(after.rows[0]?.n).toBe(before.rows[0]?.n);
    expect(await app.eventsOf('payment.webhook.verification_failed')).toHaveLength(1);
  });

  it('answers 404 to an unknown token', async () => {
    const url = new URL(gateway.webhook_url);
    const wrong = url.pathname.replace(/[0-9A-Za-z]{32}$/, 'x'.repeat(32));
    const response = await app.app.inject({ method: 'POST', url: wrong, payload: '{}' });
    expect(response.statusCode).toBe(404);
  });
});

describe('capture and void on Monri (AC-F16-26)', () => {
  const context = { requestId: 'req_monri', principal: { actor: { type: 'system', id: null } } };
  const actions = () => new PaymentActions(deps, new PaymentLedger(deps));

  it('captures only the full authorized amount when partial capture is not offered', async () => {
    const eur = await app.seedChannel('EUS', 'EUR');
    const method = ok<{ id: string }>(
      await post('/channel-payment-method', {
        channel_id: eur.id,
        gateway_id: gateway.id,
        method_type: 'card',
        display_name: 'Card',
        flow_override: 'authorization',
      }),
      201,
    ).id;
    const chk = checkout('120.00', 'EUR', eur.uuid);
    const started = ok<Outcome>(
      await shop('/payment/transaction-initialize', {
        checkout_id: chk,
        payment_method_id: method,
      }),
    );
    const txn = started.transaction.id;
    approve(txn);
    const authorized = ok<Outcome>(
      await shop('/payment/transaction-process', {
        checkout_id: chk,
        transaction_id: txn,
        data: {},
      }),
    );
    expect(authorized.transaction.amounts['authorized']).toBe('120.00');
    const id = decodePublicId('txn', txn) as string;
    await expect(
      app.inEnvironment(() =>
        actions().request(context, id, { action: 'charge', amount: parseAmount('80') }),
      ),
    ).rejects.toThrow(
      expect.objectContaining({
        items: [expect.objectContaining({ code: 'PARTIAL_CAPTURE_NOT_SUPPORTED' })],
      }),
    );
    const captured = await app.inEnvironment(() =>
      actions().request(context, id, { action: 'charge', amount: null }),
    );
    expect(captured.pending).toBe(false);
    expect(parseAmount(captured.transaction.charged_amount)).toBe(parseAmount('120'));
    const xml = monri.requests.find((r) => r.url.endsWith('/capture.xml'));
    expect(readFlatXml(xml?.body ?? '')).toEqual(
      expect.objectContaining({ amount: '12000', currency: 'EUR', 'order-number': txn }),
    );
    const events = await eventsOf(txn);
    expect(events.filter((e) => e.type === 'charge_success')).toEqual([
      expect.objectContaining({ source: 'psp_response', amount: '120.0000' }),
    ]);
  });
});

describe('status poll (§8.11)', () => {
  it('asks Monri about a request without result and records the answer', async () => {
    const chk = checkout('15.00', 'BAM', channel.uuid);
    const started = ok<Outcome>(
      await shop('/payment/transaction-initialize', { checkout_id: chk, payment_method_id: card }),
    );
    const txn = started.transaction.id;
    const webhooks = app.app.get(PaymentWebhooks, { strict: false });
    now = new Date(Date.now() + 2 * 60_000);
    await webhooks.pollTick();
    let events = await eventsOf(txn);
    expect(events.at(-1)).toEqual(expect.objectContaining({ type: 'info' }));
    approve(txn);
    now = new Date(Date.now() + 6 * 60_000);
    await webhooks.pollTick();
    events = await eventsOf(txn);
    expect(events.some((e) => e.type.endsWith('_success') && e.source === 'poll')).toBe(true);
    now = new Date();
  });
});
