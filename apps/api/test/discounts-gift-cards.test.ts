import { MemoryAbuseStore } from '@commerce/auth';
import { decodePublicId } from '@commerce/contracts';
import { db, newId, runInScope, schema, sql } from '@commerce/db';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { generateToken } from '../src/api-keys/token.js';
import { applyGiftCardTenders } from '../src/discounts/gift-cards.js';
import { commitDiscounts, releaseOrder } from '../src/discounts/redemptions.js';
import { errorOf, startCatalogApp, type CatalogApp, type Json } from './support/catalog-app.js';

/**
 * F13.12 gift cards: issuing with the plaintext code once and reveal under its permission
 * (AC-F13-30), lookup by code, the ledger and balance adjustments, status transitions and delete,
 * tender application and the debit at order creation (AC-F13-31), credit back on cancellation
 * (AC-F13-34, gift card part), the storefront balance check with its IP limit (AC-F13-32) and PIN
 * lock, the minimum expiry guard (BR-F13-41) and the gift card path of `discount.validate_code`.
 */

let app: CatalogApp;
let admin: string;
let support: string;
let pk: string;
let pl: { uuid: string; id: string };
let ipSequence = 0;

type Card = {
  id: string;
  code?: string;
  pin?: string | null;
  masked_code: string;
  code_last4: string;
  current_balance: string;
  status: string;
  version: number;
  has_pin: boolean;
  expires_at: string | null;
  recent_events?: { type: string; balance_delta: string | null }[];
};

const call = (method: 'GET' | 'POST' | 'PATCH' | 'DELETE', url: string, body?: Json) =>
  app.call(admin, method, url, body);
// eslint-disable-next-line @typescript-eslint/no-unnecessary-type-parameters -- the caller names the body shape
const ok = <T>(result: { status: number; body: Json }, status = 200): T => {
  expect(result.status, JSON.stringify(result.body)).toBe(status);
  return result.body as unknown as T;
};
const uuidOf = (id: string) => decodePublicId('gc', id) as string;

const issue = async (body: Json = {}): Promise<Card> =>
  ok<Card>(
    await call('POST', '/gift-card', { currency: 'PLN', initial_balance: '100.00', ...body }),
    201,
  );

async function balanceCheck(body: Json, ip?: string) {
  const response = await app.app.inject({
    method: 'POST',
    url: '/storefront/api/gift-card/check-balance',
    remoteAddress: ip ?? `198.51.100.${String((ipSequence += 1) % 250)}`,
    headers: { host: '127.0.0.1', authorization: `Bearer ${pk}` },
    payload: body,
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

/** Σ balance deltas of the ledger (BR-F13-40). */
const ledgerSum = (cardId: string) =>
  app
    .inEnvironment(() =>
      db.execute<{ total: string }>(
        sql`select coalesce(sum(balance_delta_amount), 0)::text as total from gift_card_event where gift_card_id = ${uuidOf(cardId)}`,
      ),
    )
    .then((rows) => Number(rows.rows[0]?.total));

beforeAll(async () => {
  app = await startCatalogApp({
    slug: 'discount-gift-cards',
    discounts: { abuse: new MemoryAbuseStore(), balanceCheckFloorMs: 0 },
  });
  pl = await app.seedChannel('PL', 'PLN');
  await app.seedChannel('BA', 'BAM');
  admin = await app.seedKey([
    'gift_cards:read',
    'gift_cards:write',
    'gift_cards:adjust_balance',
    'gift_cards:reveal_code',
    'gift_cards:delete',
    'gift_cards:export',
    'discounts:read',
    'discounts:write',
    'checkouts:write',
    'settings:write',
  ]);
  support = await app.seedKey(['gift_cards:read', 'gift_cards:write']);
  pk = await publishable();
}, 180_000);
afterAll(() => app.stop());

describe('issuing and reading', () => {
  it('returns the plaintext code once and reveals it only with the permission (AC-F13-30)', async () => {
    const card = await issue({ tags: ['xmas'], issued_to_email: 'anna@example.com' });
    expect(card.code).toMatch(/^[0-9A-Z]{4}(-[0-9A-Z]{4}){3}$/);
    expect(card.code_last4).toBe(card.code?.slice(-4));
    expect(card.masked_code).toBe(`•••• •••• •••• ${card.code_last4}`);
    expect(card.current_balance).toBe('100.0000');
    expect(card.version).toBe(1);

    const got = ok<Card & Json>(await call('GET', `/gift-card/${card.id}`));
    expect(got['code']).toBeUndefined();
    expect(got.code_last4).toBe(card.code_last4);
    expect(got.recent_events?.map((event) => event.type)).toEqual(['issued']);
    expect(got.recent_events?.[0]?.balance_delta).toBe('100.0000');

    const denied = await app.call(support, 'POST', `/gift-card/${card.id}/reveal-code`, {
      reason: 'customer lost the email',
    });
    expect(denied.status).toBe(403);
    expect(errorOf(denied)?.code).toBe('PERMISSION_DENIED');

    const revealed = ok<{ code: string }>(
      await call('POST', `/gift-card/${card.id}/reveal-code`, {
        reason: 'customer lost the email',
      }),
    );
    expect(revealed.code).toBe(card.code);
    const events = ok<{ items: { type: string; reason: string | null }[] }>(
      await call('GET', `/gift-card/${card.id}/events`),
    );
    expect(events.items[0]).toMatchObject({
      type: 'code_revealed',
      reason: 'customer lost the email',
    });
    const audits = await app.inEnvironment(() =>
      db
        .select()
        .from(schema.auditLogEntry)
        .where(sql`${schema.auditLogEntry.operation} = 'gift_card.reveal_code'`),
    );
    expect(audits).toHaveLength(1);

    const issued = await app.eventsOf('gift_card.issued');
    expect(JSON.stringify(issued.at(-1)?.data)).not.toContain(card.code ?? '');
  });

  it('finds a card by its code typed loosely and lists it by tag and last four', async () => {
    const card = await issue({ tags: ['Promo-2026'] });
    const typed = (card.code ?? '').toLowerCase().replaceAll('-', ' ').replaceAll('0', 'o');
    const found = ok<Card>(await call('POST', '/gift-card/find-by-code', { code: typed }));
    expect(found.id).toBe(card.id);
    const missing = await call('POST', '/gift-card/find-by-code', { code: 'ZZZZ-ZZZZ-ZZZZ-ZZZZ' });
    expect(errorOf(missing)?.code).toBe('NOT_FOUND');

    const byTag = ok<{ items: Card[] }>(
      await call(
        'GET',
        `/gift-card?filter=${encodeURIComponent(JSON.stringify({ tag: { eq: 'promo-2026' } }))}`,
      ),
    );
    expect(byTag.items.map((item) => item.id)).toEqual([card.id]);
    const bySearch = ok<{ items: Card[] }>(
      await call('GET', `/gift-card?search=${card.code_last4}`),
    );
    expect(bySearch.items.map((item) => item.id)).toContain(card.id);
    const tags = ok<{ items: { name: string; count: number }[] }>(
      await call('GET', '/gift-card-tag?search=promo'),
    );
    expect(tags.items).toEqual([{ name: 'Promo-2026', count: 1 }]);
    const currencies = ok<{ items: string[] }>(await call('GET', '/gift-card-currencies'));
    expect(currencies.items).toEqual(['PLN']);
  });

  it('accepts custom codes of at least 10 characters, once', async () => {
    const short = await call('POST', '/gift-card', {
      currency: 'PLN',
      initial_balance: '10.00',
      code: 'SHORT1',
    });
    expect(errorOf(short)).toMatchObject({ code: 'INVALID', field: 'code' });
    const code = `CUSTOM${String(Date.now()).slice(-8)}`;
    const card = await issue({ code });
    expect(card.code).toBe(code);
    const again = await call('POST', '/gift-card', {
      currency: 'PLN',
      initial_balance: '10.00',
      code,
    });
    expect(errorOf(again)?.code).toBe('UNIQUE');
    const noChannel = await call('POST', '/gift-card', {
      currency: 'EUR',
      initial_balance: '10.00',
    });
    expect(errorOf(noChannel)).toMatchObject({ code: 'INVALID', field: 'currency' });
  });

  it('guards the minimum expiry of non-promotional cards (BR-F13-41)', async () => {
    ok(await call('PATCH', '/discount-settings', { gift_card_min_expiry_months: 60 }));
    try {
      const soon = new Date(Date.now() + 365 * 86_400_000).toISOString();
      const refused = await call('POST', '/gift-card', {
        currency: 'PLN',
        initial_balance: '10.00',
        expires_at: soon,
      });
      expect(errorOf(refused)?.code).toBe('GIFT_CARD_EXPIRY_TOO_SHORT');
      const promo = await issue({ expires_at: soon, is_promotional: true });
      expect(promo.expires_at).toBe(soon);
      const card = await issue();
      const update = await call('PATCH', `/gift-card/${card.id}`, { expires_at: soon });
      expect(errorOf(update)?.code).toBe('GIFT_CARD_EXPIRY_TOO_SHORT');
    } finally {
      ok(await call('PATCH', '/discount-settings', { gift_card_min_expiry_months: null }));
    }
  });
});

describe('ledger and lifecycle', () => {
  it('adjusts the balance with a reason and keeps the ledger equal to it (BR-F13-40)', async () => {
    const card = await issue();
    const lower = ok<Card>(
      await call('POST', `/gift-card/${card.id}/adjust-balance`, {
        delta: '-30.50',
        reason: 'correction',
      }),
    );
    expect(lower.current_balance).toBe('69.5000');
    const set = ok<Card>(
      await call('POST', `/gift-card/${card.id}/adjust-balance`, {
        new_balance: '120.00',
        reason: 'goodwill',
        expected_version: lower.version,
      }),
    );
    expect(set.current_balance).toBe('120.0000');
    expect(await ledgerSum(card.id)).toBe(120);
    const negative = await call('POST', `/gift-card/${card.id}/adjust-balance`, {
      delta: '-500',
      reason: 'oops',
    });
    expect(errorOf(negative)).toMatchObject({
      code: 'INVALID',
      details: { reason: 'negative_balance' },
    });
    const stale = await call('POST', `/gift-card/${card.id}/adjust-balance`, {
      delta: '1',
      reason: 'late',
      expected_version: lower.version,
    });
    expect(errorOf(stale)?.code).toBe('CONFLICT');
    expect((await app.eventsOf('gift_card.balance_changed')).length).toBeGreaterThanOrEqual(3);
  });

  it('deactivates with a reason, activates again and refuses invalid transitions', async () => {
    const card = await issue();
    const off = ok<Card>(
      await call('POST', `/gift-card/${card.id}/deactivate`, { reason: 'reported stolen' }),
    );
    expect(off.status).toBe('deactivated');
    const twice = await call('POST', `/gift-card/${card.id}/deactivate`, { reason: 'again' });
    expect(errorOf(twice)?.code).toBe('STATE_TRANSITION');
    const on = ok<Card>(await call('POST', `/gift-card/${card.id}/activate`, {}));
    expect(on.status).toBe('active');
    const other = await issue();
    const results = ok<{ results: { id: string; ok: boolean; error?: { code: string } }[] }>(
      await call('POST', '/gift-card/bulk-deactivate', {
        ids: [card.id, other.id, 'gc_missing'],
        reason: 'batch recall',
      }),
    );
    expect(results.results.map((result) => result.ok)).toEqual([true, true, false]);
    expect(results.results[2]?.error?.code).toBe('NOT_FOUND');
  });

  it('deletes only unused cards', async () => {
    const unused = await issue();
    ok(await call('DELETE', `/gift-card/${unused.id}`));
    expect(errorOf(await call('GET', `/gift-card/${unused.id}`))?.code).toBe('NOT_FOUND');
    const used = await issue();
    ok(await call('POST', `/gift-card/${used.id}/adjust-balance`, { delta: '-1', reason: 'test' }));
    expect(errorOf(await call('DELETE', `/gift-card/${used.id}`))?.code).toBe('DEPENDENCY');
  });

  it('resets the PIN and adds notes to the timeline', async () => {
    const card = await issue({ require_pin: true });
    expect(card.pin).toMatch(/^\d{4}$/);
    expect(card.has_pin).toBe(true);
    const reset = ok<{ pin: string }>(await call('POST', `/gift-card/${card.id}/reset-pin`, {}));
    expect(reset.pin).toMatch(/^\d{4}$/);
    const note = ok<{ type: string; note: string }>(
      await call('POST', `/gift-card/${card.id}/add-note`, { note: 'Called the customer' }),
    );
    expect(note).toMatchObject({ type: 'note_added', note: 'Called the customer' });
  });
});

describe('liability report (§8.11.7, F13.13)', () => {
  it('sums issued, outstanding and breakage per currency, source and month', async () => {
    const first = await issue({
      currency: 'BAM',
      initial_balance: '100.00',
      source: 'loyalty',
      is_promotional: true,
    });
    await issue({
      currency: 'BAM',
      initial_balance: '50.00',
      source: 'loyalty',
      is_promotional: true,
    });
    ok(
      await call('POST', `/gift-card/${first.id}/adjust-balance`, { delta: '-30', reason: 'test' }),
    );
    const finance = await app.seedKey(['gift_cards:read', 'analytics:read']);
    const report = ok<{ rows: Record<string, unknown>[] }>(
      await app.call(finance, 'GET', '/gift-card-liability?currency=BAM&source=loyalty'),
    );
    expect(report.rows).toHaveLength(1);
    expect(report.rows[0]).toMatchObject({
      currency: 'BAM',
      is_promotional: true,
      source: 'loyalty',
      issue_month: new Date().toISOString().slice(0, 7),
      cards_count: 2,
      issued_amount: '150.0000',
      redeemed_amount: '0.0000',
      expired_amount: '0.0000',
      outstanding_amount: '120.0000',
      estimated_breakage: '0.0000',
    });
    // Before the cards existed there is nothing to owe.
    const before = ok<{ rows: unknown[] }>(
      await app.call(
        finance,
        'GET',
        '/gift-card-liability?currency=BAM&source=loyalty&as_of=2020-01-01T00:00:00.000Z',
      ),
    );
    expect(before.rows).toEqual([]);
    // analytics:read is required besides gift_cards:read.
    expect((await app.call(support, 'GET', '/gift-card-liability')).status).toBe(403);
  });
});

describe('bulk issue (F13.13)', () => {
  it('issues a batch of deactivated cards and returns their codes once', async () => {
    const made = ok<{
      batch_id: string;
      created_count: number;
      file_name: string;
      content: string;
    }>(
      await call('POST', '/gift-card/bulk-create', {
        count: 3,
        currency: 'PLN',
        balance: '25.00',
        status: 'deactivated',
        tags: ['fair'],
      }),
    );
    expect(made.created_count).toBe(3);
    expect(made.batch_id).toMatch(/^dcb_/);
    const rows = made.content.trim().split('\n');
    expect(rows[0]).toBe('code,balance,currency,expires_at');
    expect(rows).toHaveLength(4);
    expect(rows[1]).toMatch(/^[0-9A-Z-]+,25\.0000,PLN,/);
    const filter = encodeURIComponent(JSON.stringify({ batch_id: { eq: made.batch_id } }));
    const listed = ok<{ items: { status: string; source: string; has_pin: boolean }[] }>(
      await call('GET', `/gift-card?filter=${filter}`),
    );
    expect(listed.items).toHaveLength(3);
    for (const card of listed.items)
      expect(card).toMatchObject({ status: 'deactivated', source: 'bulk', has_pin: false });
    // gift_cards:export is required besides gift_cards:write.
    expect(
      (
        await app.call(support, 'POST', '/gift-card/bulk-create', {
          count: 1,
          currency: 'PLN',
          balance: '5',
        })
      ).status,
    ).toBe(403);
  });
});

describe('tenders, debit and credit back', () => {
  it('pays 80 of 120 and debits the card at order creation (AC-F13-31)', async () => {
    const card = await issue({ initial_balance: '80.00' });
    const id = uuidOf(card.id);
    const tenders = await app.inEnvironment(() =>
      applyGiftCardTenders({
        giftCards: [{ id }],
        currency: 'PLN',
        channelId: pl.uuid,
        total: 1_200_000n,
        giftCardProductTotal: 0n,
        now: new Date(),
      }),
    );
    expect(tenders.tenders).toEqual([
      { gift_card_id: id, last4: card.code_last4, amount: 800_000n },
    ]);
    expect(tenders.amount_due).toBe(400_000n);

    const orderId = newId();
    const committed = await app.inEnvironment(() =>
      commitDiscounts({
        checkoutId: newId(),
        channelId: pl.uuid,
        currency: 'PLN',
        customer: null,
        applied: [],
        codeIds: [],
        now: new Date(),
        orderId,
        giftCards: [{ giftCardId: id, amount: 800_000n }],
      }),
    );
    expect(committed.gift_card_event_ids).toHaveLength(1);
    const after = ok<Card>(await call('GET', `/gift-card/${card.id}`));
    expect(after.current_balance).toBe('0.0000');
    expect(after.recent_events?.[0]).toMatchObject({
      type: 'used_in_order',
      balance_delta: '-80.0000',
    });
    expect((await app.eventsOf('gift_card.used')).length).toBeGreaterThan(0);

    // A second order cannot spend the same balance.
    const again = await app
      .inEnvironment(() =>
        commitDiscounts({
          checkoutId: newId(),
          channelId: pl.uuid,
          currency: 'PLN',
          customer: null,
          applied: [],
          codeIds: [],
          now: new Date(),
          orderId: newId(),
          giftCards: [{ giftCardId: id, amount: 10_000n }],
        }),
      )
      .catch((error: unknown) => (error as { items: { code: string }[] }).items[0]?.code);
    expect(again).toBe('GIFT_CARD_INSUFFICIENT_BALANCE');

    // Cancelling the order puts the 80 back (AC-F13-34, gift card part), once.
    await app.inEnvironment(() => releaseOrder(orderId, 'order_cancelled'));
    await app.inEnvironment(() => releaseOrder(orderId, 'order_cancelled'));
    const restored = ok<Card>(await call('GET', `/gift-card/${card.id}`));
    expect(restored.current_balance).toBe('80.0000');
    expect(restored.recent_events?.[0]).toMatchObject({
      type: 'refunded_in_order',
      balance_delta: '80.0000',
    });
    expect(await ledgerSum(card.id)).toBe(80);
  });

  it('skips unusable cards and never pays for gift-card products (BR-F13-35, BR-F13-38)', async () => {
    const good = await issue({ initial_balance: '50.00' });
    const off = await issue({ initial_balance: '50.00' });
    ok(await call('POST', `/gift-card/${off.id}/deactivate`, { reason: 'test' }));
    const bam = await issue({ currency: 'BAM', initial_balance: '50.00' });
    const mixed = await app.inEnvironment(() =>
      applyGiftCardTenders({
        giftCards: [{ id: uuidOf(off.id) }, { id: uuidOf(bam.id) }, { id: uuidOf(good.id) }],
        currency: 'PLN',
        channelId: pl.uuid,
        total: 1_000_000n,
        giftCardProductTotal: 800_000n,
        now: new Date(),
      }),
    );
    expect(mixed.inactive.map((entry) => entry.reason)).toEqual([
      'not_active',
      'currency_mismatch',
    ]);
    expect(mixed.tenders.map((tender) => tender.amount)).toEqual([200_000n]);
    const onlyGiftCards = await app.inEnvironment(() =>
      applyGiftCardTenders({
        giftCards: [{ id: uuidOf(good.id) }],
        currency: 'PLN',
        channelId: pl.uuid,
        total: 500_000n,
        giftCardProductTotal: 500_000n,
        now: new Date(),
      }),
    );
    expect(onlyGiftCards.inactive).toEqual([
      { gift_card_id: uuidOf(good.id), reason: 'cannot_pay_for_gift_card' },
    ]);
    expect(onlyGiftCards.amount_due).toBe(500_000n);
  });

  it('answers a gift card code entered as a promo code with the gift_card outcome', async () => {
    const card = await issue();
    const result = ok<{ outcome: string; gift_card_id: string | null; voucher_id: string | null }>(
      await call('POST', '/discount/validate-code', {
        channel: pl.id,
        lines: [],
        code: card.code,
      }),
    );
    expect(result).toMatchObject({ outcome: 'gift_card', gift_card_id: card.id, voucher_id: null });
    const bam = await issue({ currency: 'BAM' });
    const other = ok<{ outcome: string; error_code: string }>(
      await call('POST', '/discount/validate-code', { channel: pl.id, lines: [], code: bam.code }),
    );
    expect(other).toMatchObject({ outcome: 'rejected', error_code: 'VOUCHER_NOT_FOUND' });
  });
});

describe('storefront balance check', () => {
  it('shows the balance of a valid code and hides why a code fails', async () => {
    const card = await issue({ initial_balance: '42.00' });
    const checked = ok<Json>(await balanceCheck({ code: card.code }));
    expect(checked).toEqual({
      balance: { amount: '42.0000', currency: 'PLN' },
      expires_at: null,
      status: 'active',
    });
    ok(await call('POST', `/gift-card/${card.id}/deactivate`, { reason: 'test' }));
    expect(ok<Json>(await balanceCheck({ code: card.code }))['status']).toBe('inactive');
    const unknown = await balanceCheck({ code: 'AAAA-BBBB-CCCC-DDDD' });
    expect(unknown.status).toBe(422);
    expect(errorOf(unknown)?.code).toBe('GIFT_CARD_INVALID');
  });

  it('refuses the 21st check of an IP after 20 failures, valid code or not (AC-F13-32)', async () => {
    const card = await issue();
    const ip = '203.0.113.77';
    for (let i = 0; i < 20; i += 1) {
      const failed = await balanceCheck(
        { code: `WRONG-${String(i).padStart(4, '0')}-XXXX-YYYY` },
        ip,
      );
      expect(errorOf(failed)?.code).toBe('GIFT_CARD_INVALID');
    }
    const limited = await balanceCheck({ code: card.code }, ip);
    expect(limited.status).toBe(429);
    expect(errorOf(limited)?.code).toBe('GIFT_CARD_RATE_LIMITED');
    // Another IP is not affected.
    expect(ok<Json>(await balanceCheck({ code: card.code }))['status']).toBe('active');
  });

  it('locks a card for an hour after 5 wrong PINs', async () => {
    const card = await issue({ require_pin: true });
    const wrong = card.pin === '0000' ? '1111' : '0000';
    for (let i = 0; i < 5; i += 1) {
      expect(errorOf(await balanceCheck({ code: card.code, pin: wrong }))?.code).toBe(
        'GIFT_CARD_INVALID',
      );
    }
    const locked = await balanceCheck({ code: card.code, pin: card.pin ?? '' });
    expect(errorOf(locked)?.code).toBe('GIFT_CARD_INVALID');
    const got = ok<{ locked_until: string | null }>(await call('GET', `/gift-card/${card.id}`));
    expect(got.locked_until).not.toBeNull();
    // A PIN reset clears the lock.
    const reset = ok<{ pin: string }>(await call('POST', `/gift-card/${card.id}/reset-pin`, {}));
    expect(ok<Json>(await balanceCheck({ code: card.code, pin: reset.pin }))['status']).toBe(
      'active',
    );
  });
});
