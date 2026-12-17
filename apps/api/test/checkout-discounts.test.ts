import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { uniqueName, type Json } from './support/catalog-app.js';
import {
  errorCode,
  ok,
  problemCodes,
  startCheckoutApp,
  variantOf,
  type CheckoutTestApp,
  type Made,
} from './support/checkout-app.js';

/**
 * F15.5 discounts, codes and store credit: the F13 engine in pipeline steps 2–4 (an order
 * voucher), promo code entry through `discount.validate_code` (applied, inactive, rejected,
 * removed; AC-F15-04, AC-F15-05) and the store credit tender after the total (AC-F15-06).
 */

let t: CheckoutTestApp;
let tee: Made;
let mug: Made;

const unique = (base: string) => `${base}${Math.random().toString(36).slice(2, 8)}`.toUpperCase();

/** An active voucher (10 % off the order in BA) with one shared code. */
async function voucher(listing: Json = {}): Promise<{ id: string; code: string }> {
  const code = unique('V');
  const made = ok<{ id: string }>(
    await t.call('POST', '/voucher', {
      name: uniqueName('Voucher'),
      type: 'entire_order',
      reward_value_type: 'percentage',
      reward_value: '10',
      channel_listings: [{ channel_id: t.ba.id, ...listing }],
      code,
    }),
    201,
  );
  ok(await t.call('POST', `/voucher/${made.id}/activate`));
  return { id: made.id, code };
}

beforeAll(async () => {
  t = await startCheckoutApp('checkout-discounts', {}, [
    'discounts:read',
    'discounts:write',
    'discounts:publish',
    'store_credit:read',
    'store_credit:write',
    'store_credit:approve',
    'settings:write',
  ]);
  tee = await t.product('Tee', '49.00');
  mug = await t.product('Mug', '60.00');
}, 180_000);
afterAll(() => t.app.stop());

describe('promo codes (BR-F15-35, §8.7)', () => {
  it('applies an order voucher through the engine and removes it again', async () => {
    const v = await voucher();
    const checkout = await t.create({
      email: 'codes@example.com',
      lines: [{ variant_id: variantOf(tee), quantity: 2 }],
    });
    const applied = ok(
      await t.sf(`/checkout/${checkout.id}/promo-codes`, { code: ` ${v.code.toLowerCase()} ` }),
    );
    expect(applied.promo_codes).toEqual([
      { code: v.code, status: 'applied', error_code: null, discount_amount: '9.80' },
    ]);
    expect(applied.totals.order_discount).toBe('9.80');
    expect(applied.totals.total.gross).toBe('88.20');
    expect(applied.totals.amount_due).toBe('88.20');
    expect(applied.discounts).toEqual([
      expect.objectContaining({ source: 'voucher', voucher_code: v.code, amount: '9.80' }),
    ]);

    const removed = ok(await t.sf(`/checkout/${checkout.id}/promo-codes/remove`, { code: v.code }));
    expect(removed.promo_codes).toEqual([]);
    expect(removed.discounts).toEqual([]);
    expect(removed.totals.total.gross).toBe('98.00');
    const missing = await t.sf(`/checkout/${checkout.id}/promo-codes/remove`, { code: v.code });
    expect(missing.status).toBe(404);
  });

  it('rejects unknown codes and keeps a code waiting for a cart condition inactive', async () => {
    const checkout = await t.create({
      email: 'inactive@example.com',
      lines: [{ variant_id: variantOf(tee), quantity: 1 }],
    });
    const unknown = await t.sf(`/checkout/${checkout.id}/promo-codes`, { code: 'NOPE-NOPE' });
    expect(unknown.status).toBeGreaterThanOrEqual(400);
    expect(errorCode(unknown)).toBe('VOUCHER_NOT_FOUND');

    const v = await voucher({ min_spent_amount: '100.00' });
    const waiting = ok(await t.sf(`/checkout/${checkout.id}/promo-codes`, { code: v.code }));
    expect(waiting.promo_codes).toEqual([
      {
        code: v.code,
        status: 'inactive',
        error_code: 'VOUCHER_MIN_SPEND_NOT_REACHED',
        discount_amount: '0.00',
      },
    ]);
    expect(waiting.totals.total.gross).toBe('49.00');

    // §7.3 inactive → applied when the cart meets the condition.
    const grown = ok(
      await t.sf(`/checkout/${checkout.id}/lines`, {
        lines: [{ variant_id: variantOf(mug), quantity: 1 }],
      }),
    );
    expect(grown.promo_codes[0]).toMatchObject({ status: 'applied', discount_amount: '10.90' });
    expect(grown.totals.total.gross).toBe('98.10');

    // applied → inactive when it no longer does: a warning tells the shopper.
    const mugLine = grown.lines.find((line) => line.total.gross !== '49.00');
    const shrunk = ok(
      await t.sf(`/checkout/${checkout.id}/lines/delete`, { line_ids: [mugLine?.id] }),
    );
    expect(shrunk.promo_codes[0]).toMatchObject({
      status: 'inactive',
      error_code: 'VOUCHER_MIN_SPEND_NOT_REACHED',
    });
    expect(problemCodes(shrunk)).toContain('VOUCHER_INVALIDATED');

    // The channel allows one code (§5.6 `max_promo_codes`).
    const other = await voucher();
    const second = await t.sf(`/checkout/${checkout.id}/promo-codes`, { code: other.code });
    expect(errorCode(second)).toBe('VOUCHER_MAX_CODES_REACHED');
  });

  it('removes a code whose voucher was paused at the next recalculation', async () => {
    const v = await voucher();
    const checkout = await t.create({
      email: 'paused@example.com',
      lines: [{ variant_id: variantOf(tee), quantity: 1 }],
    });
    ok(await t.sf(`/checkout/${checkout.id}/promo-codes`, { code: v.code }));
    ok(await t.call('POST', `/voucher/${v.id}/pause`));
    const repriced = ok(
      await t.sf(`/checkout/${checkout.id}/lines/update`, {
        lines: [{ line_id: checkout.lines[0]?.id, quantity: 2 }],
      }),
    );
    expect(repriced.promo_codes).toEqual([]);
    expect(repriced.discounts).toEqual([]);
    expect(repriced.problems).toContainEqual(
      expect.objectContaining({ code: 'VOUCHER_INVALIDATED', severity: 'warning' }),
    );
  });
});

describe('store credit (BR-F15-37, §8.7)', () => {
  it('pays part of the total with the shopper’s store credit', async () => {
    const me = await t.shopper();
    ok(
      await t.call('POST', '/store-credit/credit', {
        customer_id: me.id,
        currency: 'BAM',
        amount: '20.00',
        reason_code: 'service_recovery',
      }),
    );
    const checkout = await t.create(
      { lines: [{ variant_id: variantOf(tee), quantity: 1 }] },
      me.token,
    );
    const guest = await t.sf(`/checkout/${checkout.id}/store-credit`, { use: true });
    expect(guest.status).toBe(401);

    const used = ok(
      await t.sf(`/checkout/${checkout.id}/store-credit`, { use: true }, { token: me.token }),
    );
    expect(used.store_credit).toEqual({
      requested: true,
      requested_amount: null,
      applied: '20.00',
    });
    expect(used.totals.total.gross).toBe('49.00');
    expect(used.totals.amount_due).toBe('29.00');

    const capped = ok(
      await t.sf(
        `/checkout/${checkout.id}/store-credit`,
        { use: true, amount: '5' },
        { token: me.token },
      ),
    );
    expect(capped.totals.store_credit_applied).toBe('5.00');
    expect(capped.totals.amount_due).toBe('44.00');

    const off = ok(
      await t.sf(`/checkout/${checkout.id}/store-credit`, { use: false }, { token: me.token }),
    );
    expect(off.totals.amount_due).toBe('49.00');

    await t.settings({ allow_store_credit: false });
    const refused = await t.sf(
      `/checkout/${checkout.id}/store-credit`,
      { use: true },
      { token: me.token },
    );
    expect(errorCode(refused)).toBe('STORE_CREDIT_UNAVAILABLE');
    await t.settings({ allow_store_credit: true });
  });
});
