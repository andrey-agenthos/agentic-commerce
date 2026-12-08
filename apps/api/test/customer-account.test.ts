import { decodePublicId } from '@commerce/contracts';
import { db, newId, runInScope, schema } from '@commerce/db';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { generateToken } from '../src/api-keys/token.js';
import type { CustomerOrderHistory, CustomerOrderSummary } from '../src/customers/ports.js';
import { errorOf, startCatalogApp, type CatalogApp, type Json } from './support/catalog-app.js';

/**
 * F14.5 storefront account self-service (§9.6): `customer.me`, profile update, the address book,
 * order history (AC-F14-02's `customer.orders_list`), sessions and account deletion — always
 * limited to the shopper of the X-Customer-Token.
 */

class FakeOrders implements CustomerOrderHistory {
  readonly orders = new Map<string, CustomerOrderSummary[]>();
  ordersOf(customerId: string): Promise<number> {
    return Promise.resolve(this.orders.get(customerId)?.length ?? 0);
  }
  summariesOf(customerId: string): Promise<CustomerOrderSummary[]> {
    return Promise.resolve(this.orders.get(customerId) ?? []);
  }
  completedReturnsOf(): Promise<number> {
    return Promise.resolve(0);
  }
}

type Result = { status: number; body: Json };
const PASSWORD = 'Plavi konj 2026!';
const orders = new FakeOrders();
let app: CatalogApp;
let admin: string;
let pk: string;
let channel: { uuid: string; id: string };

let ipCounter = 10;
const nextIp = () => `198.51.100.${String((ipCounter += 1) % 250)}`;
let sequence = 0;
const newEmail = (prefix = 'me') =>
  `${prefix}.${String((sequence += 1))}.${String(Date.now())}@example.com`;

async function sf(
  path: string,
  body: Json | undefined,
  options: { token?: string; method?: 'POST' | 'GET' | 'PATCH' | 'DELETE' } = {},
): Promise<Result> {
  const response = await app.app.inject({
    method: options.method ?? 'POST',
    url: `/storefront/api${path}`,
    remoteAddress: nextIp(),
    headers: {
      host: '127.0.0.1',
      authorization: `Bearer ${pk}`,
      ...(options.token ? { 'x-customer-token': options.token } : {}),
    },
    ...(body === undefined ? {} : { payload: body }),
  });
  return { status: response.statusCode, body: response.json<Json>() };
}

// eslint-disable-next-line @typescript-eslint/no-unnecessary-type-parameters -- the caller names the body shape
const ok = <T = Json>(result: Result, status = 200): T => {
  expect(result.status, JSON.stringify(result.body)).toBe(status);
  return result.body as unknown as T;
};
const code = (result: Result) => errorOf(result)?.code;

async function eventData(type: string, customerId: string): Promise<Json[]> {
  return (await app.eventsOf(type))
    .map((row) => row.data as Json)
    .filter((data) => data['customer_id'] === customerId || data['id'] === customerId);
}

type Shopper = { token: string; session_id: string; id: string; email: string };

async function shopper(): Promise<Shopper> {
  const email = newEmail();
  const made = ok<{ customer: { id: string } }>(
    await sf('/customer/register', { email, password: PASSWORD, channel: channel.id }),
  );
  const [requested] = await eventData('customer.confirmation_requested', made.customer.id);
  const confirmed = ok<{ tokens: { token: string; session_id: string } }>(
    await sf('/customer/confirm-account', { token: requested?.['token'] }),
  );
  return { ...confirmed.tokens, id: made.customer.id, email };
}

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

const ADDRESS = {
  first_name: 'Anna',
  last_name: 'Kovač',
  street_address_1: 'Kralja Petra I 12',
  city: 'Banja Luka',
  postal_code: '78000',
  country: 'BA',
};

beforeAll(async () => {
  app = await startCatalogApp({ slug: 'customer-account', customers: { orders } });
  channel = await app.seedChannel('BA', 'BAM');
  admin = await app.seedKey(['customers:read', 'customers:write']);
  pk = await publishable();
}, 180_000);

afterAll(async () => {
  await app.stop();
});

describe('customer.me (F14 §9.6)', () => {
  it('needs a customer token', async () => {
    expect(code(await sf('/customer/me', undefined, { method: 'GET' }))).toBe(
      'CUSTOMER_TOKEN_INVALID',
    );
  });

  it('returns the shopper with visible groups and updates the profile', async () => {
    const me = await shopper();
    const visible = ok<{ id: string }>(
      await app.call(admin, 'POST', '/customer-group', {
        name: `Club ${String(Date.now())}`,
        is_storefront_visible: true,
      }),
      201,
    );
    const hidden = ok<{ id: string }>(
      await app.call(admin, 'POST', '/customer-group', { name: `Risk ${String(Date.now())}` }),
      201,
    );
    for (const group of [visible, hidden]) {
      ok(
        await app.call(admin, 'POST', `/customer-group/${group.id}/add-members`, {
          customer_ids: [me.id],
        }),
      );
    }
    const got = ok<{
      id: string;
      email: string;
      groups: { slug: string }[];
      sign_in_methods: { password: boolean };
      impersonation: unknown;
    }>(await sf('/customer/me', undefined, { method: 'GET', token: me.token }));
    expect(got.id).toBe(me.id);
    expect(got.groups).toHaveLength(1);
    expect(got.sign_in_methods.password).toBe(true);
    expect(got.impersonation).toBeNull();

    const updated = ok<{ first_name: string; phone: string; is_phone_confirmed: boolean }>(
      await sf(
        '/customer/me-update',
        { first_name: 'Anna', phone: '+387 65 123 456' },
        { token: me.token },
      ),
    );
    expect(updated).toMatchObject({
      first_name: 'Anna',
      phone: '+38765123456',
      is_phone_confirmed: false,
    });
    expect((await eventData('customer.updated', me.id)).length).toBeGreaterThan(0);
  });
});

describe('address book', () => {
  it('manages own addresses and cannot touch another shopper’s', async () => {
    const anna = await shopper();
    const marko = await shopper();
    const created = ok<{ id: string }>(
      await sf(
        '/customer/me/addresses',
        { ...ADDRESS, set_default_shipping: true },
        { token: anna.token },
      ),
      201,
    );
    const listed = ok<{ items: { id: string; is_default_shipping: boolean }[] }>(
      await sf('/customer/me/addresses', undefined, { method: 'GET', token: anna.token }),
    );
    expect(listed.items).toEqual([
      expect.objectContaining({ id: created.id, is_default_shipping: true }),
    ]);
    const renamed = ok<{ city: string }>(
      await sf(
        `/customer/me/addresses/${created.id}`,
        { city: 'Trebinje' },
        {
          method: 'PATCH',
          token: anna.token,
        },
      ),
    );
    expect(renamed.city).toBe('Trebinje');
    const withDefault = ok<{ default_billing_address: { id: string } | null }>(
      await sf(
        '/customer/me/default-address',
        { address_id: created.id, type: 'billing' },
        { token: anna.token },
      ),
    );
    expect(withDefault.default_billing_address?.id).toBe(created.id);

    // Marko sees and changes nothing of Anna's.
    expect(
      code(
        await sf(
          `/customer/me/addresses/${created.id}`,
          { city: 'X' },
          {
            method: 'PATCH',
            token: marko.token,
          },
        ),
      ),
    ).toBe('NOT_FOUND');
    expect(
      code(
        await sf(`/customer/me/addresses/${created.id}`, undefined, {
          method: 'DELETE',
          token: marko.token,
        }),
      ),
    ).toBe('NOT_FOUND');
    ok(
      await sf(`/customer/me/addresses/${created.id}`, undefined, {
        method: 'DELETE',
        token: anna.token,
      }),
    );
  });
});

describe('orders (AC-F14-02, F18 read port)', () => {
  it('lists the shopper’s orders newest first, in pages', async () => {
    const me = await shopper();
    const raw = decodePublicId('cus', me.id) as string;
    const at = (days: number) => new Date(Date.now() - days * 86_400_000);
    orders.orders.set(raw, [
      { id: newId(), currency: 'BAM', total: '10.00', refunded: '0', placedAt: at(3) },
      { id: newId(), currency: 'BAM', total: '20.00', refunded: '0', placedAt: at(1) },
      { id: newId(), currency: 'BAM', total: '30.00', refunded: '0', placedAt: at(2) },
    ]);
    const first = ok<{ items: { total: string }[]; page_info: { end_cursor: string | null } }>(
      await sf('/customer/me/orders?first=2', undefined, { method: 'GET', token: me.token }),
    );
    expect(first.items.map((item) => item.total)).toEqual(['20.00', '30.00']);
    const second = ok<{ items: { total: string }[] }>(
      await sf(
        `/customer/me/orders?first=2&after=${String(first.page_info.end_cursor)}`,
        undefined,
        {
          method: 'GET',
          token: me.token,
        },
      ),
    );
    expect(second.items.map((item) => item.total)).toEqual(['10.00']);
  });
});

describe('sessions', () => {
  it('lists sessions with the current one flagged and signs out another', async () => {
    const me = await shopper();
    const second = ok<{ token: string; session_id: string }>(
      await sf('/customer/token-create', { email: me.email, password: PASSWORD }),
    );
    const listed = ok<{ items: { id: string; current: boolean }[] }>(
      await sf('/customer/me/sessions', undefined, { method: 'GET', token: me.token }),
    );
    // Registration, confirmation and the sign-in each opened a session.
    expect(listed.items).toHaveLength(3);
    expect(listed.items.find((item) => item.current)?.id).toBe(me.session_id);
    expect(
      ok<{ revoked: number }>(
        await sf(
          '/customer/me/sessions/revoke',
          { session_id: second.session_id },
          {
            token: me.token,
          },
        ),
      ).revoked,
    ).toBe(1);
    expect(code(await sf('/customer/me', undefined, { method: 'GET', token: second.token }))).toBe(
      'CUSTOMER_TOKEN_INVALID',
    );
    // Someone else's session id changes nothing.
    const other = await shopper();
    expect(
      ok<{ revoked: number }>(
        await sf(
          '/customer/me/sessions/revoke',
          { session_id: me.session_id },
          {
            token: other.token,
          },
        ),
      ).revoked,
    ).toBe(0);
  });
});

describe('account deletion (BR-F14-29)', () => {
  it('needs the password, then a confirmed token; deletes, ends sessions and schedules erasure', async () => {
    const me = await shopper();
    expect(
      code(
        await sf(
          '/customer/deletion-request',
          { password: 'wrong password!', channel: channel.id },
          { token: me.token },
        ),
      ),
    ).toBe('INVALID_CREDENTIALS');
    ok(
      await sf(
        '/customer/deletion-request',
        { password: PASSWORD, channel: channel.id },
        { token: me.token },
      ),
    );
    const [requested] = await eventData('customer.deletion_requested', me.id);
    expect(requested?.['token']).toBeTruthy();
    const confirmed = ok<{ deleted: boolean; erasure_scheduled_for: string }>(
      await sf('/customer/deletion-confirm', { token: requested?.['token'] }),
    );
    expect(confirmed.deleted).toBe(true);
    const days = (new Date(confirmed.erasure_scheduled_for).getTime() - Date.now()) / 86_400_000;
    expect(Math.round(days)).toBe(14);
    expect(code(await sf('/customer/me', undefined, { method: 'GET', token: me.token }))).not.toBe(
      undefined,
    );
    expect(code(await sf('/customer/deletion-confirm', { token: requested?.['token'] }))).toBe(
      'INVALID_TOKEN',
    );
    const signIn = await sf('/customer/token-create', { email: me.email, password: PASSWORD });
    expect(signIn.status).toBeGreaterThanOrEqual(400);
    const deleted = await eventData('customer.deleted', me.id);
    expect(deleted).toHaveLength(1);
  });
});
