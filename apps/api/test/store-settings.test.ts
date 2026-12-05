import 'reflect-metadata';
import { encodePublicId } from '@commerce/contracts';
import { closeDatabase, configureDatabase, db, newId, runInScope, schema, sql } from '@commerce/db';
import { startTestDatabase, type TestDatabase } from '@commerce/db/testing';
import { ensureEventPartitions, seedEventTypes } from '@commerce/events';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { generateToken, hashToken, type EnvironmentKeyKind } from '../src/api-keys/token.js';
import { createApp } from '../src/app.js';
import { DEVELOPMENT_API_KEY_PEPPER } from '../src/config.js';
import type { OperationContext } from '../src/gateway/handlers.js';
import type { EnvironmentResolver, ResolvedEnvironment } from '../src/gateway/ports.js';
import { defaultDependencies, type EnvironmentLocales } from '../src/store-settings/ports.js';
import { provisionStoreSettings } from '../src/store-settings/provisioning.js';
import { storeSettingsHandlers } from '../src/store-settings/store-settings.handlers.js';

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
let port: number;
let writer: string;
let reader: string;

async function seedKey(permissions: string[]): Promise<string> {
  const kind: EnvironmentKeyKind = 'restricted';
  const generated = generateToken(kind, 'live');
  await runInScope({ kind: 'organization', organizationId: orgId }, () =>
    db.insert(schema.apiKey).values({
      id: newId(),
      organization_id: orgId,
      store_id: storeId,
      environment_id: env.id,
      kind,
      mode: 'live',
      name: `seed ${permissions.join(',')}`,
      token_prefix: generated.prefix as 'sk_live_',
      token_hint: generated.hint,
      secret_hash: hashToken(generated.token, DEVELOPMENT_API_KEY_PEPPER),
      hash_key_id: 'v1',
      permissions,
    }),
  );
  return generated.token;
}

type Json = Record<string, unknown>;
async function call(
  token: string | undefined,
  method: 'GET' | 'PATCH',
  url: string,
  body?: Json,
): Promise<{ status: number; body: Json }> {
  const response = await app.inject({
    method,
    url: `/admin/api${url}`,
    remoteAddress: '203.0.113.9',
    headers: { host: '127.0.0.1', ...(token ? { authorization: `Bearer ${token}` } : {}) },
    ...(body ? { payload: body } : {}),
  });
  return { status: response.statusCode, body: response.json<Json>() };
}
const get = () => call(writer, 'GET', '/store-settings');
const patch = (body: Json) => call(writer, 'PATCH', '/store-settings', body);
const errorOf = (body: Json) =>
  (body['errors'] as { code: string; field?: string; details?: Json }[])[0];

const defaultLocales: EnvironmentLocales & { created: string[] } = {
  created: [],
  defaultLocale: () => Promise.resolve('en'),
  createDefault(locale: string) {
    this.created.push(locale);
    return Promise.resolve();
  },
};
const provisionedAt = () =>
  runInScope({ kind: 'environment', organizationId: orgId, environmentId: env.id }, async () =>
    provisionStoreSettings(
      { storeName: 'Example Shop', timezone: 'Europe/Warsaw', regionCode: 'eu-central' },
      defaultLocales,
    ),
  );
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
      slug: 'settings-org',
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
  app = await createApp({ logLevel: 'silent', platformDomain: 'example.test' }, { environments });
  await app.init();
  await app.listen({ port: 0, host: '0.0.0.0' });
  port = (app.getHttpServer().address() as { port: number }).port;
  writer = await seedKey(['settings:read', 'settings:write']);
  reader = await seedKey(['settings:read']);
});

afterAll(async () => {
  await app.close().catch(() => undefined);
  await closeDatabase().catch(() => undefined);
  await database.stop();
});

describe('provisioning (§8.1, AC-F05-01)', () => {
  it('creates exactly one settings row with the defaults and the default locale, once', async () => {
    expect(await get().then((r) => r.status)).toBe(404);
    const first = await provisionedAt();
    expect(first).toEqual({ created: true, defaultCountry: 'DE' });
    expect(await provisionedAt()).toEqual({ created: false, defaultCountry: 'DE' });
    expect(defaultLocales.created).toEqual(['en']);

    const rows = await inEnvironment(() => db.select().from(schema.storeSettings));
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      store_name: 'Example Shop',
      timezone: 'Europe/Warsaw',
      default_country: 'DE',
      number_formats: schema.DEFAULT_NUMBER_FORMATS,
      catalog_settings: { omnibus_mode: 'eu' },
      version: 1,
    });
  });
});

describe('store_settings.get', () => {
  it('returns the settings over the API', async () => {
    const { status, body } = await get();
    expect(status).toBe(200);
    expect(body).toMatchObject({
      store_name: 'Example Shop',
      timezone: 'Europe/Warsaw',
      default_country: 'DE',
      weight_unit: 'kg',
      vat_id_validation_status: 'unvalidated',
      storefront_api_enabled: true,
      data_retention: { abandoned_checkout_days: 90, tracked_event_days: 395 },
      address_settings: { validation_mode: 'warn' },
      version: 1,
    });
    expect(body['environment_id']).toBe(encodePublicId('env', env.id));
    expect(body).not.toHaveProperty('private_metadata');
  });

  it('returns the same settings as the MCP tool store_settings_get (M0 exit criterion)', async () => {
    const client = new Client({ name: 'settings-test', version: '1.0.0' });
    await client.connect(
      new StreamableHTTPClientTransport(new URL(`http://127.0.0.1:${port}/mcp?toolsets=settings`), {
        requestInit: { headers: { authorization: `Bearer ${reader}` } },
      }),
    );
    try {
      const tools = (await client.listTools()).tools.map((tool) => tool.name);
      // A key that cannot write is not offered the update tool.
      expect(tools).toEqual(
        expect.arrayContaining(['store_settings_get', 'store_settings_preview_number']),
      );
      expect(tools).not.toContain('store_settings_update');
      const result = (await client.callTool({ name: 'store_settings_get', arguments: {} })) as {
        content: { text: string }[];
      };
      const viaMcp = JSON.parse(result.content[0]?.text ?? '{}') as Json;
      expect(viaMcp).toEqual((await get()).body);
    } finally {
      await client.close();
    }
  });

  it('needs settings:read, and settings:write to change anything', async () => {
    expect((await call(undefined, 'GET', '/store-settings')).status).toBe(401);
    expect((await call(reader, 'GET', '/store-settings')).status).toBe(200);
    const denied = await call(reader, 'PATCH', '/store-settings', { store_name: 'x' });
    expect(denied.status).toBe(403);
  });
});

describe('store_settings.update', () => {
  it('changes a subset, bumps the version and emits store_settings.updated with the changes', async () => {
    const before = (await get()).body['version'] as number;
    const result = await patch({
      expected_version: before,
      legal_name: 'Example Sp. z o.o.',
      vat_id: 'PL5250001009',
      company_identifiers: [{ type: 'regon', value: '012345678', country: 'PL' }],
      legal_address: {
        street_address_1: 'ul. Prosta 1',
        city: 'Warszawa',
        postal_code: '00-001',
        country: 'pl',
      },
      support_email: 'pomoc@example.pl',
      support_phone: '+48221234567',
      default_country: 'PL',
      weight_unit: 'g',
    });
    expect(result.status).toBe(200);
    expect(result.body).toMatchObject({
      legal_name: 'Example Sp. z o.o.',
      vat_id: 'PL5250001009',
      default_country: 'PL',
      weight_unit: 'g',
      legal_address: { country: 'PL' },
      version: before + 1,
    });

    const events = await inEnvironment(async () => {
      const found = await db.execute<{ type: string; data: Json; changes: Json }>(
        sql`select type, data, changes from domain_event where type = 'store_settings.updated' order by occurred_at desc limit 1`,
      );
      return found.rows;
    });
    expect(events).toHaveLength(1);
    expect(events[0]?.changes).toMatchObject({ legal_name: [null, 'Example Sp. z o.o.'] });
    expect(events[0]?.changes).toHaveProperty('weight_unit', ['kg', 'g']);
    expect(events[0]?.data).toMatchObject({
      legal_name: 'Example Sp. z o.o.',
      version: before + 1,
    });
  });

  it('rejects a stale expected_version and leaves a no-op update unversioned', async () => {
    const current = (await get()).body['version'] as number;
    const stale = await patch({ expected_version: current - 1, store_name: 'Other' });
    expect(stale.status).toBe(409);
    expect(errorOf(stale.body)?.code).toBe('CONFLICT');

    const same = await patch({ store_name: 'Example Shop' });
    expect(same.status).toBe(200);
    expect(same.body['version']).toBe(current);
  });

  it('validates identifiers: VAT ID format, time zone, country, duplicate identifiers', async () => {
    const vat = await patch({ vat_id: 'p1' });
    expect(vat.status).toBe(422);
    expect(errorOf(vat.body)).toMatchObject({ code: 'VAT_ID_FORMAT_INVALID', field: 'vat_id' });

    const zone = await patch({ timezone: 'Mars/Olympus' });
    expect(errorOf(zone.body)).toMatchObject({ code: 'INVALID', field: 'timezone' });

    const country = await patch({ default_country: 'ZZ' });
    expect(errorOf(country.body)).toMatchObject({
      code: 'INVALID_REFERENCE',
      field: 'default_country',
    });

    const duplicate = await patch({
      company_identifiers: [
        { type: 'nip', value: '5250001009', country: 'PL' },
        { type: 'nip', value: '5250001010', country: 'PL' },
      ],
    });
    expect(duplicate.status).toBe(422);
    const other = await patch({ company_identifiers: [{ type: 'other', value: '1' }] });
    expect(errorOf(other.body)).toMatchObject({ field: 'company_identifiers[0].label' });

    const capital = await patch({ share_capital_amount: '5000.00' });
    expect(errorOf(capital.body)).toMatchObject({ field: 'share_capital_currency' });
  });

  it('resets the VAT validation status when the VAT ID changes', async () => {
    await inEnvironment(() =>
      db.execute(sql`update store_settings set vat_id_validation_status = 'valid'`),
    );
    const unchanged = await patch({ vat_id: 'PL5250001009' });
    expect(unchanged.body['vat_id_validation_status']).toBe('valid');
    const changed = await patch({ vat_id: 'DE123456789' });
    expect(changed.body).toMatchObject({
      vat_id: 'DE123456789',
      vat_id_validation_status: 'unvalidated',
    });
  });

  it('merges number formats by kind and rejects ones that repeat numbers (AC-F05-04)', async () => {
    const ok = await patch({
      number_formats: {
        order: {
          format: '{channel_code}-{yyyy}-{seq:6}',
          start: 1,
          reset: 'yearly',
          scope: 'channel',
        },
      },
    });
    expect(ok.status).toBe(200);
    const formats = ok.body['number_formats'] as Record<string, { format: string }>;
    expect(formats['order']?.format).toBe('{channel_code}-{yyyy}-{seq:6}');
    expect(formats['invoice']?.format).toBe('FV/{seq}/{mm}/{yyyy}');

    const repeating = await patch({
      number_formats: {
        invoice: { format: 'INV-{seq}', start: 1, reset: 'yearly', scope: 'environment' },
      },
    });
    expect(repeating.status).toBe(422);
    expect(errorOf(repeating.body)).toMatchObject({
      code: 'NUMBER_FORMAT_NOT_UNIQUE',
      field: 'number_formats.invoice.format',
    });

    const unknown = await patch({
      number_formats: {
        return: { format: 'R-{id}-{seq}', start: 1, reset: 'never', scope: 'environment' },
      },
    });
    expect(errorOf(unknown.body)).toMatchObject({
      code: 'NUMBER_FORMAT_INVALID',
      field: 'number_formats.return.format',
    });
  });

  it('lets a sequence start be raised but never lowered', async () => {
    const raised = await patch({
      number_formats: {
        draft_order: { format: 'D-{seq}', start: 500, reset: 'never', scope: 'environment' },
      },
    });
    expect(raised.status).toBe(200);
    const lowered = await patch({
      number_formats: {
        draft_order: { format: 'D-{seq}', start: 100, reset: 'never', scope: 'environment' },
      },
    });
    expect(lowered.status).toBe(422);
    expect(errorOf(lowered.body)).toMatchObject({
      code: 'NUMBER_SEQUENCE_DECREASE',
      field: 'number_formats.draft_order.start',
    });
  });

  it('keeps branding asset references as public ids and clears them with null', async () => {
    const asset = encodePublicId('ast', newId());
    const set = await patch({
      logo_asset_id: asset,
      brand_colors: { accent: '#FF5500' },
      email_font: 'georgia',
      social_links: { instagram: 'https://instagram.com/example' },
    });
    expect(set.body).toMatchObject({
      logo_asset_id: asset,
      brand_colors: { accent: '#FF5500', primary: '#111827' },
      email_font: 'georgia',
      social_links: { instagram: 'https://instagram.com/example' },
    });
    expect((await patch({ logo_asset_id: null })).body['logo_asset_id']).toBeNull();

    const bad = await patch({ logo_asset_id: 'not-an-asset' });
    expect(bad.status).toBe(422);
    const color = await patch({ brand_colors: { accent: 'red' } });
    expect(errorOf(color.body)).toMatchObject({
      code: 'INVALID_FORMAT',
      field: 'brand_colors.accent',
    });
  });

  it('merges legal links, drops null ones and accepts only https urls', async () => {
    const page = encodePublicId('pag', newId());
    const first = await patch({
      legal_links: {
        terms: { type: 'page', page_id: page },
        privacy: { type: 'url', url: 'https://example.pl/prywatnosc' },
      },
    });
    expect(first.body['legal_links']).toMatchObject({
      terms: { type: 'page', page_id: page },
      privacy: { type: 'url', url: 'https://example.pl/prywatnosc' },
    });
    const second = await patch({ legal_links: { terms: null } });
    const links = second.body['legal_links'] as Json;
    expect(links).not.toHaveProperty('terms');
    expect(links).toHaveProperty('privacy');
    const insecure = await patch({
      legal_links: { imprint: { type: 'url', url: 'http://example.pl/impressum' } },
    });
    expect(insecure.status).toBe(422);
  });

  it('keeps retention, catalog and address settings within their ranges and merges them', async () => {
    const ok = await patch({
      data_retention: { abandoned_checkout_days: 30, customer_inactivity_anonymize_days: 1095 },
      catalog_settings: { sku_required: true },
      address_settings: { validation_mode: 'enforce' },
    });
    expect(ok.body).toMatchObject({
      data_retention: {
        abandoned_checkout_days: 30,
        customer_inactivity_anonymize_days: 1095,
        tracked_event_days: 395,
      },
      catalog_settings: { sku_required: true, omnibus_mode: 'eu', digital_max_downloads: 5 },
      address_settings: { validation_mode: 'enforce', preserve_all_fields: false },
    });
    const low = await patch({ data_retention: { order_pii_anonymize_after_days: 365 } });
    expect(errorOf(low.body)).toMatchObject({
      code: 'OUT_OF_RANGE',
      field: 'data_retention.order_pii_anonymize_after_days',
    });
    const unknown = await patch({ catalog_settings: { sku_optional: true } });
    expect(unknown.status).toBe(422);
  });
});

describe('store_settings.preview_number (AC-F05-03)', () => {
  it('renders the next number in the store time zone, with the channel code', async () => {
    const channelId = encodePublicId('chn', newId());
    const handlers = storeSettingsHandlers({
      ...defaultDependencies(),
      channels: { codeOf: () => Promise.resolve('PL') },
    });
    const context = {
      environment: env,
      principal: { actor: { type: 'user', id: null } },
    } as unknown as OperationContext;
    const preview = (input: Parameters<typeof handlers.previewNumber>[0]) =>
      inEnvironment(() => handlers.previewNumber(input, context));

    // Set in the previous tests: `{channel_code}-{yyyy}-{seq:6}`, scope channel, reset yearly.
    expect(
      await preview({ kind: 'order', channel_id: channelId, at: '2026-12-02T10:00:00.000Z' }),
    ).toEqual({ example: 'PL-2026-000001', next_value: 1 });
    // 23:30 UTC on 31 December is already 2027 in Warsaw.
    expect(
      (await preview({ kind: 'order', channel_id: channelId, at: '2026-12-31T23:30:00.000Z' }))
        .example,
    ).toBe('PL-2027-000001');
    expect(
      (
        await preview({
          kind: 'invoice',
          format: 'FV/{seq}/{mm}/{yyyy}',
          at: '2026-12-02T10:00:00.000Z',
        })
      ).example,
    ).toBe('FV/1/12/2026');
    await expect(preview({ kind: 'order' })).rejects.toMatchObject({
      items: [{ code: 'REQUIRED', field: 'channel_id' }],
    });
    await expect(
      preview({ kind: 'order', format: 'X{seq}{seq}', channel_id: channelId }),
    ).rejects.toMatchObject({
      items: [{ code: 'NUMBER_FORMAT_INVALID' }],
    });
  });

  it('is served over the API and starts from the configured start value', async () => {
    const response = await call(reader, 'GET', '/store-settings/preview-number?kind=draft_order');
    expect(response.status).toBe(200);
    expect(response.body).toEqual({ example: 'D-500', next_value: 500 });
  });
});
