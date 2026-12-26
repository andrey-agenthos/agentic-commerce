import { decodePublicId } from '@commerce/contracts';
import { db, newId, runInScope, schema, sql } from '@commerce/db';
import { createSecretVault, SendError, type Sender } from '@commerce/events';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { generateToken } from '../src/api-keys/token.js';
import { reviewStructuredData } from '../src/customers/review-structured-data.js';
import { provisionStoreSettings } from '../src/store-settings/provisioning.js';
import { DbEnvironmentLocales } from '../src/channels/db-ports.js';
import {
  errorOf,
  startCatalogApp,
  uniqueName,
  type CatalogApp,
  type Json,
} from './support/catalog-app.js';

/**
 * F14.12 product reviews (§5.14–5.21, §8.12–8.14, §9.4, §9.8): submission and verification,
 * the moderation decision, one review per author, votes and reports, the rating summary and its
 * structured data, and the Admin moderation, replies, reports and settings.
 */

type Result = { status: number; body: Json };
type Product = { id: string; name: string; variants: { id: string }[] };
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
type Summary = { review_count: number; rating_average: string; histogram: Record<string, number> };
type Submitted = { review: Review; status: string; message_key: string };

const PASSWORD = 'Plavi konj 2026!';
let app: CatalogApp;
let admin: string;
let pk: string;
let channel: { uuid: string; id: string };
const products: Product[] = [];

/** F14.13: the moderation apps, by URL; `timeout` is an app that does not answer. */
const apps = new Map<string, Json | 'timeout'>();
const asked: { url: string; data: Json }[] = [];
const send: Sender = (request) => {
  asked.push({ url: request.url.href, data: JSON.parse(request.body) as Json });
  const answer = apps.get(request.url.href);
  if (answer === undefined || answer === 'timeout')
    return Promise.reject(new SendError('timeout', 'timed out'));
  return Promise.resolve({ status: 200, headers: {}, body: JSON.stringify(answer) });
};
let categoryId: string;

let ipCounter = 40;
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
const patch = (url: string, body: Json = {}) => app.call(admin, 'PATCH', url, body);
const get = (url: string) => app.call(admin, 'GET', url);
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

let orders = 0;

/** A fulfilled F18 order of the customer with one line of the product: a verified purchase (§8.12). */
async function buys(customer: { id: string; email: string }, product: Product): Promise<string> {
  orders += 1;
  const orderId = newId();
  const placedAt = new Date(Date.now() - 86_400_000);
  await app.inEnvironment(async () => {
    await db.insert(schema.salesOrder).values({
      id: orderId,
      environment_id: app.env.id,
      number: String(9000 + orders),
      public_token: `review-${String(orders)}-${orderId}`,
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
      total_gross_amount: '50.00',
      total_tax_amount: '7.26',
      amount_due: '0',
      confirmed_at: placedAt,
      placed_at: placedAt,
      shipment_status: 'delivered',
    });
    await db.insert(schema.orderLine).values({
      environment_id: app.env.id,
      order_id: orderId,
      product_id: uuid('prd', product.id),
      product_type_kind: 'standard',
      product_name: 'Demo',
      variant_name: 'Standard',
      sku: `REV-${String(orders)}`,
      is_shipping_required: true,
      quantity: 1,
      quantity_fulfilled: 1,
      undiscounted_unit_price_net_amount: '42.74',
      undiscounted_unit_price_gross_amount: '50.00',
      undiscounted_total_price_net_amount: '42.74',
      undiscounted_total_price_gross_amount: '50.00',
      base_unit_price_amount: '50.00',
      unit_price_net_amount: '42.74',
      unit_price_gross_amount: '50.00',
      line_subtotal_net_amount: '42.74',
      line_subtotal_gross_amount: '50.00',
      total_price_net_amount: '42.74',
      total_price_gross_amount: '50.00',
      tax_amount: '7.26',
    });
  });
  return String(9000 + orders);
}

const summaryOf = async (product: Product) =>
  ok<{ items: Summary[] }>(
    await sf(`/reviews/summary?product_ids=${product.id}`, undefined, { method: 'GET' }),
  ).items[0] as Summary;

const submit = (token: string | undefined, body: Json) =>
  sf('/reviews', body, token === undefined ? {} : { token });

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

describe('external moderation (F14.13, review.moderate)', () => {
  type Moderated = {
    id: string;
    status: string;
    moderation_reason: string | null;
    auto_moderation: { external: Json | null };
  };
  const install = async (name: string, answer: Json | 'timeout') => {
    const url = `https://${name}.example.test/sync`;
    apps.set(url, answer);
    const endpoint = ok<{ id: string }>(
      await post('/webhook-endpoint', {
        name,
        kind: 'sync',
        target_url: url,
        subscriptions: [{ event_type: 'review.moderate' }],
      }),
      201,
    );
    return { url, id: endpoint.id };
  };
  const review = async (body = 'Bicikl radi tiho i stabilno.') => {
    const author = await shopper();
    await buys(author, product(8));
    const made = ok<Submitted>(
      await submit(author.token, { product_id: product(8).id, rating: 5, body }),
    );
    return { ...ok<Moderated>(await get(`/review/${made.review.id}`)), token: author.token };
  };

  it('asks the apps after the filters, takes the strictest verdict and holds on failure', async () => {
    expect((await review()).status).toBe('published');
    expect(asked).toHaveLength(0);

    const settings = ok<{ version: number }>(await get('/review-settings'));
    ok(
      await patch('/review-settings', {
        external_moderation_enabled: true,
        expected_version: settings.version,
      }),
    );
    // Switched on without an app: nobody can answer, so staff decide.
    const alone = await review('Drugi utisak o biciklu, sve radi.');
    expect(alone).toMatchObject({ status: 'pending', moderation_reason: 'external_moderation' });
    expect(alone.auto_moderation.external).toMatchObject({ verdict: 'hold', error: 'no_app' });

    const calm = await install('calm', { verdict: 'publish', scores: { toxicity: 0.02 } });
    const fine = await review('Treći utisak o biciklu, sve radi.');
    expect(fine.status).toBe('published');
    expect(fine.auto_moderation.external).toEqual({
      verdict: 'publish',
      reason: null,
      scores: { toxicity: 0.02 },
      error: null,
    });
    expect(JSON.stringify(asked.at(-1)?.data)).toContain(fine.id);

    const strict = await install('strict', { verdict: 'reject', reason: 'Offensive' });
    const refused = await review('Četvrti utisak o biciklu, sve radi.');
    expect(refused).toMatchObject({ status: 'rejected', moderation_reason: 'external_moderation' });
    expect(refused.auto_moderation.external).toMatchObject({ reason: 'Offensive' });

    apps.set(strict.url, 'timeout');
    const waiting = await review('Peti utisak o biciklu, sve radi.');
    expect(waiting.status).toBe('pending');
    expect(waiting.auto_moderation.external).toMatchObject({ verdict: 'hold', error: 'timeout' });

    // The author's edit is moderated again.
    apps.set(strict.url, { verdict: 'publish' });
    const edited = ok<Submitted>(
      await sf(
        `/reviews/${waiting.id}`,
        { body: 'Peti utisak, dopunjen poslije mjesec dana.' },
        { token: waiting.token, method: 'PATCH' },
      ),
    );
    expect(edited.status).toBe('published');
    expect(asked.filter((call) => call.url === calm.url)).toHaveLength(4);

    // A review the filters already reject is not sent out.
    const before = asked.length;
    const spam = await review(
      'http://a.example http://b.example http://c.example pišite na x@example.com 061 222 333 444',
    );
    expect(spam.status).not.toBe('published');
    if (spam.status === 'rejected') expect(asked).toHaveLength(before);

    const now = ok<{ version: number }>(await get('/review-settings'));
    ok(
      await patch('/review-settings', {
        external_moderation_enabled: false,
        expected_version: now.version,
      }),
    );
  });
});

beforeAll(async () => {
  app = await startCatalogApp({
    slug: 'reviews',
    webhooks: {
      vault: createSecretVault('test-key'),
      send,
      resolve: () => Promise.resolve(['203.0.113.20']),
    },
  });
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
    'webhooks:read',
    'webhooks:write',
  ]);
  pk = await publishable();
  const type = ok<{ id: string }>(
    await post('/product-type', { name: uniqueName('Gym'), has_variants: false }),
    201,
  );
  const category = ok<{ id: string }>(await post('/category', { name: uniqueName('Gym') }), 201);
  categoryId = category.id;
  for (const name of [
    'Bench',
    'Rack',
    'Rope',
    'Mat',
    'Ball',
    'Band',
    'Kettlebell',
    'Rower',
    'Bike',
  ]) {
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

const product = (index: number) => products[index] as Product;

describe('F14.12 reviews', () => {
  it('publishes a verified 5-star review and holds a 3-star one (AC-F14-17); one review per product (AC-F14-18)', async () => {
    const anna = await shopper();
    await buys(anna, product(0));
    await buys(anna, product(1));
    const five = ok<Submitted>(
      await submit(anna.token, {
        product_id: product(0).id,
        rating: 5,
        title: 'Odlično',
        body: 'Čvrsta klupa, brza dostava.',
      }),
    );
    expect(five.status).toBe('published');
    expect(five.message_key).toBe('published');
    expect(five.review.is_verified_purchase).toBe(true);
    expect(five.review.author_name).toBe('Amra K.');
    const summary = await summaryOf(product(0));
    expect(summary.review_count).toBe(1);
    expect(summary.rating_average).toBe('5.00');

    const three = ok<Submitted>(
      await submit(anna.token, { product_id: product(1).id, rating: 3, body: 'Solidno.' }),
    );
    expect(three.status).toBe('pending');
    expect(three.message_key).toBe('pending_moderation');
    const held = ok<Review>(await get(`/review/${three.review.id}`));
    expect(held.moderation_reason).toBe('low_rating_review');
    expect((await summaryOf(product(1))).review_count).toBe(0);

    const again = await submit(anna.token, { product_id: product(0).id, rating: 4 });
    expect(again.status).toBe(409);
    expect(code(again)).toBe('ALREADY_REVIEWED');

    // An unverified 5-star review waits for moderation under the default rules.
    const bo = await shopper('Bojan', 'Perić');
    const unverified = ok<Submitted>(
      await submit(bo.token, { product_id: product(0).id, rating: 5 }),
    );
    expect(unverified.status).toBe('pending');
    expect(ok<Review>(await get(`/review/${unverified.review.id}`)).moderation_reason).toBe(
      'unverified',
    );
    expect((await eventsOf('review.submitted')).length).toBeGreaterThanOrEqual(3);
    expect((await eventsOf('review.published')).length).toBeGreaterThanOrEqual(1);
  });

  it('holds a review with a blocked word and keeps the match (AC-F14-19)', async () => {
    ok(await patch('/review-settings', { profanity_custom_words: ['glupost'] }));
    const ena = await shopper('Ena', 'Hadžić');
    await buys(ena, product(2));
    const held = ok<Submitted>(
      await submit(ena.token, { product_id: product(2).id, rating: 5, body: 'Kakva GLUPOST!' }),
    );
    expect(held.status).toBe('pending');
    const view = ok<Review>(await get(`/review/${held.review.id}`));
    expect(view.moderation_reason).toBe('profanity');
    expect(view.auto_moderation?.profanity?.matched).toEqual(['glupost']);
    ok(await patch('/review-settings', { profanity_custom_words: [] }));
  });

  it('holds a built-in word written in leetspeak and a review of a flagged author (F14.13)', async () => {
    const mirza = await shopper('Mirza', 'Kovač');
    await buys(mirza, product(6));
    const leet = ok<Submitted>(
      await submit(mirza.token, {
        product_id: product(6).id,
        rating: 5,
        locale: 'bs',
        body: 'Ovo je j3b3n0 dobro zvono.',
      }),
    );
    expect(leet.status).toBe('pending');
    const leetView = ok<Review>(await get(`/review/${leet.review.id}`));
    expect(leetView.moderation_reason).toBe('profanity');
    expect(leetView.auto_moderation?.profanity?.matched).toContain('jebeno');

    // An author with a review rejected as spam is held even when the rules would publish.
    const dino = await shopper('Dino', 'Begić');
    await buys(dino, product(6));
    await buys(dino, product(7));
    const first = ok<Submitted>(
      await submit(dino.token, { product_id: product(7).id, rating: 5, body: 'Odlično veslo.' }),
    );
    expect(first.status).toBe('published');
    ok(await post(`/review/${first.review.id}/moderate`, { action: 'reject', reason: 'spam' }));
    const second = ok<Submitted>(
      await submit(dino.token, { product_id: product(6).id, rating: 5, body: 'Dobro zvono.' }),
    );
    expect(second.status).toBe('pending');
    const secondView = ok<Review & { auto_moderation: { author_flagged?: boolean } }>(
      await get(`/review/${second.review.id}`),
    );
    expect(secondView.moderation_reason).toBe('other');
    expect(secondView.auto_moderation.author_flagged).toBe(true);
  });

  it('rejects in bulk with one reason, note and author notification for each review', async () => {
    const author = await shopper('Lejla', 'Mehić');
    await buys(author, product(6));
    await buys(author, product(7));
    const ids: string[] = [];
    for (const [index, body] of [
      [6, 'Zvono radi, ali ništa posebno.'],
      [7, 'Veslo je u redu za cijenu.'],
    ] as const) {
      const submitted = ok<Submitted>(
        await submit(author.token, { product_id: product(index).id, rating: 4, body }),
      );
      ids.push(submitted.review.id);
    }
    const result = ok<{ updated: number; errors: unknown[] }>(
      await post('/review/bulk-moderate', {
        ids: [...ids, ids[0] ?? ''],
        action: 'reject',
        reason: 'off_topic',
        note: 'Ne govori o proizvodu.',
        notify_author: true,
      }),
    );
    // The repeated id is refused: the review is rejected by then.
    expect(result).toEqual({ updated: 2, errors: [{ id: ids[0], code: 'STATE_TRANSITION' }] });
    for (const id of ids) {
      const view = ok<Review & { moderation_note: string | null }>(await get(`/review/${id}`));
      expect(view.status).toBe('rejected');
      expect(view.moderation_reason).toBe('off_topic');
      expect(view.moderation_note).toBe('Ne govori o proizvodu.');
    }
    const rejected = (await eventsOf('review.rejected')).filter((event) =>
      ids.includes((event.data as { id: string }).id),
    );
    expect(
      rejected.map((event) => (event.data as { notify_author: boolean }).notify_author),
    ).toEqual([true, true]);
  });

  it('lets others vote but not the author (AC-F14-23), and hides a review after 3 reports (AC-F14-20)', async () => {
    const author = await shopper('Lejla', 'Mujić');
    await buys(author, product(3));
    const published = ok<Submitted>(
      await submit(author.token, {
        product_id: product(3).id,
        rating: 4,
        body: 'Dobra prostirka.',
      }),
    );
    expect(published.status).toBe('published');
    const id = published.review.id;

    const own = await sf(`/reviews/${id}/vote`, { value: 'helpful' }, { token: author.token });
    expect(own.status).toBe(422);
    expect(code(own)).toBe('CANNOT_VOTE_OWN_REVIEW');

    const fan = await shopper('Haris', 'Begić');
    const voted = ok<{ helpful_count: number; my_vote: string | null }>(
      await sf(`/reviews/${id}/vote`, { value: 'helpful' }, { token: fan.token }),
    );
    expect(voted).toMatchObject({ helpful_count: 1, my_vote: 'helpful' });
    const cleared = ok<{ helpful_count: number; my_vote: string | null }>(
      await sf(`/reviews/${id}/vote`, { value: 'none' }, { token: fan.token }),
    );
    expect(cleared).toMatchObject({ helpful_count: 0, my_vote: null });

    expect((await summaryOf(product(3))).review_count).toBe(1);
    const reporters = [fan, await shopper('Iva', 'Marić'), await shopper('Tarik', 'Omić')];
    for (const [index, reporter] of reporters.entries()) {
      ok(await sf(`/reviews/${id}/report`, { reason: 'spam' }, { token: reporter.token }));
      if (index === 0) {
        // One report per shopper; the review stays published below the threshold.
        const twice = await sf(`/reviews/${id}/report`, { reason: 'fake' }, { token: fan.token });
        expect(code(twice)).toBe('ALREADY_REPORTED');
      }
    }
    const hidden = ok<Review>(await get(`/review/${id}`));
    expect(hidden.status).toBe('pending');
    expect(hidden.moderation_reason).toBe('reported');
    expect((await summaryOf(product(3))).review_count).toBe(0);
    const unpublished = await eventsOf('review.unpublished');
    expect(unpublished.some((event) => event.subject_id === uuid('rev', id))).toBe(true);

    // Dismissing the reports publishes it again.
    const reports = ok<{ items: { id: string }[] }>(
      await get(`/review-report?review_id=${id}&status=open`),
    );
    expect(reports.items).toHaveLength(3);
    ok(
      await post('/review/report-resolve', {
        report_ids: reports.items.map((report) => report.id),
        action: 'dismiss',
      }),
    );
    expect(ok<Review>(await get(`/review/${id}`)).status).toBe('published');
    expect((await summaryOf(product(3))).review_count).toBe(1);
  });

  it('returns aggregateRating only once there are published reviews (AC-F14-21)', async () => {
    const productId = uuid('prd', product(4).id);
    expect(
      await app.inEnvironment(() => reviewStructuredData(app.env.id, productId, 'bs')),
    ).toEqual({});
    for (const rating of [5, 4]) {
      const someone = await shopper();
      await buys(someone, product(4));
      ok(await submit(someone.token, { product_id: product(4).id, rating, body: 'Super lopta.' }));
    }
    const data = await app.inEnvironment(() => reviewStructuredData(app.env.id, productId, 'bs'));
    expect(data.aggregateRating).toMatchObject({ ratingValue: '4.50', reviewCount: 2 });
    expect(data.review).toHaveLength(2);
    const summary = await summaryOf(product(4));
    expect(summary.histogram).toMatchObject({ '4': 1, '5': 1 });
  });

  it('takes guest reviews only when allowed', async () => {
    const refused = await submit(undefined, {
      product_id: product(5).id,
      rating: 5,
      author_name: 'Gost',
      author_email: 'gost@example.com',
    });
    expect(code(refused)).toBe('GUEST_REVIEWS_DISABLED');
    ok(await patch('/review-settings', { allow_guest_reviews: true }));
    const guest = ok<Submitted>(
      await submit(undefined, {
        product_id: product(5).id,
        rating: 5,
        author_name: 'Gost',
        author_email: 'gost@example.com',
      }),
    );
    expect(guest.status).toBe('pending');
    const again = await submit(undefined, {
      product_id: product(5).id,
      rating: 4,
      author_name: 'Gost',
      author_email: 'GOST@example.com',
    });
    expect(code(again)).toBe('ALREADY_REVIEWED');
    ok(await patch('/review-settings', { allow_guest_reviews: false }));
  });

  it('lets staff moderate, reply, edit, list and delete; the author edits and deletes', async () => {
    const author = await shopper('Selma', 'Delić');
    const pending = ok<Submitted>(
      await submit(author.token, {
        product_id: product(5).id,
        rating: 2,
        body: 'Puca nakon mjesec.',
      }),
    );
    expect(pending.status).toBe('pending');
    const queue = ok<{ items: Review[] }>(
      await get(`/review?status=pending&product_ids=${product(5).id}`),
    );
    expect(queue.items.map((item) => item.id)).toContain(pending.review.id);

    const approved = ok<Review>(
      await post(`/review/${pending.review.id}/moderate`, { action: 'approve' }),
    );
    expect(approved.status).toBe('published');
    const again = await post(`/review/${pending.review.id}/moderate`, { action: 'approve' });
    expect(code(again)).toBe('STATE_TRANSITION');

    const replied = ok<{ author_display_name: string }>(
      await post('/review/reply-upsert', { review_id: pending.review.id, body: 'Javite nam se!' }),
    );
    // §5.16: without a name the reply signs with the store's name (F05 settings).
    expect(replied.author_display_name).toBe('Olymp Sport');
    const listed = ok<{ items: Review[]; summary: Summary }>(
      await sf(`/reviews?product_id=${product(5).id}`, undefined, { method: 'GET' }),
    );
    const shown = listed.items.find((item) => item.id === pending.review.id);
    expect(shown?.reply?.body).toBe('Javite nam se!');
    expect(listed.summary.review_count).toBe(1);

    const featured = ok<Review & { version: number }>(
      await patch(`/review/${pending.review.id}`, { rating: 3 }),
    );
    expect(featured.rating).toBe(3);
    expect((await summaryOf(product(5))).rating_average).toBe('3.00');

    // A summary that lost count is counted again from the reviews instead of going below zero.
    await app.inEnvironment(() =>
      db.execute(sql`update product_rating_summary set review_count = 0, rating_sum = 0, count_3 = 0,
        with_text_count = 0 where product_id = ${decodePublicId('prd', product(5).id)}::uuid`),
    );
    ok(await patch(`/review/${pending.review.id}`, { rating: 4 }));
    expect(await summaryOf(product(5))).toMatchObject({ review_count: 1, rating_average: '4.00' });

    // The author's edit is moderated again: an unverified review goes back to the queue.
    const edited = ok<Submitted>(
      await sf(
        `/reviews/${pending.review.id}`,
        { rating: 5 },
        {
          token: author.token,
          method: 'PATCH',
        },
      ),
    );
    expect(edited.status).toBe('pending');
    expect((await summaryOf(product(5))).review_count).toBe(0);

    ok(
      await sf(`/reviews/${pending.review.id}`, undefined, {
        token: author.token,
        method: 'DELETE',
      }),
    );
    const gone = await get(`/review/${pending.review.id}`);
    expect(gone.status).toBe(404);
  });

  it('reads and changes the settings and recomputes summaries', async () => {
    const settings = ok<{ auto_publish_mode: string; version: number }>(
      await get('/review-settings'),
    );
    expect(settings.auto_publish_mode).toBe('rules');
    const bad = await patch('/review-settings', { min_body_length: 900, max_body_length: 500 });
    expect(bad.status).toBe(422);
    const recomputed = ok<{ recomputed: number }>(
      await post('/product-rating-summary/recompute', { all: true }),
    );
    expect(recomputed.recomputed).toBe(0);
    const summaries = ok<{ items: Summary[] }>(
      await get(`/product-rating-summary?product_ids=${product(0).id}`),
    );
    expect(summaries.items[0]?.review_count).toBe(1);
  });

  it('dry-runs proposed moderation settings over recent reviews without changing them', async () => {
    type Preview = {
      days: number;
      total: number;
      published: number;
      pending: number;
      rejected: number;
      truncated: boolean;
      changed: number;
    };
    const url = '/review-settings/preview-auto-publish';
    const before = ok<{ version: number }>(await get('/review-settings'));
    const current = ok<Preview>(await post(url, {}));
    expect(current.days).toBe(30);
    expect(current.total).toBeGreaterThan(0);
    expect(current.published + current.pending + current.rejected).toBe(current.total);
    expect(current.truncated).toBe(false);

    const never = ok<Preview>(
      await post(url, { auto_publish_mode: 'never', spam_filter_enabled: false }),
    );
    expect(never.published).toBe(0);
    expect(never.pending).toBe(never.total);

    const always = ok<Preview>(
      await post(url, {
        auto_publish_mode: 'always',
        spam_filter_enabled: false,
        profanity_filter_enabled: false,
      }),
    );
    // Only a flagged author's review stays held ("always hold flagged authors" is on).
    expect(always.rejected).toBe(0);
    expect(always.published).toBeGreaterThan(current.published);
    expect(always.changed).toBeGreaterThan(0);

    const bad = await post(url, { spam_hold_threshold: 0.8, spam_reject_threshold: 0.2 });
    expect(bad.status).toBe(422);
    // Nothing was saved.
    expect(ok<{ version: number }>(await get('/review-settings')).version).toBe(before.version);
  });

  it('shows staff the product, variant, order and author of a review; filters by category and sorts (F14.13)', async () => {
    const author = await shopper('Nermin', 'Hodžić');
    const number = await buys(author, product(6));
    await buys(author, product(7));
    const five = ok<Submitted>(
      await submit(author.token, {
        product_id: product(6).id,
        rating: 5,
        title: 'Top',
        body: 'Kettlebell je odličan. '.repeat(12),
      }),
    );
    const two = ok<Submitted>(
      await submit(author.token, { product_id: product(7).id, rating: 2, body: 'Škripi.' }),
    );

    type Detailed = Review & {
      product: { id: string; name: string; thumbnail: string | null } | null;
      variant: { id: string; name: string | null } | null;
      order: { id: string; number: string } | null;
      author_stats: { reviews: number; published: number };
    };
    const detail = ok<Detailed>(await get(`/review/${five.review.id}`));
    expect(detail.product).toMatchObject({ id: product(6).id, name: product(6).name });
    expect(detail.order?.number).toBe(number);
    expect(detail.author_stats).toEqual({ reviews: 2, published: 1 });
    const unbought = ok<Detailed>(await get(`/review/${two.review.id}`));
    expect(unbought.product?.name).toBe(product(7).name);

    const both = `customer_id=${author.id}`;
    const inCategory = ok<{ items: Detailed[] }>(
      await get(`/review?${both}&category_ids=${categoryId}`),
    );
    expect(inCategory.items.map((item) => item.id).sort()).toEqual(
      [five.review.id, two.review.id].sort(),
    );
    expect(inCategory.items[0]?.product?.name).toBeTruthy();
    const other = ok<{ id: string }>(await post('/category', { name: uniqueName('Prazno') }), 201);
    const none = ok<{ items: Detailed[] }>(await get(`/review?${both}&category_ids=${other.id}`));
    expect(none.items).toEqual([]);

    const lowest = ok<{ items: Detailed[] }>(await get(`/review?${both}&sort=rating_asc&first=1`));
    expect(lowest.items.map((item) => item.rating)).toEqual([2]);
    // The count is of everything that matches, not of the page.
    const counted = ok<{ total_count: number; items: Detailed[] }>(
      await get(`/review?${both}&first=1&include_total=true`),
    );
    expect(counted.items).toHaveLength(1);
    expect(counted.total_count).toBe(2);
    const next = ok<{ items: Detailed[]; page_info: { end_cursor: string | null } }>(
      await get(`/review?${both}&sort=rating_asc&first=1`),
    );
    const second = ok<{ items: Detailed[] }>(
      await get(`/review?${both}&sort=rating_asc&first=1&after=${next.page_info.end_cursor ?? ''}`),
    );
    expect(second.items.map((item) => item.rating)).toEqual([5]);
    const highest = ok<{ items: Detailed[] }>(await get(`/review?${both}&sort=rating_desc`));
    expect(highest.items.map((item) => item.rating)).toEqual([5, 2]);

    const reporter = await shopper('Edin', 'Kurt');
    ok(
      await sf(`/reviews/${five.review.id}/report`, { reason: 'fake' }, { token: reporter.token }),
    );
    type Report = {
      reason: string;
      review: { rating: number; excerpt: string | null; product_name: string | null } | null;
    };
    const fake = ok<{ items: Report[] }>(
      await get(`/review-report?review_id=${five.review.id}&reason=fake`),
    );
    expect(fake.items).toHaveLength(1);
    expect(fake.items[0]?.review?.product_name).toBe(product(6).name);
    expect(fake.items[0]?.review?.rating).toBe(5);
    expect(fake.items[0]?.review?.excerpt?.endsWith('…')).toBe(true);
    expect(fake.items[0]?.review?.excerpt?.length).toBeLessThanOrEqual(161);
    const spam = ok<{ items: Report[] }>(
      await get(`/review-report?review_id=${five.review.id}&reason=spam`),
    );
    expect(spam.items).toEqual([]);
  });
});
