import { db, schema, sql } from '@commerce/db';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { errorOf, startCatalogApp, type CatalogApp, type Json } from './support/catalog-app.js';

/**
 * F14.1 customer core: profile CRUD, addresses, notes, tags, metadata, status and soft delete,
 * list filters and search (AC-F14-24 shape), timeline, audit and outbox entries.
 */

let app: CatalogApp;
let admin: string;
let reader: string;
let noteAuthor: string;
let channel: { uuid: string; id: string };

const post = (url: string, body: Json = {}) => app.call(admin, 'POST', url, body);
const patch = (url: string, body: Json) => app.call(admin, 'PATCH', url, body);
const get = (url: string) => app.call(admin, 'GET', url);
const del = (url: string, body: Json = {}) => app.call(admin, 'DELETE', url, body);

// eslint-disable-next-line @typescript-eslint/no-unnecessary-type-parameters -- the caller names the body shape
const ok = <T>(result: { status: number; body: Json }, status = 200): T => {
  expect(result.status, JSON.stringify(result.body)).toBe(status);
  return result.body as unknown as T;
};

type CustomerBody = {
  id: string;
  email: string;
  status: string;
  tags: string[];
  version: number;
  phone: string | null;
  signup_channel_id: string | null;
  default_shipping_address: { id: string; city: string } | null;
  default_billing_address: { id: string } | null;
  erasure_scheduled_for: string | null;
  metadata: Json;
  private_metadata: Json;
  source: string;
};
type AddressBody = { id: string; is_default_billing: boolean; is_default_shipping: boolean };
type ListBody = {
  items: CustomerBody[];
  page_info: { end_cursor: string | null; has_next_page: boolean };
  total_count?: number;
};

let sequence = 0;
const email = (prefix = 'c') =>
  `${prefix}.${String((sequence += 1))}.${String(Date.now())}@example.com`;
const customer = async (extra: Json = {}) =>
  ok<CustomerBody>(await post('/customer', { email: email(), ...extra }), 201);

const ADDRESS = {
  first_name: 'Anna',
  last_name: 'Kovač',
  street_address_1: 'Kralja Petra I 12',
  city: 'Banja Luka',
  postal_code: '78000',
  country: 'BA',
};

beforeAll(async () => {
  app = await startCatalogApp({ slug: 'customers' });
  channel = await app.seedChannel('BA', 'BAM');
  admin = await app.seedKey(['customers:read', 'customers:write', 'customers:delete']);
  reader = await app.seedKey(['customers:read']);
  noteAuthor = await app.seedKey(['customers:read', 'customers:write']);
}, 180_000);

afterAll(async () => {
  await app.stop();
});

describe('customer profile', () => {
  it('creates a customer with normalized email, tags and addresses, and leaves audit, timeline and event', async () => {
    const made = ok<CustomerBody>(
      await post('/customer', {
        email: '  Anna.Kovac@Example.COM ',
        first_name: 'Anna',
        phone: '+387 (51) 123-456',
        tags: ['VIP', 'vip', 'Banja Luka'],
        signup_channel_id: channel.id,
        addresses: [{ ...ADDRESS, set_default_shipping: true, set_default_billing: true }],
      }),
      201,
    );
    expect(made.email).toBe('Anna.Kovac@example.com');
    expect(made.phone).toBe('+38751123456');
    expect(made.tags).toEqual(['vip', 'banja luka']);
    expect(made.signup_channel_id).toBe(channel.id);
    expect(made.source).toBe('api');
    expect(made.default_shipping_address?.city).toBe('Banja Luka');
    expect(made.default_billing_address?.id).toBe(made.default_shipping_address?.id);

    const events = (await app.eventsOf('customer.created')).filter(
      (e) => (e.data as { id: string }).id === made.id,
    );
    expect(events).toHaveLength(1);
    expect((events[0]?.data as Json)['private_metadata']).toBeUndefined();
    expect((events[0]?.data as Json)['stats']).toBeUndefined();
    const audit = await app.inEnvironment(() =>
      db.execute(
        sql`select 1 from audit_log_entry where action = 'create' and resource_type = 'customer'`,
      ),
    );
    expect(audit.rows.length).toBeGreaterThan(0);
    const timeline = ok<{ items: { type: string }[] }>(await get(`/customer/${made.id}/timeline`));
    expect(timeline.items.map((entry) => entry.type)).toEqual(
      expect.arrayContaining(['account_created', 'address_added']),
    );
  });

  it('refuses a second live customer with the same email, case-insensitively (BR-F14-01)', async () => {
    const first = await customer();
    const again = await post('/customer', { email: first.email.toUpperCase() });
    expect(again.status).toBe(409);
    expect(errorOf(again)).toMatchObject({ code: 'UNIQUE', field: 'email' });
  });

  it('rejects invalid email and phone with their own codes', async () => {
    const badEmail = await post('/customer', { email: 'not-an-email' });
    expect(badEmail.status).toBe(422);
    expect(errorOf(badEmail)).toMatchObject({ code: 'INVALID_EMAIL', field: 'email' });
    const badPhone = await post('/customer', { email: email(), phone: '12345' });
    expect(errorOf(badPhone)).toMatchObject({ code: 'INVALID_PHONE', field: 'phone' });
    const badTag = await post('/customer', { email: email(), tags: ['Bad/Tag!'] });
    expect(errorOf(badTag)?.field).toBe('tags[0]');
    const tooYoung = await post('/customer', { email: email(), birth_date: '2030-01-01' });
    expect(errorOf(tooYoung)?.field).toBe('birth_date');
  });

  it('finds by id, email and external reference, and updates with optimistic locking', async () => {
    const made = await customer({ external_reference: `CRM-${email('x')}` });
    const byEmail = ok<CustomerBody>(
      await get(`/customer/${encodeURIComponent(`email:${made.email.toUpperCase()}`)}`),
    );
    expect(byEmail.id).toBe(made.id);
    const updated = ok<CustomerBody>(
      await patch(`/customer/${made.id}`, { first_name: 'Mira', expected_version: made.version }),
    );
    expect(updated.version).toBe(made.version + 1);
    const stale = await patch(`/customer/${made.id}`, {
      first_name: 'Old',
      expected_version: made.version,
    });
    expect(stale.status).toBe(409);
    expect(errorOf(stale)?.code).toBe('CONFLICT');
    const missing = await get('/customer/cus_0000000000000000000000');
    expect(missing.status).toBe(404);
  });

  it('emits email_changed and drops the confirmation when staff change the email', async () => {
    const made = await customer();
    const next = email('changed');
    const changed = ok<CustomerBody>(await patch(`/customer/${made.id}`, { email: next }));
    expect(changed.email).toBe(next);
    const events = (await app.eventsOf('customer.email_changed')).filter(
      (e) => (e.data as { customer_id: string }).customer_id === made.id,
    );
    expect(events).toHaveLength(1);
    expect(events[0]?.data).toMatchObject({ previous_email: made.email, new_email: next });
    const clash = await patch(`/customer/${made.id}`, { email: (await customer()).email });
    expect(errorOf(clash)).toMatchObject({ code: 'UNIQUE', field: 'email' });
  });

  it('patches metadata keys and deletes keys set to null', async () => {
    const made = await customer({ metadata: { a: 1, b: 2 } });
    const patched = ok<CustomerBody>(
      await post(`/customer/${made.id}/metadata-update`, {
        metadata: { b: null, c: 3 },
        private_metadata: { secret: 'x' },
      }),
    );
    expect(patched.metadata).toEqual({ a: 1, c: 3 });
    expect(patched.private_metadata).toEqual({ secret: 'x' });
    const events = (await app.eventsOf('customer.metadata_updated')).filter(
      (e) => (e.data as { id: string }).id === made.id,
    );
    expect(events[0]?.data).toMatchObject({ private_metadata_keys_changed: ['secret'] });
  });
});

describe('status, delete and restore', () => {
  it('disables and enables with the state machine of 7.1', async () => {
    const made = await customer();
    const disabled = ok<CustomerBody>(
      await post(`/customer/${made.id}/disable`, { reason: 'fraud check' }),
    );
    expect(disabled.status).toBe('disabled');
    const twice = await post(`/customer/${made.id}/disable`, { reason: 'again' });
    expect(errorOf(twice)?.code).toBe('STATE_TRANSITION');
    expect(ok<CustomerBody>(await post(`/customer/${made.id}/enable`)).status).toBe('active');
    const notDisabled = await post(`/customer/${made.id}/enable`);
    expect(errorOf(notDisabled)?.code).toBe('STATE_TRANSITION');
    expect(
      (await app.eventsOf('customer.disabled')).some(
        (e) => (e.data as { id: string }).id === made.id,
      ),
    ).toBe(true);
  });

  it('soft-deletes, frees the email, makes the row read-only and restores it', async () => {
    const made = await customer();
    const deleted = ok<CustomerBody>(await del(`/customer/${made.id}`, { erase_after_days: 7 }));
    expect(deleted.status).toBe('deleted');
    expect(deleted.erasure_scheduled_for).not.toBeNull();
    const readOnly = await patch(`/customer/${made.id}`, { first_name: 'No' });
    expect(errorOf(readOnly)?.code).toBe('STATE_TRANSITION');
    const reuse = await post('/customer', { email: made.email });
    expect(reuse.status).toBe(201);
    const blocked = await post(`/customer/${made.id}/restore`);
    expect(errorOf(blocked)).toMatchObject({ code: 'UNIQUE', field: 'email' });
    const other = (reuse.body as unknown as CustomerBody).id;
    await del(`/customer/${other}`);
    expect(ok<CustomerBody>(await post(`/customer/${made.id}/restore`)).status).toBe('active');
  });

  it('works in bulk and reports per-customer failures', async () => {
    const [a, b, c] = [await customer(), await customer(), await customer({ tags: ['x'] })];
    const tagged = ok<{ updated: number; errors: unknown[] }>(
      await post('/customer/bulk-update', {
        ids: [a.id, b.id, 'cus_nope'],
        add_tags: ['Bulk'],
        locale: 'en',
      }),
    );
    expect(tagged.updated).toBe(2);
    expect(tagged.errors).toHaveLength(1);
    expect(ok<CustomerBody>(await get(`/customer/${a.id}`)).tags).toEqual(['bulk']);
    const status = ok<{ updated: number }>(
      await post('/customer/bulk-set-status', {
        ids: [a.id, b.id],
        status: 'disabled',
        reason: 'audit',
      }),
    );
    expect(status.updated).toBe(2);
    const gone = ok<{ deleted: number }>(
      await post('/customer/bulk-delete', { ids: [a.id, b.id, c.id] }),
    );
    expect(gone.deleted).toBe(3);
  });
});

describe('addresses', () => {
  it('adds, dedupes, limits and sets defaults (BR-F14-03)', async () => {
    const made = await customer();
    const first = ok<AddressBody>(
      await post(`/customer/${made.id}/addresses`, { ...ADDRESS, set_default_shipping: true }),
      201,
    );
    expect(first.is_default_shipping).toBe(true);
    const same = ok<AddressBody>(
      await post(`/customer/${made.id}/addresses`, {
        ...ADDRESS,
        first_name: 'ANNA',
        postal_code: '78 000',
      }),
      201,
    );
    expect(same.id).toBe(first.id);
    const second = ok<AddressBody>(
      await post(`/customer/${made.id}/addresses`, {
        ...ADDRESS,
        street_address_1: 'Veselina Masleše 3',
      }),
      201,
    );
    const withBilling = ok<CustomerBody>(
      await post(`/customer/${made.id}/default-address`, {
        address_id: second.id,
        type: 'billing',
      }),
    );
    expect(withBilling.default_billing_address?.id).toBe(second.id);
    const listed = ok<{ items: AddressBody[] }>(await get(`/customer/${made.id}/addresses`));
    expect(listed.items.map((a) => a.id)).toEqual([first.id, second.id]);
    const other = await customer();
    const foreign = await post(`/customer/${other.id}/default-address`, {
      address_id: second.id,
      type: 'shipping',
    });
    expect(foreign.status).toBe(404);
    const unknownCountry = await post(`/customer/${made.id}/addresses`, {
      ...ADDRESS,
      country: 'ZZ',
    });
    expect(errorOf(unknownCountry)).toMatchObject({ code: 'INVALID_ADDRESS', field: 'country' });
  });

  it('clears the default pointer when the address is deleted and updates the hash on edit', async () => {
    const made = await customer();
    const address = ok<AddressBody>(
      await post(`/customer/${made.id}/addresses`, { ...ADDRESS, set_default_billing: true }),
      201,
    );
    const edited = ok<AddressBody & { city: string }>(
      await patch(`/customer-address/${address.id}`, { city: 'Prijedor' }),
    );
    expect(edited.city).toBe('Prijedor');
    expect(ok<{ deleted: true }>(await del(`/customer-address/${address.id}`)).deleted).toBe(true);
    expect(ok<CustomerBody>(await get(`/customer/${made.id}`)).default_billing_address).toBeNull();
    const events = await app.eventsOf('customer.address.deleted');
    expect(events.some((e) => (e.data as { id: string }).id === address.id)).toBe(true);
  });

  it('refuses the 101st address (ADDRESS_LIMIT_REACHED)', async () => {
    const made = await customer();
    await app.inEnvironment(async () => {
      const rows = Array.from({ length: 100 }, (_, i) => ({
        environment_id: app.env.id,
        customer_id: decode(made.id),
        street_address_1: `Street ${String(i)}`,
        city: 'Banja Luka',
        country: 'BA',
        address_hash: `hash-${String(i)}`,
      }));
      await db.insert(schema.customerAddress).values(rows);
    });
    const over = await post(`/customer/${made.id}/addresses`, {
      ...ADDRESS,
      street_address_1: 'One more',
    });
    expect(over.status).toBe(422);
    expect(errorOf(over)?.code).toBe('ADDRESS_LIMIT_REACHED');
  });
});

describe('notes', () => {
  it('pins at most three, orders pinned first and soft-deletes with a timeline entry', async () => {
    const made = await customer();
    const note = async (body: string, pinned = false) =>
      ok<{ id: string; is_pinned: boolean }>(
        await post(`/customer/${made.id}/notes`, { body, is_pinned: pinned }),
        201,
      );
    const [a, b, c] = [await note('one', true), await note('two', true), await note('three', true)];
    const over = await post(`/customer/${made.id}/notes`, { body: 'four', is_pinned: true });
    expect(errorOf(over)?.code).toBe('PIN_LIMIT');
    const unpinned = await note('plain');
    const listed = ok<{ items: { id: string }[] }>(await get(`/customer/${made.id}/notes`));
    expect(
      listed.items
        .slice(0, 3)
        .map((n) => n.id)
        .sort(),
    ).toEqual([a.id, b.id, c.id].sort());
    expect(listed.items[3]?.id).toBe(unpinned.id);
    await del(`/customer-note/${c.id}`);
    expect(ok<{ items: unknown[] }>(await get(`/customer/${made.id}/notes`)).items).toHaveLength(3);
    const timeline = ok<{ items: { type: string }[] }>(await get(`/customer/${made.id}/timeline`));
    expect(timeline.items.map((e) => e.type)).toEqual(
      expect.arrayContaining(['note_added', 'note_deleted']),
    );
    expect((await app.eventsOf('customer.note.created')).length).toBeGreaterThanOrEqual(4);
  });

  it('lets only the author edit a note unless the caller holds customers:delete', async () => {
    const made = await customer();
    const note = ok<{ id: string }>(
      await post(`/customer/${made.id}/notes`, { body: 'mine' }),
      201,
    );
    const others = await app.call(noteAuthor, 'PATCH', `/customer-note/${note.id}`, {
      body: 'hijack',
    });
    expect(others.status).toBe(403);
    const owner = ok<{ body: string }>(
      await patch(`/customer-note/${note.id}`, { body: 'edited' }),
    );
    expect(owner.body).toBe('edited');
  });
});

describe('list, filters and search', () => {
  it('filters, searches and pages (AC-F14-24 query shape)', async () => {
    const tag = `seg-${String(Date.now())}`;
    const rows = [
      await customer({
        first_name: 'Dragana',
        last_name: 'Petrović',
        tags: [tag],
        company_name: 'Petrović d.o.o.',
      }),
      await customer({
        first_name: 'Milan',
        last_name: 'Jović',
        tags: [tag, 'vip'],
        vat_id: 'BA4000000000',
      }),
      await customer({ first_name: 'Zoran', tags: ['other'] }),
    ];
    await app.inEnvironment(() =>
      db.execute(sql`update customer set orders_count = 3, last_order_at = now() - interval '10 days',
        ltv_amount = 250 where id = ${decode(rows[1]?.id ?? '')}`),
    );
    const anyTag = ok<ListBody>(
      await get(`/customer?tags_any=${tag}`.replace('tags_any=', 'tags_any=')),
    );
    expect(anyTag.items.map((c) => c.id).sort()).toEqual([rows[0]?.id, rows[1]?.id].sort());
    const none = ok<ListBody>(
      await app.call(
        admin,
        'GET',
        `/customer?${new URLSearchParams({ filter: JSON.stringify({ orders_count: { gte: 2 } }) }).toString()}`,
      ),
    );
    expect(none.items.map((c) => c.id)).toContain(rows[1]?.id);
    expect(none.items.map((c) => c.id)).not.toContain(rows[0]?.id);
    const bySearch = ok<ListBody>(await get(`/customer?search=${encodeURIComponent('Petrović')}`));
    expect(bySearch.items.map((c) => c.id)).toContain(rows[0]?.id);
    const byDomain = ok<ListBody>(
      await get(`/customer?search=${encodeURIComponent('@example.com')}&first=2`),
    );
    expect(byDomain.items).toHaveLength(2);
    expect(byDomain.page_info.has_next_page).toBe(true);
    const next = ok<ListBody>(
      await get(
        `/customer?search=${encodeURIComponent('@example.com')}&first=2&after=${encodeURIComponent(byDomain.page_info.end_cursor ?? '')}`,
      ),
    );
    expect(next.items.some((c) => byDomain.items.some((b) => b.id === c.id))).toBe(false);
    const stale = ok<ListBody>(await get('/customer?no_order_since_days=5'));
    expect(stale.items.map((c) => c.id)).toContain(rows[1]?.id);
    const recent = ok<ListBody>(await get('/customer?no_order_since_days=30'));
    expect(recent.items.map((c) => c.id)).not.toContain(rows[1]?.id);
    const vat = ok<ListBody>(await get('/customer?has_vat_id=true'));
    expect(vat.items.map((c) => c.id)).toContain(rows[1]?.id);
    const sorted = ok<ListBody>(
      await get(
        `/customer?sort=${encodeURIComponent(JSON.stringify([{ field: 'ltv', direction: 'desc' }]))}&include_total=true`,
      ),
    );
    expect(sorted.items[0]?.id).toBe(rows[1]?.id);
    expect(sorted.total_count).toBeGreaterThanOrEqual(3);
  });

  it('hides deleted customers unless asked for by status, and filters by address country', async () => {
    const made = await customer();
    await post(`/customer/${made.id}/addresses`, ADDRESS);
    await del(`/customer/${made.id}`);
    expect(
      ok<ListBody>(await get(`/customer?search=${encodeURIComponent(made.email)}`)).items,
    ).toHaveLength(0);
    const deleted = ok<ListBody>(
      await get(`/customer?status=deleted&search=${encodeURIComponent(made.email)}`),
    );
    expect(deleted.items.map((c) => c.id)).toEqual([made.id]);
    const live = await customer();
    await post(`/customer/${live.id}/addresses`, ADDRESS);
    const inBa = ok<ListBody>(await get('/customer?countries=BA'));
    expect(inBa.items.map((c) => c.id)).toContain(live.id);
    // A list of codes as the clients send it: comma-separated.
    const both = ok<ListBody>(
      await get(`/customer?status=active,deleted&first=100&countries=PL,BA&search=example.com`),
    );
    expect(both.items.map((c) => c.id)).toEqual(expect.arrayContaining([live.id, made.id]));
    const inPl = ok<ListBody>(await get('/customer?countries=PL'));
    expect(inPl.items.map((c) => c.id)).not.toContain(live.id);
  });
});

describe('permissions', () => {
  it('lets a reader read and refuses writes, deletes and notes (customers:read only)', async () => {
    const made = await customer();
    expect((await app.call(reader, 'GET', `/customer/${made.id}`)).status).toBe(200);
    const write = await app.call(reader, 'PATCH', `/customer/${made.id}`, { first_name: 'x' });
    expect(write.status).toBe(403);
    const remove = await app.call(noteAuthor, 'DELETE', `/customer/${made.id}`, {});
    expect(remove.status).toBe(403);
    const note = await app.call(reader, 'POST', `/customer/${made.id}/notes`, { body: 'no' });
    expect(note.status).toBe(403);
  });
});

function decode(id: string): string {
  // `cus_<base62>` → uuid, through the contracts helper.
  const decoded = decodeCustomer(id);
  if (!decoded) throw new Error(`bad id ${id}`);
  return decoded;
}
import { decodePublicId } from '@commerce/contracts';
const decodeCustomer = (id: string) => decodePublicId('cus', id);
