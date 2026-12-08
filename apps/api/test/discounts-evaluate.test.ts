import { decodePublicId } from '@commerce/contracts';
import { db, newId, schema } from '@commerce/db';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startCatalogApp, uniqueName, type CatalogApp, type Json } from './support/catalog-app.js';

/**
 * F13.5 (and F13.7): `discount.evaluate` over the API with promotions, vouchers and the catalogue
 * read from the database — best catalogue price (AC-F13-02), order promotion then voucher
 * (AC-F13-10) and determinism (AC-F13-42).
 */

let app: CatalogApp;
let admin: string;
let pl: { uuid: string; id: string };
let productType: string;
let skus = 0;

const call = (method: 'GET' | 'POST' | 'PATCH' | 'DELETE', url: string, body?: Json) =>
  app.call(admin, method, url, body);
// eslint-disable-next-line @typescript-eslint/no-unnecessary-type-parameters -- the caller names the body shape
const ok = <T>(result: { status: number; body: Json }, status = 200): T => {
  expect(result.status, JSON.stringify(result.body)).toBe(status);
  return result.body as unknown as T;
};
const minutes = (n: number) => new Date(Date.now() + n * 60_000).toISOString();

type Made = { id: string; variants: { id: string }[] };
type Applied = {
  id: string;
  source: string;
  source_id: string | null;
  amount: string;
  discount_class: string;
  reason: string;
  is_gift_reward: boolean;
  allocations: { line_id: string; amount: string }[];
};
type Result = {
  config_version: string;
  input_hash: string;
  lines: { line_id: string; catalogue_unit_price: string; total: string }[];
  applied_discounts: Applied[];
  gift_lines: { variant_id: string; quantity: number; source_id: string }[];
  discounted_subtotal: string;
  shipping_discount: Applied | null;
  voucher_code_states: { code: string; status: string; error_code: string | null }[];
  trace: { source: { id: string }; status: string; reasons: { code: string }[] }[] | null;
};

async function category(name: string): Promise<string> {
  return ok<{ id: string }>(await call('POST', '/category', { name: uniqueName(name) }), 201).id;
}

async function product(name: string, categoryId: string, price: string): Promise<Made> {
  return ok<Made>(
    await call('POST', '/product', {
      product_type: productType,
      name: uniqueName(name),
      status: 'active',
      primary_category: categoryId,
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
          sku: `EV-${String(++skus)}-${newId().slice(0, 8)}`,
          channel_listings: [{ channel: pl.id, price }],
        },
      ],
    }),
    201,
  );
}

async function promotion(body: Json): Promise<{ id: string }> {
  const made = ok<{ id: string }>(
    await call('POST', '/promotion', { name: uniqueName('Promo'), ...body }),
    201,
  );
  return ok<{ id: string }>(await call('POST', `/promotion/${made.id}/activate`));
}

async function end(id: string): Promise<void> {
  ok(await call('POST', `/promotion/${id}/end`));
}

const evaluate = async (body: Json): Promise<Result> =>
  ok<Result>(await call('POST', '/discount/evaluate', { channel: pl.id, ...body }));

const lineOf = (made: Made, n: number, quantity = 1, extra: Json = {}) => ({
  line_id: `l${String(n)}`,
  variant_id: made.variants[0]?.id,
  quantity,
  ...extra,
});

let ties: string;
let suits: string;
let tie: Made;
let suit: Made;

beforeAll(async () => {
  app = await startCatalogApp({ slug: 'discount-evaluate' });
  pl = await app.seedChannel('PL', 'PLN');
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
    'checkouts:write',
  ]);
  productType = ok<{ id: string }>(
    await call('POST', '/product-type', { name: uniqueName('Apparel'), has_variants: true }),
    201,
  ).id;
  ties = await category('Ties');
  suits = await category('Suits');
  tie = await product('Tie', ties, '149.00');
  suit = await product('Suit', suits, '1299.00');
}, 180_000);
afterAll(() => app.stop());

describe('catalogue promotions (AC-F13-02)', () => {
  it('applies only the better price and traces the other as LOST_TO_BETTER_CATALOGUE', async () => {
    const percent = await promotion({
      type: 'catalogue',
      rules: [
        {
          reward_type: 'item_discount',
          reward_value_type: 'percentage',
          reward_value: 15,
          catalogue_predicate: { field: 'category', op: 'in', value: [ties] },
          channels: [{ channel_id: pl.id }],
        },
      ],
    });
    const fixedPrice = await promotion({
      type: 'catalogue',
      rules: [
        {
          reward_type: 'item_discount',
          reward_value_type: 'fixed_price',
          catalogue_predicate: { field: 'category', op: 'in', value: [ties] },
          channels: [{ channel_id: pl.id, reward_value: '119.00' }],
        },
      ],
    });
    const result = await evaluate({ lines: [lineOf(tie, 1)], trace: true });
    expect(result.lines[0]?.catalogue_unit_price).toBe('119.00');
    const catalogue = result.applied_discounts.filter((d) => d.discount_class === 'catalogue');
    expect(catalogue).toHaveLength(1);
    expect(catalogue[0]).toMatchObject({ source_id: fixedPrice.id, amount: '30.00' });
    const loser = result.trace?.find((entry) => entry.source.id === percent.id);
    expect(loser?.status).toBe('not_applied');
    expect(loser?.reasons.map((reason) => reason.code)).toContain('LOST_TO_BETTER_CATALOGUE');
    await end(percent.id);
    await end(fixedPrice.id);
  });
});

describe('order promotion and voucher (AC-F13-10)', () => {
  it('compounds the voucher on what the order promotion left', async () => {
    const order = await promotion({
      type: 'order',
      rules: [
        {
          reward_type: 'subtotal_discount',
          reward_value_type: 'percentage',
          reward_value: 10,
          channels: [{ channel_id: pl.id }],
        },
      ],
    });
    const code = `WELCOME-${newId().slice(0, 8)}`.toUpperCase();
    await app.inEnvironment(async () => {
      const [voucher] = await db
        .insert(schema.voucher)
        .values({
          name: 'Welcome',
          type: 'entire_order',
          status: 'active',
          reward_value_type: 'percentage',
          reward_value: '5',
          combines_with_order_promotions: true,
        })
        .returning();
      const voucherId = (voucher as { id: string }).id;
      await db.insert(schema.voucherCode).values({ voucher_id: voucherId, code });
      await db
        .insert(schema.voucherChannelListing)
        .values({ voucher_id: voucherId, channel_id: pl.uuid, currency: 'PLN' });
    });
    const result = await evaluate({
      lines: [lineOf(suit, 1), lineOf(tie, 2, 2)],
      voucher_codes: [code],
    });
    // 1 597,00 → 10 % = 159,70 → 1 437,30 → 5 % = 71,87 (71,865 half up) → 1 365,43 (14,5 %).
    const promo = result.applied_discounts.find((d) => d.source_id === order.id);
    const voucher = result.applied_discounts.find((d) => d.source === 'voucher');
    expect(promo?.amount).toBe('159.70');
    expect(voucher?.amount).toBe('71.87');
    expect(result.discounted_subtotal).toBe('1365.43');
    expect(result.voucher_code_states).toEqual([
      { code, status: 'applied', error_code: null, params: {} },
    ]);
    for (const applied of [promo, voucher]) {
      const sum = (applied?.allocations ?? []).reduce((a, b) => a + Number(b.amount), 0);
      expect(sum.toFixed(2)).toBe(applied?.amount);
    }
    const unknown = await evaluate({ lines: [lineOf(tie, 1)], voucher_codes: ['NOPE-123'] });
    expect(unknown.voucher_code_states[0]).toMatchObject({
      status: 'invalid',
      error_code: 'VOUCHER_NOT_FOUND',
    });
    await end(order.id);
  });
});

describe('determinism (AC-F13-42)', () => {
  it('returns byte-identical results and the same input hash for the same input', async () => {
    const body = {
      now: '2026-12-08T10:00:00.000Z',
      lines: [lineOf(suit, 1), lineOf(tie, 3)],
    };
    const first = await call('POST', '/discount/evaluate', { channel: pl.id, ...body });
    const second = await call('POST', '/discount/evaluate', { channel: pl.id, ...body });
    expect(first.status).toBe(200);
    expect(JSON.stringify(second.body)).toBe(JSON.stringify(first.body));
    const changed = await evaluate({ ...body, lines: [lineOf(suit, 2)] });
    expect(changed.input_hash).not.toBe((first.body as unknown as Result).input_hash);
  });

  it('refuses unknown variants and needs checkouts:write', async () => {
    const bad = await call('POST', '/discount/evaluate', {
      channel: pl.id,
      lines: [{ line_id: 'x', variant_id: 'nope', quantity: 1 }],
    });
    expect(bad.status).toBe(422);
    const reader = await app.seedKey(['discounts:read']);
    const denied = await app.call(reader, 'POST', '/discount/evaluate', {
      channel: pl.id,
      lines: [lineOf(tie, 1)],
    });
    expect(denied.status).toBe(403);
    expect(decodePublicId('var', tie.variants[0]?.id ?? '')).toBeDefined();
  });
});
