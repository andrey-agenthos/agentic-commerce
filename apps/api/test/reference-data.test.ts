import 'reflect-metadata';
import type { ErrorBody } from '@commerce/contracts';
import { closeDatabase, configureDatabase, db, newId, runInScope, schema } from '@commerce/db';
import { startTestDatabase, type TestDatabase } from '@commerce/db/testing';
import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../src/app.js';
import { generateToken, hashToken, type EnvironmentKeyKind } from '../src/api-keys/token.js';
import { DEVELOPMENT_API_KEY_PEPPER } from '../src/config.js';
import type { EnvironmentResolver } from '../src/gateway/ports.js';

const orgId = newId();
const env = {
  id: newId(),
  organizationId: orgId,
  storeId: newId(),
  kind: 'production' as const,
  status: 'active' as const,
};
const environments: EnvironmentResolver = {
  byHost: (host) => Promise.resolve(host === 'a.eu.example.test' ? env : null),
  byId: (id) => Promise.resolve(id === env.id ? env : null),
};

let database: TestDatabase;
let app: NestFastifyApplication;
let restricted: string; // a restricted key with no permissions at all
let publishable: string;

async function seedKey(kind: EnvironmentKeyKind, permissions: string[] | null): Promise<string> {
  const generated = generateToken(kind, 'live');
  const isPublishable = kind === 'publishable';
  await runInScope({ kind: 'organization', organizationId: orgId }, () =>
    db.insert(schema.apiKey).values({
      id: newId(),
      organization_id: orgId,
      store_id: env.storeId,
      environment_id: env.id,
      kind,
      mode: 'live',
      name: `seed ${kind}`,
      token_prefix: generated.prefix as 'sk_live_',
      token_hint: generated.hint,
      secret_hash: isPublishable ? null : hashToken(generated.token, DEVELOPMENT_API_KEY_PEPPER),
      hash_key_id: isPublishable ? null : 'v1',
      publishable_token: isPublishable ? generated.token : null,
      permissions,
      channel_ids: isPublishable ? [newId()] : null,
      status: 'active',
    }),
  );
  return generated.token;
}

type Json = Record<string, unknown>;
const listOf = (body: Json, key: string): unknown[] => body[key] as unknown[];
const codesOf = (body: Json): string[] =>
  (listOf(body, 'items') as { code: string }[]).map((c) => c.code);
const linesOf = (body: Json): string[] => listOf(body, 'lines') as string[];

async function call(
  token: string | undefined,
  method: 'GET' | 'POST',
  url: string,
  body?: Json,
): Promise<{ status: number; body: Json }> {
  const response = await app.inject({
    method,
    url,
    remoteAddress: '203.0.113.9',
    headers: { host: 'a.eu.example.test', ...(token ? { authorization: `Bearer ${token}` } : {}) },
    ...(body ? { payload: body } : {}),
  });
  return { status: response.statusCode, body: response.json<Json>() };
}

const admin = (method: 'GET' | 'POST', url: string, body?: Json) =>
  call(restricted, method, `/admin/api${url}`, body);
const storefront = (method: 'GET' | 'POST', url: string, body?: Json) =>
  call(publishable, method, `/storefront/api${url}`, body);

const validate = (address: Json, extra: Json = {}) =>
  admin('POST', '/address/validate', { address, ...extra });
const format = (address: Json, style = 'multiline', locale?: string) =>
  admin('POST', '/address/format', { address, style, ...(locale ? { locale } : {}) });

beforeAll(async () => {
  database = await startTestDatabase();
  configureDatabase({ appUrl: database.appUrl, platformUrl: database.platformUrl });
  app = await createApp({ logLevel: 'silent', platformDomain: 'example.test' }, { environments });
  await app.init();
  await app.getHttpAdapter().getInstance().ready();
  restricted = await seedKey('restricted', []);
  publishable = await seedKey('publishable', null);
});

afterAll(async () => {
  await app.close().catch(() => undefined);
  await closeDatabase().catch(() => undefined);
  await database.stop();
});

describe('reference data operations', () => {
  it('lists the 249 countries to any authenticated principal, sorted by localized name', async () => {
    const all = await admin('GET', '/country');
    expect(all.status).toBe(200);
    expect(all.body['items']).toHaveLength(249);

    const polish = await admin('GET', '/country?is_eu_member=true&locale=pl');
    const names = (polish.body['items'] as { name: string }[]).map((c) => c.name);
    expect(names).toHaveLength(27);
    expect(names).toContain('Polska');
    expect(names).toEqual([...names].sort(new Intl.Collator('pl').compare));

    const some = await admin('GET', '/country?codes=pl,DE');
    expect((some.body['items'] as { code: string }[]).map((c) => c.code).sort()).toEqual([
      'DE',
      'PL',
    ]);
    expect((await call(undefined, 'GET', '/admin/api/country')).status).toBe(401);
  });

  it('gets a country with its address rules and selectable subdivisions', async () => {
    const pl = await admin('GET', '/country/PL');
    expect(pl.body).toMatchObject({
      code: 'PL',
      alpha3: 'POL',
      default_currency: 'PLN',
      postal_code_regex: '\\d{2}-\\d{3}',
      requires_postal_code: true,
      subdivision_label: 'voivodeship',
    });
    expect(pl.body['subdivisions']).toEqual([]);
    const us = await admin('GET', '/country/us?locale=de');
    expect(us.body['name']).toBe('Vereinigte Staaten');
    expect(us.body['requires_subdivision']).toBe(true);
    expect(listOf(us.body, 'subdivisions').length).toBeGreaterThanOrEqual(50);
    expect((await admin('GET', '/country/ZZ')).status).toBe(404);
  });

  it('lists subdivisions (all, or only the selectable ones) of a country', async () => {
    const pl = await admin('GET', '/country-subdivision?country_code=PL');
    expect(codesOf(pl.body)).toContain('PL-14');
    const selectable = await admin('GET', '/country-subdivision?country_code=PL&selectable=true');
    expect(selectable.body['items']).toEqual([]);
    expect((await admin('GET', '/country-subdivision?country_code=XX')).status).toBe(404);
  });

  it('serves currencies with their minor units; inactive ones only on request', async () => {
    const active = await admin('GET', '/currency');
    const codes = codesOf(active.body);
    expect(codes).toEqual(expect.arrayContaining(['EUR', 'BAM', 'PLN', 'USD', 'JPY']));
    expect(codes).not.toContain('XAU');
    const inactive = await admin('GET', '/currency?is_active=false');
    expect(codesOf(inactive.body)).toContain('XAU');
    expect((await admin('GET', '/currency/kwd')).body).toMatchObject({ code: 'KWD', decimals: 3 });
    expect((await admin('GET', '/currency/CHF')).body['cash_rounding_increment']).toBe('0.05');
    expect((await admin('GET', '/currency/QQQ')).status).toBe(404);
  });

  it('serves the same data to a publishable key on the Storefront, never to no key', async () => {
    const pl = await storefront('GET', '/country/PL');
    expect(pl.status).toBe(200);
    expect(pl.body['code']).toBe('PL');
    expect((await storefront('GET', '/currency/EUR')).body['symbol']).toBe('€');
    const ok = await storefront('POST', '/address/validate', {
      address: {
        country: 'PL',
        street_address_1: 'Ul. Prosta 1',
        city: 'Warszawa',
        postal_code: '00-001',
      },
    });
    expect(ok.body['valid']).toBe(true);
    expect((await call(undefined, 'GET', '/storefront/api/country')).status).toBe(401);
  });

  it('refuses an unknown channel until channels exist (F05.3 binds the lookup)', async () => {
    const unknown = await storefront('GET', '/country?channel=pl');
    expect(unknown.status).toBe(404);
    expect((unknown.body as unknown as ErrorBody).errors[0]).toMatchObject({
      code: 'CHANNEL_NOT_FOUND',
      field: 'channel',
    });
    const badId = await validate({ country: 'PL' }, { channel_id: 'nope' });
    expect(badId.status).toBe(422);
  });
});

describe('AC-F05-24 address.validate', () => {
  const pl = { country: 'PL', street_address_1: 'Ul. Prosta 1', city: 'Warszawa' };

  it('rejects the Polish postal code 00001 without a suggestion and accepts 00-001', async () => {
    const bad = await validate({ ...pl, postal_code: '00001' });
    expect(bad.status).toBe(200);
    expect(bad.body).toEqual({
      valid: false,
      normalized: null,
      errors: [{ field: 'postal_code', code: 'POSTAL_CODE_INVALID' }],
    });
    const good = await validate({ ...pl, postal_code: '00-001' });
    expect(good.body['valid']).toBe(true);
    expect(good.body['normalized']).toMatchObject({ country: 'PL', postal_code: '00-001' });
  });

  it('reports every missing required field at once', async () => {
    const result = await validate({ country: 'PL' });
    expect(result.body['valid']).toBe(false);
    expect(result.body['errors']).toEqual(
      expect.arrayContaining([
        { field: 'street_address_1', code: 'REQUIRED' },
        { field: 'city', code: 'REQUIRED' },
        { field: 'postal_code', code: 'REQUIRED' },
      ]),
    );
  });

  it('normalizes postal codes and subdivisions to canonical forms', async () => {
    const gb = await validate({
      country: 'gb',
      street_address_1: '10 Downing St',
      city: 'London',
      postal_code: ' sw1a1aa ',
    });
    expect(gb.body['normalized']).toMatchObject({ country: 'GB', postal_code: 'SW1A 1AA' });

    const us = {
      country: 'US',
      street_address_1: '1 Infinite Loop',
      city: 'Cupertino',
      postal_code: '95014',
    };
    for (const state of ['CA', 'ca', 'California', 'US-CA']) {
      const result = await validate({ ...us, country_area: state });
      expect(result.body['normalized'], state).toMatchObject({ country_area: 'US-CA' });
    }
  });

  it('checks the subdivision against the list and the postal code against the subdivision', async () => {
    const us = { country: 'US', street_address_1: '1 Main St', city: 'Springfield' };
    const missing = await validate({ ...us, postal_code: '62704' });
    expect(missing.body['errors']).toEqual([{ field: 'country_area', code: 'REQUIRED' }]);
    const unknown = await validate({ ...us, postal_code: '62704', country_area: 'Atlantis' });
    expect(unknown.body['errors']).toEqual([
      { field: 'country_area', code: 'SUBDIVISION_INVALID' },
    ]);
    const mismatch = await validate({ ...us, postal_code: '10001', country_area: 'CA' });
    expect(mismatch.body['errors']).toEqual([
      { field: 'postal_code', code: 'POSTAL_CODE_INVALID' },
    ]);
    const fine = await validate({ ...us, postal_code: '62704-1234', country_area: 'IL' });
    expect(fine.body['valid']).toBe(true);
  });

  it('treats an unknown or inactive country as INVALID', async () => {
    const result = await validate({ country: 'XX', city: 'Nowhere' });
    expect(result.body).toEqual({
      valid: false,
      normalized: null,
      errors: [{ field: 'country', code: 'INVALID' }],
    });
  });

  it('accepts a free-text area where the country has no closed list', async () => {
    const result = await validate({ ...pl, postal_code: '00-001', country_area: 'Mazowieckie' });
    expect(result.body['normalized']).toMatchObject({ country_area: 'Mazowieckie' });
  });
});

describe('address.format', () => {
  const us = {
    first_name: 'Ada',
    last_name: 'Lovelace',
    company_name: 'Analytical Engines',
    street_address_1: '1 Infinite Loop',
    street_address_2: 'Suite 4',
    city: 'Cupertino',
    postal_code: '95014',
    country: 'US',
    country_area: 'US-CA',
  };

  it('follows the country order and drops empty parts', async () => {
    expect((await format(us)).body['lines']).toEqual([
      'Ada Lovelace',
      'Analytical Engines',
      '1 Infinite Loop',
      'Suite 4',
      'CUPERTINO, CA 95014',
    ]);
    const pl = await format({
      country: 'PL',
      street_address_1: 'Ul. Prosta 1',
      city: 'Warszawa',
      postal_code: '00-001',
    });
    expect(pl.body['lines']).toEqual(['Ul. Prosta 1', '00-001 Warszawa']);
  });

  it('renders single line and label styles', async () => {
    expect((await format(us, 'single_line')).body['lines']).toEqual([
      'Ada Lovelace, Analytical Engines, 1 Infinite Loop, Suite 4, CUPERTINO, CA 95014',
    ]);
    const label = await format(us, 'label', 'de');
    expect(linesOf(label.body).at(-2)).toBe('CUPERTINO, CA 95014');
    expect(linesOf(label.body).at(-1)).toBe('VEREINIGTE STAATEN');
  });

  it('upper-cases the fields the country asks for and uses the Latin format for Latin text', async () => {
    const fr = await format({
      country: 'FR',
      street_address_1: '5 Rue de Rivoli',
      city: 'Paris',
      postal_code: '75001',
    });
    expect(fr.body['lines']).toEqual(['5 Rue de Rivoli', '75001 PARIS']);
    const jp = await format({
      country: 'JP',
      street_address_1: '1-1 Chiyoda',
      city: 'Chiyoda',
      postal_code: '100-0001',
      country_area: 'JP-13',
    });
    expect(linesOf(jp.body).join('|')).toContain('1-1 Chiyoda');
    expect(linesOf(jp.body).join('|')).not.toContain('〒');
    expect((await format({ country: 'XX' })).status).toBe(422);
  });
});
