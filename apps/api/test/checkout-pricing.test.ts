import { db, newId, runInScope, schema, sql } from '@commerce/db';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { generateToken } from '../src/api-keys/token.js';
import {
  ListingBasePrices,
  unitsOf,
  type AppliedDiscountInput,
  type BasePriceLine,
  type DiscountEngine,
  type DiscountLine,
  type DiscountResult,
  type PricingContext,
  type TaxCalculator,
  type TaxResult,
  type TaxedAmount,
  type Tenders,
} from '../src/checkout/pricing/steps.js';
import type { DeliveryOption, DeliverySnapshot } from '@commerce/contracts';
import type { CheckoutDeliveryOptions } from '../src/shipping/checkout-delivery.js';
import { roundCurrency } from '../src/taxes/engine/money.js';
import { startCatalogApp, uniqueName, type CatalogApp, type Json } from './support/catalog-app.js';

/**
 * F15.2 pricing pipeline skeleton with stub steps: the price hash (AC-F15-03), the totals
 * invariants (AC-F15-25) and `checkout_discount` persistence (§5.3).
 */

/** Step 1 that counts its runs: one per pipeline run that has lines. */
class CountingBasePrices extends ListingBasePrices {
  runs = 0;
  override resolve(ctx: PricingContext, lines: readonly BasePriceLine[]) {
    this.runs += 1;
    return super.resolve(ctx, lines);
  }
}

/** 10 % order discount, allocated by line amount; the rounding remainder goes to the last line. */
class TenPercentOff implements DiscountEngine {
  evaluate(_ctx: PricingContext, lines: readonly DiscountLine[]): Promise<DiscountResult> {
    const amounts = lines.map((l) => l.baseUnit * BigInt(l.quantity));
    const total = amounts.reduce((a, b) => a + b, 0n);
    const amount = ((total / 10n + 50n) / 100n) * 100n; // 2 decimals
    const allocations = lines.map((l, i) => ({
      lineId: l.lineId,
      amount: total === 0n ? 0n : (((amounts[i] as bigint) * amount) / total / 100n) * 100n,
    }));
    const allocated = allocations.reduce((a, b) => a + b.amount, 0n);
    const last = allocations.at(-1);
    if (last) last.amount += amount - allocated;
    const applied: AppliedDiscountInput[] =
      amount === 0n
        ? []
        : [
            {
              scope: 'order',
              lineId: null,
              source: 'manual',
              sourceId: null,
              promotionRuleId: null,
              voucherCode: null,
              voucherCodeId: null,
              discountClass: 'order',
              promotionType: null,
              name: 'Ten off',
              reason: null,
              valueType: 'percentage',
              value: 100_000n,
              amount,
              allocations,
              quantityAffected: null,
              applicationCount: 1,
              isGiftReward: false,
            },
          ];
    return Promise.resolve({
      lines: new Map(
        lines.map((l) => [l.lineId, { catalogueUnit: l.baseUnit, lineOfferAmount: 0n }]),
      ),
      applied,
    });
  }
  evaluateShipping(): Promise<AppliedDiscountInput | null> {
    return Promise.resolve(null);
  }
  version(): Promise<string> {
    return Promise.resolve('ten');
  }
}

/** 23 % VAT included in gross prices. */
class Vat23 implements TaxCalculator {
  calculate(_ctx: PricingContext, doc: Parameters<TaxCalculator['calculate']>[1]) {
    const taxed = (gross: bigint, undiscounted: bigint): TaxedAmount => {
      const roundedNet = roundCurrency(gross * 100n, 123n, 2);
      const uNet = roundCurrency(undiscounted * 100n, 123n, 2);
      return {
        net: roundedNet,
        gross,
        tax: gross - roundedNet,
        rate: 230_000n,
        undiscountedNet: uNet,
        undiscountedGross: undiscounted,
      };
    };
    const result: TaxResult = {
      status: 'calculated',
      displayGrossPrices: true,
      lines: new Map(doc.lines.map((l) => [l.lineId, taxed(l.amount, l.undiscountedAmount)])),
      shipping: taxed(doc.shipping?.amount ?? 0n, doc.shipping?.undiscounted ?? 0n),
      error: null,
      taxExemptionId: null,
    };
    return Promise.resolve(result);
  }
  version(): Promise<string> {
    return Promise.resolve('vat23');
  }
}

class GiftCard20 implements Tenders {
  apply(_ctx: PricingContext, totalGross: bigint) {
    const card = 200_000n;
    return Promise.resolve({
      giftCardApplied: totalGross < card ? totalGross : card,
      storeCreditApplied: 0n,
    });
  }
}

type Result = { status: number; body: Json };
type Amounts = { net: string; gross: string };
type Checkout = {
  id: string;
  lines: { id: string; discounts: { amount: string }[] }[];
  discounts: {
    amount: string;
    scope: string;
    allocations: { line_id: string; amount: string }[];
  }[];
  totals: {
    subtotal: Amounts;
    shipping: Amounts;
    total: Amounts;
    tax_total: string;
    gift_card_applied: string;
    store_credit_applied: string;
    amount_due: string;
    order_discount: string;
    tax_status: string;
  };
  prices_expire_at: string;
};

const base = new CountingBasePrices();
let clock = new Date();
let app: CatalogApp;
let admin: string;
let pk: string;
let pl: { uuid: string; id: string };
let tee: string;
let mug: string;

async function sf(path: string, body?: Json, method: 'GET' | 'POST' = 'POST'): Promise<Result> {
  const response = await app.app.inject({
    method,
    url: `/storefront/api${path}`,
    remoteAddress: '198.51.100.8',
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
const call = (method: 'GET' | 'POST', url: string, body?: Json) =>
  app.call(admin, method, url, body);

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

async function variant(productType: string, categoryId: string, price: string): Promise<string> {
  const minutes = (n: number) => new Date(Date.now() + n * 60_000).toISOString();
  const made = ok<{ variants: { id: string }[] }>(
    await call('POST', '/product', {
      product_type: productType,
      name: uniqueName('Item'),
      status: 'active',
      primary_category: categoryId,
      channel_listings: [
        {
          channel: pl.id,
          is_published: true,
          published_at: minutes(-5),
          available_for_purchase_at: minutes(-1),
        },
      ],
      variants: [
        {
          sku: `CP-${newId().slice(0, 12)}`,
          channel_listings: [{ channel: pl.id, price }],
        },
      ],
    }),
    201,
  );
  return made.variants[0]?.id as string;
}

/** One flat 15.00 method (F17 is not under test here). */
const flatOption = {
  id: 'shm_flat',
  type: 'shipping',
  name: 'Flat',
  description: null,
  price: { amount: '15.00', currency: 'PLN' },
  tax_class_id: null,
  carrier: null,
  service_code: null,
  requires_pickup_point: false,
  estimate: null,
  metadata: {},
} as unknown as DeliveryOption;
const flatDelivery: CheckoutDeliveryOptions = {
  list: () => Promise.reject(new Error('not used')),
  validate: () =>
    Promise.resolve({
      option: flatOption,
      snapshot: { pickup_point_snapshot: null } as unknown as DeliverySnapshot,
    }),
  quote: () =>
    Promise.resolve({ price: 150_000n, taxClassId: null, valid: true, invalidReason: null }),
  version: () => Promise.resolve('flat'),
};

beforeAll(async () => {
  app = await startCatalogApp({
    slug: 'checkout-pricing',
    checkout: {
      now: () => clock,
      delivery: flatDelivery,
      steps: {
        basePrices: base,
        discounts: new TenPercentOff(),
        taxes: new Vat23(),
        tenders: new GiftCard20(),
      },
    },
  });
  pl = await app.seedChannel('PL', 'PLN');
  await app.inEnvironment(() =>
    db
      .update(schema.channel)
      .set({ status: 'active' })
      .where(sql`${schema.channel.id} = ${pl.uuid}`),
  );
  admin = await app.seedKey([
    'products:read',
    'products:write',
    'products:publish',
    'product_types:read',
    'product_types:write',
    'categories:read',
    'categories:write',
    'checkouts:read',
  ]);
  pk = await publishable();
  const productType = ok<{ id: string }>(
    await call('POST', '/product-type', { name: uniqueName('Goods'), has_variants: true }),
    201,
  ).id;
  const categoryId = ok<{ id: string }>(
    await call('POST', '/category', { name: uniqueName('Goods') }),
    201,
  ).id;
  tee = await variant(productType, categoryId, '99.00');
  mug = await variant(productType, categoryId, '33.33');
}, 180_000);
afterAll(() => app.stop());

const units = (value: string) => unitsOf(value);

describe('AC-F15-25 totals invariants (stub steps)', () => {
  it('holds every invariant and persists the order discount with its allocations', async () => {
    const created = ok(
      await sf('/checkout', {
        channel: pl.id,
        lines: [
          { variant_id: tee, quantity: 2 },
          { variant_id: mug, quantity: 3 },
        ],
      }),
      201,
    );
    const c = ok(await sf(`/checkout/${created.id}/delivery`, { option_id: 'shm_flat' }));
    const t = c.totals;
    expect(t.tax_status).toBe('calculated');
    expect(units(t.total.gross)).toBe(units(t.subtotal.gross) + units(t.shipping.gross));
    expect(units(t.total.net)).toBe(units(t.subtotal.net) + units(t.shipping.net));
    expect(units(t.tax_total)).toBe(units(t.total.gross) - units(t.total.net));
    expect(units(t.amount_due)).toBe(
      units(t.total.gross) - units(t.gift_card_applied) - units(t.store_credit_applied),
    );
    // 198.00 + 99.99 = 297.99; 10 % = 29.80; + 15.00 shipping; − 20.00 gift card.
    expect(t.order_discount).toBe('29.80');
    expect(t.subtotal.gross).toBe('268.19');
    expect(t.total.gross).toBe('283.19');
    expect(t.amount_due).toBe('263.19');

    expect(c.discounts).toHaveLength(1);
    const [discount] = c.discounts;
    expect(discount?.scope).toBe('order');
    const allocated = (discount?.allocations ?? []).reduce((s, a) => s + units(a.amount), 0n);
    expect(allocated).toBe(units(discount?.amount ?? '0'));
    expect(c.lines.flatMap((l) => l.discounts).length).toBe(2);

    const rows = await app.inEnvironment(() =>
      db
        .select()
        .from(schema.checkoutDiscount)
        .where(sql`true`),
    );
    expect(rows.filter((r) => r.amount === '29.8000')).toHaveLength(1);
  });
});

describe('AC-F15-03 price hash', () => {
  it('runs the pipeline once for unchanged reads and unchanged hash inputs', async () => {
    const c = ok(
      await sf('/checkout', { channel: pl.id, lines: [{ variant_id: tee, quantity: 1 }] }),
      201,
    );
    const runs = base.runs;
    const calculatedAt = async () => {
      const read = ok<{ prices_calculated_at: string; pricing_version: number }>(
        await call('GET', `/checkout/${c.id}`),
      );
      return {
        prices_calculated_at: read.prices_calculated_at,
        pricing_version: read.pricing_version,
      };
    };
    const first = await calculatedAt();

    ok(await sf(`/checkout/${c.id}`, undefined, 'GET'));
    ok(await sf(`/checkout/${c.id}`, undefined, 'GET'));
    // Checkout metadata is not a hash input: the mutation reuses the stored prices.
    ok(await sf(`/checkout/${c.id}/metadata`, { metadata: { note: 'x' } }));
    expect(base.runs).toBe(runs);
    expect(await calculatedAt()).toEqual(first);

    // A changed input runs the pipeline again.
    ok(await sf(`/checkout/${c.id}/lines`, { lines: [{ variant_id: mug, quantity: 1 }] }));
    expect(base.runs).toBe(runs + 1);
    const second = await calculatedAt();
    expect(second.pricing_version).toBe(first.pricing_version + 1);

    // Past `prices_expire_at`, the first read recalculates; the next one does not.
    clock = new Date(clock.getTime() + 61 * 60_000);
    const stale = ok<{ prices_stale: boolean }>(await call('GET', `/checkout/${c.id}`));
    expect(stale.prices_stale).toBe(true);
    ok(await sf(`/checkout/${c.id}`, undefined, 'GET'));
    ok(await sf(`/checkout/${c.id}`, undefined, 'GET'));
    expect(base.runs).toBe(runs + 2);
    const third = await calculatedAt();
    expect(third.prices_calculated_at).not.toBe(second.prices_calculated_at);
    // Same outputs: the version stays.
    expect(third.pricing_version).toBe(second.pricing_version);
  });
});
