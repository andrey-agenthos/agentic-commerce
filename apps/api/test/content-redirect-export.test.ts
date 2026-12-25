import { db, schema, sql } from '@commerce/db';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { edgeFile, type EdgeRule } from '../src/content/redirect-formats.js';
import { errorOf, startCatalogApp, type CatalogApp, type Json } from './support/catalog-app.js';

/** F21.6 `url_redirect.export_edge`: redirects as a file for the platform before the storefront. */

const rule = (extra: Partial<EdgeRule>): EdgeRule => ({
  id: 'rdr_1',
  match: 'exact',
  source: '/old',
  target: '/new',
  status: 301,
  forced: false,
  preserveQuery: true,
  caseSensitive: false,
  ...extra,
});

describe('formats', () => {
  const rules = [
    rule({ source: '/stara-kuća', target: '/kuća?a=1', forced: true }),
    rule({ source: '/gone', target: null, status: 410 }),
    rule({ match: 'pattern', source: '/p/:slug', target: '/products/:slug', status: 308 }),
    rule({ match: 'pattern', source: '/a/*/b/*', target: '/x/$2/$1' }),
    rule({ match: 'prefix', source: '/blog', target: '/news/{suffix}', status: 302 }),
    rule({ source: '/old?id=1', id: 'rdr_q' }),
  ];

  it('writes nginx maps: exact paths first, captures by name, the raw request path', () => {
    const file = edgeFile('nginx', rules);
    expect(file).toMatchObject({ filename: 'redirects.conf', rules: 5, truncated: false });
    expect(file.skipped).toEqual([{ id: 'rdr_q', source_path: '/old?id=1', reason: 'query' }]);
    const lines = file.content.split('\n').map((line) => line.trim());
    expect(lines).toEqual(
      expect.arrayContaining([
        '"/stara-ku%C4%87a" "301a /ku%C4%87a?a=1";',
        '"/stara-ku%C4%87a/" "301a /ku%C4%87a?a=1";',
        '"/gone" "410";',
        '"~*^/p/(?<redirect_slug>[^/]+)/?$" "308q /products/${redirect_slug}";',
        '"~*^/a/(?<redirect_1>.*)/b/(?<redirect_2>.*)/?$" "301q /x/${redirect_2}/${redirect_1}";',
        '"~*^/blog/?$" "302q /news";',
        '"~*^/blog/(?<redirect_suffix>.+)$" "302q /news/${redirect_suffix}";',
        '# if ($redirect_to = "410") { return 410; }',
        '# if ($redirect_to ~ "^302q (.*)$") { return 302 $1$is_args$args; }',
      ]),
    );
  });

  it('writes a Netlify _redirects file and names what it cannot hold', () => {
    const file = edgeFile('netlify', rules);
    expect(file.content).toBe(
      [
        '/stara-ku%C4%87a /ku%C4%87a?a=1 301!',
        '/p/:slug /products/:slug 301',
        '/blog/* /news/:splat 302',
        '',
      ].join('\n'),
    );
    expect(file.skipped.map(({ reason }) => reason)).toEqual(['gone', 'query']);
    expect(edgeFile('netlify', [rules[3] as EdgeRule]).skipped).toMatchObject([
      { reason: 'pattern' },
    ]);
  });

  it('writes the redirects of a vercel.json, at most 2 048', () => {
    const file = edgeFile('vercel', rules);
    expect(JSON.parse(file.content)).toEqual({
      redirects: [
        { source: '/stara-ku%C4%87a', destination: '/ku%C4%87a?a=1', statusCode: 301 },
        { source: '/p/:slug([^/]+)', destination: '/products/:slug', statusCode: 308 },
        { source: '/a/:w1(.*)/b/:w2(.*)', destination: '/x/:w2*/:w1*', statusCode: 301 },
        { source: '/blog/:suffix*', destination: '/news/:suffix*', statusCode: 302 },
      ],
    });
    const many = Array.from({ length: 2100 }, (_, n) => rule({ source: `/old-${String(n)}` }));
    expect(edgeFile('vercel', many)).toMatchObject({ rules: 2048, truncated: true });
    expect(edgeFile('json', many)).toMatchObject({ rules: 2100, truncated: false });
  });
});

describe('url_redirect.export_edge', () => {
  let app: CatalogApp;
  let editor: string;
  let channel: { uuid: string; id: string };

  const create = async (body: Json) => {
    const made = await app.call(editor, 'POST', '/url-redirect', body);
    expect(made.status, JSON.stringify(made.body)).toBe(201);
    return made.body['id'] as string;
  };
  const exported = async (format: string) => {
    const found = await app.call(
      editor,
      'GET',
      `/url-redirect/export-edge?format=${format}&channel=${channel.id}`,
    );
    expect(found.status, JSON.stringify(found.body)).toBe(200);
    return found.body as Json & { content: string; rules: number };
  };
  const rulesOf = async () =>
    (JSON.parse((await exported('json')).content) as { redirects: Json[] }).redirects;

  beforeAll(async () => {
    app = await startCatalogApp({ slug: 'redirect-export' });
    channel = await app.seedChannel('BA', 'BAM');
    await app.inEnvironment(async () => {
      await db
        .insert(schema.storeSettings)
        .values({
          environment_id: app.env.id,
          store_name: 'Shop',
          default_country: 'BA',
          timezone: 'Europe/Sarajevo',
        })
        .onConflictDoNothing();
      await db
        .update(schema.channel)
        .set({
          status: 'active',
          storefront_base_url: 'https://shop.example.com',
          url_templates: { category: '{base_url}/kategorija/{category_path}' },
        })
        .where(sql`${schema.channel.id} = ${channel.uuid}`);
      await db
        .insert(schema.environmentLocale)
        .values([{ locale: 'sr', sort_order: 1 }])
        .onConflictDoNothing();
      for (const locale of ['en', 'sr']) {
        await db
          .insert(schema.channelLocale)
          .values({ environment_id: app.env.id, channel_id: channel.uuid, locale })
          .onConflictDoNothing();
      }
    });
    editor = await app.seedKey([
      'seo:read',
      'seo:write',
      'exports:run',
      'categories:read',
      'categories:write',
    ]);
  }, 120_000);
  afterAll(() => app.stop());

  it('writes the rules that apply now, entities as their paths, one per language prefix', async () => {
    const shoes = (await app.call(editor, 'POST', '/category', { name: 'Shoes', slug: 'shoes' }))
      .body['id'] as string;
    const hidden = (
      await app.call(editor, 'POST', '/category', {
        name: 'Hidden',
        slug: 'hidden',
        is_visible: false,
      })
    ).body['id'] as string;
    const base = { target_type: 'path', target_path: '/new' };
    await create({ ...base, source_path: '/blog', match_type: 'prefix', target_path: '/news' });
    await create({
      source_path: '/c/boots',
      target_type: 'entity',
      target_entity: { type: 'category', id: shoes },
    });
    await create({
      source_path: '/was-hidden',
      target_type: 'entity',
      target_entity: { type: 'category', id: hidden },
      locale: 'en',
    });
    await create({ ...base, source_path: '/later', starts_at: '2099-01-01T00:00:00.000Z' });
    await create({ source_path: '/ended', target_type: 'none', status_code: 410, locale: 'sr' });

    const rules = (await rulesOf()).map(({ match, source, target, status }) =>
      [match, source, target, status].join(' '),
    );
    expect(rules.slice(0, 6).sort()).toEqual(
      [
        // The stored form and the channel's own form of a category path.
        'exact /c/boots /kategorija/shoes 301',
        'exact /kategorija/boots /kategorija/shoes 301',
        'exact /sr/c/boots /sr/kategorija/shoes 301',
        'exact /sr/kategorija/boots /sr/kategorija/shoes 301',
        'exact /sr/ended  410',
        // A target that is not visible leads home, for now.
        'exact /was-hidden / 302',
      ].sort(),
    );
    expect(rules.slice(6)).toEqual([
      'prefix /blog /news/{suffix} 301',
      'prefix /sr/blog /sr/news/{suffix} 301',
    ]);

    const file = await exported('vercel');
    expect(file).toMatchObject({ filename: 'vercel.json', rules: 7, truncated: false });
    expect(file['skipped']).toMatchObject([{ source_path: '/sr/ended', reason: 'gone' }]);
  });

  it('needs seo:read and exports:run', async () => {
    const reader = await app.seedKey(['seo:read']);
    const refused = await app.call(reader, 'GET', '/url-redirect/export-edge?format=json');
    expect(refused.status).toBe(403);
    expect(errorOf(refused)?.code).toBe('PERMISSION_DENIED');
  });
});
