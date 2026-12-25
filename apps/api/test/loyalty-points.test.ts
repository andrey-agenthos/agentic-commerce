import { encodePublicId } from '@commerce/contracts';
import { db, newId, sql } from '@commerce/db';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { errorOf, startCatalogApp, type CatalogApp, type Json } from './support/catalog-app.js';

/**
 * F20.2 ledger and lots: adjustments credit a lot and debit FIFO (soonest expiry first), refuse
 * to overspend without `allow_debt` (BR-F20-51), keep debt and repay it from the next credit
 * (§8.3), answer a repeated idempotency key with the first result, and expire the whole balance
 * on opt-out (BR-F20-04). AC-F20-05/06 (purchase earn and reversal) come with F20.4.
 */

let app: CatalogApp;
let admin: string;
let customerId: string;
let memberId: string;

type Result = { status: number; body: Json };
// eslint-disable-next-line @typescript-eslint/no-unnecessary-type-parameters -- the caller names the body shape
const ok = <T>(result: Result, status = 200): T => {
  expect(result.status, JSON.stringify(result.body)).toBe(status);
  return result.body as unknown as T;
};
const call = (method: 'GET' | 'POST' | 'PATCH' | 'PUT', url: string, body?: Json) =>
  app.call(admin, method, url, body);

type Adjusted = {
  ledger_entry_id: string;
  balance_after: { available: number; pending: number; held: number };
};
type Lot = { id: string; points_remaining: number; status: string; expires_at: string | null };
type Entry = { entry_type: string; points: number; lot_allocations: { lot_id: string }[] | null };

const adjust = (body: Json) =>
  call('POST', '/loyalty/points/adjust', {
    customer_id: customerId,
    reason_code: 'goodwill',
    ...body,
  });

beforeAll(async () => {
  app = await startCatalogApp({ slug: 'loyalty-points' });
  admin = await app.seedKey([
    'loyalty:read',
    'loyalty:write',
    'loyalty:adjust_points',
    'customers:read',
    'channels:read',
  ]);
  const channel = await app.seedChannel('LOYP', 'BAM');
  ok(
    await call('POST', '/loyalty/program', {
      name: 'Points Club',
      liability_currency: 'BAM',
      liability_point_value_amount: '0.01',
      expiry_policy: 'fixed_lot',
      expiry_months: 12,
      channels: [{ channel_id: channel.id, point_value_amount: '0.01' }],
    }),
    201,
  );
  ok(await call('POST', '/loyalty/program/activate', {}));
  const raw = newId();
  await app.inEnvironment(() =>
    db.execute(sql`insert into customer (id, email) values (${raw}, ${'points@example.com'})`),
  );
  customerId = encodePublicId('cus', raw);
  memberId = ok<{ id: string }>(
    await call('POST', '/loyalty/members/enroll', { customer_id: customerId }),
  ).id;
});

afterAll(async () => {
  await app.stop();
});

describe('F20.2 points ledger', () => {
  it('credits lots, debits FIFO by expiry and is idempotent', async () => {
    const first = ok<Adjusted>(await adjust({ points: 100, expires_in_days: 30 }));
    expect(first.balance_after).toEqual({ available: 100, pending: 0, held: 0 });
    ok(await adjust({ points: 50 }));
    // The same key answers the first entry and changes nothing.
    const keyed = ok<Adjusted>(await adjust({ points: 10, idempotency_key: 'k-1' }));
    const again = ok<Adjusted>(await adjust({ points: 10, idempotency_key: 'k-1' }));
    expect(again.ledger_entry_id).toBe(keyed.ledger_entry_id);
    expect(again.balance_after.available).toBe(160);

    const spent = ok<Adjusted>(await adjust({ points: -120, reason_code: 'correction' }));
    expect(spent.balance_after.available).toBe(40);
    const lots = ok<{ items: Lot[] }>(await call('POST', '/loyalty/lots', { member_id: memberId }));
    // The lot expiring in 30 days was consumed first, then 20 of a 12-month lot.
    expect(lots.items.map((lot) => [lot.status, lot.points_remaining])).toEqual([
      ['consumed', 0],
      ['available', 30],
      ['available', 10],
    ]);
    const ledger = ok<{ items: Entry[] }>(
      await call('GET', `/loyalty/ledger?member_id=${memberId}`),
    );
    expect(ledger.items[0]).toMatchObject({ entry_type: 'adjust', points: -120 });
    expect(ledger.items[0]?.lot_allocations).toHaveLength(2);
    expect((await app.eventsOf('loyalty.points_adjusted')).length).toBe(4);
  });

  it('refuses to overspend without allow_debt, keeps debt and repays it', async () => {
    const refused = await adjust({ points: -100, reason_code: 'correction' });
    expect(refused.status).toBe(422);
    expect(errorOf(refused)?.code).toBe('LOYALTY_INSUFFICIENT_POINTS');
    const other = await adjust({ points: 5, reason_code: 'other', note: 'short' });
    expect(other.status).toBe(422);

    ok(await adjust({ points: -100, reason_code: 'correction', allow_debt: true }));
    const member = ok<{ balance_available: number; points_debt: number }>(
      await call('GET', `/loyalty/member?id=${memberId}`),
    );
    expect(member).toMatchObject({ balance_available: 0, points_debt: 60 });
    const repaid = ok<Adjusted>(await adjust({ points: 100 }));
    expect(repaid.balance_after.available).toBe(40);
    const recalculated = ok<{ balance_available: number; points_debt: number }>(
      await call('POST', `/loyalty/members/${memberId}/recalculate`, { id: memberId }),
    );
    expect(recalculated).toMatchObject({ balance_available: 40, points_debt: 0 });
  });

  it('expires the whole balance on opt-out', async () => {
    ok(await adjust({ points: 25, available_immediately: false }));
    ok(await call('POST', `/loyalty/members/${memberId}/opt-out`, { id: memberId }));
    const member = ok<{ balance_available: number; balance_pending: number }>(
      await call('GET', `/loyalty/member?id=${memberId}`),
    );
    expect(member).toMatchObject({ balance_available: 0, balance_pending: 0 });
    const expired = await app.eventsOf('loyalty.points_expired');
    expect(expired).toHaveLength(1);
    expect((expired[0]?.data as { points: number; reason: string }).points).toBe(65);
    const refused = await adjust({ points: 5 });
    expect(refused.status).toBe(409);
  });

  it('keeps the balance on opt-out when asked to, back on re-enrollment', async () => {
    const enroll = () => call('POST', '/loyalty/members/enroll', { customer_id: customerId });
    ok(await enroll());
    ok(await adjust({ points: 70 }));
    ok(
      await call('POST', `/loyalty/members/${memberId}/opt-out`, {
        id: memberId,
        expire_balance: false,
      }),
    );
    expect((await adjust({ points: 5 })).status).toBe(409);
    expect(ok<{ balance_available: number }>(await enroll()).balance_available).toBe(70);
    expect(await app.eventsOf('loyalty.points_expired')).toHaveLength(1);
  });

  it('adjusts several members at once and answers each result', async () => {
    const before = ok<{ balance_available: number }>(
      await call('GET', `/loyalty/member?id=${memberId}`),
    ).balance_available;
    const item = { customer_id: customerId, reason_code: 'goodwill' };
    const answer = ok<{
      succeeded: number;
      failed: number;
      results: { ok: boolean; error: { code: string; reason: string | null } | null }[];
    }>(
      await call('POST', '/loyalty/points/adjust-bulk', {
        items: [
          { ...item, points: 10 },
          { ...item, points: -1_000_000 },
          { ...item, points: 5, reason_code: 'other', note: 'short' },
          { ...item, points: 20 },
        ],
      }),
    );
    expect([answer.succeeded, answer.failed]).toEqual([2, 2]);
    expect(answer.results.map((result) => result.error?.code ?? null)).toEqual([
      null,
      'LOYALTY_INSUFFICIENT_POINTS',
      'INVALID',
      null,
    ]);
    expect(answer.results[2]?.error?.reason).toBe('required_for_other');
    const after = ok<{ balance_available: number }>(
      await call('GET', `/loyalty/member?id=${memberId}`),
    );
    expect(after.balance_available).toBe(before + 30);
    const none = await call('POST', '/loyalty/points/adjust-bulk', { items: [] });
    expect(none.status).toBe(422);
  });
});
