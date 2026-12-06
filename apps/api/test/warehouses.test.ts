import { db, schema, sql } from '@commerce/db';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { WarehouseBlocker } from '../src/warehouses/ports.js';
import { errorOf, startCatalogApp, type CatalogApp, type Json } from './support/catalog-app.js';

/**
 * F10.1 warehouses: CRUD, validation of opening hours and holidays, click & collect rules
 * (AC-F10-01), soft delete with blockers (AC-F10-37, BR-F10-06), translations, holiday
 * templates, geocoding, audit and outbox entries.
 */

let app: CatalogApp;
let admin: string;
let reader: string;
const blockers = new Map<string, WarehouseBlocker[]>();
let geocoderOnline = false;

const post = (url: string, body: Json = {}) => app.call(admin, 'POST', url, body);
const patch = (url: string, body: Json) => app.call(admin, 'PATCH', url, body);
const get = (url: string) => app.call(admin, 'GET', url);
const del = (url: string, body: Json = {}) => app.call(admin, 'DELETE', url, body);

// eslint-disable-next-line @typescript-eslint/no-unnecessary-type-parameters -- the caller names the body shape
const ok = <T>(result: { status: number; body: Json }, status = 200): T => {
  expect(result.status, JSON.stringify(result.body)).toBe(status);
  return result.body as unknown as T;
};

type WarehouseBody = {
  id: string;
  name: string;
  slug: string;
  country: string | null;
  postal_code: string | null;
  latitude: number | null;
  longitude: number | null;
  is_active: boolean;
  is_private: boolean;
  click_and_collect_option: string;
  timezone: string;
  business_days: number[];
  holidays: Json[];
  opening_hours: Json;
  external_reference: string | null;
  translations: { locale: string; name: string | null; is_outdated: boolean }[];
  version: number;
  fulfillment_cutoff_time: string | null;
  phone: string | null;
  deleted_at: string | null;
};
type ListBody = {
  items: WarehouseBody[];
  page_info: { end_cursor: string | null; has_next_page: boolean };
  total_count?: number;
};

const ADDRESS = {
  street_address_1: 'Kralja Petra I 12',
  city: 'Banja Luka',
  postal_code: '78000',
  country: 'BA',
};
const HOURS = {
  regular: { mon: [{ open: '09:00', close: '17:00' }], sat: [{ open: '10:00', close: '14:00' }] },
};

let sequence = 0;
const nextName = (prefix = 'Warehouse') =>
  `${prefix} ${String((sequence += 1))} ${String(Date.now())}`;
const warehouse = async (extra: Json = {}) =>
  ok<WarehouseBody>(
    await post('/warehouse', { name: nextName(), address: ADDRESS, ...extra }),
    201,
  );

beforeAll(async () => {
  app = await startCatalogApp({
    slug: 'warehouses',
    warehouses: {
      blockers: { find: (id) => Promise.resolve(blockers.get(id) ?? []) },
      geocoder: {
        geocode: () =>
          Promise.resolve(
            geocoderOnline ? { latitude: 44.7722, longitude: 17.191, precision: 'street' } : null,
          ),
      },
    },
  });
  await app.inEnvironment(async () => {
    await db.insert(schema.environmentLocale).values([
      { locale: 'en', is_default: true, sort_order: 0 },
      { locale: 'bs', sort_order: 1 },
    ]);
  });
  admin = await app.seedKey([
    'warehouses:read',
    'warehouses:write',
    'warehouses:delete',
    'translations:write',
  ]);
  reader = await app.seedKey(['warehouses:read']);
}, 180_000);

afterAll(async () => {
  await app.stop();
});

describe('create and read', () => {
  it('creates a warehouse with defaults, an audit entry and an outbox event', async () => {
    const name = nextName('Banja Luka main');
    const made = ok<WarehouseBody>(
      await post('/warehouse', {
        name,
        address: { ...ADDRESS, country: 'ba' },
        phone: '+387 51 123 456',
        fulfillment_cutoff_time: '14:30',
        business_days: [5, 1, 3, 3],
        external_reference: `erp-${name}`,
      }),
      201,
    );
    expect(made.slug).toMatch(/^banja-luka-main-/);
    expect(made.country).toBe('BA');
    expect(made.postal_code).toBe('78000');
    expect(made.is_active).toBe(true);
    expect(made.click_and_collect_option).toBe('disabled');
    expect(made.timezone).toBe('UTC');
    expect(made.business_days).toEqual([1, 3, 5]);
    expect(made.phone).toBe('+38751123456');
    expect(made.fulfillment_cutoff_time).toBe('14:30');
    expect(made.version).toBe(1);

    const events = (await app.eventsOf('warehouse.created')).filter(
      (e) => (e.data as { id: string }).id === made.id,
    );
    expect(events).toHaveLength(1);
    expect((events[0]?.data as Json)['private_metadata']).toBeUndefined();
    const audit = await app.inEnvironment(() =>
      db.execute(
        sql`select 1 from audit_log_entry where action = 'create' and resource_type = 'warehouse'`,
      ),
    );
    expect(audit.rows.length).toBeGreaterThan(0);

    const byId = ok<WarehouseBody>(await get(`/warehouse/${made.id}`));
    expect(byId.name).toBe(name);
    expect(ok<WarehouseBody>(await get(`/warehouse/slug:${made.slug}`)).id).toBe(made.id);
    expect(ok<WarehouseBody>(await get(`/warehouse/ext:erp-${name}`)).id).toBe(made.id);
  });

  it('refuses duplicate names, slugs and external references (BR-F10-01, BR-F10-07)', async () => {
    const first = await warehouse({ external_reference: `x-${nextName()}` });
    const sameName = await post('/warehouse', { name: first.name.toUpperCase(), address: ADDRESS });
    expect(sameName.status).toBe(409);
    expect(errorOf(sameName)).toMatchObject({ code: 'UNIQUE', field: 'name' });
    const sameSlug = await post('/warehouse', {
      name: nextName(),
      slug: first.slug,
      address: ADDRESS,
    });
    expect(errorOf(sameSlug)).toMatchObject({ code: 'UNIQUE', field: 'slug' });
    const sameRef = await post('/warehouse', {
      name: nextName(),
      address: ADDRESS,
      external_reference: first.external_reference,
    });
    expect(errorOf(sameRef)).toMatchObject({ code: 'UNIQUE', field: 'external_reference' });
  });

  it('requires a complete address with a known country', async () => {
    const noCity = await post('/warehouse', {
      name: nextName(),
      address: { street_address_1: 'x', country: 'BA', city: ' ' },
    });
    expect(noCity.status).toBe(422);
    expect(errorOf(noCity)).toMatchObject({ field: 'address.city' });
    const bad = await post('/warehouse', {
      name: nextName(),
      address: { ...ADDRESS, country: 'ZZ' },
    });
    expect(errorOf(bad)).toMatchObject({ code: 'INVALID', field: 'address.country' });
  });

  it('denies writes without warehouses:write and hides nothing from a reader', async () => {
    const made = await warehouse();
    const denied = await app.call(reader, 'POST', '/warehouse', { name: 'x', address: ADDRESS });
    expect(denied.status).toBe(403);
    expect(ok<WarehouseBody>(await app.call(reader, 'GET', `/warehouse/${made.id}`)).id).toBe(
      made.id,
    );
  });
});

describe('click & collect rules', () => {
  it('rejects click & collect on a private warehouse (AC-F10-01)', async () => {
    const made = await warehouse({ is_private: true });
    const result = await patch(`/warehouse/${made.id}`, {
      click_and_collect_option: 'local_stock',
      opening_hours: HOURS,
    });
    expect(result.status).toBe(422);
    expect(errorOf(result)).toMatchObject({ code: 'INVALID', field: 'click_and_collect_option' });
  });

  it('refuses to make a pickup warehouse private (BR-F10-02)', async () => {
    const made = await warehouse({
      click_and_collect_option: 'local_stock',
      opening_hours: HOURS,
    });
    const result = await patch(`/warehouse/${made.id}`, { is_private: true });
    expect(errorOf(result)).toMatchObject({ code: 'INVALID', field: 'is_private' });
  });

  it('needs regular opening hours and a locatable address for a pickup point (BR-F10-03)', async () => {
    const noHours = await post('/warehouse', {
      name: nextName(),
      address: ADDRESS,
      click_and_collect_option: 'all_warehouses',
    });
    expect(noHours.status).toBe(422);
    expect(errorOf(noHours)).toMatchObject({ code: 'PICKUP_HOURS_REQUIRED' });
    const noLocation = await post('/warehouse', {
      name: nextName(),
      address: { street_address_1: 'x', city: 'Banja Luka', country: 'BA' },
      click_and_collect_option: 'local_stock',
      opening_hours: HOURS,
    });
    expect(errorOf(noLocation)).toMatchObject({ code: 'INVALID', field: 'address.postal_code' });
    const located = await post('/warehouse', {
      name: nextName(),
      address: { street_address_1: 'x', city: 'Banja Luka', country: 'BA' },
      latitude: 44.7722,
      longitude: 17.191,
      click_and_collect_option: 'local_stock',
      opening_hours: HOURS,
    });
    const made = ok<WarehouseBody>(located, 201);
    expect(made.latitude).toBe(44.7722);
    expect(made.click_and_collect_option).toBe('local_stock');
  });
});

describe('opening hours, holidays and calendar fields (§5.1.1, §5.1.2)', () => {
  const bad = async (extra: Json, field: string) => {
    const result = await post('/warehouse', { name: nextName(), address: ADDRESS, ...extra });
    expect(result.status, JSON.stringify(result.body)).toBe(422);
    expect(errorOf(result)?.field).toContain(field);
  };

  it('validates opening hours', async () => {
    await bad({ opening_hours: { regular: { xyz: [] } } }, 'opening_hours.regular.xyz');
    await bad(
      { opening_hours: { regular: { mon: [{ open: '9:00', close: '17:00' }] } } },
      'opening_hours.regular.mon[0].open',
    );
    await bad(
      { opening_hours: { regular: { mon: [{ open: '17:00', close: '09:00' }] } } },
      'opening_hours.regular.mon[0]',
    );
    await bad(
      {
        opening_hours: {
          regular: {
            mon: [
              { open: '09:00', close: '13:00' },
              { open: '12:00', close: '18:00' },
            ],
          },
        },
      },
      'opening_hours.regular.mon',
    );
    await bad(
      {
        opening_hours: {
          exceptions: [
            { date: '2026-12-24', intervals: [] },
            { date: '2026-12-24', intervals: [] },
          ],
        },
      },
      'opening_hours.exceptions[1].date',
    );
  });

  it('accepts a midnight close and sorts intervals', async () => {
    const made = await warehouse({
      opening_hours: {
        regular: {
          fri: [
            { open: '18:00', close: '24:00' },
            { open: '09:00', close: '12:00' },
          ],
        },
        exceptions: [{ date: '2026-12-25', intervals: [], note: 'Closed' }],
        note: 'Entrance from the courtyard.',
      },
    });
    const fri = (made.opening_hours['regular'] as Record<string, { open: string }[]>)['fri'];
    expect(fri?.map((i) => i.open)).toEqual(['09:00', '18:00']);
  });

  it('validates holidays and the calendar fields', async () => {
    await bad({ holidays: [{ date: '2026-02-30', name: 'x' }] }, 'holidays[0].date');
    await bad({ holidays: [{ name: 'x' }] }, 'holidays[0]');
    await bad(
      {
        holidays: [
          { date: '2026-12-25', name: 'a' },
          { date: '2026-12-25', name: 'b' },
        ],
      },
      'holidays[1]',
    );
    await bad({ timezone: 'Mars/Olympus' }, 'timezone');
    await bad({ fulfillment_cutoff_time: '25:00' }, 'fulfillment_cutoff_time');
    const made = await warehouse({
      holidays: [
        { month_day: '01-01', name: 'New Year' },
        { date: '2026-12-25', name: 'Xmas' },
      ],
      timezone: 'Europe/Sarajevo',
    });
    expect(made.holidays).toHaveLength(2);
    expect(made.timezone).toBe('Europe/Sarajevo');
  });

  it('adds a country holiday template without duplicating dates', async () => {
    const made = await warehouse({ holidays: [{ date: '2026-05-01', name: 'Own' }] });
    const first = ok<WarehouseBody>(
      await post(`/warehouse/${made.id}/apply-holiday-template`, { country: 'BA', year: 2026 }),
    );
    expect(first.holidays.length).toBe(5);
    expect(first.holidays.filter((h) => h['date'] === '2026-05-01')).toHaveLength(1);
    const again = ok<WarehouseBody>(
      await post(`/warehouse/${made.id}/apply-holiday-template`, { country: 'BA', year: 2026 }),
    );
    expect(again.holidays).toHaveLength(5);
    const unknown = await post(`/warehouse/${made.id}/apply-holiday-template`, {
      country: 'XX',
      year: 2026,
    });
    expect(unknown.status).toBe(404);
  });
});

describe('update, activation and versions', () => {
  it('updates fields, bumps the version and reports changes in the event', async () => {
    const made = await warehouse();
    const updated = ok<WarehouseBody>(
      await patch(`/warehouse/${made.id}`, {
        name: `${made.name} renamed`,
        expected_version: 1,
        processing_days: 3,
      }),
    );
    expect(updated.version).toBe(2);
    const stale = await patch(`/warehouse/${made.id}`, { name: 'again', expected_version: 1 });
    expect(stale.status).toBe(409);
    expect(errorOf(stale)?.code).toBe('CONFLICT');
    const events = (await app.eventsOf('warehouse.updated')).filter(
      (e) => (e.data as { id: string }).id === made.id,
    );
    expect(events.length).toBe(1);
    expect(Object.keys((events[0] as unknown as { changes: Json }).changes)).toEqual(
      expect.arrayContaining(['name', 'processing_days']),
    );
  });

  it('activates and deactivates idempotently', async () => {
    const made = await warehouse();
    const off = ok<WarehouseBody>(
      await post(`/warehouse/${made.id}/set-active`, { is_active: false }),
    );
    expect(off.is_active).toBe(false);
    const events = async () =>
      (await app.eventsOf('warehouse.updated')).filter(
        (e) => (e.data as { id: string }).id === made.id,
      ).length;
    expect(await events()).toBe(1);
    ok<WarehouseBody>(await post(`/warehouse/${made.id}/set-active`, { is_active: false }));
    expect(await events()).toBe(1);
    expect(
      ok<WarehouseBody>(await post(`/warehouse/${made.id}/set-active`, { is_active: true }))
        .is_active,
    ).toBe(true);
  });
});

describe('translations and geocoding', () => {
  it('translates shopper-facing fields and flags outdated translations', async () => {
    const made = await warehouse({ pickup_instructions: 'Ring the bell.' });
    const translated = ok<WarehouseBody>(
      await post(`/warehouse/${made.id}/translate`, {
        locale: 'bs',
        name: 'Skladište Banja Luka',
        pickup_instructions: 'Pozvonite.',
      }),
    );
    expect(translated.translations).toMatchObject([
      { locale: 'bs', name: 'Skladište Banja Luka', is_outdated: false },
    ]);
    const changed = ok<WarehouseBody>(
      await patch(`/warehouse/${made.id}`, { pickup_instructions: 'Use the side door.' }),
    );
    expect(changed.translations[0]?.is_outdated).toBe(true);
    const wrongLocale = await post(`/warehouse/${made.id}/translate`, { locale: 'de', name: 'x' });
    expect(errorOf(wrongLocale)).toMatchObject({ code: 'INVALID', field: 'locale' });
  });

  it('geocodes through the connected geocoder and fails without one', async () => {
    const made = await warehouse();
    geocoderOnline = false;
    const unavailable = await post(`/warehouse/${made.id}/geocode`);
    expect(unavailable.status).toBe(503);
    expect(errorOf(unavailable)?.code).toBe('INTEGRATION_UNAVAILABLE');
    geocoderOnline = true;
    const found = ok<{ latitude: number; longitude: number }>(
      await post(`/warehouse/${made.id}/geocode`),
    );
    expect(found).toMatchObject({ latitude: 44.7722, longitude: 17.191 });
    const after = ok<WarehouseBody>(await get(`/warehouse/${made.id}`));
    expect(after.latitude).toBe(44.7722);
    geocoderOnline = false;
  });
});

describe('soft delete (BR-F10-06, AC-F10-37)', () => {
  it('lists the blockers of a warehouse that still holds stock', async () => {
    const made = await warehouse();
    const raw = await app.inEnvironment(async () => {
      const rows = await db.execute<{ id: string }>(
        sql`select id from warehouse where slug = ${made.slug}`,
      );
      return rows.rows[0]?.id as string;
    });
    blockers.set(raw, [{ type: 'stock', count: 3 }]);
    const refused = await del(`/warehouse/${made.id}`);
    expect(refused.status).toBe(409);
    expect(errorOf(refused)).toMatchObject({
      code: 'DEPENDENCY',
      details: { blockers: [{ type: 'stock', count: 3 }] },
    });
    expect(ok<WarehouseBody>(await get(`/warehouse/${made.id}`)).id).toBe(made.id);
    blockers.delete(raw);
    ok<{ deleted: true }>(await del(`/warehouse/${made.id}`));
  });

  it('hides a deleted warehouse, frees its name and external reference, and emits the event', async () => {
    const reference = `ref-${nextName()}`;
    const made = await warehouse({ external_reference: reference });
    ok<{ deleted: true }>(await del(`/warehouse/${made.id}`));
    expect((await get(`/warehouse/${made.id}`)).status).toBe(404);
    const listed = ok<ListBody>(await get(`/warehouse?search=${encodeURIComponent(made.name)}`));
    expect(listed.items).toHaveLength(0);
    const again = await post('/warehouse', {
      name: made.name,
      address: ADDRESS,
      external_reference: reference,
    });
    expect(again.status, JSON.stringify(again.body)).toBe(201);
    const events = (await app.eventsOf('warehouse.deleted')).filter(
      (e) => (e.data as { id: string }).id === made.id,
    );
    expect(events).toHaveLength(1);
  });

  it('bulk delete reports each warehouse on its own', async () => {
    const free = await warehouse();
    const held = await warehouse();
    const heldRaw = await app.inEnvironment(async () => {
      const rows = await db.execute<{ id: string }>(
        sql`select id from warehouse where slug = ${held.slug}`,
      );
      return rows.rows[0]?.id as string;
    });
    blockers.set(heldRaw, [{ type: 'transfer', ids: ['stt_1'] }]);
    const result = ok<{
      results: { id: string; deleted: boolean; error?: { code: string; blockers?: unknown[] } }[];
    }>(await post('/warehouse/bulk-delete', { ids: [free.id, held.id, 'wh_missing'] }));
    expect(result.results[0]).toMatchObject({ id: free.id, deleted: true });
    expect(result.results[1]).toMatchObject({
      id: held.id,
      deleted: false,
      error: { code: 'DEPENDENCY', blockers: [{ type: 'transfer', ids: ['stt_1'] }] },
    });
    expect(result.results[2]).toMatchObject({ deleted: false, error: { code: 'NOT_FOUND' } });
    blockers.delete(heldRaw);
  });
});

describe('list', () => {
  it('filters, searches, sorts and pages', async () => {
    const tag = `lst${String(Date.now())}`;
    const a = await warehouse({ name: `${tag} Alpha`, address: { ...ADDRESS, city: 'Prijedor' } });
    const b = await warehouse({
      name: `${tag} Beta`,
      is_private: true,
      address: { ...ADDRESS, country: 'HR', city: 'Zagreb', postal_code: '10000' },
    });
    await warehouse({ name: `${tag} Gamma` });
    await post(`/warehouse/${a.id}/set-active`, { is_active: false });

    const all = ok<ListBody>(await get(`/warehouse?search=${tag}&include_total=true`));
    expect(all.items.map((w) => w.name)).toEqual([`${tag} Alpha`, `${tag} Beta`, `${tag} Gamma`]);
    expect(all.total_count).toBe(3);

    const byCity = ok<ListBody>(await get('/warehouse?search=Prijedor'));
    expect(byCity.items.map((w) => w.id)).toContain(a.id);

    const inactive = ok<ListBody>(
      await get(
        `/warehouse?search=${tag}&filter=${encodeURIComponent('{"is_active":{"eq":false}}')}`,
      ),
    );
    expect(inactive.items.map((w) => w.id)).toEqual([a.id]);
    const privateOnes = ok<ListBody>(
      await get(
        `/warehouse?search=${tag}&filter=${encodeURIComponent('{"is_private":{"eq":true}}')}`,
      ),
    );
    expect(privateOnes.items.map((w) => w.id)).toEqual([b.id]);
    const croatian = ok<ListBody>(
      await get(`/warehouse?search=${tag}&filter=${encodeURIComponent('{"country":{"eq":"HR"}}')}`),
    );
    expect(croatian.items.map((w) => w.id)).toEqual([b.id]);

    const page1 = ok<ListBody>(await get(`/warehouse?search=${tag}&first=2`));
    expect(page1.items).toHaveLength(2);
    expect(page1.page_info.has_next_page).toBe(true);
    const page2 = ok<ListBody>(
      await get(`/warehouse?search=${tag}&first=2&after=${page1.page_info.end_cursor ?? ''}`),
    );
    expect(page2.items.map((w) => w.name)).toEqual([`${tag} Gamma`]);

    const newest = ok<ListBody>(
      await get(
        `/warehouse?search=${tag}&sort=${encodeURIComponent('[{"field":"created_at","direction":"desc"}]')}`,
      ),
    );
    expect(newest.items[0]?.name).toBe(`${tag} Gamma`);
  });
});
