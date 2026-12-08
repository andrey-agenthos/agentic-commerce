import { encodePublicId } from '@commerce/contracts';
import { db, newId, runInScope, schema, sql } from '@commerce/db';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { generateToken } from '../src/api-keys/token.js';
import type { OperationContext } from '../src/gateway/handlers.js';
import { filterMethods, type AvailabilityContext } from '../src/payments/availability.js';
import { assertModeAllowed } from '../src/payments/gateway.handlers.js';
import { isValidIban, referenceTemplateProblem } from '../src/payments/manual-settings.js';
import type { PaymentTarget, PaymentTargets } from '../src/payments/ports.js';
import { startCatalogApp, type CatalogApp, type Json } from './support/catalog-app.js';

/**
 * F16.1 payment configuration: manual gateways (test-mode rules, IBAN and reference checks),
 * channel payment methods (BR-F16-03, default, reorder, translations), channel payment settings,
 * and the available-methods filter of §8.1 through `channel_payment_method.simulate` and the
 * storefront `payment.methods_list` (AC-F16-02).
 */

let app: CatalogApp;
let admin: string;
let reader: string;
let pk: string;
let pl: { uuid: string; id: string };
const wholesale = newId();
const targets = new Map<string, PaymentTarget>();

const fakeTargets: PaymentTargets = {
  checkout: (id) => Promise.resolve(targets.get(id) ?? null),
  order: (id) => Promise.resolve(targets.get(id) ?? null),
  prepareCheckoutForPayment: () => Promise.resolve({ amountDue: 0n, problems: [] }),
};

const post = (url: string, body: Json = {}) => app.call(admin, 'POST', url, body);
const patch = (url: string, body: Json) => app.call(admin, 'PATCH', url, body);
const get = (url: string) => app.call(admin, 'GET', url);
const del = (url: string) => app.call(admin, 'DELETE', url);

// eslint-disable-next-line @typescript-eslint/no-unnecessary-type-parameters -- the caller names the body shape
const ok = <T>(result: { status: number; body: Json }, status = 200): T => {
  expect(result.status, JSON.stringify(result.body)).toBe(status);
  return result.body as unknown as T;
};
const errorOf = (result: { body: Json }) =>
  (result.body['errors'] as { code: string; field?: string; details?: Json }[] | undefined)?.[0];

type Gateway = { id: string; mode: string; status: string; manual_settings: Json; version: number };
type Method = {
  id: string;
  is_default: boolean;
  sort: number;
  method_type: string;
  allows_unpaid_completion: boolean;
  translations: { locale: string; display_name: string | null; is_outdated: boolean }[];
  version: number;
};
type Available = {
  items: { id: string; method_type: string; display_name: string; is_test: boolean }[];
};

let sequence = 0;
const nextName = (prefix: string) => `${prefix} ${String((sequence += 1))}`;

const IBAN = 'BA391290079401028494';

async function manualGateway(method_type: string, extra: Json = {}): Promise<Gateway> {
  const { manual_settings: settings, ...rest } = extra as { manual_settings?: Json };
  return ok<Gateway>(
    await post('/payment-gateway', {
      name: nextName(method_type),
      kind: 'manual',
      ...rest,
      manual_settings: { method_type, ...settings },
    }),
    201,
  );
}

/** An app gateway row (app gateways are created through the API from F16.3). */
async function appGateway(types: string[], mode: 'live' | 'test' = 'live'): Promise<string> {
  const id = newId();
  await app.inEnvironment(() =>
    db.insert(schema.paymentGatewayConfig).values({
      id,
      environment_id: app.env.id,
      name: nextName('App PSP'),
      kind: 'app',
      provider_key: 'app:psp',
      app_id: newId(),
      app_gateway_id: 'psp.gateway',
      mode,
      supported_method_types: types,
      capabilities: { authorize: true, charge: true, refund: true },
    }),
  );
  return encodePublicId('pgc', id);
}

beforeAll(async () => {
  app = await startCatalogApp({ slug: 'payments-config', payments: { targets: fakeTargets } });
  pl = await app.seedChannel('PLP', 'PLN');
  await app.inEnvironment(() =>
    db.insert(schema.channelCountry).values([
      { channel_id: pl.uuid, country_code: 'PL' },
      { channel_id: pl.uuid, country_code: 'DE' },
    ]),
  );
  admin = await app.seedKey(['payments:read', 'payments:write', 'translations:write']);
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
}, 180_000);

afterAll(async () => {
  await app.stop();
});

describe('manual gateways', () => {
  it('creates a bank transfer gateway live in production, with defaults, audit and event', async () => {
    const made = await manualGateway('bank_transfer', {
      manual_settings: {
        bank_account: { account_holder: 'Shop d.o.o.', iban: 'ba39 1290 0794 0102 8494' },
      },
    });
    expect(made.mode).toBe('live');
    expect(made.status).toBe('active');
    expect(made.manual_settings).toMatchObject({
      method_type: 'bank_transfer',
      due_days: 7,
      payment_reference_template: 'ORDER-{order_number}',
      allows_unpaid_completion: true,
      bank_account: { iban: IBAN },
    });
    const audit = await app.inEnvironment(() =>
      db
        .select()
        .from(schema.auditLogEntry)
        .where(sql`${schema.auditLogEntry.operation} = 'payment_gateway.create'`),
    );
    expect(audit.length).toBeGreaterThan(0);
    expect((await app.eventsOf('payment.gateway.created')).length).toBeGreaterThan(0);
  });

  it('rejects a bad IBAN checksum and a reference template that can exceed 35 characters', async () => {
    const iban = await post('/payment-gateway', {
      name: nextName('Bad IBAN'),
      kind: 'manual',
      manual_settings: {
        method_type: 'bank_transfer',
        bank_account: { account_holder: 'X', iban: 'BA391290079401028495' },
      },
    });
    expect(iban.status).toBe(422);
    expect(errorOf(iban)).toMatchObject({ field: 'manual_settings.bank_account.iban' });
    const template = await post('/payment-gateway', {
      name: nextName('Long ref'),
      kind: 'manual',
      manual_settings: {
        method_type: 'bank_transfer',
        payment_reference_template: 'PAYMENT-FOR-ORDERS-{order_number}-{yyyy}',
      },
    });
    expect(errorOf(template)).toMatchObject({
      code: 'INVALID',
      field: 'manual_settings.payment_reference_template',
    });
    expect(isValidIban('DE89370400440532013000')).toBe(true);
    expect(referenceTemplateProblem('ORDER-{nope}')).toBe('unknown_placeholder');
  });

  it('needs a connection for connector gateways and refuses duplicate names', async () => {
    const connector = await post('/payment-gateway', {
      name: nextName('Monri'),
      kind: 'connector',
    });
    expect(errorOf(connector)).toMatchObject({
      code: 'REQUIRED',
      field: 'integration_connection_id',
    });
    const name = nextName('Cash');
    await manualGateway('cash_on_delivery', { name });
    const twice = await post('/payment-gateway', {
      name: name.toUpperCase(),
      kind: 'manual',
      manual_settings: { method_type: 'cash_on_delivery' },
    });
    expect(errorOf(twice)).toMatchObject({ code: 'UNIQUE', field: 'name' });
  });

  it('allows live mode only in production (BR-F16-01, LIVE_MODE_NOT_ALLOWED)', () => {
    const context = (kind: string) =>
      ({ environment: { id: newId(), kind } }) as unknown as OperationContext;
    expect(() => {
      assertModeAllowed(context('production'), 'live');
    }).not.toThrow();
    expect(() => {
      assertModeAllowed(context('staging'), 'test');
    }).not.toThrow();
    expect(() => {
      assertModeAllowed(context('staging'), 'live');
    }).toThrow(
      expect.objectContaining({
        items: [expect.objectContaining({ code: 'LIVE_MODE_NOT_ALLOWED' })],
      }),
    );
  });

  it('updates with expected_version, disables and lists; readers cannot write', async () => {
    const made = await manualGateway('other_offline');
    const updated = ok<Gateway>(
      await patch(`/payment-gateway/${made.id}`, {
        name: nextName('Renamed'),
        expected_version: 1,
      }),
    );
    expect(updated.version).toBe(2);
    const stale = await patch(`/payment-gateway/${made.id}`, { name: 'x', expected_version: 1 });
    expect(stale.status).toBe(409);
    const disabled = ok<Gateway>(
      await post(`/payment-gateway/${made.id}/disable`, { reason: 'x' }),
    );
    expect(disabled.status).toBe('disabled');
    const list = ok<{ items: Gateway[] }>(await get('/payment-gateway?filter[status]=disabled'));
    expect(list.items.map((item) => item.id)).toContain(made.id);
    const denied = await app.call(reader, 'POST', '/payment-gateway', {
      name: 'nope',
      kind: 'manual',
      manual_settings: { method_type: 'invoice' },
    });
    expect(denied.status).toBe(403);
  });
});

describe('channel payment methods', () => {
  it('checks BR-F16-03 on create', async () => {
    const transfer = await manualGateway('bank_transfer');
    const wrongType = await post('/channel-payment-method', {
      channel_id: pl.id,
      gateway_id: transfer.id,
      method_type: 'invoice',
      display_name: 'Invoice',
    });
    expect(errorOf(wrongType)).toMatchObject({ code: 'INVALID', field: 'method_type' });
    const outside = await post('/channel-payment-method', {
      channel_id: pl.id,
      gateway_id: transfer.id,
      method_type: 'bank_transfer',
      display_name: 'Transfer',
      countries: ['PL', 'FR'],
    });
    expect(errorOf(outside)).toMatchObject({ field: 'countries', details: { countries: ['FR'] } });
    const eur = await post('/payment-gateway', {
      name: nextName('EUR only'),
      kind: 'manual',
      manual_settings: { method_type: 'bank_transfer' },
      supported_currencies: ['EUR'],
    });
    const currency = await post('/channel-payment-method', {
      channel_id: pl.id,
      gateway_id: (eur.body as { id: string }).id,
      method_type: 'bank_transfer',
      display_name: 'Transfer',
    });
    expect(errorOf(currency)).toMatchObject({ field: 'gateway_id' });
    const card = await appGateway(['card']);
    const unpaid = await post('/channel-payment-method', {
      channel_id: pl.id,
      gateway_id: card,
      method_type: 'card',
      display_name: 'Card',
      allows_unpaid_completion: true,
    });
    expect(errorOf(unpaid)).toMatchObject({ field: 'allows_unpaid_completion' });
    const tokens = await post('/channel-payment-method', {
      channel_id: pl.id,
      gateway_id: card,
      method_type: 'card',
      display_name: 'Card',
      save_method_mode: 'optional',
    });
    expect(errorOf(tokens)).toMatchObject({ field: 'save_method_mode' });
    const range = await post('/channel-payment-method', {
      channel_id: pl.id,
      gateway_id: card,
      method_type: 'card',
      display_name: 'Card',
      min_amount: '100',
      max_amount: '50',
    });
    expect(errorOf(range)).toMatchObject({ field: 'max_amount' });
    await post(`/payment-gateway/${transfer.id}/disable`, {});
    const inactive = await post('/channel-payment-method', {
      channel_id: pl.id,
      gateway_id: transfer.id,
      method_type: 'bank_transfer',
      display_name: 'Transfer',
    });
    expect(errorOf(inactive)).toMatchObject({ field: 'gateway_id' });
  });

  it('keeps one default per channel, reorders, translates and deletes', async () => {
    const channel = await app.seedChannel('PLQ', 'PLN');
    const cod = await manualGateway('cash_on_delivery');
    const pickup = await manualGateway('cash_on_pickup');
    const a = ok<Method>(
      await post('/channel-payment-method', {
        channel_id: channel.id,
        gateway_id: cod.id,
        method_type: 'cash_on_delivery',
        display_name: 'Cash on delivery',
        is_default: true,
      }),
      201,
    );
    expect(a.allows_unpaid_completion).toBe(true);
    const b = ok<Method>(
      await post('/channel-payment-method', {
        channel_id: channel.id,
        gateway_id: pickup.id,
        method_type: 'cash_on_pickup',
        display_name: 'Cash on pickup',
        is_default: true,
      }),
      201,
    );
    expect(b.sort).toBe(1);
    const again = await post('/channel-payment-method', {
      channel_id: channel.id,
      gateway_id: pickup.id,
      method_type: 'cash_on_pickup',
      display_name: 'Twice',
    });
    expect(errorOf(again)).toMatchObject({ code: 'UNIQUE' });
    let list = ok<{ items: Method[] }>(await get(`/channel/${channel.id}/payment-methods`));
    expect(list.items.map((item) => [item.id, item.is_default])).toEqual([
      [a.id, false],
      [b.id, true],
    ]);
    list = ok<{ items: Method[] }>(
      await post('/channel-payment-method/reorder', {
        channel_id: channel.id,
        method_ids: [b.id, a.id],
      }),
    );
    expect(list.items.map((item) => item.id)).toEqual([b.id, a.id]);
    const partial = await post('/channel-payment-method/reorder', {
      channel_id: channel.id,
      method_ids: [b.id],
    });
    expect(errorOf(partial)).toMatchObject({ field: 'method_ids' });
    const translated = ok<Method>(
      await post(`/channel-payment-method/${a.id}/translate`, {
        locale: 'bs',
        display_name: 'Plaćanje pouzećem',
      }),
    );
    expect(translated.translations).toEqual([
      expect.objectContaining({
        locale: 'bs',
        display_name: 'Plaćanje pouzećem',
        is_outdated: false,
      }),
    ]);
    const renamed = ok<Method>(
      await patch(`/channel-payment-method/${a.id}`, { display_name: 'Pay the courier' }),
    );
    expect(renamed.translations[0]?.is_outdated).toBe(true);
    const events = await app.eventsOf('channel_payment_method.updated');
    const actions = events
      .filter((event) => (event.data as { method_id: string }).method_id === a.id)
      .map((event) => (event.data as { action: string }).action);
    expect(actions).toEqual(expect.arrayContaining(['created', 'reordered', 'updated']));
    expect(events.find((event) => event.channel_id === channel.uuid)).toBeDefined();
    ok(await del(`/channel-payment-method/${a.id}`));
    expect((await get(`/channel-payment-method/${a.id}`)).status).toBe(404);
    // Deleting the gateway removes its remaining channel methods.
    ok(await del(`/payment-gateway/${pickup.id}`));
    list = ok<{ items: Method[] }>(await get(`/channel/${channel.id}/payment-methods`));
    expect(list.items).toEqual([]);
  });
});

describe('available methods (§8.1)', () => {
  let blik: string;
  let invoice: string;

  beforeAll(async () => {
    const psp = await appGateway(['blik', 'card']);
    blik = ok<Method>(
      await post('/channel-payment-method', {
        channel_id: pl.id,
        gateway_id: psp,
        method_type: 'blik',
        display_name: 'BLIK',
        min_amount: '1',
        max_amount: '50000',
        countries: ['PL'],
      }),
      201,
    ).id;
    const invoiceGateway = await manualGateway('invoice');
    invoice = ok<Method>(
      await post('/channel-payment-method', {
        channel_id: pl.id,
        gateway_id: invoiceGateway.id,
        method_type: 'invoice',
        display_name: 'Invoice',
        customer_group_ids: [encodePublicId('cgr', wholesale)],
        allow_guest: false,
      }),
      201,
    ).id;
  });

  const simulate = async (body: Json) =>
    ok<Available>(await post('/channel-payment-method/simulate', { channel_id: pl.id, ...body }));

  it('AC-F16-02: a guest in PL with 250 PLN sees BLIK and not invoice', async () => {
    const guest = await simulate({ amount: '250', billing_country: 'PL', is_guest: true });
    const ids = guest.items.map((item) => item.id);
    expect(ids).toContain(blik);
    expect(ids).not.toContain(invoice);
    const buyer = await simulate({
      amount: '250',
      billing_country: 'PL',
      is_guest: false,
      customer_group_ids: [encodePublicId('cgr', wholesale)],
    });
    expect(buyer.items.map((item) => item.id)).toEqual(expect.arrayContaining([blik, invoice]));
    const tooMuch = await simulate({ amount: '50000.01', billing_country: 'PL' });
    expect(tooMuch.items.map((item) => item.id)).not.toContain(blik);
    const germany = await simulate({ amount: '250', billing_country: 'DE' });
    expect(germany.items.map((item) => item.id)).not.toContain(blik);
  });

  it('AC-F16-02 through the storefront for a checkout (F15 through the targets port)', async () => {
    const checkout = newId();
    targets.set(checkout, {
      kind: 'checkout',
      id: checkout,
      channelId: pl.uuid,
      currency: 'PLN',
      entitled: 2_500_000n,
      billingCountry: 'PL',
      shippingCountry: 'PL',
      customerId: null,
      customerGroupIds: [],
      deliveryKind: 'shipping',
      status: 'active',
      isCancelled: false,
    });
    const listed = ok<Available>(
      await app.call(
        pk,
        'GET',
        `/payment/methods?checkout_id=${encodePublicId('chk', checkout)}`,
        undefined,
        'storefront',
      ),
    );
    expect(listed.items.map((item) => item.id)).toEqual([blik]);
    const missing = await app.call(
      pk,
      'GET',
      `/payment/methods?checkout_id=${encodePublicId('chk', newId())}`,
      undefined,
      'storefront',
    );
    expect(missing.status).toBe(404);
  });

  it('hides test gateways in production unless the channel allows them', async () => {
    const test = await appGateway(['card'], 'test');
    const card = ok<Method>(
      await post('/channel-payment-method', {
        channel_id: pl.id,
        gateway_id: test,
        method_type: 'card',
        display_name: 'Card (test)',
      }),
      201,
    ).id;
    expect((await simulate({ amount: '250' })).items.map((item) => item.id)).not.toContain(card);
    ok(
      await patch(`/channel/${pl.id}/payment-settings`, {
        allow_test_gateways_in_production: true,
      }),
    );
    const shown = await simulate({ amount: '250' });
    expect(shown.items.find((item) => item.id === card)?.is_test).toBe(true);
    ok(await del(`/channel-payment-method/${card}`));
  });

  it('applies the remaining rules of the pure filter', () => {
    const gateway = {
      status: 'active',
      mode: 'live',
      supported_currencies: [],
      supported_method_types: ['cash_on_delivery'],
    };
    const method = {
      id: newId(),
      is_enabled: true,
      method_type: 'cash_on_delivery',
      countries: ['PL'],
      excluded_countries: [],
      requires_shipping_country_match: true,
      min_amount: null,
      max_amount: null,
      customer_group_ids: [],
      excluded_customer_group_ids: [],
      allow_guest: true,
      delivery_kinds: ['shipping'],
      max_attempts_per_checkout: 2,
      allows_unpaid_completion: true,
    };
    const base: AvailabilityContext = {
      amount: 10_000n,
      currency: 'PLN',
      billingCountry: 'PL',
      shippingCountry: 'PL',
      defaultCountry: 'PL',
      customerId: null,
      customerGroupIds: [],
      deliveryKind: 'shipping',
      target: 'checkout',
      orderUnpaid: true,
      failedAttempts: new Map(),
      isProduction: true,
      allowTestGatewaysInProduction: false,
    };
    const run = (context: Partial<AvailabilityContext>) =>
      filterMethods([{ method, gateway } as never], { ...base, ...context }).length;
    expect(run({})).toBe(1);
    expect(run({ shippingCountry: 'DE' })).toBe(0);
    expect(run({ deliveryKind: 'click_and_collect' })).toBe(0);
    expect(run({ failedAttempts: new Map([[method.id, 2]]) })).toBe(0);
    expect(run({ target: 'order', orderUnpaid: false })).toBe(0);
  });
});

describe('channel payment settings', () => {
  it('returns the defaults and validates updates', async () => {
    const channel = await app.seedChannel('PLS', 'PLN');
    const settings = ok<Json>(await get(`/channel/${channel.id}/payment-settings`));
    expect(settings).toMatchObject({
      default_flow: 'charge',
      capture_trigger: 'on_order_created',
      max_payment_attempts_per_checkout: 10,
      fraud_check: 'off',
      dispute_alert_days: [7, 3, 1],
      version: 1,
    });
    const thresholds = await patch(`/channel/${channel.id}/payment-settings`, {
      risk_hold_threshold: '80',
      risk_block_threshold: '60',
    });
    expect(errorOf(thresholds)).toMatchObject({ field: 'risk_block_threshold' });
    const fraud = await patch(`/channel/${channel.id}/payment-settings`, {
      fraud_check: 'before_authorization',
    });
    expect(errorOf(fraud)).toMatchObject({ code: 'DEPENDENCY', field: 'fraud_connection_id' });
    const updated = ok<Json>(
      await patch(`/channel/${channel.id}/payment-settings`, {
        default_flow: 'authorization',
        capture_trigger: 'on_fulfillment',
        expected_version: 1,
      }),
    );
    expect(updated).toMatchObject({ default_flow: 'authorization', version: 2 });
    const events = await app.eventsOf('channel_payment_settings.updated');
    expect(events.at(-1)?.data).toMatchObject({
      channel_id: channel.id,
      changes: ['default_flow', 'capture_trigger'],
    });
    const stale = await patch(`/channel/${channel.id}/payment-settings`, {
      default_flow: 'charge',
      expected_version: 1,
    });
    expect(stale.status).toBe(409);
  });
});
