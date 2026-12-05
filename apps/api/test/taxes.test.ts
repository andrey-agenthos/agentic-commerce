import 'reflect-metadata';
import { EU_REFERENCE_COUNTRIES, decodePublicId } from '@commerce/contracts';
import { closeDatabase, configureDatabase, db, newId, runInScope, schema, sql } from '@commerce/db';
import { startTestDatabase, type TestDatabase } from '@commerce/db/testing';
import { ensureEventPartitions, seedEventTypes } from '@commerce/events';
import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { generateToken, hashToken, type EnvironmentKeyKind } from '../src/api-keys/token.js';
import { NoopAuditWriter } from '../src/audit/ports.js';
import { createApp } from '../src/app.js';
import { taxesHandlers } from '../src/taxes/taxes.handlers.js';
import type { TaxClassReferences } from '../src/taxes/ports.js';
import type { OperationContext } from '../src/gateway/handlers.js';
import { DbEnvironmentLocales } from '../src/channels/db-ports.js';
import { DEVELOPMENT_API_KEY_PEPPER } from '../src/config.js';
import type { EnvironmentResolver, ResolvedEnvironment } from '../src/gateway/ports.js';
import {
  NoChannelPriceListings,
  NoTaxClassResolver,
  NoTaxModeConversion,
  NoTaxProviders,
} from '../src/taxes/ports.js';
import { provisionStoreSettings } from '../src/store-settings/provisioning.js';

const orgId = newId();
const storeId = newId();
const env: ResolvedEnvironment = {
  id: newId(),
  organizationId: orgId,
  storeId,
  kind: 'production',
  status: 'active',
};
const environments: EnvironmentResolver = {
  byHost: (host) => Promise.resolve(host === '127.0.0.1' ? env : null),
  byId: (id) => Promise.resolve(id === env.id ? env : null),
};

let database: TestDatabase;
let app: NestFastifyApplication;
let writer: string;
let reader: string;

async function seedKey(kind: EnvironmentKeyKind, permissions: string[] | null): Promise<string> {
  const generated = generateToken(kind, 'live');
  const isPublishable = kind === 'publishable';
  await runInScope({ kind: 'organization', organizationId: orgId }, () =>
    db.insert(schema.apiKey).values({
      id: newId(),
      organization_id: orgId,
      store_id: storeId,
      environment_id: env.id,
      kind,
      mode: 'live',
      name: `seed ${kind} ${(permissions ?? []).join(',')}`,
      token_prefix: generated.prefix as 'sk_live_',
      token_hint: generated.hint,
      secret_hash: isPublishable ? null : hashToken(generated.token, DEVELOPMENT_API_KEY_PEPPER),
      hash_key_id: isPublishable ? null : 'v1',
      publishable_token: isPublishable ? generated.token : null,
      permissions,
      status: 'active',
    }),
  );
  return generated.token;
}

type Json = Record<string, unknown>;
async function call(
  token: string | undefined,
  method: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE',
  url: string,
  body?: Json,
): Promise<{ status: number; body: Json }> {
  const response = await app.inject({
    method,
    url,
    remoteAddress: '203.0.113.9',
    headers: { host: '127.0.0.1', ...(token ? { authorization: `Bearer ${token}` } : {}) },
    ...(body ? { payload: body } : {}),
  });
  return { status: response.statusCode, body: response.json<Json>() };
}
const admin = (method: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE', url: string, body?: Json) =>
  call(writer, method, `/admin/api${url}`, body);
const errorOf = (body: Json) =>
  (body['errors'] as { code: string; field?: string; details?: Json }[])[0] as {
    code: string;
    field?: string;
    details?: Json;
  };

const inEnvironment = <T>(fn: () => Promise<T>) =>
  runInScope({ kind: 'environment', organizationId: orgId, environmentId: env.id }, fn);

beforeAll(async () => {
  database = await startTestDatabase();
  configureDatabase({ appUrl: database.appUrl, platformUrl: database.platformUrl });
  await ensureEventPartitions();
  await seedEventTypes();
  await runInScope({ kind: 'platform' }, () =>
    db.insert(schema.organization).values({
      id: orgId,
      name: 'Org',
      slug: 'taxes-org',
      primary_email: 'o@example.com',
      default_region_code: 'eu-central',
      home_region_code: 'eu-central',
    }),
  );
  await runInScope({ kind: 'organization', organizationId: orgId }, async () => {
    await db.insert(schema.store).values({
      id: storeId,
      organization_id: orgId,
      name: 'Shop',
      slug: 'shop',
      default_region_code: 'eu-central',
    });
    await db.insert(schema.environment).values({
      id: env.id,
      organization_id: orgId,
      store_id: storeId,
      name: 'Production',
      slug: 'production',
      type: 'production',
      region_code: 'eu-central',
      platform_version: '1.0.0',
    });
  });
  await inEnvironment(async () => {
    await provisionStoreSettings(
      { storeName: 'Example Shop', timezone: 'Europe/Warsaw', regionCode: 'eu-central' },
      new DbEnvironmentLocales(),
    );
  });
  app = await createApp(
    { logLevel: 'silent', platformDomain: 'example.test' },
    {
      environments,
      rateLimitStore: {
        take: () =>
          Promise.resolve({ allowed: true, remaining: 999, resetSeconds: 0, retryAfterSeconds: 0 }),
      },
    },
  );
  await app.init();
  await app.listen({ port: 0, host: '0.0.0.0' });
  writer = await seedKey('restricted', ['taxes:read', 'taxes:write']);
  reader = await seedKey('restricted', ['taxes:read']);
});

afterAll(async () => {
  await app.close().catch(() => undefined);
  await closeDatabase().catch(() => undefined);
  await database.stop();
});

const context = {
  environment: env,
  principal: { actor: { type: 'user', id: null } },
  requestId: 'req_taxes',
  request: { ip: '203.0.113.9', userAgent: null },
} as unknown as OperationContext;

const rate = (items: Json[]) => admin('POST', '/tax-rate/upsert', { items });
const rates = async (query: Json = {}) =>
  (await admin('POST', '/tax-rate/list', query)).body['items'] as Json[];

describe('provisioning (F12 §5.1, §5.3)', () => {
  it('seeds the five classes and the configuration on first use', async () => {
    const list = await admin('POST', '/tax-class/list', {});
    expect(list.status).toBe(200);
    const items = list.body['items'] as {
      code: string;
      rate_category: string;
      is_default: boolean;
    }[];
    expect(items.map((item) => item.code)).toEqual([
      'standard',
      'reduced',
      'zero',
      'not-taxable-gift-cards',
      'shipping',
    ]);
    expect(items.filter((item) => item.is_default).map((item) => item.code)).toEqual(['standard']);
    const config = await admin('GET', '/tax-configuration');
    expect(config.body).toMatchObject({
      shipping_tax_mode: 'tax_class',
      eu_rate_basis: 'destination',
      missing_rate_policy: 'zero',
      vat_validation_mode: 'vies',
      tax_app_timeout_ms: 10000,
    });
    const classes = items.map((item) => item.code);
    expect(config.body['default_tax_class_id']).toMatch(/^txc_/);
    expect(classes).toContain('shipping');
  });

  it('is idempotent', async () => {
    const before = await inEnvironment(() => db.select().from(schema.taxClass));
    const { provisionTaxes } = await import('../src/taxes/provisioning.js');
    expect(await inEnvironment(() => provisionTaxes())).toEqual({ created: false });
    expect(await inEnvironment(() => db.select().from(schema.taxClass))).toHaveLength(
      before.length,
    );
  });
});

describe('tax classes (F12 §9.1)', () => {
  it('creates a class with a derived code and refuses duplicates', async () => {
    const created = await admin('POST', '/tax-class', {
      name: 'Books',
      rate_category: 'super_reduced',
      tax_app_codes: { avalara: 'PB100000' },
    });
    expect(created.status).toBe(201);
    expect(created.body).toMatchObject({
      name: 'Books',
      code: 'books',
      rate_category: 'super_reduced',
      is_default: false,
      usage: { product_types: 0, products: 0, shipping_methods: 0 },
      version: 1,
    });
    const again = await admin('POST', '/tax-class', { name: 'BOOKS' });
    expect(errorOf(again.body)).toMatchObject({ code: 'UNIQUE', field: 'name' });
    const code = await admin('POST', '/tax-class', { name: 'Other books', code: 'books' });
    expect(errorOf(code.body)).toMatchObject({ code: 'UNIQUE', field: 'code' });
  });

  it('updates with optimistic locking', async () => {
    const stale = await admin('PATCH', '/tax-class/books', {
      name: 'Printed books',
      expected_version: 5,
    });
    expect(errorOf(stale.body).code).toBe('CONFLICT');
    const ok = await admin('PATCH', '/tax-class/books', {
      name: 'Printed books',
      expected_version: 1,
    });
    expect(ok.body).toMatchObject({ name: 'Printed books', version: 2 });
    expect((await admin('GET', '/tax-class/books')).status).toBe(200);
    expect((await admin('GET', '/tax-class/missing')).status).toBe(404);
  });

  it('keeps one default class in step with the configuration', async () => {
    const reduced = await admin('POST', '/tax-class/reduced/set-default');
    expect(reduced.body).toMatchObject({ code: 'reduced', is_default: true });
    const list = (await admin('POST', '/tax-class/list', {})).body['items'] as {
      code: string;
      is_default: boolean;
      id: string;
    }[];
    expect(list.filter((item) => item.is_default).map((item) => item.code)).toEqual(['reduced']);
    const config = await admin('GET', '/tax-configuration');
    expect(config.body['default_tax_class_id']).toBe(
      list.find((item) => item.code === 'reduced')?.id,
    );
    const refused = await admin('POST', '/tax-class/not-taxable-gift-cards/set-default');
    expect(errorOf(refused.body).code).toBe('INVALID');
    await admin('POST', '/tax-class/standard/set-default');
    const deleteDefault = await admin('POST', '/tax-class/standard/delete', {});
    expect(errorOf(deleteDefault.body).code).toBe('TAX_CLASS_IS_DEFAULT');
  });

  it('filters the list and returns the class with its rates', async () => {
    const reduced = await admin('POST', '/tax-class/list', { rate_category: ['reduced'] });
    expect((reduced.body['items'] as { code: string }[]).map((item) => item.code)).toEqual([
      'reduced',
    ]);
    const search = await admin('POST', '/tax-class/list', { search: 'ship' });
    expect((search.body['items'] as { code: string }[]).map((item) => item.code)).toEqual([
      'shipping',
    ]);
  });

  it('refuses rates on a not taxable class and reclassifying one that has rates', async () => {
    const gift = await rate([
      { tax_class_id: 'not-taxable-gift-cards', country_code: 'DE', rate: '19' },
    ]);
    expect(errorOf(gift.body).code).toBe('RATE_NOT_ALLOWED');
    await rate([{ tax_class_id: 'books', country_code: 'DE', rate: '7' }]);
    const blocked = await admin('PATCH', '/tax-class/books', { rate_category: 'not_taxable' });
    expect(errorOf(blocked.body).code).toBe('RATE_NOT_ALLOWED');
    const moved = await admin('PATCH', '/tax-class/books', {
      rate_category: 'not_taxable',
      delete_rates: true,
    });
    expect(moved.status).toBe(200);
    expect(await rates({ tax_class_id: 'books' })).toEqual([]);
  });
});

describe('deleting a class (AC-F12-28)', () => {
  const references = (
    counts: Record<string, number>,
  ): TaxClassReferences & { reassigned: string[] } => {
    const moved: string[] = [];
    return {
      reassigned: moved,
      counts: (ids) =>
        Promise.resolve(
          new Map(
            ids.map((id) => [
              id,
              { product_types: 0, products: counts[id] ?? 0, shipping_methods: 0 },
            ]),
          ),
        ),
      reassign: (from, to) => {
        moved.push(`${from}>${to}`);
        return Promise.resolve({
          product_types: 0,
          products: counts[from] ?? 0,
          shipping_methods: 0,
        });
      },
    };
  };

  it('refuses a used class with the counts, then reassigns and deletes', async () => {
    const used = await admin('POST', '/tax-class', { name: 'Used by three' });
    const usedId = used.body['id'] as string;
    const target = await admin('POST', '/tax-class', { name: 'Target' });
    const refs = references({ [decode(usedId)]: 3 });
    const handlers = taxesHandlers({
      audit: new NoopAuditWriter(),
      references: refs,
      providers: new NoTaxProviders(),
      listings: new NoChannelPriceListings(),
      conversion: new NoTaxModeConversion(),
      classes: new NoTaxClassResolver(),
    });

    await expect(
      inEnvironment(() => handlers.remove({ id: usedId }, context)),
    ).rejects.toMatchObject({
      items: [
        expect.objectContaining({
          code: 'DEPENDENCY',
          details: { product_types: 0, products: 3, shipping_methods: 0, tax_configuration: 0 },
        }),
      ],
    });

    const done = await inEnvironment(() =>
      handlers.remove(
        { id: usedId, reassign_to_tax_class_id: target.body['id'] as string },
        context,
      ),
    );
    expect(done).toEqual({
      ok: true,
      reassigned: { product_types: 0, products: 3, shipping_methods: 0 },
    });
    expect(refs.reassigned).toHaveLength(1);
    expect((await admin('GET', `/tax-class/${usedId}`)).status).toBe(404);
  });

  it('repoints the shipping and gift card classes of the configuration', async () => {
    const swap = await admin('POST', '/tax-class', { name: 'New shipping' });
    const shipping = (await admin('GET', '/tax-class/shipping')).body['id'] as string;
    const refused = await admin('POST', '/tax-class/shipping/delete', {});
    expect(errorOf(refused.body)).toMatchObject({
      code: 'DEPENDENCY',
      details: { tax_configuration: 1 },
    });
    const done = await admin('POST', '/tax-class/shipping/delete', {
      reassign_to_tax_class_id: swap.body['id'],
    });
    expect(done.status).toBe(200);
    const config = await admin('GET', '/tax-configuration');
    expect(config.body['default_shipping_tax_class_id']).toBe(swap.body['id']);
    expect(shipping).toMatch(/^txc_/);
  });

  it('deletes an unused class with its rates', async () => {
    const created = await admin('POST', '/tax-class', { name: 'Temporary' });
    await rate([{ tax_class_id: 'temporary', country_code: 'PL', rate: '8' }]);
    expect((await admin('POST', `/tax-class/temporary/delete`, {})).status).toBe(200);
    const left = await inEnvironment(() =>
      db
        .select()
        .from(schema.taxClassCountryRate)
        .where(
          sql`${schema.taxClassCountryRate.tax_class_id} = ${decode(created.body['id'] as string)}`,
        ),
    );
    expect(left).toEqual([]);
  });
});

function decode(publicId: string): string {
  return decodePublicId('txc', publicId) as string;
}

describe('rates (F12 §5.2, §9.1)', () => {
  it('stores class, default and subdivision rates, normalized to four decimals', async () => {
    const written = await rate([
      { tax_class_id: 'standard', country_code: 'PL', rate: '23', label: 'VAT' },
      { tax_class_id: null, country_code: 'PL', rate: '23', label: 'VAT' },
      { tax_class_id: 'standard', country_code: 'ES', subdivision_code: 'ES-CN', rate: '7' },
    ]);
    expect(written.status).toBe(200);
    expect(written.body['written']).toBe(3);
    const pl = await rates({ country_codes: ['PL'] });
    expect(
      pl.map((row) => [row['tax_class_id'] === null ? null : 'class', row['rate'], row['source']]),
    ).toEqual([
      [null, '23.0000', 'manual'],
      ['class', '23.0000', 'manual'],
    ]);
    const defaults = await rates({ tax_class_id: 'default' });
    expect(defaults).toHaveLength(1);
    const canary = await rates({ country_codes: ['ES'] });
    expect(canary[0]).toMatchObject({ subdivision_code: 'ES-CN', rate: '7.0000' });
  });

  it('replaces the row of the same key and reports one event per request', async () => {
    const again = await rate([{ tax_class_id: 'standard', country_code: 'PL', rate: '22.5' }]);
    expect((again.body['items'] as Json[])[0]).toMatchObject({ rate: '22.5000' });
    expect(await rates({ tax_class_id: 'standard', country_codes: ['PL'] })).toHaveLength(1);
    const events = await inEnvironment(() =>
      db.execute<{ n: number }>(
        sql`select count(*)::int as n from domain_event where type = 'tax_rate.changed'`,
      ),
    );
    expect(events.rows[0]?.n).toBeGreaterThanOrEqual(1);
  });

  it('rejects bad values, unknown countries and subdivisions of another country', async () => {
    expect(
      errorOf((await rate([{ tax_class_id: 'standard', country_code: 'PL', rate: '101' }])).body)
        .code,
    ).toBe('OUT_OF_RANGE');
    expect(
      errorOf((await rate([{ tax_class_id: 'standard', country_code: 'PL', rate: 'x' }])).body)
        .code,
    ).toBe('INVALID_FORMAT');
    expect(
      errorOf((await rate([{ tax_class_id: 'nope', country_code: 'PL', rate: '1' }])).body).code,
    ).toBe('INVALID_REFERENCE');
    expect(
      errorOf((await rate([{ tax_class_id: 'standard', country_code: 'ZZ', rate: '1' }])).body)
        .code,
    ).toBe('COUNTRY_INACTIVE');
    expect(
      errorOf(
        (
          await rate([
            { tax_class_id: 'standard', country_code: 'PL', subdivision_code: 'ES-CN', rate: '1' },
          ])
        ).body,
      ).code,
    ).toBe('INVALID_REFERENCE');
    expect(
      errorOf(
        (
          await rate([
            {
              tax_class_id: 'standard',
              country_code: 'PL',
              rate: '1',
              valid_from: '2027-01-01',
              valid_until: '2027-01-01',
            },
          ])
        ).body,
      ).code,
    ).toBe('INVALID');
  });

  it('schedules a rate change and refuses overlapping periods', async () => {
    await rate([{ tax_class_id: 'standard', country_code: 'DE', rate: '19' }]);
    const overlap = await rate([
      { tax_class_id: 'standard', country_code: 'DE', rate: '16', valid_from: '2027-01-01' },
    ]);
    expect(errorOf(overlap.body).code).toBe('RATE_PERIOD_OVERLAP');
    const scheduled = await rate([
      { tax_class_id: 'standard', country_code: 'DE', rate: '19', valid_until: '2026-12-31' },
      { tax_class_id: 'standard', country_code: 'DE', rate: '16', valid_from: '2027-01-01' },
    ]);
    expect(scheduled.status).toBe(200);
    const onDate = async (date: string) =>
      (await rates({ tax_class_id: 'standard', country_codes: ['DE'], valid_at: date })).map(
        (row) => row['rate'],
      );
    expect(await onDate('2026-12-31')).toEqual(['19.0000']);
    expect(await onDate('2027-01-01')).toEqual(['16.0000']);
  });

  it('deletes by natural key and skips keys that do not exist', async () => {
    const removed = await admin('POST', '/tax-rate/delete', {
      items: [
        { tax_class_id: 'standard', country_code: 'DE', valid_from: '2027-01-01' },
        { tax_class_id: 'standard', country_code: 'FR' },
      ],
    });
    expect(removed.body).toEqual({ deleted: 1 });
  });
});

describe('EU reference prefill (AC-F12-27)', () => {
  it('writes the DE reduced rate of 7 % from the reference', async () => {
    const reduced = (await admin('GET', '/tax-class/reduced')).body['id'] as string;
    const result = await admin('POST', '/tax-rate/prefill-eu', {
      tax_class_ids: [reduced],
      countries: ['DE', 'FR'],
    });
    expect(result.status).toBe(200);
    expect(result.body).toMatchObject({ reference_version: '2026-12', skipped: 0 });
    const de = await rates({ tax_class_id: reduced, country_codes: ['DE'] });
    expect(de).toEqual([
      expect.objectContaining({
        rate: '7.0000',
        source: 'eu_reference',
        reference_version: '2026-12',
        label: 'MwSt.',
      }),
    ]);
    const fr = await rates({ tax_class_id: reduced, country_codes: ['FR'] });
    expect(fr[0]).toMatchObject({ rate: '10.0000' });
  });

  it('adds the standard rate as the country default', async () => {
    const defaults = await rates({ tax_class_id: 'default', country_codes: ['DE', 'FR'] });
    expect(defaults.map((row) => [row['country_code'], row['rate']])).toEqual([
      ['DE', '19.0000'],
      ['FR', '20.0000'],
    ]);
  });

  it('falls back to the next higher category and reports it', async () => {
    const created = await admin('POST', '/tax-class', {
      name: 'Super',
      rate_category: 'super_reduced',
    });
    const result = await admin('POST', '/tax-rate/prefill-eu', {
      tax_class_ids: [created.body['id']],
      countries: ['DE', 'FR'],
    });
    expect(result.body['fallbacks']).toEqual([
      { country: 'DE', category: 'super_reduced', used_category: 'reduced' },
    ]);
    const fr = await rates({ tax_class_id: created.body['id'] as string, country_codes: ['FR'] });
    expect(fr[0]).toMatchObject({ rate: '2.1000' });
  });

  it('keeps rows set by hand unless overwrite is true', async () => {
    const reduced = (await admin('GET', '/tax-class/reduced')).body['id'] as string;
    await rate([{ tax_class_id: reduced, country_code: 'DE', rate: '6' }]);
    const kept = await admin('POST', '/tax-rate/prefill-eu', {
      tax_class_ids: [reduced],
      countries: ['DE'],
    });
    expect(kept.body).toMatchObject({ written: 0, skipped: 2 });
    expect((await rates({ tax_class_id: reduced, country_codes: ['DE'] }))[0]).toMatchObject({
      rate: '6.0000',
      source: 'manual',
    });
    await admin('POST', '/tax-rate/prefill-eu', {
      tax_class_ids: [reduced],
      countries: ['DE'],
      overwrite: true,
    });
    expect((await rates({ tax_class_id: reduced, country_codes: ['DE'] }))[0]).toMatchObject({
      rate: '7.0000',
      source: 'eu_reference',
    });
  });

  it('covers all 27 member states and Bosnia and Herzegovina at 17 %', async () => {
    const standard = (await admin('GET', '/tax-class/standard')).body['id'] as string;
    const all = await admin('POST', '/tax-rate/prefill-eu', { tax_class_ids: [standard] });
    expect(all.status).toBe(200);
    const covered = new Set(
      (await rates({ tax_class_id: standard })).map((row) => row['country_code']),
    );
    expect(EU_REFERENCE_COUNTRIES).toHaveLength(27);
    expect(EU_REFERENCE_COUNTRIES.every((code) => covered.has(code))).toBe(true);
    const ba = await admin('POST', '/tax-rate/prefill-eu', {
      tax_class_ids: [standard],
      countries: ['BA'],
    });
    expect(ba.status).toBe(200);
    expect((await rates({ tax_class_id: standard, country_codes: ['BA'] }))[0]).toMatchObject({
      rate: '17.0000',
    });
    const reference = await admin('GET', '/tax-rate/eu-reference?country=BA');
    expect(reference.body).toMatchObject({
      version: '2026-12',
      items: [{ country: 'BA', rates: { standard: '17.0000' } }],
    });
    expect((await admin('GET', '/tax-rate/eu-reference?country=US')).status).toBe(404);
  });
});

describe('tax configuration (F12 §9.2)', () => {
  it('changes settings and bumps the version', async () => {
    const before = (await admin('GET', '/tax-configuration')).body;
    const updated = await admin('PATCH', '/tax-configuration', {
      shipping_tax_mode: 'weighted_by_lines',
      missing_rate_policy: 'use_country_default',
      origin_country: 'PL',
      expected_version: before['version'],
    });
    expect(updated.body).toMatchObject({
      shipping_tax_mode: 'weighted_by_lines',
      missing_rate_policy: 'use_country_default',
      origin_country: 'PL',
      version: (before['version'] as number) + 1,
    });
    const stale = await admin('PATCH', '/tax-configuration', {
      expected_version: 1,
      reverse_charge_enabled: false,
    });
    expect(errorOf(stale.body).code).toBe('CONFLICT');
  });

  it('validates OSS registration', async () => {
    const noState = await admin('PATCH', '/tax-configuration', { oss_registered: true });
    expect(errorOf(noState.body).code).toBe('OSS_MEMBER_STATE_REQUIRED');
    const nonEu = await admin('PATCH', '/tax-configuration', {
      origin_country: 'BA',
      oss_registered: true,
      oss_member_state: 'PL',
    });
    expect(errorOf(nonEu.body).code).toBe('ORIGIN_NOT_EU');
    const ok = await admin('PATCH', '/tax-configuration', {
      origin_country: 'PL',
      oss_registered: true,
      oss_member_state: 'PL',
      eu_rate_basis: 'destination',
    });
    expect(ok.body).toMatchObject({ oss_registered: true, oss_member_state: 'PL' });
    const range = await admin('PATCH', '/tax-configuration', { tax_app_timeout_ms: 500 });
    expect(range.status).toBe(422);
  });

  it('validates VAT registrations and class references, and syncs the default class', async () => {
    const dup = await admin('PATCH', '/tax-configuration', {
      vat_registrations: [
        { country: 'GB', vat_id: 'GB123456789' },
        { country: 'GB', vat_id: 'GB987654321' },
      ],
    });
    expect(errorOf(dup.body).code).toBe('UNIQUE');
    const unknown = await admin('PATCH', '/tax-configuration', { default_tax_class_id: 'nope' });
    expect(errorOf(unknown.body).code).toBe('INVALID_REFERENCE');
    const reduced = (await admin('GET', '/tax-class/reduced')).body['id'] as string;
    await admin('PATCH', '/tax-configuration', { default_tax_class_id: reduced });
    const list = (await admin('POST', '/tax-class/list', { rate_category: ['reduced'] })).body[
      'items'
    ] as { is_default: boolean }[];
    expect(list[0]?.is_default).toBe(true);
    await admin('PATCH', '/tax-configuration', {
      default_tax_class_id: (await admin('GET', '/tax-class/standard')).body['id'],
    });
  });
});

describe('permissions', () => {
  it('lets a reader read but not write', async () => {
    expect((await call(reader, 'GET', '/admin/api/tax-configuration')).status).toBe(200);
    expect((await call(reader, 'POST', '/admin/api/tax-class', { name: 'Nope' })).status).toBe(403);
    expect(
      (await call(reader, 'PATCH', '/admin/api/tax-configuration', { ioss_registered: true }))
        .status,
    ).toBe(403);
    expect((await call(undefined, 'GET', '/admin/api/tax-configuration')).status).toBe(401);
  });
});
