import { db, sql } from '@commerce/db';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { uniqueName, type Json } from './support/catalog-app.js';
import {
  errorCode,
  ok,
  startCheckoutApp,
  variantOf,
  type CheckoutBody,
  type CheckoutTestApp,
  type Made,
} from './support/checkout-app.js';

/**
 * BR-F15-05 gift lines: the pipeline adds and removes `is_gift` lines from F13 `gift_lines`
 * (order promotion gifts and `free_gift` vouchers), the gift reward prices them at 0, and the
 * shopper can decline, restore and choose (`checkout.gift_decline/restore/select`).
 * Also open-amount gift cards (F13 §28): the line costs `metadata.gift_card.amount`, checked
 * against the listing bounds and the store's `gift_card_open_amount_limits`.
 */

type GiftLine = {
  id: string;
  line_kind: string;
  quantity: number;
  is_gift: boolean;
  gift_promotion_rule_id: string | null;
  variant: { id: string } | null;
  total: { gross: string };
};
type Body = Omit<CheckoutBody, 'lines'> & {
  lines: GiftLine[];
  totals: CheckoutBody['totals'] & { subtotal: { gross: string } };
};

let t: CheckoutTestApp;
let tee: Made;
let socks: Made;
let cap: Made;
let fixedCard: Made;
let openCard: Made;

const unique = (base: string) => `${base}${Math.random().toString(36).slice(2, 8)}`.toUpperCase();
const giftsOf = (body: Body) => body.lines.filter((line) => line.is_gift);

async function giftPromotion(rule: Json): Promise<{ id: string; ruleId: string }> {
  const made = ok<{ id: string }>(
    await t.call('POST', '/promotion', {
      name: uniqueName('Gift'),
      type: 'order',
      rules: [
        {
          reward_type: 'gift',
          gift_quantity: 1,
          order_predicate: {
            field: 'subtotal',
            op: 'gte',
            value: { by_currency: { BAM: '90.00' } },
          },
          channels: [{ channel_id: t.ba.id }],
          ...rule,
        },
      ],
    }),
    201,
  );
  const active = ok<{ id: string; rules: { id: string }[] }>(
    await t.call('POST', `/promotion/${made.id}/activate`),
  );
  return { id: active.id, ruleId: active.rules[0]?.id as string };
}

beforeAll(async () => {
  t = await startCheckoutApp('checkout-gift-lines', {}, [
    'discounts:read',
    'discounts:write',
    'discounts:publish',
  ]);
  tee = await t.product('Tee', '49.00');
  socks = await t.product('Socks', '9.00');
  cap = await t.product('Cap', '15.00');
  const giftType = ok<{ id: string }>(
    await t.call('POST', '/product-type', {
      name: uniqueName('Gift card'),
      has_variants: false,
      kind: 'gift_card',
    }),
    201,
  ).id;
  fixedCard = await t.product('Poklon kartica 50', '50.00', { product_type: giftType });
  openCard = await t.product('Poklon kartica', '20.00', {
    product_type: giftType,
    variants: [
      {
        sku: `GC-OPEN-${unique('')}`,
        is_open_amount: true,
        channel_listings: [
          { channel: t.ba.id, price: '20.00', open_amount_min: '20.00', open_amount_max: '500.00' },
        ],
      },
    ],
  });
  // The store limit is tighter than the listing above (max 300.00), looser below (min 10.00).
  ok(await t.call('GET', '/discount-settings'));
  await t.app.inEnvironment(() =>
    db.execute(sql`update discount_settings set gift_card_open_amount_limits =
      '{"BAM": {"min": "10.00", "max": "300.00"}}'::jsonb`),
  );
}, 180_000);
afterAll(() => t.app.stop());

describe('gift lines (BR-F15-05)', () => {
  it('adds a free gift line once the cart qualifies and removes it when it no longer does', async () => {
    const promo = await giftPromotion({
      gift_variant_ids: [variantOf(socks), variantOf(cap)],
      gift_selection: 'customer_choice',
    });
    const checkout = await t.create({
      email: 'gift@example.com',
      lines: [{ variant_id: variantOf(tee), quantity: 1 }],
    });
    expect(giftsOf(checkout as unknown as Body)).toEqual([]);

    const tee1 = checkout.lines[0]?.id as string;
    const two = ok<Body>(
      await t.sf(`/checkout/${checkout.id}/lines/update`, {
        lines: [{ line_id: tee1, quantity: 2 }],
      }),
    );
    const [gift] = giftsOf(two);
    expect(gift).toMatchObject({
      line_kind: 'gift',
      quantity: 1,
      gift_promotion_rule_id: promo.ruleId,
      variant: { id: variantOf(socks) },
      total: { gross: '0.00' },
    });
    expect(two.totals.subtotal.gross).toBe('98.00');
    expect(two.discounts).toEqual(
      expect.arrayContaining([expect.objectContaining({ source: 'promotion', amount: '9.00' })]),
    );

    // What the page needs to offer the choice (F30.6).
    type Options = {
      gifts: { promotion_rule_id: string; selected_variant_id: string; options: Json[] }[];
      message: { enabled: boolean; max_length: number };
    };
    const optionsOf = async () => ok<Options>(await t.sf(`/checkout/${checkout.id}/gift-options`));
    const offered = await optionsOf();
    expect(offered.gifts).toHaveLength(1);
    expect(offered.gifts[0]).toMatchObject({
      promotion_rule_id: promo.ruleId,
      selected_variant_id: variantOf(socks),
      options: [{ variant_id: variantOf(socks) }, { variant_id: variantOf(cap) }],
    });
    expect(offered.gifts[0]?.options[0]?.['product_name']).toMatch(/Socks/);
    expect(offered.message).toEqual({ enabled: false, max_length: 500 });

    // The shopper picks the other gift of the rule; a variant that is no gift is refused.
    const chosen = ok<Body>(
      await t.sf(`/checkout/${checkout.id}/gifts/select`, {
        promotion_rule_id: promo.ruleId,
        variant_id: variantOf(cap),
      }),
    );
    expect(giftsOf(chosen).map((line) => line.variant?.id)).toEqual([variantOf(cap)]);
    expect(chosen.totals.subtotal.gross).toBe('98.00');
    expect((await optionsOf()).gifts[0]?.selected_variant_id).toBe(variantOf(cap));
    const wrong = await t.sf(`/checkout/${checkout.id}/gifts/select`, {
      promotion_rule_id: promo.ruleId,
      variant_id: variantOf(tee),
    });
    expect(errorCode(wrong)).toBe('GIFT_NOT_SELECTABLE');

    // Declined, the gift stays out; restored, it comes back.
    const declined = ok<Body>(
      await t.sf(`/checkout/${checkout.id}/gifts/decline`, { promotion_rule_id: promo.ruleId }),
    );
    expect(giftsOf(declined)).toEqual([]);
    expect((await optionsOf()).gifts).toEqual([]);
    const restored = ok<Body>(
      await t.sf(`/checkout/${checkout.id}/gifts/restore`, { promotion_rule_id: promo.ruleId }),
    );
    expect(giftsOf(restored)).toHaveLength(1);

    // Deleting the gift line declines it too (BR-F15-05).
    const giftLine = giftsOf(restored)[0]?.id as string;
    const deleted = ok<Body>(
      await t.sf(`/checkout/${checkout.id}/lines/delete`, { line_ids: [giftLine] }),
    );
    expect(giftsOf(deleted)).toEqual([]);
    ok(await t.sf(`/checkout/${checkout.id}/gifts/restore`, { promotion_rule_id: promo.ruleId }));

    // Back under the threshold the gift line goes.
    const one = ok<Body>(
      await t.sf(`/checkout/${checkout.id}/lines/update`, {
        lines: [{ line_id: tee1, quantity: 1 }],
      }),
    );
    expect(giftsOf(one)).toEqual([]);
    ok(await t.call('POST', `/promotion/${promo.id}/end`));
  });

  it('gives the gift of a free_gift voucher as a line that only the code removes', async () => {
    const code = unique('GIFT');
    const made = ok<{ id: string }>(
      await t.call('POST', '/voucher', {
        name: uniqueName('Free socks'),
        type: 'free_gift',
        gift_variant_ids: [variantOf(socks)],
        gift_quantity: 1,
        channel_listings: [{ channel_id: t.ba.id }],
        code,
      }),
      201,
    );
    ok(await t.call('POST', `/voucher/${made.id}/activate`));
    const checkout = await t.create({
      email: 'voucher-gift@example.com',
      lines: [{ variant_id: variantOf(tee), quantity: 1 }],
    });
    const withCode = ok<Body>(await t.sf(`/checkout/${checkout.id}/promo-codes`, { code }));
    const [gift] = giftsOf(withCode);
    expect(gift).toMatchObject({
      gift_promotion_rule_id: null,
      variant: { id: variantOf(socks) },
      total: { gross: '0.00' },
    });
    const refused = await t.sf(`/checkout/${checkout.id}/lines/delete`, {
      line_ids: [gift?.id],
    });
    expect(errorCode(refused)).toBe('LINE_NOT_EDITABLE');
    const removed = ok<Body>(await t.sf(`/checkout/${checkout.id}/promo-codes/remove`, { code }));
    expect(giftsOf(removed)).toEqual([]);
  });
});

type CardLine = { id: string; quantity: number; total: { gross: string }; metadata: Json };
const fieldError = (result: { body: Json }) =>
  (result.body['errors'] as { field?: string; details?: Json }[] | undefined)?.[0];
const cardLine = (made: Made, amount?: string, quantity = 1) => ({
  variant_id: variantOf(made),
  quantity,
  metadata: { gift_card: { ...(amount === undefined ? {} : { amount }), sender_name: 'Jan' } },
});

describe('open-amount gift cards (F13 §28)', () => {
  it('shows the storefront the bounds of an open-amount variant (F07 §9.5)', async () => {
    type Variant = { open_amount: { min: string; max: string; currency: string } | null };
    const variantsOf = async (made: Made) =>
      ok<{ variants: Variant[] }>(await t.sf(`/product/${made.id}?channel=${t.ba.id}`)).variants;
    expect((await variantsOf(openCard)).map((variant) => variant.open_amount)).toEqual([
      { min: '20.00', max: '500.00', currency: 'BAM' },
    ]);
    expect((await variantsOf(fixedCard)).map((variant) => variant.open_amount)).toEqual([null]);
  });

  it('prices the line at the amount the shopper entered, one line per amount', async () => {
    const checkout = await t.create({
      email: 'open-amount@example.com',
      lines: [
        { variant_id: variantOf(tee), quantity: 1 },
        cardLine(openCard, '150.00', 2),
        cardLine(fixedCard),
      ],
    });
    const lines = checkout.lines as unknown as CardLine[];
    expect(lines.map((line) => line.total.gross)).toEqual(['49.00', '300.00', '50.00']);
    expect(checkout.totals.subtotal.gross).toBe('399.00');

    // Another amount is another line; the same amount adds to its line.
    const added = ok(
      await t.sf(`/checkout/${checkout.id}/lines`, {
        lines: [cardLine(openCard, '75.50'), cardLine(openCard, '150.00')],
      }),
    );
    const totals = (added.lines as unknown as CardLine[]).map((line) => [
      line.quantity,
      line.total.gross,
    ]);
    expect(totals).toEqual([
      [1, '49.00'],
      [3, '450.00'],
      [1, '50.00'],
      [1, '75.50'],
    ]);
    expect(added.totals.subtotal.gross).toBe('624.50');

    // A new amount through lines_update re-prices the line.
    const open = (added.lines as unknown as CardLine[])[3]?.id as string;
    const updated = ok(
      await t.sf(`/checkout/${checkout.id}/lines/update`, {
        lines: [{ line_id: open, metadata: cardLine(openCard, '20.00').metadata }],
      }),
    );
    expect((updated.lines as unknown as CardLine[])[3]?.total.gross).toBe('20.00');
    expect(updated.totals.subtotal.gross).toBe('569.00');
    const refused = await t.sf(`/checkout/${checkout.id}/lines/update`, {
      lines: [{ line_id: open, metadata: { gift_card: { sender_name: 'Jan' } } }],
    });
    expect(errorCode(refused)).toBe('INVALID');
    expect(fieldError(refused)?.details).toEqual({ reason: 'required' });
  });

  it('refuses a missing, malformed or out-of-range amount, and an amount on a fixed card', async () => {
    const refusal = async (line: Json) => {
      const result = await t.sf('/checkout', { channel: t.ba.id, lines: [line] });
      expect(errorCode(result)).toBe('INVALID');
      return fieldError(result);
    };
    expect(await refusal({ variant_id: variantOf(openCard), quantity: 1 })).toMatchObject({
      field: 'lines.0.metadata.gift_card.amount',
      details: { reason: 'required' },
    });
    expect(await refusal(cardLine(openCard))).toMatchObject({ details: { reason: 'required' } });
    expect(await refusal(cardLine(openCard, 'abc'))).toMatchObject({
      details: { reason: 'invalid_amount' },
    });
    expect(await refusal(cardLine(openCard, '0'))).toMatchObject({
      details: { reason: 'invalid_amount' },
    });
    expect(await refusal(cardLine(openCard, '25.555'))).toMatchObject({
      details: { reason: 'too_many_decimals' },
    });
    expect(await refusal(cardLine(openCard, '19.99'))).toMatchObject({
      field: 'lines.0.metadata.gift_card.amount',
      details: { reason: 'below_minimum', min: '20.00', max: '300.00', currency: 'BAM' },
    });
    expect(await refusal(cardLine(openCard, '300.01'))).toMatchObject({
      details: { reason: 'above_maximum', max: '300.00' },
    });
    expect(await refusal(cardLine(fixedCard, '50.00'))).toMatchObject({
      field: 'lines.0.metadata.gift_card.amount',
      details: { reason: 'not_open_amount' },
    });
    // The bounds themselves are accepted.
    const edges = await t.create({
      lines: [cardLine(openCard, '20.00'), cardLine(openCard, '300.00')],
    });
    expect(edges.totals.subtotal.gross).toBe('320.00');
  });
});
