import { generateToken as generateApiToken } from '../src/api-keys/token.js';
import { db, eq, newId, runInScope, schema, sql } from '@commerce/db';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { resolveForOrder } from '../src/customers/guest-profiles.js';
import {
  resolveCustomerDependencies,
  type CustomerOrderHistory,
  type CustomerOrderSummary,
} from '../src/customers/ports.js';
import { RFM_MIN_POPULATION, rfmTick, scoreRfm } from '../src/customers/stats.js';
import type { OperationContext } from '../src/gateway/handlers.js';
import { startCatalogApp, type CatalogApp, type Json } from './support/catalog-app.js';

/**
 * F14.6 guest profiles, claim, stats and RFM: `customer.resolve_for_order`, the claim of a guest
 * profile with orders (AC-F14-02), `customer.stats_recompute` over the F18 order port, and the
 * nightly RFM scoring (AC-F14-28).
 */

/** F18 stand-in: orders per raw customer id. */
class FakeOrders implements CustomerOrderHistory {
  readonly orders = new Map<string, CustomerOrderSummary[]>();
  readonly returns = new Map<string, number>();
  ordersOf(customerId: string): Promise<number> {
    return Promise.resolve(this.orders.get(customerId)?.length ?? 0);
  }
  summariesOf(customerId: string): Promise<CustomerOrderSummary[]> {
    return Promise.resolve(this.orders.get(customerId) ?? []);
  }
  completedReturnsOf(customerId: string): Promise<number> {
    return Promise.resolve(this.returns.get(customerId) ?? 0);
  }
}

const orders = new FakeOrders();
let app: CatalogApp;
let admin: string;
let pk: string;
let channel: { uuid: string; id: string };

// eslint-disable-next-line @typescript-eslint/no-unnecessary-type-parameters -- the caller names the body shape
const ok = <T = Json>(result: { status: number; body: Json }, status = 200): T => {
  expect(result.status, JSON.stringify(result.body)).toBe(status);
  return result.body as unknown as T;
};

let sequence = 0;
const newEmail = (prefix: string) =>
  `${prefix}.${String((sequence += 1))}.${String(Date.now())}@example.com`;

const order = (
  currency: string,
  total: string,
  daysAgo: number,
  refunded = '0',
): CustomerOrderSummary => ({
  id: newId(),
  currency,
  total,
  refunded,
  placedAt: new Date(Date.now() - daysAgo * 86_400_000),
});

function systemContext(): OperationContext {
  return {
    requestId: 'req_test',
    operation: 'test',
    inputHash: '',
    principal: {
      actor: { type: 'system', id: null },
      organizationId: app.orgId,
      environmentId: app.env.id,
      environmentAccess: 'all',
      permissions: new Set(),
    },
    scope: { kind: 'environment', organizationId: app.orgId, environmentId: app.env.id },
    environment: app.env,
    apiVersion: '2026-12-01',
    request: { ip: '127.0.0.1', userAgent: null, cookieHeader: undefined },
    response: { append: () => undefined },
    cursors: undefined as never,
  };
}

async function storefront(path: string, body: Json) {
  const response = await app.app.inject({
    method: 'POST',
    url: `/storefront/api${path}`,
    remoteAddress: '203.0.113.77',
    headers: { host: '127.0.0.1', authorization: `Bearer ${pk}` },
    payload: body,
  });
  return { status: response.statusCode, body: response.json<Json>() };
}

async function publishable(): Promise<string> {
  const generated = generateApiToken('publishable', 'live');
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

const deps = () => resolveCustomerDependencies({ orders });
const resolve = (input: Parameters<typeof resolveForOrder>[2]) =>
  app.inEnvironment(() => resolveForOrder(deps(), systemContext(), input));
const customerRow = (id: string) =>
  app.inEnvironment(async () => {
    const [row] = await db.select().from(schema.customer).where(eq(schema.customer.id, id));
    if (!row) throw new Error('missing customer');
    return row;
  });

const ADDRESS = {
  first_name: 'Anna',
  last_name: 'Kovač',
  street_address_1: 'Kralja Petra I 12',
  city: 'Banja Luka',
  postal_code: '78000',
  country: 'BA',
  phone: '+387 65 123 456',
};

beforeAll(async () => {
  app = await startCatalogApp({ slug: 'customer-stats', customers: { orders } });
  channel = await app.seedChannel('BA', 'BAM');
  admin = await app.seedKey(['customers:read', 'customers:write', 'customers:configure']);
  pk = await publishable();
}, 180_000);

afterAll(async () => {
  await app.stop();
});

describe('resolve_for_order (F14 §8.9)', () => {
  it('creates a guest profile with the order addresses and reuses it for the next order', async () => {
    const email = newEmail('guest');
    const id = await resolve({
      email: `  ${email.toUpperCase()} `,
      channelId: channel.uuid,
      billing: ADDRESS,
      shipping: { ...ADDRESS, street_address_1: 'Gospodska 5' },
    });
    expect(id).toBeTruthy();
    const row = await customerRow(id as string);
    expect(row.is_guest_profile).toBe(true);
    expect(row.source).toBe('checkout_guest');
    expect(row.first_name).toBe('Anna');
    expect(row.phone).toBe('+38765123456');
    expect(row.default_billing_address_id).not.toBeNull();
    expect(row.default_shipping_address_id).not.toBe(row.default_billing_address_id);
    expect(await resolve({ email, channelId: channel.uuid })).toBe(id);

    const created = (await app.eventsOf('customer.created'))
      .map((event) => event.data as Json)
      .find((data) => String(data['email']).toLowerCase() === email);
    expect(created?.['is_guest_profile']).toBe(true);
    const timeline = ok<{ items: { type: string }[] }>(
      await app.call(admin, 'GET', `/customer/${String(created?.['id'])}/timeline`),
    );
    expect(timeline.items.map((item) => item.type)).toContain('guest_profile_created');
  });

  it('attaches the order to a registered account by email, and to the signed-in customer first', async () => {
    const registered = ok<{ id: string; email: string }>(
      await app.call(admin, 'POST', '/customer', { email: newEmail('registered') }),
      201,
    );
    const raw = await app.inEnvironment(async () => {
      const [row] = await db
        .select({ id: schema.customer.id })
        .from(schema.customer)
        .where(sql`${schema.customer.email} = ${registered.email}`);
      return row?.id;
    });
    expect(await resolve({ email: registered.email, channelId: null })).toBe(raw);
    expect(
      await resolve({ email: newEmail('other'), customerId: registered.id, channelId: null }),
    ).toBe(raw);
  });

  it('keeps no guest profile when the store turns them off', async () => {
    ok(
      await app.call(admin, 'PATCH', '/customer-account-settings', {
        create_guest_profiles: false,
      }),
    );
    try {
      expect(await resolve({ email: newEmail('nobody'), channelId: null })).toBeNull();
    } finally {
      ok(
        await app.call(admin, 'PATCH', '/customer-account-settings', {
          create_guest_profiles: true,
        }),
      );
    }
  });
});

describe('claim (AC-F14-02)', () => {
  it('turns a guest profile with 3 orders into the registered account once the email is confirmed', async () => {
    const email = newEmail('anna');
    const guestId = (await resolve({ email, channelId: channel.uuid })) as string;
    orders.orders.set(guestId, [
      order('BAM', '100.00', 30),
      order('BAM', '50.00', 20),
      order('BAM', '25.50', 10),
    ]);
    const registered = ok<{ customer: { id: string; is_guest_profile: boolean } }>(
      await storefront('/customer/register', {
        email,
        password: 'Plavi konj 2026!',
        channel: channel.id,
      }),
    );
    expect(registered.customer.is_guest_profile).toBe(true);
    const requested = (await app.eventsOf('customer.confirmation_requested'))
      .map((event) => event.data as Json)
      .filter((data) => data['customer_id'] === registered.customer.id);
    const confirmed = ok<{ customer: { id: string; is_guest_profile: boolean } }>(
      await storefront('/customer/confirm-account', { token: requested.at(-1)?.['token'] }),
    );
    expect(confirmed.customer.id).toBe(registered.customer.id);
    expect(confirmed.customer.is_guest_profile).toBe(false);
    const claimed = (await app.eventsOf('customer.account_claimed'))
      .map((event) => event.data as Json)
      .filter((data) => data['customer_id'] === registered.customer.id);
    expect(claimed).toEqual([{ customer_id: registered.customer.id, orders_linked: 3 }]);
    const row = await customerRow(guestId);
    expect(row.is_guest_profile).toBe(false);
  });
});

describe('stats (F14 §8.3)', () => {
  it('recomputes counts, spend per currency, lifetime value with exchange rates, and emits once', async () => {
    const created = ok<{ id: string; email: string }>(
      await app.call(admin, 'POST', '/customer', { email: newEmail('spender') }),
      201,
    );
    const raw = (await resolve({ email: created.email, channelId: null })) as string;
    await app.inEnvironment(() =>
      db.insert(schema.exchangeRate).values({
        environment_id: app.env.id,
        base_currency: 'EUR',
        quote_currency: 'BAM',
        rate: '1.9558300000',
        source: 'manual',
        effective_from: new Date(Date.now() - 86_400_000),
        effective_on: new Date(Date.now() - 86_400_000).toISOString().slice(0, 10),
      } as typeof schema.exchangeRate.$inferInsert),
    );
    orders.orders.set(raw, [
      order('BAM', '100.00', 40),
      order('BAM', '60.00', 5, '20.00'),
      order('EUR', '10.00', 2),
    ]);
    orders.returns.set(raw, 1);
    const result = ok<{
      stats: {
        orders_count: number;
        ltv: { amount: string; currency: string };
        aov: { amount: string; currency: string };
        spend_by_currency: Json[];
        returns_count: number;
        refunded: { amount: string };
        last_order_at: string;
        refreshed_at: string;
      };
    }>(await app.call(admin, 'POST', `/customer/${created.id}/stats-recompute`, {}));
    expect(result.stats.orders_count).toBe(3);
    // 100 + (60 − 20) + 10 × 1.95583 = 159.5583 BAM
    expect(result.stats.ltv).toEqual({ amount: '159.5583', currency: 'BAM' });
    expect(result.stats.aov.amount).toBe('53.1861');
    expect(result.stats.returns_count).toBe(1);
    expect(result.stats.refunded.amount).toBe('20.0000');
    expect(result.stats.refreshed_at).toBeTruthy();
    const bam = result.stats.spend_by_currency.find((entry) => entry['currency'] === 'BAM');
    expect(bam).toMatchObject({ orders_count: 2, net_spent: '140.0000', aov: '70.0000' });

    const events = async () =>
      (await app.eventsOf('customer.stats_updated'))
        .map((event) => event.data as Json)
        .filter((data) => data['customer_id'] === created.id);
    expect(await events()).toHaveLength(1);
    ok(await app.call(admin, 'POST', `/customer/${created.id}/stats-recompute`, {}));
    expect(await events()).toHaveLength(1);
  });
});

describe('RFM (F14 §8.4)', () => {
  it(`leaves scores empty below ${String(RFM_MIN_POPULATION)} ordering customers, except "new" for one order`, async () => {
    const one = newId();
    await app.inEnvironment(() =>
      db.insert(schema.customer).values({
        id: one,
        environment_id: app.env.id,
        email: newEmail('single'),
        orders_count: 1,
        ltv_amount: '10',
        last_order_at: new Date(),
      }),
    );
    await app.inEnvironment(() => scoreRfm(new Date()));
    const row = await customerRow(one);
    expect(row.rfm_recency).toBeNull();
    expect(row.rfm_segment).toBe('new');
  });

  it('AC-F14-28: with 50 or more ordering customers each has R, F, M in 1–5 and a segment', async () => {
    const ids: string[] = [];
    await app.inEnvironment(async () => {
      for (let index = 0; index < 60; index += 1) {
        const id = newId();
        ids.push(id);
        await db.insert(schema.customer).values({
          id,
          environment_id: app.env.id,
          email: newEmail('rfm'),
          orders_count: 1 + (index % 12),
          ltv_amount: String(25 * (index + 1)),
          last_order_at: new Date(Date.now() - (index * 9 + 1) * 86_400_000),
        });
      }
    });
    const lost = newId();
    await app.inEnvironment(() =>
      db.insert(schema.customer).values({
        id: lost,
        environment_id: app.env.id,
        email: newEmail('lost'),
        orders_count: 8,
        ltv_amount: '900',
        last_order_at: new Date(Date.now() - 1000 * 86_400_000),
      }),
    );
    // The scheduled tick scores every environment, each in its own scope.
    expect(await rfmTick()).toBeGreaterThanOrEqual(61);
    const segments = new Set([
      'champions',
      'loyal',
      'cannot_lose',
      'at_risk',
      'potential_loyalist',
      'new',
      'promising',
      'need_attention',
      'about_to_sleep',
      'hibernating',
      'lost',
    ]);
    for (const id of ids) {
      const row = await customerRow(id);
      for (const score of [row.rfm_recency, row.rfm_frequency, row.rfm_monetary]) {
        expect(score).toBeGreaterThanOrEqual(1);
        expect(score).toBeLessThanOrEqual(5);
      }
      expect(segments.has(row.rfm_segment ?? '')).toBe(true);
    }
    // The longest since an order in the population has the lowest recency.
    const oldest = await customerRow(ids[59] as string);
    expect(oldest.rfm_recency).toBe(1);
    const old = await customerRow(lost);
    expect(old.rfm_recency).toBe(1);
    expect(old.rfm_segment).toBe('lost');
  });
});
