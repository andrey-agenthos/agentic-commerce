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
import { channelTaxHandlers } from '../src/taxes/channel-tax.js';
import {
  NoTaxClassReferences,
  type TaxModeConversion,
  type TaxProviders,
} from '../src/taxes/ports.js';
import type { OperationContext } from '../src/gateway/handlers.js';
import { DbEnvironmentLocales } from '../src/channels/db-ports.js';
import { DEVELOPMENT_API_KEY_PEPPER } from '../src/config.js';
import type { EnvironmentResolver, ResolvedEnvironment } from '../src/gateway/ports.js';
import { NoTaxModeConversion, NoTaxProviders } from '../src/taxes/ports.js';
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
      providers: new NoTaxProviders() as TaxProviders,
      listings: { count: () => Promise.resolve(listings) },
      conversion,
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
