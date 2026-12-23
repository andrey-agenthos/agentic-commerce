import { MemoryAbuseStore } from '@commerce/auth';
import { decodePublicId, encodePublicId } from '@commerce/contracts';
import { db, newId, runInScope, schema, sql } from '@commerce/db';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { generateToken } from '../src/api-keys/token.js';
import { DiscountRefundCredits } from '../src/discounts/refund-credits.js';
import { commitDiscounts, releaseOrder } from '../src/discounts/redemptions.js';
import {
  applyStoreCreditTender,
  creditStoreCredit,
  storeCreditExpiry,
} from '../src/discounts/store-credit.js';
import { errorOf, startCatalogApp, type CatalogApp, type Json } from './support/catalog-app.js';

/**
 * F13.14 store credit: FIFO lots by expiry (AC-F13-35), reversal of a cancelled order's gift card
 * and store credit tenders (AC-F13-34), the approval threshold (AC-F13-36), adjustments, freeze /
 * close, lot expiry, gift card conversion, the liability report, the F15 tender, the F18 refund
 * port and the shopper's storefront view.
 */

let app: CatalogApp;
let admin: string;
let support: string;
let pk: string;
let pl: { uuid: string; id: string };
let ipSequence = 0;
const PASSWORD = 'Plavi konj 2026!';

type Result = { status: number; body: Json };
type Txn = {
  id: string;
  type: string;
  source: string;
  amount: string;
  balance_after: string;
  lot_remaining: string | null;
  lot_expires_at: string | null;
  lot_allocations: { credit_transaction_id: string; amount: string }[];
  reverses_transaction_id: string | null;
};
type Account = {
  id: string;
  balance: string;
  status: string;
  version: number;
  lifetime_credited: string;
  lifetime_debited: string;
  next_expiry_at: string | null;
  open_lots: { transaction_id: string; remaining: string; expires_at: string | null }[];
};

const call = (method: 'GET' | 'POST' | 'PATCH' | 'DELETE', url: string, body?: Json) =>
  app.call(admin, method, url, body);
// eslint-disable-next-line @typescript-eslint/no-unnecessary-type-parameters -- the caller names the body shape
const ok = <T>(result: Result, status = 200): T => {
  expect(result.status, JSON.stringify(result.body)).toBe(status);
  return result.body as unknown as T;
};
const raw = (prefix: string, id: string) => decodePublicId(prefix, id) as string;

let sequence = 0;
const newEmail = () => `sc.${String((sequence += 1))}.${String(Date.now())}@example.com`;

async function customer(): Promise<{ id: string; uuid: string }> {
  const made = ok<{ id: string }>(await call('POST', '/customer', { email: newEmail() }), 201);
  return { id: made.id, uuid: raw('cus', made.id) };
}

const credit = (body: Json) => call('POST', '/store-credit/credit', { currency: 'PLN', ...body });
const account = (customerId: string, currency = 'PLN') =>
  call('GET', `/store-credit-account/${customerId}:${currency}`);

/** Σ ledger amounts of an account (BR-F13-45). */
const ledgerSum = (accountId: string) =>
  app
    .inEnvironment(() =>
      db.execute<{ total: string }>(
        sql`select coalesce(sum(amount), 0)::text as total from store_credit_transaction where account_id = ${raw('sca', accountId)}`,
      ),
    )
    .then((rows) => Number(rows.rows[0]?.total));

async function sf(path: string, token?: string, body?: Json, method: 'GET' | 'POST' = 'POST') {
  const response = await app.app.inject({
    method,
    url: `/storefront/api${path}`,
    remoteAddress: `198.51.100.${String((ipSequence += 1) % 250)}`,
    headers: {
      host: '127.0.0.1',
      authorization: `Bearer ${pk}`,
      ...(token ? { 'x-customer-token': token } : {}),
    },
    ...(body === undefined ? {} : { payload: body }),
  });
  return { status: response.statusCode, body: response.json<Json>() };
}

async function publishable(): Promise<string> {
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
  return generated.token;
}

const commit = (input: {
  orderId: string;
  storeCredit?: { customerId: string; amount: bigint };
  giftCards?: { giftCardId: string; amount: bigint }[];
}) =>
  app.inEnvironment(() =>
    commitDiscounts({
      checkoutId: newId(),
      channelId: pl.uuid,
      currency: 'PLN',
      customer: null,
      applied: [],
      codeIds: [],
      now: new Date(),
      ...input,
    }),
  );

const failure = (promise: Promise<unknown>) =>
  promise.then(
    () => 'no error',
    (error: unknown) => (error as { items: { code: string }[] }).items[0]?.code,
  );

beforeAll(async () => {
  app = await startCatalogApp({
    slug: 'discount-store-credit',
    discounts: { abuse: new MemoryAbuseStore(), balanceCheckFloorMs: 0 },
  });
  pl = await app.seedChannel('PL', 'PLN');
  admin = await app.seedKey([
    'store_credit:read',
    'store_credit:write',
    'store_credit:approve',
    'gift_cards:read',
    'gift_cards:write',
    'gift_cards:adjust_balance',
    'customers:read',
    'customers:write',
    'analytics:read',
    'discounts:read',
    'discounts:write',
    'settings:write',
  ]);
  support = await app.seedKey(['store_credit:read', 'store_credit:write', 'customers:read']);
  pk = await publishable();
  ok(
    await call('PATCH', '/discount-settings', {
      store_credit_adjust_approval_threshold: { PLN: '500.00' },
    }),
  );
}, 180_000);
afterAll(() => app.stop());

describe('credits and the ledger', () => {
  it('opens the account on first credit, keeps lots and is idempotent (BR-F13-42, BR-F13-45)', async () => {
    const who = await customer();
    const first = ok<Txn>(
      await credit({
        customer_id: who.id,
        amount: '20.00',
        reason_code: 'late_delivery',
        customer_visible_note: 'Sorry for the delay',
        idempotency_key: 'goodwill-1',
      }),
    );
    expect(first).toMatchObject({
      type: 'credit',
      source: 'goodwill',
      amount: '20.0000',
      balance_after: '20.0000',
      lot_remaining: '20.0000',
      lot_expires_at: null,
    });
    const again = ok<Txn>(
      await credit({
        customer_id: who.id,
        amount: '20.00',
        reason_code: 'late_delivery',
        idempotency_key: 'goodwill-1',
      }),
    );
    expect(again.id).toBe(first.id);
    const got = ok<Account>(await account(who.id));
    expect(got).toMatchObject({ balance: '20.0000', status: 'active' });
    expect(got.open_lots).toHaveLength(1);
    expect(await ledgerSum(got.id)).toBe(20);
    const events = (await app.eventsOf('store_credit.credited')).map((row) => row.data as Json);
    expect(events.some((data) => data['transaction_id'] === first.id)).toBe(true);
  });

  it('validates the reason code, currency and customer', async () => {
    const who = await customer();
    expect(errorOf(await credit({ customer_id: who.id, amount: '5' }))?.code).toBe('INVALID');
    expect(
      errorOf(await credit({ customer_id: who.id, amount: '5', reason_code: 'nope' }))?.details,
    ).toMatchObject({ reason: 'unknown_reason_code' });
    expect(
      errorOf(
        await credit({ customer_id: who.id, amount: '5', reason_code: 'other', currency: 'EUR' }),
      )?.details,
    ).toMatchObject({ reason: 'no_channel_with_currency' });
    expect(
      (await credit({ customer_id: 'cus_missing', amount: '5', reason_code: 'other' })).status,
    ).toBe(404);
  });

  it('needs store_credit:approve above the threshold (AC-F13-36)', async () => {
    const who = await customer();
    const denied = await app.call(support, 'POST', '/store-credit/credit', {
      customer_id: who.id,
      currency: 'PLN',
      amount: '600.00',
      reason_code: 'service_recovery',
    });
    expect(denied.status).toBe(403);
    expect(errorOf(denied)).toMatchObject({
      code: 'PERMISSION_DENIED',
      details: { required: 'store_credit:approve' },
    });
    ok(
      await app.call(support, 'POST', '/store-credit/credit', {
        customer_id: who.id,
        currency: 'PLN',
        amount: '400.00',
        reason_code: 'service_recovery',
      }),
    );
    ok(await credit({ customer_id: who.id, amount: '600.00', reason_code: 'service_recovery' }));
  });
});

describe('spending, cancellation and refunds', () => {
  it('debits lots FIFO by expiry (AC-F13-35)', async () => {
    const who = await customer();
    const january = ok<Txn>(
      await credit({
        customer_id: who.id,
        amount: '20.00',
        reason_code: 'other',
        expires_at: new Date(Date.now() + 30 * 86_400_000).toISOString(),
      }),
    );
    const open = ok<Txn>(
      await credit({
        customer_id: who.id,
        amount: '50.00',
        reason_code: 'other',
        expires_at: null,
      }),
    );
    const orderId = newId();
    const result = await commit({
      orderId,
      storeCredit: { customerId: who.uuid, amount: 300_000n },
    });
    expect(result.store_credit_transaction_id).not.toBeNull();
    const debit = ok<{ items: Txn[] }>(
      await call(
        'GET',
        `/store-credit-transaction?filter=${encodeURIComponent(JSON.stringify({ and: [{ customer_id: { eq: who.id } }, { type: { eq: 'debit' } }] }))}`,
      ),
    ).items[0];
    expect(debit).toMatchObject({ amount: '-30.0000', balance_after: '40.0000' });
    expect(debit?.lot_allocations).toEqual([
      { credit_transaction_id: january.id, amount: '20.0000' },
      { credit_transaction_id: open.id, amount: '10.0000' },
    ]);
    const got = ok<Account>(await account(who.id));
    expect(got.open_lots).toEqual([
      expect.objectContaining({ transaction_id: open.id, remaining: '40.0000' }),
    ]);
    expect(got.lifetime_debited).toBe('30.0000');
    expect(got.next_expiry_at).toBeNull();

    // Idempotent per order; a second order cannot overspend.
    await commit({ orderId, storeCredit: { customerId: who.uuid, amount: 300_000n } });
    expect(
      await failure(
        commit({ orderId: newId(), storeCredit: { customerId: who.uuid, amount: 500_000n } }),
      ),
    ).toBe('STORE_CREDIT_INSUFFICIENT');
  });

  it('reverses gift card and store credit tenders of a cancelled order (AC-F13-34)', async () => {
    const who = await customer();
    const card = ok<{ id: string }>(
      await call('POST', '/gift-card', { currency: 'PLN', initial_balance: '50.00' }),
      201,
    );
    const lot = ok<Txn>(
      await credit({
        customer_id: who.id,
        amount: '30.00',
        reason_code: 'other',
        expires_at: new Date(Date.now() + 90 * 86_400_000).toISOString(),
      }),
    );
    const orderId = newId();
    await commit({
      orderId,
      giftCards: [{ giftCardId: raw('gc', card.id), amount: 500_000n }],
      storeCredit: { customerId: who.uuid, amount: 300_000n },
    });
    expect(ok<Account>(await account(who.id)).balance).toBe('0.0000');

    await app.inEnvironment(() => releaseOrder(orderId, 'order_cancelled'));
    await app.inEnvironment(() => releaseOrder(orderId, 'order_cancelled'));
    const cardAfter = ok<{ current_balance: string }>(await call('GET', `/gift-card/${card.id}`));
    expect(cardAfter.current_balance).toBe('50.0000');
    const after = ok<Account>(await account(who.id));
    expect(after.balance).toBe('30.0000');
    // Back to the original lot, with its expiry.
    expect(after.open_lots).toEqual([
      expect.objectContaining({ transaction_id: lot.id, remaining: '30.0000' }),
    ]);
    const reversals = ok<{ items: Txn[] }>(
      await call(
        'GET',
        `/store-credit-transaction?filter=${encodeURIComponent(JSON.stringify({ and: [{ account_id: { eq: after.id } }, { type: { eq: 'reversal' } }] }))}`,
      ),
    ).items;
    expect(reversals).toHaveLength(1);
    expect(reversals[0]).toMatchObject({
      source: 'order_cancellation',
      amount: '30.0000',
      lot_remaining: null,
      lot_allocations: [{ credit_transaction_id: lot.id, amount: '30.0000' }],
    });
    expect(await ledgerSum(after.id)).toBe(30);
  });

  it('serves the F18 refund port: store credit and the original gift card', async () => {
    const who = await customer();
    const port = new DiscountRefundCredits();
    const context = { requestId: 'test', principal: { actor: { type: 'system', id: null } } };
    const orderId = newId();
    const refundId = newId();
    const made = await app.inEnvironment(() =>
      port.creditStoreCredit(context, {
        orderId,
        orderRefundId: refundId,
        customerId: who.uuid,
        currency: 'PLN',
        amount: 125_000n,
        source: 'refund',
      }),
    );
    const repeat = await app.inEnvironment(() =>
      port.creditStoreCredit(context, {
        orderId,
        orderRefundId: refundId,
        customerId: who.uuid,
        currency: 'PLN',
        amount: 125_000n,
        source: 'refund',
      }),
    );
    expect(repeat.transactionId).toBe(made.transactionId);
    expect(ok<Account>(await account(who.id)).balance).toBe('12.5000');

    const card = ok<{ id: string }>(
      await call('POST', '/gift-card', { currency: 'PLN', initial_balance: '40.00' }),
      201,
    );
    const paid = newId();
    await commit({
      orderId: paid,
      giftCards: [{ giftCardId: raw('gc', card.id), amount: 400_000n }],
    });
    const back = await app.inEnvironment(() =>
      port.refundToGiftCard(context, {
        orderId: paid,
        orderRefundId: newId(),
        currency: 'PLN',
        amount: 150_000n,
        target: 'original',
        customerId: null,
        email: null,
      }),
    );
    expect(back.giftCardId).toBe(raw('gc', card.id));
    expect(
      ok<{ current_balance: string }>(await call('GET', `/gift-card/${card.id}`)).current_balance,
    ).toBe('15.0000');
    // `new`: gift_card.issue_for_refund (F13.13), idempotent per refund.
    const newCardRefund = newId();
    const issue = () =>
      app.inEnvironment(() =>
        port.refundToGiftCard(context, {
          orderId: paid,
          orderRefundId: newCardRefund,
          currency: 'PLN',
          amount: 10_000n,
          target: 'new',
          customerId: null,
          email: 'buyer@example.com',
        }),
      );
    const fresh = await issue();
    expect(fresh.giftCardId).not.toBe(raw('gc', card.id));
    expect((await issue()).giftCardId).toBe(fresh.giftCardId);
    expect(
      ok<{ current_balance: string; source: string; is_promotional: boolean }>(
        await call('GET', `/gift-card/${encodePublicId('gc', fresh.giftCardId)}`),
      ),
    ).toMatchObject({ current_balance: '1.0000', source: 'refund', is_promotional: false });
  });

  it('applies the tender after gift cards (§8.11.3) and refuses frozen accounts (§13 E25)', async () => {
    const who = await customer();
    ok(await credit({ customer_id: who.id, amount: '25.00', reason_code: 'other' }));
    const tender = await app.inEnvironment(() =>
      applyStoreCreditTender({
        customerId: who.uuid,
        currency: 'PLN',
        due: 400_000n,
        requested: null,
        now: new Date(),
      }),
    );
    expect(tender).toMatchObject({ amount: 250_000n, amount_due: 150_000n, inactive_reason: null });
    const capped = await app.inEnvironment(() =>
      applyStoreCreditTender({
        customerId: who.uuid,
        currency: 'PLN',
        due: 400_000n,
        requested: 100_000n,
        now: new Date(),
      }),
    );
    expect(capped.amount).toBe(100_000n);
    const anonymous = await app.inEnvironment(() =>
      applyStoreCreditTender({
        customerId: null,
        currency: 'PLN',
        due: 400_000n,
        requested: null,
        now: new Date(),
      }),
    );
    expect(anonymous.inactive_reason).toBe('not_signed_in');

    const acct = ok<Account>(await account(who.id));
    const frozen = ok<Account>(
      await call('POST', `/store-credit-account/${acct.id}/freeze`, { reason: 'fraud review' }),
    );
    expect(frozen.status).toBe('frozen');
    expect(
      (
        await app.inEnvironment(() =>
          applyStoreCreditTender({
            customerId: who.uuid,
            currency: 'PLN',
            due: 400_000n,
            requested: null,
            now: new Date(),
          }),
        )
      ).inactive_reason,
    ).toBe('frozen');
    expect(
      await failure(
        commit({ orderId: newId(), storeCredit: { customerId: who.uuid, amount: 1n } }),
      ),
    ).toBe('STORE_CREDIT_ACCOUNT_FROZEN');
    expect(
      errorOf(await call('POST', `/store-credit-account/${acct.id}/freeze`, { reason: 'again' }))
        ?.code,
    ).toBe('STATE_TRANSITION');
    ok(await call('POST', `/store-credit-account/${acct.id}/unfreeze`, { reason: 'cleared' }));
    expect((await app.eventsOf('store_credit.account_updated')).length).toBeGreaterThanOrEqual(2);
  });
});

describe('adjustments, closing, expiry and conversion', () => {
  it('adjusts up and down, never below zero, and closes only at zero', async () => {
    const who = await customer();
    ok(await credit({ customer_id: who.id, amount: '10.00', reason_code: 'other' }));
    const acct = ok<Account>(await account(who.id));
    const up = ok<Txn>(
      await call('POST', `/store-credit-account/${acct.id}/adjust`, {
        amount: '5.00',
        reason_code: 'price_match',
      }),
    );
    expect(up).toMatchObject({ type: 'adjustment', amount: '5.0000', lot_remaining: '5.0000' });
    expect(
      errorOf(
        await call('POST', `/store-credit-account/${acct.id}/adjust`, {
          amount: '-16.00',
          reason_code: 'other',
        }),
      )?.code,
    ).toBe('STORE_CREDIT_NEGATIVE_BALANCE');
    expect(
      errorOf(await call('POST', `/store-credit-account/${acct.id}/close`, { reason: 'x' }))?.code,
    ).toBe('STORE_CREDIT_NONZERO_BALANCE');
    const down = ok<Txn>(
      await call('POST', `/store-credit-account/${acct.id}/adjust`, {
        amount: '-15.00',
        reason_code: 'other',
      }),
    );
    expect(down).toMatchObject({ amount: '-15.0000', balance_after: '0.0000' });
    const denied = await app.call(support, 'POST', `/store-credit-account/${acct.id}/adjust`, {
      amount: '501.00',
      reason_code: 'other',
    });
    expect(errorOf(denied)?.code).toBe('PERMISSION_DENIED');
    const closed = ok<Account>(
      await call('POST', `/store-credit-account/${acct.id}/close`, { reason: 'customer asked' }),
    );
    expect(closed.status).toBe('closed');
    expect(
      errorOf(await credit({ customer_id: who.id, amount: '1.00', reason_code: 'other' }))?.code,
    ).toBe('STATE_TRANSITION');
  });

  it('expires lots past their expiry and reports the liability (§8.15, §8.11.7)', async () => {
    const who = await customer();
    const past = new Date(Date.now() - 60_000);
    await app.inEnvironment(() =>
      creditStoreCredit({
        customerId: who.uuid,
        currency: 'PLN',
        amount: 70_000n,
        source: 'promotion',
        expiresAt: new Date(Date.now() - 1000),
        now: new Date(Date.now() - 3_600_000),
      }),
    );
    ok(await credit({ customer_id: who.id, amount: '3.00', reason_code: 'other' }));
    const before = ok<{ rows: { currency: string; outstanding: string; expired: string }[] }>(
      await call('POST', '/store-credit/liability-report', { currency: 'PLN' }),
    ).rows[0];
    const expired = await storeCreditExpiry().tick();
    expect(expired).toBeGreaterThanOrEqual(1);
    const acct = ok<Account>(await account(who.id));
    expect(acct.balance).toBe('3.0000');
    expect(await ledgerSum(acct.id)).toBe(3);
    const after = ok<{ rows: { currency: string; outstanding: string; expired: string }[] }>(
      await call('POST', '/store-credit/liability-report', { currency: 'PLN' }),
    ).rows[0];
    expect(Number(after?.outstanding)).toBeCloseTo(Number(before?.outstanding) - 7, 4);
    expect(Number(after?.expired)).toBeGreaterThanOrEqual(7);
    // As of before the credits: the expired lot was still outstanding then.
    const earlier = ok<{ rows: { outstanding: string }[] }>(
      await call('POST', '/store-credit/liability-report', {
        currency: 'PLN',
        as_of: past.toISOString(),
      }),
    ).rows[0];
    expect(Number(earlier?.outstanding)).toBeGreaterThan(0);
  });

  it('converts a gift card balance to store credit', async () => {
    const who = await customer();
    const card = ok<{ id: string }>(
      await call('POST', '/gift-card', { currency: 'PLN', initial_balance: '33.00' }),
      201,
    );
    const converted = ok<{ transaction: Txn; gift_card: { current_balance: string } }>(
      await call('POST', '/store-credit/convert-gift-card', {
        gift_card_id: card.id,
        customer_id: who.id,
      }),
    );
    expect(converted.gift_card.current_balance).toBe('0.0000');
    expect(converted.transaction).toMatchObject({
      source: 'gift_card_conversion',
      amount: '33.0000',
    });
    expect(ok<Account>(await account(who.id)).balance).toBe('33.0000');
    expect(
      errorOf(
        await call('POST', '/store-credit/convert-gift-card', {
          gift_card_id: card.id,
          customer_id: who.id,
        }),
      )?.code,
    ).toBe('STATE_TRANSITION');
  });
});

describe('storefront (§9.7 customer.store_credit)', () => {
  it('shows the signed-in shopper their balance and customer-visible history', async () => {
    expect(errorOf(await sf('/customer/store-credit', undefined, undefined, 'GET'))?.code).toBe(
      'CUSTOMER_TOKEN_INVALID',
    );
    const email = newEmail();
    const made = ok<{ customer: { id: string } }>(
      await sf('/customer/register', undefined, { email, password: PASSWORD, channel: pl.id }),
    );
    const requested = (await app.eventsOf('customer.confirmation_requested'))
      .map((row) => row.data as Json)
      .find((data) => data['customer_id'] === made.customer.id || data['id'] === made.customer.id);
    const confirmed = ok<{ tokens: { token: string } }>(
      await sf('/customer/confirm-account', undefined, { token: requested?.['token'] }),
    );
    ok(
      await credit({
        customer_id: made.customer.id,
        amount: '12.00',
        reason_code: 'late_delivery',
        customer_visible_note: 'Thanks for waiting',
        note: 'internal only',
        expires_at: new Date(Date.now() + 10 * 86_400_000).toISOString(),
      }),
    );
    const mine = ok<{
      accounts: { currency: string; balance: string; next_expiry: { amount: string } | null }[];
      transactions: Json[];
    }>(await sf('/customer/store-credit', confirmed.tokens.token, undefined, 'GET'));
    expect(mine.accounts).toEqual([
      expect.objectContaining({
        currency: 'PLN',
        balance: '12.0000',
        next_expiry: expect.objectContaining({ amount: '12.0000' }) as unknown,
      }),
    ]);
    expect(mine.transactions[0]).toMatchObject({ note: 'Thanks for waiting', amount: '12.0000' });
    expect(JSON.stringify(mine)).not.toContain('internal only');
  });
});
