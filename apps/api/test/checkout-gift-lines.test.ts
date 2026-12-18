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

    // The shopper picks the other gift of the rule; a variant that is no gift is refused.
    const chosen = ok<Body>(
      await t.sf(`/checkout/${checkout.id}/gifts/select`, {
        promotion_rule_id: promo.ruleId,
        variant_id: variantOf(cap),
      }),
    );
    expect(giftsOf(chosen).map((line) => line.variant?.id)).toEqual([variantOf(cap)]);
    expect(chosen.totals.subtotal.gross).toBe('98.00');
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
