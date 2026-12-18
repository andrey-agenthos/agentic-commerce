import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { uniqueName, type Json } from './support/catalog-app.js';
import {
  ADDRESS,
  errorCode,
  ok,
  problemCodes,
  startCheckoutApp,
  variantOf,
  type CheckoutBody,
  type CheckoutTestApp,
  type Made,
} from './support/checkout-app.js';

/**
 * F15 gift card tenders over F13.12 cards: `checkout.gift_card_add/remove` (BR-F15-36, uniform
 * GIFT_CARD_INVALID, `max_gift_cards`), step 8 after tax (AC-F15-06), the legacy promo code box,
 * the debit at completion (the order's gift card tender) and the credit back when the order is
 * cancelled (F18 cancel → F13 `releaseOrder`).
 */

type GiftBody = CheckoutBody & {
  gift_cards: {
    last4: string;
    status: string;
    inactive_reason: string | null;
    applied_amount: string;
  }[];
  totals: CheckoutBody['totals'] & { gift_card_applied: string; tax_total: string };
};
type Card = { id: string; code: string; code_last4: string; current_balance: string; pin?: string };
type Completed = { order: { id: string }; checkout: CheckoutBody };

let t: CheckoutTestApp;
let mug: Made;
let courier: string;

async function card(balance: string, extra: Json = {}): Promise<Card> {
  return ok<Card>(
    await t.call('POST', '/gift-card', {
      currency: 'BAM',
      initial_balance: balance,
      code: `GIFT${Math.random().toString(36).slice(2, 10).toUpperCase()}`,
      ...extra,
    }),
    201,
  );
}

const balanceOf = async (id: string) =>
  ok<Card>(await t.call('GET', `/gift-card/${id}`)).current_balance;

beforeAll(async () => {
  t = await startCheckoutApp('checkout-gift-cards', {}, [
    'gift_cards:read',
    'gift_cards:write',
    'shipping:read',
    'shipping:write',
    'channels:read',
    'channels:write',
    'warehouses:read',
    'warehouses:write',
    'inventory:read',
    'inventory:adjust',
    'orders:read',
    'orders:cancel',
  ]);
  const warehouseId = ok<{ id: string }>(
    await t.call('POST', '/warehouse', {
      name: uniqueName('Banja Luka'),
      address: {
        street_address_1: 'Kralja Petra I 1',
        city: 'Banja Luka',
        postal_code: '78000',
        country: 'BA',
      },
    }),
    201,
  ).id;
  ok(
    await t.call('POST', '/channel-warehouse/assign', {
      channel_id: t.ba.id,
      warehouse_ids: [warehouseId],
    }),
  );
  const zone = ok<{ id: string }>(
    await t.call('POST', '/shipping-zone', {
      name: uniqueName('Bosnia and Herzegovina'),
      countries: [{ country: 'BA' }],
      channel_ids: [t.ba.id],
      warehouse_ids: [warehouseId],
    }),
    201,
  ).id;
  courier = ok<{ id: string }>(
    await t.call('POST', '/shipping-method', {
      shipping_zone_id: zone,
      name: 'Courier',
      rate_type: 'flat',
      channel_listings: [{ channel_id: t.ba.id, price: '7.00' }],
    }),
    201,
  ).id;
  await t.settings({ require_billing_address: 'never', max_gift_cards: 2 });
  mug = await t.product('Mug', '60.00');
  ok(
    await t.call('POST', '/inventory/adjust', {
      items: [
        {
          variant_id: variantOf(mug),
          warehouse_id: warehouseId,
          set_quantity: 20,
          reason_code: 'count_correction',
        },
      ],
    }),
  );
}, 240_000);
afterAll(() => t.app.stop());

describe('gift cards as tenders (BR-F15-36, §8.7)', () => {
  it('AC-F15-06: a 50.00 gift card on a 120.00 total leaves 70.00 due and the tax unchanged', async () => {
    const fifty = await card('50.00');
    const checkout = await t.create({
      email: 'gift@example.com',
      lines: [{ variant_id: variantOf(mug), quantity: 2 }],
    });
    const before = checkout as GiftBody;

    const unknown = await t.sf(`/checkout/${checkout.id}/gift-cards`, { code: 'NOPE-NOPE-NOPE' });
    expect(errorCode(unknown)).toBe('GIFT_CARD_INVALID');

    const paid = ok<GiftBody>(
      await t.sf(`/checkout/${checkout.id}/gift-cards`, { code: fifty.code.toLowerCase() }),
    );
    expect(paid.totals).toMatchObject({
      total: { gross: '120.00' },
      gift_card_applied: '50.00',
      amount_due: '70.00',
      tax_total: before.totals.tax_total,
    });
    expect(paid.gift_cards).toEqual([
      {
        last4: fifty.code_last4,
        status: 'applied',
        inactive_reason: null,
        applied_amount: '50.00',
      },
    ]);
    // Attaching the same card again changes nothing.
    const again = ok<GiftBody>(
      await t.sf(`/checkout/${checkout.id}/gift-cards`, { code: fifty.code }),
    );
    expect(again.gift_cards).toHaveLength(1);

    const removed = ok<GiftBody>(
      await t.sf(`/checkout/${checkout.id}/gift-cards/remove`, { last4: fifty.code_last4 }),
    );
    expect(removed.gift_cards).toEqual([]);
    expect(removed.totals).toMatchObject({ gift_card_applied: '0.00', amount_due: '120.00' });
    const missing = await t.sf(`/checkout/${checkout.id}/gift-cards/remove`, {
      last4: fifty.code_last4,
    });
    expect(missing.status).toBe(404);
  });

  it('pays in attach order, marks an unneeded card, caps at max_gift_cards and refuses unusable cards alike', async () => {
    const checkout = await t.create({
      email: 'order@example.com',
      lines: [{ variant_id: variantOf(mug), quantity: 1 }],
    });
    const big = await card('100.00');
    const small = await card('10.00');
    ok(await t.sf(`/checkout/${checkout.id}/gift-cards`, { code: big.code }));
    const both = ok<GiftBody>(
      await t.sf(`/checkout/${checkout.id}/gift-cards`, { code: small.code }),
    );
    expect(both.gift_cards).toEqual([
      expect.objectContaining({
        last4: big.code_last4,
        status: 'applied',
        applied_amount: '60.00',
      }),
      expect.objectContaining({
        last4: small.code_last4,
        status: 'inactive',
        inactive_reason: 'not_needed',
        applied_amount: '0.00',
      }),
    ]);
    expect(both.totals.amount_due).toBe('0.00');

    const third = await card('5.00');
    const full = await t.sf(`/checkout/${checkout.id}/gift-cards`, { code: third.code });
    expect(errorCode(full)).toBe('MAX_GIFT_CARDS_REACHED');

    // A card in another currency or with a missing PIN gets the same answer as an unknown code.
    const other = await t.create({
      email: 'other@example.com',
      lines: [{ variant_id: variantOf(mug), quantity: 1 }],
    });
    const pinned = await card('20.00', { require_pin: true });
    const noPin = await t.sf(`/checkout/${other.id}/gift-cards`, { code: pinned.code });
    expect(errorCode(noPin)).toBe('GIFT_CARD_INVALID');
    const withPin = ok<GiftBody>(
      await t.sf(`/checkout/${other.id}/gift-cards`, { code: pinned.code, pin: pinned.pin }),
    );
    expect(withPin.totals.gift_card_applied).toBe('20.00');
  });

  it('attaches a gift card typed into the promo code box (§8.7 legacy path)', async () => {
    const twenty = await card('20.00');
    const checkout = await t.create({
      email: 'legacy@example.com',
      lines: [{ variant_id: variantOf(mug), quantity: 1 }],
    });
    const attached = ok<GiftBody>(
      await t.sf(`/checkout/${checkout.id}/promo-codes`, { code: twenty.code }),
    );
    expect(attached.promo_codes).toEqual([]);
    expect(attached.gift_cards).toEqual([
      expect.objectContaining({ last4: twenty.code_last4, applied_amount: '20.00' }),
    ]);
  });

  it('debits the card when the order is placed and credits it back when the order is cancelled', async () => {
    const hundred = await card('100.00');
    const created = await t.create({
      email: 'complete@example.com',
      shipping_address: ADDRESS,
      lines: [{ variant_id: variantOf(mug), quantity: 1 }],
    });
    ok(await t.sf(`/checkout/${created.id}/delivery`, { option_id: courier }));
    const paid = ok<GiftBody>(
      await t.sf(`/checkout/${created.id}/gift-cards`, { code: hundred.code }),
    );
    expect(paid.totals).toMatchObject({ gift_card_applied: '67.00', amount_due: '0.00' });
    expect(problemCodes(paid)).not.toContain('GIFT_CARD_INVALIDATED');

    const done = ok<Completed>(await t.sf(`/checkout/${created.id}/complete`, {}));
    expect(done.checkout.status).toBe('completed');
    const order = ok<{ payment: { gift_card_tender: string; charge_basis: string } }>(
      await t.call('GET', `/order/${done.order.id}`),
    );
    expect(order.payment).toMatchObject({ gift_card_tender: '67.00', charge_basis: '0.00' });
    expect(await balanceOf(hundred.id)).toBe('33.0000');

    ok(
      await t.call('POST', `/order/${done.order.id}/cancel`, {
        reason: 'customer_request',
        refund: 'none',
      }),
    );
    expect(await balanceOf(hundred.id)).toBe('100.0000');
  });
});
