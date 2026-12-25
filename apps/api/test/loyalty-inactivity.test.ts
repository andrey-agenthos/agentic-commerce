import { encodePublicId } from '@commerce/contracts';
import { db, newId, sql } from '@commerce/db';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { loyaltyPointsTick } from '../src/loyalty/jobs.js';
import { startCatalogApp, type CatalogApp, type Json } from './support/catalog-app.js';

/** F20 AC-F20-13: `inactivity` expiry takes the available points; pending points remain. */

const DAY = 86_400_000;

type Result = { status: number; body: Json };
// eslint-disable-next-line @typescript-eslint/no-unnecessary-type-parameters -- the caller names the body shape
const ok = <T>(result: Result, status = 200): T => {
  expect(result.status, JSON.stringify(result.body)).toBe(status);
  return result.body as unknown as T;
};

describe('F20.2 inactivity expiry (AC-F20-13)', () => {
  let other: CatalogApp;
  let key: string;
  let customer: string;

  beforeAll(async () => {
    other = await startCatalogApp({ slug: 'loyalty-inactive' });
    key = await other.seedKey(['loyalty:read', 'loyalty:write', 'loyalty:adjust_points']);
    const channel = await other.seedChannel('LOYI', 'BAM');
    ok(
      await other.call(key, 'POST', '/loyalty/program', {
        name: 'Inactive Club',
        liability_currency: 'BAM',
        liability_point_value_amount: '0.01',
        expiry_policy: 'inactivity',
        inactivity_months: 12,
        pending_days: 30,
        channels: [{ channel_id: channel.id, point_value_amount: '0.01' }],
      }),
      201,
    );
    ok(await other.call(key, 'POST', '/loyalty/program/activate', {}));
    const raw = newId();
    await other.inEnvironment(() =>
      db.execute(sql`insert into customer (id, email) values (${raw}, ${'idle@example.com'})`),
    );
    customer = encodePublicId('cus', raw);
    ok(await other.call(key, 'POST', '/loyalty/members/enroll', { customer_id: customer }));
  });

  afterAll(async () => {
    await other.stop();
  });

  it('expires the available points of a member without activity; pending points remain', async () => {
    const adjustOther = (body: Json) =>
      other.call(key, 'POST', '/loyalty/points/adjust', {
        customer_id: customer,
        reason_code: 'goodwill',
        ...body,
      });
    ok(await adjustOther({ points: 50 }));
    ok(await adjustOther({ points: 20, available_immediately: false }));
    await loyaltyPointsTick(new Date(Date.now() + DAY));
    const before = ok<{ balance_available: number }>(
      await other.call(key, 'GET', `/loyalty/member?customer_id=${customer}`),
    );
    expect(before.balance_available).toBe(50);

    // A year and a month without purchase or redemption.
    await other.inEnvironment(() =>
      db.execute(
        sql`update loyalty_member set last_activity_at = now() - interval '13 months', enrolled_at = now() - interval '13 months'`,
      ),
    );
    await loyaltyPointsTick(new Date(Date.now() + DAY));
    const after = ok<{ balance_available: number; balance_pending: number }>(
      await other.call(key, 'GET', `/loyalty/member?customer_id=${customer}`),
    );
    expect(after).toMatchObject({ balance_available: 0, balance_pending: 20 });
    const expired = await other.eventsOf('loyalty.points_expired');
    expect(expired).toHaveLength(1);
    expect(expired[0]?.data).toMatchObject({ points: 50, reason: 'inactivity' });
  });

  it('warns once per offset before the balance ends, again after new activity (BR-F20-56)', async () => {
    ok(
      await other.call(key, 'POST', '/loyalty/points/adjust', {
        customer_id: customer,
        reason_code: 'goodwill',
        points: 80,
      }),
    );
    const active = (at: string) =>
      other.inEnvironment(() =>
        db.execute(sql`update loyalty_member set last_activity_at = ${at}::timestamptz`),
      );
    const warnings = async () =>
      (await other.eventsOf('loyalty.points_expiring')).map((event) => event.data as Json);
    await active('2027-03-01T10:00:00Z');
    await loyaltyPointsTick(new Date('2028-01-31T10:00:00Z')); // 30 days before 1 March 2028
    await loyaltyPointsTick(new Date('2028-01-31T10:15:00Z'));
    expect(await warnings()).toEqual([
      expect.objectContaining({ points: 100, expires_on: '2028-03-01', days_before: 30 }),
    ]);
    await loyaltyPointsTick(new Date('2028-02-23T10:00:00Z')); // 7 days
    expect(await warnings()).toHaveLength(2);
    await active('2028-02-24T10:00:00Z');
    await loyaltyPointsTick(new Date('2029-01-25T10:00:00Z')); // 30 days before 24 February 2029
    expect((await warnings()).map((data) => data['expires_on'])).toEqual([
      '2028-03-01',
      '2028-03-01',
      '2029-02-24',
    ]);
  });
});
