import { db, schema, sql } from '@commerce/db';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  resolveZonesCovering,
  topSpecificity,
  zonesCovering,
  zonesForMethods,
} from '../src/shipping/coverage.js';
import type { ZoneBlocker } from '../src/shipping/ports.js';
import { startCatalogApp, type CatalogApp, type Json } from './support/catalog-app.js';

/**
 * F17.1 shipping zones: CRUD, countries with regions and postal patterns, the overlap and
 * default-zone rules (AC-F17-01..03), warehouses, channels, `zones_covering`, coverage report,
 * delete blockers, duplicate, audit and outbox entries.
 */

let app: CatalogApp;
let admin: string;
let reader: string;
let noChannels: string;
let warehouseA: string;
let warehouseB: string;
let pl: { uuid: string; id: string };
let eu: { uuid: string; id: string };
const blockers = new Map<string, ZoneBlocker[]>();

const post = (url: string, body: Json = {}) => app.call(admin, 'POST', url, body);
const patch = (url: string, body: Json) => app.call(admin, 'PATCH', url, body);
const get = (url: string) => app.call(admin, 'GET', url);
const del = (url: string) => app.call(admin, 'DELETE', url);

// eslint-disable-next-line @typescript-eslint/no-unnecessary-type-parameters -- the caller names the body shape
const ok = <T>(result: { status: number; body: Json }, status = 200): T => {
  expect(result.status, JSON.stringify(result.body)).toBe(status);
  return result.body as unknown as T;
};

type ZoneBody = {
  id: string;
  name: string;
  is_default: boolean;
  is_active: boolean;
  countries: {
    country: string;
    subdivision_codes: string[];
    postal_include: string[];
    postal_exclude: string[];
    specificity: number;
  }[];
  warehouse_ids: string[];
  channel_ids: string[];
  warnings: { code: string; channel_id?: string }[];
  version: number;
};
type ErrorBody = {
  error?: { code?: string; field?: string; details?: Json };
  errors?: { code: string; field?: string; details?: Json }[];
};

const errorOf = (result: { body: Json }) => {
  const body = result.body as unknown as ErrorBody;
  return (body.errors ?? [body.error]).filter(Boolean)[0] as {
    code: string;
    field?: string;
    details?: Json;
  };
};

let sequence = 0;
const nextName = (prefix = 'Zone') => `${prefix} ${String((sequence += 1))} ${String(Date.now())}`;
const zone = async (extra: Json = {}) =>
  ok<ZoneBody>(
    await post('/shipping-zone', {
      name: nextName(),
      countries: [{ country: 'PL' }],
      ...extra,
    }),
    201,
  );

beforeAll(async () => {
  app = await startCatalogApp({
    slug: 'shipping-zones',
    shipping: { blockers: { find: (id) => Promise.resolve(blockers.get(id) ?? []) } },
  });
  pl = await app.seedChannel('PLZ', 'PLN');
  eu = await app.seedChannel('EUZ', 'EUR');
  await app.inEnvironment(async () => {
    await db
      .insert(schema.channelCountry)
      .values([
        { channel_id: pl.uuid, country_code: 'PL' },
        ...['DE', 'AT', 'FR', 'PL'].map((country_code) => ({ channel_id: eu.uuid, country_code })),
      ]);
  });
  admin = await app.seedKey([
    'shipping:read',
    'shipping:write',
    'shipping:delete',
    'channels:write',
    'warehouses:write',
  ]);
  reader = await app.seedKey(['shipping:read']);
  noChannels = await app.seedKey(['shipping:read', 'shipping:write']);
  const wa = await app.call(admin, 'POST', '/warehouse', {
    name: `Zone WH A ${String(Date.now())}`,
    address: {
      street_address_1: 'Marszalkowska 1',
      city: 'Warszawa',
      postal_code: '00-001',
      country: 'PL',
    },
  });
  warehouseA = (wa.body as unknown as { id: string }).id;
  const wb = await app.call(admin, 'POST', '/warehouse', {
    name: `Zone WH B ${String(Date.now())}`,
    address: {
      street_address_1: 'Kralja Petra 12',
      city: 'Banja Luka',
      postal_code: '78000',
      country: 'BA',
    },
  });
  warehouseB = (wb.body as unknown as { id: string }).id;
}, 180_000);

afterAll(async () => {
  await app.stop();
});

describe('create, read and update', () => {
  it('creates a zone with countries, warehouses and channels, an audit entry and an outbox event', async () => {
    const name = nextName('Poland');
    const made = ok<ZoneBody>(
      await post('/shipping-zone', {
        name,
        description: ' Domestic ',
        countries: [
          { country: 'pl', postal_include: ['80-*', '81-*', '80-*'], postal_exclude: ['80-999'] },
        ],
        warehouse_ids: [warehouseA],
        channel_ids: [pl.id],
        external_reference: `zone-${name}`,
      }),
      201,
    );
    expect(made.id).toMatch(/^shz_/);
    expect(made.countries).toEqual([
      {
        country: 'PL',
        subdivision_codes: [],
        postal_include: ['80-*', '81-*'],
        postal_exclude: ['80-999'],
        specificity: 3,
      },
    ]);
    expect(made.warehouse_ids).toEqual([warehouseA]);
    expect(made.channel_ids).toEqual([pl.id]);
    expect(made.is_active).toBe(true);
    const fetched = ok<ZoneBody>(await get(`/shipping-zone/${made.id}`));
    expect(fetched.name).toBe(name);
    const byRef = ok<ZoneBody>(
      await get(`/shipping-zone/${encodeURIComponent(`ext:zone-${name}`)}`),
    );
    expect(byRef.id).toBe(made.id);

    const audit = await app.inEnvironment(() =>
      db
        .select()
        .from(schema.auditLogEntry)
        .where(sql`${schema.auditLogEntry.operation} = 'shipping_zone.create'`),
    );
    expect(audit.length).toBeGreaterThan(0);
    const events = await app.eventsOf('shipping.zone.created');
    expect(events.length).toBeGreaterThan(0);
  });

  it('validates names, countries, regions and patterns', async () => {
    const first = await zone();
    const dupe = await post('/shipping-zone', {
      name: first.name.toUpperCase(),
      countries: [{ country: 'PL' }],
    });
    expect(dupe.status).toBe(409);
    expect(errorOf(dupe).code).toBe('UNIQUE');
    const noCountries = await post('/shipping-zone', { name: nextName() });
    expect(noCountries.status).toBe(422);
    expect(errorOf(noCountries).field).toBe('countries');
    const unknown = await post('/shipping-zone', {
      name: nextName(),
      countries: [{ country: 'ZZ' }],
    });
    expect(errorOf(unknown).field).toBe('countries[0].country');
    const twice = await post('/shipping-zone', {
      name: nextName(),
      countries: [{ country: 'PL' }, { country: 'PL' }],
    });
    expect(errorOf(twice).field).toBe('countries[1].country');
    const badRegion = await post('/shipping-zone', {
      name: nextName(),
      countries: [{ country: 'PL', subdivision_codes: ['DE-BY'] }],
    });
    expect(errorOf(badRegion).details?.['reason']).toBe('subdivision_not_in_country');
    const badPattern = await post('/shipping-zone', {
      name: nextName(),
      countries: [{ country: 'PL', postal_include: ['80-000..8-9'] }],
    });
    expect(badPattern.status).toBe(422);
    expect(errorOf(badPattern).code).toBe('INVALID_POSTAL_PATTERN');
    expect(errorOf(badPattern).field).toBe('countries[0].postal_include[0]');
    const defaultWithCountries = await post('/shipping-zone', {
      name: nextName(),
      is_default: true,
      countries: [{ country: 'PL' }],
    });
    expect(errorOf(defaultWithCountries).field).toBe('countries');
  });

  it('replaces, adds and removes countries and keeps the version', async () => {
    const made = await zone({ countries: [{ country: 'PL' }, { country: 'DE' }] });
    const added = ok<ZoneBody>(
      await patch(`/shipping-zone/${made.id}`, {
        countries_add: [{ country: 'AT' }],
        countries_remove: ['DE'],
      }),
    );
    expect(added.countries.map((c) => c.country)).toEqual(['AT', 'PL']);
    expect(added.version).toBe(made.version + 1);
    const replaced = ok<ZoneBody>(
      await patch(`/shipping-zone/${made.id}`, {
        countries: [{ country: 'FR' }],
        expected_version: added.version,
      }),
    );
    expect(replaced.countries.map((c) => c.country)).toEqual(['FR']);
    const stale = await patch(`/shipping-zone/${made.id}`, {
      name: nextName(),
      expected_version: made.version,
    });
    expect(stale.status).toBe(409);
    expect(errorOf(stale).code).toBe('CONFLICT');
    const none = await patch(`/shipping-zone/${made.id}`, { countries: [] });
    expect(errorOf(none).field).toBe('countries');
    const events = await app.eventsOf('shipping.zone.updated');
    expect(events.some((event) => JSON.stringify(event.changes ?? {}).includes('countries'))).toBe(
      true,
    );
  });

  it('is denied without the permission', async () => {
    const denied = await app.call(reader, 'POST', '/shipping-zone', {
      name: 'x',
      countries: [{ country: 'PL' }],
    });
    expect(denied.status).toBe(403);
    ok(await app.call(reader, 'GET', '/shipping-zone'));
    const channels = await app.call(noChannels, 'POST', '/shipping-zone', {
      name: nextName(),
      countries: [{ country: 'PL' }],
      channel_ids: [pl.id],
    });
    expect(channels.status).toBe(403);
  });
});

describe('overlap and default zones (BR-F17-04, AC-F17-01)', () => {
  it('rejects a same-specificity overlap when adding a country to a zone of the channel', async () => {
    const poland = await zone({ countries: [{ country: 'PL' }], channel_ids: [eu.id] });
    const euZone = await zone({
      countries: [{ country: 'DE' }, { country: 'AT' }],
      channel_ids: [eu.id],
    });
    const clash = await patch(`/shipping-zone/${euZone.id}`, {
      countries_add: [{ country: 'PL' }],
    });
    expect(clash.status).toBe(409);
    const error = errorOf(clash);
    expect(error.code).toBe('ZONE_OVERLAP');
    expect(error.details?.['country']).toBe('PL');
    expect(error.details?.['other_zone_id']).toBe(poland.id);
    // the failed change rolled back
    expect(
      ok<ZoneBody>(await get(`/shipping-zone/${euZone.id}`)).countries.map((c) => c.country),
    ).toEqual(['AT', 'DE']);
  });

  it('allows different specificity and checks regions and identical patterns', async () => {
    const whole = await zone({ countries: [{ country: 'FR' }], channel_ids: [eu.id] });
    const regions = await zone({
      countries: [{ country: 'FR' }].map(() => ({ country: 'FR', postal_include: ['75*'] })),
      channel_ids: [eu.id],
    });
    expect(regions.countries[0]?.specificity).toBe(3);
    const samePattern = await post('/shipping-zone', {
      name: nextName(),
      countries: [{ country: 'FR', postal_include: ['75*'] }],
      channel_ids: [eu.id],
    });
    expect(errorOf(samePattern).code).toBe('ZONE_OVERLAP');
    const otherPattern = await zone({
      countries: [{ country: 'FR', postal_include: ['69*'] }],
      channel_ids: [eu.id],
    });
    expect(otherPattern.id).toBeTruthy();
    expect(whole.id).toBeTruthy();
    // A second zone of regions: intersecting lists overlap, disjoint lists do not.
    const subdivisions = await app.inEnvironment(() =>
      db
        .select()
        .from(schema.countrySubdivision)
        .where(sql`${schema.countrySubdivision.country_code} = 'DE'`)
        .limit(2),
    );
    const [one, two] = subdivisions;
    if (one && two) {
      await zone({
        countries: [{ country: 'DE', subdivision_codes: [one.code] }],
        channel_ids: [eu.id],
      });
      const clash = await post('/shipping-zone', {
        name: nextName(),
        countries: [{ country: 'DE', subdivision_codes: [one.code, two.code] }],
        channel_ids: [eu.id],
      });
      expect(errorOf(clash).code).toBe('ZONE_OVERLAP');
      const disjoint = await post('/shipping-zone', {
        name: nextName(),
        countries: [{ country: 'DE', subdivision_codes: [two.code] }],
        channel_ids: [eu.id],
      });
      expect(disjoint.status).toBe(201);
    }
  });

  it('ignores inactive zones and checks again when a zone is reactivated or assigned', async () => {
    const lone = await app.seedChannel('IDL', 'EUR');
    const live = await zone({ countries: [{ country: 'AT' }], channel_ids: [lone.id] });
    const idle = await zone({
      countries: [{ country: 'AT' }],
      is_active: false,
      channel_ids: [lone.id],
    });
    const wake = await patch(`/shipping-zone/${idle.id}`, { is_active: true });
    expect(errorOf(wake).code).toBe('ZONE_OVERLAP');
    ok(await patch(`/shipping-zone/${live.id}`, { is_active: false }));
    ok(await patch(`/shipping-zone/${idle.id}`, { is_active: true }));
    const other = await zone({ countries: [{ country: 'AT' }] });
    const assign = await post(`/shipping-zone/${other.id}/assign-channels`, {
      channel_ids: [lone.id],
    });
    expect(errorOf(assign).code).toBe('ZONE_OVERLAP');
    ok(await patch(`/shipping-zone/${idle.id}`, { is_active: false }));
    ok(await post(`/shipping-zone/${other.id}/assign-channels`, { channel_ids: [lone.id] }));
  });

  it('allows one default zone per channel (DEFAULT_ZONE_CONFLICT)', async () => {
    const first = ok<ZoneBody>(
      await post('/shipping-zone', {
        name: nextName('Rest of world'),
        is_default: true,
        channel_ids: [eu.id],
      }),
      201,
    );
    expect(first.is_default).toBe(true);
    expect(first.countries).toEqual([]);
    const second = await post('/shipping-zone', {
      name: nextName('World'),
      is_default: true,
      channel_ids: [eu.id],
    });
    expect(second.status).toBe(409);
    expect(errorOf(second).code).toBe('DEFAULT_ZONE_CONFLICT');
    const elsewhere = await post('/shipping-zone', {
      name: nextName('World 2'),
      is_default: true,
      channel_ids: [pl.id],
    });
    expect(elsewhere.status).toBe(201);
  });
});

describe('matching and coverage (AC-F17-02, AC-F17-03)', () => {
  it('resolves overlapping zones by specificity and falls back to the default zone', async () => {
    const channel = await app.seedChannel('TRI', 'PLN');
    await app.inEnvironment(() =>
      db.insert(schema.channelCountry).values([
        { channel_id: channel.uuid, country_code: 'PL' },
        { channel_id: channel.uuid, country_code: 'FR' },
      ]),
    );
    const poland = await zone({
      countries: [{ country: 'PL' }],
      channel_ids: [channel.id],
      warehouse_ids: [warehouseA],
    });
    const tricity = await zone({
      countries: [{ country: 'PL', postal_include: ['80-*', '81-*'], postal_exclude: ['81-999'] }],
      channel_ids: [channel.id],
    });
    const world = ok<ZoneBody>(
      await post('/shipping-zone', {
        name: nextName('World'),
        is_default: true,
        channel_ids: [channel.id],
      }),
      201,
    );
    const raw = (id: string) =>
      app.inEnvironment(async () => {
        const rows = await db
          .select()
          .from(schema.shippingZone)
          .where(
            sql`${schema.shippingZone.name} = ${[poland, tricity, world].find((z) => z.id === id)?.name ?? ''}`,
          );
        return rows[0]?.id ?? '';
      });
    const [polandId, tricityId, worldId] = await Promise.all([
      raw(poland.id),
      raw(tricity.id),
      raw(world.id),
    ]);

    const methodsFor = (address: { country: string; postal_code?: string }) =>
      app.inEnvironment(async () =>
        (await zonesForMethods(channel.uuid, address)).map((z) => z.id),
      );
    const coveringFor = (address: { country: string; postal_code?: string }) =>
      app.inEnvironment(async () =>
        (await zonesCovering(channel.uuid, address)).map((z) => z.id).sort(),
      );

    expect(await methodsFor({ country: 'PL', postal_code: '81-300' })).toEqual([tricityId]);
    expect(await methodsFor({ country: 'PL', postal_code: '00-950' })).toEqual([polandId]);
    // F10 qualifies every covering zone
    expect(await coveringFor({ country: 'PL', postal_code: '81-300' })).toEqual(
      [polandId, tricityId].sort(),
    );
    // excluded postal code, missing postal code (BR-F17-07)
    expect(await methodsFor({ country: 'PL', postal_code: '81-999' })).toEqual([polandId]);
    expect(await methodsFor({ country: 'PL' })).toEqual([polandId]);
    // AC-F17-03: FR is a channel country that no zone covers
    expect(await methodsFor({ country: 'FR', postal_code: '75001' })).toEqual([worldId]);
    // DE is not a channel country: no default zone either
    expect(await methodsFor({ country: 'DE' })).toEqual([]);
  });

  it('keeps the pure resolution deterministic', () => {
    const zones = [
      {
        id: 'a',
        name: 'A',
        is_default: false,
        warehouse_ids: [],
        countries: [
          { country: 'PL', subdivision_codes: [], postal_include: ['00*'], postal_exclude: [] },
        ],
      },
      {
        id: 'b',
        name: 'B',
        is_default: false,
        warehouse_ids: [],
        countries: [
          { country: 'PL', subdivision_codes: [], postal_include: ['0*'], postal_exclude: [] },
        ],
      },
    ];
    const covering = resolveZonesCovering(zones, new Set(['PL']), {
      country: 'PL',
      postal_code: '00-950',
    });
    expect(topSpecificity(covering).map((z) => z.id)).toEqual(['a', 'b']);
  });

  it('reports gaps, defaults and zones without warehouses per channel country', async () => {
    const channel = await app.seedChannel('COV', 'EUR');
    await app.inEnvironment(() =>
      db
        .insert(schema.channelCountry)
        .values(
          ['PL', 'DE', 'AT'].map((country_code) => ({ channel_id: channel.uuid, country_code })),
        ),
    );
    await zone({
      countries: [{ country: 'PL' }],
      channel_ids: [channel.id],
      warehouse_ids: [warehouseA],
    });
    await zone({ countries: [{ country: 'DE' }], channel_ids: [channel.id] });
    const report = ok<{
      countries: {
        country: string;
        zone_ids: string[];
        default_used: boolean;
        warnings: string[];
      }[];
    }>(await get(`/shipping-zone-coverage/${channel.id}`));
    const by = new Map(report.countries.map((c) => [c.country, c]));
    expect(by.get('PL')?.warnings).toEqual([]);
    expect(by.get('DE')?.warnings).toEqual(['NO_WAREHOUSE']);
    expect(by.get('AT')?.warnings).toEqual(['NOT_COVERED']);
    await post('/shipping-zone', {
      name: nextName('World'),
      is_default: true,
      channel_ids: [channel.id],
    });
    const after = ok<{
      countries: { country: string; default_used: boolean; warnings: string[] }[];
    }>(await get(`/shipping-zone-coverage/${channel.id}`));
    expect(after.countries.find((c) => c.country === 'AT')?.default_used).toBe(true);
    expect(after.countries.find((c) => c.country === 'AT')?.warnings).toEqual(['NO_WAREHOUSE']);
  });
});

describe('warehouses, channels, lists, duplicate and delete', () => {
  it('assigns and unassigns warehouses and channels with events and warnings', async () => {
    const made = await zone({ countries: [{ country: 'DE' }] });
    expect(made.warnings.map((w) => w.code)).toContain('NO_WAREHOUSE');
    const withWarehouses = ok<ZoneBody>(
      await post(`/shipping-zone/${made.id}/assign-warehouses`, {
        warehouse_ids: [warehouseA, warehouseB],
      }),
    );
    expect(withWarehouses.warehouse_ids.sort()).toEqual([warehouseA, warehouseB].sort());
    expect(withWarehouses.warnings.map((w) => w.code)).not.toContain('NO_WAREHOUSE');
    const missing = await post(`/shipping-zone/${made.id}/assign-warehouses`, {
      warehouse_ids: ['wh_nope'],
    });
    expect(missing.status).toBe(404);
    ok(
      await post(`/shipping-zone/${made.id}/unassign-warehouses`, { warehouse_ids: [warehouseB] }),
    );
    const channels = ok<ZoneBody>(
      await post(`/shipping-zone/${made.id}/assign-channels`, { channel_ids: [pl.id] }),
    );
    // DE is not sold in the Polish channel (BR-F17-03): a warning, not an error
    expect(channels.warnings).toEqual(
      expect.arrayContaining([{ code: 'ZONE_COUNTRIES_NOT_IN_CHANNEL', channel_id: pl.id }]),
    );
    const denied = await app.call(
      noChannels,
      'POST',
      `/shipping-zone/${made.id}/unassign-channels`,
      { channel_ids: [pl.id] },
    );
    expect(denied.status).toBe(403);
    ok(await post(`/shipping-zone/${made.id}/unassign-channels`, { channel_ids: [pl.id] }));
    expect((await app.eventsOf('shipping.zone.warehouses_changed')).length).toBeGreaterThanOrEqual(
      2,
    );
    expect((await app.eventsOf('shipping.zone.channels_changed')).length).toBeGreaterThanOrEqual(2);
  });

  it('lists with filters, search and sorting', async () => {
    const tag = `ListZ${String(Date.now())}`;
    const a = await zone({
      name: `${tag} Alpha`,
      countries: [{ country: 'CZ' }],
      warehouse_ids: [warehouseB],
    });
    const b = await zone({ name: `${tag} Beta`, countries: [{ country: 'SK' }], is_active: false });
    const flt = (value: unknown) => encodeURIComponent(JSON.stringify(value));
    const all = ok<{ items: ZoneBody[] }>(await get(`/shipping-zone?search=${tag}`));
    expect(all.items.map((z) => z.id)).toEqual([a.id, b.id]);
    const active = ok<{ items: ZoneBody[] }>(
      await get(`/shipping-zone?search=${tag}&filter=${flt({ is_active: { eq: true } })}`),
    );
    expect(active.items.map((z) => z.id)).toEqual([a.id]);
    const byCountry = ok<{ items: ZoneBody[] }>(
      await get(`/shipping-zone?filter=${flt({ country: { eq: 'sk' } })}`),
    );
    expect(byCountry.items.map((z) => z.id)).toContain(b.id);
    expect(byCountry.items.map((z) => z.id)).not.toContain(a.id);
    const byWarehouse = ok<{ items: ZoneBody[] }>(
      await get(`/shipping-zone?filter=${flt({ warehouse_id: { eq: warehouseB } })}`),
    );
    expect(byWarehouse.items.map((z) => z.id)).toContain(a.id);
    const byCountryName = ok<{ items: ZoneBody[] }>(await get(`/shipping-zone?search=Slovakia`));
    expect(byCountryName.items.map((z) => z.id)).toContain(b.id);
    const desc = ok<{ items: ZoneBody[] }>(
      await get(`/shipping-zone?search=${tag}&sort=${flt([{ field: 'name', direction: 'desc' }])}`),
    );
    expect(desc.items.map((z) => z.id)).toEqual([b.id, a.id]);
  });

  it('duplicates a zone without its channels and deletes it unless a checkout depends on it', async () => {
    const made = await zone({
      countries: [{ country: 'HU' }],
      warehouse_ids: [warehouseA],
      channel_ids: [pl.id],
    });
    const copy = ok<ZoneBody>(
      await post(`/shipping-zone/${made.id}/duplicate`, { name: nextName('Copy') }),
    );
    expect(copy.id).not.toBe(made.id);
    expect(copy.countries.map((c) => c.country)).toEqual(['HU']);
    expect(copy.warehouse_ids).toEqual([warehouseA]);
    expect(copy.channel_ids).toEqual([]);

    const rawId = await app.inEnvironment(async () => {
      const rows = await db
        .select()
        .from(schema.shippingZone)
        .where(sql`${schema.shippingZone.name} = ${made.name}`);
      return rows[0]?.id ?? '';
    });
    blockers.set(rawId, [{ type: 'checkout', count: 2 }]);
    const blocked = await del(`/shipping-zone/${made.id}`);
    expect(blocked.status).toBe(409);
    expect(errorOf(blocked).code).toBe('DEPENDENCY');
    blockers.delete(rawId);
    expect(ok<{ deleted: boolean }>(await del(`/shipping-zone/${made.id}`)).deleted).toBe(true);
    expect((await get(`/shipping-zone/${made.id}`)).status).toBe(404);
    expect((await app.eventsOf('shipping.zone.deleted')).length).toBeGreaterThan(0);
  });
});
