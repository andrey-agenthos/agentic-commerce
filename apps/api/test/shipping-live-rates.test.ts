import { randomUUID } from 'node:crypto';
import type { DeliveryOption } from '@commerce/contracts';
import { db, eq, schema } from '@commerce/db';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { AdapterRegistry, type Adapter } from '../src/integrations/adapters.js';
import { convertAmount } from '../src/shipping/carriers/rates.js';
import { applyMarkupRounding } from '../src/shipping/engine.js';
import { parseDecimal } from '../src/shipping/money.js';
import {
  errorOf,
  startCatalogApp,
  uniqueName,
  type CatalogApp,
  type Json,
} from './support/catalog-app.js';

/**
 * F17.8 live carrier rates against a mock InPost adapter (no carrier API): markup and rounding
 * (AC-F17-13), the quote cache, currency conversion, the fallback price on a timeout (AC-F17-14),
 * `hide_method`, the breaker and health (AC-F17-15), method validation and `delivery.simulate`.
 */

const fake = {
  mode: 'ok' as 'ok' | 'slow' | 'fail' | 'eur',
  calls: [] as Record<string, unknown>[],
};

const sleep = (ms: number) =>
  new Promise((resolve) => {
    setTimeout(resolve, ms);
  });

const mockInpost: Adapter = {
  async call(method, _context, input) {
    switch (method) {
      case 'test_connection':
        return { ok: true, account: { id: 'acc-1', name: 'Shop' }, warnings: [] };
      case 'get_capabilities':
        return { capabilities: ['rates.quote', 'labels.purchase'] };
      case 'list_services':
        return {
          services: [
            { code: 'inpost_courier_standard', name: 'Kurier InPost', type: 'courier' },
            { code: 'inpost_courier_express', name: 'Kurier Express', type: 'courier' },
          ],
        };
      case 'get_rates': {
        fake.calls.push(input as Record<string, unknown>);
        if (fake.mode === 'fail') {
          return { error: { code: 'UNAVAILABLE', message: 'Down', retryable: true } };
        }
        if (fake.mode === 'slow') await sleep(600);
        const currency = fake.mode === 'eur' ? 'EUR' : 'PLN';
        return {
          rates: [
            {
              service_code: 'inpost_courier_standard',
              amount: { amount: fake.mode === 'eur' ? '10.00' : '31.20', currency },
              estimated_days: { min: 1, max: 2 },
              carrier_reference: 'rate-123',
            },
            {
              service_code: 'inpost_courier_express',
              amount: { amount: '45.00', currency },
            },
          ],
        };
      }
      default:
        return { error: { code: 'UNSUPPORTED', message: 'no', retryable: false } };
    }
  },
};

let clock = Date.now();
let app: CatalogApp;
let admin: string;
let pl: { uuid: string; id: string };
let zoneId: string;
let warehouseId: string;
let account: string;
let live: string;
let hidden: string;
let item: string;

const post = (url: string, body: Json = {}) => app.call(admin, 'POST', url, body);
const get = (url: string) => app.call(admin, 'GET', url);
// eslint-disable-next-line @typescript-eslint/no-unnecessary-type-parameters -- the caller names the body shape
const ok = <T>(result: { status: number; body: Json }, status = 200): T => {
  expect(result.status, JSON.stringify(result.body)).toBe(status);
  return result.body as unknown as T;
};

type Options = {
  options: DeliveryOption[];
  explanations: { method_id: string | null; code: string; details: Json | null }[];
};

const options = (postal: string) =>
  post('/delivery/options', {
    channel_id: pl.id,
    destination: { country: 'PL', postal_code: postal },
    lines: [{ variant_id: item, quantity: 2 }],
    subtotal: '150.00',
    at: '2026-12-03T09:00:00.000Z',
  });
const optionOf = (listed: Options, id: string) => listed.options.find((o) => o.id === id);

beforeAll(async () => {
  app = await startCatalogApp({
    slug: 'shipping-live-rates',
    kind: 'staging',
    integrations: { adapters: new AdapterRegistry().register('inpost', mockInpost) },
    shipping: {
      now: () => new Date(clock),
      exchangeRates: {
        rate: (base, quote) =>
          Promise.resolve(
            base === 'EUR' && quote === 'PLN' ? { rate: '4.2513', effective_from: null } : null,
          ),
      },
    },
  });
  pl = await app.seedChannel('PLR', 'PLN');
  await app.inEnvironment(async () => {
    await db.update(schema.channel).set({ status: 'active' }).where(eq(schema.channel.id, pl.uuid));
    await db.insert(schema.channelCountry).values([{ channel_id: pl.uuid, country_code: 'PL' }]);
  });
  admin = await app.seedKey([
    'shipping:read',
    'shipping:write',
    'shipping:carriers',
    'checkouts:read',
    'channels:write',
    'warehouses:read',
    'warehouses:write',
    'inventory:read',
    'inventory:adjust',
    'products:read',
    'products:write',
    'product_types:read',
    'product_types:write',
    'integrations:read',
    'integrations:write',
    'integrations:manage_credentials',
  ]);
  warehouseId = ok<{ id: string }>(
    await post('/warehouse', {
      name: uniqueName('Warsaw DC'),
      address: {
        street_address_1: 'ul. Prosta 1',
        city: 'Warszawa',
        postal_code: '00-950',
        country: 'PL',
      },
      timezone: 'Europe/Warsaw',
      processing_days: 1,
      business_days: [1, 2, 3, 4, 5],
    }),
    201,
  ).id;
  ok(await post('/channel-warehouse/assign', { channel_id: pl.id, warehouse_ids: [warehouseId] }));
  zoneId = ok<{ id: string }>(
    await post('/shipping-zone', {
      name: uniqueName('Poland'),
      countries: [{ country: 'PL' }],
      channel_ids: [pl.id],
      warehouse_ids: [warehouseId],
    }),
    201,
  ).id;
  const type = ok<{ id: string }>(
    await post('/product-type', { name: uniqueName('Physical'), has_variants: true }),
    201,
  ).id;
  const made = ok<{ variants: { id: string }[] }>(
    await post('/product', {
      product_type: type,
      name: uniqueName('Item'),
      variants: [{ sku: `LR-${randomUUID().slice(0, 8)}` }],
    }),
    201,
  );
  item = (made.variants[0] as { id: string }).id;
  ok(
    await post('/inventory/adjust', {
      items: [
        {
          variant_id: item,
          warehouse_id: warehouseId,
          set_quantity: 50,
          reason_code: 'count_correction',
        },
      ],
    }),
  );
  const connection = ok<{ id: string }>(
    await post('/integration-connection', {
      name: 'InPost sandbox',
      definition_key: 'inpost',
      credentials: { api_token: 'token-123456', organization_id: 'org-1' },
    }),
    201,
  ).id;
  account = ok<{ id: string; capabilities: { rates: boolean } }>(
    await post('/carrier-account', { name: 'InPost rates', integration_connection_id: connection }),
    201,
  ).id;
  live = ok<{ id: string }>(
    await post('/shipping-method', {
      shipping_zone_id: zoneId,
      name: 'InPost courier (live)',
      rate_type: 'carrier_calculated',
      carrier_account_id: account,
      carrier_service_code: 'inpost_courier_standard',
      use_carrier_estimate: true,
      rate_config: { markup_percent: '10', rounding: 'up_to_99', timeout_ms: 200 },
      channel_listings: [{ channel_id: pl.id, handling_fee: '2.00', fallback_price: '25.00' }],
    }),
    201,
  ).id;
  hidden = ok<{ id: string }>(
    await post('/shipping-method', {
      shipping_zone_id: zoneId,
      name: 'InPost express (live, hidden on failure)',
      rate_type: 'carrier_calculated',
      carrier_account_id: account,
      carrier_service_code: 'inpost_courier_express',
      rate_config: {
        on_failure: 'hide_method',
        timeout_ms: 200,
        rate_currency_mismatch: 'hide_method',
      },
      channel_listings: [{ channel_id: pl.id }],
    }),
    201,
  ).id;
}, 240_000);

afterAll(async () => {
  await app.stop();
});

describe('markup and rounding (§8.5)', () => {
  const round = (amount: string, rounding: string, percent = '0', decimals = 2) =>
    applyMarkupRounding(parseDecimal(amount), { markup_percent: percent, rounding }, decimals);

  it('applies the rounding policies', () => {
    expect(round('12.10', 'up_to_99')).toBe(parseDecimal('12.99'));
    expect(round('12.00', 'up_to_99')).toBe(parseDecimal('12.99'));
    expect(round('12.99', 'up_to_99')).toBe(parseDecimal('12.99'));
    expect(round('13.00', 'up_to_99')).toBe(parseDecimal('13.99'));
    expect(round('31.20', 'up_to_99', '10')).toBe(parseDecimal('34.99'));
    expect(round('12.10', 'up_to_49_99')).toBe(parseDecimal('12.49'));
    expect(round('12.50', 'up_to_49_99')).toBe(parseDecimal('12.99'));
    expect(round('12.10', 'up_to_whole')).toBe(parseDecimal('13'));
    expect(round('12.50', 'nearest_whole')).toBe(parseDecimal('13'));
    expect(round('12.04', 'nearest_0_10')).toBe(parseDecimal('12.0'));
    expect(round('1210', 'up_to_99', '0', 0)).toBe(parseDecimal('1210'));
    expect(round('12.345', 'none')).toBe(parseDecimal('12.35'));
    expect(convertAmount(parseDecimal('10'), '4.2513')).toBe(parseDecimal('42.513'));
  });
});

describe('live carrier rates (F17.8)', () => {
  it('prices with markup, rounding and handling and caches the quote (AC-F17-13)', async () => {
    fake.mode = 'ok';
    fake.calls.length = 0;
    const listed = ok<Options>(await options('00-001'));
    expect(optionOf(listed, live)).toMatchObject({
      is_available: true,
      price: { amount: '36.99', currency: 'PLN' },
      is_estimated_price: false,
      carrier: 'inpost',
      service_code: 'inpost_courier_standard',
      quote_reference: 'rate-123',
      estimate: { transit_days_min: 1, transit_days_max: 2 },
    });
    expect(optionOf(listed, hidden)?.price?.amount).toBe('45.00');
    expect(fake.calls).toHaveLength(2);
    expect(fake.calls[0]).toMatchObject({
      ship_from: { city: 'Warszawa', country: 'PL' },
      ship_to: { country: 'PL', postal_code: '00-001' },
      services: ['inpost_courier_standard'],
      declared_value: { amount: '150.0000', currency: 'PLN' },
    });
    expect(Array.isArray(fake.calls[0]?.['packages'])).toBe(true);
    // BR-F17-23: the same request within the TTL does not call the carrier again.
    ok<Options>(await options('00-001'));
    expect(fake.calls).toHaveLength(2);
  });

  it('converts a quote in another currency, or hides the method that asks to (BR-F17-25)', async () => {
    fake.mode = 'eur';
    const listed = ok<Options>(await options('00-002'));
    // 10.00 EUR × 4.2513 = 42.513 PLN; +10 % = 46.76 → 46.99 + 2.00.
    expect(optionOf(listed, live)?.price?.amount).toBe('48.99');
    expect(optionOf(listed, hidden)).toMatchObject({
      is_available: false,
      unavailable_reason: 'CARRIER_UNAVAILABLE',
    });
  });

  it('answers the fallback price when the carrier times out (AC-F17-14)', async () => {
    fake.mode = 'slow';
    const listed = ok<Options>(await options('00-003'));
    expect(optionOf(listed, live)).toMatchObject({
      is_available: true,
      price: { amount: '27.00' },
      is_estimated_price: true,
      quote_reference: null,
    });
    expect(optionOf(listed, hidden)).toMatchObject({
      is_available: false,
      unavailable_reason: 'CARRIER_UNAVAILABLE',
    });
    expect(listed.explanations).toContainEqual(
      expect.objectContaining({ method_id: hidden, code: 'CARRIER_UNAVAILABLE' }),
    );
  });

  it('opens the breaker after 5 failures and marks the account degraded (AC-F17-15)', async () => {
    fake.mode = 'ok';
    ok<Options>(await options('00-004')); // a success resets the run of failures
    fake.mode = 'fail';
    for (const postal of ['00-005', '00-006', '00-007']) ok<Options>(await options(postal));
    const health = ok<{ health_status: string }>(await get(`/carrier-account/${account}`));
    expect(health.health_status).toBe('degraded');
    expect(await app.eventsOf('carrier_account.health_changed')).not.toHaveLength(0);

    const before = fake.calls.length;
    const skipped = ok<Options>(await options('00-008'));
    expect(fake.calls.length).toBe(before);
    expect(optionOf(skipped, live)).toMatchObject({
      price: { amount: '27.00' },
      is_estimated_price: true,
    });

    // After 60 s one probe goes out; a success closes the breaker and heals the account.
    clock += 61_000;
    fake.mode = 'ok';
    const healed = ok<Options>(await options('00-009'));
    expect(fake.calls.length).toBeGreaterThan(before);
    expect(optionOf(healed, live)?.price?.amount).toBe('36.99');
    const after = ok<{ health_status: string }>(await get(`/carrier-account/${account}`));
    expect(after.health_status).toBe('ok');
  });

  it('delivery.simulate shows live and estimated prices', async () => {
    fake.mode = 'ok';
    const simulated = ok<{
      methods: {
        method_id: string;
        price: { amount: string } | null;
        is_estimated_price: boolean;
      }[];
    }>(
      await post('/delivery/simulate', {
        channel_id: pl.id,
        destination: { country: 'PL', postal_code: '00-010' },
        lines: [{ variant_id: item, quantity: 2 }],
        subtotal: '150.00',
        at: '2026-12-03T09:00:00.000Z',
      }),
    );
    expect(simulated.methods.find((m) => m.method_id === live)).toMatchObject({
      price: { amount: '36.99' },
      is_estimated_price: false,
    });
  });
});

describe('carrier_calculated methods (BR-F17-10, §5.5.1, §5.7)', () => {
  const create = (extra: Json) =>
    post('/shipping-method', {
      shipping_zone_id: zoneId,
      name: uniqueName('Live'),
      rate_type: 'carrier_calculated',
      ...extra,
    });

  it('needs a carrier account that quotes rates', async () => {
    const result = await create({});
    expect(errorOf(result)).toMatchObject({ code: 'INVALID', field: 'carrier_account_id' });
  });

  it('checks the rate config', async () => {
    const result = await create({
      carrier_account_id: account,
      rate_config: { rounding: 'up_to_77' },
    });
    expect(errorOf(result)).toMatchObject({ code: 'INVALID', field: 'rate_config.rounding' });
    const slow = await create({ carrier_account_id: account, rate_config: { timeout_ms: 20000 } });
    expect(errorOf(slow)?.field).toBe('rate_config.timeout_ms');
  });

  it('needs a fallback price while on_failure is fallback_price', async () => {
    const result = await create({
      carrier_account_id: account,
      channel_listings: [{ channel_id: pl.id }],
    });
    expect(errorOf(result)).toMatchObject({
      code: 'INVALID',
      field: 'channel_listings[0].fallback_price',
    });
  });
});
