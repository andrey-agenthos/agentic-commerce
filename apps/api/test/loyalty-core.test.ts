import { encodePublicId } from '@commerce/contracts';
import { db, newId, sql } from '@commerce/db';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { errorOf, startCatalogApp, type CatalogApp, type Json } from './support/catalog-app.js';

/**
 * F20.1 loyalty core: one program per environment (BR-F20-01), the activation check, the program
 * state machine (§7.1), backfill enrollment of registered customers only (BR-F20-03), member
 * suspend / reactivate / opt-out / re-enroll (§7.2, BR-F20-04), events through the outbox.
 */

let app: CatalogApp;
let admin: string;
let reader: string;

type Result = { status: number; body: Json };
// eslint-disable-next-line @typescript-eslint/no-unnecessary-type-parameters -- the caller names the body shape
const ok = <T>(result: Result, status = 200): T => {
  expect(result.status, JSON.stringify(result.body)).toBe(status);
  return result.body as unknown as T;
};
const call = (
  method: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE',
  url: string,
  body?: Json,
  key = admin,
) => app.call(key, method, url, body);

async function customer(email: string, guest = false): Promise<string> {
  const id = newId();
  await app.inEnvironment(() =>
    db.execute(
      sql`insert into customer (id, email, is_guest_profile) values (${id}, ${email}, ${guest})`,
    ),
  );
  return encodePublicId('cus', id);
}

const events = async (type: string) => (await app.eventsOf(type)).length;

type Program = {
  id: string;
  status: string;
  version: number;
  channels: { channel_id: string; currency: string; return_rate_percent: string }[];
  member_counts: Record<string, number>;
  enrolled_count?: number;
};
type Member = {
  id: string;
  customer_id: string;
  status: string;
  balance_available: number;
  customer: { email: string } | null;
};

beforeAll(async () => {
  app = await startCatalogApp({ slug: 'loyalty-core' });
  admin = await app.seedKey(['loyalty:read', 'loyalty:write', 'customers:read', 'channels:read']);
  reader = await app.seedKey(['loyalty:read']);
});

afterAll(async () => {
  await app.stop();
});

describe('F20.1 loyalty program and members', () => {
  it('creates one program, refuses activation without a channel, then runs the state machine', async () => {
    expect((await call('GET', '/loyalty/program')).status).toBe(404);
    const created = ok<Program>(
      await call('POST', '/loyalty/program', {
        name: 'Olymp Club',
        liability_currency: 'BAM',
        liability_point_value_amount: '0.01',
      }),
      201,
    );
    expect(created.status).toBe('draft');
    const again = await call('POST', '/loyalty/program', {
      name: 'Second',
      liability_currency: 'BAM',
      liability_point_value_amount: '0.01',
    });
    expect(again.status).toBe(409);
    expect(errorOf(again)?.code).toBe('LOYALTY_PROGRAM_EXISTS');

    const blocked = await call('POST', '/loyalty/program/activate', {});
    expect(blocked.status).toBe(422);
    expect(JSON.stringify(blocked.body)).toContain('no_enabled_channel');

    const channel = await app.seedChannel('LOY', 'BAM');
    const upserted = ok<{ currency: string; return_rate_percent: string }>(
      await call('PUT', `/loyalty/program/channels/${channel.id}`, {
        channel_id: channel.id,
        earn_points_per_unit: '1',
        point_value_amount: '0.01',
      }),
    );
    expect(upserted).toMatchObject({ currency: 'BAM', return_rate_percent: '1.00' });

    const registered = await customer('club-a@example.com');
    await customer('club-guest@example.com', true);
    const activated = ok<Program>(
      await call('POST', '/loyalty/program/activate', { backfill_existing_customers: true }),
    );
    expect(activated.status).toBe('active');
    expect(activated.enrolled_count).toBe(1);
    expect(activated.member_counts.active).toBe(1);
    expect(await events('loyalty.program.activated')).toBe(1);
    expect(await events('loyalty.member.enrolled')).toBe(1);

    const member = ok<Member>(await call('GET', `/loyalty/member?customer_id=${registered}`));
    expect(member.customer?.email).toBe('club-a@example.com');
    // Without customers:read the personal data stays out.
    const masked = ok<Member>(
      await call('GET', `/loyalty/member?customer_id=${registered}`, undefined, reader),
    );
    expect(masked.customer).toBeNull();

    expect((await call('POST', '/loyalty/program/resume', {})).status).toBe(409);
    expect(ok<Program>(await call('POST', '/loyalty/program/pause', {})).status).toBe('paused');
    expect(ok<Program>(await call('POST', '/loyalty/program/resume', {})).status).toBe('active');

    const current = ok<Program>(await call('GET', '/loyalty/program'));
    const updated = ok<Program>(
      await call('PATCH', '/loyalty/program', {
        points_name: 'stars',
        expected_version: current.version,
      }),
    );
    expect(updated.status).toBe('active');
    const stale = await call('PATCH', '/loyalty/program', {
      points_name: 'x',
      expected_version: current.version,
    });
    expect(stale.status).toBe(409);
  });

  it('enrolls registered customers only and moves members through their states', async () => {
    const guest = await customer('enroll-guest@example.com', true);
    const refused = await call('POST', '/loyalty/members/enroll', { customer_id: guest });
    expect(refused.status).toBe(422);

    const person = await customer('enroll-b@example.com');
    const member = ok<Member>(
      await call('POST', '/loyalty/members/enroll', { customer_id: person }),
    );
    expect(member.status).toBe('active');
    const same = ok<Member>(await call('POST', '/loyalty/members/enroll', { customer_id: person }));
    expect(same.id).toBe(member.id);

    const suspended = ok<Member>(
      await call('POST', `/loyalty/members/${member.id}/suspend`, {
        id: member.id,
        reason: 'fraud',
      }),
    );
    expect(suspended.status).toBe('suspended');
    expect(
      (await call('POST', `/loyalty/members/${member.id}/opt-out`, { id: member.id })).status,
    ).toBe(409);
    ok(await call('POST', `/loyalty/members/${member.id}/reactivate`, { id: member.id }));
    const out = ok<Member>(
      await call('POST', `/loyalty/members/${member.id}/opt-out`, { id: member.id }),
    );
    expect(out.status).toBe('opted_out');
    const back = ok<Member>(await call('POST', '/loyalty/members/enroll', { customer_id: person }));
    expect(back).toMatchObject({ id: member.id, status: 'active', balance_available: 0 });

    const list = ok<{ items: Member[] }>(await call('GET', '/loyalty/members?status=active'));
    expect(list.items.map((item) => item.customer_id)).toContain(person);
    expect(await events('loyalty.member.opted_out')).toBe(1);
  });

  it('archives only without points unless forced', async () => {
    await app.inEnvironment(() =>
      db.execute(sql`update loyalty_member set balance_available = 50 where status = 'active'`),
    );
    const refused = await call('POST', '/loyalty/program/archive', {});
    expect(refused.status).toBe(409);
    expect(errorOf(refused)?.code).toBe('DEPENDENCY');
    const archived = ok<Program>(await call('POST', '/loyalty/program/archive', { force: true }));
    expect(archived.status).toBe('archived');
    expect((await call('PATCH', '/loyalty/program', { name: 'Again' })).status).toBe(409);
  });
});
