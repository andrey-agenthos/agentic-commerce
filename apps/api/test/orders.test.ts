import { db, schema, sql } from '@commerce/db';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { insertOrder, type OrderSnapshot } from '../src/orders/create.js';
import { OrderHistoryOfF18 } from '../src/orders/history.js';
import type { StoreNumbering } from '../src/orders/ports.js';
import { ordId } from '../src/orders/support.js';
import { errorOf, startCatalogApp, type CatalogApp, type Json } from './support/catalog-app.js';

/**
 * F18.1 order core: the read API (list, get by id/number/external reference, timeline), notes,
 * tags and metadata, channel order settings, number allocation (§8.17) and the F14 order history.
 * AC-F18-36 (channel restriction), AC-F18-39 (number format) and AC-F18-41 (timeline per mutation).
 */

let app: CatalogApp;
let admin: string;
let pl: { uuid: string; id: string };
let de: { uuid: string; id: string };
let clock = new Date('2026-12-08T10:00:00Z');

const numbering: StoreNumbering = {
  formats: {
    order: { format: '{seq}', start: 1001, reset: 'never', scope: 'environment' },
    draft_order: { format: 'D-{seq}', start: 1, reset: 'never', scope: 'environment' },
    invoice: { format: 'FV/{seq}/{mm}/{yyyy}', start: 1, reset: 'monthly', scope: 'environment' },
    credit_note: { format: 'KOR/{seq}/{yyyy}', start: 1, reset: 'yearly', scope: 'environment' },
    return: { format: 'R-{seq:4}', start: 1, reset: 'never', scope: 'environment' },
    fulfillment: { format: '{order_number}-{seq}', start: 1, reset: 'per_order', scope: 'order' },
  },
  timeZone: 'Europe/Sarajevo',
  nonProductionPrefix: 'TEST-',
};

const deps = {
  numbering: { numbering: () => Promise.resolve(numbering) },
  now: () => clock,
};

const get = (url: string, token = admin) => app.call(token, 'GET', url);
const post = (url: string, body: Json, token = admin) => app.call(token, 'POST', url, body);
const patch = (url: string, body: Json, token = admin) => app.call(token, 'PATCH', url, body);
const del = (url: string, token = admin) => app.call(token, 'DELETE', url);

// eslint-disable-next-line @typescript-eslint/no-unnecessary-type-parameters -- the caller names the body shape
const ok = <T = Json>(result: { status: number; body: Json }, status = 200): T => {
  expect(result.status, JSON.stringify(result.body)).toBe(status);
  return result.body as unknown as T;
};

async function place(channel: { uuid: string }, code: string, extra: Partial<OrderSnapshot> = {}) {
  return app.inEnvironment(() =>
    insertOrder(
      deps,
      {
        requestId: 'req_test',
        principal: { actor: { type: 'system', id: null } },
        environmentId: app.env.id,
        environmentKind: 'production',
      },
      {
        channelId: channel.uuid,
        channelCode: code,
        currency: 'BAM',
        customerEmail: 'ana@example.com',
        billingAddress: {
          first_name: 'Ana',
          last_name: 'Kovač',
          street_address_1: 'Kralja Petra I 1',
          city: 'Banja Luka',
          postal_code: '78000',
          country: 'BA',
        },
        shippingAddress: {
          first_name: 'Ana',
          last_name: 'Kovač',
          street_address_1: 'Kralja Petra I 1',
          city: 'Banja Luka',
          postal_code: '78000',
          country: 'BA',
        },
        shippingNet: '8.5470',
        shippingGross: '10.0000',
        shippingMethodName: 'Courier',
        lines: [
          {
            productName: 'Linen shirt',
            variantName: 'M',
            sku: 'SHIRT-M',
            quantity: 2,
            unitPriceNet: '42.7350',
            unitPriceGross: '50.0000',
            taxRate: '17',
          },
        ],
        ...extra,
      },
    ),
  );
}

const eventCount = (orderId: string) =>
  app.inEnvironment(async () => {
    const found = await db.execute<{ n: string }>(
      sql`select count(*)::text as n from order_event where order_id = ${orderId}`,
    );
    return Number(found.rows[0]?.n ?? 0);
  });

beforeAll(async () => {
  app = await startCatalogApp({ slug: 'orders', orders: deps });
  admin = await app.seedKey([
    'orders:read',
    'orders:write',
    'orders:settings',
    'channels:read',
    'settings:read',
    'customers:read',
    'customers:write',
  ]);
  pl = await app.seedChannel('PL', 'BAM');
  de = await app.seedChannel('DE', 'BAM');
}, 120_000);

afterAll(async () => {
  await app.stop();
});

describe('F18.1 order read API', () => {
  it('gets an order by id, #number, number: and ext:, with lines and totals', async () => {
    const order = await place(pl, 'PL');
    expect(order.number).toMatch(/^\d+$/);
    expect(order.status).toBe('unfulfilled');
    ok(await patch(`/order/${ordId(order.id)}`, { external_reference: 'ERP-77' }));

    for (const ref of [
      ordId(order.id),
      encodeURIComponent(`#${order.number as string}`),
      `number:${order.number as string}`,
      'ext:ERP-77',
    ]) {
      const body = ok(await get(`/order/${ref}`));
      expect(body['id']).toBe(ordId(order.id));
    }
    const body = ok<{
      lines: { sku: string; quantity_to_fulfill: number; total_price: { gross: string } }[];
      totals: { total: { gross: string; net: string }; shipping: { gross: string } };
      payment: { amount_due: string; charge_status: string };
      channel: { code: string };
      customer: { first_name: string; is_guest: boolean };
      available_actions: string[];
    }>(await get(`/order/${ordId(order.id)}`));
    expect(body.lines[0]).toMatchObject({ sku: 'SHIRT-M', quantity_to_fulfill: 2 });
    expect(body.lines[0]?.total_price.gross).toBe('100.00');
    expect(body.totals.total.gross).toBe('110.00');
    expect(body.totals.shipping.gross).toBe('10.00');
    expect(body.payment).toMatchObject({ amount_due: '110.00', charge_status: 'none' });
    expect(body.channel.code).toBe('PL');
    expect(body.customer).toMatchObject({ first_name: 'Ana', is_guest: true });
    // Only actions whose operations exist (F18.1: notes; F18.13: invoices).
    expect(body.available_actions).toEqual(['add_note', 'hold', 'request_invoice']);

    expect(errorOf(await get('/order/number:does-not-exist'))?.code).toBe('NOT_FOUND');
  });

  it('lists orders with search, filters, tags and the summary shape', async () => {
    const tagged = await place(pl, 'PL', { customerEmail: 'marko@example.com' });
    ok(await patch(`/order/${ordId(tagged.id)}`, { tags_add: ['VIP', ' wholesale '] }));

    const byEmail = ok<{ items: Json[] }>(await get('/order?search=marko'));
    expect(byEmail.items.map((item) => item['id'])).toEqual([ordId(tagged.id)]);
    expect(byEmail.items[0]).toMatchObject({
      customer: { name: 'Ana Kovač', email: 'marko@example.com', is_guest: true },
      channel: { code: 'PL' },
      total: { amount: '110.00', currency: 'BAM' },
      tags: ['vip', 'wholesale'],
    });
    const byNumber = ok<{ items: Json[] }>(
      await get(`/order?search=${encodeURIComponent(`#${tagged.number as string}`)}`),
    );
    expect(byNumber.items).toHaveLength(1);
    const bySku = ok<{ items: Json[] }>(await get('/order?search=shirt-m&include_total=true'));
    expect(bySku.items.length).toBeGreaterThanOrEqual(2);
    const byTag = ok<{ items: Json[] }>(await get('/order?tags_all=vip,wholesale'));
    expect(byTag.items.map((item) => item['id'])).toEqual([ordId(tagged.id)]);
    const byChannel = ok<{ items: Json[] }>(await get(`/order?channel_ids=${de.id}`));
    expect(byChannel.items).toHaveLength(0);
    const filtered = ok<{ items: Json[] }>(
      await get(
        `/order?filter=${encodeURIComponent(JSON.stringify({ and: [{ total_gross: { gte: 110 } }, { status: { eq: 'unfulfilled' } }] }))}`,
      ),
    );
    expect(filtered.items.length).toBeGreaterThanOrEqual(2);
    const bySortNumber = encodeURIComponent(
      JSON.stringify([{ field: 'number', direction: 'asc' }]),
    );
    const paged = ok<{ items: Json[]; page_info: { has_next_page: boolean; end_cursor: string } }>(
      await get(`/order?first=1&sort=${bySortNumber}`),
    );
    expect(paged.items).toHaveLength(1);
    expect(paged.page_info.has_next_page).toBe(true);
    const next = ok<{ items: Json[] }>(
      await get(`/order?first=1&sort=${bySortNumber}&after=${paged.page_info.end_cursor}`),
    );
    expect(next.items[0]?.['id']).not.toBe(paged.items[0]?.['id']);
  });

  it('AC-F18-36: a channel-restricted caller gets NOT_FOUND for an order of another channel', async () => {
    const inPl = await place(pl, 'PL');
    const inDe = await place(de, 'DE');
    const restricted = await app.seedKey(['orders:read', 'orders:write'], [pl.uuid]);

    ok(await get(`/order/${ordId(inPl.id)}`, restricted));
    expect(errorOf(await get(`/order/${ordId(inDe.id)}`, restricted))?.code).toBe('NOT_FOUND');
    expect(errorOf(await get(`/order/number:${inDe.number as string}`, restricted))?.code).toBe(
      'NOT_FOUND',
    );
    expect(errorOf(await get(`/order/${ordId(inDe.id)}/timeline`, restricted))?.code).toBe(
      'NOT_FOUND',
    );
    expect(
      errorOf(await post(`/order/${ordId(inDe.id)}/notes`, { message: 'x' }, restricted))?.code,
    ).toBe('NOT_FOUND');
    const listed = ok<{ items: { channel: { code: string } }[] }>(
      await get('/order?first=100', restricted),
    );
    expect(listed.items.length).toBeGreaterThan(0);
    expect(listed.items.every((item) => item.channel.code === 'PL')).toBe(true);
  });
});

describe('F18.1 number allocation (§8.17)', () => {
  it('AC-F18-39: {channel_code}-{yyyy}-{seq:6}, scope channel, reset yearly', async () => {
    const saved = numbering.formats.order;
    numbering.formats.order = {
      format: '{channel_code}-{yyyy}-{seq:6}',
      start: 1,
      reset: 'yearly',
      scope: 'channel',
    };
    try {
      clock = new Date('2027-01-01T09:00:00Z');
      expect((await place(pl, 'PL')).number).toBe('PL-2027-000001');
      expect((await place(pl, 'PL')).number).toBe('PL-2027-000002');
      expect((await place(de, 'DE')).number).toBe('DE-2027-000001');
      const preview = ok(await get(`/order-number-sequence/order?channel_id=${pl.id}`));
      expect(preview).toMatchObject({
        current_period: '2027',
        next_value: 3,
        preview: 'PL-2027-000003',
        scope_key: pl.id,
      });
      expect(errorOf(await get('/order-number-sequence/order'))?.code).toBe('REQUIRED');
      // A new year in the store's time zone starts over.
      clock = new Date('2027-12-31T23:30:00Z');
      expect((await place(pl, 'PL')).number).toBe('PL-2028-000001');
    } finally {
      numbering.formats.order = saved;
      clock = new Date('2026-12-08T10:00:00Z');
    }
  });

  it('moves past numbers a changed format already produced (collision retry)', async () => {
    const saved = numbering.formats.order;
    numbering.formats.order = { format: 'C{seq}', start: 1, reset: 'never', scope: 'channel' };
    try {
      expect((await place(de, 'DE')).number).toBe('C1');
      expect((await place(de, 'DE')).number).toBe('C2');
      // Same format, the sequence of another channel: C1 and C2 are taken, so the order gets C3.
      expect((await place(pl, 'PL')).number).toBe('C3');
    } finally {
      numbering.formats.order = saved;
    }
  });

  it('prefixes numbers outside production', async () => {
    const order = await app.inEnvironment(() =>
      insertOrder(
        deps,
        {
          requestId: 'req_test',
          principal: { actor: { type: 'system', id: null } },
          environmentId: app.env.id,
          environmentKind: 'development',
        },
        {
          channelId: pl.uuid,
          channelCode: 'PL',
          currency: 'BAM',
          lines: [
            { productName: 'Mug', quantity: 1, unitPriceNet: '8.5470', unitPriceGross: '10' },
          ],
        },
      ),
    );
    expect(order.number).toMatch(/^TEST-\d+$/);
  });
});

describe('F18.1 notes, metadata and the timeline', () => {
  it('AC-F18-41: every order mutation writes an order_event row', async () => {
    const order = await place(pl, 'PL');
    const id = ordId(order.id);
    let before = await eventCount(order.id);
    const note = ok<{ id: string }>(
      await post(`/order/${id}/notes`, { message: 'Call before delivery' }),
      201,
    );
    expect(await eventCount(order.id)).toBeGreaterThan(before);

    before = await eventCount(order.id);
    ok(await patch(`/order-note/${note.id}`, { message: 'Call after 5 pm' }));
    expect(await eventCount(order.id)).toBeGreaterThan(before);

    before = await eventCount(order.id);
    ok(await patch(`/order/${id}`, { tags_add: ['gift'], metadata: { erp: 'A1' } }));
    expect(await eventCount(order.id)).toBeGreaterThan(before);

    before = await eventCount(order.id);
    ok(await del(`/order-note/${note.id}`));
    expect(await eventCount(order.id)).toBeGreaterThan(before);

    const timeline = ok<{ items: { type: string; message: string | null }[] }>(
      await get(`/order/${id}/timeline`),
    );
    const types = timeline.items.map((item) => item.type);
    expect(types).toEqual(
      expect.arrayContaining(['placed', 'confirmed', 'note_updated', 'metadata_updated']),
    );
    // A deleted note leaves the timeline; its deletion stays.
    expect(types).not.toContain('note_added');
    expect(types).toContain('note_deleted');
    const filtered = ok<{ items: { type: string }[] }>(
      await get(`/order/${id}/timeline?types=placed`),
    );
    expect(filtered.items.map((item) => item.type)).toEqual(['placed']);
  });

  it('keeps notes editable by their author for 24 hours; others need orders:manage_notes', async () => {
    const order = await place(pl, 'PL');
    const note = ok<{ id: string; is_customer_visible: boolean }>(
      await post(`/order/${ordId(order.id)}/notes`, {
        message: 'Fragile',
        is_customer_visible: true,
        notify_customer: true,
      }),
      201,
    );
    expect(note.is_customer_visible).toBe(true);
    expect(
      errorOf(
        await post(`/order/${ordId(order.id)}/notes`, { message: 'x', notify_customer: true }),
      )?.code,
    ).toBe('INVALID');
    const [added] = await app.eventsOf('order.note_added');
    expect(added?.channel_id).toBeTruthy();

    const colleague = await app.seedKey(['orders:read', 'orders:write']);
    expect(errorOf(await patch(`/order-note/${note.id}`, { message: 'y' }, colleague))?.code).toBe(
      'PERMISSION_DENIED',
    );
    const lead = await app.seedKey(['orders:read', 'orders:write', 'orders:manage_notes']);
    ok(await patch(`/order-note/${note.id}`, { message: 'Fragile, glass' }, lead));
    expect((await app.eventsOf('order.note_updated')).length).toBeGreaterThan(0);

    clock = new Date(clock.getTime() + 25 * 60 * 60 * 1000);
    try {
      expect(errorOf(await patch(`/order-note/${note.id}`, { message: 'late' }))?.code).toBe(
        'NOTE_EDIT_WINDOW_PASSED',
      );
      expect(errorOf(await del(`/order-note/${note.id}`))?.code).toBe('NOTE_EDIT_WINDOW_PASSED');
    } finally {
      clock = new Date('2026-12-08T10:00:00Z');
    }
  });

  it('updates tags, metadata, external reference and customer note with events and audit', async () => {
    const order = await place(pl, 'PL');
    const other = await place(pl, 'PL');
    const id = ordId(order.id);
    ok(await patch(`/order/${ordId(other.id)}`, { external_reference: 'ERP-1' }));

    const updated = ok<{ tags: string[]; metadata: Json; version: number; customer_note: string }>(
      await patch(`/order/${id}`, {
        tags_add: ['Rush', 'b2b'],
        metadata: { erp: 'X', drop: 1 },
        private_metadata: { secret: true },
        customer_note: 'Ring twice',
      }),
    );
    expect(updated).toMatchObject({
      tags: ['rush', 'b2b'],
      metadata: { erp: 'X', drop: 1 },
      customer_note: 'Ring twice',
      version: 2,
    });
    const again = ok<{ tags: string[]; metadata: Json }>(
      await patch(`/order/${id}`, { tags_remove: ['RUSH'], metadata: { drop: null } }),
    );
    expect(again).toMatchObject({ tags: ['b2b'], metadata: { erp: 'X' } });
    expect(errorOf(await patch(`/order/${id}`, { external_reference: 'ERP-1' }))?.code).toBe(
      'UNIQUE',
    );
    expect(
      errorOf(await patch(`/order/${id}`, { tags_add: ['x'], expected_version: 1 }))?.code,
    ).toBe('CONFLICT');

    const events = await app.eventsOf('order.updated');
    const mine = events.filter((event) => event.subject_id === order.id);
    expect(mine.length).toBe(2);
    const data = mine[0]?.data as Json;
    expect(data['public_token']).toBeUndefined();
    expect(data['private_metadata']).toBeUndefined();
    expect(mine[0]?.channel_id).toBe(pl.uuid);
    const audits = await app.inEnvironment(() =>
      db
        .select()
        .from(schema.auditLogEntry)
        .where(sql`${schema.auditLogEntry.operation} = 'order.update_meta'`),
    );
    expect(audits.length).toBeGreaterThanOrEqual(2);
  });
});

describe('F18.1 channel order settings', () => {
  it('reads defaults lazily and updates with a version, an event and checks', async () => {
    const settings = ok<{
      auto_confirm_orders: boolean;
      version: number;
      return_window_days: number;
    }>(await get(`/channel/${de.id}/order-settings`));
    expect(settings).toMatchObject({
      auto_confirm_orders: true,
      version: 1,
      return_window_days: 30,
    });

    expect(
      errorOf(
        await patch(`/channel/${de.id}/order-settings`, {
          unpaid_order_expiry_minutes: 60,
          unpaid_reminder_offsets_minutes: [30, 90],
        }),
      )?.field,
    ).toBe('unpaid_reminder_offsets_minutes[0]');
    const updated = ok<{
      auto_confirm_orders: boolean;
      version: number;
      restocking_fee_percent: string;
    }>(
      await patch(`/channel/${de.id}/order-settings`, {
        auto_confirm_orders: false,
        restocking_fee_percent: '10',
        expected_version: 1,
      }),
    );
    expect(updated).toMatchObject({
      auto_confirm_orders: false,
      version: 2,
      restocking_fee_percent: '10.0000',
    });
    const [event] = await app.eventsOf('channel.order_settings_updated');
    expect(event?.changes).toMatchObject({ auto_confirm_orders: [true, false] });

    // Without auto-confirmation a new order waits in `unconfirmed`.
    const order = await place(de, 'DE');
    expect(order.status).toBe('unconfirmed');
    expect(order.confirmed_at).toBeNull();
  });
});

describe('F18.1 F14 order history', () => {
  it('counts the placed orders of a customer for the F14 stats', async () => {
    const customer = ok<{ id: string }>(
      await post('/customer', { email: 'history@example.com' }),
      201,
    );
    const uuid = await app.inEnvironment(async () => {
      const found = await db.execute<{ id: string }>(
        sql`select id from customer where email = 'history@example.com'`,
      );
      return found.rows[0]?.id as string;
    });
    expect(customer.id).toBeTruthy();
    await place(pl, 'PL', { customerId: uuid, customerEmail: 'history@example.com' });
    const history = new OrderHistoryOfF18();
    const [count, summaries] = await app.inEnvironment(() =>
      Promise.all([history.ordersOf(uuid), history.summariesOf(uuid)]),
    );
    expect(count).toBe(1);
    expect(summaries[0]).toMatchObject({ currency: 'BAM', total: '110.0000', refunded: '0.0000' });
  });
});
