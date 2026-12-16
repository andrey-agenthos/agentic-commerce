import { decodePublicId } from '@commerce/contracts';
import { db, schema, sql } from '@commerce/db';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startCatalogApp, type CatalogApp, type Json } from './support/catalog-app.js';

/**
 * F17.5 packages and packing: `shipping_package.*` (validation, one default, events, audit,
 * permissions, DEPENDENCY), `delivery.pack_preview`, and packing in `delivery.simulate`
 * (dimensional weight AC-F17-11, parcel limits AC-F17-12, TOO_MANY_PARCELS).
 */

let app: CatalogApp;
let admin: string;
let reader: string;
let pl: { uuid: string; id: string };
let zoneId: string;
let typeId: string;

const post = (url: string, body: Json = {}) => app.call(admin, 'POST', url, body);
const patch = (url: string, body: Json) => app.call(admin, 'PATCH', url, body);
const get = (url: string) => app.call(admin, 'GET', url);

// eslint-disable-next-line @typescript-eslint/no-unnecessary-type-parameters -- the caller names the body shape
const ok = <T>(result: { status: number; body: Json }, status = 200): T => {
  expect(result.status, JSON.stringify(result.body)).toBe(status);
  return result.body as unknown as T;
};

type ErrorBody = {
  error?: { code?: string; field?: string; details?: Record<string, unknown> };
  errors?: { code: string; field?: string; details?: Record<string, unknown> }[];
};
const errorOf = (result: { body: Json }) => {
  const body = result.body as unknown as ErrorBody;
  return (body.errors ?? [body.error]).filter(Boolean)[0] as {
    code: string;
    field?: string;
    details?: Record<string, unknown>;
  };
};

type PackageBody = {
  id: string;
  name: string;
  inner: { length_mm: string; width_mm: string; height_mm: string };
  outer: { length_mm: string; width_mm: string; height_mm: string } | null;
  tare_weight_grams: string;
  max_weight_grams: string | null;
  is_default: boolean;
  is_active: boolean;
  version: number;
};
type Packing = {
  parcel_count: number;
  parcels: {
    package_id: string | null;
    package_name: string | null;
    outer_mm: [string, string, string] | null;
    gross_weight_grams: string;
    volumetric_weight_grams: string | null;
    items: { variant_id: string; quantity: number }[];
  }[];
  actual_weight_grams: string;
  billable_weight_grams: string;
  tare_weight_grams: string;
  error: { code: string; variant_id: string } | null;
};
type Simulated = {
  method_id: string;
  offered: boolean;
  reason_code: string | null;
  reason_details: Record<string, unknown> | null;
  price: { amount: string } | null;
  packing: Packing | null;
};

let sequence = 0;
const nextName = (prefix: string) => `${prefix} ${String((sequence += 1))} ${String(Date.now())}`;

const createPackage = async (body: Json): Promise<PackageBody> =>
  ok<PackageBody>(await post('/shipping-package', { name: nextName('Box'), ...body }), 201);

/** A one-variant product of `grams` and the given sides in mm. */
async function product(grams: number, sides: [number, number, number] | null): Promise<string> {
  const made = ok<{ id: string; variants: { id: string }[] }>(
    await post('/product', { name: nextName('Item'), product_type: typeId }),
    201,
  );
  const variant = made.variants[0]?.id as string;
  const uuid = decodePublicId('var', variant) as string;
  await app.inEnvironment(() =>
    db.execute(sql`update product_variant set weight_grams = ${grams},
      length_mm = ${sides?.[0] ?? null}, width_mm = ${sides?.[1] ?? null},
      height_mm = ${sides?.[2] ?? null} where id = ${uuid}::uuid`),
  );
  return variant;
}

async function method(extra: Json): Promise<string> {
  return ok<{ id: string }>(
    await post('/shipping-method', {
      shipping_zone_id: zoneId,
      name: nextName('Method'),
      rate_type: 'flat',
      channel_listings: [{ channel_id: pl.id, price: '13.99' }],
      ...extra,
    }),
    201,
  ).id;
}

const simulate = async (lines: { variant_id: string; quantity: number }[], id: string) => {
  const body = ok<{ methods: Simulated[] }>(
    await post('/delivery/simulate', {
      channel_id: pl.id,
      destination: { country: 'PL', postal_code: '00-950' },
      lines,
    }),
  );
  const found = body.methods.find((entry) => entry.method_id === id);
  expect(found, JSON.stringify(body.methods)).toBeDefined();
  return found as Simulated;
};

beforeAll(async () => {
  app = await startCatalogApp({ slug: 'shipping-packages' });
  pl = await app.seedChannel('PLK', 'PLN');
  await app.inEnvironment(async () => {
    await db.insert(schema.channelCountry).values([{ channel_id: pl.uuid, country_code: 'PL' }]);
  });
  admin = await app.seedKey([
    'shipping:read',
    'shipping:write',
    'shipping:delete',
    'shipping:carriers',
    'channels:write',
    'products:read',
    'products:write',
    'product_types:read',
    'product_types:write',
    'attributes:read',
    'attributes:write',
  ]);
  reader = await app.seedKey(['shipping:read']);
  zoneId = ok<{ id: string }>(
    await post('/shipping-zone', {
      name: nextName('Poland'),
      countries: [{ country: 'PL' }],
      channel_ids: [pl.id],
    }),
    201,
  ).id;
  typeId = ok<{ id: string }>(
    await post('/product-type', { name: nextName('Type'), has_variants: false }),
    201,
  ).id;
}, 240_000);

afterAll(async () => {
  await app.stop();
});

describe('shipping_package operations', () => {
  it('creates a package with sorted inner sides, an audit entry and an event', async () => {
    const made = await createPackage({
      name: 'Box S',
      inner: { length_mm: '100', width_mm: '300', height_mm: '200' },
      tare_weight_grams: '120',
      max_weight_grams: '10000',
      carrier_package_codes: { inpost: 'A' },
    });
    expect(made.id).toMatch(/^pkg_/);
    expect(made.inner).toEqual({ length_mm: '300.00', width_mm: '200.00', height_mm: '100.00' });
    expect(made).toMatchObject({
      outer: null,
      tare_weight_grams: '120.000',
      max_weight_grams: '10000.000',
      is_default: false,
      is_active: true,
    });
    const audit = await app.inEnvironment(() =>
      db
        .select()
        .from(schema.auditLogEntry)
        .where(sql`${schema.auditLogEntry.operation} = 'shipping_package.create'`),
    );
    expect(audit.length).toBeGreaterThan(0);
    expect((await app.eventsOf('shipping.package.created')).length).toBeGreaterThan(0);
    expect(ok<PackageBody>(await get(`/shipping-package/${made.id}`)).name).toBe('Box S');
    const listed = ok<{ items: PackageBody[] }>(await get('/shipping-package?search=Box%20S'));
    expect(listed.items.map((item) => item.id)).toContain(made.id);
  });

  it('validates outer sides, weights and unique names', async () => {
    const smaller = await post('/shipping-package', {
      name: nextName('Bad'),
      inner: { length_mm: '300', width_mm: '200', height_mm: '100' },
      outer: { length_mm: '290', width_mm: '210', height_mm: '110' },
    });
    expect(smaller.status).toBe(422);
    expect(errorOf(smaller)).toMatchObject({ code: 'INVALID', field: 'outer' });
    const heavy = await post('/shipping-package', {
      name: nextName('Bad'),
      inner: { length_mm: '300', width_mm: '200', height_mm: '100' },
      tare_weight_grams: '500',
      max_weight_grams: '400',
    });
    expect(errorOf(heavy)).toMatchObject({ code: 'INVALID', field: 'max_weight_grams' });
    const zero = await post('/shipping-package', {
      name: nextName('Bad'),
      inner: { length_mm: '300', width_mm: '200', height_mm: '0' },
    });
    expect(errorOf(zero)).toMatchObject({ code: 'INVALID', field: 'inner' });
    const name = nextName('Same');
    await createPackage({ name, inner: { length_mm: '10', width_mm: '10', height_mm: '10' } });
    const dup = await post('/shipping-package', {
      name: name.toUpperCase(),
      inner: { length_mm: '10', width_mm: '10', height_mm: '10' },
    });
    expect(errorOf(dup)).toMatchObject({ code: 'UNIQUE', field: 'name' });
  });

  it('keeps one default package per environment', async () => {
    const first = await createPackage({
      inner: { length_mm: '200', width_mm: '200', height_mm: '200' },
      is_default: true,
    });
    const second = await createPackage({
      inner: { length_mm: '210', width_mm: '200', height_mm: '200' },
    });
    const made = ok<PackageBody>(await post(`/shipping-package/${second.id}/set-default`));
    expect(made.is_default).toBe(true);
    const before = ok<PackageBody>(await get(`/shipping-package/${first.id}`));
    expect(before.is_default).toBe(false);
    expect(before.version).toBe(first.version + 1);
    const defaults = ok<{ items: PackageBody[] }>(
      await get(
        `/shipping-package?filter=${encodeURIComponent(JSON.stringify({ is_default: { eq: true } }))}`,
      ),
    );
    expect(defaults.items.map((item) => item.id)).toEqual([second.id]);
  });

  it('updates with versions and blocks deleting a package a carrier service defaults to', async () => {
    const made = await createPackage({
      inner: { length_mm: '300', width_mm: '200', height_mm: '100' },
    });
    const updated = ok<PackageBody>(
      await patch(`/shipping-package/${made.id}`, {
        outer: { length_mm: '310', width_mm: '210', height_mm: '110' },
        expected_version: made.version,
      }),
    );
    expect(updated.outer).toEqual({ length_mm: '310.00', width_mm: '210.00', height_mm: '110.00' });
    const stale = await patch(`/shipping-package/${made.id}`, {
      name: nextName('Stale'),
      expected_version: made.version,
    });
    expect(stale.status).toBe(409);
    expect((await app.eventsOf('shipping.package.updated')).length).toBeGreaterThan(0);

    const used = await method({ label_defaults: { package_id: made.id } });
    const blocked = await app.call(admin, 'DELETE', `/shipping-package/${made.id}`);
    expect(blocked.status).toBe(409);
    expect(errorOf(blocked)).toMatchObject({ code: 'DEPENDENCY' });
    expect(JSON.stringify(errorOf(blocked).details)).toContain(used);
    ok(await app.call(admin, 'DELETE', `/shipping-method/${used}`));
    ok(await app.call(admin, 'DELETE', `/shipping-package/${made.id}`));
    expect((await get(`/shipping-package/${made.id}`)).status).toBe(404);
    expect((await app.eventsOf('shipping.package.deleted')).length).toBeGreaterThan(0);
  });

  it('needs shipping:write to change packages', async () => {
    const denied = await app.call(reader, 'POST', '/shipping-package', {
      name: nextName('Denied'),
      inner: { length_mm: '10', width_mm: '10', height_mm: '10' },
    });
    expect(denied.status).toBe(403);
    expect((await app.call(reader, 'GET', '/shipping-package')).status).toBe(200);
  });
});

describe('packing in delivery', () => {
  it('previews the packing of a cart into packages', async () => {
    // deactivate earlier packages so only this test's boxes count
    await app.inEnvironment(() => db.execute(sql`update shipping_package set is_active = false`));
    const box = await createPackage({
      inner: { length_mm: '390', width_mm: '290', height_mm: '190' },
      outer: { length_mm: '400', width_mm: '300', height_mm: '200' },
      tare_weight_grams: '200',
    });
    const variant = await product(1000, [200, 200, 100]);
    const preview = ok<Packing & { method_id: string | null }>(
      await post('/delivery/pack-preview', { lines: [{ variant_id: variant, quantity: 3 }] }),
    );
    expect(preview).toMatchObject({
      parcel_count: 1,
      actual_weight_grams: '3000.000',
      tare_weight_grams: '200.000',
      billable_weight_grams: '3200.000',
      method_id: null,
      error: null,
    });
    expect(preview.parcels[0]).toMatchObject({
      package_id: box.id,
      outer_mm: ['400.00', '300.00', '200.00'],
      gross_weight_grams: '3200.000',
      items: [{ variant_id: variant, quantity: 3 }],
    });
  });

  it('AC-F17-11: bills the dimensional weight of the packed 40×30×20 cm parcel', async () => {
    const variant = await product(3000, [300, 250, 150]);
    const id = await method({ use_dimensional_weight: true, dim_divisor: 5000 });
    const result = await simulate([{ variant_id: variant, quantity: 1 }], id);
    expect(result.offered).toBe(true);
    expect(result.packing).toMatchObject({
      parcel_count: 1,
      billable_weight_grams: '4800.000',
    });
    expect(result.packing?.parcels[0]?.volumetric_weight_grams).toBe('4800.000');
    const preview = ok<Packing & { method_id: string }>(
      await post('/delivery/pack-preview', {
        lines: [{ variant_id: variant, quantity: 1 }],
        method_id: id,
      }),
    );
    expect(preview).toMatchObject({ method_id: id, billable_weight_grams: '4800.000' });
  });

  it('AC-F17-12: a 700×100×100 mm item is not offered by a 640×380×410 locker method', async () => {
    const variant = await product(1000, [700, 100, 100]);
    const id = await method({
      max_parcel: { length_mm: '640', width_mm: '380', height_mm: '410' },
      max_parcels: 1,
    });
    const result = await simulate([{ variant_id: variant, quantity: 1 }], id);
    expect(result).toMatchObject({ offered: false, reason_code: 'PARCEL_TOO_LARGE' });
    expect(result.packing?.error).toMatchObject({ code: 'ITEM_TOO_LARGE', variant_id: variant });
  });

  it('refuses a cart that needs more parcels than the method allows', async () => {
    const variant = await product(2000, [350, 280, 180]);
    const id = await method({
      max_parcel: { length_mm: '640', width_mm: '380', height_mm: '410' },
      max_parcels: 1,
    });
    // the 400×300×200 box takes one unit (85 % fill); three units need three parcels
    const one = await simulate([{ variant_id: variant, quantity: 1 }], id);
    expect(one.offered).toBe(true);
    const three = await simulate([{ variant_id: variant, quantity: 3 }], id);
    expect(three).toMatchObject({
      offered: false,
      reason_code: 'TOO_MANY_PARCELS',
      reason_details: { parcel_count: 3, max_parcels: 1 },
    });
  });
});
