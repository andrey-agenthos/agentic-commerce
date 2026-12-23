import { encodePublicId } from '@commerce/contracts';
import { db, newId, sql } from '@commerce/db';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { loyaltyPointsTick } from '../src/loyalty/jobs.js';
import { startCatalogApp, type CatalogApp, type Json } from './support/catalog-app.js';

/**
 * F20.2 points jobs (§8.6): pending lots are released when due (AC-F20-03, the release part),
 * members are warned per offset before a lot expires and the lot expires after its date
 * (AC-F20-12), each once.
 */

let app: CatalogApp;
let admin: string;
let customerId: string;
const DAY = 86_400_000;

type Result = { status: number; body: Json };
// eslint-disable-next-line @typescript-eslint/no-unnecessary-type-parameters -- the caller names the body shape
const ok = <T>(result: Result, status = 200): T => {
  expect(result.status, JSON.stringify(result.body)).toBe(status);
  return result.body as unknown as T;
};
const call = (method: 'GET' | 'POST', url: string, body?: Json) =>
  app.call(admin, method, url, body);
const adjust = (body: Json) =>
  call('POST', '/loyalty/points/adjust', {
    customer_id: customerId,
    reason_code: 'goodwill',
    ...body,
  });
const member = () =>
  call('GET', `/loyalty/member?customer_id=${customerId}`).then((result) =>
    ok<{ balance_available: number; balance_pending: number; lifetime_points_expired: number }>(
      result,
    ),
  );

beforeAll(async () => {
  app = await startCatalogApp({ slug: 'loyalty-jobs' });
  admin = await app.seedKey(['loyalty:read', 'loyalty:write', 'loyalty:adjust_points']);
  const channel = await app.seedChannel('LOYJ', 'BAM');
  ok(
    await call('POST', '/loyalty/program', {
      name: 'Jobs Club',
      liability_currency: 'BAM',
      liability_point_value_amount: '0.01',
      expiry_policy: 'fixed_lot',
      expiry_months: 12,
      expiry_warning_days: [30, 7],
      pending_days: 1,
      channels: [{ channel_id: channel.id, point_value_amount: '0.01' }],
    }),
    201,
  );
  ok(await call('POST', '/loyalty/program/activate', {}));
  const raw = newId();
  await app.inEnvironment(() =>
    db.execute(sql`insert into customer (id, email) values (${raw}, ${'jobs@example.com'})`),
  );
  customerId = encodePublicId('cus', raw);
  ok(await call('POST', '/loyalty/members/enroll', { customer_id: customerId }));
});

afterAll(async () => {
  await app.stop();
});

describe('F20.2 points jobs', () => {
  it('releases a pending lot when it is due', async () => {
    ok(await adjust({ points: 40, available_immediately: false }));
    expect(await member()).toMatchObject({ balance_available: 0, balance_pending: 40 });
    await loyaltyPointsTick(new Date());
    expect((await member()).balance_pending).toBe(40);
    await loyaltyPointsTick(new Date(Date.now() + 2 * DAY));
    expect(await member()).toMatchObject({ balance_available: 40, balance_pending: 0 });
    expect(await app.eventsOf('loyalty.points_available')).toHaveLength(1);
  });

  it('warns before a lot expires and expires it after its date, once', async () => {
    ok(await adjust({ points: 100, expires_in_days: 20 }));
    const expiresAt = Date.now() + 20 * DAY;
    await loyaltyPointsTick(new Date(expiresAt - 7 * DAY));
    await loyaltyPointsTick(new Date(expiresAt - 7 * DAY + 60_000));
    const warnings = await app.eventsOf('loyalty.points_expiring');
    expect(warnings).toHaveLength(1);
    expect(warnings[0]?.data).toMatchObject({ points: 100, days_before: 7 });

    await loyaltyPointsTick(new Date(expiresAt + DAY));
    await loyaltyPointsTick(new Date(expiresAt + DAY + 60_000));
    expect(await member()).toMatchObject({ balance_available: 40, lifetime_points_expired: 100 });
    const expired = await app.eventsOf('loyalty.points_expired');
    expect(expired).toHaveLength(1);
    expect(expired[0]?.data).toMatchObject({ points: 100, reason: 'lot_expiry' });
  });
});
