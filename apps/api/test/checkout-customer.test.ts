import { decodePublicId } from '@commerce/contracts';
import { db, newId, runInScope, schema, sql } from '@commerce/db';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { NoCheckoutStock } from '../src/checkout/ports.js';
import { generateToken } from '../src/api-keys/token.js';
import {
  errorOf,
  startCatalogApp,
  uniqueName,
  type CatalogApp,
  type Json,
} from './support/catalog-app.js';

/**
 * F15.3 addresses & customer: shipping/billing addresses with validation (BR-F15-13/14), the
 * address problems of §8.6, customer attach/detach (BR-F15-11), the access model (BR-F15-12),
 * address from account and the §8.10 cart merge (AC-F15-16).
 */

type Result = { status: number; body: Json };
type Address = {
  street_address_1: string | null;
  city: string | null;
  postal_code: string | null;
  country: string;
  phone: string | null;
  validation_status: string;
};
type Line = { id: string; quantity: number; variant: { id: string } | null };
type Checkout = {
  id: string;
  version: number;
  email: string | null;
  customer: { id: string } | null;
  lines: Line[];
  shipping_address: Address | null;
  billing_address: Address | null;
  billing_same_as_shipping: boolean;
  problems: { code: string; severity: string; details: Json }[];
  merge_result?: { merged_checkout_id: string | null; lines_merged: number; lines_skipped: number };
};
type Made = { id: string; variants: { id: string }[] };
type Shopper = { token: string; id: string; email: string };

const PASSWORD = 'Plavi konj 2026!';
let app: CatalogApp;
let admin: string;
let pk: string;
let ba: { uuid: string; id: string };
let productType: string;
let categoryId: string;
let skus = 0;
let tee: Made;
let mug: Made;
let cap: Made;
let ipCounter = 10;
let sequence = 0;

const nextIp = () => `198.51.100.${String((ipCounter += 1) % 250)}`;

async function sf(
  path: string,
  body?: Json,
  options: { token?: string; method?: 'GET' | 'POST' } = {},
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
const ok = <T = Checkout>(result: Result, status = 200): T => {
  expect(result.status, JSON.stringify(result.body)).toBe(status);
  return result.body as unknown as T;
};
const code = (result: Result) => errorOf(result)?.code;
/** Blocking problems and warnings (`TAX_ESTIMATED` is info until an address is set). */
const codes = (checkout: Checkout) =>
  checkout.problems
    .filter((p) => p.severity !== 'info')
    .map((p) => p.code)
    .sort();
const minutes = (n: number) => new Date(Date.now() + n * 60_000).toISOString();

const ADDRESS = {
  first_name: 'Anna',
  last_name: 'Kovač',
  street_address_1: 'Kralja Petra I 12',
  city: 'Banja Luka',
  postal_code: '78000',
  country: 'BA',
  phone: '+38751234567',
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

async function product(name: string, price: string): Promise<Made> {
  return ok<Made>(
    await app.call(admin, 'POST', '/product', {
      product_type: productType,
      name: uniqueName(name),
      status: 'active',
      primary_category: categoryId,
      channel_listings: [
        {
          channel: ba.id,
          is_published: true,
          published_at: minutes(-5),
          available_for_purchase_at: minutes(-1),
        },
      ],
      variants: [
        {
          sku: `CC-${String(++skus)}-${newId().slice(0, 8)}`,
          channel_listings: [{ channel: ba.id, price }],
        },
      ],
    }),
    201,
  );
}

const variantOf = (made: Made) => made.variants[0]?.id as string;

async function shopper(): Promise<Shopper> {
  const email = `cc.${String((sequence += 1))}.${String(Date.now())}@example.com`;
  const made = ok<{ customer: { id: string } }>(
    await sf('/customer/register', { email, password: PASSWORD, channel: ba.id }),
  );
  const [requested] = (await app.eventsOf('customer.confirmation_requested'))
    .map((row) => row.data as Json)
    .filter((data) => data['customer_id'] === made.customer.id);
  const confirmed = ok<{ tokens: { token: string } }>(
    await sf('/customer/confirm-account', { token: requested?.['token'] }),
  );
  return { token: confirmed.tokens.token, id: made.customer.id, email };
}

const create = async (body: Json = {}, token?: string) =>
  ok(await sf('/checkout', { channel: ba.id, ...body }, token ? { token } : {}), 201);

async function settings(values: Partial<typeof schema.channelCheckoutSettings.$inferInsert>) {
  await app.inEnvironment(() =>
    db
      .update(schema.channelCheckoutSettings)
      .set({ ...values, version: sql`${schema.channelCheckoutSettings.version} + 1` })
      .where(sql`${schema.channelCheckoutSettings.channel_id} = ${ba.uuid}`),
  );
}

beforeAll(async () => {
  app = await startCatalogApp({
    slug: 'checkout-customer',
    checkout: { stock: new NoCheckoutStock() },
  });
  ba = await app.seedChannel('BA', 'BAM');
  await app.inEnvironment(async () => {
    await db
      .update(schema.channel)
      .set({ status: 'active', default_country: 'BA' })
      .where(sql`${schema.channel.id} = ${ba.uuid}`);
    await db.insert(schema.channelCountry).values([
      { channel_id: ba.uuid, country_code: 'BA', sort_order: 0 },
      { channel_id: ba.uuid, country_code: 'HR', sort_order: 1 },
    ]);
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
  ]);
  pk = await publishable();
  productType = ok<{ id: string }>(
    await app.call(admin, 'POST', '/product-type', {
      name: uniqueName('Apparel'),
      has_variants: true,
    }),
    201,
  ).id;
  categoryId = ok<{ id: string }>(
    await app.call(admin, 'POST', '/category', { name: uniqueName('Shirts') }),
    201,
  ).id;
  tee = await product('Tee', '49.00');
  mug = await product('Mug', '15.00');
  cap = await product('Cap', '20.00');
}, 180_000);
afterAll(() => app.stop());

describe('addresses (BR-F15-13, BR-F15-14)', () => {
  it('asks for addresses, validates them strictly and mirrors billing', async () => {
    const checkout = await create({
      email: 'addr@example.com',
      lines: [{ variant_id: variantOf(tee), quantity: 1 }],
    });
    // F15.6: no delivery method is chosen in these tests.
    expect(codes(checkout)).toEqual([
      'BILLING_ADDRESS_REQUIRED',
      'DELIVERY_METHOD_REQUIRED',
      'SHIPPING_ADDRESS_REQUIRED',
    ]);

    const bad = await sf(`/checkout/${checkout.id}/shipping-address`, {
      address: { ...ADDRESS, postal_code: '78000!!' },
    });
    expect(bad.status).toBe(422);
    expect(code(bad)).toBe('ADDRESS_INVALID');
    expect(errorOf(bad)?.field).toBe('address.postal_code');
    const unknown = await sf(`/checkout/${checkout.id}/shipping-address`, {
      address: { ...ADDRESS, country: 'XX' },
    });
    expect(errorOf(unknown)?.field).toBe('address.country');

    const set = ok(
      await sf(`/checkout/${checkout.id}/shipping-address`, {
        address: { ...ADDRESS, phone: '00387 51 234 567' },
        billing_same_as_shipping: true,
      }),
    );
    expect(set.shipping_address).toMatchObject({
      street_address_1: 'Kralja Petra I 12',
      country: 'BA',
      phone: '+38751234567',
      validation_status: 'valid',
    });
    expect(set.billing_same_as_shipping).toBe(true);
    expect(set.billing_address).toEqual(set.shipping_address);
    expect(codes(set)).toEqual(['DELIVERY_METHOD_REQUIRED']);

    // Billing follows shipping until it is set on its own.
    const moved = ok(
      await sf(`/checkout/${checkout.id}/shipping-address`, {
        address: { ...ADDRESS, city: 'Zagreb', postal_code: '10000', country: 'HR' },
      }),
    );
    expect(moved.billing_address?.city).toBe('Zagreb');
    const own = ok(
      await sf(`/checkout/${checkout.id}/billing-address`, {
        address: { ...ADDRESS, street_address_1: 'Gundulićeva 3' },
      }),
    );
    expect(own.billing_same_as_shipping).toBe(false);
    expect(own.billing_address?.street_address_1).toBe('Gundulićeva 3');
    expect(own.shipping_address?.city).toBe('Zagreb');

    const updated = (await app.eventsOf('checkout.updated'))
      .map((row) => row as { data: Json; changes: Json | null })
      .filter((row) => (row.data['checkout'] as Json)['id'] === checkout.id);
    expect(updated.some((row) => row.changes && 'shipping_address' in row.changes)).toBe(true);
  });

  it('reads a local phone number in the address country (F14 §8.1 default_country)', async () => {
    for (const [phone, expected] of [
      ['061 123 456', '+38761123456'],
      ['061-123-456', '+38761123456'],
      ['00387 65 123 456', '+38765123456'],
      ['+387 65 123 456', '+38765123456'],
    ] as const) {
      const checkout = await create({ lines: [{ variant_id: variantOf(tee), quantity: 1 }] });
      const updated = ok(
        await sf(`/checkout/${checkout.id}/shipping-address`, { address: { ...ADDRESS, phone } }),
      );
      expect(updated.shipping_address?.phone).toBe(expected);
    }
    const checkout = await create({ lines: [{ variant_id: variantOf(tee), quantity: 1 }] });
    const failed = await sf(`/checkout/${checkout.id}/shipping-address`, {
      address: { ...ADDRESS, phone: '06' },
    });
    expect(failed.status).toBe(422);
    expect(errorOf(failed)).toMatchObject({ code: 'ADDRESS_INVALID', field: 'address.phone' });
  });

  it('accepts a country the channel does not serve and reports COUNTRY_NOT_SERVED', async () => {
    const checkout = await create({ lines: [{ variant_id: variantOf(mug), quantity: 1 }] });
    const set = ok(
      await sf(`/checkout/${checkout.id}/shipping-address`, {
        address: { ...ADDRESS, city: 'Berlin', postal_code: '10115', country: 'DE' },
        billing_same_as_shipping: true,
      }),
    );
    expect(set.shipping_address?.country).toBe('DE');
    const problem = set.problems.find((p) => p.code === 'COUNTRY_NOT_SERVED');
    expect(problem).toMatchObject({ severity: 'blocking', details: { country: 'DE' } });
  });

  it('keeps an invalid address with a warning in lenient mode and requires a phone', async () => {
    await settings({ address_validation_mode: 'lenient', require_phone: 'required' });
    try {
      const checkout = await create({
        email: 'lenient@example.com',
        lines: [{ variant_id: variantOf(mug), quantity: 1 }],
      });
      const kept = ok(
        await sf(`/checkout/${checkout.id}/shipping-address`, {
          address: { ...ADDRESS, postal_code: '78000!!', phone: null },
          billing_same_as_shipping: true,
        }),
      );
      expect(kept.shipping_address?.validation_status).toBe('invalid');
      expect(codes(kept)).toEqual([
        'ADDRESS_INVALID',
        'DELIVERY_METHOD_REQUIRED',
        'PHONE_REQUIRED',
      ]);
      expect(kept.problems.find((p) => p.code === 'ADDRESS_INVALID')?.severity).toBe('warning');
      // The shopper may still ask for strict validation.
      const strict = await sf(`/checkout/${checkout.id}/shipping-address`, {
        address: { ...ADDRESS, postal_code: '78000!!' },
        validation: 'strict',
      });
      expect(code(strict)).toBe('ADDRESS_INVALID');
    } finally {
      await settings({ address_validation_mode: 'strict', require_phone: 'optional' });
    }
  });

  it('takes addresses on create', async () => {
    const checkout = await create({
      shipping_address: ADDRESS,
      billing_same_as_shipping: true,
      lines: [{ variant_id: variantOf(tee), quantity: 1 }],
    });
    expect(checkout.shipping_address?.city).toBe('Banja Luka');
    expect(checkout.billing_address?.city).toBe('Banja Luka');
    expect(codes(checkout)).toEqual(['DELIVERY_METHOD_REQUIRED', 'EMAIL_REQUIRED']);
    const bad = await sf('/checkout', {
      channel: ba.id,
      shipping_address: { ...ADDRESS, street_address_1: ' ' },
    });
    expect(code(bad)).toBe('ADDRESS_INVALID');
    expect(errorOf(bad)?.field).toBe('shipping_address.street_address_1');
  });
});

describe('customer attach and access (BR-F15-11, BR-F15-12)', () => {
  it('attaches the signed-in shopper, hides the checkout from others and detaches', async () => {
    const me = await shopper();
    const guest = await create({ lines: [{ variant_id: variantOf(cap), quantity: 1 }] });
    expect(code(await sf(`/checkout/${guest.id}/customer`, {}))).toBe('CUSTOMER_TOKEN_INVALID');

    const attached = ok(await sf(`/checkout/${guest.id}/customer`, {}, { token: me.token }));
    expect(attached.customer?.id).toBe(me.id);
    expect(attached.email).toBe(me.email);
    expect(attached.merge_result).toEqual({
      merged_checkout_id: null,
      lines_merged: 0,
      lines_skipped: 0,
    });
    const events = (await app.eventsOf('checkout.customer_attached')).map((r) => r.data as Json);
    expect(events.find((e) => e['checkout_id'] === guest.id)).toMatchObject({
      customer_id: me.id,
      merged_checkout_id: null,
    });
    expect(
      (await app.eventsOf('checkout.email_captured')).some(
        (r) => (r.data as Json)['checkout_id'] === guest.id,
      ),
    ).toBe(true);

    // BR-F15-12: without the owner's token the checkout does not exist.
    expect((await sf(`/checkout/${guest.id}`, undefined, { method: 'GET' })).status).toBe(404);
    const other = await shopper();
    expect(
      (await sf(`/checkout/${guest.id}`, undefined, { method: 'GET', token: other.token })).status,
    ).toBe(404);
    expect(code(await sf(`/checkout/${guest.id}/customer`, {}, { token: other.token }))).toBe(
      'NOT_FOUND',
    );
    ok(await sf(`/checkout/${guest.id}`, undefined, { method: 'GET', token: me.token }));
    // The account email stays the email of the checkout.
    expect(
      code(
        await sf(
          `/checkout/${guest.id}/email`,
          { email: 'other@example.com' },
          { token: me.token },
        ),
      ),
    ).toBe('CHECKOUT_OWNED_BY_CUSTOMER');

    const detached = ok(await sf(`/checkout/${guest.id}/customer/detach`, {}, { token: me.token }));
    expect(detached.customer).toBeNull();
    expect(detached.email).toBe(me.email);
    ok(await sf(`/checkout/${guest.id}`, undefined, { method: 'GET' }));
  });

  it('attaches on create with a token and prefills the default addresses', async () => {
    const me = await shopper();
    ok(
      await sf(
        '/customer/me/addresses',
        { ...ADDRESS, set_default_shipping: true, set_default_billing: true },
        { token: me.token },
      ),
      201,
    );
    const checkout = await create(
      { lines: [{ variant_id: variantOf(tee), quantity: 1 }] },
      me.token,
    );
    expect(checkout.customer?.id).toBe(me.id);
    expect(checkout.email).toBe(me.email);
    expect(checkout.shipping_address).toMatchObject({ city: 'Banja Luka', country: 'BA' });
    expect(checkout.billing_address).toMatchObject({ city: 'Banja Luka' });
    expect(codes(checkout)).toEqual(['DELIVERY_METHOD_REQUIRED']);
  });

  it('copies an address of the account into the checkout', async () => {
    const me = await shopper();
    const address = ok<{ id: string }>(
      await sf(
        '/customer/me/addresses',
        {
          ...ADDRESS,
          street_address_1: 'Ilica 1',
          city: 'Zagreb',
          postal_code: '10000',
          country: 'HR',
        },
        { token: me.token },
      ),
      201,
    );
    const checkout = await create(
      { lines: [{ variant_id: variantOf(mug), quantity: 1 }] },
      me.token,
    );
    const copied = ok(
      await sf(
        `/checkout/${checkout.id}/address-from-account`,
        { address_id: address.id, type: 'billing' },
        { token: me.token },
      ),
    );
    expect(copied.billing_address).toMatchObject({ street_address_1: 'Ilica 1', country: 'HR' });
    // Another shopper's address, or no token, is not found.
    const other = await shopper();
    const theirs = ok<{ id: string }>(
      await sf('/customer/me/addresses', ADDRESS, { token: other.token }),
      201,
    );
    expect(
      code(
        await sf(
          `/checkout/${checkout.id}/address-from-account`,
          { address_id: theirs.id, type: 'shipping' },
          { token: me.token },
        ),
      ),
    ).toBe('NOT_FOUND');
    expect(
      code(
        await sf(`/checkout/${checkout.id}/address-from-account`, {
          address_id: address.id,
          type: 'shipping',
        }),
      ),
    ).toBe('CUSTOMER_TOKEN_INVALID');
  });
});

describe('cart merge (§8.10)', () => {
  it('AC-F15-16 merges the persisted cart into the current one and expires it', async () => {
    const me = await shopper();
    const persisted = await create(
      {
        lines: [
          { variant_id: variantOf(tee), quantity: 1 },
          { variant_id: variantOf(mug), quantity: 2 },
        ],
      },
      me.token,
    );
    expect(persisted.lines).toHaveLength(2);

    const device = await create({ lines: [{ variant_id: variantOf(tee), quantity: 2 }] });
    const merged = ok(await sf(`/checkout/${device.id}/customer`, {}, { token: me.token }));
    expect(merged.merge_result).toEqual({
      merged_checkout_id: persisted.id,
      lines_merged: 2,
      lines_skipped: 0,
    });
    const quantities: Record<string, number> = Object.fromEntries(
      merged.lines.map((line): [string, number] => [line.variant?.id ?? '', line.quantity]),
    );
    expect(quantities).toEqual({ [variantOf(tee)]: 3, [variantOf(mug)]: 2 });
    expect(merged.lines).toHaveLength(2);

    const old = ok<{ status: string; merged_into_checkout_id: string | null }>(
      await app.call(admin, 'GET', `/checkout/${persisted.id}`),
    );
    expect(old).toMatchObject({ status: 'expired', merged_into_checkout_id: device.id });
    const expired = (await app.eventsOf('checkout.expired')).map((r) => r.data as Json);
    expect(expired.find((e) => e['checkout_id'] === persisted.id)).toMatchObject({
      reason: 'merged',
      merged_into: device.id,
    });
    const attached = (await app.eventsOf('checkout.customer_attached')).map((r) => r.data as Json);
    expect(attached.find((e) => e['checkout_id'] === device.id)).toMatchObject({
      merged_checkout_id: persisted.id,
      lines_merged: 2,
    });
    // The expired cart can no longer be changed.
    expect(
      code(
        await sf(
          `/checkout/${persisted.id}/lines`,
          { lines: [{ variant_id: variantOf(cap), quantity: 1 }] },
          { token: me.token },
        ),
      ),
    ).toBe('CHECKOUT_NOT_ACTIVE');
  });

  it('keeps both carts with strategy keep_both and skips lines over max_lines', async () => {
    const me = await shopper();
    await settings({ cart_merge_strategy: 'keep_both' });
    try {
      const first = await create(
        { lines: [{ variant_id: variantOf(cap), quantity: 1 }] },
        me.token,
      );
      const second = await create({ lines: [{ variant_id: variantOf(mug), quantity: 1 }] });
      const kept = ok(await sf(`/checkout/${second.id}/customer`, {}, { token: me.token }));
      expect(kept.merge_result?.merged_checkout_id).toBeNull();
      expect(kept.lines).toHaveLength(1);
      const still = ok<{ status: string }>(await app.call(admin, 'GET', `/checkout/${first.id}`));
      expect(still.status).toBe('active');
    } finally {
      await settings({ cart_merge_strategy: 'merge' });
    }

    await settings({ max_lines: 1 });
    try {
      const third = await create({ lines: [{ variant_id: variantOf(tee), quantity: 1 }] });
      const full = ok(await sf(`/checkout/${third.id}/customer`, {}, { token: me.token }));
      // The most recent other cart (mug) is merged in; its line does not fit.
      expect(full.merge_result).toMatchObject({ lines_merged: 0, lines_skipped: 1 });
      expect(full.lines).toHaveLength(1);
    } finally {
      await settings({ max_lines: 500 });
    }
  });
});

describe('marketing box (03 C-28)', () => {
  const history = (customerId: string) =>
    app.inEnvironment(() =>
      db
        .select()
        .from(schema.messagingConsentEvent)
        .where(
          sql`${schema.messagingConsentEvent.customer_id} = ${decodePublicId('cus', customerId) as string}`,
        ),
    );
  const text = 'Šaljite mi ponude i novosti na imejl.';

  it('AC-F19-91: registration with the box ticked stores consent with source, text and time', async () => {
    const register = async (body: Json) =>
      ok<{ customer: { id: string } }>(
        await sf('/customer/register', {
          email: `optin.${String((sequence += 1))}.${String(Date.now())}@example.com`,
          password: PASSWORD,
          channel: ba.id,
          ...body,
        }),
      ).customer.id;
    const ticked = await register({ accepts_marketing: true, marketing_consent_text: text });
    const rows = await history(ticked);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      channel: 'email',
      new_status: 'subscribed',
      source: 'signup_form',
      consent_text: text,
    });
    expect(rows[0]?.occurred_at).toBeInstanceOf(Date);
    expect(await history(await register({ accepts_marketing: false }))).toEqual([]);
    expect(await history(await register({}))).toEqual([]);
  });

  it('AC-F19-91: the box at checkout stores consent for the email, an unticked box nothing', async () => {
    const checkout = await create();
    const email = `box.${String((sequence += 1))}.${String(Date.now())}@example.com`;
    const set = async (body: Json) =>
      ok<{ customer_id: string | null }>(
        await sf(`/checkout/${String(checkout['id'])}/email`, { email, ...body }),
      );
    const subscribed = () =>
      app.inEnvironment(async () => {
        const found = await db.execute<{ source: string; consent_text: string | null }>(sql`
          select e.source, e.consent_text from messaging_consent_event e
            join customer c on c.id = e.customer_id
           where c.email = ${email}`);
        return found.rows;
      });
    await set({ accepts_marketing: false });
    expect(await subscribed()).toEqual([]);
    // Ticking it after the email was already stored counts too.
    await set({ accepts_marketing: true, marketing_consent_text: text });
    expect(await subscribed()).toEqual([{ source: 'checkout', consent_text: text }]);
  });
});
