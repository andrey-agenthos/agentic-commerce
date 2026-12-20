import { decodePublicId } from '@commerce/contracts';
import { db, newId, runInScope, schema, sql } from '@commerce/db';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { generateToken } from '../src/api-keys/token.js';
import { CustomersModule } from '../src/customers/customers.module.js';
import { reviewRequestDueAt } from '../src/customers/review-requests.js';
import { provisionStoreSettings } from '../src/store-settings/provisioning.js';
import { DbEnvironmentLocales } from '../src/channels/db-ports.js';
import {
  errorOf,
  startCatalogApp,
  uniqueName,
  type CatalogApp,
  type Json,
} from './support/catalog-app.js';

/** F14.14 review requests (§8.15): due rows become `review.request_due`, the token is read and used. */

type Result = { status: number; body: Json };
type Product = { id: string; variants: { id: string }[] };
type Review = {
  id: string;
  status: string;
  rating: number;
  author_name: string;
  is_verified_purchase: boolean;
  moderation_reason?: string | null;
  auto_moderation?: { profanity?: { matched: string[] } };
  reply: { body: string } | null;
  helpful_count: number;
};
type Submitted = { review: Review; status: string; message_key: string };

const PASSWORD = 'Plavi konj 2026!';
let app: CatalogApp;
let admin: string;
let pk: string;
let channel: { uuid: string; id: string };
const products: Product[] = [];

let ipCounter = 140;
const nextIp = () => `198.51.100.${String((ipCounter += 1) % 250)}`;
let sequence = 0;

async function sf(
  path: string,
  body: Json | undefined,
  options: { token?: string; method?: 'POST' | 'GET' | 'PATCH' | 'DELETE'; ip?: string } = {},
): Promise<Result> {
  const response = await app.app.inject({
    method: options.method ?? 'POST',
    url: `/storefront/api${path}`,
    remoteAddress: options.ip ?? nextIp(),
    headers: {
      host: '127.0.0.1',
      authorization: `Bearer ${pk}`,
      ...(options.token ? { 'x-customer-token': options.token } : {}),
    },
    ...(body === undefined ? {} : { payload: body }),
  });
  return { status: response.statusCode, body: response.json<Json>() };
}

const post = (url: string, body: Json = {}) => app.call(admin, 'POST', url, body);
// eslint-disable-next-line @typescript-eslint/no-unnecessary-type-parameters -- the caller names the body shape
const ok = <T = Json>(result: Result, status = 200): T => {
  expect(result.status, JSON.stringify(result.body)).toBe(status);
  return result.body as unknown as T;
};
const code = (result: Result) => errorOf(result)?.code;
const uuid = (prefix: string, id: string) => decodePublicId(prefix, id) ?? '';

async function shopper(first = 'Amra', last = 'Kovač') {
  const email = `rev.${String((sequence += 1))}.${String(Date.now())}@example.com`;
  const made = ok<{ customer: { id: string }; tokens: { token: string } }>(
    await sf('/customer/register', {
      email,
      password: PASSWORD,
      first_name: first,
      last_name: last,
      channel: channel.id,
    }),
  );
  return { id: made.customer.id, token: made.tokens.token, email };
}

const eventsOf = (type: string) =>
  app.inEnvironment(() =>
    db
      .select()
      .from(schema.domainEvent)
      .where(sql`${schema.domainEvent.type} = ${type}`),
  );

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

beforeAll(async () => {
  app = await startCatalogApp({ slug: 'review-requests' });
  await app.inEnvironment(() =>
    provisionStoreSettings(
      { storeName: 'Olymp Sport', timezone: 'Europe/Sarajevo', regionCode: 'eu-central' },
      new DbEnvironmentLocales(),
    ),
  );
  channel = await app.seedChannel('BA', 'BAM');
  await app.inEnvironment(() =>
    db
      .update(schema.channel)
      .set({ status: 'active' })
      .where(sql`${schema.channel.id} = ${channel.uuid}`),
  );
  admin = await app.seedKey([
    'customers:read',
    'customers:write',
    'channels:read',
    'categories:read',
    'categories:write',
    'products:read',
    'products:write',
    'products:publish',
    'product_types:read',
    'product_types:write',
    'reviews:read',
    'reviews:write',
    'reviews:moderate',
    'reviews:delete',
    'reviews:configure',
  ]);
  pk = await publishable();
  const type = ok<{ id: string }>(
    await post('/product-type', { name: uniqueName('Gym'), has_variants: false }),
    201,
  );
  const category = ok<{ id: string }>(await post('/category', { name: uniqueName('Gym') }), 201);
  for (const name of ['Bench', 'Rack', 'Rope']) {
    products.push(
      ok<Product>(
        await post('/product', {
          product_type: type.id,
          name: uniqueName(name),
          status: 'active',
          primary_category: category.id,
          channel_listings: [
            {
              channel: channel.id,
              is_published: true,
              published_at: new Date(Date.now() - 300_000).toISOString(),
              available_for_purchase_at: new Date(Date.now() - 60_000).toISOString(),
            },
          ],
          variants: [
            {
              sku: `${name.toUpperCase()}-${String(Math.random()).slice(2, 8)}`,
              channel_listings: [{ channel: channel.id, price: '50.00' }],
            },
          ],
        }),
        201,
      ),
    );
  }
}, 180_000);

afterAll(async () => {
  await app.stop();
});

const DAY = 86_400_000;

/** A delivered F18 order with a fulfillment of `lines` (product, gross unit price). */
async function deliveredOrder(
  customer: { id: string; email: string },
  lines: { product: Product; price: string }[],
  deliveredAt: Date,
) {
  const orderId = newId();
  const fulfillmentId = newId();
  const placedAt = new Date(deliveredAt.getTime() - 3 * DAY);
  await app.inEnvironment(async () => {
    await db.insert(schema.salesOrder).values({
      id: orderId,
      environment_id: app.env.id,
      number: String(7000 + (sequence += 1)),
      public_token: `request-${orderId}`,
      status: 'fulfilled',
      origin: 'checkout',
      channel_id: channel.uuid,
      customer_id: uuid('cus', customer.id),
      customer_email: customer.email,
      customer_locale: 'bs',
      billing_address: {
        first_name: 'Amra',
        last_name: 'Kovač',
        street_address_1: 'Fejićeva 1',
        city: 'Mostar',
        country: 'BA',
      },
      requires_shipping: true,
      currency: 'BAM',
      prices_entered_with_tax: true,
      display_gross_prices: true,
      tax_calculation_strategy: 'flat_rates',
      shipping_gross_amount: '0',
      shipping_net_amount: '0',
      total_gross_amount: '130.00',
      total_tax_amount: '0',
      amount_due: '0',
      confirmed_at: placedAt,
      placed_at: placedAt,
      shipment_status: 'delivered',
    });
    await db.insert(schema.orderFulfillment).values({
      id: fulfillmentId,
      environment_id: app.env.id,
      order_id: orderId,
      number: `${String(sequence)}-1`,
      sequence: 1,
      status: 'delivered',
      delivery_type: 'shipping',
      fulfilled_at: placedAt,
      delivered_at: deliveredAt,
    });
    for (const [index, line] of lines.entries()) {
      const lineId = newId();
      await db.insert(schema.orderLine).values({
        id: lineId,
        environment_id: app.env.id,
        order_id: orderId,
        product_id: uuid('prd', line.product.id),
        variant_id: uuid('var', line.product.variants[0]?.id ?? ''),
        product_type_kind: 'standard',
        product_name: `Line ${String(index)}`,
        variant_name: 'Standard',
        sku: `REQ-${String(sequence)}-${String(index)}`,
        is_shipping_required: true,
        quantity: 1,
        quantity_fulfilled: 1,
        undiscounted_unit_price_net_amount: line.price,
        undiscounted_unit_price_gross_amount: line.price,
        undiscounted_total_price_net_amount: line.price,
        undiscounted_total_price_gross_amount: line.price,
        base_unit_price_amount: line.price,
        unit_price_net_amount: line.price,
        unit_price_gross_amount: line.price,
        line_subtotal_net_amount: line.price,
        line_subtotal_gross_amount: line.price,
        total_price_net_amount: line.price,
        total_price_gross_amount: line.price,
        tax_amount: '0',
      });
      await db.insert(schema.orderFulfillmentLine).values({
        environment_id: app.env.id,
        fulfillment_id: fulfillmentId,
        order_line_id: lineId,
        quantity: 1,
      });
    }
    // What the worker consumer writes on `order.fulfillment.delivered`.
    await db.insert(schema.reviewRequest).values({
      environment_id: app.env.id,
      order_id: orderId,
      fulfillment_id: fulfillmentId,
      basis: 'delivered',
      base_at: deliveredAt,
    });
  });
  return { orderId, fulfillmentId };
}

type Due = {
  fulfillment_id: string;
  email: string;
  products: { product_id: string; order_line_id: string; review_url: string | null }[];
  review_token: string;
};

describe('F14.14 review requests', () => {
  it('is due at 10:00 UTC after the delay, or the fallback after fulfilment', () => {
    const settings = { request_delay_days: 7, request_fallback_days_after_fulfilled: 14 };
    const base = new Date('2026-12-01T18:30:00Z');
    expect(reviewRequestDueAt({ basis: 'delivered', base_at: base }, settings).toISOString()).toBe(
      '2026-12-08T10:00:00.000Z',
    );
    expect(reviewRequestDueAt({ basis: 'fulfilled', base_at: base }, settings).toISOString()).toBe(
      '2026-12-15T10:00:00.000Z',
    );
  });

  it('sends a due request once with the unreviewed products, priciest first (AC-F14-22)', async () => {
    const buyer = await shopper();
    const due = await deliveredOrder(
      buyer,
      [
        { product: products[0] as Product, price: '50.00' },
        { product: products[1] as Product, price: '80.00' },
      ],
      new Date(Date.now() - 10 * DAY),
    );
    await deliveredOrder(buyer, [{ product: products[2] as Product, price: '20.00' }], new Date());
    const module = app.app.get(CustomersModule);
    expect(await module.sendReviewRequests()).toBe(1);
    expect(await module.sendReviewRequests()).toBe(0);
    const events = (await eventsOf('review.request_due')).map((event) => event.data as Due);
    expect(events).toHaveLength(1);
    const event = events[0] as Due;
    expect(uuid('ful', event.fulfillment_id)).toBe(due.fulfillmentId);
    expect(event.email).toBe(buyer.email);
    expect(event.products.map((entry) => entry.product_id)).toEqual([
      (products[1] as Product).id,
      (products[0] as Product).id,
    ]);

    const info = ok<{ products: { product: { id: string }; already_reviewed: boolean }[] }>(
      await sf('/review/token-info', { review_token: event.review_token }),
    );
    expect(info.products.map((entry) => entry.already_reviewed)).toEqual([false, false]);

    // Without signing in, the token is enough: a verified purchase of the order line.
    const submitted = ok<Submitted>(
      await sf('/reviews', {
        product_id: (products[1] as Product).id,
        rating: 5,
        body: 'Odličan proizvod, preporučujem svima koji treniraju kod kuće.',
        author_name: 'Amra',
        review_token: event.review_token,
      }),
    );
    expect(submitted.review.is_verified_purchase).toBe(true);
    const after = ok<{ products: { already_reviewed: boolean }[] }>(
      await sf('/review/token-info', { review_token: event.review_token }),
    );
    expect(after.products.map((entry) => entry.already_reviewed)).toEqual([true, false]);

    const other = await sf('/reviews', {
      product_id: (products[2] as Product).id,
      rating: 4,
      author_name: 'Amra',
      review_token: event.review_token,
    });
    expect(other.status).toBe(422);
    expect(code(await sf('/review/token-info', { review_token: 'x'.repeat(43) }))).toBe(
      'INVALID_TOKEN',
    );
  });
});
