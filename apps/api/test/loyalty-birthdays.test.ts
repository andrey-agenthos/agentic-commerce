import { decodePublicId, encodePublicId } from '@commerce/contracts';
import { db, newId, sql } from '@commerce/db';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  birthdayWindow,
  localDay,
  nextBirthday,
  observedBirthday,
} from '../src/loyalty/birthdays.js';
import { loyaltyPointsTick } from '../src/loyalty/jobs.js';
import { startCatalogApp, type CatalogApp, type Json } from './support/catalog-app.js';

/**
 * F20.4 birthday points (AC-F20-19, BR-F20-15, E11, E12) and the F20.7 tier birthday gift
 * (BR-F20-48), awarded by the points job on the store's day.
 */

let app: CatalogApp;
let admin: string;
const DAY = 86_400_000;

type Result = { status: number; body: Json };
// eslint-disable-next-line @typescript-eslint/no-unnecessary-type-parameters -- the caller names the body shape
const ok = <T>(result: Result, status = 200): T => {
  expect(result.status, JSON.stringify(result.body)).toBe(status);
  return result.body as unknown as T;
};
const call = (method: 'GET' | 'POST', url: string, body?: Json) =>
  app.call(admin, method, url, body);
type Member = { id: string; balance_available: number; balance_pending: number };
const member = (customer: string) =>
  call('GET', `/loyalty/member?customer_id=${customer}`).then((result) => ok<Member>(result));

/** A registered customer born on `birthDate`, a member for 60 days, birth date set long ago. */
async function born(email: string, birthDate: string, now: Date): Promise<string> {
  const raw = newId();
  await app.inEnvironment(() =>
    db.execute(
      sql`insert into customer (id, email, birth_date) values (${raw}, ${email}, ${birthDate})`,
    ),
  );
  const customer = encodePublicId('cus', raw);
  ok(await call('POST', '/loyalty/members/enroll', { customer_id: customer }));
  await app.inEnvironment(() =>
    db.execute(sql`update loyalty_member set enrolled_at = ${new Date(now.getTime() - 60 * DAY)}
                    where customer_id = ${raw}`),
  );
  return customer;
}
const ledgerKeys = (customer: string) =>
  app.inEnvironment(async () => {
    const rows = await db.execute<{ idempotency_key: string; points: number }>(sql`
      select l.idempotency_key, l.points from loyalty_points_ledger l
        join loyalty_member m on m.id = l.member_id
       where m.customer_id = ${decodePublicId('cus', customer)} and l.entry_type = 'earn'
       order by l.created_at`);
    return rows.rows.map((row) => `${row.idempotency_key}=${row.points}`);
  });
const setChangedAt = (customer: string, at: Date) =>
  app.inEnvironment(() =>
    db.execute(sql`update loyalty_member set birth_date_changed_at = ${at}
                    where customer_id = ${decodePublicId('cus', customer)}`),
  );

beforeAll(async () => {
  app = await startCatalogApp({ slug: 'loyalty-birthdays' });
  admin = await app.seedKey(['loyalty:read', 'loyalty:write', 'loyalty:adjust_points']);
  const channel = await app.seedChannel('LOYB', 'BAM');
  ok(
    await call('POST', '/loyalty/program', {
      name: 'Birthday Club',
      liability_currency: 'BAM',
      liability_point_value_amount: '0.01',
      // The job runs at dates years ahead; points must not expire meanwhile.
      expiry_policy: 'none',
      channels: [{ channel_id: channel.id, point_value_amount: '0.01' }],
    }),
    201,
  );
  ok(await call('POST', '/loyalty/program/activate', {}));
  ok(
    await call('POST', '/loyalty/earn-rules', {
      rule_type: 'birthday',
      name: 'Birthday',
      award_mode: 'fixed',
      points_fixed: 200,
      pending_override: 'immediate',
      conditions: {
        birthday: { days_before: 0, min_membership_days: 30, birth_date_stable_days: 30 },
      },
    }),
    201,
  );
}, 180_000);

afterAll(() => app.stop());

describe('birthday days', () => {
  it('keeps 29 February on the 28th in other years and looks ahead for days_before (E12)', () => {
    expect(observedBirthday('2000-02-29', 2027)).toBe('2027-02-28');
    expect(observedBirthday('2000-02-29', 2028)).toBe('2028-02-29');
    expect(birthdayWindow('2027-02-28', 0).sort()).toEqual(['02-28', '02-29']);
    expect(birthdayWindow('2028-02-28', 0)).toEqual(['02-28']);
    expect(birthdayWindow('2027-12-30', 3)).toEqual(['12-30', '12-31', '01-01', '01-02']);
    expect(nextBirthday('1990-01-01', '2027-12-30')).toEqual({ day: '2028-01-01', daysAway: 2 });
    expect(nextBirthday('1990-06-15', '2027-06-15')).toEqual({ day: '2027-06-15', daysAway: 0 });
  });

  it("uses the store's calendar day", () => {
    const now = new Date('2027-06-14T23:30:00Z');
    expect(localDay(now, 'UTC')).toBe('2027-06-14');
    expect(localDay(now, 'Europe/Sarajevo')).toBe('2027-06-15');
  });
});

describe('F20.4 birthday points', () => {
  it('waits until the birth date is stable, then awards once a year (AC-F20-19)', async () => {
    const now = new Date('2027-06-15T10:00:00Z');
    const customer = await born('birthday@example.com', '1990-06-15', now);
    const raw = decodePublicId('cus', customer) ?? '';
    // Set 10 days ago, stable days 30: no award.
    await setChangedAt(customer, new Date(now.getTime() - 10 * DAY));
    await loyaltyPointsTick(now);
    expect(await ledgerKeys(customer)).toEqual([]);

    // A year later the date is stable: one award, the second run changes nothing.
    const later = new Date('2028-06-15T10:00:00Z');
    await loyaltyPointsTick(later);
    await loyaltyPointsTick(new Date(later.getTime() + 60_000));
    expect(await ledgerKeys(customer)).toEqual([`earn:birthday:${raw}:2028=200`]);
    expect(await member(customer)).toMatchObject({ balance_available: 200 });
    // Not on another day.
    await loyaltyPointsTick(new Date('2028-06-16T10:00:00Z'));
    expect(await ledgerKeys(customer)).toHaveLength(1);
  });

  it('skips members who joined less than min_membership_days ago', async () => {
    const now = new Date('2027-07-01T10:00:00Z');
    const customer = await born('new-member@example.com', '1985-07-01', now);
    await app.inEnvironment(() =>
      db.execute(sql`update loyalty_member set enrolled_at = ${new Date(now.getTime() - 5 * DAY)}
                      where customer_id = ${decodePublicId('cus', customer)}`),
    );
    await loyaltyPointsTick(now);
    expect(await ledgerKeys(customer)).toEqual([]);
  });

  it('gives the tier birthday gift on the day besides the rule (BR-F20-48)', async () => {
    ok(await call('POST', '/loyalty/tiers', { name: 'Base', threshold_value: '0' }), 201);
    const tier = ok<{ id: string }>(
      await call('POST', '/loyalty/tiers', {
        name: 'Gold',
        threshold_value: '1000',
        benefits: { birthday_gift: { enabled: true, points: 300 } },
      }),
      201,
    );
    const now = new Date('2027-08-20T10:00:00Z');
    const customer = await born('gold-birthday@example.com', '1992-08-20', now);
    const raw = decodePublicId('cus', customer) ?? '';
    const { id } = await member(customer);
    ok(
      await call('POST', `/loyalty/members/${id}/tier`, {
        tier_id: tier.id,
        locked_until: '2028-12-31',
      }),
    );
    await loyaltyPointsTick(now);
    await loyaltyPointsTick(new Date(now.getTime() + 60_000));
    expect((await ledgerKeys(customer)).sort()).toEqual([
      `earn:birthday:${raw}:2027=200`,
      `tier_birthday:${raw}:2027=300`,
    ]);
  });
});

describe('F20.4 account anniversary (BR-F20-15)', () => {
  it('awards members once a year on the day their account was created', async () => {
    ok(
      await call('POST', '/loyalty/earn-rules', {
        rule_type: 'account_anniversary',
        name: 'A year with us',
        award_mode: 'fixed',
        points_fixed: 70,
        conditions: { anniversary: { basis: 'account_created' } },
      }),
      201,
    );
    const now = new Date('2031-09-10T09:00:00Z');
    const registered = async (email: string, at: string) => {
      const id = newId();
      await app.inEnvironment(() =>
        db.execute(
          sql`insert into customer (id, email, created_at) values (${id}, ${email}, ${at})`,
        ),
      );
      const customer = encodePublicId('cus', id);
      ok(await call('POST', '/loyalty/members/enroll', { customer_id: customer }));
      return customer;
    };
    const old = await registered('year@example.com', '2029-09-10T10:00:00Z');
    const other = await registered('other@example.com', '2029-09-12T10:00:00Z');
    const today = await registered('today@example.com', '2031-09-10T08:00:00Z');
    await loyaltyPointsTick(now);
    await loyaltyPointsTick(now);
    expect((await ledgerKeys(old)).filter((key) => key.startsWith('earn:anniv'))).toEqual([
      `earn:anniv:${String(decodePublicId('cus', old))}:2031=70`,
    ]);
    expect(await ledgerKeys(other)).toEqual([]);
    expect(await ledgerKeys(today)).toEqual([]);
    await loyaltyPointsTick(new Date('2032-09-10T09:00:00Z'));
    expect((await ledgerKeys(old)).filter((key) => key.startsWith('earn:anniv'))).toHaveLength(2);
  });
});
