import { db, newId, runInScope, schema, sql } from '@commerce/db';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { generateToken } from '../src/api-keys/token.js';
import { DbEnvironmentLocales } from '../src/channels/db-ports.js';
import { handoffKey, signHandoff, verifyHandoff } from '../src/hosted-checkout/handoff.js';
import {
  contrastProblems,
  contrastRatio,
  resolveColors,
  type ColorKey,
} from '../src/hosted-checkout/theme.js';
import { provisionStoreSettings } from '../src/store-settings/provisioning.js';
import {
  errorOf,
  startCatalogApp,
  uniqueName,
  type ApiResult,
  type CatalogApp,
  type Json,
} from './support/catalog-app.js';

/**
 * F30.1, F30.2, F30.4 (server side): hosted checkout settings with the §8.8 contrast rules,
 * readiness and enable/disable with the managed publishable key, and the handoff from a
 * storefront checkout to the page (§8.2, §8.3: signed, single use, managed key only).
 */

let app: CatalogApp;
let admin: string;
let pk: string;
let ba: { uuid: string; id: string };
let productType: string;
let sequence = 0;
let translatedLocale = '';

// eslint-disable-next-line @typescript-eslint/no-unnecessary-type-parameters -- the caller names the body shape
const ok = <T = Json>(result: ApiResult, status = 200): T => {
  expect(result.status, JSON.stringify(result.body)).toBe(status);
  return result.body as T;
};
const get = (url: string) => app.call(admin, 'GET', url);
const post = (url: string, body: Json = {}) => app.call(admin, 'POST', url, body);
const patch = (url: string, body: Json) => app.call(admin, 'PATCH', url, body);
const store = (token: string, method: 'GET' | 'POST', url: string, body?: Json) =>
  app.call(token, method, url, body, 'storefront');

let ip = 10;
/** A Storefront call with a shopper's session (`X-Customer-Token`). */
async function shopperCall(
  key: string,
  method: 'GET' | 'POST',
  url: string,
  body: Json | undefined,
  customerToken: string | null,
): Promise<ApiResult> {
  const response = await app.app.inject({
    method,
    url: `/storefront/api${url}`,
    remoteAddress: `198.51.100.${String((ip += 1) % 250)}`,
    headers: {
      host: '127.0.0.1',
      authorization: `Bearer ${key}`,
      ...(customerToken === null ? {} : { 'x-customer-token': customerToken }),
    },
    ...(body === undefined ? {} : { payload: body }),
  });
  return { status: response.statusCode, body: response.json<Json>() };
}

/** A confirmed shopper account and its session token (F14 register + confirm). */
async function shopper(): Promise<{ id: string; token: string }> {
  const email = `hco.${String(Date.now())}.${String(ip)}@example.com`;
  const made = ok<{ customer: { id: string } }>(
    await shopperCall(
      pk,
      'POST',
      '/customer/register',
      { email, password: 'Plavi konj 2026!', channel: ba.id },
      null,
    ),
  );
  const [requested] = (await app.eventsOf('customer.confirmation_requested'))
    .map((row) => row.data as Json)
    .filter((data) => data['customer_id'] === made.customer.id);
  const confirmed = ok<{ tokens: { token: string } }>(
    await shopperCall(
      pk,
      'POST',
      '/customer/confirm-account',
      { token: requested?.['token'] },
      null,
    ),
  );
  return { id: made.customer.id, token: confirmed.tokens.token };
}

async function publishable(): Promise<string> {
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
  return generated.token;
}

beforeAll(async () => {
  app = await startCatalogApp({
    slug: 'hosted-checkout',
    products: {
      settings: {
        read: () =>
          Promise.resolve({
            skuRequired: false,
            trackInventoryDefault: false,
            weightUnit: 'kg',
            requireCategoryOnPublish: false,
            omnibusMode: 'off',
          }),
      },
    },
  });
  await app.inEnvironment(() =>
    provisionStoreSettings(
      { storeName: 'Olymp', timezone: 'Europe/Sarajevo', regionCode: 'eu-central' },
      new DbEnvironmentLocales(),
    ),
  );
  ba = await app.seedChannel('BA', 'BAM');
  await app.inEnvironment(() =>
    db
      .update(schema.channel)
      .set({ status: 'active', storefront_base_url: 'https://olymp.example.ba' })
      .where(sql`${schema.channel.id} = ${ba.uuid}`),
  );
  admin = await app.seedKey([
    'checkouts:read',
    'checkouts:configure',
    'channels:read',
    'channels:write',
    'settings:read',
    'settings:write',
    'payments:read',
    'payments:write',
    'shipping:read',
    'shipping:write',
    'api_keys:read',
    'api_keys:write',
    'products:read',
    'products:write',
    'products:publish',
    'product_types:read',
    'product_types:write',
  ]);
  pk = await publishable();
  productType = ok<{ id: string }>(
    await post('/product-type', { name: uniqueName('Shoes'), has_variants: true }),
    201,
  ).id;
}, 180_000);
afterAll(() => app.stop());

const ago = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString();

async function cart(token = pk): Promise<{ id: string }> {
  const made = ok<{ variants: { id: string }[] }>(
    await post('/product', {
      product_type: productType,
      name: uniqueName('Shoe'),
      status: 'active',
      channel_listings: [
        {
          channel: ba.id,
          is_published: true,
          published_at: ago(5),
          available_for_purchase_at: ago(1),
        },
      ],
      variants: [
        {
          sku: `HCO-${String((sequence += 1))}-${String(Date.now())}`,
          channel_listings: [{ channel: ba.id, price: '50.00' }],
        },
      ],
    }),
    201,
  );
  return ok<{ id: string }>(
    await store(token, 'POST', '/checkout', {
      channel: ba.id,
      lines: [{ variant_id: made.variants[0]?.id, quantity: 1 }],
    }),
    201,
  );
}

describe('theme (§8.8)', () => {
  it('computes WCAG ratios and inherits the store colors', () => {
    expect(contrastRatio('#FFFFFF', '#000000')).toBe(21);
    const { colors, warnings } = resolveColors({}, { primary: '#0B5FFF' });
    expect(colors.accent).toBe('#0B5FFF');
    expect(colors.accent_text).toBe('#FFFFFF');
    expect(warnings).toEqual([]);
    // An inherited pair that fails falls back to the neutral pair, with a warning.
    const weak = resolveColors({}, { primary: '#FFFF00', button_text: '#FFFFFF' });
    expect(weak.warnings.map((w) => w.detail)).toContain('accent_text/accent');
  });

  it('gives the header the surface color, or a readable text on its own color (AC-F30-23)', () => {
    const plain = resolveColors({}, {}).colors;
    expect([plain.header, plain.header_text]).toEqual([plain.surface, plain.text]);
    expect(resolveColors({ header: '#0D0E10' }, {}).colors.header_text).toBe('#FFFFFF');
    const pairs = (own: Parameters<typeof resolveColors>[0]) =>
      contrastProblems(resolveColors(own, {}).colors, new Set(Object.keys(own) as ColorKey[])).map(
        (problem) => problem.pair,
      );
    expect(pairs({ background: '#E9E9E6', accent: '#FBCC00', accent_text: '#111214' })).toEqual([]);
    expect(pairs({ header: '#0D0E10', header_text: '#333333' })).toEqual(['header_text/header']);
  });
});

describe('settings (F30.1)', () => {
  it('creates defaults lazily and checks contrast on save', async () => {
    const settings = ok<Json & { channels: Json[] }>(await get('/hosted-checkout/settings'));
    expect(settings).toMatchObject({
      status: 'disabled',
      font: 'system_sans',
      corner_style: 'rounded',
      order_page_ttl_days: 90,
      version: 1,
    });
    expect(settings.channels).toEqual([
      expect.objectContaining({
        channel_id: ba.id,
        enabled: true,
        confirmation_mode: 'hosted_page',
      }),
    ]);

    const weak = await patch('/hosted-checkout/settings', {
      colors: { accent: '#FFFF00', accent_text: '#FFFFFF' },
    });
    expect(errorOf(weak)).toMatchObject({ code: 'CONTRAST_TOO_LOW' });

    const saved = ok(
      await patch('/hosted-checkout/settings', {
        expected_version: 1,
        colors: { accent: '#0B5FFF' },
        notice: 'Orders before 2 pm ship today',
      }),
    );
    expect(saved).toMatchObject({ version: 2, theme: { colors: { accent: '#0B5FFF' } } });
    const stale = await patch('/hosted-checkout/settings', { expected_version: 1, font: 'lora' });
    expect(errorOf(stale)).toMatchObject({ code: 'CONFLICT' });
    expect((await app.eventsOf('hosted_checkout.settings_updated')).length).toBe(1);
  });

  it('translates the notice per enabled locale (§5.2)', async () => {
    const [locale] = await app.inEnvironment(() =>
      db
        .select({ locale: schema.environmentLocale.locale })
        .from(schema.environmentLocale)
        .where(sql`${schema.environmentLocale.is_active}`)
        .limit(1),
    );
    const code = locale?.locale as string;
    const put = (target: string, notice: string | null) =>
      app.call(admin, 'PUT', `/hosted-checkout/settings/translations/${target}`, { notice });
    expect(errorOf(await put('xx-ZZ', 'Nope'))).toMatchObject({ code: 'LOCALE_NOT_ENABLED' });
    expect(ok(await put(code, 'Narudžbe do 14 h šaljemo danas'))).toMatchObject({
      locale: code,
      notice: 'Narudžbe do 14 h šaljemo danas',
    });
    const settings = ok<{ translations: Json[] }>(await get('/hosted-checkout/settings'));
    expect(settings.translations).toEqual([
      { locale: code, notice: 'Narudžbe do 14 h šaljemo danas' },
    ]);
    const events = await app.eventsOf('hosted_checkout.settings_updated');
    expect(events.at(-1)?.data).toMatchObject({ changed_fields: ['notice'] });
    // Removing it and putting it back leaves one row.
    ok(await put(code, null));
    expect(
      ok<{ translations: Json[] }>(await get('/hosted-checkout/settings')).translations,
    ).toEqual([]);
    ok(await put(code, 'Narudžbe do 14 h šaljemo danas'));
    translatedLocale = code;
  });

  it('updates a channel and keeps the success URL on an allowed origin', async () => {
    const bad = await post(`/hosted-checkout/channels/${ba.id}`, {
      confirmation_mode: 'redirect',
      success_url_template: 'https://evil.example.com/thanks/{order_token}',
    });
    expect(errorOf(bad)).toMatchObject({ code: 'RETURN_URL_NOT_ALLOWED' });
    const good = ok(
      await post(`/hosted-checkout/channels/${ba.id}`, {
        cart_url: 'https://olymp.example.ba/korpa',
        allowed_return_origins: ['https://m.olymp.example.ba'],
      }),
    );
    expect(good).toMatchObject({
      cart_url: 'https://olymp.example.ba/korpa',
      allowed_return_origins: ['https://m.olymp.example.ba'],
      version: 2,
    });
  });
});

describe('readiness and enable (F30.2)', () => {
  it('refuses to enable until the blocking checks pass', async () => {
    const report = ok<{ ready: boolean; checks: { key: string; passed: boolean }[] }>(
      await get('/hosted-checkout/readiness'),
    );
    expect(report.ready).toBe(false);
    const failed = report.checks.filter((c) => !c.passed).map((c) => c.key);
    expect(failed).toEqual(expect.arrayContaining(['store_legal_name', 'payment', 'delivery']));
    const refused = await post('/hosted-checkout/enable');
    expect(errorOf(refused)).toMatchObject({ code: 'HOSTED_CHECKOUT_NOT_READY' });
  });

  it('enables with a managed publishable key once ready', async () => {
    ok(
      await patch('/store-settings', {
        legal_name: 'Olymp Sport d.o.o.',
        legal_links: {
          terms: { type: 'url', url: 'https://olymp.example.ba/uslovi' },
          privacy: { type: 'url', url: 'https://olymp.example.ba/privatnost' },
        },
      }),
    );
    const gateway = ok<{ id: string }>(
      await post('/payment-gateway', {
        name: uniqueName('COD'),
        kind: 'manual',
        manual_settings: { method_type: 'cash_on_delivery' },
      }),
      201,
    );
    ok(
      await post('/channel-payment-method', {
        channel_id: ba.id,
        gateway_id: gateway.id,
        method_type: 'cash_on_delivery',
        display_name: 'Pouzećem',
      }),
      201,
    );
    const zone = ok<{ id: string }>(
      await post('/shipping-zone', {
        name: uniqueName('BiH'),
        countries: [{ country: 'BA' }],
        channel_ids: [ba.id],
      }),
      201,
    );
    ok(
      await post('/shipping-method', {
        shipping_zone_id: zone.id,
        name: uniqueName('Courier'),
        rate_type: 'flat',
        channel_listings: [{ channel_id: ba.id, price: '10.00' }],
      }),
      201,
    );

    const enabled = ok(await post('/hosted-checkout/enable'));
    expect(enabled).toMatchObject({
      status: 'enabled',
      publishable_key_id: expect.stringMatching(/^key_/) as string,
    });
    // The managed key is a publishable key whose token the hosted page is configured with.
    const key = ok<{ kind: string; token: string | null }>(
      await get(`/api-key/${String(enabled['publishable_key_id'])}`),
    );
    expect(key).toMatchObject({
      kind: 'publishable',
      token: expect.stringMatching(/^pk_/) as string,
    });
    expect((await app.eventsOf('hosted_checkout.enabled')).length).toBe(1);
    const settings = await app.inEnvironment(() =>
      db.select().from(schema.hostedCheckoutSettings).limit(1),
    );
    expect(settings[0]?.publishable_key_id).not.toBeNull();
  });
});

describe('handoff (F30.4)', () => {
  async function managedKey(): Promise<string> {
    const [row] = await app.inEnvironment(() =>
      db.select().from(schema.hostedCheckoutSettings).limit(1),
    );
    const [key] = await runInScope({ kind: 'organization', organizationId: app.orgId }, () =>
      db
        .select({ token: schema.apiKey.publishable_token })
        .from(schema.apiKey)
        .where(sql`${schema.apiKey.id} = ${row?.publishable_key_id ?? null}`),
    );
    return key?.token as string;
  }

  it('creates a handoff URL and redeems it once with the managed key', async () => {
    const checkout = await cart();
    const created = ok<{ url: string; expires_at: string }>(
      await store(pk, 'POST', '/hosted-checkout/url', {
        checkout_id: checkout.id,
        return_to: 'https://olymp.example.ba/korpa',
        visitor_id: 'vis_1',
      }),
    );
    expect(created.url).toMatch(new RegExp(`/env_[A-Za-z0-9]+/c/${checkout.id}#h=hco1\\.`));
    const token = created.url.split('#h=')[1] as string;

    // Only the managed key redeems (C-26 b).
    expect(errorOf(await store(pk, 'POST', '/hosted-checkout/handoff', { token }))).toMatchObject({
      code: 'HOSTED_CHECKOUT_KEY_REQUIRED',
    });
    const managed = await managedKey();
    const redeemed = ok(await store(managed, 'POST', '/hosted-checkout/handoff', { token }));
    expect(redeemed).toMatchObject({
      checkout_id: checkout.id,
      customer_token: null,
      context: { visitor_id: 'vis_1', return_to: 'https://olymp.example.ba/korpa' },
    });
    expect(
      errorOf(await store(managed, 'POST', '/hosted-checkout/handoff', { token })),
    ).toMatchObject({ code: 'HANDOFF_ALREADY_USED' });

    const config = ok(await store(managed, 'GET', `/hosted-checkout/config?channel=${ba.id}`));
    expect(config).toMatchObject({
      channel: 'ba',
      cart_url: 'https://olymp.example.ba/korpa',
      store_url: 'https://olymp.example.ba',
      notice: 'Orders before 2 pm ship today',
    });
    const translated = ok(
      await store(
        managed,
        'GET',
        `/hosted-checkout/config?channel=${ba.id}&locale=${translatedLocale}`,
      ),
    );
    expect(translated).toMatchObject({ notice: 'Narudžbe do 14 h šaljemo danas' });
  });

  it('exchanges a customer token for the customer who owns the checkout (C-26 d)', async () => {
    const owner = await shopper();
    const made = await cart();
    // The shopper's own cart: attached by the session (F15 customer_attach).
    ok(await shopperCall(pk, 'POST', `/checkout/${made.id}/customer`, {}, owner.token));
    const created = ok<{ url: string }>(
      await shopperCall(pk, 'POST', '/hosted-checkout/url', { checkout_id: made.id }, owner.token),
    );
    const token = created.url.split('#h=')[1] as string;
    const managed = await managedKey();
    const redeemed = ok<{ customer_token: string | null }>(
      await store(managed, 'POST', '/hosted-checkout/handoff', { token }),
    );
    expect(redeemed.customer_token).toEqual(expect.any(String));
    expect(redeemed.customer_token).not.toBe(owner.token);
    // The exchanged session reads the cart as its owner; without it the cart is not readable.
    const read = ok<{ customer: { id: string } | null }>(
      await shopperCall(managed, 'GET', `/checkout/${made.id}`, undefined, redeemed.customer_token),
    );
    expect(read.customer?.id).toBe(owner.id);
    const signedIn = (await app.eventsOf('customer.signed_in'))
      .map((row) => row.data as Json)
      .filter((data) => data['customer_id'] === owner.id && data['method'] === 'token_exchange');
    expect(signedIn).toHaveLength(1);
  });

  it('refuses foreign return URLs, empty carts, tampered and expired tokens', async () => {
    const checkout = await cart();
    expect(
      errorOf(
        await store(pk, 'POST', '/hosted-checkout/url', {
          checkout_id: checkout.id,
          return_to: 'https://evil.example.com/',
        }),
      ),
    ).toMatchObject({ code: 'RETURN_URL_NOT_ALLOWED' });
    const empty = ok<{ id: string }>(await store(pk, 'POST', '/checkout', { channel: ba.id }), 201);
    expect(
      errorOf(await store(pk, 'POST', '/hosted-checkout/url', { checkout_id: empty.id })),
    ).toMatchObject({ code: 'CHECKOUT_EMPTY' });

    const managed = await managedKey();
    const created = ok<{ url: string }>(
      await store(pk, 'POST', '/hosted-checkout/url', { checkout_id: checkout.id }),
    );
    const token = created.url.split('#h=')[1] as string;
    // One signature character changed for another, never the same one (a fixed `xx` suffix
    // equals the token when it already ends that way); not the last, whose low bits may be unused.
    const at = token.length - 6;
    const tampered = `${token.slice(0, at)}${token[at] === 'A' ? 'B' : 'A'}${token.slice(at + 1)}`;
    expect(
      errorOf(await store(managed, 'POST', '/hosted-checkout/handoff', { token: tampered })),
    ).toMatchObject({ code: 'INVALID_TOKEN' });

    const key = handoffKey('test-secret-key-that-is-long-enough-x', app.env.id);
    const claims = {
      v: 1 as const,
      env: app.env.id,
      ch: ba.uuid,
      c: checkout.id,
      cu: null,
      vid: null,
      sid: null,
      cn: null,
      rt: null,
      lc: null,
      jti: 'j1',
      iat: 0,
      exp: 1,
    };
    expect(() => verifyHandoff(key, signHandoff(key, claims), new Date())).toThrow();
  });

  it('gives support staff a link to an existing checkout (url_create_admin)', async () => {
    const checkout = await cart();
    const staff = await app.seedKey(['checkouts:read', 'checkouts:recover']);
    const made = ok<{ url: string }>(
      await app.call(staff, 'POST', '/hosted-checkout/support-url', { checkout_id: checkout.id }),
    );
    expect(made.url).toMatch(new RegExp(`/c/${checkout.id}#h=hco1\\.`));
    const redeemed = ok(
      await store(await managedKey(), 'POST', '/hosted-checkout/handoff', {
        token: made.url.split('#h=')[1],
      }),
    );
    expect(redeemed).toMatchObject({ checkout_id: checkout.id, customer_token: null });
    const reader = await app.seedKey(['checkouts:read']);
    expect(
      (await app.call(reader, 'POST', '/hosted-checkout/support-url', { checkout_id: checkout.id }))
        .status,
    ).toBe(403);
  });

  it('answers HOSTED_CHECKOUT_DISABLED once disabled', async () => {
    const checkout = await cart();
    ok(await post('/hosted-checkout/disable', { reason: 'test' }));
    expect(
      errorOf(await store(pk, 'POST', '/hosted-checkout/url', { checkout_id: checkout.id })),
    ).toMatchObject({ code: 'HOSTED_CHECKOUT_DISABLED' });
    expect((await app.eventsOf('hosted_checkout.disabled')).length).toBe(1);
  });
});

describe('permalink builder (F30.9)', () => {
  async function variant(published: boolean): Promise<{ id: string; sku: string }> {
    const sku = `HCP-${String((sequence += 1))}-${String(Date.now())}`;
    const made = ok<{ variants: { id: string }[] }>(
      await post('/product', {
        product_type: productType,
        name: uniqueName('Tie'),
        status: 'active',
        channel_listings: [
          {
            channel: ba.id,
            is_published: published,
            ...(published ? { published_at: ago(5), available_for_purchase_at: ago(1) } : {}),
          },
        ],
        variants: [{ sku, channel_listings: [{ channel: ba.id, price: '20.00' }] }],
      }),
      201,
    );
    return { id: made.variants[0]?.id as string, sku };
  }
  const build = (body: Json) => post('/hosted-checkout/permalink', body);

  it('resolves SKUs to variant ids and warns about the rest (US-F30-40)', async () => {
    const tie = await variant(true);
    const hidden = await variant(false);
    const body = {
      channel_id: ba.id,
      items: [
        { sku: tie.sku, quantity: 2 },
        { sku: 'NO-SUCH-SKU', quantity: 1 },
        { variant_id: hidden.id, quantity: 1 },
      ],
      code: 'WELCOME10',
    };
    expect(errorOf(await build(body))).toMatchObject({ code: 'PERMALINKS_DISABLED' });
    ok(await patch('/hosted-checkout/settings', { cart_permalinks_enabled: true }));

    const built = ok<{ url: string; html_snippet: string; warnings: Json[] }>(await build(body));
    expect(built.url).toMatch(
      new RegExp(`/env_\\w+/cart/ba\\?items=${tie.id}:2,${hidden.id}:1&code=WELCOME10$`),
    );
    expect(built.html_snippet).toContain('class="buy-button">Buy now</a>');
    expect(built.html_snippet).toContain('&amp;code=WELCOME10');
    expect(built.warnings).toEqual([
      { code: 'VARIANT_NOT_FOUND', ref: 'NO-SUCH-SKU' },
      { code: 'VARIANT_NOT_PURCHASABLE', ref: hidden.sku },
    ]);

    ok(await patch('/hosted-checkout/settings', { permalink_max_lines: 1 }));
    expect(errorOf(await build(body))).toMatchObject({ code: 'TOO_MANY_LINES', field: 'items' });
  });
});
