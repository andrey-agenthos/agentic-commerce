import { encodePublicId, type Order } from '@commerce/contracts';
import { db, newId, schema, sql } from '@commerce/db';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { earnOrder, type EarnFacts } from '../src/loyalty/order-earn.js';
import { startCatalogApp, type CatalogApp, type Json } from './support/catalog-app.js';

/**
 * F20.4 earning conditions: gift card and store credit tenders off the basis (BR-F20-11), the
 * first order rule (BR-F20-14/15), `order_number_in_lifetime`, category selectors through the
 * F13 catalogue facts and per-member caps on purchase rules (BR-F20-17).
 */

let app: CatalogApp;
let admin: string;
let channelId: string;

type Result = { status: number; body: Json };
// eslint-disable-next-line @typescript-eslint/no-unnecessary-type-parameters -- the caller names the body shape
const ok = <T>(result: Result, status = 200): T => {
  expect(result.status, JSON.stringify(result.body)).toBe(status);
  return result.body as unknown as T;
};
const call = (method: 'GET' | 'POST' | 'PATCH', url: string, body?: Json) =>
  app.call(admin, method, url, body);
const rule = (body: Json) => call('POST', '/loyalty/earn-rules', body);
const balance = (customer: string) =>
  call('GET', `/loyalty/member?customer_id=${customer}`).then(
    (result) => ok<{ balance_available: number }>(result).balance_available,
  );

async function newMember(): Promise<string> {
  const raw = newId();
  await app.inEnvironment(() =>
    db.execute(sql`insert into customer (id, email) values (${raw}, ${`${raw}@example.com`})`),
  );
  const customer = encodePublicId('cus', raw);
  ok(await call('POST', '/loyalty/members/enroll', { customer_id: customer }));
  return customer;
}

function order(
  customer: string,
  net: string,
  payment: { gift_card_tender?: string; store_credit_tender?: string } = {},
): Order {
  return {
    id: encodePublicId('ord', newId()),
    origin: 'checkout',
    currency: 'BAM',
    customer: { id: customer, email: null, first_name: null, last_name: null, is_guest: false },
    channel: { id: channelId, slug: 'lecd', code: 'LECD', currency: 'BAM', color: null },
    lines: [
      {
        id: 'orl_0',
        product_id: 'prd_boot',
        variant_id: null,
        is_gift: false,
        is_gift_card: false,
        product_type_kind: 'physical',
        total_price: { net, gross: net },
        quantity: 1,
        quantity_refunded: 0,
        quantity_cancelled: 0,
      },
    ],
    totals: {
      shipping: { net: '0.00', gross: '0.00' },
      total: { net: '1000.00', gross: '1000.00' },
    },
    payment: { gift_card_tender: '0.00', store_credit_tender: '0.00', ...payment },
    refunds: [],
    paid_at: new Date().toISOString(),
    placed_at: new Date().toISOString(),
    fulfilled_at: null,
  } as unknown as Order;
}

const earn = (value: Order, facts: EarnFacts = {}) =>
  app.inEnvironment(async () => {
    const [program] = await db.select().from(schema.loyaltyProgram).limit(1);
    if (!program) throw new Error('no program');
    const environment = {
      id: app.env.id,
      organization_id: app.orgId,
      store_id: app.env.storeId,
      type: 'production',
    };
    return earnOrder(environment, program, value, new Date(), facts);
  });

beforeAll(async () => {
  app = await startCatalogApp({ slug: 'loyalty-earn-conditions' });
  admin = await app.seedKey(['loyalty:read', 'loyalty:write']);
  const channel = await app.seedChannel('LECD', 'BAM');
  channelId = channel.id;
  ok(
    await call('POST', '/loyalty/program', {
      name: 'Conditions Club',
      liability_currency: 'BAM',
      liability_point_value_amount: '0.01',
      earn_basis_tax_mode: 'net',
      rounding_mode: 'floor',
      pending_mode: 'immediate',
      expiry_policy: 'none',
      earn_exclude_gift_card_tender: true,
      earn_exclude_store_credit_tender: true,
      channels: [{ channel_id: channel.id, point_value_amount: '0.01', earn_points_per_unit: '1' }],
    }),
    201,
  );
  ok(await call('POST', '/loyalty/program/activate', {}));
}, 180_000);

afterAll(() => app.stop());

describe('F20.4 earning conditions', () => {
  it('takes gift card and store credit tenders off the basis (BR-F20-11)', async () => {
    const customer = await newMember();
    await earn(
      order(customer, '100.00', { gift_card_tender: '30.00', store_credit_tender: '10.00' }),
    );
    expect(await balance(customer)).toBe(60);
    // More tender than basis: nothing earns.
    const other = await newMember();
    await earn(order(other, '20.00', { gift_card_tender: '25.00' }));
    expect(await balance(other)).toBe(0);
  });

  it('awards the first order rule once, on the first order only', async () => {
    const first = ok<{ id: string }>(
      await rule({
        rule_type: 'first_order',
        name: 'Welcome order',
        award_mode: 'fixed',
        points_fixed: 50,
      }),
      201,
    );
    const customer = await newMember();
    await earn(order(customer, '10.00'), { orderNumber: 2 });
    expect(await balance(customer)).toBe(10);
    const fresh = await newMember();
    await earn(order(fresh, '10.00'), { orderNumber: 1 });
    expect(await balance(fresh)).toBe(60);
    // A second "first" order (the guard flag) earns no second bonus.
    await earn(order(fresh, '10.00'), { orderNumber: 1 });
    expect(await balance(fresh)).toBe(70);
    ok(await call('PATCH', `/loyalty/earn-rules/${first.id}`, { is_active: false }));
  });

  it('matches order_number_in_lifetime and category selectors with their facts', async () => {
    ok(
      await rule({
        rule_type: 'purchase',
        name: 'Second order bonus',
        award_mode: 'fixed',
        points_fixed: 30,
        conditions: { order_number_in_lifetime: { op: 'eq', value: 2 } },
      }),
      201,
    );
    ok(
      await rule({
        rule_type: 'purchase',
        name: 'Shoes ×3',
        award_mode: 'multiplier',
        multiplier: '3',
        scope: 'line',
        conditions: { products: { include: { category_ids: ['cat_shoes'] } } },
      }),
      201,
    );
    const customer = await newMember();
    // No facts: the order number is unknown and the line has no category.
    await earn(order(customer, '10.00'));
    expect(await balance(customer)).toBe(10);
    const shoes = new Map([
      [
        'orl_0',
        { product_id: 'prd_boot', variant_id: null, category_ids: ['cat_root', 'cat_shoes'] },
      ],
    ]);
    await earn(order(customer, '10.00'), { orderNumber: 2, lines: shoes });
    expect(await balance(customer)).toBe(10 + 30 + 30);
    await earn(order(customer, '10.00'), { orderNumber: 3, lines: shoes });
    expect(await balance(customer)).toBe(70 + 30);
  });

  it('caps a purchase bonus per member and period (BR-F20-17)', async () => {
    ok(
      await rule({
        rule_type: 'purchase',
        name: 'Once a month',
        award_mode: 'fixed',
        points_fixed: 20,
        cap_period: 'month',
        cap_count_per_member: 1,
      }),
      201,
    );
    const customer = await newMember();
    await earn(order(customer, '10.00'), { orderNumber: 5 });
    await earn(order(customer, '10.00'), { orderNumber: 6 });
    expect(await balance(customer)).toBe(10 + 20 + 10);
  });
});
