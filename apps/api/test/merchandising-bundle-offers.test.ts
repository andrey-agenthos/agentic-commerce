import {
  decodePublicId,
  mcpToolName,
  merchandisingCreateBundleOfferFromRelations,
} from '@commerce/contracts';
import { db, eq, newId, runInScope, schema } from '@commerce/db';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { generateToken } from '../src/api-keys/token.js';
import { catalogueCache } from '../src/discounts/catalogue-cache.js';
import { resolveDiscountDependencies } from '../src/discounts/ports.js';
import { startCatalogApp, uniqueName, type CatalogApp, type Json } from './support/catalog-app.js';

/**
 * F11.15 bundle offers UX: the `pdp_bundle_offer` cards priced by the F13 engine (AC-F11-15),
 * `item.bundle_offer` on other product placements, and the "Create bundle offer from relations"
 * wizard operations — partners, preview and the F13 promotion it creates (AC-F11-16).
 */

let app: CatalogApp;
let admin: string;
let pk: string;
let pl: { uuid: string; id: string };
let suits: string;
let ties: string;
type Product = { id: string; variants: { id: string }[] };
let suit: Product;
let tie: Product;
let shirt: Product;
const cache = catalogueCache(resolveDiscountDependencies());

const post = (url: string, body: Json = {}) => app.call(admin, 'POST', url, body);
const store = (url: string) => app.call(pk, 'GET', url, undefined, 'storefront');
// eslint-disable-next-line @typescript-eslint/no-unnecessary-type-parameters -- the caller names the body shape
const ok = <T>(result: { status: number; body: Json }, status = 200): T => {
  expect(result.status, JSON.stringify(result.body)).toBe(status);
  return result.body as unknown as T;
};
const drain = () => app.inEnvironment(() => cache.drainEnvironment(app.env.id));
const raw = (id: string) => decodePublicId('prd', id) as string;

type Money = { amount: string; currency: string };
type Offer = {
  promotion_id: string;
  type: string;
  label: string | null;
  items: {
    product_id: string;
    variant_id: string;
    quantity: number;
    role: string;
    unit_price: Money;
    discounted_unit_price: Money;
  }[];
  items_total: Money;
  discount: Money;
  total: Money;
  savings_percent: number;
};
type Card = Offer & {
  kind: string;
  partner_items: { product: { id: string }; variant_id: string; group_label: string }[];
};
type Recommendations = {
  items: { product: { id: string }; bundle_offer?: Offer }[];
  bundle_offers: Card[];
  empty_reason: string | null;
};

const recommend = (placement: string, context: Json) =>
  store(
    `/recommendations?placement=${placement}&channel=${pl.id}&context=${encodeURIComponent(JSON.stringify(context))}`,
  );

async function edge(source: Product, target: Product, values: Json = {}) {
  await app.inEnvironment(() =>
    db.insert(schema.productRelation).values({
      id: newId(),
      environment_id: app.env.id,
      source_product_id: raw(source.id),
      target_product_id: raw(target.id),
      relation_type: 'complementary',
      origin: 'manual',
      origin_detail: 'manual',
      status: 'active',
      score: '0.8',
      ...(values as object),
    }),
  );
}

beforeAll(async () => {
  app = await startCatalogApp({ slug: 'merch-bundle-offers' });
  pl = await app.seedChannel('PL', 'PLN');
  await app.inEnvironment(() =>
    db.update(schema.channel).set({ status: 'active' }).where(eq(schema.channel.id, pl.uuid)),
  );
  admin = await app.seedKey([
    'merchandising:read',
    'merchandising:write',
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
    'channels:read',
    'channels:write',
    'warehouses:read',
    'warehouses:write',
    'inventory:read',
    'inventory:adjust',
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
  const type = ok<{ id: string }>(
    await post('/product-type', { name: uniqueName('Wear'), has_variants: false }),
    201,
  ).id;
  const category = async (name: string) =>
    ok<{ id: string }>(await post('/category', { name: uniqueName(name) }), 201).id;
  suits = await category('Suits');
  ties = await category('Ties');
  const shirts = await category('Shirts');
  const warehouse = ok<{ id: string }>(
    await post('/warehouse', {
      name: uniqueName('Main'),
      address: {
        street_address_1: 'ul. Prosta 1',
        city: 'Warszawa',
        postal_code: '00-950',
        country: 'PL',
      },
    }),
    201,
  );
  ok(await post('/channel-warehouse/assign', { channel_id: pl.id, warehouse_ids: [warehouse.id] }));
  const make = async (name: string, categoryId: string, price: string) => {
    const product = ok<Product>(
      await post('/product', {
        product_type: type,
        name: uniqueName(name),
        status: 'active',
        primary_category: categoryId,
        channel_listings: [
          {
            channel: pl.id,
            is_published: true,
            published_at: new Date(Date.now() - 300_000).toISOString(),
            available_for_purchase_at: new Date(Date.now() - 60_000).toISOString(),
          },
        ],
        variants: [
          {
            sku: `BO-${newId().slice(-12)}`,
            channel_listings: [{ channel: pl.id, price }],
          },
        ],
      }),
      201,
    );
    ok(
      await post('/inventory/adjust', {
        items: [
          {
            variant_id: product.variants[0]?.id,
            warehouse_id: warehouse.id,
            set_quantity: 5,
            reason_code: 'count_correction',
          },
        ],
      }),
    );
    return product;
  };
  suit = await make('Suit', suits, '1299.00');
  tie = await make('Tie', ties, '149.00');
  shirt = await make('Shirt', shirts, '199.00');
  await edge(suit, tie);
  await edge(suit, shirt, { score: '0.5' });
}, 300_000);

afterAll(() => app.stop());

describe('pdp_bundle_offer (AC-F11-15)', () => {
  it('answers the live bundle offer with a partner and the price checkout gives', async () => {
    const made = ok<{ id: string }>(
      await post('/promotion', {
        name: uniqueName('Suit + Tie'),
        type: 'bundle',
        storefront_label: 'Buy together and save 5 %',
        rules: [
          {
            reward_type: 'item_discount',
            reward_value_type: 'percentage',
            reward_value: 5,
            channels: [{ channel_id: pl.id }],
            groups: [
              {
                label: 'Suit',
                role: 'both',
                selector: { field: 'category', op: 'in_tree', value: [suits] },
              },
              {
                label: 'Tie',
                role: 'both',
                selector: { field: 'category', op: 'in', value: [ties] },
              },
            ],
          },
        ],
      }),
      201,
    );
    ok(await post(`/promotion/${made.id}/activate`));
    await drain();

    const answer = ok<Recommendations>(
      await recommend('pdp_bundle_offer', { product_id: suit.id }),
    );
    expect(answer.bundle_offers).toHaveLength(1);
    const card = answer.bundle_offers[0] as Card;
    expect(card).toMatchObject({
      kind: 'bundle_offer',
      promotion_id: made.id,
      type: 'bundle',
      label: 'Buy together and save 5 %',
      items_total: { amount: '1448.00', currency: 'PLN' },
      discount: { amount: '72.40', currency: 'PLN' },
      total: { amount: '1375.60', currency: 'PLN' },
      savings_percent: 5,
    });
    expect(card.items.map((item) => [item.product_id, item.role])).toEqual([
      [suit.id, 'anchor'],
      [tie.id, 'partner'],
    ]);
    expect(card.items[0]?.discounted_unit_price.amount).toBe('1234.05');
    expect(card.items[1]?.discounted_unit_price.amount).toBe('141.55');
    expect(card.partner_items.map((item) => item.product.id)).toEqual([tie.id]);
    expect(card.partner_items[0]?.variant_id).toBe(tie.variants[0]?.id);
    expect(card.partner_items[0]?.group_label).toBe('Tie');

    // The card's price is the one F13 shows for the offer (`offers_for_product.example`).
    const offers = ok<{
      items: { promotion_id: string; example: { discount: Money; total: Money } | null }[];
    }>(await store(`/promotion-offers/${suit.id}?channel=${pl.id}`));
    const example = offers.items.find((item) => item.promotion_id === made.id)?.example;
    expect(example?.discount.amount).toBe(card.discount.amount);
    expect(example?.total.amount).toBe(card.total.amount);

    // Another product placement marks the item that completes the offer with the anchor.
    const look = ok<Recommendations>(
      await recommend('pdp_complete_the_look', { product_id: suit.id }),
    );
    const withOffer = look.items.find((item) => item.product.id === tie.id);
    expect(withOffer?.bundle_offer).toMatchObject({
      promotion_id: made.id,
      total: { amount: '1375.60' },
    });
    expect(look.items.find((item) => item.product.id === shirt.id)?.bundle_offer).toBeUndefined();

    // A product in no offer gets no card.
    const other = ok<Recommendations>(
      await recommend('pdp_bundle_offer', { product_id: shirt.id }),
    );
    expect(other.bundle_offers).toEqual([]);
  });
});

describe('pdp_bundle_offer pricing in checkout', () => {
  // AC-F11-15 "adding both to cart yields the same discount in checkout": the card is priced by
  // the F13 engine (line offers, F13.6) on the "Add all" lines, and F15 prices the cart with it.
  it('adding the card items to the cart yields the card discount', async () => {
    const answer = ok<Recommendations>(
      await recommend('pdp_bundle_offer', { product_id: suit.id }),
    );
    const card = answer.bundle_offers[0] as Card;
    expect(card.discount.amount).toBe('72.40');
    const checkout = ok<{
      discounts: { source: string; scope: string; amount: string }[];
      totals: { discount_total: string; total: { gross: string } };
    }>(
      await app.call(
        pk,
        'POST',
        '/checkout',
        {
          channel: pl.id,
          lines: card.items.map((item) => ({
            variant_id: item.variant_id,
            quantity: item.quantity,
          })),
        },
        'storefront',
      ),
      201,
    );
    const bundle = checkout.discounts.filter((entry) => entry.source === 'bundle_offer');
    expect(bundle.map((entry) => entry.scope)).toEqual(['line', 'line']);
    expect(bundle.reduce((acc, entry) => acc + Math.round(Number(entry.amount) * 100), 0)).toBe(
      7240,
    );
    expect(checkout.totals.discount_total).toBe(card.discount.amount);
    expect(checkout.totals.total.gross).toBe(card.total.amount);
  });
});

describe('bundle offer wizard (§8.10.7, AC-F11-16)', () => {
  type Partners = {
    anchor_product_count: number;
    groups: {
      category_id: string | null;
      relation_count: number;
      products: { product_id: string; relation_ids: string[]; score: number }[];
    }[];
  };

  it('lists partners from the relations grouped by target category', async () => {
    const byProduct = ok<Partners>(
      await post('/merchandising/bundle-offer/partners', {
        anchor: { kind: 'product', product_id: suit.id },
      }),
    );
    expect(byProduct.anchor_product_count).toBe(1);
    expect(byProduct.groups.map((group) => group.category_id)).toContain(ties);
    const tieGroup = byProduct.groups.find((group) => group.category_id === ties);
    expect(tieGroup?.products.map((product) => product.product_id)).toEqual([tie.id]);
    expect(tieGroup?.products[0]?.score).toBe(0.8);

    const byCategory = ok<Partners>(
      await post('/merchandising/bundle-offer/partners', {
        anchor: { kind: 'category', category_id: suits },
      }),
    );
    expect(byCategory.anchor_product_count).toBe(1);
    expect(byCategory.groups).toHaveLength(2);
  });

  it('previews the reward on the top combinations', async () => {
    type Preview = {
      currency: string;
      combinations: {
        items: { product_id: string; role: string }[];
        items_total: Money | null;
        discount: Money | null;
        total: Money | null;
        warnings: string[];
      }[];
    };
    const preview = ok<Preview>(
      await post('/merchandising/bundle-offer/preview', {
        anchor: { kind: 'product', product_id: suit.id },
        groups: [{ category_id: ties }],
        reward: { kind: 'percent_all', percent: 5 },
        channel_id: pl.id,
      }),
    );
    expect(preview.currency).toBe('PLN');
    expect(preview.combinations[0]).toMatchObject({
      items: [
        { product_id: suit.id, role: 'anchor' },
        { product_id: tie.id, role: 'partner' },
      ],
      items_total: { amount: '1448.00' },
      discount: { amount: '72.40' },
      total: { amount: '1375.60' },
      warnings: [],
    });
    const partnerOnly = ok<Preview>(
      await post('/merchandising/bundle-offer/preview', {
        anchor: { kind: 'product', product_id: suit.id },
        groups: [{ product_ids: [tie.id] }],
        reward: { kind: 'percent_partner', percent: 20 },
        channel_id: pl.id,
      }),
    );
    expect(partnerOnly.combinations[0]?.discount?.amount).toBe('29.80');
    const tooHigh = ok<Preview>(
      await post('/merchandising/bundle-offer/preview', {
        anchor: { kind: 'product', product_id: suit.id },
        groups: [{ product_ids: [tie.id] }],
        reward: { kind: 'fixed_price', prices: [{ channel_id: pl.id, amount: '1500.00' }] },
        channel_id: pl.id,
      }),
    );
    expect(tooHigh.combinations[0]?.warnings).toEqual(['no_discount']);
  });

  it('creates an F13 bundle promotion from the relations (AC-F11-16)', async () => {
    type Created = {
      promotion: {
        id: string;
        type: string;
        status: string;
        template_key: string | null;
        combines_with_catalogue: boolean;
        storefront_label: string | null;
        metadata: {
          created_from?: { module: string; relation_ids: string[]; placements: string[] };
        };
        rules: {
          reward_value: number | null;
          reward_value_type: string | null;
          groups: { label: string; role: string; quantity: number; selector: Json }[];
        }[];
      };
      relation_ids: string[];
    };
    const created = ok<Created>(
      await post('/merchandising/bundle-offer', {
        name: uniqueName('Suits and ties'),
        anchor: { kind: 'category', category_id: suits },
        anchor_label: 'Suit',
        groups: [{ category_id: ties, label: 'Tie' }],
        reward: { kind: 'percent_all', percent: 5 },
        channel_ids: [pl.id],
        storefront_label: 'Buy together and save 5 %',
      }),
    );
    const promotion = created.promotion;
    expect(promotion.type).toBe('bundle');
    expect(promotion.status).toBe('draft');
    expect(promotion.template_key).toBe('bundle_percent');
    expect(promotion.combines_with_catalogue).toBe(false);
    expect(promotion.metadata.created_from?.module).toBe('F11');
    expect(promotion.metadata.created_from?.placements).toEqual(['pdp_bundle_offer', 'cart_fbt']);
    const rule = promotion.rules[0];
    expect(rule?.reward_value_type).toBe('percentage');
    expect(rule?.reward_value).toBe(5);
    expect(rule?.groups.map((group) => [group.label, group.role, group.quantity])).toEqual([
      ['Suit', 'both', 1],
      ['Tie', 'both', 1],
    ]);
    expect(rule?.groups[0]?.selector).toEqual({
      field: 'category',
      op: 'in_tree',
      value: [suits],
    });
    expect(created.relation_ids).toHaveLength(1);
    expect(promotion.metadata.created_from?.relation_ids).toEqual(created.relation_ids);

    // Fixed price, partner labels from the product names, activated.
    const fixed = ok<Created>(
      await post('/merchandising/bundle-offer', {
        name: uniqueName('Suit with tie'),
        anchor: { kind: 'product', product_id: suit.id },
        groups: [{ product_ids: [tie.id] }],
        reward: { kind: 'fixed_price', prices: [{ channel_id: pl.id, amount: '1349.00' }] },
        activate: true,
      }),
    );
    expect(fixed.promotion.status).toBe('active');
    expect(fixed.promotion.template_key).toBe('bundle_fixed_price');
    expect(fixed.promotion.rules[0]?.groups.map((group) => group.label)).toEqual([
      expect.stringContaining('Suit'),
      expect.stringContaining('Tie'),
    ]);

    // A category partner needs a label; an unknown anchor is NOT_FOUND.
    const unlabeled = await post('/merchandising/bundle-offer', {
      name: uniqueName('No label'),
      anchor: { kind: 'category', category_id: suits },
      groups: [{ category_id: ties }],
      reward: { kind: 'percent_all', percent: 5 },
    });
    expect(unlabeled.status).toBe(422);
    const missing = await post('/merchandising/bundle-offer', {
      name: uniqueName('Missing'),
      anchor: { kind: 'product', product_id: `prd_${'x'.repeat(22)}` },
      groups: [{ product_ids: [tie.id] }],
      reward: { kind: 'percent_all', percent: 5 },
    });
    expect(missing.status).toBe(404);
  });

  it('needs discounts:write besides merchandising:write and is the MCP composite', async () => {
    const merchOnly = await app.seedKey(['merchandising:read', 'merchandising:write']);
    const denied = await app.call(merchOnly, 'POST', '/merchandising/bundle-offer', {
      name: uniqueName('Denied'),
      anchor: { kind: 'product', product_id: suit.id },
      groups: [{ product_ids: [tie.id] }],
      reward: { kind: 'percent_all', percent: 5 },
    });
    expect(denied.status).toBe(403);
    expect(mcpToolName(merchandisingCreateBundleOfferFromRelations.name)).toBe(
      'merchandising_create_bundle_offer_from_relations',
    );
    expect(merchandisingCreateBundleOfferFromRelations.mcp.exclude).toBe(false);
  });
});
