/* eslint-disable @typescript-eslint/no-non-null-assertion -- test fixtures read rows they just created */
import {
  ApiError,
  checkoutCalculateTaxes,
  decodePublicId,
  shippingListMethodsForCheckout,
} from '@commerce/contracts';
import { db, newId, schema, sql } from '@commerce/db';
import { createSecretVault, SendError, verifySignature, type Sender } from '@commerce/events';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { failClosed, failOpen, type SyncExtensionClient } from '../src/extensions/client.js';
import { SYNC_EXTENSIONS } from '../src/extensions/extensions.module.js';
import { AppPaymentExtensions, PaymentExtensionFailed } from '../src/extensions/payments.js';
import { ExtensionTimeout } from '../src/payments/ports.js';
import { errorOf, startCatalogApp, type CatalogApp, type Json } from './support/catalog-app.js';

/** F04.11: sync extension points, with stub owning modules (F12 taxes, F17 shipping, F16 payments). */

const vault = createSecretVault('test-key');
let app: CatalogApp;
let admin: string;
let client: SyncExtensionClient;
let skew = 0;

type Answer = { status: number; body: unknown } | 'timeout';
const answers = new Map<string, () => Answer>();
const sent: { url: string; headers: Record<string, string>; body: string }[] = [];
const send: Sender = (req) => {
  sent.push({ url: req.url.href, headers: req.headers, body: req.body });
  const answer = answers.get(req.url.href)?.() ?? { status: 404, body: {} };
  if (answer === 'timeout') return Promise.reject(new SendError('timeout', 'timed out'));
  return Promise.resolve({ status: answer.status, headers: {}, body: JSON.stringify(answer.body) });
};

const ok = (r: { status: number; body: Json }, status = 200) => {
  expect(r.status, JSON.stringify(r.body)).toBe(status);
  return r.body;
};

let counter = 0;
/** A sync endpoint subscribed to `key`, answering with `answer`; returns its uuid, secret and url. */
async function syncEndpoint(key: string, answer: () => Answer, priority = 0) {
  counter += 1;
  const url = `https://app${String(counter)}.example.test/sync`;
  answers.set(url, answer);
  const body = ok(
    await app.call(admin, 'POST', '/webhook-endpoint', {
      name: `sync ${String(counter)}`,
      kind: 'sync',
      target_url: url,
      subscriptions: [{ event_type: key, priority }],
    }),
    201,
  );
  return {
    id: decodePublicId('whe', body['id'] as string)!,
    secret: body['secret'] as string,
    url,
  };
}

const environment = () => ({ id: app.env.id, organizationId: app.orgId });

const TAX_REQUEST = {
  document: { type: 'checkout', id: 'chk_1', channel: { slug: 'pl' }, currency: 'PLN' },
  lines: [
    { id: 'chl_1', quantity: 2, unit_amount: '249.00' },
    { id: 'chl_2', quantity: 1, unit_amount: '10.00' },
  ],
  shipping: { amount: '14.99' },
};
const TAX_ANSWER = {
  lines: [
    { id: 'chl_1', total_net: '364.39', total_gross: '448.20', tax_rate: '23.0000' },
    { id: 'chl_2', total_net: '8.13', total_gross: '10.00', tax_rate: '23.0000' },
  ],
  shipping: { total_net: '12.19', total_gross: '14.99', tax_rate: '23.0000' },
};

/**
 * A stub of the owning modules (F12/F15) for `checkout.calculate_taxes` (§9.6): price
 * recalculation shows `tax_error` when the app fails; completion is fail-closed.
 */
const taxOwner = {
  async recalculate(endpointId: string, data: unknown = TAX_REQUEST) {
    const outcome = await client.callExclusive(
      checkoutCalculateTaxes,
      { environment: environment(), endpointId },
      data as never,
    );
    return outcome.ok
      ? { tax_error: false, lines: outcome.value.lines, outcome }
      : { tax_error: true, lines: [], outcome };
  },
  async complete(endpointId: string) {
    const outcome = await client.callExclusive(
      checkoutCalculateTaxes,
      { environment: environment(), endpointId },
      TAX_REQUEST,
    );
    return failClosed(checkoutCalculateTaxes, outcome);
  },
};

/** A stub of F17 for `shipping.list_methods_for_checkout`: internal methods plus every app's (fail-open). */
async function listShippingMethods(): Promise<string[]> {
  const internal = ['shm_internal_courier'];
  const outcomes = await client.callChain(
    shippingListMethodsForCheckout,
    { environment: environment() },
    { checkout: { id: 'chk_1' } },
  );
  const external = outcomes.flatMap((outcome) =>
    failOpen(outcome, []).map((method) => `app:${method.id}`),
  );
  return [...internal, ...external];
}

beforeAll(async () => {
  app = await startCatalogApp({
    slug: 'sync-extensions',
    webhooks: { vault, send, resolve: () => Promise.resolve(['203.0.113.20']) },
    extensions: { now: () => Date.now() + skew },
  });
  admin = await app.seedKey([
    'webhooks:read',
    'webhooks:write',
    'taxes:read',
    'shipping:read',
    'payments:write',
  ]);
  client = app.app.get<SyncExtensionClient>(SYNC_EXTENSIONS);
}, 120_000);
afterAll(async () => {
  await app.stop();
});
beforeEach(() => {
  sent.length = 0;
});

describe('registry and sync endpoints', () => {
  it('lists the extension points with their schemas', async () => {
    const list = ok(await app.call(admin, 'GET', '/extension-point?owner_module=F12'));
    const items = list['items'] as Json[];
    const taxes = items.find((item) => item['key'] === 'checkout.calculate_taxes')!;
    expect(taxes).toMatchObject({
      multiplicity: 'exclusive',
      timeout_ms: 10_000,
      max_timeout_ms: 20_000,
      cache_ttl_seconds: 300,
      failure_mode: 'fail_closed',
      required_permission: 'taxes:read',
    });
    expect((taxes['response_schema'] as Json)['type']).toBe('object');
    expect(items.every((item) => item['owner_module'] === 'F12')).toBe(true);
  });

  it('subscribes sync endpoints to known points only, with the point permission', async () => {
    const create = (token: string, subscriptions: Json[], extra: Json = {}) =>
      app.call(token, 'POST', '/webhook-endpoint', {
        name: 'sync',
        kind: 'sync',
        target_url: 'https://tax.example.test/x',
        subscriptions,
        ...extra,
      });
    const unknown = await create(admin, [{ event_type: 'checkout.nothing' }]);
    expect(errorOf(unknown)?.code).toBe('INVALID_REFERENCE');
    const filtered = await create(admin, [
      { event_type: 'checkout.calculate_taxes', filter: { 'data.x': { eq: 1 } } },
    ]);
    expect(filtered.status).toBe(422);
    const slow = await create(admin, [{ event_type: 'checkout.calculate_taxes' }], {
      timeout_ms: 25_000,
    });
    expect(slow.status).toBe(422);
    const weak = await app.seedKey(['webhooks:write', 'webhooks:read']);
    const denied = await create(weak, [{ event_type: 'checkout.calculate_taxes' }]);
    expect(errorOf(denied)?.code).toBe('PERMISSION_DENIED');
    const created = ok(await create(admin, [{ event_type: 'checkout.calculate_taxes' }]), 201);
    expect(created['kind']).toBe('sync');
    expect(created['timeout_ms']).toBe(20_000);
  });
});

describe('calls', () => {
  it('signs the call, validates and caches the answer, and logs a sync_call delivery', async () => {
    const endpoint = await syncEndpoint('checkout.calculate_taxes', () => ({
      status: 200,
      body: TAX_ANSWER,
    }));
    const first = await taxOwner.recalculate(endpoint.id);
    expect(first.tax_error).toBe(false);
    expect(first.lines).toHaveLength(2);
    expect(sent).toHaveLength(1);
    const call = sent[0]!;
    const body = JSON.parse(call.body) as Json;
    expect(body).toMatchObject({ extension_point: 'checkout.calculate_taxes', data: TAX_REQUEST });
    expect(String(body['request_id'])).toMatch(/^req_/);
    expect(
      verifySignature(
        [endpoint.secret],
        {
          id: call.headers['webhook-id']!,
          timestamp: call.headers['webhook-timestamp']!,
          signature: call.headers['webhook-signature']!,
        },
        call.body,
      ),
    ).toBe(true);
    const deliveryId = first.outcome.deliveryId!;
    expect(call.headers['webhook-id']).toBe(`whd_${call.headers['webhook-id']!.slice(4)}`);
    expect(decodePublicId('whd', call.headers['webhook-id']!)).toBe(deliveryId);

    // Same input within the TTL (5 min): answered from the cache, nothing sent.
    const again = await taxOwner.recalculate(endpoint.id);
    expect(again.outcome).toMatchObject({ ok: true, cached: true, deliveryId: null });
    expect(sent).toHaveLength(1);

    const [delivery] = await app.inEnvironment(() =>
      db
        .select()
        .from(schema.webhookDelivery)
        .where(sql`id = ${deliveryId}`),
    );
    expect(delivery).toMatchObject({
      kind: 'sync_call',
      status: 'succeeded',
      event_type: 'checkout.calculate_taxes',
      last_response_status: 200,
    });
    const attempts = await app.inEnvironment(() =>
      db
        .select()
        .from(schema.webhookDeliveryAttempt)
        .where(sql`webhook_delivery_id = ${deliveryId}`),
    );
    expect(attempts).toHaveLength(1);
  });

  it('refuses answers that break the schema or the point rule', async () => {
    const missingLine = await syncEndpoint('checkout.calculate_taxes', () => ({
      status: 200,
      body: { lines: [TAX_ANSWER.lines[0]] },
    }));
    const result = await taxOwner.recalculate(missingLine.id);
    expect(result.outcome).toMatchObject({
      ok: false,
      reason: 'invalid_response',
      detail: 'lines_do_not_match',
    });
    const html = await syncEndpoint('checkout.calculate_taxes', () => ({
      status: 200,
      body: '<html>',
    }));
    // E-04: a 200 with something that is not the declared JSON is a failure.
    answers.set(html.url, () => ({ status: 200, body: { lines: 'nope' } }));
    expect((await taxOwner.recalculate(html.id)).outcome).toMatchObject({
      ok: false,
      reason: 'invalid_response',
    });
    const accepted = await syncEndpoint('checkout.calculate_taxes', () => ({
      status: 202,
      body: TAX_ANSWER,
    }));
    expect((await taxOwner.recalculate(accepted.id)).outcome).toMatchObject({
      ok: false,
      reason: 'http_status',
      status: 202,
    });
  });

  it('AC-F04-27: a timing-out tax app gives tax_error, EXTENSION_FAILED on completion, and opens the breaker', async () => {
    const endpoint = await syncEndpoint('checkout.calculate_taxes', () => 'timeout');
    const shown = await taxOwner.recalculate(endpoint.id, {
      ...TAX_REQUEST,
      document: { id: 'chk_a' },
    });
    expect(shown.tax_error).toBe(true);
    expect(shown.outcome).toMatchObject({ ok: false, reason: 'timeout' });
    let failed: unknown;
    try {
      await taxOwner.complete(endpoint.id);
    } catch (error) {
      failed = error;
    }
    expect(failed).toBeInstanceOf(ApiError);
    expect((failed as ApiError).items[0]).toMatchObject({
      code: 'EXTENSION_FAILED',
      details: { extension_point: 'checkout.calculate_taxes', reason: 'timeout' },
    });
    // Five failures within 60 s, all of them (≥ 50 %): the breaker opens.
    for (let i = 0; i < 3; i += 1) {
      await taxOwner.recalculate(endpoint.id, {
        ...TAX_REQUEST,
        document: { id: `chk_${String(i)}` },
      });
    }
    expect(sent).toHaveLength(5);
    expect(client.breakers.state(endpoint.id)).toBe('open');
    const fast = await taxOwner.recalculate(endpoint.id, { ...TAX_REQUEST, document: { id: 'x' } });
    expect(fast.outcome).toMatchObject({ ok: false, reason: 'circuit_open' });
    expect(sent).toHaveLength(5); // failed fast: no request went out
    const row = await app.inEnvironment(async () => {
      const [found] = await db
        .select()
        .from(schema.webhookEndpoint)
        .where(sql`id = ${endpoint.id}`);
      return found!;
    });
    expect(row.circuit_state).toBe('open');

    // 30 s later one probe goes out; the app has recovered, so the breaker closes.
    answers.set(endpoint.url, () => ({ status: 200, body: TAX_ANSWER }));
    skew += 29_000;
    expect(
      (await taxOwner.recalculate(endpoint.id, { ...TAX_REQUEST, document: { id: 'y' } })).outcome,
    ).toMatchObject({ reason: 'circuit_open' });
    skew += 2_000;
    const probe = await taxOwner.recalculate(endpoint.id, {
      ...TAX_REQUEST,
      document: { id: 'z' },
    });
    expect(probe.tax_error).toBe(false);
    expect(client.breakers.state(endpoint.id)).toBe('closed');
    expect(sent).toHaveLength(6);
  });

  it('reopens with a doubled cooldown when the probe fails, and resets by hand', async () => {
    const endpoint = await syncEndpoint('checkout.calculate_taxes', () => ({
      status: 500,
      body: {},
    }));
    for (let i = 0; i < 5; i += 1) {
      await taxOwner.recalculate(endpoint.id, {
        ...TAX_REQUEST,
        document: { id: `r${String(i)}` },
      });
    }
    expect(client.breakers.state(endpoint.id)).toBe('open');
    skew += 31_000;
    await taxOwner.recalculate(endpoint.id, { ...TAX_REQUEST, document: { id: 'probe' } });
    expect(client.breakers.state(endpoint.id)).toBe('open');
    skew += 31_000; // the second cooldown is 60 s
    expect(
      (await taxOwner.recalculate(endpoint.id, { ...TAX_REQUEST, document: { id: 'p2' } })).outcome,
    ).toMatchObject({ reason: 'circuit_open' });
    await client.resetBreaker(environment(), endpoint.id);
    expect(client.breakers.state(endpoint.id)).toBe('closed');
  });

  it('AC-F04-28: a failing shipping app leaves the internal methods (fail-open)', async () => {
    await syncEndpoint('shipping.list_methods_for_checkout', () => ({ status: 500, body: {} }), 1);
    expect(await listShippingMethods()).toEqual(['shm_internal_courier']);
    await syncEndpoint(
      'shipping.list_methods_for_checkout',
      () => ({
        status: 200,
        body: [{ id: 'locker', name: 'Paczkomat', amount: '12.99', currency: 'PLN' }],
      }),
      0,
    );
    expect(await listShippingMethods()).toEqual(['shm_internal_courier', 'app:locker']);
  });

  it('an exclusive point without a binding is not called', async () => {
    const outcome = await client.callExclusive(
      checkoutCalculateTaxes,
      { environment: environment() },
      TAX_REQUEST,
    );
    expect(outcome).toMatchObject({ ok: false, reason: 'unbound' });
    expect(sent).toHaveLength(0);
  });
});

describe('payment app gateways (F16 port)', () => {
  const extensions = () => new AppPaymentExtensions(client);
  const gateway = (appId: string) => ({ id: newId(), appId, appGatewayId: 'card' });
  async function appEndpoint(key: string, answer: () => Answer) {
    const endpoint = await syncEndpoint(key, answer);
    const appId = newId();
    await app.inEnvironment(() =>
      db.execute(sql`update webhook_endpoint set app_id = ${appId} where id = ${endpoint.id}`),
    );
    return appId;
  }

  it('calls the app of the gateway and returns its session result', async () => {
    const appId = await appEndpoint('payment.transaction_initialize_session', () => ({
      status: 200,
      body: { result: 'CHARGE_SUCCESS', amount: '100.00', psp_reference: 'psp_1' },
    }));
    const result = await app.inEnvironment(() =>
      extensions().transactionInitializeSession(gateway(appId), { action: { amount: '100.00' } }),
    );
    expect(result).toMatchObject({ result: 'CHARGE_SUCCESS', psp_reference: 'psp_1' });
    expect(JSON.parse(sent[0]!.body)).toMatchObject({
      extension_point: 'payment.transaction_initialize_session',
    });
  });

  it('a timeout is ExtensionTimeout; anything else is an extension failure; deferred actions pass null', async () => {
    const slow = await appEndpoint('payment.transaction_process_session', () => 'timeout');
    await expect(
      app.inEnvironment(() => extensions().transactionProcessSession(gateway(slow), {})),
    ).rejects.toBeInstanceOf(ExtensionTimeout);
    const broken = await appEndpoint('payment.transaction_initialize_session', () => ({
      status: 200,
      body: { result: 'MAYBE' },
    }));
    await expect(
      app.inEnvironment(() => extensions().transactionInitializeSession(gateway(broken), {})),
    ).rejects.toBeInstanceOf(PaymentExtensionFailed);
    const deferred = await appEndpoint('payment.transaction_charge_requested', () => ({
      status: 200,
      body: null,
    }));
    expect(
      await app.inEnvironment(() =>
        extensions().transactionActionRequested(gateway(deferred), 'charge', {}),
      ),
    ).toBeNull();
    const unknownApp = newId();
    await expect(
      app.inEnvironment(() => extensions().transactionInitializeSession(gateway(unknownApp), {})),
    ).rejects.toMatchObject({ reason: 'unbound' });
  });
});
/* eslint-enable @typescript-eslint/no-non-null-assertion -- end of the test file */
