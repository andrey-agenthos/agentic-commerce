import { db, newId, runInScope, schema, sql } from '@commerce/db';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { NoCheckoutStock } from '../src/checkout/ports.js';
import type { TaxResult } from '@commerce/contracts';
import { generateToken } from '../src/api-keys/token.js';
import { CheckoutTaxes, type CheckoutTaxApp } from '../src/taxes/checkout-taxes.js';
import { provisionTaxes } from '../src/taxes/provisioning.js';
import { startCatalogApp, uniqueName, type CatalogApp, type Json } from './support/catalog-app.js';

/**
 * F15.4 the F12 adapters of the pricing pipeline: step 1 price lists (`price.resolve`) and step 6
 * taxes (`tax.calculate`, flat rates and the tax app path with its failure policy).
 * AC-F15-01 (with tax) and AC-F15-21.
 */

type Result = { status: number; body: Json };
type Line = {
  id: string;
  quantity: number;
  unit_price: { gross: string; net: string };
  total: { gross: string; net: string; tax: string; tax_rate: string };
};
type Checkout = {
  id: string;
  lines: Line[];
  totals: {
    subtotal: { gross: string; net: string };
    total: { gross: string; net: string };
    tax_total: string;
    amount_due: string;
    tax_status: string;
    display_gross_prices: boolean;
  };
  problems: { code: string; severity: string }[];
  can_complete: boolean;
};
type Made = { id: string; variants: { id: string }[] };

/** A tax app that times out while `failing`, else answers nothing (flat rates). */
class FakeTaxApp implements CheckoutTaxApp {
  failing = false;
  calls = 0;
  calculate(): Promise<TaxResult | null> {
    this.calls += 1;
    return this.failing ? Promise.reject(new Error('Tax app timed out')) : Promise.resolve(null);
  }
}

const taxApp = new FakeTaxApp();
let app: CatalogApp;
let admin: string;
let pk: string;
let pl: { uuid: string; id: string };
let productType: string;
let categoryId: string;
let skus = 0;
let tee: Made;

const call = (method: 'GET' | 'POST' | 'PATCH' | 'DELETE', url: string, body?: Json) =>
  app.call(admin, method, url, body);

async function sf(path: string, body?: Json, method: 'GET' | 'POST' = 'POST'): Promise<Result> {
  const response = await app.app.inject({
    method,
    url: `/storefront/api${path}`,
    remoteAddress: '198.51.100.9',
    headers: { host: '127.0.0.1', authorization: `Bearer ${pk}` },
    ...(body === undefined ? {} : { payload: body }),
  });
  return { status: response.statusCode, body: response.json<Json>() };
}

// eslint-disable-next-line @typescript-eslint/no-unnecessary-type-parameters -- the caller names the body shape
const ok = <T = Checkout>(result: Result, status = 200): T => {
  expect(result.status, JSON.stringify(result.body)).toBe(status);
  return result.body as unknown as T;
};
const codes = (checkout: Checkout) => checkout.problems.map((p) => p.code).sort();
const minutes = (n: number) => new Date(Date.now() + n * 60_000).toISOString();

const ADDRESS = {
  first_name: 'Jan',
  last_name: 'Kowalski',
  street_address_1: 'Marszałkowska 1',
  city: 'Warszawa',
  postal_code: '00-001',
  country: 'PL',
};

async function publishable(): Promise<string> {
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
  return generated.token;
}

async function product(name: string, price: string, listed = true): Promise<Made> {
  return ok<Made>(
    await call('POST', '/product', {
      product_type: productType,
      name: uniqueName(name),
      status: 'active',
      primary_category: categoryId,
      ...(listed
        ? {
            channel_listings: [
              {
                channel: pl.id,
                is_published: true,
                published_at: minutes(-5),
                available_for_purchase_at: minutes(-1),
              },
            ],
          }
        : {}),
      variants: [
        {
          sku: `CO-${String(++skus)}-${newId().slice(0, 8)}`,
          ...(listed ? { channel_listings: [{ channel: pl.id, price }] } : {}),
        },
      ],
    }),
    201,
  );
}

const variantOf = (made: Made) => made.variants[0]?.id as string;
const create = async (body: Json = {}) =>
  ok(await sf('/checkout', { channel: pl.id, ...body }), 201);

async function taxConfig(values: Partial<typeof schema.channelTaxConfig.$inferInsert>) {
  await app.inEnvironment(() =>
    db
      .update(schema.channelTaxConfig)
      .set({ ...values, version: sql`${schema.channelTaxConfig.version} + 1` })
      .where(sql`${schema.channelTaxConfig.channel_id} = ${pl.uuid}`),
  );
}

beforeAll(async () => {
  app = await startCatalogApp({
    slug: 'checkout-taxes',
    checkout: { steps: { taxes: new CheckoutTaxes(taxApp) }, stock: new NoCheckoutStock() },
  });
  pl = await app.seedChannel('PL', 'PLN');
  await app.inEnvironment(async () => {
    await db
      .update(schema.channel)
      .set({ status: 'active' })
      .where(sql`${schema.channel.id} = ${pl.uuid}`);
    await db.insert(schema.channelCountry).values({ channel_id: pl.uuid, country_code: 'PL' });
    await provisionTaxes();
    const [standard] = await db
      .select({ id: schema.taxClass.id })
      .from(schema.taxClass)
      .where(sql`${schema.taxClass.code} = 'standard'`);
    await db.insert(schema.taxClassCountryRate).values({
      tax_class_id: standard?.id as string,
      country_code: 'PL',
      rate: '23.0000',
    });
  });
  admin = await app.seedKey([
    'products:read',
    'products:write',
    'products:publish',
    'product_types:read',
    'product_types:write',
    'categories:read',
    'categories:write',
    'checkouts:read',
    'price_lists:read',
    'price_lists:write',
  ]);
  pk = await publishable();
  productType = ok<{ id: string }>(
    await call('POST', '/product-type', { name: uniqueName('Apparel'), has_variants: true }),
    201,
  ).id;
  categoryId = ok<{ id: string }>(
    await call('POST', '/category', { name: uniqueName('Shirts') }),
    201,
  ).id;
  tee = await product('Tee', '99.00');
}, 180_000);
afterAll(() => app.stop());

describe('AC-F15-01 with tax', () => {
  it('prices two units of 99.00 PLN gross with 23 % VAT', async () => {
    const empty = await create();
    const added = ok(
      await sf(`/checkout/${empty.id}/lines`, {
        lines: [{ variant_id: variantOf(tee), quantity: 2 }],
      }),
    );
    expect(added.totals).toMatchObject({
      subtotal: { gross: '198.00', net: '160.98' },
      total: { gross: '198.00', net: '160.98' },
      tax_total: '37.02',
      amount_due: '198.00',
      display_gross_prices: true,
      // No address yet: the channel's default country, flagged as an estimate.
      tax_status: 'estimated',
    });
    expect(added.lines[0]?.total).toMatchObject({
      gross: '198.00',
      net: '160.98',
      tax: '37.02',
      tax_rate: '23.0000',
    });
    expect(added.problems.find((p) => p.code === 'TAX_ESTIMATED')?.severity).toBe('info');

    const addressed = ok(
      await sf(`/checkout/${empty.id}/shipping-address`, {
        address: ADDRESS,
        billing_same_as_shipping: true,
      }),
    );
    expect(addressed.totals).toMatchObject({ tax_total: '37.02', tax_status: 'calculated' });
    expect(codes(addressed)).toEqual(['DELIVERY_METHOD_REQUIRED', 'EMAIL_REQUIRED']);
  });
});

describe('price lists (step 1)', () => {
  it('prices a line from a list open to everyone in the channel', async () => {
    const cap = await product('Cap', '50.00');
    const list = ok<{ id: string }>(
      await call('POST', '/price-list', {
        name: uniqueName('Club'),
        channel_id: pl.id,
        assignments: [{ type: 'channel_audience', audience_scope: 'everyone' }],
        activate: true,
      }),
      201,
    );
    ok(
      await call('POST', `/price-list/${list.id}/entries`, {
        items: [{ variant_id: variantOf(cap), price_amount: '40.00' }],
      }),
    );
    const checkout = await create({ lines: [{ variant_id: variantOf(cap), quantity: 1 }] });
    expect(checkout.lines[0]?.unit_price.gross).toBe('40.00');
    expect(checkout.totals.subtotal).toEqual({ gross: '40.00', net: '32.52' });
    const detail = ok<{ lines: { price_source: string; price_list_id: string | null }[] }>(
      await call('GET', `/checkout/${checkout.id}`),
    );
    expect(detail.lines[0]).toMatchObject({ price_source: 'price_list', price_list_id: list.id });
  });
});

describe('AC-F15-21 tax app failure', () => {
  it('blocks completion when the tax app times out without fallback; browsing still works', async () => {
    await taxConfig({ strategy: 'tax_app', tax_app_id: newId(), tax_app_failure_policy: 'block' });
    try {
      const checkout = await create({
        email: 'tax@example.com',
        lines: [{ variant_id: variantOf(tee), quantity: 1 }],
        shipping_address: ADDRESS,
        billing_same_as_shipping: true,
      });
      // The app answers nothing yet (F12.6): flat rates.
      expect(checkout.totals.tax_status).toBe('calculated');

      taxApp.failing = true;
      const failed = ok(
        await sf(`/checkout/${checkout.id}/lines`, {
          lines: [{ variant_id: variantOf(tee), quantity: 1 }],
        }),
      );
      expect(failed.totals.tax_status).toBe('error');
      expect(failed.problems.find((p) => p.code === 'TAX_CALCULATION_FAILED')).toMatchObject({
        severity: 'blocking',
      });
      expect(failed.can_complete).toBe(false);
      expect(failed.lines[0]?.quantity).toBe(2);
      const admin = ok<{ tax_error: { code: string } | null }>(
        await call('GET', `/checkout/${checkout.id}`),
      );
      expect(admin.tax_error?.code).toBe('TAX_APP_FAILED');

      // fallback_flat_rates: flat rates, flagged as an estimate.
      await taxConfig({ tax_app_failure_policy: 'fallback_flat_rates' });
      const fallback = ok(
        await sf(`/checkout/${checkout.id}/lines`, {
          lines: [{ variant_id: variantOf(tee), quantity: 1 }],
        }),
      );
      expect(fallback.totals).toMatchObject({ tax_status: 'estimated', tax_total: '55.54' });
      expect(codes(fallback)).toEqual(['DELIVERY_METHOD_REQUIRED', 'TAX_ESTIMATED']);
    } finally {
      taxApp.failing = false;
      await taxConfig({ strategy: 'flat_rates', tax_app_id: null, tax_app_failure_policy: null });
    }
  });
});
