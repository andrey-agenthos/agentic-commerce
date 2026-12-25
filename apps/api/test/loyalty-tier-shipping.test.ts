import { encodePublicId } from '@commerce/contracts';
import { db, eq, newId, schema, sql } from '@commerce/db';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startCatalogApp, uniqueName, type CatalogApp, type Json } from './support/catalog-app.js';

/**
 * F20.7 free shipping per tier (BR-F20-46, AC-F20-17): the tier's F13 shipping promotion is
 * created live for the tier's members, follows the benefit (minimum per currency), is archived
 * when the benefit or the tier goes away and comes back as the same promotion; pricing reads the
 * member's tier through the `loyaltyTierOf` port.
 */

type Result = { status: number; body: Json };
type Tier = { id: string; version: number; free_shipping_promotion_id: string | null };
type Promotion = {
  id: string;
  type: string;
  status: string;
  eligible_loyalty_tier_ids: string[];
  requires_login: boolean;
  external_reference: string | null;
  rules: { reward_type: string; reward_value: number; order_predicate: Json | null }[];
};
type Simulation = { shipping_discount: { amount: string } | null };

let app: CatalogApp;
let admin: string;
let channel: { uuid: string; id: string };
let variantId: string;
let gold: Tier;
let goldCustomer: string;
let baseCustomer: string;

// eslint-disable-next-line @typescript-eslint/no-unnecessary-type-parameters -- the caller names the body shape
const ok = <T>(result: Result, status = 200): T => {
  expect(result.status, JSON.stringify(result.body)).toBe(status);
  return result.body as unknown as T;
};
const call = (method: 'GET' | 'POST' | 'PATCH', url: string, body?: Json) =>
  app.call(admin, method, url, body);
const promotion = (id: string) => call('GET', `/promotion/${id}`).then((r) => ok<Promotion>(r));
const simulate = (customer: string, quantity: number) =>
  call('POST', '/discount/simulate', {
    channel: channel.id,
    customer_id: customer,
    lines: [{ variant_id: variantId, quantity }],
    shipping: { price_override: '10.00' },
  }).then((r) => ok<Simulation>(r));

async function customer(email: string): Promise<string> {
  const raw = newId();
  await app.inEnvironment(() =>
    db.execute(sql`insert into customer (id, email) values (${raw}, ${email})`),
  );
  const id = encodePublicId('cus', raw);
  ok(await call('POST', '/loyalty/members/enroll', { customer_id: id }));
  return id;
}

beforeAll(async () => {
  app = await startCatalogApp({
    slug: 'loyalty-tier-shipping',
    products: {
      settings: {
        read: () =>
          Promise.resolve({
            skuRequired: false,
            trackInventoryDefault: false,
            weightUnit: 'kg',
            requireCategoryOnPublish: false,
            omnibusMode: 'off',
          }),
      },
    },
  });
  admin = await app.seedKey([
    'loyalty:read',
    'loyalty:write',
    'discounts:read',
    'products:read',
    'products:write',
    'products:publish',
    'product_types:write',
  ]);
  channel = await app.seedChannel('FS', 'BAM');
  await app.inEnvironment(() =>
    db.update(schema.channel).set({ status: 'active' }).where(eq(schema.channel.id, channel.uuid)),
  );
  const type = ok<{ id: string }>(
    await call('POST', '/product-type', {
      name: uniqueName('Shirts'),
      has_variants: true,
      is_shipping_required: true,
    }),
    201,
  );
  const made = ok<{ variants: { id: string }[] }>(
    await call('POST', '/product', {
      product_type: type.id,
      name: uniqueName('Shirt'),
      status: 'active',
      channel_listings: [{ channel: channel.id, is_published: true }],
      variants: [
        {
          sku: `FS-${String(Date.now())}`,
          channel_listings: [{ channel: channel.id, price: '40.00' }],
        },
      ],
    }),
    201,
  );
  variantId = made.variants[0]?.id ?? '';
  ok(
    await call('POST', '/loyalty/program', {
      name: 'Club',
      liability_currency: 'BAM',
      liability_point_value_amount: '0.01',
      earn_basis_tax_mode: 'net',
      rounding_mode: 'floor',
      pending_mode: 'immediate',
      expiry_policy: 'none',
      tier_metric: 'points',
      tier_period: 'rolling_12_months',
      tier_retention_months: 12,
      tier_grace_days: 30,
      tier_downgrade_mode: 'to_qualified',
      channels: [{ channel_id: channel.id, point_value_amount: '0.01', earn_points_per_unit: '1' }],
    }),
    201,
  );
  ok(await call('POST', '/loyalty/program/activate', {}));
  ok(await call('POST', '/loyalty/tiers', { name: 'Base', threshold_value: '0' }), 201);
  gold = ok<Tier>(
    await call('POST', '/loyalty/tiers', {
      name: 'Gold',
      threshold_value: '1000',
      benefits: { free_shipping: { enabled: true, min_order_amount: { BAM: '100.00' } } },
    }),
    201,
  );
  goldCustomer = await customer('gold@example.com');
  baseCustomer = await customer('base@example.com');
  const member = ok<{ id: string }>(
    await call('GET', `/loyalty/member?customer_id=${goldCustomer}`),
  );
  const until = new Date(Date.now() + 90 * 86_400_000).toISOString().slice(0, 10);
  ok(
    await call('POST', `/loyalty/members/${member.id}/tier`, {
      tier_id: gold.id,
      locked_until: until,
    }),
  );
}, 180_000);

afterAll(() => app.stop());

describe('F20.7 free shipping per tier', () => {
  it('creates a live F13 shipping promotion for the tier (BR-F20-46)', async () => {
    expect(gold.free_shipping_promotion_id).toMatch(/^prm_/);
    const created = await promotion(gold.free_shipping_promotion_id ?? '');
    expect(created).toMatchObject({
      type: 'shipping',
      status: 'active',
      eligible_loyalty_tier_ids: [gold.id],
      requires_login: true,
      external_reference: `loyalty_tier_free_shipping:${gold.id}`,
    });
    expect(created.rules[0]).toMatchObject({ reward_type: 'shipping_discount', reward_value: 100 });
  });

  it('gives the tier free shipping above the minimum, nobody else (AC-F20-17)', async () => {
    expect((await simulate(goldCustomer, 3)).shipping_discount?.amount).toBe('10.00');
    // 40.00 is below the 100.00 minimum.
    expect((await simulate(goldCustomer, 1)).shipping_discount).toBeNull();
    expect((await simulate(baseCustomer, 3)).shipping_discount).toBeNull();
  });

  it('archives the promotion with the benefit and brings the same one back', async () => {
    const off = ok<Tier>(
      await call('PATCH', `/loyalty/tiers/${gold.id}`, {
        benefits: { free_shipping: { enabled: false } },
      }),
    );
    expect(off.free_shipping_promotion_id).toBe(gold.free_shipping_promotion_id);
    expect((await promotion(off.free_shipping_promotion_id ?? '')).status).toBe('archived');
    expect((await simulate(goldCustomer, 3)).shipping_discount).toBeNull();

    // On again without a minimum: the same promotion, live, for any order.
    const on = ok<Tier>(
      await call('PATCH', `/loyalty/tiers/${gold.id}`, {
        benefits: { free_shipping: { enabled: true } },
      }),
    );
    expect(on.free_shipping_promotion_id).toBe(gold.free_shipping_promotion_id);
    const back = await promotion(on.free_shipping_promotion_id ?? '');
    expect(back.status).toBe('active');
    expect(back.rules[0]?.order_predicate).toBeNull();
    expect((await simulate(goldCustomer, 1)).shipping_discount?.amount).toBe('10.00');
  });

  it('archives the promotion with the tier', async () => {
    ok(await call('POST', `/loyalty/tiers/${gold.id}/archive`, {}));
    expect((await promotion(gold.free_shipping_promotion_id ?? '')).status).toBe('archived');
    expect((await simulate(goldCustomer, 3)).shipping_discount).toBeNull();
  });
});
