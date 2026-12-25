import { createHash } from 'node:crypto';
import { decodePublicId, encodePublicId } from '@commerce/contracts';
import { db, newId, runInScope, schema, sql } from '@commerce/db';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { generateToken } from '../src/api-keys/token.js';
import { CustomersModule } from '../src/customers/customers.module.js';
import { toCsv } from '../src/customers/privacy/bundle.js';
import { provisionMedia } from '../src/media/provisioning.js';
import { InMemoryMediaStorage } from '../src/media/storage.memory.js';
import { extractEntry, readZip } from '../src/media/zip.js';
import {
  errorOf,
  startCatalogApp,
  uniqueName,
  type ApiResult,
  type CatalogApp,
  type Json,
} from './support/catalog-app.js';
import { ok } from './support/order-fixtures.js';
import { placedOrder } from './support/placed-order.js';

/**
 * F14.10 data requests (§7.4, §8.16, §8.17): the export file (AC-F14-14), the erasure across the
 * modules (AC-F14-13), its grace period, open orders (E16), requests by email, failures and
 * retries, and the shopper's own export.
 */

const DAY = 86_400_000;
const storage = new InMemoryMediaStorage();
let app: CatalogApp;
let staff: string;
let clerk: string;
let publishable: string;
let channel: { uuid: string; id: string };
let product: { id: string; variant: string };

type Request = {
  id: string;
  type: string;
  status: string;
  source: string;
  customer_id: string | null;
  subject_email: string | null;
  subject_email_hash: string | null;
  scheduled_for: string | null;
  is_waiting_for_orders: boolean;
  sections: {
    section: string;
    status: string;
    records: number;
    retained: number;
    retained_reason: string | null;
  }[];
  is_downloadable: boolean;
  export_expires_at: string | null;
  download_count: number;
  failure_reason: string | null;
};
type Person = { id: string; uuid: string; email: string };

const post = (url: string, body: Json = {}, key = staff) => app.call(key, 'POST', url, body);
const get = (url: string, key = staff) => app.call(key, 'GET', url);
const request = async (id: string) => ok<Request>(await get(`/gdpr-request/${id}`));
const run = (days = 0) =>
  app.app.get(CustomersModule).runDataRequests(new Date(Date.now() + days * DAY));
const rows = async <T extends Record<string, unknown>>(query: ReturnType<typeof sql>) =>
  (await app.inEnvironment(() => db.execute<T>(query))).rows;
const execute = (query: ReturnType<typeof sql>) => app.inEnvironment(() => db.execute(query));

let sequence = 0;
async function person(): Promise<Person> {
  const email = `Ana.${String((sequence += 1))}@example.com`;
  const made = ok<{ id: string; email: string }>(
    await post('/customer', {
      email,
      first_name: 'Ana',
      last_name: 'Kovač',
      phone: '+38765123456',
    }),
    201,
  );
  return { id: made.id, uuid: decodePublicId('cus', made.id) as string, email: made.email };
}
const order = (who: Partial<Person> & { email: string }, status?: 'fulfilled') =>
  placedOrder(app, {
    channelId: channel.uuid,
    ...(who.uuid ? { customerId: who.uuid } : {}),
    email: who.email,
    total: '50.00',
    currency: 'BAM',
    placedAt: new Date(),
    ...(status ? { status } : {}),
  });

const erase = (who: { customer_id?: string; subject_email?: string }, extra: Json = {}) =>
  post('/gdpr-request', { type: 'erasure', ...who, legal_basis_note: 'Ticket 7', ...extra });
const exportOf = (who: { customer_id?: string; subject_email?: string }, key = staff) =>
  post('/gdpr-request', { type: 'export', ...who, legal_basis_note: 'Ticket 8' }, key);

/** Runs the job until the pipeline has checked the export file. */
async function exported(id: string): Promise<Request> {
  await vi.waitFor(
    async () => {
      await run();
      expect((await request(id)).status).toBe('completed');
    },
    { timeout: 15_000, interval: 150 },
  );
  return request(id);
}

/** The files of the newest export in the storage. */
function bundle(id: string): Map<string, string> {
  for (const object of [...storage.objects.values()].reverse()) {
    if (object.contentType !== 'application/zip') continue;
    const bytes = new Uint8Array(object.body);
    const files = new Map(
      readZip(bytes, { skipHidden: false }).entries.map((entry) => [
        entry.path,
        Buffer.from(extractEntry(bytes, entry)).toString('utf8'),
      ]),
    );
    if (files.get('manifest.json')?.includes(id)) return files;
  }
  throw new Error('no export file');
}

let ipCounter = 0;
async function sf(
  path: string,
  body: Json | undefined,
  options: { token?: string; method?: 'GET' | 'POST' } = {},
): Promise<ApiResult> {
  const response = await app.app.inject({
    method: options.method ?? 'POST',
    url: `/storefront/api${path}`,
    remoteAddress: `198.51.100.${String((ipCounter += 1))}`,
    headers: {
      host: '127.0.0.1',
      authorization: `Bearer ${publishable}`,
      ...(options.token ? { 'x-customer-token': options.token } : {}),
    },
    ...(body === undefined ? {} : { payload: body }),
  });
  return { status: response.statusCode, body: response.json<Json>() };
}

async function shopper(): Promise<Person & { token: string }> {
  const email = `shopper.${String((sequence += 1))}@example.com`;
  const made = ok<{ customer: { id: string } }>(
    await sf('/customer/register', { email, password: 'Plavi konj 2026!', channel: channel.id }),
  );
  const uuid = decodePublicId('cus', made.customer.id) as string;
  const [requested] = await app.eventsOf('customer.confirmation_requested', uuid);
  const confirmed = ok<{ tokens: { token: string } }>(
    await sf('/customer/confirm-account', { token: (requested?.data as Json)['token'] }),
  );
  return { id: made.customer.id, uuid, email, token: confirmed.tokens.token };
}

const searchRow = (query: string, visitor: string, customer: string | null) => ({
  id: newId(),
  created_at: new Date(),
  local_date: new Date().toISOString().slice(0, 10),
  channel_id: channel.uuid,
  locale: 'en',
  source: 'search' as const,
  query_raw: query,
  query_normalized: query,
  sort: 'relevance',
  per_page: 24,
  result_count: 1,
  is_zero_result: false,
  engine: 'built_in',
  latency_ms: 1,
  visitor_id: visitor,
  session_id: visitor,
  customer_id: customer,
  ip_truncated: '10.1.2.0/24',
});

beforeAll(async () => {
  app = await startCatalogApp({ slug: 'gdpr', media: { storage, pipelineIntervalMs: 100 } });
  await app.inEnvironment(() => provisionMedia());
  channel = await app.seedChannel('GD', 'BAM');
  staff = await app.seedKey([
    'customers:read',
    'customers:write',
    'customers:export',
    'customers:erase',
    'customers:delete',
    'products:read',
    'products:write',
    'product_types:write',
  ]);
  clerk = await app.seedKey(['customers:read', 'customers:write']);
  const generated = generateToken('publishable', 'live');
  await runInScope({ kind: 'organization', organizationId: app.orgId }, () =>
    db.insert(schema.apiKey).values({
      id: newId(),
      organization_id: app.orgId,
      store_id: app.env.storeId,
      environment_id: app.env.id,
      kind: 'publishable',
      mode: 'live',
      name: 'storefront',
      token_prefix: generated.prefix as 'pk_live_',
      token_hint: generated.hint,
      secret_hash: null,
      hash_key_id: null,
      publishable_token: generated.token,
      permissions: null,
      status: 'active',
    }),
  );
  publishable = generated.token;
  const type = ok<{ id: string }>(
    await post('/product-type', { name: uniqueName('Type'), has_variants: true }),
    201,
  );
  const made = ok<{ id: string; variants: { id: string }[] }>(
    await post('/product', {
      product_type: type.id,
      name: 'Kettlebell',
      primary_category: encodePublicId('cat', newId()),
      variants: [{ sku: 'KB-1' }],
    }),
    201,
  );
  product = {
    id: decodePublicId('prd', made.id) ?? decodePublicId('prod', made.id) ?? '',
    variant: decodePublicId('var', made.variants[0]?.id ?? '') as string,
  };
}, 240_000);
afterAll(() => app.stop());

describe('exports (§8.16)', () => {
  it('writes cells a spreadsheet reads as text (UTF-8, quotes, formulas)', () => {
    expect(toCsv([{ name: 'Žana, "Z"', note: '=1+1', amount: '-5.00' }, { name: 'B' }])).toBe(
      '\uFEFFname,note,amount\r\n"Žana, ""Z""",\'=1+1,-5.00\r\nB,,\r\n',
    );
  });

  it('AC-F14-14: one file with every section, a private link and an end', async () => {
    const ana = await person();
    const other = await person();
    await order(ana, 'fulfilled');
    // Bought as a guest before the account existed.
    await order({ email: ana.email.toUpperCase() });
    await order(other);
    await app.inEnvironment(() =>
      db.insert(schema.searchQueryLog).values([searchRow('kettlebell 16', 'v-exp', ana.uuid)]),
    );
    const made = ok<Request>(await exportOf({ customer_id: ana.id }), 201);
    expect(made).toMatchObject({ type: 'export', status: 'pending', source: 'api' });
    expect(errorOf(await exportOf({ customer_id: ana.id }))).toMatchObject({
      code: 'STATE_TRANSITION',
      details: { reason: 'already_requested', request_id: made.id },
    });

    const done = await exported(made.id);
    expect(done).toMatchObject({ is_downloadable: true, download_count: 0, failure_reason: null });
    const days = (Date.parse(done.export_expires_at ?? '') - Date.now()) / DAY;
    expect(days).toBeGreaterThan(6.9);
    expect(days).toBeLessThanOrEqual(7);
    expect(done.sections.map((section) => section.section)).toEqual(
      expect.arrayContaining(['orders', 'checkouts', 'searches', 'reviews', 'profile']),
    );

    const files = bundle(made.id);
    expect(files.get('README.txt')).toContain('personal data');
    const orders = JSON.parse(files.get('orders/orders.json') ?? '[]') as Json[];
    expect(orders).toHaveLength(2);
    expect(files.get('orders/orders.csv')).toContain('50.00');
    const profile = JSON.parse(files.get('profile/profile.json') ?? '[]') as Json[];
    expect(profile[0]).toMatchObject({ email: ana.email, first_name: 'Ana', last_name: 'Kovač' });
    expect(files.get('searches/searches.json')).toContain('kettlebell 16');
    expect([...files.values()].join('\n')).not.toContain(other.email);

    const link = ok<{ url: string }>(await post(`/gdpr-request/${made.id}/download-url`));
    expect(link.url).toMatch(/^https?:/);
    expect((await request(made.id)).download_count).toBe(1);
    const [event] = await app.eventsOf('customer.gdpr_export_completed', ana.uuid);
    expect(event?.data).toMatchObject({ customer_id: ana.id, request_id: made.id });

    // Past its period the file is gone; the request stays as the record.
    await run(8);
    expect(await request(made.id)).toMatchObject({ status: 'completed', is_downloadable: false });
    const late = await post(`/gdpr-request/${made.id}/download-url`);
    expect(late.status).toBe(410);
    expect(errorOf(late)?.code).toBe('EXPIRED');
    expect(() => bundle(made.id)).toThrow('no export file');
  });

  it('needs the right permission', async () => {
    const ana = await person();
    expect((await exportOf({ customer_id: ana.id }, clerk)).status).toBe(403);
    expect(
      (
        await post(
          '/gdpr-request',
          { type: 'erasure', customer_id: ana.id, legal_basis_note: 'x' },
          clerk,
        )
      ).status,
    ).toBe(403);
  });

  it('a shopper asks for their own, once a day, and downloads it', async () => {
    const me = await shopper();
    const other = await shopper();
    const mine = { token: me.token };
    const path = '/customer/me/data-export';
    expect(ok(await sf(path, undefined, { ...mine, method: 'GET' }))).toEqual({ export: null });
    const asked = ok<{ id: string; status: string }>(await sf(path, {}, mine));
    expect(asked.status).toBe('pending');
    const again = await sf(path, {}, mine);
    expect(again.status).toBe(429);
    expect(errorOf(again)?.code).toBe('RATE_LIMITED');

    expect((await exported(asked.id)).source).toBe('customer');
    expect(ok(await sf(path, undefined, { ...mine, method: 'GET' }))).toMatchObject({
      export: { id: asked.id, status: 'completed', is_downloadable: true },
    });
    ok(await sf(`${path}/download`, { id: asked.id }, mine));
    expect((await sf(`${path}/download`, { id: asked.id }, { token: other.token })).status).toBe(
      404,
    );
    expect((await sf(path, undefined, { method: 'GET' })).status).toBe(401);
  });
});

describe('erasures (§8.17)', () => {
  it('AC-F14-13: removes the person everywhere and keeps the business records', async () => {
    const ana = await person();
    const other = await person();
    const mine = await order(ana, 'fulfilled');
    const guest = await order({ email: ana.email });
    const theirs = await order(other);
    await app.inEnvironment(async () => {
      await db
        .insert(schema.searchQueryLog)
        .values([
          searchRow('a signed in', 'vis-1', ana.uuid),
          searchRow('b before sign-in', 'vis-1', null),
          searchRow('c other visitor', 'vis-2', null),
          searchRow('d other customer', 'vis-1', other.uuid),
        ]);
      const stock = {
        variant_id: product.variant,
        product_id: product.id,
        channel_id: channel.uuid,
        locale: 'en',
        source: 'storefront' as const,
        expires_at: new Date(Date.now() + DAY),
        cancel_token_hash: 'x',
      };
      await db.insert(schema.stockNotificationRequest).values([
        { ...stock, customer_id: ana.uuid, email: 'work@example.com' },
        { ...stock, email: ana.email },
        { ...stock, email: 'someone@example.com' },
      ]);
    });
    const file = ok<Request>(await exportOf({ customer_id: ana.id }), 201);
    await exported(file.id);

    const made = ok<Request>(await erase({ customer_id: ana.id }, { immediate: true }), 201);
    expect(made.status).toBe('scheduled');
    expect(ok<{ status: string }>(await get(`/customer/${ana.id}`)).status).toBe('deleted');
    await run();

    const done = await request(made.id);
    expect(done).toMatchObject({
      status: 'completed',
      subject_email: null,
      subject_email_hash: createHash('sha256').update(ana.email.toLowerCase()).digest('hex'),
    });
    expect(done.sections.every((section) => section.status === 'completed')).toBe(true);
    expect(done.sections.at(-1)?.section).toBe('profile');

    const [customer] = await rows(
      sql`select status, first_name, phone, email from customer where id = ${ana.uuid}::uuid`,
    );
    expect(customer).toMatchObject({ status: 'erased', first_name: null, phone: null });
    expect(customer?.['email']).toMatch(/^erased-.+@invalid\.invalid$/);
    const orders = await rows<{ id: string; customer_email: string | null; total: string }>(sql`
      select id, customer_email::text, total_gross_amount::text as total from sales_order
      where id in (${mine}::uuid, ${guest}::uuid, ${theirs}::uuid)`);
    for (const id of [mine, guest]) {
      const row = orders.find((found) => found.id === id);
      expect(row?.customer_email ?? '').not.toContain(ana.email);
      expect(Number(row?.total)).toBe(50);
    }
    expect(orders.find((row) => row.id === theirs)?.customer_email).toBe(other.email);

    // BR-F22-049 (AC-F22-44): the rows stay without the person, signed in or not.
    const none = { who: null, visitor: null, ip: null };
    expect(
      await rows(sql`
        select query_normalized as q, customer_id::text as who, visitor_id as visitor,
          ip_truncated::text as ip
        from search_query_log where query_normalized ~ '^[a-d] ' order by 1`),
    ).toEqual([
      { q: 'a signed in', ...none },
      { q: 'b before sign-in', ...none },
      { q: 'c other visitor', who: null, visitor: 'vis-2', ip: '10.1.2.0/24' },
      { q: 'd other customer', who: other.uuid, visitor: 'vis-1', ip: '10.1.2.0/24' },
    ]);
    // F10 §5.14: back-in-stock requests, by customer and by email.
    expect(await rows(sql`select email::text from stock_notification_request`)).toEqual([
      { email: 'someone@example.com' },
    ]);

    // Their earlier export lost its file and its address too (E17).
    expect(await request(file.id)).toMatchObject({ subject_email: null, is_downloadable: false });
    expect(await app.eventsOf('customer.erased', ana.uuid)).toHaveLength(1);
    // Nothing brings the account back.
    expect((await post(`/customer/${ana.id}/restore`)).status).toBe(409);
    expect((await exportOf({ customer_id: ana.id })).status).toBe(409);
  });

  it('waits for the grace period; restoring or cancelling stops it', async () => {
    const ana = await person();
    const made = ok<Request>(await erase({ customer_id: ana.id }), 201);
    expect(made.scheduled_for).not.toBeNull();
    await run();
    expect((await request(made.id)).status).toBe('scheduled');
    ok(await post(`/customer/${ana.id}/restore`));
    expect((await request(made.id)).status).toBe('cancelled');

    const again = ok<Request>(await erase({ customer_id: ana.id }), 201);
    ok(await post(`/gdpr-request/${again.id}/cancel`));
    await run(60);
    expect(ok<{ status: string }>(await get(`/customer/${ana.id}`)).status).toBe('deleted');
    // "Erase now" afterwards opens a new request.
    const now = ok<Request>(await erase({ customer_id: ana.id }, { immediate: true }), 201);
    await run();
    expect((await request(now.id)).status).toBe('completed');
  });

  it('a deletion opens one, and "immediate" brings it forward', async () => {
    const ana = await person();
    ok(await app.call(staff, 'DELETE', `/customer/${ana.id}`, { erase_after_days: 7 }));
    const list = async () =>
      ok<{ items: Request[] }>(
        await get(
          `/gdpr-request?filter=${encodeURIComponent(JSON.stringify({ customer_id: { eq: ana.id } }))}`,
        ),
      ).items;
    const [opened] = await list();
    expect(opened).toMatchObject({ type: 'erasure', status: 'scheduled' });
    const now = ok<Request>(await erase({ customer_id: ana.id }, { immediate: true }), 201);
    expect(now.id).toBe(opened?.id);
    await run();
    expect(await list()).toEqual([expect.objectContaining({ status: 'completed' })]);
  });

  it('E16: open orders refuse it, or hold a due one back', async () => {
    const ana = await person();
    const open = await order(ana);
    const status = (value: string) =>
      execute(sql`update sales_order set status = ${value} where id = ${open}::uuid`);
    await status('unfulfilled');
    const refused = await erase({ customer_id: ana.id });
    expect(refused.status).toBe(409);
    expect(errorOf(refused)).toMatchObject({
      code: 'ACTIVE_ORDERS',
      details: { orders_count: 1 },
    });
    await status('fulfilled');
    const made = ok<Request>(await erase({ customer_id: ana.id }), 201);
    await status('unfulfilled');
    await run(31);
    expect((await request(made.id)).status).toBe('scheduled');
    await status('fulfilled');
    await run(31);
    expect((await request(made.id)).status).toBe('completed');

    // Forced: the open order loses the person as well.
    const second = await person();
    const pending = await order(second);
    await execute(sql`update sales_order set status = 'unfulfilled' where id = ${pending}::uuid`);
    const forced = ok<Request>(
      await erase({ customer_id: second.id }, { force: true, immediate: true }),
      201,
    );
    await run();
    expect((await request(forced.id)).status).toBe('completed');
  });

  it('erases a guest by email', async () => {
    const email = 'guest.only@example.com';
    const id = await order({ email });
    const made = ok<Request>(await erase({ subject_email: email }, { immediate: true }), 201);
    expect(made).toMatchObject({ customer_id: null, subject_email: email });
    await run();
    expect(await request(made.id)).toMatchObject({ status: 'completed', subject_email: null });
    const [row] = await rows<{ email: string | null }>(
      sql`select customer_email::text as email from sales_order where id = ${id}::uuid`,
    );
    expect(row?.email).not.toBe(email);
  });

  it('keeps the guest records of an email that belongs to somebody else by now', async () => {
    const ana = await person();
    ok(await app.call(staff, 'DELETE', `/customer/${ana.id}`, { erase_after_days: 7 }));
    ok(await post('/customer', { email: ana.email }), 201);
    const guest = await order({ email: ana.email });
    await run(8);
    const [row] = await rows<{ email: string | null }>(
      sql`select customer_email::text as email from sales_order where id = ${guest}::uuid`,
    );
    expect(row?.email).toBe(ana.email);
  });

  it('records the failing section, gives up after five runs and resumes on retry', async () => {
    const ana = await person();
    await order(ana, 'fulfilled');
    const made = ok<Request>(await erase({ customer_id: ana.id }, { immediate: true }), 201);
    const module: unknown = app.app.get(CustomersModule);
    const { deps } = module as {
      deps: { personalData: { section: string; erase: () => Promise<unknown> }[] };
    };
    const orders = deps.personalData.find((section) => section.section === 'orders');
    if (!orders) throw new Error('no orders section');
    const quiet = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const broken = vi.spyOn(orders, 'erase').mockRejectedValue(new Error(`boom ${ana.email}`));
    await run();
    const first = await request(made.id);
    expect(first.status).toBe('processing');
    expect(first.sections.at(-1)).toMatchObject({ section: 'orders', status: 'failed' });
    // Later sections wait: the profile still has the email they look for.
    expect(first.sections.some((section) => section.section === 'profile')).toBe(false);
    for (let i = 0; i < 4; i += 1) await run();
    expect(await request(made.id)).toMatchObject({
      status: 'failed',
      failure_reason: 'section:orders',
    });
    expect(quiet.mock.calls.flat().join('\n')).not.toContain(ana.email);
    broken.mockRestore();
    quiet.mockRestore();
    ok(await post(`/gdpr-request/${made.id}/retry`));
    await run();
    expect((await request(made.id)).status).toBe('completed');
  });

  it('rejects with a reason, only before it ran', async () => {
    const ana = await person();
    const made = ok<Request>(await erase({ customer_id: ana.id }, { immediate: true }), 201);
    expect(
      ok(await post(`/gdpr-request/${made.id}/reject`, { reason: 'Not the account holder' })),
    ).toMatchObject({ status: 'rejected', rejection_reason: 'Not the account holder' });
    expect((await post(`/gdpr-request/${made.id}/cancel`)).status).toBe(409);
  });
});
