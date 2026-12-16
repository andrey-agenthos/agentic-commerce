import { db, newId, runInScope, schema, sql } from '@commerce/db';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { generateToken } from '../src/api-keys/token.js';
import { AdapterRegistry, type Adapter } from '../src/integrations/adapters.js';
import {
  CachedPickupPoints,
  haversineKm,
  isOpenAt,
} from '../src/shipping/pickup-points/directory.js';
import { startCatalogApp, type CatalogApp, type Json } from './support/catalog-app.js';

/**
 * F17.9 pickup points against a mock InPost adapter: the cached search (AC-F17-21), live search
 * into the cache, get, BR-F17-28 validation and `carrier_account.sync_pickup_points`.
 */

const WARSAW = { lat: 52.2297, lng: 21.0122 };
const KRAKOW = { lat: 50.0614, lng: 19.9366 };

const calls: { method: string; input: Record<string, unknown> }[] = [];
let syncRound = 0;

const adapterPoint = (id: string, lat: number, lng: number, country = 'PL') => ({
  external_id: id,
  name: `Paczkomat ${id}`,
  type: 'locker',
  address: { street_address_1: 'Ulica 1', city: 'Miasto', postal_code: '30-001', country },
  lat,
  lng,
  is_24_7: true,
  capabilities: ['cod', 'send'],
  status: 'operational',
});

const mockInpost: Adapter = {
  call(method, _context, input) {
    calls.push({ method, input: input as Record<string, unknown> });
    switch (method) {
      case 'test_connection':
        return Promise.resolve({
          ok: true,
          account: { id: 'acc-1', name: 'Shop', environment: 'sandbox' },
          warnings: [],
        });
      case 'get_capabilities':
        return Promise.resolve({
          capabilities: ['labels.purchase', 'pickup_points.search', 'pickup_points.sync'],
        });
      case 'list_services':
        return Promise.resolve({
          services: [{ code: 'inpost_locker_standard', name: 'Paczkomat', type: 'locker' }],
        });
      case 'search_pickup_points': {
        const near = (input as { near?: { lat: number } }).near;
        if (!near) return Promise.resolve({ points: [] });
        return Promise.resolve({
          points: [
            adapterPoint('KRA01M', KRAKOW.lat + 0.001, KRAKOW.lng),
            adapterPoint('KRA02M', KRAKOW.lat + 0.004, KRAKOW.lng),
          ],
        });
      }
      case 'sync_pickup_points': {
        const { country, cursor } = input as { country: string; cursor?: string };
        if (cursor === undefined) {
          return Promise.resolve({
            points: [
              adapterPoint('PRG01', 50.08, 14.42, country),
              adapterPoint('PRG02', 50.09, 14.43, country),
            ],
            next_cursor: syncRound === 0 ? 'page-2' : null,
          });
        }
        return Promise.resolve({ points: [adapterPoint('PRG03', 50.1, 14.44, country)] });
      }
      default:
        return Promise.resolve({ error: { code: 'UNSUPPORTED', message: 'no', retryable: false } });
    }
  },
};

let app: CatalogApp;
let admin: string;
let pk: string;
let account: string;

const post = (url: string, body: Json = {}) => app.call(admin, 'POST', url, body);
const store = (url: string) => app.call(pk, 'GET', url, undefined, 'storefront');
// eslint-disable-next-line @typescript-eslint/no-unnecessary-type-parameters -- the caller names the body shape
const ok = <T>(result: { status: number; body: Json }, status = 200): T => {
  expect(result.status, JSON.stringify(result.body)).toBe(status);
  return result.body as unknown as T;
};
const errorOf = (result: { body: Json }) =>
  (result.body['errors'] as { code: string; field?: string }[] | undefined)?.[0];

type Point = { id: string; distance_km: number | null; type: string; services: { cod?: boolean } };
type Search = { center: { lat: number; lng: number }; points: Point[] };

/** A point `km` north of Warsaw center. */
const north = (km: number) => (WARSAW.lat + km / 111.2).toFixed(6);

beforeAll(async () => {
  app = await startCatalogApp({
    slug: 'shipping-pickup-points',
    kind: 'staging',
    integrations: { adapters: new AdapterRegistry().register('inpost', mockInpost) },
  });
  admin = await app.seedKey([
    'shipping:read',
    'shipping:write',
    'shipping:carriers',
    'integrations:read',
    'integrations:write',
    'integrations:manage_credentials',
  ]);
  const generated = generateToken('publishable', 'live');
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
  pk = generated.token;

  const base = {
    environment_id: app.env.id,
    longitude: WARSAW.lng.toFixed(6),
    is_24_7: false,
    opening_hours: { regular: { mon: [{ open: '08:00', close: '20:00' }] } },
  };
  const address = (postal: string) => ({ city: 'Warszawa', postal_code: postal, country: 'PL' });
  await app.inEnvironment(() =>
    db.insert(schema.pickupPoint).values([
      {
        ...base,
        provider: 'inpost',
        external_id: 'WAW_B',
        name: 'B',
        type: 'locker',
        address: address('00-950'),
        latitude: north(1.5),
        services: { cod: true },
      },
      {
        ...base,
        provider: 'inpost',
        external_id: 'WAW_A',
        name: 'A',
        type: 'locker',
        address: address('00-950'),
        latitude: north(0.5),
      },
      {
        ...base,
        provider: 'inpost',
        external_id: 'WAW_S',
        name: 'Shop',
        type: 'shop',
        address: address('00-951'),
        latitude: north(1.0),
      },
      {
        ...base,
        provider: 'inpost',
        external_id: 'WAW_FAR',
        name: 'Far',
        type: 'locker',
        address: address('01-001'),
        latitude: north(3),
      },
      {
        ...base,
        provider: 'inpost',
        external_id: 'WAW_OFF',
        name: 'Off',
        type: 'locker',
        address: address('00-950'),
        latitude: north(0.3),
        status: 'temporarily_unavailable',
      },
      {
        ...base,
        provider: 'dpd_pickup',
        external_id: 'WAW_DPD',
        name: 'DPD',
        type: 'shop',
        address: address('00-950'),
        latitude: north(0.2),
      },
      {
        ...base,
        provider: 'inpost',
        external_id: 'WAW_GONE',
        name: 'Gone',
        type: 'locker',
        address: address('00-950'),
        latitude: north(0.4),
        status: 'removed',
      },
    ]),
  );

  const connection = ok<{ id: string }>(
    await post('/integration-connection', {
      name: 'InPost sandbox',
      definition_key: 'inpost',
      credentials: { api_token: 'token-123456', organization_id: 'org-1' },
    }),
    201,
  );
  account = ok<{ id: string }>(
    await post('/carrier-account', { name: 'InPost', integration_connection_id: connection.id }),
    201,
  ).id;
}, 240_000);
afterAll(async () => {
  await app.stop();
});

describe('pickup point search (§8.13)', () => {
  it('AC-F17-21: near Warsaw center within 2 km, sorted by distance, only active points of the provider', async () => {
    calls.length = 0;
    const result = ok<Search>(
      await store(
        `/pickup-points?provider=inpost&lat=${String(WARSAW.lat)}&lng=${String(WARSAW.lng)}&radius_km=2&country=PL&limit=3`,
      ),
    );
    expect(result.points.map((point) => point.id)).toEqual([
      'inpost:WAW_A',
      'inpost:WAW_S',
      'inpost:WAW_B',
    ]);
    const distances = result.points.map((point) => point.distance_km ?? 0);
    expect(distances).toEqual([...distances].sort((a, b) => a - b));
    expect(distances[0]).toBeCloseTo(0.5, 1);
    // The cache of the area is fresh: no live search.
    expect(calls.filter((call) => call.method === 'search_pickup_points')).toHaveLength(0);
  });

  it('filters by type and COD, and centers on a cached postal code', async () => {
    const lockers = ok<Search>(
      await store(
        `/pickup-points?provider=inpost&lat=${String(WARSAW.lat)}&lng=${String(WARSAW.lng)}&radius_km=2&types=locker&limit=2`,
      ),
    );
    expect(lockers.points.map((point) => point.id)).toEqual(['inpost:WAW_A', 'inpost:WAW_B']);
    const cod = ok<Search>(
      await store(
        `/pickup-points?provider=inpost&lat=${String(WARSAW.lat)}&lng=${String(WARSAW.lng)}&radius_km=2&cod=true&limit=1`,
      ),
    );
    expect(cod.points.map((point) => point.id)).toEqual(['inpost:WAW_B']);
    const postal = ok<Search>(
      await store(
        '/pickup-points?provider=inpost&country=PL&postal_code=00-950&radius_km=2&limit=2',
      ),
    );
    // The centroid of the active points of 00-950 (A at 0.5 km, B at 1.5 km north).
    expect(postal.center.lat).toBeCloseTo(WARSAW.lat + 1 / 111.2, 4);
    expect(postal.points.map((point) => point.id)).toEqual(['inpost:WAW_S', 'inpost:WAW_A']);
  });

  it('asks the carrier where the cache has nothing and caches its points', async () => {
    calls.length = 0;
    const result = ok<Search>(
      await store(
        `/pickup-points?provider=inpost&lat=${String(KRAKOW.lat)}&lng=${String(KRAKOW.lng)}&radius_km=2&country=PL&types=locker`,
      ),
    );
    expect(result.points.map((point) => point.id)).toEqual(['inpost:KRA01M', 'inpost:KRA02M']);
    const search = calls.find((call) => call.method === 'search_pickup_points');
    expect(search?.input).toMatchObject({ country: 'PL', radius_km: 2, types: ['locker'] });
    calls.length = 0;
    ok<Search>(
      await store(
        `/pickup-points?provider=inpost&lat=${String(KRAKOW.lat)}&lng=${String(KRAKOW.lng)}&radius_km=2&country=PL&limit=2`,
      ),
    );
    expect(calls).toHaveLength(0);
  });

  it('GEOCODE_FAILED for an unknown postal code; provider or method is required', async () => {
    const unknown = await store('/pickup-points?provider=inpost&country=PL&postal_code=99999');
    expect(errorOf(unknown)?.code).toBe('GEOCODE_FAILED');
    const missing = await store(
      `/pickup-points?lat=${String(WARSAW.lat)}&lng=${String(WARSAW.lng)}`,
    );
    expect(errorOf(missing)).toMatchObject({ code: 'INVALID', field: 'provider' });
  });

  it('gets a point; removed points are not found', async () => {
    const point = ok<Point & { name: string }>(await store('/pickup-points/inpost:WAW_A'));
    expect(point).toMatchObject({ id: 'inpost:WAW_A', name: 'A', type: 'locker' });
    expect((await store('/pickup-points/inpost:WAW_GONE')).status).toBe(404);
  });

  it('is searchable from the dashboard with shipping:read', async () => {
    const result = ok<Search>(
      await app.call(
        admin,
        'GET',
        `/pickup-point/search?provider=inpost&lat=${String(WARSAW.lat)}&lng=${String(WARSAW.lng)}&radius_km=1`,
      ),
    );
    expect(result.points.map((point) => point.id)).toEqual(['inpost:WAW_A', 'inpost:WAW_S']);
  });
});

describe('selection validation (BR-F17-28)', () => {
  const directory = new CachedPickupPoints();
  const requirement = { provider: 'inpost', types: ['locker'], country: 'PL' };
  const check = (id: string, extra: Partial<Parameters<CachedPickupPoints['validate']>[1]> = {}) =>
    app.inEnvironment(() => directory.validate(id, { ...requirement, ...extra }));

  it('accepts an active point of the provider, type and country and snapshots it', async () => {
    await expect(check('inpost:WAW_A')).resolves.toMatchObject({
      id: 'inpost:WAW_A',
      provider: 'inpost',
      external_id: 'WAW_A',
      name: 'A',
    });
  });

  it.each([
    ['an unknown point', 'inpost:NOPE', {}],
    ['an inactive point', 'inpost:WAW_OFF', {}],
    ['another provider', 'dpd_pickup:WAW_DPD', {}],
    ['a type the method does not allow', 'inpost:WAW_S', {}],
    ['another country', 'inpost:WAW_A', { country: 'DE' }],
  ])('refuses %s', async (_name, id, extra) => {
    await expect(check(id, extra)).rejects.toMatchObject({
      items: [{ code: 'PICKUP_POINT_INCOMPATIBLE' }],
    });
  });

  it('refuses a parcel the point cannot take', async () => {
    await app.inEnvironment(() =>
      db
        .update(schema.pickupPoint)
        .set({ max_parcel: { length_mm: 640, width_mm: 380, height_mm: 410, weight_grams: 25000 } })
        .where(sql`external_id = 'WAW_B'`),
    );
    await expect(
      check('inpost:WAW_B', { parcel: { weight_grams: 30000, dims_mm: null } }),
    ).rejects.toMatchObject({ items: [{ code: 'PICKUP_POINT_INCOMPATIBLE' }] });
    await expect(
      check('inpost:WAW_B', { parcel: { weight_grams: 1000, dims_mm: [700, 100, 100] } }),
    ).rejects.toMatchObject({ items: [{ code: 'PICKUP_POINT_INCOMPATIBLE' }] });
    await expect(
      check('inpost:WAW_B', { parcel: { weight_grams: 1000, dims_mm: [400, 600, 100] } }),
    ).resolves.toMatchObject({ id: 'inpost:WAW_B' });
  });
});

describe('carrier_account.sync_pickup_points', () => {
  it('loads every page, then a full sync marks the missing points removed', async () => {
    const first = ok<{ upserted: number; removed: number; provider: string; countries: string[] }>(
      await post(`/carrier-account/${account}/sync-pickup-points`, { countries: ['CZ'] }),
    );
    expect(first).toMatchObject({ provider: 'inpost', countries: ['CZ'], upserted: 3, removed: 0 });
    syncRound = 1;
    const second = ok<{ upserted: number; removed: number }>(
      await post(`/carrier-account/${account}/sync-pickup-points`, {
        countries: ['CZ'],
        full: true,
      }),
    );
    expect(second).toMatchObject({ upserted: 2, removed: 1 });
    const gone = await app.inEnvironment(() =>
      db
        .select()
        .from(schema.pickupPoint)
        .where(sql`external_id = 'PRG03'`),
    );
    expect(gone[0]?.status).toBe('removed');
    const events = await app.eventsOf('pickup_point.sync_completed');
    expect(events).toHaveLength(2);
    expect(events.map((event) => (event.data as { removed: number }).removed).sort()).toEqual([
      0, 1,
    ]);
  });
});

describe('geometry and opening hours', () => {
  it('measures great-circle distances', () => {
    expect(haversineKm(WARSAW, KRAKOW)).toBeCloseTo(252.5, 0);
  });

  it('reads opening hours in the country time zone, exceptions first', () => {
    const hours = {
      regular: { mon: [{ open: '08:00', close: '20:00' }] },
      exceptions: [{ date: '2026-12-21', intervals: [] }],
    };
    const point = { opening_hours: hours, is_24_7: false, country: 'PL' };
    // Monday 2026-12-14 07:30 UTC = 08:30 in Warsaw.
    expect(isOpenAt(point, new Date('2026-12-14T07:30:00Z'))).toBe(true);
    expect(isOpenAt(point, new Date('2026-12-14T06:30:00Z'))).toBe(false);
    expect(isOpenAt(point, new Date('2026-12-21T09:00:00Z'))).toBe(false);
    expect(isOpenAt({ ...point, is_24_7: true }, new Date('2026-12-21T09:00:00Z'))).toBe(true);
  });
});
