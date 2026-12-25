import { encodePublicId, type Order } from '@commerce/contracts';
import { db, newId, runInScope, schema, sql } from '@commerce/db';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { generateToken } from '../src/api-keys/token.js';
import { jobContext } from '../src/checkout/auto-complete.js';
import { OperationHandlers } from '../src/gateway/handlers.js';
import { loyaltyPointsTick } from '../src/loyalty/jobs.js';
import { referralOrderWork } from '../src/loyalty/referrals.js';
import { errorOf, startCatalogApp, type CatalogApp, type Json } from './support/catalog-app.js';

/**
 * F20.11 referrals: the shopper's code and link, a friend using it with the welcome
 * reward, self-referral by normalized e-mail (AC-F20-27), the first order qualifying after the
 * return window and the referrer rewarded (AC-F20-25), the minimum, the referrer cap (AC-F20-28)
 * and a referral held for review; the code at registration, readable codes, referrals added by staff,
 * invitations by e-mail and the delivery address and gift card fraud signals. Orders are given as `order.get` would answer them.
 */

const PASSWORD = 'Crveni konj 2026!';
const DAY = 86_400_000;
let app: CatalogApp;
let admin: string;
let pk: string;
let channelId: string;
let ip = 60;

type Result = { status: number; body: Json };
// eslint-disable-next-line @typescript-eslint/no-unnecessary-type-parameters -- the caller names the body shape
const ok = <T>(result: Result, status = 200): T => {
  expect(result.status, JSON.stringify(result.body)).toBe(status);
  return result.body as unknown as T;
};
const call = (method: 'GET' | 'POST' | 'PATCH' | 'PUT', url: string, body?: Json) =>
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

type Shopper = { id: string; token: string };

type Registered = { customer: { id: string }; referral: string | null };

async function register(
  email: string,
  firstName = 'Ana',
  referralCode?: string,
): Promise<Shopper & { referral: string | null }> {
  const made = ok<Registered>(
    await sf('/customer/register', undefined, {
      email,
      password: PASSWORD,
      first_name: firstName,
      channel: channelId,
      ...(referralCode ? { referral_code: referralCode } : {}),
    }),
  );
  const requested = (await app.eventsOf('customer.confirmation_requested'))
    .map((row) => row.data as Json)
    .find((data) => data['customer_id'] === made.customer.id || data['id'] === made.customer.id);
  const confirmed = ok<{ tokens: { token: string } }>(
    await sf('/customer/confirm-account', undefined, { token: requested?.['token'] }),
  );
  return { id: made.customer.id, token: confirmed.tokens.token, referral: made.referral };
}

const apply = (shopper: Shopper, value: string) =>
  sf('/referrals/me/apply', shopper.token, { code: value, channel: channelId });

function order(customerId: string, net: string, extra: Partial<Order> = {}): Order {
  return {
    id: encodePublicId('ord', newId()),
    origin: 'checkout',
    status: 'unfulfilled',
    currency: 'BAM',
    customer: { id: customerId, email: null, first_name: null, last_name: null, is_guest: false },
    customer_email: null,
    channel: { id: channelId, slug: 'rfl', code: 'RFL', currency: 'BAM', color: null },
    lines: [
      {
        id: 'orl_1',
        is_gift: false,
        is_gift_card: false,
        product_type_kind: 'physical',
        total_price: { net, gross: net },
        quantity: 1,
        quantity_refunded: 0,
        quantity_cancelled: 0,
      },
    ],
    totals: {
      shipping: { net: '0.00', gross: '0.00' },
      total: { net: '1000.00', gross: '1000.00' },
    },
    payment: { gift_card_tender: '0.00', store_credit_tender: '0.00' },
    shipping_address: null,
    refunds: [],
    placed_at: new Date().toISOString(),
    created_at: new Date().toISOString(),
    ...extra,
  } as unknown as Order;
}

const work = (kind: string, value: Order, at = new Date()) =>
  app.inEnvironment(() => {
    const context = jobContext({
      id: app.env.id,
      organization_id: app.orgId,
      store_id: app.env.storeId,
      type: 'production',
    });
    context.principal.permissions = new Set(['orders:read', 'channels:read']);
    return referralOrderWork(
      app.app.get(OperationHandlers),
      context,
      kind,
      at,
      value,
      14,
      new Date(),
    );
  });
const tick = (at: Date) => loyaltyPointsTick(at, app.app.get(OperationHandlers));

type Referral = {
  id: string;
  status: string;
  rejected_reason: string | null;
  qualifies_at: string | null;
  fraud_score: number;
  fraud_signals: { signal: string }[];
  source: string;
  referee: { first_name: string | null; email: string } | null;
  referee_voucher_code_id: string | null;
  referee_store_credit: { amount: string } | null;
};
const referralOf = async (customerId: string) => {
  const list = ok<{ items: (Referral & { referee_customer_id: string })[] }>(
    await call('GET', '/referrals'),
  );
  const found = list.items.find((item) => item.referee_customer_id === customerId);
  if (!found) throw new Error('no referral');
  return found;
};

let anna: Shopper;
let annaCode: string;

beforeAll(async () => {
  app = await startCatalogApp({ slug: 'loyalty-referrals' });
  admin = await app.seedKey([
    'loyalty:read',
    'loyalty:write',
    'loyalty:manage_referrals',
    'customers:read',
    'customers:write',
    'customers:configure',
    'discounts:read',
    'discounts:write',
    'discounts:publish',
  ]);
  const channel = await app.seedChannel('RFL', 'BAM');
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
}, 240_000);

afterAll(async () => {
  await app.stop();
});

describe('F20.11 referrals', () => {
  it('sets up the program and gives a shopper a code and a link', async () => {
    expect(
      code(
        await call('POST', '/referrals/program', {
          referrer_reward: { type: 'store_credit', amount_by_currency: {} },
          referee_reward: { type: 'none' },
        }),
      ),
    ).toBe('INVALID');
    const program = ok<{ status: string; fraud_settings: { hold_threshold: number } }>(
      await call('POST', '/referrals/program', {
        referrer_reward: { type: 'points', points: 500 },
        referee_reward: { type: 'store_credit', amount_by_currency: { BAM: '5.00' } },
        min_order_by_currency: { BAM: '100.00' },
        max_rewards_per_referrer: 1,
        cap_period: 'year',
        code_prefix: 'OS',
      }),
      201,
    );
    expect(program).toMatchObject({ status: 'draft', fraud_settings: { hold_threshold: 40 } });
    anna = await register('anna+x@gmail.com', 'Anna');
    expect(code(await sf(`/referrals/me?channel=${channelId}`, anna.token, undefined, 'GET'))).toBe(
      'REFERRAL_PROGRAM_INACTIVE',
    );
    ok(await call('POST', '/referrals/program/activate', {}));
    const me = ok<{ code: string; share_url: string; referrer_reward: { points: number } }>(
      await sf(`/referrals/me?channel=${channelId}`, anna.token, undefined, 'GET'),
    );
    expect(me.code).toMatch(/^OS[0-9A-HJKMNP-TV-Z]{8}$/);
    expect(me.share_url).toContain(`ref=${me.code}`);
    expect(me.referrer_reward.points).toBe(500);
    annaCode = me.code;
    const again = ok<{ code: string }>(
      await sf(`/referrals/me?channel=${channelId}`, anna.token, undefined, 'GET'),
    );
    expect(again.code).toBe(annaCode);
    const valid = ok<{ valid: boolean; referrer_initial: string }>(
      await sf(
        `/referrals/codes/${annaCode.toLowerCase()}?channel=${channelId}`,
        undefined,
        undefined,
        'GET',
      ),
    );
    expect(valid).toMatchObject({ valid: true, referrer_initial: 'A' });
    expect(
      ok<{ valid: boolean }>(
        await sf(`/referrals/codes/NOPE1234?channel=${channelId}`, undefined, undefined, 'GET'),
      ).valid,
    ).toBe(false);
    ok(await sf('/referrals/clicks', undefined, { code: annaCode }));
    ok(await sf('/referrals/clicks', undefined, { code: 'NOPE1234' }));
    const codes = ok<{ items: { code: string; click_count: number }[] }>(
      await call('GET', '/referrals/codes'),
    );
    expect(codes.items.find((item) => item.code === annaCode)?.click_count).toBe(1);
  });

  it('refuses the own code by normalized e-mail (AC-F20-27) and a second referral', async () => {
    const twin = await register('a.nna@gmail.com');
    expect(code(await apply(twin, annaCode))).toBe('REFERRAL_SELF_REFERRAL');
    expect(code(await apply(anna, annaCode))).toBe('REFERRAL_SELF_REFERRAL');
    expect(code(await apply(twin, 'NOPE1234'))).toBe('REFERRAL_CODE_INVALID');
  });

  it('rewards the referrer after the friend’s first order passes the return window (AC-F20-25)', async () => {
    const friend = await register('marko@example.com', 'Marko');
    const applied = ok<{ status: string; referee_reward: { amount: { amount: string } } }>(
      await apply(friend, annaCode),
    );
    expect(applied).toMatchObject({
      status: 'pending',
      referee_reward: { amount: { amount: '5.00' } },
    });
    expect(await app.eventsOf('store_credit.credited')).toHaveLength(1);
    expect(code(await apply(friend, annaCode))).toBe('REFERRAL_ALREADY_REFERRED');

    const paid = order(friend.id, '150.00');
    await work('paid', paid);
    expect(await referralOf(friend.id)).toMatchObject({
      status: 'awaiting_qualification',
      qualifies_at: null,
    });
    const delivered = new Date();
    await work('delivered', paid, delivered);
    const waiting = await referralOf(friend.id);
    expect(new Date(waiting.qualifies_at ?? 0).getTime()).toBe(delivered.getTime() + 14 * DAY);
    await tick(new Date(delivered.getTime() + 13 * DAY));
    expect((await referralOf(friend.id)).status).toBe('awaiting_qualification');
    await tick(new Date(delivered.getTime() + 14 * DAY + 60_000));
    expect((await referralOf(friend.id)).status).toBe('rewarded');
    const member = ok<{ balance_available: number }>(
      await call('GET', `/loyalty/member?customer_id=${anna.id}`),
    );
    expect(member.balance_available).toBe(500);
    expect(await app.eventsOf('referral.qualified')).toHaveLength(1);
    const rewarded = (await app.eventsOf('referral.rewarded')).map((row) => row.data as Json);
    expect(rewarded.map((data) => data['party']).sort()).toEqual(['referee', 'referrer']);
  });

  it('rejects a first order below the minimum and the referral over the referrer cap (AC-F20-28)', async () => {
    const small = await register('petra@example.com', 'Petra');
    ok(await apply(small, annaCode));
    await work('paid', order(small.id, '50.00'));
    expect(await referralOf(small.id)).toMatchObject({
      status: 'rejected',
      rejected_reason: 'below_minimum',
    });

    const capped = await register('ivan@example.com', 'Ivan');
    ok(await apply(capped, annaCode));
    const paid = order(capped.id, '200.00');
    await work('paid', paid);
    const delivered = new Date();
    await work('delivered', paid, delivered);
    await tick(new Date(delivered.getTime() + 15 * DAY));
    expect(await referralOf(capped.id)).toMatchObject({
      status: 'rejected',
      rejected_reason: 'cap_reached',
    });
    // The friend keeps the welcome reward.
    expect(await app.eventsOf('store_credit.credited')).toHaveLength(3);
  });

  it('holds a suspicious referral for review and lets staff approve or reject it', async () => {
    ok(
      await call('PATCH', '/referrals/program', {
        max_rewards_per_referrer: null,
        fraud_settings: {
          block_disposable_email: true,
          normalize_email: true,
          checks: { velocity: true },
          velocity: { max_referrals_per_referrer_per_day: 100 },
          weights: { disposable_email: 30, referee_email_similar: 25, velocity: 20 },
          hold_threshold: 25,
          reject_threshold: 90,
          auto_reject: false,
        },
      }),
    );
    const throwaway = await register('nina@mailinator.com', 'Nina');
    ok(await apply(throwaway, annaCode));
    await work('paid', order(throwaway.id, '120.00'));
    const held = await referralOf(throwaway.id);
    expect(held).toMatchObject({ status: 'on_hold', fraud_score: 30 });
    // The member page lists a customer's referrals as the friend (F20.15).
    const asFriend = ok<{ items: Referral[] }>(
      await call('GET', `/referrals?referee_customer_id=${throwaway.id}`),
    );
    expect(asFriend.items.map((item) => item.id)).toEqual([held.id]);
    expect(await app.eventsOf('referral.on_hold')).toHaveLength(1);
    const approved = ok<{ status: string; review_decision: string }>(
      await call('POST', `/referrals/${held.id}/approve`, { note: 'Poznata kupčeva sestra' }),
    );
    expect(approved).toMatchObject({
      status: 'awaiting_qualification',
      review_decision: 'approved',
    });
    expect(code(await call('POST', `/referrals/${held.id}/approve`, {}))).toBe('STATE_TRANSITION');
    const rejected = ok<{ status: string; rejected_reason: string }>(
      await call('POST', `/referrals/${held.id}/reject`, { note: 'Ipak ne' }),
    );
    expect(rejected).toMatchObject({ status: 'rejected', rejected_reason: 'manual' });

    const me = ok<{
      stats: { signups: number; rewarded: number; points_earned: number };
      referrals: { masked_email: string; status: string }[];
    }>(await sf(`/referrals/me?channel=${channelId}`, anna.token, undefined, 'GET'));
    expect(me.stats).toMatchObject({ signups: 4, rewarded: 1, points_earned: 500 });
    expect(me.referrals.map((item) => item.masked_email)).toContain('m***@example.com');
  });
});

type Me = {
  code: string;
  invites: { enabled: boolean; remaining_today: number };
  stats: { signups: number };
  referrals: { reward_code: string | null }[];
  welcome: { status: string; reward: Json; voucher_code: string | null } | null;
};
const meOf = async (shopper: Shopper) =>
  ok<Me>(await sf(`/referrals/me?channel=${channelId}`, shopper.token, undefined, 'GET'));

describe('F20.11 referral code at registration', () => {
  it('keeps the code until the e-mail is proven, and never stops a registration', async () => {
    const before = (await app.eventsOf('store_credit.credited')).length;
    const made = ok<Registered>(
      await sf('/customer/register', undefined, {
        email: 'lana@example.com',
        password: PASSWORD,
        first_name: 'Lana',
        channel: channelId,
        referral_code: annaCode.toLowerCase(),
      }),
    );
    expect(made.referral).toBe('pending_confirmation');
    expect(await app.eventsOf('store_credit.credited')).toHaveLength(before);
    const requested = (await app.eventsOf('customer.confirmation_requested'))
      .map((row) => row.data as Json)
      .find((data) => data['customer_id'] === made.customer.id || data['id'] === made.customer.id);
    ok(await sf('/customer/confirm-account', undefined, { token: requested?.['token'] }));
    expect(await referralOf(made.customer.id)).toMatchObject({
      status: 'pending',
      source: 'code_at_signup',
      referee: { first_name: 'Lana', email: 'lana@example.com' },
      referee_store_credit: { amount: '5.00' },
    });
    expect(await app.eventsOf('store_credit.credited')).toHaveLength(before + 1);

    // A confirmation by staff counts like the shopper's own.
    const helped = ok<Registered>(
      await sf('/customer/register', undefined, {
        email: 'mirna@example.com',
        password: PASSWORD,
        channel: channelId,
        referral_code: annaCode,
      }),
    );
    expect(helped.referral).toBe('pending_confirmation');
    ok(
      await call('POST', `/customer/${helped.customer.id}/confirm-email-manually`, {
        reason: 'By phone',
      }),
    );
    expect((await referralOf(helped.customer.id)).status).toBe('pending');

    expect((await register('dino@example.com', 'Dino', 'NOPE1234')).referral).toBe('not_applied');
    // The referrer's own second address waits like any other and gives nothing.
    const twin = await register('ann.a@gmail.com', 'Anna', annaCode);
    expect(twin.referral).toBe('pending_confirmation');
    await expect(referralOf(twin.id)).rejects.toThrow('no referral');
  });

  it('uses the code at once when shoppers sign in without confirmation', async () => {
    ok(await call('PATCH', '/customer-account-settings', { require_email_confirmation: false }));
    const signUp = async (email: string, referralCode?: string) =>
      ok<Registered>(
        await sf('/customer/register', undefined, {
          email,
          password: PASSWORD,
          channel: channelId,
          ...(referralCode ? { referral_code: referralCode } : {}),
        }),
      );
    const made = await signUp('sara@example.com', annaCode);
    expect(made.referral).toBe('applied');
    expect((await referralOf(made.customer.id)).status).toBe('pending');
    expect((await signUp('an.na@gmail.com', annaCode)).referral).toBe('not_applied');
    expect((await signUp('ivo@example.com')).referral).toBeNull();
    ok(await call('PATCH', '/customer-account-settings', { require_email_confirmation: true }));
  });
});

describe('F20.11 codes and referrals by staff', () => {
  const vanity = (customer: Shopper, value: string) =>
    call('PUT', '/referrals/codes/vanity', { customer_id: customer.id, code: value });

  it('gives a referrer one readable code next to the random one', async () => {
    ok(
      await call('POST', '/voucher', {
        name: 'Zima',
        type: 'entire_order',
        reward_value_type: 'percentage',
        reward_value: '10',
        codes: [{ code: 'ZIMA-2026' }],
        channel_listings: [{ channel_id: channelId }],
      }),
      201,
    );
    const first = ok<{ code: string; is_vanity: boolean; customer: { email: string } }>(
      await vanity(anna, 'anna-fit'),
    );
    expect(first).toMatchObject({
      code: 'ANNA-FIT',
      is_vanity: true,
      customer: { email: 'anna+x@gmail.com' },
    });
    expect((await meOf(anna)).code).toBe('ANNA-FIT');
    const other = await register('vedran@example.com', 'Vedran');
    expect(code(await vanity(other, 'Anna-Fit'))).toBe('REFERRAL_CODE_TAKEN');
    expect(code(await vanity(other, 'zima-2026'))).toBe('REFERRAL_CODE_TAKEN');
    expect(code(await vanity(other, 'admin'))).toBe('REFERRAL_CODE_TAKEN');

    ok(await vanity(anna, 'ANNA-GYM'));
    expect(code(await apply(other, 'ANNA-FIT'))).toBe('REFERRAL_CODE_INVALID');
    ok(await vanity(anna, 'ANNA-FIT'));
    const signups = (await meOf(anna)).stats.signups;
    ok(await apply(other, 'anna-fit'));
    // The random code still works and the counts cover every code.
    const random = await register('goran@example.com', 'Goran');
    ok(await apply(random, annaCode));
    expect((await meOf(anna)).stats.signups).toBe(signups + 2);
  });

  it('adds a referral without the fraud hold, under the same rules', async () => {
    const friend = await register('mia@mailinator.com', 'Mia');
    const add = (body: Json) =>
      call('POST', '/referrals', {
        referrer_customer_id: anna.id,
        referee_customer_id: friend.id,
        skip_fraud: true,
        ...body,
      });
    expect(errorOf(await add({}))).toMatchObject({ code: 'INVALID', field: 'channel_id' });
    expect(code(await add({ referee_customer_id: anna.id, channel_id: channelId }))).toBe(
      'REFERRAL_SELF_REFERRAL',
    );
    const added = ok<Referral>(await add({ channel_id: channelId }), 201);
    expect(added).toMatchObject({
      source: 'admin',
      status: 'pending',
      fraud_score: 0,
      referee_store_credit: { amount: '5.00' },
    });
    expect(code(await add({ channel_id: channelId }))).toBe('REFERRAL_ALREADY_REFERRED');
    await work('paid', order(friend.id, '120.00'));
    expect((await referralOf(friend.id)).status).toBe('awaiting_qualification');
  });

  it('filters, sorts and rejects with the unused welcome code turned off', async () => {
    const voucher = async (activate: boolean) =>
      ok<{ id: string }>(
        await call('POST', '/voucher', {
          name: 'Dobrodošli',
          type: 'entire_order',
          reward_value_type: 'percentage',
          reward_value: '10',
          channel_listings: [{ channel_id: channelId }],
          activate,
        }),
        201,
      );
    const draft = await voucher(false);
    const refused = await call('PATCH', '/referrals/program', {
      referee_reward: { type: 'voucher', voucher_template_id: draft.id, validity_days: 30 },
    });
    expect(errorOf(refused)?.field).toBe('referee_reward.voucher_template_id');
    const template = await voucher(true);
    ok(
      await call('PATCH', '/referrals/program', {
        referee_reward: { type: 'voucher', voucher_template_id: template.id, validity_days: 30 },
      }),
    );
    const friend = await register('tea@example.com', 'Tea');
    const applied = ok<{ referee_voucher_code: string }>(await apply(friend, annaCode));
    expect(applied.referee_voucher_code).toBeTruthy();
    // The friend finds the code again on their own page.
    expect((await meOf(friend)).welcome).toMatchObject({
      reward: { type: 'voucher', validity_days: 30 },
      voucher_code: applied.referee_voucher_code,
    });
    const referral = await referralOf(friend.id);
    expect(referral.referee_voucher_code_id).toMatch(/^vcc_/);
    const rejected = ok<Referral & { referee_voucher_revoked: boolean }>(
      await call('POST', `/referrals/${referral.id}/reject`, {
        reason: 'fraud',
        revoke_referee_voucher: true,
      }),
    );
    expect(rejected).toMatchObject({ rejected_reason: 'fraud', referee_voucher_revoked: true });
    expect((await meOf(friend)).welcome).toBeNull();
    const codes = ok<{ items: { code: string; is_active: boolean }[] }>(
      await call('GET', `/voucher/${template.id}/codes`),
    );
    expect(codes.items.find((item) => item.code === applied.referee_voucher_code)?.is_active).toBe(
      false,
    );

    const list = async (query: string) =>
      ok<{ items: Referral[] }>(await call('GET', `/referrals?${query}`)).items;
    expect((await list('source=admin')).map((item) => item.source)).toEqual(['admin']);
    const scored = await list(
      `min_fraud_score=1&sort=${encodeURIComponent('[{"field":"fraud_score","direction":"desc"}]')}`,
    );
    expect(scored.length).toBeGreaterThan(0);
    expect(scored.map((item) => item.fraud_score)).toEqual(
      scored.map((item) => item.fraud_score).sort((a, b) => b - a),
    );
    expect(await list(`created_from=${new Date(Date.now() + DAY).toISOString()}`)).toEqual([]);
  });
});

describe('F20.11 fraud signals of the first order (§8.11)', () => {
  it('finds the referrer’s address and an order paid with gift cards only', async () => {
    ok(
      await sf('/customer/me/addresses', anna.token, {
        first_name: 'Anna',
        last_name: 'Anić',
        street_address_1: 'Đure Đakovića 12',
        city: 'Sarajevo',
        postal_code: '71000',
        country: 'BA',
      }),
      201,
    );
    ok(
      await call('PATCH', '/referrals/program', {
        referee_reward: { type: 'none' },
        fraud_settings: {
          block_disposable_email: true,
          normalize_email: true,
          checks: {},
          velocity: { max_referrals_per_referrer_per_day: 1000 },
          weights: { same_address: 30, gift_card_only_payment: 15 },
          hold_threshold: 40,
          reject_threshold: 90,
          auto_reject: false,
        },
      }),
    );
    const near = await register('luka@example.com', 'Luka');
    ok(await apply(near, annaCode));
    await work(
      'paid',
      order(near.id, '1000.00', {
        shipping_address: {
          street_address_1: 'DURE DAKOVICA, 12',
          postal_code: '71 000',
          country: 'BA',
        } as Order['shipping_address'],
        payment: { gift_card_tender: '900.00', store_credit_tender: '100.00' } as Order['payment'],
      }),
    );
    const held = await referralOf(near.id);
    expect(held).toMatchObject({ status: 'on_hold', fraud_score: 45 });
    expect(held.fraud_signals.map((signal) => signal.signal).sort()).toEqual([
      'gift_card_only_payment',
      'same_address',
    ]);
    const far = await register('ema@example.com', 'Ema');
    ok(await apply(far, annaCode));
    await work(
      'paid',
      order(far.id, '1000.00', {
        shipping_address: {
          street_address_1: 'Titova 1',
          postal_code: '71000',
          country: 'BA',
        } as Order['shipping_address'],
      }),
    );
    expect(await referralOf(far.id)).toMatchObject({
      status: 'awaiting_qualification',
      fraud_score: 0,
    });
  });
});

describe('F20.11 invitations by e-mail', () => {
  const invite = (shopper: Shopper, emails: string[], message?: string) =>
    sf('/referrals/me/invites', shopper.token, {
      channel: channelId,
      emails,
      ...(message ? { message } : {}),
    });
  const sent = async () =>
    (
      await app.inEnvironment(() =>
        db
          .select()
          .from(schema.message)
          .where(sql`notification_key = 'referral.invitation'`),
      )
    ).length;

  it('sends them only when the program allows it, without links', async () => {
    expect((await meOf(anna)).invites).toEqual({ enabled: false, remaining_today: 0 });
    expect(code(await invite(anna, ['x1@example.com']))).toBe('REFERRAL_PROGRAM_INACTIVE');
    ok(await call('PATCH', '/referrals/program', { allow_invites_by_email: true }));
    expect(code(await invite(anna, ['x1@example.com'], 'Vidi https://zlo.example'))).toBe(
      'INVALID',
    );
    expect(await sent()).toBe(0);
  });

  it('invites a friend once in 30 days, up to 10 a day', async () => {
    const friends = ['x1@example.com', 'X1@example.com', 'x2@example.com', 'anna@gmail.com'];
    const first = ok<{ remaining_today: number }>(await invite(anna, friends, 'Treniraj sa mnom'));
    expect(first.remaining_today).toBe(8);
    expect(await sent()).toBe(2);
    // Again, and from someone else: the answer is the same, no second e-mail goes out.
    expect(ok<{ remaining_today: number }>(await invite(anna, ['x1@example.com']))).toMatchObject({
      remaining_today: 7,
    });
    const other = await register('nedim@example.com', 'Nedim');
    ok(await invite(other, ['x2@example.com']));
    expect(await sent()).toBe(2);
    ok(
      await invite(
        anna,
        ['y1', 'y2', 'y3', 'y4', 'y5'].map((name) => `${name}@example.com`),
      ),
    );
    expect(
      code(
        await invite(
          anna,
          ['z1', 'z2', 'z3'].map((name) => `${name}@example.com`),
        ),
      ),
    ).toBe('REFERRAL_INVITE_LIMIT');
    expect(await sent()).toBe(7);
    expect((await meOf(anna)).invites).toEqual({ enabled: true, remaining_today: 2 });
    const stored = await app.inEnvironment(() => db.select().from(schema.referralInvitation));
    expect(JSON.stringify(stored)).not.toContain('@');

    const friend = await register('x1@example.com', 'Iks', annaCode);
    expect((await referralOf(friend.id)).source).toBe('email_invite');
  });
});
