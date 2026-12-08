import { decodePublicId, encodePublicId } from '@commerce/contracts';
import { db, eq, newId, runInScope, schema, sql } from '@commerce/db';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { generateToken } from '../src/api-keys/token.js';
import { catalogueCache } from '../src/discounts/catalogue-cache.js';
import { resolveDiscountDependencies } from '../src/discounts/ports.js';
import { enqueueRefresh } from '../src/discounts/refresh-queue.js';
import { promotionScheduler } from '../src/discounts/scheduler.js';
import { startCatalogApp, uniqueName, type CatalogApp, type Json } from './support/catalog-app.js';

/**
 * F13.4: materialization of `promotion_rule_variant` (full and incremental), the promotion price
 * cache written through F07 `set_discounted_prices`, the read path guard and
 * `promotion.offers_for_product` (AC-F13-01, AC-F13-03, AC-F13-41).
 */

let app: CatalogApp;
let admin: string;
let pk: string;
let pl: { uuid: string; id: string };
let productType: string;
let skus = 0;
const cache = catalogueCache(resolveDiscountDependencies());

const call = (method: 'GET' | 'POST' | 'PATCH' | 'DELETE', url: string, body?: Json) =>
  app.call(admin, method, url, body);
// eslint-disable-next-line @typescript-eslint/no-unnecessary-type-parameters -- the caller names the body shape
const ok = <T>(result: { status: number; body: Json }, status = 200): T => {
  expect(result.status, JSON.stringify(result.body)).toBe(status);
  return result.body as unknown as T;
};
const store = (url: string) => app.call(pk, 'GET', url, undefined, 'storefront');
const drain = () => app.inEnvironment(() => cache.drainEnvironment(app.env.id));
const minutes = (n: number) => new Date(Date.now() + n * 60_000).toISOString();
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

type Made = { id: string; variants: { id: string; sku: string }[] };
type Pricing = {
  price: { amount: string } | null;
  discounted_price: { amount: string; currency: string } | null;
};

async function category(name: string, parent?: string): Promise<string> {
  const made = await call('POST', '/category', {
    name: uniqueName(name),
    ...(parent ? { parent_id: parent } : {}),
  });
  return ok<{ id: string }>(made, 201).id;
}

async function product(name: string, categoryId: string | null, price: string): Promise<Made> {
  const made = await call('POST', '/product', {
    product_type: productType,
    name: uniqueName(name),
    status: 'active',
    ...(categoryId ? { primary_category: categoryId } : {}),
    channel_listings: [
      {
        channel: pl.id,
        is_published: true,
        published_at: minutes(-5),
        available_for_purchase_at: minutes(-1),
      },
    ],
    variants: [
      {
        sku: `SKU-${String(++skus)}-${newId().slice(0, 8)}`,
        channel_listings: [{ channel: pl.id, price }],
      },
    ],
  });
  return ok<Made>(made, 201);
}

async function promotion(body: Json): Promise<{ id: string; status: string }> {
  const made = ok<{ id: string }>(
    await call('POST', '/promotion', { name: uniqueName('Promo'), ...body }),
    201,
  );
  return ok<{ id: string; status: string }>(await call('POST', `/promotion/${made.id}/activate`));
}

async function pricingOf(made: Made): Promise<Pricing> {
  const found = ok<{ variants: { id: string; pricing: Pricing }[] }>(
    await store(`/product/${made.id}?channel=pl`),
  );
  return (
    found.variants.find((variant) => variant.id === made.variants[0]?.id) as {
      pricing: Pricing;
    }
  ).pricing;
}

async function cached(made: Made): Promise<{ amount: string | null; promotion: string | null }> {
  const variant = decodePublicId('var', made.variants[0]?.id ?? '') as string;
  const [row] = await app.inEnvironment(() =>
    db
      .select({
        amount: schema.variantChannelListing.discounted_price_amount,
        promotion: schema.variantChannelListing.discount_promotion_id,
      })
      .from(schema.variantChannelListing)
      .where(eq(schema.variantChannelListing.variant_id, variant)),
  );
  return { amount: row?.amount ?? null, promotion: row?.promotion ?? null };
}

const amountOf = (value: string | null) => (value === null ? null : Number(value).toFixed(2));

let suits: string;
let slim: string;
let ties: string;
let suit: Made;
let tie: Made;
let tie2: Made;
let shirt: Made;

beforeAll(async () => {
  app = await startCatalogApp({ slug: 'discount-cache' });
  pl = await app.seedChannel('PL', 'PLN');
  await app.inEnvironment(() =>
    db.update(schema.channel).set({ status: 'active' }).where(eq(schema.channel.id, pl.uuid)),
  );
  admin = await app.seedKey([
    'products:read',
    'products:write',
    'products:publish',
    'product_types:read',
    'product_types:write',
    'categories:read',
    'categories:write',
    'discounts:read',
    'discounts:write',
    'discounts:publish',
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
    await call('POST', '/product-type', { name: uniqueName('Apparel'), has_variants: true }),
    201,
  ).id;
  suits = await category('Suits');
  slim = await category('Slim suits', suits);
  ties = await category('Ties');
  suit = await product('Suit', slim, '1299.00');
  tie = await product('Silk tie', ties, '149.00');
  tie2 = await product('Wool tie', ties, '129.00');
  shirt = await product('Shirt', await category('Shirts'), '99.00');
  await drain();
}, 180_000);
afterAll(() => app.stop());

describe('catalogue promotion prices (AC-F13-01)', () => {
  let promo: { id: string; status: string };

  it('materializes the matches of a category tree predicate', async () => {
    promo = await promotion({
      type: 'catalogue',
      rules: [
        {
          reward_type: 'item_discount',
          reward_value_type: 'percentage',
          reward_value: 20,
          catalogue_predicate: { field: 'category', op: 'in_tree', value: [suits] },
          channels: [{ channel_id: pl.id }],
        },
      ],
    });
    expect(promo.status).toBe('active');
    await drain();
    const matched = ok<{ items: { variant_id: string; is_excluded: boolean }[] }>(
      await call('GET', `/promotion/${promo.id}/matched-variants`),
    );
    expect(matched.items.map((item) => item.variant_id)).toEqual([suit.variants[0]?.id]);
    const changed = await app.eventsOf('promotion.matches_changed');
    expect(changed.some((event) => JSON.stringify(event.data).includes(promo.id))).toBe(true);
  });

  it('writes the promotion price through F07 and the storefront shows it', async () => {
    const pricing = await pricingOf(suit);
    expect(pricing.price?.amount).toBe('1299.00');
    expect(pricing.discounted_price).toEqual({ amount: '1039.20', currency: 'PLN' });
    const row = await cached(suit);
    expect(amountOf(row.amount)).toBe('1039.20');
    expect(row.promotion).toBe(decodePublicId('prm', promo.id));
    expect((await pricingOf(shirt)).discounted_price).toBeNull();
    const recalculated = await app.eventsOf('product.discounted_prices_recalculated');
    expect(
      recalculated.some((event) => JSON.stringify(event.data).includes(suit.variants[0]?.id ?? '')),
    ).toBe(true);
  });

  it('matches a product added to the tree later (incremental)', async () => {
    const late = await product('Late suit', suits, '999.00');
    await app.inEnvironment(() =>
      enqueueRefresh('product', [decodePublicId('prd', late.id) as string]),
    );
    await drain();
    expect((await pricingOf(late)).discounted_price?.amount).toBe('799.20');
  });

  it('clears the price when the promotion ends', async () => {
    const ended = await call('POST', `/promotion/${promo.id}/end`);
    expect(ended.status, JSON.stringify(ended.body)).toBe(200);
    await drain();
    expect(await cached(suit)).toEqual({ amount: null, promotion: null });
    expect((await pricingOf(suit)).discounted_price).toBeNull();
  });
});

describe('boundaries (AC-F13-03)', () => {
  it('switches to the promotion price at the start through the read guard, then the cache', async () => {
    const startsAt = new Date(Date.now() + 2_500);
    const scheduled = await promotion({
      type: 'catalogue',
      starts_at: startsAt.toISOString(),
      rules: [
        {
          reward_type: 'item_discount',
          reward_value_type: 'percentage',
          reward_value: 50,
          catalogue_predicate: { field: 'category', op: 'in', value: [ties] },
          channels: [{ channel_id: pl.id }],
        },
      ],
    });
    expect(scheduled.status).toBe('scheduled');
    await drain();
    expect((await pricingOf(tie)).discounted_price).toBeNull();
    const state = await app.inEnvironment(() =>
      db.execute<{ next_boundary_at: Date }>(
        sql`select next_boundary_at from discount_price_state
            where variant_id = ${decodePublicId('var', tie.variants[0]?.id ?? '')}::uuid`,
      ),
    );
    expect(new Date(state.rows[0]?.next_boundary_at ?? 0).getTime()).toBe(startsAt.getTime());

    await sleep(Math.max(0, startsAt.getTime() + 1_000 - Date.now()));
    // T + 1 s: the scheduler and the refresh job have not run; the read guard prices live.
    expect(await cached(tie)).toEqual({ amount: null, promotion: null });
    expect((await pricingOf(tie)).discounted_price?.amount).toBe('74.50');

    await promotionScheduler().tick();
    const started = ok<{ status: string }>(await call('GET', `/promotion/${scheduled.id}`));
    expect(started.status).toBe('active');
    const events = await app.eventsOf('promotion.started');
    expect(events.some((event) => JSON.stringify(event.data).includes(scheduled.id))).toBe(true);
    await drain();
    expect(amountOf((await cached(tie)).amount)).toBe('74.50');
    expect(amountOf((await cached(tie2)).amount)).toBe('64.50');
  });
});

describe('promotion.offers_for_product (AC-F13-41)', () => {
  it('returns the bundle offer with the role, the Tie group previews and an example', async () => {
    const bundle = await promotion({
      type: 'bundle',
      storefront_label: 'Suit + tie',
      rules: [
        {
          reward_type: 'item_discount',
          reward_value_type: 'percentage',
          reward_value: 10,
          channels: [{ channel_id: pl.id }],
          groups: [
            {
              label: 'Suit',
              role: 'both',
              quantity: 1,
              selector: { field: 'category', op: 'in_tree', value: [suits] },
            },
            {
              label: 'Tie',
              role: 'both',
              quantity: 1,
              selector: { field: 'category', op: 'in', value: [ties] },
            },
          ],
        },
      ],
    });
    await drain();
    const offers = ok<{
      items: {
        promotion_id: string;
        type: string;
        role_of_product: string;
        storefront_label: string | null;
        reward_summary: { value_type: string | null; value: string | null };
        groups: {
          label: string;
          quantity: number;
          is_this_product: boolean;
          product_preview: { product_id: string; price: { amount: string } | null }[];
        }[];
        example: {
          items_total: { amount: string };
          discount: { amount: string };
          total: { amount: string };
        } | null;
      }[];
    }>(await store(`/promotion-offers/${suit.id}?channel=pl`));
    const offer = offers.items.find((item) => item.promotion_id === bundle.id);
    expect(offer).toBeDefined();
    expect(offer?.type).toBe('bundle');
    expect(offer?.role_of_product).toBe('both');
    expect(offer?.storefront_label).toBe('Suit + tie');
    const tieGroup = offer?.groups.find((group) => group.label === 'Tie');
    expect(tieGroup?.is_this_product).toBe(false);
    expect(tieGroup?.product_preview.length).toBeGreaterThan(0);
    expect(tieGroup?.product_preview.length).toBeLessThanOrEqual(6);
    expect(tieGroup?.product_preview.map((entry) => entry.product_id).sort()).toEqual(
      [tie.id, tie2.id].sort(),
    );
    expect(offer?.groups.find((group) => group.label === 'Suit')?.is_this_product).toBe(true);
    const example = offer?.example;
    expect(example).not.toBeNull();
    const total = Number(example?.items_total.amount);
    const discount = Number(example?.discount.amount);
    expect(discount).toBeCloseTo(Math.round(total * 10) / 100, 2);
    expect(Number(example?.total.amount)).toBeCloseTo(total - discount, 2);

    // A product outside every group has no offer; a missing product is NOT_FOUND.
    expect(
      ok<{ items: unknown[] }>(await store(`/promotion-offers/${shirt.id}?channel=pl`)).items,
    ).toEqual([]);
    const missing = await store(`/promotion-offers/${encodePublicId('prd', newId())}?channel=pl`);
    expect(missing.status).toBe(404);
  });
});
