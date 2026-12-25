import { db, newId, runInScope, schema, sql } from '@commerce/db';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { generateToken } from '../src/api-keys/token.js';
import { renderTemplate } from '../src/content/seo-templates.js';
import {
  errorOf,
  startCatalogApp,
  uniqueName,
  type CatalogApp,
  type Json,
} from './support/catalog-app.js';

/** F21.4 SEO settings and F21.8 SEO meta (MVP part): AC-F21-20, 22, 24, 25. */

type Meta = {
  title: string;
  description: string | null;
  canonical: string;
  robots: string;
  og: { type: string; url: string };
  alternates: { hreflang: string; url: string }[];
  json_ld: Json[];
  verification: Json | null;
};

let app: CatalogApp;
let editor: string;
let pk: string;
let pl: { uuid: string; id: string };
let runner: string;

const at = (offset: number) => new Date(Date.now() + offset).toISOString();
const post = (url: string, body: Json) => app.call(editor, 'POST', url, body);
const store = (url: string) => app.call(pk, 'GET', url, undefined, 'storefront');

beforeAll(async () => {
  app = await startCatalogApp({ slug: 'content-seo' });
  pl = await app.seedChannel('PL', 'PLN');
  await app.inEnvironment(async () => {
    // F05 store settings exist in every provisioned environment (channel.get reads them).
    await db
      .insert(schema.storeSettings)
      .values({
        environment_id: app.env.id,
        store_name: 'Shop',
        default_country: 'PL',
        timezone: 'Europe/Warsaw',
      })
      .onConflictDoNothing();
    await db
      .update(schema.channel)
      .set({ status: 'active', storefront_base_url: 'https://shop.example.com' })
      .where(sql`${schema.channel.id} = ${pl.uuid}`);
    await db
      .insert(schema.environmentLocale)
      .values([{ locale: 'sr', sort_order: 1 }])
      .onConflictDoNothing();
    for (const locale of ['en', 'sr']) {
      await db
        .insert(schema.channelLocale)
        .values({ environment_id: app.env.id, channel_id: pl.uuid, locale })
        .onConflictDoNothing();
    }
  });
  editor = await app.seedKey([
    'categories:read',
    'categories:write',
    'products:read',
    'products:write',
    'products:publish',
    'product_types:read',
    'product_types:write',
    'page_types:read',
    'page_types:write',
    'pages:read',
    'pages:write',
    'pages:publish',
    'seo:read',
    'seo:write',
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

  const shoes = (await post('/category', { name: 'Shoes', slug: 'shoes' })).body['id'] as string;
  await post('/category', { name: 'Running', slug: 'running', parent_id: shoes });
  await post('/category', { name: 'Hidden', slug: 'hidden', is_visible: false });
  await post('/category', {
    name: 'Bags',
    slug: 'bags',
    translations: [{ locale: 'sr', name: 'Torbe', slug: 'torbe' }],
  });
  const type = (await post('/product-type', { name: uniqueName('Type'), has_variants: true })).body[
    'id'
  ] as string;
  const made = await post('/product', {
    product_type: type,
    name: 'Runner',
    slug: 'runner',
    status: 'active',
    primary_category: shoes,
    channel_listings: [
      {
        channel: pl.id,
        is_published: true,
        published_at: at(-300_000),
        available_for_purchase_at: at(-60_000),
      },
    ],
    variants: [
      {
        sku: `SM-${String(Math.random()).slice(2, 10)}`,
        channel_listings: [{ channel: pl.id, price: '10.00' }],
      },
    ],
  });
  expect(made.status, JSON.stringify(made.body)).toBe(201);
  const info = (await post('/page-type', { name: 'Info', url_prefix: '' })).body['id'] as string;
  await post('/page', { page_type_id: info, title: 'About', slug: 'about', status: 'published' });
  const faqType = (
    await post('/page-type', { name: 'FAQ', url_prefix: 'help', structured_data_type: 'faq_page' })
  ).body['id'] as string;
  const faq = await post('/page', {
    page_type_id: faqType,
    title: 'Shipping questions',
    slug: 'shipping',
    status: 'published',
    content: {
      blocks: [
        {
          type: 'faq',
          data: {
            items: [
              { question: 'How long?', answer: '<p>Two days.</p>' },
              { question: 'How much?', answer: 'Free over 50.' },
            ],
          },
        },
      ],
    },
  });
  expect(faq.status, JSON.stringify(faq.body)).toBe(201);
  const blog = (
    await post('/page-type', {
      name: 'Blog',
      url_prefix: 'blog',
      structured_data_type: 'blog_posting',
    })
  ).body['id'] as string;
  await post('/page', {
    page_type_id: blog,
    title: 'Choosing a treadmill',
    slug: 'treadmill',
    status: 'published',
    excerpt: 'Five things to check.',
  });
  runner = made.body['id'] as string;
  await app.inEnvironment(() =>
    db
      .update(schema.product)
      .set({ rating_average: '4.50', rating_count: 2 })
      .where(sql`${schema.product.slug} = 'runner'`),
  );
  await post('/page', {
    page_type_id: info,
    title: 'Private',
    slug: 'private',
    status: 'published',
    noindex: true,
  });
  await post('/page', { page_type_id: info, title: 'Draft', slug: 'draft' });
}, 120_000);
afterAll(() => app.stop());

const patch = (body: Json) => app.call(editor, 'PATCH', '/seo-settings', body);
const meta = async (query: string) => {
  const found = await store(`/seo/meta?channel=${pl.id}&${query}`);
  expect(found.status, JSON.stringify(found.body)).toBe(200);
  return found.body as unknown as Meta;
};
const ldOf = (m: Meta, type: string) => m.json_ld.find((item) => item['@type'] === type);

describe('templates (§8.5)', () => {
  it('drops dangling separators of empty variables', () => {
    expect(renderTemplate('{name} | {store_name}', { name: 'Suit', store_name: 'Atelier' })).toBe(
      'Suit | Atelier',
    );
    expect(
      renderTemplate('{brand} – {name} | {store_name}', { name: 'Suit', store_name: 'A' }),
    ).toBe('Suit | A');
  });
});

describe('SEO settings (F21.4)', () => {
  it('returns the defaults until changed', async () => {
    const found = await app.call(editor, 'GET', '/seo-settings');
    expect(found.status, JSON.stringify(found.body)).toBe(200);
    expect(found.body).toMatchObject({
      version: 1,
      updated_at: null,
      url_patterns: { product: '/products/{slug}', category: '/c/{path}' },
      title_templates: { product: { default: '{name} | {store_name}' } },
    });
  });

  it('refuses unknown variables, ambiguous patterns and unconfirmed URL changes', async () => {
    expect(
      errorOf(await patch({ title_templates: { product: { default: '{title} | {store_name}' } } })),
    ).toMatchObject({ code: 'TEMPLATE_VARIABLE_UNKNOWN', field: 'title_templates.product' });
    expect(
      errorOf(
        await patch({ url_patterns: { brand: '/products/{slug}' }, confirm_url_change: true }),
      )?.code,
    ).toBe('URL_PATTERN_AMBIGUOUS');
    expect(
      errorOf(await patch({ url_patterns: { product: '/{slug}' }, confirm_url_change: true }))
        ?.code,
    ).toBe('URL_PATTERN_AMBIGUOUS');
    expect(errorOf(await patch({ url_patterns: { page: '/{slug}' } }))?.code).toBe('INVALID');
    expect(errorOf(await patch({ url_patterns: { brand: '/b/{slug}' } }))?.code).toBe(
      'CONFIRMATION_REQUIRED',
    );
  });

  it('uses changed URL patterns for every storefront URL', async () => {
    const changed = await patch({
      url_patterns: { brand: '/b/{slug}', product: '/p/{slug}' },
      confirm_url_change: true,
    });
    expect(changed.status, JSON.stringify(changed.body)).toBe(200);
    expect(changed.body['version']).toBe(2);
    const products = await store(`/sitemap/entries?channel=${pl.id}&type=product`);
    expect((products.body['entries'] as { path: string }[]).map((entry) => entry.path)).toEqual([
      '/p/runner',
    ]);
    expect((await meta(`type=product&id=${runner}`)).canonical).toBe(
      'https://shop.example.com/p/runner',
    );

    // BR-F21-53: the rule the worker writes for this change (url_redirect_auto).
    const [rule] = await app.inEnvironment(() =>
      db
        .insert(schema.urlRedirect)
        .values({
          environment_id: app.env.id,
          match_type: 'pattern',
          source_path: '/products/:slug',
          source_path_normalized: '/products/:slug',
          target_type: 'path',
          target_path: '/p/:slug',
          origin: 'auto_path_change',
        })
        .returning(),
    );
    const lookup = async (path: string) =>
      (await store(`/redirect?path=${encodeURIComponent(path)}&channel=${pl.id}`)).body['redirect'];
    expect(await lookup('/products/runner')).toMatchObject({ status: 301, location: '/p/runner' });
    expect(await lookup('/p/runner')).toBeNull();
    await app.inEnvironment(() =>
      db.delete(schema.urlRedirect).where(sql`${schema.urlRedirect.id} = ${rule?.id}`),
    );
    await patch({ url_patterns: { product: '/products/{slug}' }, confirm_url_change: true });
  });

  it('changes what the URL of a deleted entity does, kind by kind (BR-F21-45)', async () => {
    const before = (await app.call(editor, 'GET', '/seo-settings')).body;
    expect(before['deleted_entity_behavior']).toEqual({
      product: 'redirect_parent',
      category: 'redirect_parent',
      collection: 'gone',
      brand: 'gone',
      page: 'gone',
    });
    const changed = await patch({ deleted_entity_behavior: { brand: 'redirect_home' } });
    expect(changed.status, JSON.stringify(changed.body)).toBe(200);
    expect(changed.body['deleted_entity_behavior']).toMatchObject({
      product: 'redirect_parent',
      brand: 'redirect_home',
    });
    expect((await patch({ deleted_entity_behavior: { brand: 'nowhere' } })).status).toBe(422);
  });
});

describe('SEO meta (F21.8)', () => {
  it('renders the title template of the locale (AC-F21-20)', async () => {
    await patch({
      title_templates: {
        product: { default: '{name} | {store_name}', sr: '{name} – kupi | {store_name}' },
      },
    });
    expect((await meta(`type=product&id=${runner}`)).title).toBe('Runner | Shop');
    expect((await meta(`type=product&slug=runner&locale=sr`)).title).toBe('Runner – kupi | Shop');
  });

  it('gives alternates for every locale of the channel and x-default (AC-F21-22)', async () => {
    const product = await meta(`type=product&id=${runner}`);
    expect(product.alternates).toEqual([
      { hreflang: 'en', url: 'https://shop.example.com/products/runner' },
      { hreflang: 'sr', url: 'https://shop.example.com/sr/products/runner' },
      { hreflang: 'x-default', url: 'https://shop.example.com/products/runner' },
    ]);
    expect(product.robots).toBe('index, follow, max-image-preview:large');
    expect(product.og.type).toBe('product');
  });

  it('gives each locale its own slug in the alternates (§8.6.4)', async () => {
    const bags = await meta('type=category&slug=bags');
    const urls = Object.fromEntries(bags.alternates.map((entry) => [entry.hreflang, entry.url]));
    expect(urls['en']).toMatch(/\/bags$/);
    expect(urls['sr']).toMatch(/\/sr\/.*torbe$/);
    expect(urls['x-default']).toBe(urls['en']);
  });

  it('describes with the template when the entity has no SEO description of its own', async () => {
    await patch({ description_templates: { category: { default: 'Buy {name} online' } } });
    expect((await meta('type=category&slug=bags')).description).toBe('Buy Bags online');
    await patch({ description_templates: {} });
  });

  it('describes the product with offers and its rating (AC-F21-24)', async () => {
    const ld = ldOf(await meta(`type=product&id=${runner}`), 'Product');
    expect(ld).toMatchObject({
      name: 'Runner',
      offers: { '@type': 'Offer', price: '10.00', priceCurrency: 'PLN' },
      aggregateRating: { '@type': 'AggregateRating', ratingValue: '4.5', reviewCount: 2 },
    });
  });

  it('lists the questions of FAQ blocks (AC-F21-25)', async () => {
    const page = await meta('type=page&slug=shipping');
    expect(page.canonical).toBe('https://shop.example.com/help/shipping');
    expect(ldOf(page, 'FAQPage')).toMatchObject({
      mainEntity: [
        { name: 'How long?', acceptedAnswer: { text: 'Two days.' } },
        { name: 'How much?', acceptedAnswer: { text: 'Free over 50.' } },
      ],
    });
    const article = await meta('type=page&slug=treadmill');
    expect(article.og.type).toBe('article');
    expect(article.description).toBe('Five things to check.');
    expect(ldOf(article, 'BlogPosting')).toMatchObject({ headline: 'Choosing a treadmill' });
    expect(article.title).toBe('Choosing a treadmill | Shop');
  });

  it('builds the category breadcrumbs', async () => {
    const running = await meta('type=category&slug=running');
    expect(ldOf(running, 'BreadcrumbList')).toMatchObject({
      itemListElement: [
        { position: 1, name: 'Home', item: 'https://shop.example.com/' },
        { position: 2, name: 'Shoes', item: 'https://shop.example.com/c/shoes' },
        { position: 3, name: 'Running', item: 'https://shop.example.com/c/shoes/running' },
      ],
    });
    expect(errorOf(await store(`/seo/meta?channel=${pl.id}&type=category&slug=hidden`))?.code).toBe(
      'NOT_FOUND',
    );
  });

  it('describes the store on the home page with its verification tags', async () => {
    const saved = await patch({
      organization: { name: 'Olymp Sport', same_as: ['https://www.instagram.com/olymp'] },
      verification_tags: { google: 'abc123' },
      twitter_site: '@olymp',
      default_meta_description: { default: 'Sports equipment.' },
    });
    expect(saved.status, JSON.stringify(saved.body)).toBe(200);
    const home = await meta('type=home');
    expect(home.title).toBe('Shop');
    expect(home.description).toBe('Sports equipment.');
    expect(home.verification).toEqual({ google: 'abc123' });
    expect(ldOf(home, 'OnlineStore')).toMatchObject({
      name: 'Olymp Sport',
      sameAs: ['https://www.instagram.com/olymp'],
    });
    expect(ldOf(home, 'WebSite')).toMatchObject({
      potentialAction: {
        target: { urlTemplate: 'https://shop.example.com/search?q={search_term_string}' },
      },
    });
  });

  it('previews a title with another template', async () => {
    const preview = await app.call(editor, 'POST', '/seo-settings/preview-title', {
      entity: { type: 'product', id: runner },
      channel_id: pl.id,
      template: 'Buy {name} at {store_name}',
    });
    expect(preview.status, JSON.stringify(preview.body)).toBe(200);
    expect(preview.body).toMatchObject({ title: 'Buy Runner at Shop', length: 18 });
  });

  it('previews a draft page with texts that are not saved (§12.4)', async () => {
    const type = (await post('/page-type', { name: uniqueName('Snippet'), url_prefix: 'snip' }))
      .body['id'] as string;
    const draft = await post('/page', { page_type_id: type, title: 'Care', excerpt: 'Wash cold.' });
    const preview = async (texts?: Json) => {
      const out = await post('/seo-settings/preview-title', {
        entity: { type: 'page', id: draft.body['id'] },
        channel_id: pl.id,
        template: '{title} | {store_name}',
        ...(texts === undefined ? {} : { draft: texts }),
      });
      expect(out.status, JSON.stringify(out.body)).toBe(200);
      return out.body;
    };
    expect(await preview()).toMatchObject({
      title: 'Care | Shop',
      description: 'Wash cold.',
    });
    expect(
      await preview({ title: 'Care guide', seo_title: '', seo_description: 'How to wash it.' }),
    ).toMatchObject({ title: 'Care guide | Shop', description: 'How to wash it.' });
  });

  it('lets the structured data of a page win over the generated one (§8.8)', async () => {
    const type = (await post('/page-type', { name: uniqueName('Contact'), url_prefix: 'reach' }))
      .body['id'] as string;
    const made = await post('/page', {
      page_type_id: type,
      title: 'Contact',
      status: 'published',
      structured_data_overrides: { '@type': 'ContactPage', about: { '@type': 'Thing', name: 'X' } },
    });
    const meta = (await store(`/seo/meta?type=page&id=${String(made.body['id'])}&channel=${pl.id}`))
      .body as unknown as Meta;
    expect(ldOf(meta, 'ContactPage')).toMatchObject({
      name: 'Contact',
      about: { '@type': 'Thing', name: 'X' },
    });
  });
});
