import { randomUUID } from 'node:crypto';
import { db, newId, runInScope, schema } from '@commerce/db';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { generateToken } from '../src/api-keys/token.js';
import {
  errorOf,
  startCatalogApp,
  uniqueName,
  type CatalogApp,
  type Json,
} from './support/catalog-app.js';

/**
 * F14.11 wishlists: anonymous lists and the merge at sign-in (AC-F14-15), named lists, sharing by
 * link, item rules, and the admin read operations.
 */

type Result = { status: number; body: Json };
type Item = { product_id: string; quantity: number; added_price: { amount: string } | null };
type Detail = {
  id: string;
  item_count: number;
  is_default: boolean;
  share_token: string | null;
  items: Item[];
};
const PASSWORD = 'Plavi konj 2026!';
let app: CatalogApp;
let admin: string;
let pk: string;
let channel: { uuid: string; id: string };
let productType: string;
let category: string;
let ip = 10;
let sequence = 0;

async function sf(
  path: string,
  body: Json | undefined,
  options: { token?: string; method?: 'POST' | 'GET' } = {},
): Promise<Result> {
  const response = await app.app.inject({
    method: options.method ?? 'POST',
    url: `/storefront/api${path}`,
    remoteAddress: `198.51.100.${String((ip += 1) % 250)}`,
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

async function product(name: string, price: string, published = true): Promise<string> {
  const made = await app.call(admin, 'POST', '/product', {
    product_type: productType,
    name: uniqueName(name),
    status: published ? 'active' : 'draft',
    primary_category: category,
    channel_listings: [{ channel: channel.id, is_published: published }],
    variants: [
      {
        sku: `WL-${randomUUID().slice(0, 8)}`,
        channel_listings: [{ channel: channel.id, price }],
      },
    ],
  });
  return ok<{ id: string }>(made, 201).id;
}

async function shopper(): Promise<{ email: string; token: string; id: string }> {
  const email = `wish.${String((sequence += 1))}.${String(Date.now())}@example.com`;
  const made = ok<{ customer: { id: string } }>(
    await sf('/customer/register', { email, password: PASSWORD, channel: channel.id }),
  );
  const [requested] = (await app.eventsOf('customer.confirmation_requested'))
    .map((row) => row.data as Json)
    .filter((data) => data['customer_id'] === made.customer.id);
  const confirmed = ok<{ tokens: { token: string } }>(
    await sf('/customer/confirm-account', { token: requested?.['token'] }),
  );
  return { email, token: confirmed.tokens.token, id: made.customer.id };
}

let tie: string;
let belt: string;
let scarf: string;

beforeAll(async () => {
  app = await startCatalogApp({ slug: 'wishlists' });
  channel = await app.seedChannel('WL', 'PLN');
  admin = await app.seedKey([
    'customers:read',
    'customers:write',
    'products:read',
    'products:write',
    'products:publish',
    'product_types:read',
    'product_types:write',
    'attributes:read',
    'attributes:write',
    'categories:read',
    'categories:write',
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
  pk = generated.token;
  productType = ok<{ id: string }>(
    await app.call(admin, 'POST', '/product-type', {
      name: uniqueName('Apparel'),
      has_variants: true,
    }),
    201,
  ).id;
  category = ok<{ id: string }>(
    await app.call(admin, 'POST', '/category', { name: uniqueName('Accessories') }),
    201,
  ).id;
  tie = await product('Silk tie', '200.00');
  belt = await product('Belt', '120.00');
  scarf = await product('Scarf', '90.00');
}, 240_000);
afterAll(() => app.stop());

describe('anonymous wishlist and the merge at sign-in (AC-F14-15)', () => {
  it('merges the anonymous list into the default list, overlap counted once', async () => {
    const first = ok<{ wishlist: Detail; anonymous_token: string }>(
      await sf('/wishlist/items', { channel: channel.id, product_id: tie }),
    );
    const token = first.anonymous_token;
    expect(token.length).toBeGreaterThan(20);
    expect(first.wishlist.items[0]?.added_price?.amount).toBe('200.00');
    for (const id of [belt, scarf]) {
      ok(await sf('/wishlist/items', { anonymous_token: token, product_id: id, quantity: 2 }));
    }

    const me = await shopper();
    const own = ok<{ wishlist: Detail; anonymous_token: string | null }>(
      await sf('/wishlist/items', { channel: channel.id, product_id: belt }, { token: me.token }),
    );
    expect(own.anonymous_token).toBeNull();
    expect(own.wishlist.is_default).toBe(true);

    const signedIn = ok<{ wishlist_merge: { wishlist_id: string; items_moved: number } }>(
      await sf('/customer/token-create', {
        email: me.email,
        password: PASSWORD,
        anonymous_wishlist_token: token,
      }),
    );
    expect(signedIn.wishlist_merge.wishlist_id).toBe(own.wishlist.id);
    const merged = ok<Detail>(
      await sf(`/wishlist/${own.wishlist.id}/get`, {}, { token: me.token }),
    );
    expect(merged.item_count).toBe(3);
    expect(merged.items.find((item) => item.product_id === belt)?.quantity).toBe(2);
    const gone = await sf(`/wishlist/${first.wishlist.id}/get`, { anonymous_token: token });
    expect(gone.status).toBe(404);
    expect(
      (await app.eventsOf('wishlist.merged')).some(
        (event) => (event.data as Json)['wishlist_id'] === own.wishlist.id,
      ),
    ).toBe(true);
  });
});

describe('named lists, sharing and rules', () => {
  it('shares a list by link without the owner email, and rotates the link', async () => {
    const me = await shopper();
    const list = ok<Detail>(
      await sf('/wishlist', { channel: channel.id, name: 'Birthday' }, { token: me.token }),
      201,
    );
    ok(
      await sf(
        '/wishlist/items',
        { wishlist_id: list.id, product_id: scarf, note: 'blue' },
        { token: me.token },
      ),
    );
    const shared = ok<Detail>(
      await sf(`/wishlist/${list.id}/update`, { visibility: 'link' }, { token: me.token }),
    );
    expect(shared.share_token).toHaveLength(22);
    const view = ok<{ name: string; items: Item[] }>(
      await sf(`/wishlist/shared/${shared.share_token ?? ''}`, undefined, { method: 'GET' }),
    );
    expect(view.name).toBe('Birthday');
    expect(JSON.stringify(view)).not.toContain(me.email);
    const rotated = ok<Detail>(
      await sf(`/wishlist/${list.id}/rotate-share-token`, {}, { token: me.token }),
    );
    expect(rotated.share_token).not.toBe(shared.share_token);
    const stale = await sf(`/wishlist/shared/${shared.share_token ?? ''}`, undefined, {
      method: 'GET',
    });
    expect(stale.status).toBe(404);
    const other = await shopper();
    expect((await sf(`/wishlist/${list.id}/get`, {}, { token: other.token })).status).toBe(404);
  });

  it('refuses unpublished products and lists wishlists for staff', async () => {
    const me = await shopper();
    const hidden = await product('Hidden', '10.00', false);
    const refused = await sf(
      '/wishlist/items',
      { channel: channel.id, product_id: hidden },
      { token: me.token },
    );
    expect(errorOf(refused)?.code).toBe('PRODUCT_NOT_AVAILABLE');
    ok(await sf('/wishlist/items', { channel: channel.id, product_id: tie }, { token: me.token }));
    const listed = ok<{ items: { id: string; customer_id: string }[] }>(
      await app.call(admin, 'GET', `/wishlist?customer_id=${me.id}`),
    );
    expect(listed.items).toHaveLength(1);
    const got = ok<Detail>(await app.call(admin, 'GET', `/wishlist/${listed.items[0]?.id ?? ''}`));
    expect(got.items.map((item) => item.product_id)).toEqual([tie]);
  });
});
