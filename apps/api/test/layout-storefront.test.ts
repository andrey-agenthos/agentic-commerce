import { readFileSync } from 'node:fs';
import { decodePublicId } from '@commerce/contracts';
import { db, newId, runInScope, schema, sql } from '@commerce/db';
import { layoutTargetTag } from '@commerce/layouts';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { generateToken } from '../src/api-keys/token.js';
import { DerivedPreviewKeys, signPreviewToken } from '../src/layouts/preview.js';
import {
  errorOf,
  startCatalogApp,
  uniqueName,
  type ApiResult,
  type CatalogApp,
  type Json,
} from './support/catalog-app.js';

// F27.6 Storefront read `storefront_layout.resolve`: AC-F27-10 (Storefront part), AC-F27-11,
// AC-F27-12, the read side of AC-F27-13, BR-F27-30–34 and the cache headers of F04 §8.16.

let app: CatalogApp;
let pl: { uuid: string; id: string };
let de: { uuid: string; id: string };
let developer: string;
let admin: string;
let writer: string;
let pk: string;

type Section = { id: string; type: string; fields: Json };
type Layout = {
  id: string;
  version: number;
  draft_document: { format: 1; zones: Record<string, Section[]> };
};
type Ref = {
  type: string;
  id: string;
  slug: string | null;
  available: boolean;
  product?: { id: string; name: string };
};
type ResolvedSection = {
  id: string;
  type: string;
  layout: string | null;
  areas: { desktop: string[] } | null;
  fields: Json;
  slots: Record<string, { id: string; type: string; fields: Json; available: boolean }>;
};
type Resolved = {
  layout_id: string;
  revision: number | 'draft';
  resolved_from: {
    target: { type: string; id: string | null; key: string | null };
    channel_id: string | null;
  };
  template: string;
  locale: string;
  zones: Record<string, ResolvedSection[]>;
};
type Read = {
  status: number;
  body: Json;
  layout: Resolved | null;
  headers: Record<string, string>;
};

const BASE = [
  'products:read',
  'products:write',
  'products:publish',
  'product_types:read',
  'product_types:write',
];

const definitions = (): Json =>
  JSON.parse(
    readFileSync(
      new URL('../../../packages/layouts/fixtures/shop.definitions.json', import.meta.url),
      'utf8',
    ),
  ) as Json;

/**
 * The promo strip hides when empty here: the notices zone's strip has only fields, so it lost no
 * blocks and is still returned (BR-F27-31).
 */
function withFieldsOnlyHiding(defs: Json): Json {
  const sections = defs['sections'] as Record<string, Json>;
  (sections['promo_strip'] as Json)['hide_when_empty'] = true;
  return defs;
}

// eslint-disable-next-line @typescript-eslint/no-unnecessary-type-parameters -- the caller names the body shape
function ok<T>(result: ApiResult, status = 200): T {
  if (result.status !== status) {
    throw new Error(
      `Expected ${String(status)}, got ${String(result.status)}: ${JSON.stringify(result.body)}`,
    );
  }
  return result.body as T;
}
const op = (id: string, verb: string, body: Json = {}) =>
  app.call(admin, 'POST', `/storefront-layout/${id}/${verb}`, body);

async function read(params: Record<string, string>, token = pk): Promise<Read> {
  const query = new URLSearchParams({ client: 'web', ...params }).toString();
  const response = await app.app.inject({
    method: 'GET',
    url: `/storefront/api/layout?${query}`,
    remoteAddress: '203.0.113.9',
    headers: { host: '127.0.0.1', authorization: `Bearer ${token}` },
  });
  const body = response.json<Json>();
  const headers = Object.fromEntries(
    Object.entries(response.headers).map(([key, value]) => [key, String(value)]),
  );
  return {
    status: response.statusCode,
    body,
    layout: (body['layout'] as Resolved | null | undefined) ?? null,
    headers,
  };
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

async function productType(name: string): Promise<{ id: string; slug: string }> {
  return ok(await app.call(writer, 'POST', '/product-type', { name, has_variants: true }), 201);
}

/** An active product listed (published, priced) in the given channels. */
async function product(type: string, channels: string[]): Promise<string> {
  const listing = (channel: string) => ({
    channel,
    is_published: true,
    published_at: new Date(Date.now() - 300_000).toISOString(),
    available_for_purchase_at: new Date(Date.now() - 60_000).toISOString(),
  });
  const made = ok<{ id: string }>(
    await app.call(writer, 'POST', '/product', {
      product_type: type,
      name: uniqueName('Item'),
      status: 'active',
      channel_listings: channels.map(listing),
      variants: [
        {
          sku: uniqueName('SKU').replace(' ', '-'),
          channel_listings: channels.map((channel) => ({ channel, price: '10.00' })),
        },
      ],
    }),
    201,
  );
  return made.id;
}

async function createLayout(body: Json): Promise<Layout> {
  return ok<Layout>(
    await app.call(admin, 'POST', '/storefront-layout', { client_key: 'web', ...body }),
    201,
  );
}
async function publish(id: string): Promise<Layout> {
  return ok<{ layout: Layout }>(await op(id, 'publish')).layout;
}
const zone = (layout: Layout, key: string) => layout.draft_document.zones[key] ?? [];

let suit: { id: string; slug: string };
let shirt: { id: string; slug: string };
let x: string;
let z: string;
let deOnly: string;
let q: string;
let home: Layout;
let hero: string;

beforeAll(async () => {
  app = await startCatalogApp({
    slug: 'layout-storefront',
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
  pl = await app.seedChannel('PL', 'PLN');
  de = await app.seedChannel('DE', 'EUR');
  await app.inEnvironment(async () => {
    await db
      .update(schema.channel)
      .set({ status: 'active' })
      .where(sql`${schema.channel.id} in (${pl.uuid}, ${de.uuid})`);
    await db.execute(sql`update environment_locale set is_default = true where locale = 'en'`);
    await db.execute(sql`insert into environment_locale (locale, sort_order) values ('pl', 1)`);
    for (const [channel, locale] of [
      [pl.uuid, 'en'],
      [pl.uuid, 'pl'],
      [de.uuid, 'en'],
    ] as const) {
      await db
        .insert(schema.channelLocale)
        .values({ environment_id: app.env.id, channel_id: channel, locale })
        .onConflictDoNothing();
    }
  });
  developer = await app.seedKey(['layout_definitions:read', 'layout_definitions:write']);
  admin = await app.seedKey([
    'layouts:read',
    'layouts:write',
    'layouts:structure',
    'layouts:publish',
    'translations:write',
  ]);
  writer = await app.seedKey(BASE);
  pk = await publishable();
  ok(await app.call(developer, 'POST', '/storefront-client', { key: 'web', name: 'Web' }), 201);
  ok(
    await app.call(developer, 'POST', '/storefront-client', {
      key: 'app',
      name: 'App',
      channel_ids: [pl.id],
    }),
    201,
  );
  for (const key of ['web', 'app']) {
    ok(
      await app.call(developer, 'POST', '/layout-definition/push', {
        client_key: key,
        definitions: withFieldsOnlyHiding(definitions()),
        sdk_name: '@commerce/storefront-sdk',
        sdk_version: '1.0.0',
      }),
    );
  }
  suit = await productType(uniqueName('Suit'));
  shirt = await productType(uniqueName('Shirt'));
  x = await product(suit.id, [pl.id, de.id]);
  z = await product(shirt.id, [pl.id, de.id]);
  q = await product(shirt.id, [pl.id, de.id]);
  deOnly = await product(suit.id, [de.id]);
}, 120_000);

afterAll(async () => {
  await app.stop();
});

describe('resolution and empty answers (BR-F27-30, BR-F27-41)', () => {
  it('answers null when nothing is published, with the candidate tags', async () => {
    const none = await read({ target_type: 'home', channel: 'pl' });
    expect(none.status).toBe(200);
    expect(none.body).toEqual({ layout: null });
    expect(none.headers['surrogate-key']?.split(' ')).toEqual(
      expect.arrayContaining([
        layoutTargetTag('web', { type: 'home', id: null, key: null }, pl.id),
        layoutTargetTag('web', { type: 'home', id: null, key: null }, null),
      ]),
    );
  });

  it('refuses unknown clients, channels the client does not serve and invisible targets', async () => {
    const unknown = await read({ client: 'nope', target_type: 'home', channel: 'pl' });
    expect(unknown.status).toBe(404);
    expect(errorOf(unknown)?.code).toBe('STOREFRONT_CLIENT_UNKNOWN');
    const notServed = await read({ client: 'app', target_type: 'home', channel: 'de' });
    expect(errorOf(notServed)?.code).toBe('CHANNEL_NOT_SERVED');
    const hidden = await read({ target_type: 'product', target_id: deOnly, channel: 'pl' });
    expect(hidden.status).toBe(404);
    expect(errorOf(hidden)).toMatchObject({ code: 'NOT_FOUND', field: 'target_id' });
    const custom = await read({ target_type: 'custom', channel: 'pl' });
    expect(errorOf(custom)).toMatchObject({ code: 'REQUIRED', field: 'target_key' });
  });
});

describe('home: reference filtering and hide_when_empty (AC-F27-12)', () => {
  it('omits the block of a product not visible in the channel, and the emptied section', async () => {
    home = await createLayout({ template_key: 'home', target: { type: 'home' } });
    hero = (zone(home, 'top')[0] as Section).id;
    ok(await op(home.id, 'set-section-layout', { node_id: hero, layout: '3x2' }));
    ok(
      await op(home.id, 'set-slot-block', {
        section_node_id: hero,
        slot: 'a',
        type: 'product_card',
        fields: { product: { product_id: deOnly } },
      }),
    );
    ok(await op(home.id, 'set-fields', { node_id: hero, fields: { heading: 'Winter sale' } }));
    ok(
      await op(home.id, 'translate', {
        locale: 'pl',
        values: { [hero]: { heading: 'Zimowa wyprzedaż' } },
        status: 'published',
      }),
    );
    home = await publish(home.id);

    const inPl = await read({ target_type: 'home', channel: 'pl' });
    expect(inPl.layout).toMatchObject({
      layout_id: home.id,
      revision: 1,
      template: 'home',
      resolved_from: { target: { type: 'home', id: null, key: null }, channel_id: null },
    });
    expect(inPl.layout?.zones['top']).toEqual([]);
    // The fixed zone is never returned; the content_only zone is.
    expect(Object.keys(inPl.layout?.zones ?? {}).sort()).toEqual(['body', 'notices', 'top']);
    // A hide_when_empty section without blocks (only fields) lost nothing and stays.
    expect(inPl.layout?.zones['notices']?.[0]?.fields['message']).toBe('Welcome');

    const inDe = await read({ target_type: 'home', channel: 'de' });
    const deHero = inDe.layout?.zones['top']?.[0];
    expect(deHero).toMatchObject({ id: hero, type: 'hero', layout: '3x2', variant: null });
    expect(deHero?.areas?.desktop).toEqual(['a b c', 'd e f']);
    expect(deHero?.slots['a']).toMatchObject({
      type: 'product_card',
      available: true,
      fields: { product: { type: 'product', id: deOnly, available: true } },
    });
  });

  it('keeps the section when another block stays visible (AC-F27-09: next read is new)', async () => {
    ok(
      await op(home.id, 'set-slot-block', {
        section_node_id: hero,
        slot: 'b',
        type: 'product_card',
        fields: { product: { product_id: q } },
      }),
    );
    home = await publish(home.id);
    const inPl = await read({ target_type: 'home', channel: 'pl', expand: 'products' });
    const section = inPl.layout?.zones['top']?.[0];
    expect(inPl.layout?.revision).toBe(2);
    expect(Object.keys(section?.slots ?? {})).toEqual(['b']);
    const ref = section?.slots['b']?.fields['product'] as Ref;
    expect(ref).toMatchObject({ id: q, available: true });
    expect(ref.slug).toEqual(expect.any(String));
    expect(ref.product?.id).toBe(q);
    const plain = await read({ target_type: 'home', channel: 'pl' });
    expect((plain.layout?.zones['top']?.[0]?.slots['b']?.fields['product'] as Ref).product).toBe(
      undefined,
    );
  });

  it('carries the cache tags of the layout, its references and its candidates (BR-F27-34)', async () => {
    const inPl = await read({ target_type: 'home', channel: 'pl' });
    // Shared-cacheable through the F04.15 gateway layer; the lifetime is capped at 60 s or less.
    expect(inPl.headers['cache-control']).toMatch(/^public, max-age=0, s-maxage=\d+,/);
    const tags = inPl.headers['surrogate-key']?.split(' ') ?? [];
    expect(tags).toEqual(
      expect.arrayContaining([
        home.id,
        q,
        // A hidden product is tagged too: publishing it must purge the page.
        deOnly,
        `chn:${pl.id}`,
        layoutTargetTag('web', { type: 'home', id: null, key: null }, pl.id),
        layoutTargetTag('web', { type: 'home', id: null, key: null }, null),
      ]),
    );
  });
});

describe('localization (AC-F27-13 read side, BR-F27-17)', () => {
  it('serves the translation of the locale and falls back to the default locale', async () => {
    const polish = await read({ target_type: 'home', channel: 'pl', locale: 'pl' });
    expect(polish.layout?.locale).toBe('pl');
    expect(polish.layout?.zones['top']?.[0]?.fields['heading']).toBe('Zimowa wyprzedaż');
    const english = await read({ target_type: 'home', channel: 'pl', locale: 'en' });
    expect(english.layout?.zones['top']?.[0]?.fields['heading']).toBe('Winter sale');
    // DE has no Polish: the channel's default locale.
    const de1 = await read({ target_type: 'home', channel: 'de', locale: 'pl' });
    expect(de1.layout?.locale).toBe('en');
    expect(de1.layout?.zones['top']?.[0]?.fields['heading']).toBe('Winter sale');
  });
});

describe('preview (AC-F27-10, BR-F27-33)', () => {
  it('returns the published revision without a token and the latest draft with one', async () => {
    ok(await op(home.id, 'set-fields', { node_id: hero, fields: { heading: 'Draft only' } }));
    const published = await read({ target_type: 'home', channel: 'pl' });
    expect(published.layout?.zones['top']?.[0]?.fields['heading']).toBe('Winter sale');

    const issued = ok<{ token: string }>(
      await op(home.id, 'preview-token', { channel_id: pl.id, ttl_s: 600 }),
    );
    const draft = await read({ target_type: 'home', channel: 'pl', preview_token: issued.token });
    expect(draft.status).toBe(200);
    expect(draft.layout?.revision).toBe('draft');
    expect(draft.layout?.zones['top']?.[0]?.fields['heading']).toBe('Draft only');
    expect(draft.headers['cache-control']).toBe('private, no-store');
    expect(draft.headers['surrogate-key']).toBeUndefined();

    const wrongChannel = await read({
      target_type: 'home',
      channel: 'de',
      preview_token: issued.token,
    });
    expect(errorOf(wrongChannel)).toMatchObject({
      code: 'INVALID_PREVIEW_TOKEN',
      details: { reason: 'channel' },
    });
  });

  it('refuses an expired token', async () => {
    const secret = await app.inEnvironment(() =>
      db.execute<{ preview_secret: string }>(
        sql`select preview_secret from storefront_layout where id = ${decodePublicId('lay', home.id) ?? ''}::uuid`,
      ),
    );
    const expired = signPreviewToken(
      {
        entityId: home.id,
        expiresAt: Math.floor(Date.now() / 1000) - 10,
        channelId: pl.id,
        locale: null,
      },
      new DerivedPreviewKeys().environmentKey(app.env.id),
      secret.rows[0]?.preview_secret ?? '',
    );
    const result = await read({ target_type: 'home', channel: 'pl', preview_token: expired });
    expect(result.status).toBe(403);
    expect(errorOf(result)).toMatchObject({
      code: 'INVALID_PREVIEW_TOKEN',
      details: { reason: 'expired' },
    });
  });
});

describe('product resolution order and product lists (AC-F27-11)', () => {
  let typeDefault: Layout;
  let override: Layout;

  it('resolves the entity override, then the product-type default, then nothing', async () => {
    typeDefault = await createLayout({
      template_key: 'product',
      target: { type: 'product', key: suit.slug },
    });
    const added = ok<{ node_id: string }>(
      await op(typeDefault.id, 'add-section', { zone: 'below_details', type: 'product_row' }),
    );
    ok(
      await op(typeDefault.id, 'set-fields', {
        node_id: added.node_id,
        fields: {
          heading: 'More suits',
          products: { source: 'manual', product_ids: [deOnly, q, x], limit: 2 },
        },
      }),
    );
    typeDefault = await publish(typeDefault.id);

    override = await createLayout({
      template_key: 'product',
      target: { type: 'product', id: x },
      channel_id: pl.id,
    });
    ok(await op(override.id, 'add-section', { zone: 'below_details', type: 'promo_strip' }));
    override = await publish(override.id);

    const xInPl = await read({ target_type: 'product', target_id: x, channel: 'pl' });
    expect(xInPl.layout).toMatchObject({
      layout_id: override.id,
      resolved_from: { target: { type: 'product', id: x, key: null }, channel_id: pl.id },
    });
    expect(xInPl.layout?.zones['below_details']?.[0]?.fields['message']).toBe('Free shipping');

    const xInDe = await read({ target_type: 'product', target_id: x, channel: 'de' });
    expect(xInDe.layout).toMatchObject({
      layout_id: typeDefault.id,
      resolved_from: { target: { type: 'product', id: null, key: suit.slug }, channel_id: null },
    });
    // The DE read fell back past the entity candidates: their tags purge it when one is published.
    expect(xInDe.headers['surrogate-key']?.split(' ')).toEqual(
      expect.arrayContaining([
        layoutTargetTag('web', { type: 'product', id: x, key: null }, de.id),
        layoutTargetTag('web', { type: 'product', id: x, key: null }, null),
        layoutTargetTag('web', { type: 'product', id: null, key: suit.slug }, de.id),
        layoutTargetTag('web', { type: 'product', id: null, key: suit.slug }, null),
      ]),
    );

    const other = await read({ target_type: 'product', target_id: z, channel: 'pl' });
    expect(other.status).toBe(200);
    expect(other.layout).toBeNull();
    expect(shirt.slug).not.toBe(suit.slug);
  });

  it('evaluates a manual product list for the channel, in order and limited', async () => {
    const xInDe = await read({
      target_type: 'product',
      target_id: x,
      channel: 'de',
      expand: 'products',
    });
    const list = xInDe.layout?.zones['below_details']?.[0]?.fields['products'] as {
      source: string;
      products: Ref[];
    };
    expect(list.source).toBe('manual');
    expect(list.products.map((ref) => ref.id)).toEqual([deOnly, q]);
    expect(list.products[0]?.product?.id).toBe(deOnly);

    const bySlug = await read({
      target_type: 'product',
      target_slug: (list.products[1] as Ref).slug ?? '',
      channel: 'de',
    });
    expect(bySlug.layout).toBeNull();
  });

  it('filters the list per channel: a product hidden in the channel is left out', async () => {
    // Override x in PL is channel-specific; the type default also serves a suit visible in PL.
    const suitInPl = await product(suit.id, [pl.id]);
    const read1 = await read({ target_type: 'product', target_id: suitInPl, channel: 'pl' });
    expect(read1.layout?.layout_id).toBe(typeDefault.id);
    const list = read1.layout?.zones['below_details']?.[0]?.fields['products'] as {
      products: Ref[];
    };
    expect(list.products.map((ref) => ref.id)).toEqual([q, x]);
  });
});

describe('pages (F21) as link targets and layout targets', () => {
  /** The fixture set plus a template for pages. */
  const withPages = (defs: Json): Json => {
    (defs['templates'] as Json)['page'] = {
      targets: ['page'],
      zones: [{ key: 'below', accepts: ['promo_strip', 'product_row'], max: 2 }],
    };
    return defs;
  };
  let type: { id: string; slug: string };
  let about: { id: string; slug: string; path: string };
  let hidden: { id: string; slug: string };

  beforeAll(async () => {
    await app.inEnvironment(() =>
      db
        .insert(schema.storeSettings)
        .values({
          environment_id: app.env.id,
          store_name: 'Shop',
          default_country: 'PL',
          timezone: 'Europe/Warsaw',
        })
        .onConflictDoNothing(),
    );
    const publisher = await app.seedKey([
      'pages:read',
      'pages:write',
      'pages:publish',
      'page_types:read',
      'page_types:write',
    ]);
    type = ok(
      await app.call(publisher, 'POST', '/page-type', {
        name: uniqueName('Info'),
        slug: 'info',
        url_prefix: 'info',
      }),
      201,
    );
    const page = async (body: Json) =>
      ok<{ id: string; slug: string; path: string }>(
        await app.call(publisher, 'POST', '/page', { page_type_id: type.id, ...body }),
        201,
      );
    about = await page({ title: 'About us', status: 'published' });
    hidden = await page({ title: 'Not yet' });
    ok(await app.call(developer, 'POST', '/storefront-client', { key: 'pages', name: 'P' }), 201);
    ok(
      await app.call(developer, 'POST', '/layout-definition/push', {
        client_key: 'pages',
        definitions: withPages(definitions()),
        sdk_name: '@commerce/storefront-sdk',
        sdk_version: '1.0.0',
      }),
    );
  });

  it('resolves a link to a published page to its path, and none to an unpublished one', async () => {
    const layout = await createLayout({
      client_key: 'pages',
      template_key: 'page',
      target: { type: 'page', key: type.slug },
    });
    const links = [about.id, hidden.id];
    for (const id of links) {
      ok(
        await op(layout.id, 'add-section', {
          zone: 'below',
          type: 'product_row',
          fields: {
            heading: 'More',
            products: { source: 'manual', product_ids: [q], limit: 4 },
            see_all: { href: `entity:page/${id}`, label: 'Read' },
          },
        }),
      );
    }
    const unpublished = await op(layout.id, 'validate', { for_publish: true });
    expect(JSON.stringify(unpublished.body)).toContain('REFERENCE_UNPUBLISHED');
    await publish(layout.id);

    // The layout of the page type serves every page of the type.
    const found = await read({
      client: 'pages',
      target_type: 'page',
      target_slug: about.slug,
      channel: 'pl',
    });
    expect(found.layout?.layout_id).toBe(layout.id);
    const [first, second] = found.layout?.zones['below'] ?? [];
    expect(first?.fields['see_all']).toMatchObject({ href: about.path });
    expect(second?.fields['see_all']).toMatchObject({ href: null, target: { available: false } });
  });

  it('prefers the layout of one page and hides unpublished pages', async () => {
    const own = await createLayout({
      client_key: 'pages',
      template_key: 'page',
      target: { type: 'page', id: about.id },
    });
    await publish(own.id);
    const params = { client: 'pages', target_type: 'page', channel: 'pl' };
    expect((await read({ ...params, target_id: about.id })).layout?.layout_id).toBe(own.id);
    const missing = await read({ ...params, target_id: hidden.id });
    expect(missing.status).toBe(404);
  });
});
