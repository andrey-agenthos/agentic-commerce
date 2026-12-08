import { decodePublicId } from '@commerce/contracts';
import { db, newId, runInScope, schema, sql } from '@commerce/db';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { generateToken as generateApiToken } from '../src/api-keys/token.js';
import { CustomerGroupPricingContext, groupsTick } from '../src/customers/groups.js';
import type { CustomerOrderHistory, CustomerOrderSummary } from '../src/customers/ports.js';
import { errorOf, startCatalogApp, type CatalogApp, type Json } from './support/catalog-app.js';

/**
 * F14.7 customer groups: CRUD, static members, rules (validation, preview, full and incremental
 * recompute), the price-list dependency on delete (AC-F14-10, AC-F14-11), expiry and the pricing
 * context F12 reads.
 */

class FakeOrders implements CustomerOrderHistory {
  readonly orders = new Map<string, CustomerOrderSummary[]>();
  ordersOf(customerId: string): Promise<number> {
    return Promise.resolve(this.orders.get(customerId)?.length ?? 0);
  }
  summariesOf(customerId: string): Promise<CustomerOrderSummary[]> {
    return Promise.resolve(this.orders.get(customerId) ?? []);
  }
  completedReturnsOf(): Promise<number> {
    return Promise.resolve(0);
  }
}

type Group = {
  id: string;
  kind: string;
  status: string;
  member_count: number;
  recompute_status: string;
  rules_version: number;
  version: number;
};

const orders = new FakeOrders();
let app: CatalogApp;
let admin: string;
let writer: string;
let reader: string;
let channel: { uuid: string; id: string };

type Result = { status: number; body: Json };
// eslint-disable-next-line @typescript-eslint/no-unnecessary-type-parameters -- the caller names the body shape
const ok = <T = Json>(result: Result, status = 200): T => {
  expect(result.status, JSON.stringify(result.body)).toBe(status);
  return result.body as unknown as T;
};

let sequence = 0;
const unique = (prefix: string) => `${prefix} ${String((sequence += 1))} ${String(Date.now())}`;

const post = (key: string, url: string, body: Json = {}) => app.call(key, 'POST', url, body);

async function customer(extra: Json = {}): Promise<string> {
  const made = ok<{ id: string }>(
    await post(admin, '/customer', {
      email: `${unique('c').replaceAll(' ', '.')}@example.com`,
      ...extra,
    }),
    201,
  );
  return made.id;
}

async function group(body: Json): Promise<Group> {
  return ok<Group>(await post(admin, '/customer-group', { name: unique('Group'), ...body }), 201);
}

const raw = (id: string, prefix = 'cus') => decodePublicId(prefix, id) as string;

const membershipEvents = async (customerId: string) =>
  (await app.eventsOf('customer.group_membership_changed'))
    .map((event) => event.data as Json)
    .filter((data) => data['customer_id'] === customerId);

async function publishable(): Promise<string> {
  const generated = generateApiToken('publishable', 'live');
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

async function storefront(pk: string, path: string, body: Json): Promise<Result> {
  const response = await app.app.inject({
    method: 'POST',
    url: `/storefront/api${path}`,
    remoteAddress: '203.0.113.78',
    headers: { host: '127.0.0.1', authorization: `Bearer ${pk}` },
    payload: body,
  });
  return { status: response.statusCode, body: response.json<Json>() };
}

const placed = (daysAgo: number): CustomerOrderSummary => ({
  id: newId(),
  currency: 'BAM',
  total: '100.00',
  refunded: '0',
  placedAt: new Date(Date.now() - daysAgo * 86_400_000),
});

beforeAll(async () => {
  app = await startCatalogApp({ slug: 'customer-groups', customers: { orders } });
  channel = await app.seedChannel('BA', 'BAM');
  admin = await app.seedKey([
    'customers:read',
    'customers:write',
    'customers:delete',
    'price_lists:read',
    'price_lists:write',
    'discounts:write',
  ]);
  writer = await app.seedKey(['customers:read', 'customers:write', 'customers:delete']);
  reader = await app.seedKey(['customers:read']);
}, 180_000);

afterAll(async () => {
  await app.stop();
});

describe('groups CRUD', () => {
  it('creates, reads by id and slug, updates with a version, archives and lists', async () => {
    const name = unique('VIP');
    const created = ok<Group & { slug: string; name: string }>(
      await post(admin, '/customer-group', { name, color: '#2f6fde' }),
      201,
    );
    expect(created).toMatchObject({ kind: 'static', status: 'active', member_count: 0 });
    expect(created.id).toMatch(/^cgr_/);
    expect(ok<Group>(await app.call(reader, 'GET', `/customer-group/${created.slug}`)).id).toBe(
      created.id,
    );
    expect(errorOf(await post(admin, '/customer-group', { name: name.toUpperCase() }))?.code).toBe(
      'UNIQUE',
    );
    const stale = await app.call(admin, 'PATCH', `/customer-group/${created.id}`, {
      description: 'x',
      expected_version: created.version + 5,
    });
    expect(stale.status).toBe(409);
    const updated = ok<Group & { description: string }>(
      await app.call(admin, 'PATCH', `/customer-group/${created.id}`, {
        description: 'Top buyers',
        expected_version: created.version,
      }),
    );
    expect(updated.description).toBe('Top buyers');
    const archived = ok<Group>(await post(admin, `/customer-group/${created.id}/archive`));
    expect(archived.status).toBe('archived');
    const listed = ok<{ items: Group[] }>(
      await app.call(reader, 'GET', '/customer-group?status=archived'),
    );
    expect(listed.items.map((item) => item.id)).toContain(created.id);
    const events = (await app.eventsOf('customer_group.updated')).filter(
      (event) => (event.data as Json)['id'] === created.id,
    );
    expect(events).toHaveLength(2);
  });

  it('needs customers:write to change groups', async () => {
    const denied = await post(reader, '/customer-group', { name: unique('Nope') });
    expect(denied.status).toBe(403);
  });

  it('refuses rules on a static group and a rule-based group without rules', async () => {
    expect(
      errorOf(
        await post(admin, '/customer-group', {
          name: unique('Bad'),
          rules: { match: 'all', conditions: [{ field: 'orders_count', op: 'gte', value: 1 }] },
        }),
      )?.field,
    ).toBe('rules');
    expect(
      errorOf(await post(admin, '/customer-group', { name: unique('Bad'), kind: 'rule_based' }))
        ?.code,
    ).toBe('REQUIRED');
  });
});

describe('static members', () => {
  it('adds and removes members, skips repeats and unknown ids, and announces each change', async () => {
    const g = await group({});
    const a = await customer();
    const b = await customer();
    const added = ok<{ added: number; skipped: number }>(
      await post(writer, `/customer-group/${g.id}/add-members`, {
        customer_ids: [a, b, a, 'cus_unknown'],
      }),
    );
    expect(added).toEqual({ added: 2, skipped: 2 });
    const again = ok<{ added: number }>(
      await post(writer, `/customer-group/${g.id}/add-members`, { customer_ids: [a] }),
    );
    expect(again.added).toBe(0);
    expect(ok<Group>(await app.call(reader, 'GET', `/customer-group/${g.id}`)).member_count).toBe(
      2,
    );
    const fetched = ok<{ groups: { id: string }[] }>(
      await app.call(reader, 'GET', `/customer/${a}`),
    );
    expect(fetched.groups.map((item) => item.id)).toEqual([g.id]);
    const members = ok<{ items: { id: string; membership: { source: string } }[] }>(
      await app.call(reader, 'GET', `/customer-group/${g.id}/members`),
    );
    expect(members.items.map((item) => item.id).sort()).toEqual([a, b].sort());
    expect(members.items[0]?.membership.source).toBe('api');

    ok(await post(writer, `/customer-group/${g.id}/remove-members`, { customer_ids: [a] }));
    expect(await membershipEvents(a)).toEqual([
      { customer_id: a, added_group_ids: [g.id], removed_group_ids: [], source: 'manual' },
      { customer_id: a, added_group_ids: [], removed_group_ids: [g.id], source: 'manual' },
    ]);
    const timeline = ok<{ items: { type: string }[] }>(
      await app.call(reader, 'GET', `/customer/${a}/timeline`),
    );
    expect(timeline.items.map((item) => item.type)).toEqual(
      expect.arrayContaining(['group_joined', 'group_left']),
    );
  });

  it('removes time-boxed members after valid_until (expiry job)', async () => {
    const g = await group({});
    const a = await customer();
    ok(
      await post(writer, `/customer-group/${g.id}/add-members`, {
        customer_ids: [a],
        valid_until: new Date(Date.now() + 60_000).toISOString(),
      }),
    );
    await groupsTick(() => new Date(Date.now() + 120_000));
    expect(ok<Group>(await app.call(reader, 'GET', `/customer-group/${g.id}`)).member_count).toBe(
      0,
    );
    expect((await membershipEvents(a)).at(-1)).toMatchObject({
      removed_group_ids: [g.id],
      source: 'expiry',
    });
  });

  it('BR-F14-35: rule-based groups refuse manual members; static groups refuse recompute', async () => {
    const rules = { match: 'all', conditions: [{ field: 'orders_count', op: 'gte', value: 1 }] };
    const ruled = await group({ kind: 'rule_based', rules });
    const a = await customer();
    const refused = await post(writer, `/customer-group/${ruled.id}/add-members`, {
      customer_ids: [a],
    });
    expect(errorOf(refused)?.code).toBe('GROUP_IS_RULE_BASED');
    const fixed = await group({});
    expect(errorOf(await post(writer, `/customer-group/${fixed.id}/recompute`))?.code).toBe(
      'NOT_RULE_BASED',
    );
  });
});

describe('rules (F14 §8.5)', () => {
  it('rejects invalid rules with the path of the bad part', async () => {
    const bad = await post(admin, '/customer-group/preview-rules', {
      rules: {
        match: 'all',
        conditions: [
          { field: 'orders_count', op: 'gte', value: 1 },
          { group: { match: 'any', conditions: [{ field: 'tags', op: 'gte', value: ['x'] }] } },
        ],
      },
    });
    expect(errorOf(bad)?.code).toBe('INVALID_RULE');
    expect(errorOf(bad)?.field).toBe('rules.conditions[1].group.conditions[0].op');
    const unavailable = await post(admin, '/customer-group/preview-rules', {
      rules: { match: 'all', conditions: [{ field: 'loyalty_tier', op: 'in', value: ['x'] }] },
    });
    expect(errorOf(unavailable)?.details?.['reason']).toBe('not_available');
    const noCurrency = await post(admin, '/customer-group/preview-rules', {
      rules: { match: 'all', conditions: [{ field: 'spent', op: 'gte', value: { amount: '1' } }] },
    });
    expect(errorOf(noCurrency)?.field).toBe('rules.conditions[0].value.currency');
  });

  it('previews and fully recomputes a rule-based group in the background job', async () => {
    const tag = `wholesale-${String(Date.now())}`;
    const a = await customer({ tags: [tag], company_name: 'Agro d.o.o.' });
    const b = await customer({ tags: [tag] });
    await customer();
    const rules = {
      match: 'all',
      conditions: [
        { field: 'tags', op: 'contains_any', value: [tag] },
        {
          group: {
            match: 'any',
            conditions: [
              { field: 'company_name', op: 'is_not_null' },
              { field: 'email_domain', op: 'in', value: ['example.com'] },
            ],
          },
        },
      ],
    };
    const preview = ok<{ matching_count: number; sample: { id: string }[] }>(
      await post(reader, '/customer-group/preview-rules', { rules }),
    );
    expect(preview.matching_count).toBe(2);
    expect(preview.sample.map((item) => item.id).sort()).toEqual([a, b].sort());

    const g = await group({ kind: 'rule_based', rules });
    expect(g.recompute_status).toBe('queued');
    await groupsTick();
    const done = ok<Group>(await app.call(reader, 'GET', `/customer-group/${g.id}`));
    expect(done).toMatchObject({ recompute_status: 'idle', member_count: 2 });

    // Narrowing the rules raises the version and queues a recompute that drops `b`.
    const narrowed = ok<Group>(
      await app.call(admin, 'PATCH', `/customer-group/${g.id}`, {
        rules: {
          match: 'all',
          conditions: [
            { field: 'company_name', op: 'contains', value: 'agro' },
            rules.conditions[0],
          ],
        },
      }),
    );
    expect(narrowed).toMatchObject({ recompute_status: 'queued', rules_version: 2 });
    await groupsTick();
    expect(ok<Group>(await app.call(reader, 'GET', `/customer-group/${g.id}`)).member_count).toBe(
      1,
    );
    expect((await membershipEvents(b)).at(-1)).toMatchObject({
      removed_group_ids: [g.id],
      source: 'rule',
    });
  });

  it('AC-F14-10: the 5th order makes the customer a member of an orders_count ≥ 5 group', async () => {
    const g = await group({
      kind: 'rule_based',
      rules: { match: 'all', conditions: [{ field: 'orders_count', op: 'gte', value: 5 }] },
    });
    await groupsTick();
    const a = await customer();
    orders.orders.set(raw(a), [placed(40), placed(30), placed(20), placed(10)]);
    // Other rule-based groups of this file (orders_count ≥ 1) also see the stats change.
    const ofGroup = async () =>
      (await membershipEvents(a)).filter((data) =>
        (data['added_group_ids'] as string[]).includes(g.id),
      );
    ok(await post(writer, `/customer/${a}/stats-recompute`));
    expect(await ofGroup()).toEqual([]);
    orders.orders.get(raw(a))?.push(placed(0));
    ok(await post(writer, `/customer/${a}/stats-recompute`));
    expect(await ofGroup()).toEqual([
      { customer_id: a, added_group_ids: [g.id], removed_group_ids: [], source: 'rule' },
    ]);
    const pricing = await app.inEnvironment(() =>
      new CustomerGroupPricingContext().groupsOf(raw(a)),
    );
    expect(pricing).toContain(raw(g.id, 'cgr'));
  });
});

describe('pricing context and delete (BR-F14-38, BR-F14-39)', () => {
  it('leaves archived groups out of the pricing context', async () => {
    const g = await group({});
    const a = await customer();
    ok(await post(writer, `/customer-group/${g.id}/add-members`, { customer_ids: [a] }));
    const groupsOf = () =>
      app.inEnvironment(() => new CustomerGroupPricingContext().groupsOf(raw(a)));
    expect(await groupsOf()).toEqual([raw(g.id, 'cgr')]);
    ok(await post(writer, `/customer-group/${g.id}/archive`));
    expect(await groupsOf()).toEqual([]);
  });

  it('AC-F14-11: a group a price list uses is refused with DEPENDENCY unless forced with pricing rights', async () => {
    const g = await group({});
    const a = await customer();
    ok(await post(writer, `/customer-group/${g.id}/add-members`, { customer_ids: [a] }));
    const list = ok<{ id: string }>(
      await post(admin, '/price-list', {
        name: unique('Wholesale prices'),
        channel_id: channel.id,
        assignments: [{ type: 'customer_group', id: g.id }],
      }),
      201,
    );
    const refused = await app.call(writer, 'DELETE', `/customer-group/${g.id}`, {});
    expect(errorOf(refused)?.code).toBe('DEPENDENCY');
    const noRights = await app.call(writer, 'DELETE', `/customer-group/${g.id}`, { force: true });
    expect(errorOf(noRights)?.code).toBe('PERMISSION_DENIED');
    expect(ok<Group>(await app.call(reader, 'GET', `/customer-group/${g.id}`)).id).toBe(g.id);

    ok(await app.call(admin, 'DELETE', `/customer-group/${g.id}`, { force: true }));
    expect((await app.call(reader, 'GET', `/customer-group/${g.id}`)).status).toBe(404);
    const detail = ok<{ assignments: Json[] }>(
      await app.call(admin, 'GET', `/price-list/${list.id}`),
    );
    expect(detail.assignments).toEqual([]);
    expect((await membershipEvents(a)).at(-1)).toMatchObject({ removed_group_ids: [g.id] });
    const remaining = await app.inEnvironment(() =>
      db.execute(
        sql`select 1 from customer_group_member where customer_group_id = ${raw(g.id, 'cgr')}`,
      ),
    );
    expect(remaining.rows).toHaveLength(0);
  });

  it('F12 refuses a price-list assignment to a group that does not exist', async () => {
    const missing = await post(admin, '/price-list', {
      name: unique('Ghost'),
      channel_id: channel.id,
      assignments: [{ type: 'customer_group', id: `cgr_${'1'.repeat(22)}` }],
    });
    expect(errorOf(missing)?.code).toBe('NOT_FOUND');
  });
});

describe('sign-up and profile changes (F14 §5.7, §8.5.2)', () => {
  it('puts a registered shopper into auto-assign static groups', async () => {
    const g = await group({ auto_assign_on_signup: true });
    const pk = await publishable();
    const email = `${unique('shopper').replaceAll(' ', '.')}@example.com`;
    const registered = ok<{ customer: { id: string } }>(
      await storefront(pk, '/customer/register', {
        email,
        password: 'Plavi konj 2026!',
        channel: channel.id,
      }),
    );
    expect(await membershipEvents(registered.customer.id)).toEqual([
      {
        customer_id: registered.customer.id,
        added_group_ids: [g.id],
        removed_group_ids: [],
        source: 'signup_default',
      },
    ]);
    expect(
      errorOf(
        await post(admin, '/customer-group', {
          name: unique('Bad'),
          kind: 'rule_based',
          auto_assign_on_signup: true,
          rules: { match: 'all', conditions: [{ field: 'orders_count', op: 'gte', value: 1 }] },
        }),
      )?.field,
    ).toBe('auto_assign_on_signup');
  });

  it('evaluates rules when staff create or update a customer', async () => {
    const tag = `vip-${String(Date.now())}`;
    const g = await group({
      kind: 'rule_based',
      rules: { match: 'all', conditions: [{ field: 'tags', op: 'contains_any', value: [tag] }] },
    });
    await groupsTick();
    const a = await customer({ tags: [tag] });
    expect(await membershipEvents(a)).toEqual([
      { customer_id: a, added_group_ids: [g.id], removed_group_ids: [], source: 'rule' },
    ]);
    ok(await app.call(admin, 'PATCH', `/customer/${a}`, { tags: [] }));
    expect((await membershipEvents(a)).at(-1)).toMatchObject({ removed_group_ids: [g.id] });
  });
});
