import { decodePublicId } from '@commerce/contracts';
import { db, newId, runInScope, schema, sql } from '@commerce/db';
import { expect } from 'vitest';
import { generateToken } from '../../src/api-keys/token.js';
import { startCatalogApp, uniqueName, type CatalogApp, type Json } from './catalog-app.js';

// Shared set-up of the F15.5–F15.9 checkout tests: an app with a BAM channel serving BA and HR, a
// publishable key, products, signed-in shoppers and the Storefront call helper.

export type Result = { status: number; body: Json };
export type CheckoutBody = {
  id: string;
  version: number;
  lines: { id: string; quantity: number; total: { gross: string } }[];
  promo_codes: {
    code: string;
    status: string;
    error_code: string | null;
    discount_amount: string;
  }[];
  store_credit: { requested: boolean; requested_amount: string | null; applied: string };
  discounts: { source: string; amount: string; voucher_code: string | null; scope: string }[];
  delivery?: Json | null;
  totals: {
    subtotal: { gross: string };
    shipping: { gross: string };
    discount_total: string;
    order_discount: string;
    total: { gross: string };
    store_credit_applied: string;
    amount_due: string;
  };
  problems: { code: string; severity: string; details: Json }[];
  can_complete: boolean;
  status: string;
};
export type Made = { id: string; variants: { id: string }[] };
export type Shopper = { token: string; id: string; email: string };

export const PASSWORD = 'correct-horse-battery-staple-42';
export const ADDRESS = {
  first_name: 'Ana',
  last_name: 'Kovač',
  street_address_1: 'Kralja Petra I 12',
  city: 'Banja Luka',
  postal_code: '78000',
  country: 'BA',
  phone: '+38765123456',
};

// eslint-disable-next-line @typescript-eslint/no-unnecessary-type-parameters -- the caller names the body shape
export const ok = <T = CheckoutBody>(result: Result, status = 200): T => {
  expect(result.status, JSON.stringify(result.body)).toBe(status);
  return result.body as unknown as T;
};
export const errorCode = (result: Result) =>
  (result.body['errors'] as { code: string }[] | undefined)?.[0]?.code;
export const problemCodes = (checkout: CheckoutBody) => checkout.problems.map((p) => p.code).sort();
export const minutes = (n: number) => new Date(Date.now() + n * 60_000).toISOString();
export const raw = (prefix: string, id: string) => decodePublicId(prefix, id) as string;

export type CheckoutTestApp = Awaited<ReturnType<typeof startCheckoutApp>>;

export async function startCheckoutApp(
  slug: string,
  options: Omit<Parameters<typeof startCatalogApp>[0], 'slug'> = {},
  permissions: string[] = [],
) {
  const app: CatalogApp = await startCatalogApp({ slug, ...options });
  const ba = await app.seedChannel('BA', 'BAM');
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
  const admin = await app.seedKey([
    'products:read',
    'products:write',
    'products:publish',
    'product_types:read',
    'product_types:write',
    'categories:read',
    'categories:write',
    'checkouts:read',
    'checkouts:write',
    'customers:read',
    'customers:write',
    ...permissions,
  ]);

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
  const pk = generated.token;
  let ip = 0;

  async function sf(
    path: string,
    body?: Json,
    options: { token?: string; method?: 'GET' | 'POST'; headers?: Record<string, string> } = {},
  ): Promise<Result> {
    const response = await app.app.inject({
      method: options.method ?? (body === undefined ? 'GET' : 'POST'),
      url: `/storefront/api${path}`,
      remoteAddress: `198.51.100.${String((ip = (ip % 250) + 1))}`,
      headers: {
        host: '127.0.0.1',
        authorization: `Bearer ${pk}`,
        ...(options.token ? { 'x-customer-token': options.token } : {}),
        ...options.headers,
      },
      ...(body === undefined ? {} : { payload: body }),
    });
    return { status: response.statusCode, body: response.json<Json>() };
  }

  const call = (method: 'GET' | 'POST' | 'PATCH' | 'DELETE', url: string, body?: Json) =>
    app.call(admin, method, url, body);

  const productType = ok<{ id: string }>(
    await call('POST', '/product-type', { name: uniqueName('Apparel'), has_variants: true }),
    201,
  ).id;
  const categoryId = ok<{ id: string }>(
    await call('POST', '/category', { name: uniqueName('Shirts') }),
    201,
  ).id;
  let skus = 0;

  async function product(name: string, price: string, extra: Json = {}): Promise<Made> {
    return ok<Made>(
      await call('POST', '/product', {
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
            sku: `CK-${String(++skus)}-${newId().slice(0, 8)}`,
            channel_listings: [{ channel: ba.id, price }],
          },
        ],
        ...extra,
      }),
      201,
    );
  }

  let sequence = 0;
  async function shopper(): Promise<Shopper> {
    const email = `ck.${String((sequence += 1))}.${String(Date.now())}@example.com`;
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
    await app.inEnvironment(async () => {
      await db
        .insert(schema.channelCheckoutSettings)
        .values({ channel_id: ba.uuid })
        .onConflictDoNothing();
      await db
        .update(schema.channelCheckoutSettings)
        .set({ ...values, version: sql`${schema.channelCheckoutSettings.version} + 1` })
        .where(sql`${schema.channelCheckoutSettings.channel_id} = ${ba.uuid}`);
    });
  }

  return { app, ba, admin, pk, sf, call, product, shopper, create, settings };
}

export const variantOf = (made: Made) => made.variants[0]?.id as string;
