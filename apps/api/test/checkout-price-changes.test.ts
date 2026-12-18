import { db, schema, sql } from '@commerce/db';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { uniqueName, type Json } from './support/catalog-app.js';
import {
  ok,
  raw,
  startCheckoutApp,
  variantOf,
  type CheckoutBody,
  type CheckoutTestApp,
} from './support/checkout-app.js';

/**
 * BR-F15-26 `PRICE_CHANGED`: a catalogue promotion that starts reprices the next read and warns
 * with the old and new unit price (AC-F15-04); `require_acknowledgement` makes it blocking and
 * `checkout.acknowledge_price_changes` clears it; an order promotion is not a price change.
 */

type Problem = {
  code: string;
  severity: string;
  scope: string;
  line_id: string | null;
  details: Json;
};
type Checkout = Omit<CheckoutBody, 'problems' | 'lines'> & {
  problems: Problem[];
  lines: { id: string; quantity: number; prior_unit_price: string | null }[];
};

let t: CheckoutTestApp;

const priceChanges = (checkout: Checkout) =>
  checkout.problems.filter((problem) => problem.code === 'PRICE_CHANGED');

async function promotion(body: Json): Promise<{ id: string }> {
  const made = ok<{ id: string }>(
    await t.call('POST', '/promotion', { name: uniqueName('Promo'), ...body }),
    201,
  );
  return ok<{ id: string }>(await t.call('POST', `/promotion/${made.id}/activate`));
}

/** A catalogue promotion of `percent` off one variant, starting now. */
const catalogueOff = (variantId: string, percent: number) =>
  promotion({
    type: 'catalogue',
    rules: [
      {
        reward_type: 'item_discount',
        reward_value_type: 'percentage',
        reward_value: percent,
        catalogue_predicate: { field: 'variant', op: 'in', value: [variantId] },
        channels: [{ channel_id: t.ba.id }],
      },
    ],
  });

/** Past the price TTL, so the next read recalculates. */
async function expirePrices(checkoutId: string): Promise<void> {
  await t.app.inEnvironment(async () => {
    await db
      .update(schema.checkout)
      .set({ prices_expire_at: sql`now() - interval '1 minute'` })
      .where(sql`${schema.checkout.id} = ${raw('chk', checkoutId)}`);
  });
}

const read = async (id: string) => ok<Checkout>(await t.sf(`/checkout/${id}`));

beforeAll(async () => {
  t = await startCheckoutApp('checkout-price-changes', {}, [
    'discounts:read',
    'discounts:write',
    'discounts:publish',
    'settings:write',
  ]);
}, 180_000);
afterAll(() => t.app.stop());

describe('PRICE_CHANGED (BR-F15-26)', () => {
  it('AC-F15-04: a catalogue promotion that starts reprices the next read and warns', async () => {
    const shoe = variantOf(await t.product('Shoe', '200.00'));
    const checkout = ok<Checkout>(
      await t.sf('/checkout', { channel: t.ba.id, lines: [{ variant_id: shoe, quantity: 1 }] }),
      201,
    );
    expect(priceChanges(checkout)).toEqual([]);
    expect(checkout.lines[0]?.prior_unit_price).toBe('200.00');

    await catalogueOff(shoe, 25);
    await expirePrices(checkout.id);
    const repriced = await read(checkout.id);
    expect(repriced.totals.total.gross).toBe('150.00');
    expect(priceChanges(repriced)).toEqual([
      expect.objectContaining({
        severity: 'warning',
        scope: 'line',
        line_id: repriced.lines[0]?.id,
        details: { old_unit_price: '200.00', new_unit_price: '150.00' },
      }),
    ]);

    const acknowledged = ok<Checkout>(
      await t.sf(`/checkout/${checkout.id}/acknowledge-price-changes`, {}),
    );
    expect(priceChanges(acknowledged)).toEqual([]);
    expect(acknowledged.lines[0]?.prior_unit_price).toBe('150.00');
    expect(priceChanges(await read(checkout.id))).toEqual([]);
  });

  it('blocks under require_acknowledgement and skips changes under the threshold', async () => {
    const boot = variantOf(await t.product('Boot', '100.00'));
    const sock = variantOf(await t.product('Sock', '10.00'));
    await t.settings({
      price_change_policy: 'require_acknowledgement',
      price_change_threshold_percent: '10',
    });
    try {
      const checkout = ok<Checkout>(
        await t.sf('/checkout', {
          channel: t.ba.id,
          lines: [
            { variant_id: boot, quantity: 1 },
            { variant_id: sock, quantity: 1 },
          ],
        }),
        201,
      );
      await catalogueOff(boot, 20);
      await catalogueOff(sock, 5);
      await expirePrices(checkout.id);
      const repriced = await read(checkout.id);
      const bootLine = repriced.lines[0]?.id as string;
      // 20 % is over the 10 % threshold, 5 % is not.
      expect(priceChanges(repriced)).toEqual([
        expect.objectContaining({ severity: 'blocking', line_id: bootLine }),
      ]);

      const unknown = await t.sf(`/checkout/${checkout.id}/acknowledge-price-changes`, {
        line_ids: ['chl_0F1x7nA2b3C4d5E6f7G8h9'],
      });
      expect(unknown.status).toBe(404);
      const acknowledged = ok<Checkout>(
        await t.sf(`/checkout/${checkout.id}/acknowledge-price-changes`, {
          line_ids: [bootLine],
        }),
      );
      expect(priceChanges(acknowledged)).toEqual([]);
      expect(acknowledged.lines.map((line) => line.prior_unit_price)).toEqual(['80.00', '10.00']);
    } finally {
      await t.settings({ price_change_policy: 'warn', price_change_threshold_percent: '0' });
    }
  });

  it('an order promotion is not a price change', async () => {
    const ball = variantOf(await t.product('Ball', '120.00'));
    const checkout = ok<Checkout>(
      await t.sf('/checkout', { channel: t.ba.id, lines: [{ variant_id: ball, quantity: 1 }] }),
      201,
    );
    await promotion({
      type: 'order',
      rules: [
        {
          reward_type: 'subtotal_discount',
          reward_value_type: 'fixed',
          order_predicate: {
            field: 'subtotal',
            op: 'gte',
            value: { by_currency: { BAM: '200.00' } },
          },
          channels: [{ channel_id: t.ba.id, reward_value: '20' }],
        },
      ],
    });
    const more = ok<Checkout>(
      await t.sf(`/checkout/${checkout.id}/lines/update`, {
        lines: [{ line_id: checkout.lines[0]?.id, quantity: 2 }],
      }),
    );
    // 240 → 220: the line total carries the order discount, its price did not change.
    expect(more.totals.total.gross).toBe('220.00');
    expect(priceChanges(more)).toEqual([]);
    expect(more.lines[0]?.prior_unit_price).toBe('120.00');
  });
});
