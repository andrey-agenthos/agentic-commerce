import { db, newId, runInScope, schema } from '@commerce/db';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { generateToken } from '../src/api-keys/token.js';
import { loyaltyPointsTick } from '../src/loyalty/jobs.js';
import { errorOf, startCatalogApp, type CatalogApp, type Json } from './support/catalog-app.js';

/**
 * F20.8 rewards (part 1): the catalog rules (§5.7), account redemption of a code reward with its
 * F13 personal code (AC-F20-10), idempotent retries, too few points, the per-member limit, store
 * credit and gift card rewards, a custom reward fulfilled by staff, cancelling a code redemption
 * with the points back (AC-F20-11), and what the shop shows (rewards, my rewards, my redemptions).
 */

const PASSWORD = 'Zeleni konj 2026!';
let app: CatalogApp;
let admin: string;
let pk: string;
let channelId: string;
let shopper: { id: string; token: string };
let ip = 40;

type Result = { status: number; body: Json };
// eslint-disable-next-line @typescript-eslint/no-unnecessary-type-parameters -- the caller names the body shape
const ok = <T>(result: Result, status = 200): T => {
  expect(result.status, JSON.stringify(result.body)).toBe(status);
  return result.body as unknown as T;
};
const call = (method: 'GET' | 'POST' | 'PATCH', url: string, body?: Json) =>
  app.call(admin, method, url, body);
const code = (result: Result) => errorOf(result)?.code;

async function sf(path: string, token?: string, body?: Json, method: 'GET' | 'POST' = 'POST') {
  const response = await app.app.inject({
    method,
    url: `/storefront/api${path}`,
    remoteAddress: `198.51.100.${String((ip += 1) % 250)}`,
    headers: {
      host: '127.0.0.1',
      authorization: `Bearer ${pk}`,
      ...(token ? { 'x-customer-token': token } : {}),
    },
    ...(body === undefined ? {} : { payload: body }),
  });
  return { status: response.statusCode, body: response.json<Json>() };
}

async function register(email: string): Promise<{ id: string; token: string }> {
  const made = ok<{ customer: { id: string } }>(
    await sf('/customer/register', undefined, { email, password: PASSWORD, channel: channelId }),
  );
  const requested = (await app.eventsOf('customer.confirmation_requested'))
    .map((row) => row.data as Json)
    .find((data) => data['customer_id'] === made.customer.id || data['id'] === made.customer.id);
  const confirmed = ok<{ tokens: { token: string } }>(
    await sf('/customer/confirm-account', undefined, { token: requested?.['token'] }),
  );
  return { id: made.customer.id, token: confirmed.tokens.token };
}

type Balance = { available: number; pending: number; held: number };
type Redeemed = {
  redemption: { id: string; status: string; points: number; code: string | null };
  voucher_code: { code: string; expires_at: string | null } | null;
  gift_card_code: string | null;
  balance_after: Balance;
};
type Reward = {
  id: string;
  reward_type: string;
  redeemed_count: number;
  voucher_template_id: string | null;
};

const reward = (body: Json) => call('POST', '/loyalty/rewards', body);
const redeem = (rewardId: string, key: string) =>
  sf('/loyalty/me/redemptions', shopper.token, {
    reward_id: rewardId,
    channel: channelId,
    idempotency_key: key,
  });
const give = (points: number) =>
  call('POST', '/loyalty/points/adjust', {
    customer_id: shopper.id,
    points,
    reason_code: 'goodwill',
  });

let tenOff: Reward;
let credit: Reward;
let card: Reward;
let tshirt: Reward;

beforeAll(async () => {
  app = await startCatalogApp({ slug: 'loyalty-rewards' });
  admin = await app.seedKey(['loyalty:read', 'loyalty:write', 'loyalty:adjust_points']);
  const channel = await app.seedChannel('LRWD', 'BAM');
  channelId = channel.id;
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
  ok(
    await call('POST', '/loyalty/program', {
      name: 'Olymp Club',
      enrollment_mode: 'automatic',
      liability_currency: 'BAM',
      liability_point_value_amount: '0.01',
      channels: [{ channel_id: channelId, point_value_amount: '0.01', earn_points_per_unit: '1' }],
    }),
    201,
  );
  ok(await call('POST', '/loyalty/program/activate', {}));
  shopper = await register('nagrade@example.com');
  ok(await call('POST', '/loyalty/members/enroll', { customer_id: shopper.id }));
}, 240_000);

afterAll(async () => {
  await app.stop();
});

describe('F20.8 rewards', () => {
  it('checks the reward settings', async () => {
    expect(
      code(await reward({ reward_type: 'fixed_amount_off', name: 'No value', points_cost: 500 })),
    ).toBe('INVALID');
    expect(
      code(
        await reward({
          reward_type: 'gift_card',
          name: 'Card at checkout',
          points_cost: 500,
          value_by_currency: { BAM: '10.00' },
          redeem_in: 'checkout',
        }),
      ),
    ).toBe('INVALID');
    expect(
      code(
        await reward({
          reward_type: 'percent_off',
          name: 'Too much',
          points_cost: 500,
          percent_value: '120',
        }),
      ),
    ).toBe('INVALID');
    tenOff = ok<Reward>(
      await reward({
        reward_type: 'fixed_amount_off',
        name: '10 KM popusta',
        points_cost: 1000,
        value_by_currency: { BAM: '10.00' },
        max_per_member: 1,
        limit_period: 'month',
      }),
      201,
    );
    credit = ok<Reward>(
      await reward({
        reward_type: 'store_credit',
        name: '5 KM na račun',
        points_cost: 500,
        value_by_currency: { BAM: '5.00' },
      }),
      201,
    );
    card = ok<Reward>(
      await reward({
        reward_type: 'gift_card',
        name: 'Poklon kartica 20 KM',
        points_cost: 2000,
        value_by_currency: { BAM: '20.00' },
      }),
      201,
    );
    tshirt = ok<Reward>(
      await reward({
        reward_type: 'custom',
        name: 'Majica',
        points_cost: 300,
        fulfillment_instructions: 'Poslati majicu uz sljedeću narudžbu.',
        stock_total: 1,
      }),
      201,
    );
    expect(card).toMatchObject({ redeem_in: 'account' });
    const list = ok<{ items: Reward[] }>(await call('GET', '/loyalty/rewards'));
    expect(list.items).toHaveLength(4);
  });

  it('refuses a redemption without enough points', async () => {
    expect(code(await redeem(tenOff.id, 'key-without-points'))).toBe('LOYALTY_INSUFFICIENT_POINTS');
    const mine = ok<{
      items: { id: string; affordable: boolean; points_missing: number; eligible: boolean }[];
    }>(await sf(`/loyalty/me/rewards?channel=${channelId}`, shopper.token, undefined, 'GET'));
    expect(mine.items.find((item) => item.id === tenOff.id)).toMatchObject({
      affordable: false,
      points_missing: 1000,
      eligible: true,
    });
  });

  it('issues a personal code for a code reward, once per key (AC-F20-10)', async () => {
    ok(await give(5000));
    const first = ok<Redeemed>(await redeem(tenOff.id, 'key-ten-off-1'), 201);
    expect(first.voucher_code?.code).toMatch(/^LOY/);
    expect(first.redemption).toMatchObject({ status: 'issued', points: 1000 });
    expect(first.balance_after.available).toBe(4000);
    const again = ok<Redeemed>(await redeem(tenOff.id, 'key-ten-off-1'), 201);
    expect(again.redemption.id).toBe(first.redemption.id);
    expect(again.voucher_code).toBeNull();
    expect(again.balance_after.available).toBe(4000);
    // The per-member limit is one a month.
    expect(code(await redeem(tenOff.id, 'key-ten-off-2'))).toBe('LOYALTY_REDEMPTION_LIMIT');
    const issued = await app.eventsOf('voucher.code_issued');
    expect(issued).toHaveLength(1);
    const redeemed = await app.eventsOf('loyalty.points_redeemed');
    expect((redeemed[0]?.data as Json)['voucher_code']).toBe(first.voucher_code?.code);
    const updated = ok<Reward>(await call('GET', `/loyalty/rewards/${tenOff.id}`));
    expect(updated.redeemed_count).toBe(1);
    expect(updated.voucher_template_id).toMatch(/^vch_/);
  });

  it('credits store credit and issues a gift card', async () => {
    const stored = ok<Redeemed>(await redeem(credit.id, 'key-credit'), 201);
    expect(stored.redemption.status).toBe('issued');
    expect(await app.eventsOf('store_credit.credited')).toHaveLength(1);
    const gift = ok<Redeemed>(await redeem(card.id, 'key-card'), 201);
    expect(gift.gift_card_code).toBeTruthy();
    expect(gift.balance_after.available).toBe(4000 - 500 - 2000);
    expect(await app.eventsOf('gift_card.issued')).toHaveLength(1);
  });

  it('keeps a custom reward for staff and counts its stock', async () => {
    const made = ok<Redeemed>(await redeem(tshirt.id, 'key-tshirt'), 201);
    expect(made.redemption.status).toBe('pending_fulfillment');
    const mine = ok<{
      items: { id: string; eligible: boolean; ineligible_reason: string | null }[];
    }>(await sf(`/loyalty/me/rewards?channel=${channelId}`, shopper.token, undefined, 'GET'));
    expect(mine.items.find((item) => item.id === tshirt.id)).toMatchObject({
      eligible: false,
      ineligible_reason: 'stock',
    });
    const fulfilled = ok<{ status: string; fulfilled_note: string }>(
      await call('POST', `/loyalty/redemptions/${made.redemption.id}/fulfil`, { note: 'Poslano' }),
    );
    expect(fulfilled).toMatchObject({ status: 'fulfilled', fulfilled_note: 'Poslano' });
    expect(code(await call('POST', `/loyalty/redemptions/${made.redemption.id}/fulfil`, {}))).toBe(
      'LOYALTY_REDEMPTION_STATE',
    );
  });

  it('cancels a code redemption and gives the points back (AC-F20-11)', async () => {
    const list = ok<{ items: { id: string; redemption_type: string; status: string }[] }>(
      await call('GET', '/loyalty/redemptions?redemption_type=account_voucher'),
    );
    const voucher = list.items[0];
    if (!voucher) throw new Error('no redemption');
    const before = ok<{ balance_available: number }>(
      await call('GET', `/loyalty/member?customer_id=${shopper.id}`),
    );
    const cancelled = ok<{ status: string; points_restored: number }>(
      await call('POST', `/loyalty/redemptions/${voucher.id}/cancel`, { reason: 'Kupac odustao' }),
    );
    expect(cancelled).toMatchObject({ status: 'cancelled', points_restored: 1000 });
    const after = ok<{ balance_available: number }>(
      await call('GET', `/loyalty/member?customer_id=${shopper.id}`),
    );
    expect(after.balance_available - before.balance_available).toBe(1000);
    expect(await app.eventsOf('loyalty.redemption.cancelled')).toHaveLength(1);
    // The limit counts what was not cancelled: the reward can be redeemed again.
    ok<Redeemed>(await redeem(tenOff.id, 'key-ten-off-3'), 201);
  });

  it('shows rewards and my redemptions in the shop', async () => {
    const program = ok<{ rewards: { id: string; value: { amount: string } | null }[] }>(
      await sf(`/loyalty/program?channel=${channelId}`, undefined, undefined, 'GET'),
    );
    expect(program.rewards.map((item) => item.id)).toEqual(
      expect.arrayContaining([tenOff.id, credit.id, card.id]),
    );
    expect(program.rewards.find((item) => item.id === tenOff.id)?.value?.amount).toBe('10.00');
    const mine = ok<{ items: { reward_name: string; status: string; code: string | null }[] }>(
      await sf('/loyalty/me/redemptions', shopper.token, undefined, 'GET'),
    );
    expect(mine.items).toHaveLength(5);
    expect(mine.items[0]).toMatchObject({ reward_name: '10 KM popusta', status: 'issued' });
    expect(mine.items[0]?.code).toMatch(/^LOY/);
    const me = ok<{ rewards_available: { id: string }[] }>(
      await sf(`/loyalty/me?channel=${channelId}`, shopper.token, undefined, 'GET'),
    );
    expect(me.rewards_available.map((item) => item.id)).toContain(credit.id);
  });

  it('expires an unused code and gives the points back when the reward says so', async () => {
    const shipping = ok<Reward>(
      await reward({
        reward_type: 'free_shipping',
        name: 'Besplatna dostava',
        points_cost: 200,
        voucher_validity_days: 1,
        refund_points_on_expiry: true,
      }),
      201,
    );
    const made = ok<Redeemed>(await redeem(shipping.id, 'key-shipping'), 201);
    const before = made.balance_after.available;
    await loyaltyPointsTick(new Date(Date.now() + 2 * 86_400_000));
    const expired = ok<{ status: string; points_restored: number }>(
      await call('GET', `/loyalty/redemptions/${made.redemption.id}`),
    );
    expect(expired).toMatchObject({ status: 'expired', points_restored: 200 });
    const after = ok<{ balance_available: number }>(
      await call('GET', `/loyalty/member?customer_id=${shopper.id}`),
    );
    expect(after.balance_available).toBe(before + 200);
    const reversed = (await app.eventsOf('loyalty.points_reversed')).map(
      (row) => (row.data as Json)['reason'],
    );
    expect(reversed).toContain('voucher_expired');
  });
});
