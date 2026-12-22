/* eslint-disable @typescript-eslint/no-non-null-assertion -- test fixtures read rows they just created */
import { db, schema, sql } from '@commerce/db';
import { DEVELOPMENT_RECOVERY_KEY, signRecoveryToken } from '../src/checkout/recovery.js';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { uniqueName } from './support/catalog-app.js';
import {
  ok,
  raw,
  startCheckoutApp,
  variantOf,
  type CheckoutBody,
  type CheckoutTestApp,
  type Made,
} from './support/checkout-app.js';

/**
 * F15 §8.11 and 03 C-02: the code of a cart recovery link (F19 BR-F19-170, part of AC-F19-97).
 */

type Recovered = {
  checkout: CheckoutBody;
  voucher: { code: string; status: string; error_code: string | null } | null;
};

let t: CheckoutTestApp;
let tee: Made;
let voucher: string;

const recover = async (checkoutId: string, voucher_code?: string): Promise<Recovered> => {
  const [row] = await t.app.inEnvironment(() =>
    db
      .select()
      .from(schema.checkout)
      .where(sql`${schema.checkout.id} = ${raw('chk', checkoutId)}`),
  );
  let nonce = row!.recovery_token;
  if (!nonce) {
    nonce = `n-${String(Date.now())}`;
    await t.app.inEnvironment(() =>
      db
        .update(schema.checkout)
        .set({ recovery_token: nonce })
        .where(sql`${schema.checkout.id} = ${row!.id}`),
    );
  }
  const token = signRecoveryToken(DEVELOPMENT_RECOVERY_KEY, t.app.env.id, {
    c: row!.id,
    n: nonce,
    src: 'email',
    iat: Math.floor(Date.now() / 1000),
    exp: Math.floor(Date.now() / 1000) + 3600,
  });
  return ok<Recovered>(await t.sf('/checkout/recover', { token, voucher_code }));
};

async function personalCode(body: { customer_id?: string; email?: string }): Promise<string> {
  return ok<{ code: string }>(await t.call('POST', `/voucher/${voucher}/issue-personal-code`, body))
    .code;
}

const cart = (body: { email?: string } = {}, token?: string) =>
  t.create({ ...body, lines: [{ variant_id: variantOf(tee), quantity: 1 }] }, token);

beforeAll(async () => {
  t = await startCheckoutApp('recovery-code', {}, [
    'checkouts:configure',
    'discounts:read',
    'discounts:write',
    'discounts:publish',
    'discounts:issue_codes',
  ]);
  tee = await t.product('Tee', '49.00');
  voucher = ok<{ id: string }>(
    await t.call('POST', '/voucher', {
      name: uniqueName('Cart'),
      type: 'entire_order',
      reward_value_type: 'percentage',
      reward_value: '10',
      channel_listings: [{ channel_id: t.ba.id }],
      personal_code_settings: { prefix: 'CART-', length: 10, max_codes_per_customer: 10 },
      activate: true,
    }),
    201,
  ).id;
}, 240_000);

afterAll(async () => {
  await t.app.stop();
});

describe('a code in the recovery link', () => {
  it('applies to the cart of the shopper who left it', async () => {
    const email = 'guest.code@example.com';
    const checkout = await cart({ email });
    const code = await personalCode({ email });
    const restored = await recover(checkout.id, code.toLowerCase());
    expect(restored.voucher).toEqual({ code, status: 'applied', error_code: null });
    expect(restored.checkout.promo_codes.map((promo) => promo.code)).toEqual([code]);
    // Opening the link again changes nothing.
    const again = await recover(checkout.id, code);
    expect(again.voucher?.status).toBe('applied');
    expect(again.checkout.promo_codes).toHaveLength(1);
  });

  it('never blocks the cart when the code is refused', async () => {
    const checkout = await cart({ email: 'other.code@example.com' });
    const restored = await recover(checkout.id, 'NOSUCHCODE');
    expect(restored.voucher).toMatchObject({ code: 'NOSUCHCODE', status: 'rejected' });
    expect(restored.voucher?.error_code).toEqual(expect.any(String));
    expect(restored.checkout.lines).toHaveLength(1);
    expect(restored.checkout.promo_codes).toEqual([]);
  });

  it('keeps the code of a copied cart until the email is entered (AC-F19-97)', async () => {
    const shopper = await t.shopper();
    const checkout = await cart({}, shopper.token);
    // As the automation issues it: to the customer and their email.
    const code = await personalCode({ customer_id: shopper.id, email: shopper.email });
    // Another device, nobody signed in: the cart is copied without email or address.
    const restored = await recover(checkout.id, code);
    expect(restored.checkout.id).not.toBe(checkout.id);
    expect(restored.voucher).toEqual({
      code,
      status: 'pending',
      error_code: 'VOUCHER_REQUIRES_EMAIL',
    });
    expect(restored.checkout.promo_codes).toEqual([]);

    // Someone else's email does not get the code, and it is not lost.
    const other = ok(
      await t.sf(`/checkout/${restored.checkout.id}/email`, { email: 'typo@example.com' }),
    );
    expect(other.promo_codes).toEqual([]);
    const entered = ok(
      await t.sf(`/checkout/${restored.checkout.id}/email`, { email: shopper.email }),
    );
    expect(entered.promo_codes.map((promo) => promo.code)).toEqual([code]);
  });
});
/* eslint-enable @typescript-eslint/no-non-null-assertion -- the end of the file */
