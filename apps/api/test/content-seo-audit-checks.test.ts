import { encodePublicId } from '@commerce/contracts';
import { db, eq, runInScope, schema } from '@commerce/db';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ContentModule } from '../src/content/content.module.js';
import { isDue } from '../src/content/seo-audit-job.js';
import { blockingRule, hiddenIn, robotsRules } from '../src/content/seo-audit-checks.js';
import { startCatalogApp, uniqueName, type CatalogApp, type Json } from './support/catalog-app.js';

/**
 * F21.10 SEO audit, part 2: products, menus, files, languages and channels, robots.txt, the
 * thresholds of the settings, the export and the nightly run.
 */

type Issue = {
  code: string;
  severity: string;
  entity: { type: string; id: string; label: string };
  channel_id: string | null;
  locale: string | null;
  details: Record<string, unknown>;
};

let app: CatalogApp;
let key: string;
let first: { uuid: string; id: string };
let second: { uuid: string; id: string };
let productType: string;
let pageType: string;
let category: string;

const post = async (url: string, body: Json) => {
  const made = await app.call(key, 'POST', url, body);
  expect(made.status, JSON.stringify(made.body)).toBeLessThan(300);
  return made.body as { id: string; version: number };
};
const settings = async (body: Json) => {
  const saved = await app.call(key, 'PATCH', '/seo-settings', body);
  expect(saved.status, JSON.stringify(saved.body)).toBe(200);
};
async function audit(): Promise<Issue[]> {
  await post('/seo-audit/run', {});
  const items: Issue[] = [];
  let after = '';
  for (;;) {
    const found = await app.call(key, 'GET', `/seo-audit/issues?first=100${after}`);
    expect(found.status, JSON.stringify(found.body)).toBe(200);
    items.push(...(found.body['items'] as Issue[]));
    const page = found.body['page_info'] as { has_next_page: boolean; end_cursor: string };
    if (!page.has_next_page) return items;
    after = `&after=${encodeURIComponent(page.end_cursor)}`;
  }
}
const of = (issues: Issue[], id: string, code?: string) =>
  issues.filter((issue) => issue.entity.id === id && (!code || issue.code === code));

async function asset(extra: Partial<typeof schema.asset.$inferInsert> = {}): Promise<string> {
  const [row] = await app.inEnvironment(() =>
    db
      .insert(schema.asset)
      .values({
        kind: 'image',
        status: 'ready',
        source: 'upload',
        name: 'Photo',
        seo_filename: 'photo',
        original_filename: 'photo.jpg',
        extension: 'jpg',
        mime_type: 'image/jpeg',
        bytes: 1000,
        width: 400,
        height: 300,
        ...extra,
      })
      .returning({ id: schema.asset.id }),
  );
  if (!row) throw new Error('insert failed');
  return encodePublicId('ast', row.id);
}

const listing = (channel: string) => ({
  channel,
  is_published: true,
  published_at: new Date(Date.now() - 300_000).toISOString(),
  available_for_purchase_at: new Date(Date.now() - 60_000).toISOString(),
});
const product = (body: Json, channels: string[]) =>
  post('/product', {
    product_type: productType,
    status: 'active',
    primary_category: category,
    channel_listings: channels.map(listing),
    variants: [
      {
        sku: uniqueName('AUD').replace(' ', '-'),
        channel_listings: channels.map((channel) => ({ channel, price: '10.00' })),
      },
    ],
    ...body,
  });
const page = (body: Json) =>
  post('/page', { page_type_id: pageType, status: 'published', ...body });

beforeAll(async () => {
  app = await startCatalogApp({ slug: 'content-seo-audit-checks' });
  first = await app.seedChannel('AA', 'EUR');
  second = await app.seedChannel('BB', 'EUR');
  await app.inEnvironment(async () => {
    // F05 store settings exist in every provisioned environment (channel.list reads them).
    await db
      .insert(schema.storeSettings)
      .values({ environment_id: app.env.id, store_name: 'Shop', default_country: 'BA' })
      .onConflictDoNothing();
    await db
      .insert(schema.environmentLocale)
      .values({ locale: 'en', sort_order: 0, is_default: true })
      .onConflictDoUpdate({
        target: [schema.environmentLocale.environment_id, schema.environmentLocale.locale],
        set: { is_default: true },
      });
    await db
      .insert(schema.environmentLocale)
      .values({ locale: 'bs', sort_order: 1 })
      .onConflictDoNothing();
    await db
      .update(schema.channel)
      .set({ storefront_base_url: 'https://shop.example.com' })
      .where(eq(schema.channel.id, first.uuid));
    // Only the first channel sells in the second language.
    for (const [channel, locale] of [
      [first, 'en'],
      [first, 'bs'],
      [second, 'en'],
    ] as const) {
      await db
        .insert(schema.channelLocale)
        .values({ environment_id: app.env.id, channel_id: channel.uuid, locale })
        .onConflictDoNothing();
    }
    await db
      .update(schema.channel)
      .set({ status: 'active' })
      .where(eq(schema.channel.environment_id, app.env.id));
  });
  key = await app.seedKey([
    'seo:read',
    'seo:write',
    'exports:run',
    'products:read',
    'products:write',
    'products:publish',
    'product_types:read',
    'product_types:write',
    'categories:read',
    'categories:write',
    'menus:read',
    'attributes:read',
    'attributes:write',
    'menus:write',
    'pages:read',
    'pages:write',
    'pages:publish',
    'page_types:read',
    'page_types:write',
  ]);
  productType = (await post('/product-type', { name: uniqueName('Type'), has_variants: true })).id;
  category = (await post('/category', { name: 'Supplements', slug: 'supplements' })).id;
  pageType = (await post('/page-type', { name: 'Info', url_prefix: 'info' })).id;
}, 120_000);
afterAll(() => app.stop());

describe('robots.txt rules (F21 §8.9.2)', () => {
  it('takes the rules of every crawler; the longest match decides', () => {
    const rules = robotsRules(
      'User-agent: BadBot\nDisallow: /\n\nUser-agent: Google\nUser-agent: *\nDisallow: /products/\nAllow: /products/sale-* # kept\nDisallow: /*.pdf$\nDisallow:\n',
    );
    expect(blockingRule(rules, '/products/shoe')).toBe('/products/');
    expect(blockingRule(rules, '/products/sale-shoe')).toBeNull();
    expect(blockingRule(rules, '/files/a.pdf')).toBe('/*.pdf$');
    expect(blockingRule(rules, '/files/a.pdfx')).toBeNull();
    expect(blockingRule(rules, '/about')).toBeNull();
  });

  it('counts a target that is visible nowhere once, else per channel', () => {
    expect(hiddenIn(new Set(['a', 'b']), new Set())).toEqual([null]);
    expect(hiddenIn(new Set(['a', 'b']), new Set(['b']))).toEqual(['a']);
    expect(hiddenIn(new Set(), new Set())).toEqual([]);
  });
});

describe('SEO audit of products, menus, files and languages (F21 §8.9.2)', () => {
  it('checks published products: texts, alt, translations per language of their channels', async () => {
    const photo = await asset();
    const name = uniqueName('Whey');
    const sold = await product({ name }, [first.id, second.id]);
    await post(`/product/${sold.id}/add-media`, { items: [{ asset: photo }] });
    const elsewhere = await product({ name: uniqueName('Bench') }, [second.id]);
    const draft = await product({ name: uniqueName('Draft'), status: 'draft' }, [first.id]);

    let found = await audit();
    expect(of(found, sold.id, 'MISSING_META_DESCRIPTION')).toHaveLength(1);
    expect(of(found, sold.id, 'THIN_CONTENT')).toHaveLength(1);
    expect(of(found, sold.id, 'MISSING_ALT_TEXT')[0]).toMatchObject({
      severity: 'warning',
      details: { count: 1, assets: [photo] },
    });
    expect(of(found, sold.id, 'MISSING_TRANSLATION')).toMatchObject([
      { locale: 'bs', details: { fields: ['name'] } },
    ]);
    // Sold only where the second language is not used.
    expect(of(found, elsewhere.id, 'MISSING_TRANSLATION')).toEqual([]);
    expect(of(found, draft.id)).toEqual([]);

    // The empty alt text marks a decorative image; the translation is behind its source.
    await app.inEnvironment(async () => {
      await db.update(schema.asset).set({ alt: '' });
      await db.insert(schema.productTranslation).values({
        environment_id: app.env.id,
        product_id: (
          await db
            .select({ id: schema.product.id })
            .from(schema.product)
            .where(eq(schema.product.name, name))
        )[0]?.id as string,
        locale: 'bs',
        name: 'Surutka',
        source_hash: 'before',
      });
    });
    found = await audit();
    expect(of(found, sold.id, 'MISSING_ALT_TEXT')).toEqual([]);
    expect(of(found, sold.id, 'MISSING_TRANSLATION')).toEqual([]);
    expect(of(found, sold.id, 'OUTDATED_TRANSLATION')).toMatchObject([{ locale: 'bs' }]);
  });

  it('reports links and menu items that lead where a shopper cannot go', async () => {
    const hidden = await post('/category', {
      name: uniqueName('Hidden'),
      slug: 'hidden-audit',
      is_visible: false,
    });
    const partly = await product({ name: uniqueName('Partly') }, [second.id]);
    const quiet = await page({ title: uniqueName('Quiet page'), noindex: true });
    const link = (type: string, id: string) => ({
      type: 'paragraph',
      data: { text: `See <a href="entity:${type}/${id}">this</a>` },
    });
    const linking = await page({
      title: uniqueName('Offers of the week'),
      content: { blocks: [link('category', hidden.id), link('product', partly.id)] },
    });
    const menu = (await post('/menu', {
      name: uniqueName('Footer'),
      slug: 'audit-footer',
      items: [
        { name: 'Hidden', link_type: 'category', target_id: hidden.id },
        { name: 'Partly', link_type: 'product', target_id: partly.id },
        { name: 'Quiet', link_type: 'page', target_id: quiet.id },
        { name: 'Sale', link_type: 'url', url: '/sale' },
      ],
    })) as unknown as { id: string; items: { id: string; name: string }[] };
    const item = (name: string) => menu.items.find((entry) => entry.name === name)?.id as string;

    const found = await audit();
    const links = of(found, linking.id, 'LINK_TO_UNPUBLISHED');
    expect(links).toHaveLength(2);
    expect(links).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          channel_id: null,
          details: expect.objectContaining({ link: `entity:category/${hidden.id}` }) as unknown,
        }),
        expect.objectContaining({
          channel_id: first.id,
          details: expect.objectContaining({ link: `entity:product/${partly.id}` }) as unknown,
        }),
      ]),
    );
    expect(of(found, linking.id, 'BROKEN_INTERNAL_LINK')).toEqual([]);
    expect(of(found, item('Hidden'), 'MENU_ITEM_UNPUBLISHED_TARGET')).toMatchObject([
      { channel_id: null },
    ]);
    expect(of(found, item('Partly'), 'MENU_ITEM_UNPUBLISHED_TARGET')).toMatchObject([
      { channel_id: first.id },
    ]);
    expect(of(found, item('Quiet'))).toMatchObject([{ code: 'NOINDEX_IN_MENU', severity: 'info' }]);
    expect(of(found, item('Sale'))).toMatchObject([
      {
        code: 'BROKEN_INTERNAL_LINK',
        severity: 'warning',
        channel_id: null,
        details: { link: '/sale', reason: 'not_found' },
      },
    ]);
  });

  it('reports addresses of the store that open nothing', async () => {
    const open = await page({ title: uniqueName('Delivery'), slug: 'audit-delivery' });
    const text = (href: string) => ({
      type: 'paragraph',
      data: { text: `See <a href="${href}">this</a>` },
    });
    const linking = await page({
      title: uniqueName('Addresses in a text'),
      canonical_url: 'https://shop.example.com/info/nowhere',
      content: {
        blocks: [
          text('/info/audit-delivery?x=1#top'),
          text('/info'),
          text('/bs/info'),
          text('/bmw'),
          text('/c/supplements'),
          text('/catalog.pdf'),
          text('https://elsewhere.example.org/info/gone'),
          text('/info/missing'),
        ],
      },
    });
    const redirect = await post('/url-redirect', {
      source_path: '/old-audit',
      target_type: 'path',
      target_path: '/info/missing-too',
    });
    const found = await audit();
    expect(open.id).toBeTruthy();
    const broken = of(found, linking.id, 'BROKEN_INTERNAL_LINK').sort((a, b) =>
      String(a.details['link']).localeCompare(String(b.details['link'])),
    );
    expect(broken).toMatchObject([
      { severity: 'warning', channel_id: null, details: { link: '/bmw' } },
      { severity: 'warning', channel_id: null, details: { link: '/info/missing' } },
    ]);
    expect(of(found, linking.id, 'CANONICAL_INVALID')).toMatchObject([
      { details: { url: 'https://shop.example.com/info/nowhere', reason: 'not_found' } },
    ]);
    expect(of(found, redirect.id, 'REDIRECT_TARGET_NOT_FOUND')).toMatchObject([
      { severity: 'warning', details: { target: '/info/missing-too', reason: 'not_found' } },
    ]);
  });

  it('reports attributes that name an item the shopper cannot open', async () => {
    const guide = await page({ title: uniqueName('Size guide'), status: 'draft' });
    const shown = await page({ title: uniqueName('Shown guide') });
    const attribute = await post('/attribute', {
      name: uniqueName('Guides'),
      slug: 'audit-guides',
      attribute_type: 'page_type',
      input_type: 'multi_reference',
      entity_type: 'page',
    });
    const type = await post('/page-type', { name: 'Guided', url_prefix: 'guided' });
    await post(`/page-type/${type.id}/assign-attributes`, {
      items: [{ attribute_id: attribute.id }],
    });
    const naming = await post('/page', {
      page_type_id: type.id,
      status: 'published',
      title: uniqueName('Names guides'),
      attributes: [{ attribute: attribute.id, multi_reference: { ids: [guide.id, shown.id] } }],
    });
    const found = await audit();
    expect(of(found, naming.id, 'REFERENCE_TO_UNPUBLISHED')).toMatchObject([
      {
        severity: 'warning',
        channel_id: null,
        details: { attribute: 'audit-guides', target: `entity:page/${guide.id}` },
      },
    ]);
  });

  it('refuses a scope with a channel that is not one', async () => {
    const refused = await app.call(key, 'POST', '/seo-audit/run', { scope: { channels: ['pl'] } });
    expect(refused.status).toBe(422);
    expect(refused.body['errors']).toMatchObject([
      { code: 'INVALID_REFERENCE', field: 'scope.channels[0]' },
    ]);
  });

  it('checks a part of the store and leaves the other issues as they are', async () => {
    const before = await audit();
    const run = await post('/seo-audit/run', {
      scope: { entity_types: ['menu_item'], checks: ['NOINDEX_IN_MENU'], channels: [first.id] },
    });
    expect(run).toMatchObject({
      scope: { entity_types: ['menu_item'], checks: ['NOINDEX_IN_MENU'], channels: [first.id] },
      summary: { by_code: { NOINDEX_IN_MENU: 1 }, resolved: 0, entities_checked: 0 },
    });
    const list = async (query: string) =>
      (await app.call(key, 'GET', `/seo-audit/issues?${query}`)).body;
    const total = async () => (await list('include_total=true'))['total_count'];
    expect(await total()).toBe(before.length);

    const [some] = before;
    const ofOne = (await list(`entity=${some?.entity.id ?? ''}`))['items'] as Issue[];
    expect(new Set(ofOne.map((issue) => issue.entity.id))).toEqual(new Set([some?.entity.id]));
    const grouped = await list('group_by=code');
    const groups = grouped['groups'] as { code: string; severity: string; count: number }[];
    expect(grouped['items']).toEqual([]);
    expect(groups.reduce((sum, group) => sum + group.count, 0)).toBe(before.length);
    expect(groups).toContainEqual({ code: 'NOINDEX_IN_MENU', severity: 'info', count: 1 });

    const translations = await list(
      `filter=${encodeURIComponent(JSON.stringify({ locale: { eq: 'bs' } }))}&first=100`,
    );
    expect((translations['items'] as Issue[]).every((issue) => issue.locale === 'bs')).toBe(true);
  });

  it('checks the sharing image, content images, videos and the canonical host', async () => {
    const small = await asset({ alt: 'Small' });
    const silent = await asset({ alt: null });
    const video = await asset({
      kind: 'external_video',
      source: 'url_import',
      external_provider: 'youtube',
      external_id: 'gone',
      external_status: 'unavailable',
    });
    const made = await page({
      title: uniqueName('About our shops'),
      og_image_asset_id: small,
      canonical_url: 'https://other.example.org/about',
      content: {
        blocks: [
          { type: 'image', data: { asset_id: silent } },
          { type: 'image', data: { asset_id: silent, alt_override: 'Our shop' } },
          { type: 'video', data: { asset_id: video } },
        ],
      },
    });
    const found = await audit();
    expect(of(found, made.id, 'OG_IMAGE_TOO_SMALL')[0]?.details).toEqual({
      width: 400,
      height: 300,
      min_width: 1200,
      min_height: 630,
    });
    expect(of(found, made.id, 'MISSING_ALT_TEXT')[0]?.details).toEqual({
      count: 1,
      assets: [silent],
    });
    expect(of(found, made.id, 'EXTERNAL_VIDEO_UNAVAILABLE')[0]?.details).toMatchObject({
      assets: [video],
    });
    expect(of(found, made.id, 'CANONICAL_INVALID')).toHaveLength(1);
  });

  it('reports what robots.txt of a channel closes although it is in the sitemap', async () => {
    const page_ = await page({ title: uniqueName('Open page') });
    expect((await audit()).filter((i) => i.code === 'ROBOTS_BLOCKS_SITEMAP_URLS')).toEqual([]);
    await settings({ robots_txt: { aa: 'User-agent: *\nDisallow: /info/' } });
    const blocked = (await audit()).filter((i) => i.code === 'ROBOTS_BLOCKS_SITEMAP_URLS');
    expect(blocked).toMatchObject([
      {
        severity: 'error',
        channel_id: first.id,
        entity: { type: 'seo_settings' },
        details: { rules: ['/info/'] },
      },
    ]);
    expect(page_.id).toBeTruthy();
    await settings({ robots_txt: {} });
  });

  it('follows the thresholds and the checks switched off in the settings', async () => {
    const made = await page({ title: 'Abc def' });
    expect(of(await audit(), made.id, 'TITLE_TOO_SHORT')).toHaveLength(1);
    await settings({ audit_config: { thresholds: { title_min: 5 } } });
    expect(of(await audit(), made.id, 'TITLE_TOO_SHORT')).toEqual([]);
    await settings({ audit_config: { disabled_checks: ['THIN_CONTENT'] } });
    const found = await audit();
    expect(of(found, made.id, 'TITLE_TOO_SHORT')).toHaveLength(1);
    expect(found.filter((issue) => issue.code === 'THIN_CONTENT')).toEqual([]);
    await settings({ audit_config: {} });
  });

  it('exports the filtered issues as CSV; needs exports:run', async () => {
    await page({ title: '=cmd' });
    await audit();
    const reader = await app.seedKey(['seo:read']);
    expect((await app.call(reader, 'GET', '/seo-audit/export')).status).toBe(403);
    const filter = encodeURIComponent(JSON.stringify({ code: { eq: 'TITLE_TOO_SHORT' } }));
    const file = await app.call(key, 'GET', `/seo-audit/export?filter=${filter}&search=cmd`);
    expect(file.status, JSON.stringify(file.body)).toBe(200);
    expect(file.body).toMatchObject({ content_type: 'text/csv', rows: 1 });
    const [head, row] = (file.body['content'] as string).split('\n');
    expect(head).toMatch(/^code,severity,status,entity_type,/);
    expect(row).toMatch(/^TITLE_TOO_SHORT,info,open,page,pag_\w+,'=cmd,/);
  });
});

describe('nightly SEO audit (F21 §8.9.1)', () => {
  it('is due after its time of day, unless it is off', () => {
    expect(isDue(null, '02:59')).toBe(false);
    expect(isDue({}, '03:00')).toBe(true);
    expect(isDue({ schedule: { time: '05:30' } }, '05:15')).toBe(false);
    expect(isDue({ schedule: { enabled: false } }, '23:00')).toBe(false);
  });

  it('runs once a day in the time of the store and emits seo.audit_completed', async () => {
    await runInScope({ kind: 'organization', organizationId: app.orgId }, () =>
      db
        .update(schema.environment)
        .set({ status: 'active' })
        .where(eq(schema.environment.id, app.env.id)),
    );
    const module = app.app.get(ContentModule);
    const day = new Date().toISOString().slice(0, 10);
    const at = (time: string) => () => new Date(`${day}T${time}:00.000Z`);
    expect(await module.auditDue(at('02:45'))).toBe(0);
    expect(await module.auditDue(at('03:00'))).toBe(1);
    expect(await module.auditDue(at('03:15'))).toBe(0);
    const runs = await app.call(key, 'GET', '/seo-audit/runs?first=1');
    const [run] = runs.body['items'] as { id: string; trigger: string; status: string }[];
    expect(run).toMatchObject({ trigger: 'schedule', status: 'completed' });
    const events = await app.eventsOf('seo.audit_completed');
    expect(events.at(-1)?.data).toMatchObject({ run_id: run?.id, trigger: 'schedule' });
  });
});
