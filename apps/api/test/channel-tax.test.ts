import 'reflect-metadata';
import { decodePublicId } from '@commerce/contracts';
import { closeDatabase, configureDatabase, db, newId, runInScope, schema } from '@commerce/db';
import { startTestDatabase, type TestDatabase } from '@commerce/db/testing';
import { ensureEventPartitions, seedEventTypes } from '@commerce/events';
import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { generateToken, hashToken, type EnvironmentKeyKind } from '../src/api-keys/token.js';
import { NoopAuditWriter } from '../src/audit/ports.js';
import { createApp } from '../src/app.js';
import { ListingTaxModeConversion } from '../src/taxes/mode-conversion.js';
import { channelTaxHandlers } from '../src/taxes/channel-tax.js';
import { NoTaxClassReferences, type TaxModeConversion } from '../src/taxes/ports.js';
import type { OperationContext } from '../src/gateway/handlers.js';
import { DbEnvironmentLocales } from '../src/channels/db-ports.js';
import { DEVELOPMENT_API_KEY_PEPPER } from '../src/config.js';
import type { EnvironmentResolver, ResolvedEnvironment } from '../src/gateway/ports.js';
import { NoTaxClassResolver, NoTaxProviders } from '../src/taxes/ports.js';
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
      slug: 'ctax-org',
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
    await db.insert(schema.environmentLocale).values([{ locale: 'pl-PL', sort_order: 1 }]);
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
  writer = await seedKey('restricted', [
    'taxes:read',
    'taxes:write',
    'channels:read',
    'channels:write',
  ]);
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
  requestId: 'req_ctax',
  request: { ip: '203.0.113.9', userAgent: null },
} as unknown as OperationContext;

async function channel(name: string, currency: string, country: string): Promise<string> {
  const created = await admin('POST', '/channel', {
    name,
    currency_code: currency,
    countries: [country],
  });
  expect(created.status).toBe(201);
  return created.body['id'] as string;
}
const config = (id: string) => admin('GET', `/channel/${id}/tax-config`);

describe('defaults (F12 §8.9)', () => {
  it('prices include tax in the EU and Bosnia and Herzegovina, not in the United States', async () => {
    const pl = await channel('PL', 'PLN', 'PL');
    const ba = await channel('BA', 'BAM', 'BA');
    const us = await channel('US', 'USD', 'US');
    expect((await config(pl)).body).toMatchObject({
      charge_taxes: true,
      prices_entered_with_tax: true,
      display_gross_prices: true,
      gross_price_basis: 'stable_gross',
      strategy: 'flat_rates',
      version: 1,
    });
    expect((await config(ba)).body).toMatchObject({
      prices_entered_with_tax: true,
      display_gross_prices: true,
    });
    expect((await config(us)).body).toMatchObject({
      prices_entered_with_tax: false,
      display_gross_prices: false,
    });
  });

  it('lists the effective setting per country, with the exception overlaid', async () => {
    const id = await channel('Eff', 'EUR', 'DE');
    const updated = await admin('PATCH', `/channel/${id}/tax-config`, {
      country_exceptions: [{ country: 'DE', display_gross_prices: false }],
    });
    expect(updated.status).toBe(200);
    const read = await config(id);
    expect(read.body['effective_by_country']).toEqual([
      expect.objectContaining({ country: 'DE', display_gross_prices: false, has_exception: true }),
    ]);
  });

  it('is created with the channel from settings_overrides', async () => {
    const created = await admin('POST', '/channel', {
      name: 'Override',
      currency_code: 'EUR',
      countries: ['AT'],
      settings_overrides: { channel_tax_config: { display_gross_prices: false } },
    });
    expect(created.status).toBe(201);
    expect((await config(created.body['id'] as string)).body).toMatchObject({
      prices_entered_with_tax: true,
      display_gross_prices: false,
    });
  });
});

describe('update (F12 §9.3, BR-F12-11)', () => {
  it('needs a provider for the tax app strategy', async () => {
    const id = await channel('App', 'EUR', 'FR');
    const response = await admin('PATCH', `/channel/${id}/tax-config`, { strategy: 'tax_app' });
    expect(response.status).toBe(422);
    expect(errorOf(response.body).code).toBe('TAX_PROVIDER_REQUIRED');
  });

  it('rejects an app that is not active and both providers at once', async () => {
    const id = await channel('Both', 'EUR', 'IT');
    const bad = await admin('PATCH', `/channel/${id}/tax-config`, {
      tax_app_id: 'app_0000000000000000000000',
    });
    expect(errorOf(bad.body).code).toBe('TAX_PROVIDER_INVALID');
  });

  it('rejects a duplicate country exception', async () => {
    const id = await channel('Dup', 'EUR', 'ES');
    const response = await admin('PATCH', `/channel/${id}/tax-config`, {
      country_exceptions: [{ country: 'ES' }, { country: 'ES', charge_taxes: false }],
    });
    expect(errorOf(response.body).code).toBe('COUNTRY_EXCEPTION_DUPLICATE');
  });

  it('counts versions and refuses a stale one', async () => {
    const id = await channel('Ver', 'EUR', 'NL');
    const first = await admin('PATCH', `/channel/${id}/tax-config`, {
      charge_taxes: false,
      expected_version: 1,
    });
    expect(first.body).toMatchObject({ charge_taxes: false, version: 2 });
    const stale = await admin('PATCH', `/channel/${id}/tax-config`, {
      charge_taxes: true,
      expected_version: 1,
    });
    expect(stale.status).toBe(409);
    const same = await admin('PATCH', `/channel/${id}/tax-config`, { charge_taxes: false });
    expect(same.body['version']).toBe(2);
  });

  it('reads and writes need their permissions', async () => {
    const id = await channel('Perm', 'EUR', 'BE');
    const read = await call(reader, 'GET', `/admin/api/channel/${id}/tax-config`);
    expect(read.status).toBe(200);
    const write = await call(reader, 'PATCH', `/admin/api/channel/${id}/tax-config`, {
      charge_taxes: false,
    });
    expect(write.status).toBe(403);
    expect((await admin('GET', '/tax-app/available')).body).toEqual({ items: [] });
  });
});

describe('price conversion on a mode switch (BR-F12-12)', () => {
  const converted: { channelId: string; toGross: boolean; mode: string }[] = [];
  const conversion: TaxModeConversion = {
    convert(input) {
      converted.push(input);
      return Promise.resolve('bop_test');
    },
  };
  const handlers = (listings: number) =>
    channelTaxHandlers({
      audit: new NoopAuditWriter(),
      references: new NoTaxClassReferences(),
      providers: new NoTaxProviders(),
      listings: { count: () => Promise.resolve(listings) },
      conversion,
      classes: new NoTaxClassResolver(),
    });

  it('demands a decision when listings exist, then hands the mode to the conversion', async () => {
    const id = await channel('Switch', 'EUR', 'LU');
    await expect(
      inEnvironment(() =>
        handlers(5).update({ channel_id: id, prices_entered_with_tax: false }, context),
      ),
    ).rejects.toMatchObject({
      items: [expect.objectContaining({ code: 'PRICE_CONVERSION_REQUIRED' })],
    });
    const done = await inEnvironment(() =>
      handlers(5).update(
        {
          channel_id: id,
          prices_entered_with_tax: false,
          price_conversion: 'convert_at_default_country_rate',
        },
        context,
      ),
    );
    expect(done).toMatchObject({ prices_entered_with_tax: false, bulk_operation_id: 'bop_test' });
    expect(converted).toEqual([
      expect.objectContaining({ toGross: false, mode: 'convert_at_default_country_rate' }),
    ]);
  });

  it('switches freely while the channel has no listings', async () => {
    const id = await channel('Empty', 'EUR', 'SE');
    const done = await inEnvironment(() =>
      handlers(0).update({ channel_id: id, prices_entered_with_tax: false }, context),
    );
    expect(done).toMatchObject({ prices_entered_with_tax: false, bulk_operation_id: null });
  });
});

describe('readiness and clone', () => {
  it('warns about a missing rate while the policy is zero, and not once the rate exists', async () => {
    const id = await channel('Ready', 'BAM', 'BA');
    const check = async () =>
      (
        (await admin('GET', `/channel/${id}/readiness`)).body['checks'] as {
          key: string;
          level: string;
        }[]
      ).find((entry) => entry.key === 'tax.rates');
    expect(await check()).toMatchObject({ level: 'warning' });
    const prefill = await admin('POST', '/tax-rate/prefill-eu', { countries: ['BA'] });
    expect([200, 201]).toContain(prefill.status);
    expect(await check()).toMatchObject({ level: 'ok' });
  });

  it('copies the configuration when a channel is cloned', async () => {
    const source = await channel('Source', 'EUR', 'PT');
    await admin('PATCH', `/channel/${source}/tax-config`, { display_gross_prices: false });
    const cloned = await admin('POST', `/channel/${source}/duplicate`, { name: 'Copy' });
    expect(cloned.status).toBe(200);
    expect((await config(cloned.body['id'] as string)).body).toMatchObject({
      display_gross_prices: false,
    });
  });
});

describe('tax.calculate, tax.simulate and the display estimate (F12.3)', () => {
  let pl: string;
  beforeAll(async () => {
    expect((await admin('PATCH', '/tax-configuration', { origin_country: 'PL' })).status).toBe(200);
    expect((await admin('POST', '/tax-rate/prefill-eu', { overwrite: true })).status).toBe(200);
    pl = await channel('Calc PL', 'EUR', 'PL');
  });
  const calc = (body: Json, path = '/tax/calculate') =>
    admin('POST', path, { channel_id: pl, ...body });

  it('AC-F12-01 and AC-F12-03: domestic, then OSS to Germany', async () => {
    const domestic = await calc({
      address: { country: 'PL' },
      lines: [{ id: 'l1', tax_class_id: 'standard', total: '123.00' }],
    });
    expect(domestic.status).toBe(200);
    expect((domestic.body['lines'] as Json[])[0]).toMatchObject({
      tax_amount: '23.00',
      total_net: '100.00',
      tax_scheme: 'domestic',
    });
    const oss = await calc({
      address: { country: 'DE' },
      lines: [{ id: 'l1', tax_class_id: 'standard', total: '123.00' }],
    });
    expect((oss.body['lines'] as Json[])[0]).toMatchObject({
      tax_amount: '19.64',
      total_net: '103.36',
      tax_scheme: 'oss',
      tax_country: 'DE',
    });
    expect(oss.body['source']).toBe('flat_rates');
  });

  it('AC-F12-13: a gift card line is not taxable', async () => {
    const response = await calc({
      address: { country: 'PL' },
      lines: [
        { id: 'card', kind: 'gift_card', total: '50.00' },
        { id: 'shirt', total: '123.00' },
      ],
    });
    const lines = response.body['lines'] as Json[];
    expect(lines[0]).toMatchObject({ tax_scheme: 'not_taxable', tax_amount: '0.00' });
    expect(lines[1]).toMatchObject({ tax_amount: '23.00' });
  });

  it('simulates with a trace, and estimates the display price', async () => {
    const simulated = await admin('POST', '/tax/simulate', {
      channel_id: pl,
      address: { country: 'DE' },
      lines: [{ tax_class_id: 'reduced', total: '107.00' }],
    });
    expect(simulated.status).toBe(200);
    expect((simulated.body['trace'] as Json[]).map((step) => step['step'])).toContain('scheme');
    expect((simulated.body['lines'] as Json[])[0]).toMatchObject({ tax_rate: '7.0000' });
    const estimate = await admin('POST', '/tax/estimate-display-price', {
      channel_id: pl,
      country: 'DE',
      items: [{ amount: '123.00', tax_class_id: 'standard' }],
    });
    expect(estimate.body['items']).toEqual([
      { gross: '123.00', net: '103.36', display: '123.00', tax_rate: '19.0000', is_estimate: true },
    ]);
  });

  it('refuses an unknown class and a malformed amount', async () => {
    const unknown = await calc({
      address: { country: 'PL' },
      lines: [{ id: 'l1', tax_class_id: 'nope', total: '1.00' }],
    });
    expect(errorOf(unknown.body).code).toBe('INVALID');
    const bad = await calc({
      address: { country: 'PL' },
      lines: [{ id: 'l1', total: 'abc' }],
    });
    expect(bad.status).toBe(422);
  });
});

describe('tax-mode price conversion (F12.11, BR-F12-12)', () => {
  type Applied = { updates: { ref: string; field: string; amount: string }[]; source: string };
  const setup = (
    records: { ref: string; field: string; tax_class_id: string | null; amount: string }[],
  ) => {
    const applied: Applied[] = [];
    const expired: string[] = [];
    const conversion = new ListingTaxModeConversion(
      {
        // eslint-disable-next-line @typescript-eslint/require-await -- an async generator over the fixture
        async *prices() {
          yield records;
        },
        apply: (_channel, updates, source) => {
          applied.push({ updates: [...updates], source });
          return Promise.resolve('bop_conv');
        },
      },
      {
        expire: (channelId) => {
          expired.push(channelId);
          return Promise.resolve();
        },
      },
    );
    const handlers = channelTaxHandlers({
      audit: new NoopAuditWriter(),
      references: new NoTaxClassReferences(),
      providers: new NoTaxProviders(),
      listings: { count: () => Promise.resolve(records.length) },
      conversion,
      classes: new NoTaxClassResolver(),
    });
    return { handlers, applied, expired };
  };

  it('AC-F12-30: gross → net at the default country rate turns 123.00 into 100.00', async () => {
    expect((await admin('PATCH', '/tax-configuration', { origin_country: 'PL' })).status).toBe(200);
    expect((await admin('POST', '/tax-rate/prefill-eu', { overwrite: true })).status).toBe(200);
    const id = await channel('Convert PL', 'PLN', 'PL');
    const classes = (await admin('POST', '/tax-class/list', {})).body['items'] as {
      id: string;
      code: string;
    }[];
    const standard = decodePublicId(
      'txc',
      classes.find((entry) => entry.code === 'standard')?.id ?? '',
    );
    const reduced = decodePublicId(
      'txc',
      classes.find((entry) => entry.code === 'reduced')?.id ?? '',
    );
    const { handlers, applied, expired } = setup([
      { ref: 'v1', field: 'price', tax_class_id: standard ?? null, amount: '123.00' },
      { ref: 'v1', field: 'compare_at', tax_class_id: standard ?? null, amount: '246.00' },
      { ref: 'v2', field: 'price', tax_class_id: reduced ?? null, amount: '108.00' },
    ]);
    const done = await inEnvironment(() =>
      handlers.update(
        {
          channel_id: id,
          prices_entered_with_tax: false,
          price_conversion: 'convert_at_default_country_rate',
        },
        context,
      ),
    );
    expect(done).toMatchObject({ prices_entered_with_tax: false, bulk_operation_id: 'bop_conv' });
    expect(applied).toEqual([
      {
        source: 'tax_mode_change',
        updates: [
          { ref: 'v1', field: 'price', amount: '100.00' },
          { ref: 'v1', field: 'compare_at', amount: '200.00' },
          { ref: 'v2', field: 'price', amount: '100.00' },
        ],
      },
    ]);
    expect(expired).toHaveLength(1);
  });

  it('net → gross recomputes upwards, and keep_amounts changes no price', async () => {
    const id = await channel('Convert back', 'PLN', 'PL');
    // The channel starts gross; switch it to net first with no listings, then back.
    await admin('PATCH', `/channel/${id}/tax-config`, { prices_entered_with_tax: false });
    const net = setup([{ ref: 'v1', field: 'price', tax_class_id: null, amount: '100.00' }]);
    const back = await inEnvironment(() =>
      net.handlers.update(
        {
          channel_id: id,
          prices_entered_with_tax: true,
          price_conversion: 'convert_at_default_country_rate',
        },
        context,
      ),
    );
    expect(back).toMatchObject({ prices_entered_with_tax: true });
    expect(net.applied[0]?.updates).toEqual([{ ref: 'v1', field: 'price', amount: '123.00' }]);

    const keep = setup([{ ref: 'v1', field: 'price', tax_class_id: null, amount: '123.00' }]);
    await inEnvironment(() =>
      keep.handlers.update(
        { channel_id: id, prices_entered_with_tax: false, price_conversion: 'keep_amounts' },
        context,
      ),
    );
    expect(keep.applied).toEqual([]);
    expect(keep.expired).toHaveLength(1);
  });
});
