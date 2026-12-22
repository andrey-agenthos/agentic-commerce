import { decodePublicId, type AudienceDefinition, type AudienceNode } from '@commerce/contracts';
import { db, newId, schema, sql } from '@commerce/db';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  compareAudiences,
  customerMatchesAudience,
  listAudienceCustomerIds,
} from '../src/automations/audiences.js';
import {
  errorOf,
  startCatalogApp,
  uniqueName,
  type CatalogApp,
  type Json,
} from './support/catalog-app.js';

/**
 * F19.5 part 1 audiences (§5.8, §8.4, §9.3, 03 C-28): conditions over F14, F18 and F19 data,
 * the preview, stored definitions (AC-F19-89, AC-F19-90) and the daily comparison.
 */

const DAY = 86_400_000;
let now = new Date('2026-12-20T10:00:00Z');

let app: CatalogApp;
let admin: string;
let reader: string;
let channelId: string;
let productId: string;
let productRef: string;
let categoryRef: string;
let sequence = 0;

type Result = { status: number; body: Json };
// eslint-disable-next-line @typescript-eslint/no-unnecessary-type-parameters -- the caller names the body shape
const ok = <T = Json>(result: Result, status = 200): T => {
  expect(result.status, JSON.stringify(result.body)).toBe(status);
  return result.body as unknown as T;
};
const post = (path: string, body: Json) => app.call(admin, 'POST', path, body);
const uuid = (prefix: string, id: string) => decodePublicId(prefix, id) as string;

type Shopper = { id: string; uuid: string; email: string };

async function shopper(name: string): Promise<Shopper> {
  const email = `${name}.${String((sequence += 1))}@example.com`;
  const made = ok<{ id: string }>(await post('/customer', { email, first_name: name }), 201);
  return { id: made.id, uuid: uuid('cus', made.id), email };
}

/** An order placed `daysAgo`, with F14's cached statistics that it leaves behind. */
async function order(customer: Shopper, daysAgo: number, withProduct = false) {
  const id = newId();
  const placedAt = new Date(now.getTime() - daysAgo * DAY);
  await app.inEnvironment(async () => {
    await db.insert(schema.salesOrder).values({
      id,
      environment_id: app.env.id,
      number: String(9000 + (sequence += 1)),
      public_token: `audience-${id}`,
      status: 'fulfilled',
      origin: 'checkout',
      channel_id: channelId,
      customer_id: customer.uuid,
      customer_email: customer.email,
      customer_locale: 'bs',
      billing_address: {
        first_name: 'Ana',
        street_address_1: 'Fejićeva 1',
        city: 'Mostar',
        country: 'BA',
      },
      requires_shipping: false,
      currency: 'BAM',
      prices_entered_with_tax: true,
      display_gross_prices: true,
      tax_calculation_strategy: 'flat_rates',
      shipping_gross_amount: '0',
      shipping_net_amount: '0',
      total_gross_amount: '50.00',
      total_tax_amount: '0',
      amount_due: '0',
      placed_at: placedAt,
    });
    if (withProduct) {
      await db.insert(schema.orderLine).values({
        id: newId(),
        environment_id: app.env.id,
        order_id: id,
        product_id: productId,
        product_type_kind: 'standard',
        product_name: 'Rope',
        variant_name: 'Standard',
        sku: `AUD-${String(sequence)}`,
        is_shipping_required: false,
        quantity: 1,
        undiscounted_unit_price_net_amount: '50',
        undiscounted_unit_price_gross_amount: '50',
        undiscounted_total_price_net_amount: '50',
        undiscounted_total_price_gross_amount: '50',
        base_unit_price_amount: '50',
        line_subtotal_net_amount: '50',
        line_subtotal_gross_amount: '50',
        tax_amount: '0',
        unit_price_net_amount: '50',
        unit_price_gross_amount: '50',
        total_price_net_amount: '50',
        total_price_gross_amount: '50',
      });
    }
    await db.execute(sql`
      update customer
         set orders_count = orders_count + 1,
             first_order_at = least(coalesce(first_order_at, ${placedAt}), ${placedAt}),
             last_order_at = greatest(coalesce(last_order_at, ${placedAt}), ${placedAt})
       where id = ${customer.uuid}::uuid`);
  });
}

const definition = (conditions: AudienceNode[], op: 'and' | 'or' = 'and'): AudienceDefinition => ({
  version: 1,
  root: { type: 'group', op, conditions },
});

type Preview = {
  count: number;
  reachable: { email: number };
  sample: { customer_id: string; name: string | null; email_masked: string }[];
};
const preview = async (conditions: AudienceNode[], op: 'and' | 'or' = 'and', key = admin) =>
  ok<Preview>(
    await app.call(key, 'POST', '/segment/preview', {
      definition: definition(conditions, op),
    }),
  );
const sampled = (result: Preview) => result.sample.map((card) => card.customer_id).sort();

const boughtBefore: AudienceNode = {
  type: 'order_aggregate',
  metric: 'orders_count',
  operator: 'gte',
  value: 1,
};
const lapsed: AudienceNode = {
  type: 'group',
  op: 'and',
  conditions: [
    boughtBefore,
    { type: 'order_aggregate', metric: 'days_since_last_order', operator: 'gte', value: 90 },
  ],
};

let old: Shopper;
let recent: Shopper;
let never: Shopper;

beforeAll(async () => {
  app = await startCatalogApp({ slug: 'audiences', automations: { now: () => now } });
  const channel = await app.seedChannel('BA', 'BAM');
  channelId = channel.uuid;
  admin = await app.seedKey([
    'customers:read',
    'customers:write',
    'segments:read',
    'segments:write',
    'segments:delete',
    'messages:manage_consent',
    'categories:read',
    'categories:write',
    'products:read',
    'products:write',
    'product_types:read',
    'product_types:write',
  ]);
  reader = await app.seedKey(['segments:read']);
  const type = ok<{ id: string }>(
    await post('/product-type', { name: uniqueName('Gym'), has_variants: false }),
    201,
  );
  const category = ok<{ id: string }>(await post('/category', { name: uniqueName('Gym') }), 201);
  const product = ok<{ id: string }>(
    await post('/product', {
      product_type: type.id,
      name: uniqueName('Rope'),
      primary_category: category.id,
    }),
    201,
  );
  productId = uuid('prd', product.id);
  productRef = product.id;
  categoryRef = category.id;
  old = await shopper('Old');
  recent = await shopper('Recent');
  never = await shopper('Never');
  await order(old, 120, true);
  await order(recent, 10);
}, 180_000);

afterAll(async () => {
  await app.stop();
});

describe('what a condition picks (§8.4)', () => {
  it('AC-F19-89 leaves a customer who never ordered out of the lapsed audience', async () => {
    const result = await preview([lapsed]);
    expect(result.count).toBe(1);
    expect(sampled(result)).toEqual([old.id]);
    expect(result.sample[0]?.email_masked).not.toContain(old.email);
  });

  it('combines conditions with all and any', async () => {
    const ordered30: AudienceNode = {
      type: 'order_aggregate',
      metric: 'last_order_at',
      operator: 'within_last',
      value: { amount: 30, unit: 'day' },
    };
    const zero: AudienceNode = {
      type: 'order_aggregate',
      metric: 'orders_count',
      operator: 'eq',
      value: 0,
    };
    expect(sampled(await preview([ordered30, zero], 'and'))).toEqual([]);
    expect(sampled(await preview([ordered30, zero], 'or'))).toEqual([never.id, recent.id].sort());
    expect((await preview([])).count).toBe(3);
  });

  it('asks F18 who bought a product or a category (03 C-28)', async () => {
    const bought = (kind: 'product' | 'category', id: string, never_ = false): AudienceNode => ({
      type: 'product_affinity',
      action: 'purchased',
      target: { kind, ids: [id], include_descendants: true },
      ...(never_ ? { count: { operator: 'eq', value: 0 } } : {}),
    });
    expect(sampled(await preview([bought('product', productRef)]))).toEqual([old.id]);
    expect(sampled(await preview([bought('category', categoryRef)]))).toEqual([old.id]);
    expect(sampled(await preview([bought('product', productRef, true)]))).toEqual(
      [never.id, recent.id].sort(),
    );
  });

  it('counts who can receive email from consent and blocked addresses', async () => {
    ok(
      await post('/consent/update', {
        customer_id: recent.id,
        channel: 'email',
        status: 'subscribed',
        source_detail: 'Asked in store',
      }),
    );
    const everyone = await preview([]);
    expect(everyone.reachable.email).toBe(1);
    const agreed = await preview([{ type: 'consent', channel: 'email', status: 'reachable' }]);
    expect(sampled(agreed)).toEqual([recent.id]);
  });

  it('hides the people from a caller who may not read customers', async () => {
    const result = await preview([], 'and', reader);
    expect(result).toMatchObject({ count: 3, sample: [] });
  });

  it('refuses a condition only a check step can use', async () => {
    const result = await app.call(admin, 'POST', '/segment/preview', {
      definition: definition([
        {
          type: 'context',
          field: 'checkout.total',
          operator: 'gte',
          value: { amount: '10', currency: 'BAM' },
        },
      ]),
    });
    expect(errorOf(result)?.code).toBe('INVALID');
  });
});

describe('saved audiences (§9.3)', () => {
  it('AC-F19-90 keeps a rule that matches no sentence exactly as sent', async () => {
    const custom = definition([
      {
        type: 'order_aggregate',
        metric: 'aov',
        operator: 'lt',
        value: { amount: '20', currency: 'BAM' },
      },
      lapsed,
    ]);
    const made = ok<{ id: string; member_count: number; version: number }>(
      await post('/segment', { name: 'Custom', definition: custom }),
      201,
    );
    const renamed = ok<{ definition: unknown; name: string }>(
      await app.call(admin, 'PATCH', `/segment/${made.id}`, { name: 'Custom rule' }),
    );
    expect(renamed.definition).toEqual(custom);
    const listed = ok<{ items: { id: string; name: string }[] }>(
      await app.call(admin, 'GET', '/segment'),
    );
    expect(listed.items.map((item) => item.name)).toContain('Custom rule');
  });

  it('refuses a second audience with the same name and forgets a deleted one', async () => {
    const made = ok<{ id: string; member_count: number }>(
      await post('/segment', { name: 'Buyers', definition: definition([boughtBefore]) }),
      201,
    );
    expect(made.member_count).toBe(2);
    expect(
      errorOf(await post('/segment', { name: 'buyers', definition: definition([]) }))?.code,
    ).toBe('INVALID');
    ok(await app.call(admin, 'DELETE', `/segment/${made.id}`));
    expect((await app.call(admin, 'GET', `/segment/${made.id}`)).status).toBe(404);
    ok(await post('/segment', { name: 'Buyers', definition: definition([]) }), 201);
  });
});

describe('the daily comparison and the engine functions', () => {
  it('publishes who newly entered, not who was there at the start', async () => {
    const made = ok<{ id: string }>(
      await post('/segment', { name: 'Starters', definition: definition([boughtBefore]) }),
      201,
    );
    const segmentId = uuid('seg', made.id);
    const usage = { startingAudienceIds: () => Promise.resolve([segmentId]) };
    const run = () => app.inEnvironment(() => compareAudiences(app.env.id, usage, now));
    const entered = async () =>
      (await app.eventsOf('segment.entered'))
        .map((event) => event.data as Json)
        .filter((data) => data['segment_id'] === made.id)
        .map((data) => data['customer_id']);

    expect(await run()).toEqual({ entered: 0, exited: 0 });
    expect(await entered()).toEqual([]);

    await order(never, 0);
    now = new Date(now.getTime() + DAY);
    expect(await run()).toEqual({ entered: 1, exited: 0 });
    expect(await entered()).toEqual([never.id]);
    expect(await run()).toEqual({ entered: 0, exited: 0 });

    await app.inEnvironment(async () => {
      expect(await customerMatchesAudience(app.env.id, segmentId, never.uuid, now)).toBe(true);
      expect(await customerMatchesAudience(app.env.id, newId(), never.uuid, now)).toBe(false);
      expect((await listAudienceCustomerIds(app.env.id, segmentId, now)).sort()).toEqual(
        [old.uuid, recent.uuid, never.uuid].sort(),
      );
    });
  });
});
