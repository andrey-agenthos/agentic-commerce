import { decodePublicId } from '@commerce/contracts';
import { db, newId, runInScope, schema, sql } from '@commerce/db';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { generateToken } from '../src/api-keys/token.js';
import { pagePath, pageState } from '../src/content/pages.js';
import {
  errorOf,
  startCatalogApp,
  uniqueName,
  type CatalogApp,
  type Json,
} from './support/catalog-app.js';

/** F21.3 pages (MVP part): page types, pages, publication, translations, Storefront page.get/list. */

type PageBody = Json & {
  id: string;
  slug: string;
  path: string | null;
  state: string;
  status: string;
  warnings: { code: string; field?: string }[];
  version: number;
};

let app: CatalogApp;
let editor: string;
let publisher: string;
let pk: string;
let pl: { uuid: string; id: string };
let de: { uuid: string; id: string };
let info: { id: string; slug: string };

const hour = 3_600_000;
const at = (offset: number) => new Date(Date.now() + offset).toISOString();
const paragraph = (text: string) => ({
  blocks: [{ type: 'paragraph', data: { text } }],
});
const store = (url: string) => app.call(pk, 'GET', url, undefined, 'storefront');

async function pageType(body: Json): Promise<{ id: string; slug: string }> {
  const made = await app.call(publisher, 'POST', '/page-type', body);
  expect(made.status, JSON.stringify(made.body)).toBe(201);
  return made.body as { id: string; slug: string };
}
async function page(body: Json, key = publisher): Promise<PageBody> {
  const made = await app.call(key, 'POST', '/page', { page_type_id: info.id, ...body });
  expect(made.status, JSON.stringify(made.body)).toBe(201);
  return made.body as PageBody;
}

beforeAll(async () => {
  app = await startCatalogApp({ slug: 'content-pages' });
  pl = await app.seedChannel('PL', 'PLN');
  de = await app.seedChannel('DE', 'EUR');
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
      .set({ status: 'active' })
      .where(sql`${schema.channel.id} in (${pl.uuid}, ${de.uuid})`);
    await db
      .insert(schema.environmentLocale)
      .values([{ locale: 'sr', sort_order: 1 }])
      .onConflictDoNothing();
    for (const channel of [pl.uuid, de.uuid]) {
      for (const locale of ['en', 'sr']) {
        await db
          .insert(schema.channelLocale)
          .values({ environment_id: app.env.id, channel_id: channel, locale })
          .onConflictDoNothing();
      }
    }
  });
  editor = await app.seedKey(['pages:read', 'pages:write', 'page_types:read']);
  publisher = await app.seedKey([
    'pages:read',
    'pages:write',
    'pages:publish',
    'pages:delete',
    'page_types:read',
    'page_types:write',
    'page_types:delete',
    'translations:write',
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
  info = await pageType({ name: 'Information page', url_prefix: '' });
}, 120_000);
afterAll(() => app.stop());

describe('page paths and states (§8.3.1, §7.1)', () => {
  const type = {
    is_routable: true,
    url_prefix: 'help',
    url_prefix_translations: { sr: 'pomoc' },
    nested_urls: true,
  } as unknown as Parameters<typeof pagePath>[0];

  it('builds root, prefixed, localized and nested paths', () => {
    expect(pagePath({ ...type, url_prefix: '', nested_urls: false }, ['about'])).toBe('/about');
    expect(pagePath(type, ['faq', 'returns'])).toBe('/help/faq/returns');
    expect(pagePath(type, ['faq'], 'sr')).toBe('/pomoc/faq');
    expect(pagePath({ ...type, is_routable: false, url_prefix: null }, ['x'])).toBeNull();
  });

  it('derives scheduled and expired from the dates', () => {
    const now = new Date();
    const base = { status: 'published' as const, deleted_at: null, unpublish_at: null };
    expect(pageState({ ...base, published_at: new Date(now.getTime() + hour) }, now)).toBe(
      'scheduled',
    );
    expect(
      pageState(
        {
          ...base,
          published_at: new Date(now.getTime() - 2 * hour),
          unpublish_at: new Date(now.getTime() - hour),
        },
        now,
      ),
    ).toBe('expired');
    expect(pageState({ ...base, status: 'draft', published_at: null }, now)).toBe('draft');
  });
});

describe('page types (F21 §9.1)', () => {
  it('keeps routable prefixes unique and away from reserved segments', async () => {
    await pageType({ name: uniqueName('Guides'), url_prefix: 'guides' });
    const clash = await app.call(publisher, 'POST', '/page-type', {
      name: uniqueName('Guides again'),
      url_prefix: 'guides',
    });
    expect(clash.status).toBe(409);
    expect(errorOf(clash)).toMatchObject({ code: 'URL_PREFIX_CONFLICT', field: 'url_prefix' });
    const reserved = await app.call(publisher, 'POST', '/page-type', {
      name: uniqueName('Products'),
      url_prefix: 'products',
    });
    expect(errorOf(reserved)).toMatchObject({ code: 'SLUG_RESERVED', field: 'url_prefix' });
    const unroutable = await app.call(publisher, 'POST', '/page-type', {
      name: uniqueName('Size guide'),
      is_routable: false,
    });
    expect(unroutable.status).toBe(201);
    expect(unroutable.body).toMatchObject({ is_routable: false, url_prefix: null });
    expect((await app.eventsOf('page_type.created')).length).toBeGreaterThanOrEqual(2);
  });

  it('refuses to delete a type with pages unless delete_pages', async () => {
    const type = await pageType({ name: uniqueName('Temporary'), url_prefix: 'temporary' });
    await app.call(publisher, 'POST', '/page', { page_type_id: type.id, title: 'Old news' });
    const refused = await app.call(publisher, 'DELETE', `/page-type/${type.id}`);
    expect(refused.status).toBe(409);
    expect(errorOf(refused)).toMatchObject({ code: 'DEPENDENCY', details: { pages: 1 } });
    const deleted = await app.call(publisher, 'DELETE', `/page-type/${type.id}`, {
      delete_pages: true,
    });
    expect(deleted.status, JSON.stringify(deleted.body)).toBe(200);
    expect(deleted.body).toMatchObject({ deleted: true, pages_trashed: 1 });
  });
});

describe('pages (F21 §9.2)', () => {
  it('drafts a page from a markdown outline (F21.15 content_draft_page)', async () => {
    const made = await app.call(publisher, 'POST', '/content/draft-page', {
      page_type_id: info.id,
      title: uniqueName('Returns'),
      outline: '## How to return\n\nWithin **14 days**.\n\n- Pack it\n- Send it',
    });
    expect(made.status, JSON.stringify(made.body)).toBe(201);
    expect(made.body).toMatchObject({ status: 'draft' });
    const blocks = (made.body['content'] as { blocks: { type: string; data: unknown }[] }).blocks;
    expect(blocks.map((block) => block.type)).toEqual(['header', 'paragraph', 'list']);
    expect(blocks[1]?.data).toMatchObject({ text: 'Within <b>14 days</b>.' });
  });

  it('AC-F21-06: strips scripts with a warning and rejects unknown and disallowed blocks', async () => {
    const made = await page({
      title: uniqueName('Delivery'),
      content: paragraph('Fast <script>alert(1)</script>delivery'),
    });
    expect(made.warnings.map((w) => w.code)).toContain('CONTENT_STRIPPED');
    expect(JSON.stringify(made['content'])).not.toContain('script');
    expect(made.word_count).toBeGreaterThan(0);
    const unknown = await app.call(publisher, 'POST', '/page', {
      page_type_id: info.id,
      title: uniqueName('Bad'),
      content: { blocks: [{ type: 'hologram', data: {} }] },
    });
    expect(unknown.status).toBe(422);
    expect(errorOf(unknown)).toMatchObject({
      code: 'BLOCK_TYPE_UNKNOWN',
      field: 'content.blocks[0].type',
    });
    const html = await app.call(publisher, 'POST', '/page', {
      page_type_id: info.id,
      title: uniqueName('Raw'),
      content: { blocks: [{ type: 'html', data: { html: '<b>x</b>' } }] },
    });
    expect(html.status).toBeGreaterThanOrEqual(400);
  });

  it('derives the slug from the title and keeps root pages off reserved segments', async () => {
    const made = await page({ title: 'O nama' });
    expect(made).toMatchObject({ slug: 'o-nama', path: '/o-nama', state: 'draft' });
    const reserved = await app.call(publisher, 'POST', '/page', {
      page_type_id: info.id,
      title: 'Products',
      slug: 'products',
    });
    expect(errorOf(reserved)).toMatchObject({ code: 'SLUG_RESERVED', field: 'slug' });
    const duplicate = await app.call(publisher, 'POST', '/page', {
      page_type_id: info.id,
      title: 'Again',
      slug: 'o-nama',
    });
    expect(duplicate.status).toBe(409);
    expect(errorOf(duplicate)).toMatchObject({ code: 'UNIQUE', field: 'slug' });
  });

  it('AC-F21-32: publishing needs pages:publish', async () => {
    const draft = await page({ title: uniqueName('Draft') }, editor);
    const refused = await app.call(editor, 'PATCH', `/page/${draft.id}`, { status: 'published' });
    expect(refused.status).toBe(403);
    expect(errorOf(refused)?.code).toBe('PERMISSION_DENIED');
    const created = await app.call(editor, 'POST', '/page', {
      page_type_id: info.id,
      title: uniqueName('Live'),
      status: 'published',
    });
    expect(created.status).toBe(403);
    const edited = await app.call(editor, 'PATCH', `/page/${draft.id}`, { excerpt: 'Short' });
    expect(edited.status).toBe(200);
  });

  it('publishes, schedules and expires; the Storefront sees only visible pages (AC-F21-03, 04)', async () => {
    const live = await page({ title: uniqueName('Terms'), content: paragraph('Terms text') });
    const published = await app.call(publisher, 'POST', `/page/${live.id}/publish`, {});
    expect(published.status, JSON.stringify(published.body)).toBe(200);
    expect(published.body).toMatchObject({ status: 'published', state: 'published' });
    expect(published.body['first_published_at']).not.toBeNull();
    const events = (await app.eventsOf('page.published')).filter(
      (event) => (event.data as { page_id: string }).page_id === live.id,
    );
    expect(events).toHaveLength(1);
    const seen = await store(`/page?slug=${live.slug}&channel=${pl.id}`);
    expect(seen.status, JSON.stringify(seen.body)).toBe(200);
    expect(seen.body).toMatchObject({ id: live.id, path: `/${live.slug}`, locale: 'en' });
    expect(seen.body['content_html']).toBeUndefined();
    // §8.1.5 HTML rendering and asset expansion (F21.11).
    const html = await store(
      `/page?slug=${live.slug}&channel=${pl.id}&content_format=html&expand_assets=true`,
    );
    expect(html.status, JSON.stringify(html.body)).toBe(200);
    expect(html.body['content_html']).toContain('<p>Terms text</p>');
    expect(html.body['assets']).toEqual([]);
    // A page without content has nothing to render.
    const bare = await page({ title: uniqueName('Store') });
    await app.call(publisher, 'POST', `/page/${bare.id}/publish`, {});
    const empty = await store(
      `/page?slug=${bare.slug}&channel=${pl.id}&content_format=html&expand_assets=true`,
    );
    expect(empty.status, JSON.stringify(empty.body)).toBe(200);
    expect(empty.body['content_html'] ?? null).toBeNull();
    expect(empty.body['assets']).toEqual([]);

    const later = await page({ title: uniqueName('Black Friday') });
    const scheduled = await app.call(publisher, 'POST', `/page/${later.id}/publish`, {
      published_at: at(hour),
    });
    expect(scheduled.body['state']).toBe('scheduled');
    expect((await store(`/page?slug=${later.slug}&channel=${pl.id}`)).status).toBe(404);

    const gone = await page({ title: uniqueName('Old promo') });
    await app.call(publisher, 'POST', `/page/${gone.id}/publish`, { published_at: at(-2 * hour) });
    await app.inEnvironment(() =>
      db
        .update(schema.page)
        .set({ unpublish_at: new Date(Date.now() - hour) })
        .where(sql`${schema.page.slug} = ${gone.slug}`),
    );
    const expired = await app.call(publisher, 'GET', `/page/${gone.id}`);
    expect(expired.body['state']).toBe('expired');
    expect((await store(`/page?slug=${gone.slug}&channel=${pl.id}`)).status).toBe(404);

    const back = await app.call(publisher, 'POST', `/page/${live.id}/unpublish`, {});
    expect(back.body).toMatchObject({ status: 'draft', state: 'draft' });
    expect((await store(`/page?slug=${live.slug}&channel=${pl.id}`)).status).toBe(404);
    const unpublished = (await app.eventsOf('page.unpublished')).filter(
      (event) => (event.data as { page_id: string }).page_id === live.id,
    );
    expect(unpublished[0]?.data).toMatchObject({ reason: 'unpublished' });
  });

  it('AC-F21-05: a page of selected channels is not found in another channel', async () => {
    const only = await page({
      title: uniqueName('Polish shipping'),
      channel_visibility: 'selected',
      channel_ids: [pl.id],
      status: 'published',
    });
    expect((await store(`/page?id=${only.id}&channel=${pl.id}`)).status).toBe(200);
    expect((await store(`/page?id=${only.id}&channel=${de.id}`)).status).toBe(404);
    const missing = await app.call(publisher, 'POST', '/page', {
      page_type_id: info.id,
      title: uniqueName('No channel'),
      channel_visibility: 'selected',
    });
    expect(errorOf(missing)).toMatchObject({ code: 'REQUIRED', field: 'channel_ids' });
  });

  it('translates a page; the Storefront resolves the translated slug and lists alternates', async () => {
    const made = await page({
      title: 'Payment',
      slug: uniqueName('payment').replace(' ', '-'),
      content: paragraph('How to pay'),
      status: 'published',
    });
    const translated = await app.call(publisher, 'POST', `/page/${made.id}/translate`, {
      locale: 'sr',
      title: 'Plaćanje',
      slug: `${made.slug}-sr`,
      content: paragraph('Kako platiti'),
    });
    expect(translated.status, JSON.stringify(translated.body)).toBe(200);
    expect(translated.body).toMatchObject({ locale: 'sr', title: 'Plaćanje', is_outdated: false });
    const shown = await store(`/page?slug=${made.slug}-sr&locale=sr&channel=${pl.id}`);
    expect(shown.status, JSON.stringify(shown.body)).toBe(200);
    expect(shown.body).toMatchObject({ id: made.id, title: 'Plaćanje', locale: 'sr' });
    expect(shown.body['alternates']).toEqual([
      { locale: 'en', slug: made.slug, path: `/${made.slug}` },
      { locale: 'sr', slug: `${made.slug}-sr`, path: `/${made.slug}-sr` },
    ]);
    const admin = await app.call(publisher, 'GET', `/page/${made.id}`);
    expect((admin.body['translations'] as Json[])[0]).toMatchObject({ locale: 'sr' });
    const notEnabled = await app.call(publisher, 'POST', `/page/${made.id}/translate`, {
      locale: 'fr',
      title: 'Paiement',
    });
    expect(errorOf(notEnabled)).toMatchObject({ field: 'locale' });
  });

  it('nests pages of a hierarchical type and refuses cycles', async () => {
    const help = await pageType({
      name: uniqueName('Help'),
      url_prefix: 'help',
      is_hierarchical: true,
      nested_urls: true,
    });
    const parent = (
      await app.call(publisher, 'POST', '/page', { page_type_id: help.id, title: 'Orders' })
    ).body as PageBody;
    const child = (
      await app.call(publisher, 'POST', '/page', {
        page_type_id: help.id,
        title: 'Returns',
        parent_page_id: parent.id,
      })
    ).body as PageBody;
    expect(child.path).toBe('/help/orders/returns');
    const cycle = await app.call(publisher, 'PATCH', `/page/${parent.id}`, {
      parent_page_id: child.id,
    });
    expect(errorOf(cycle)).toMatchObject({ code: 'PAGE_CYCLE', field: 'parent_page_id' });
    const otherType = await app.call(publisher, 'PATCH', `/page/${child.id}`, {
      parent_page_id: (await page({ title: uniqueName('Root') })).id,
    });
    expect(errorOf(otherType)).toMatchObject({ field: 'parent_page_id' });
    const deleting = await app.call(publisher, 'DELETE', `/page/${parent.id}`);
    expect(errorOf(deleting)).toMatchObject({
      code: 'CONFIRMATION_REQUIRED',
      details: { affected: { child_pages: 1 } },
    });
  });

  it('narrows the list by states, channel, dates, language and audit issues (§12.3)', async () => {
    const type = await pageType({ name: uniqueName('Lists'), url_prefix: 'lists' });
    const make = async (extra: Json) => {
      const made = await app.call(publisher, 'POST', '/page', {
        page_type_id: type.id,
        title: uniqueName('Listed'),
        ...extra,
      });
      expect(made.status, JSON.stringify(made.body)).toBe(201);
      return made.body as { id: string };
    };
    const draft = await make({});
    const live = await make({ status: 'published' });
    const german = await make({
      status: 'published',
      channel_visibility: 'selected',
      channel_ids: [de.id],
    });
    const ids = async (params: Record<string, unknown>, ...filters: Json[]) => {
      const query = new URLSearchParams({
        filter: JSON.stringify({ and: [{ page_type_id: { eq: type.id } }, ...filters] }),
      });
      for (const [key, value] of Object.entries(params)) query.set(key, String(value));
      const found = await app.call(publisher, 'GET', `/page?${query.toString()}`);
      expect(found.status, JSON.stringify(found.body)).toBe(200);
      return (found.body as { items: { id: string }[] }).items.map((item) => item.id).sort();
    };
    const sorted = (...pages: { id: string }[]) => pages.map((page) => page.id).sort();

    expect(await ids({ state: 'published' })).toEqual(sorted(live, german));
    expect(await ids({ state: 'draft,published' })).toEqual(sorted(draft, live, german));
    expect(await ids({ state: 'draft,archived' })).toEqual(sorted(draft));
    expect(await ids({ channel: pl.id })).toEqual(sorted(draft, live));
    expect(await ids({ channel: `${pl.id},${de.id}` })).toEqual(sorted(draft, live, german));
    const hourAgo = new Date(Date.now() - hour).toISOString();
    expect(await ids({}, { published_at: { gte: hourAgo } })).toEqual(sorted(live, german));
    expect(await ids({}, { published_at: { is_null: true } })).toEqual(sorted(draft));

    const translated = await app.call(publisher, 'POST', `/page/${live.id}/translate`, {
      locale: 'sr',
      title: 'Lista',
    });
    expect(translated.status, JSON.stringify(translated.body)).toBe(200);
    expect(await ids({ missing_translation: 'sr' })).toEqual(sorted(draft, german));
    expect(await ids({ missing_translation: 'sr,hr' })).toEqual(sorted(draft, live, german));

    await app.inEnvironment(async () => {
      const [run] = await db
        .insert(schema.seoAuditRun)
        .values({ trigger: 'manual', status: 'completed' })
        .returning();
      await db.insert(schema.seoAuditIssue).values({
        fingerprint: 'page-list-test',
        code: 'THIN_CONTENT',
        severity: 'info',
        entity_type: 'page',
        entity_id: decodePublicId('pag', live.id) ?? '',
        entity_label: 'Listed',
        details: {},
        details_hash: '',
        first_seen_run_id: run?.id ?? '',
        last_seen_run_id: run?.id ?? '',
        first_seen_at: new Date(),
        last_seen_at: new Date(),
      });
    });
    expect(await ids({ has_audit_issues: true })).toEqual(sorted(live));
    expect(await ids({ has_audit_issues: false })).toEqual(sorted(draft, german));
    const counted = async (id: string) =>
      (await app.call(publisher, 'GET', `/page/${id}`)).body['seo_issues'];
    expect(await counted(live.id)).toEqual({ error: 0, warning: 0, info: 1 });
    expect(await counted(draft.id)).toEqual({ error: 0, warning: 0, info: 0 });
  });

  it('orders pages and moves them under each other, all or nothing (§9.2)', async () => {
    const type = await pageType({
      name: uniqueName('Guide'),
      url_prefix: 'guide',
      is_hierarchical: true,
      nested_urls: true,
    });
    const make = async (title: string, parent?: string) =>
      (
        await app.call(publisher, 'POST', '/page', {
          page_type_id: type.id,
          title,
          ...(parent === undefined ? {} : { parent_page_id: parent }),
        })
      ).body as PageBody;
    const [one, two, three] = [await make('One'), await make('Two'), await make('Three')];
    const reorder = (moves: Json[]) => app.call(editor, 'POST', '/page/reorder', { moves });
    const read = async (id: string) => (await app.call(editor, 'GET', `/page/${id}`)).body;

    const moved = await reorder([
      { id: three.id, sort: 0 },
      { id: one.id, sort: 1 },
      { id: two.id, sort: 0, parent_page_id: one.id },
    ]);
    expect(moved.status, JSON.stringify(moved.body)).toBe(200);
    expect(moved.body).toEqual({ moved: 3 });
    expect(await read(two.id)).toMatchObject({ parent_page_id: one.id, path: '/guide/one/two' });
    const listed = await app.call(
      editor,
      'GET',
      `/page?sort=${encodeURIComponent('[{"field":"sort","direction":"asc"}]')}&filter=${encodeURIComponent(
        JSON.stringify({
          and: [{ page_type_id: { eq: type.id } }, { parent_page_id: { is_null: true } }],
        }),
      )}`,
    );
    expect(listed.status, JSON.stringify(listed.body)).toBe(200);
    expect((listed.body['items'] as { id: string }[]).map((item) => item.id)).toEqual([
      three.id,
      one.id,
    ]);

    const cycle = await reorder([
      { id: three.id, sort: 9 },
      { id: one.id, sort: 0, parent_page_id: two.id },
    ]);
    expect(errorOf(cycle)).toMatchObject({ code: 'PAGE_CYCLE', field: 'moves[1].parent_page_id' });
    expect(await read(three.id)).toMatchObject({ sort: 0 });

    // One › two would be at levels five and six.
    let deep = await make('Level 1');
    for (const level of [2, 3, 4]) deep = await make(`Level ${String(level)}`, deep.id);
    const tooDeep = await reorder([{ id: one.id, sort: 0, parent_page_id: deep.id }]);
    expect(errorOf(tooDeep)).toMatchObject({ code: 'PAGE_DEPTH_EXCEEDED' });
  });

  it('archives pages and sets their channels in bulk', async () => {
    const live = await page({ title: uniqueName('Archived'), status: 'published' });
    const draft = await page({ title: uniqueName('Channels') });
    const archive = { ids: [live.id] };
    expect((await app.call(editor, 'POST', '/page/bulk-archive', archive)).status).toBe(403);
    expect((await app.call(publisher, 'POST', '/page/bulk-archive', archive)).body).toEqual({
      done: 1,
      errors: [],
    });
    expect((await app.call(editor, 'GET', `/page/${live.id}`)).body).toMatchObject({
      state: 'archived',
    });
    const channels = (body: Json) =>
      app.call(editor, 'POST', '/page/bulk-set-channels', { ids: [draft.id], ...body });
    expect(
      (await channels({ channel_visibility: 'selected', channel_ids: [de.id] })).body,
    ).toMatchObject({ done: 1 });
    expect((await app.call(editor, 'GET', `/page/${draft.id}`)).body).toMatchObject({
      channel_visibility: 'selected',
      channel_ids: [de.id],
    });
    expect(
      (await channels({ channel_visibility: 'selected', channel_ids: [] })).body,
    ).toMatchObject({ done: 0, errors: [{ id: draft.id, code: 'REQUIRED' }] });
  });

  it('publishes, unpublishes and trashes pages in bulk, each on its own (§9.2)', async () => {
    const type = await pageType({
      name: uniqueName('Bulk'),
      url_prefix: 'bulk',
      is_hierarchical: true,
    });
    const make = async (extra: Json = {}) =>
      (
        (
          await app.call(publisher, 'POST', '/page', {
            page_type_id: type.id,
            title: uniqueName('Bulk'),
            ...extra,
          })
        ).body as { id: string }
      ).id;
    const parent = await make();
    const child = await make({ parent_page_id: parent });
    const other = await make();
    const below = await make({ parent_page_id: other });
    const bulk = (action: string, ids: string[], key = publisher) =>
      app.call(key, 'POST', `/page/bulk-${action}`, { ids });

    expect((await bulk('publish', [parent], editor)).status).toBe(403);
    const missing = 'pag_01hzzzzzzzzzzzzzzzzzzzzzzz';
    expect((await bulk('publish', [parent, child, missing])).body).toMatchObject({
      done: 2,
      errors: [{ id: missing, code: 'NOT_FOUND' }],
    });
    expect((await bulk('unpublish', [parent, other])).body).toMatchObject({
      done: 1,
      errors: [{ id: other, code: 'STATE_TRANSITION' }],
    });
    // The parent goes with its child; one whose child is not selected stays.
    expect((await bulk('delete', [parent, child, other])).body).toMatchObject({
      done: 2,
      errors: [{ id: other, code: 'CONFIRMATION_REQUIRED' }],
    });
    expect((await app.call(publisher, 'GET', `/page/${below}`)).body).toMatchObject({
      state: 'draft',
    });
  });

  it('trashes and restores pages; lists by state and the Storefront lists a type', async () => {
    const type = await pageType({ name: uniqueName('Stores'), url_prefix: 'stores' });
    const a = (
      await app.call(publisher, 'POST', '/page', {
        page_type_id: type.id,
        title: 'Sarajevo',
        status: 'published',
        published_at: at(-2 * hour),
      })
    ).body as PageBody;
    await app.call(publisher, 'POST', '/page', {
      page_type_id: type.id,
      title: 'Banja Luka',
      status: 'published',
      published_at: at(-hour),
    });
    const listed = await store(`/pages?page_type=${type.slug}&channel=${pl.id}`);
    expect(listed.status, JSON.stringify(listed.body)).toBe(200);
    const items = listed.body['items'] as { title: string; path: string; content?: unknown }[];
    expect(items.map((item) => item.title)).toEqual(['Banja Luka', 'Sarajevo']);
    expect(items[1]).toMatchObject({ path: '/stores/sarajevo' });
    expect(items[0]).not.toHaveProperty('content');

    const trashed = await app.call(publisher, 'DELETE', `/page/${a.id}`);
    expect(trashed.body).toMatchObject({ trashed: true });
    expect((await store(`/page?id=${a.id}&channel=${pl.id}`)).status).toBe(404);
    const inTrash = await app.call(publisher, 'GET', '/page?state=trashed');
    expect((inTrash.body['items'] as { id: string }[]).map((item) => item.id)).toContain(a.id);
    expect((await app.eventsOf('page.deleted')).length).toBeGreaterThan(0);
    const restored = await app.call(publisher, 'POST', `/page/${a.id}/restore`, {});
    expect(restored.status, JSON.stringify(restored.body)).toBe(200);
    expect(restored.body).toMatchObject({ status: 'draft', deleted_at: null });
  });
});

describe('redirects of pages (F21.6: BR-F21-04, -05, -10, -43–45)', () => {
  const make = async (type: string, title: string, extra: Json = {}) => {
    const made = await app.call(publisher, 'POST', '/page', {
      page_type_id: type,
      title,
      status: 'published',
      published_at: at(-hour),
      ...extra,
    });
    expect(made.status, JSON.stringify(made.body)).toBe(201);
    return made.body as PageBody;
  };
  const change = async (id: string, body: Json) => {
    const found = await app.call(publisher, 'PATCH', id, body);
    expect(found.status, JSON.stringify(found.body)).toBe(200);
  };
  const remove = async (url: string, body?: Json) => {
    const found = await app.call(publisher, 'DELETE', url, body);
    expect(found.status, JSON.stringify(found.body)).toBeLessThan(300);
  };
  const lookup = async (path: string, locale?: string) => {
    const found = await store(
      `/redirect?path=${encodeURIComponent(path)}&channel=${pl.id}${locale ? `&locale=${locale}` : ''}`,
    );
    expect(found.status, JSON.stringify(found.body)).toBe(200);
    const redirect = found.body['redirect'] as { status: number; location: string | null } | null;
    return redirect && [redirect.status, redirect.location];
  };
  const behave = (page: string) =>
    app.inEnvironment(() =>
      db
        .insert(schema.seoSettings)
        .values({ environment_id: app.env.id, deleted_entity_behavior: { page } as never })
        .onConflictDoUpdate({
          target: schema.seoSettings.environment_id,
          set: { deleted_entity_behavior: { page } },
        }),
    );

  it('follows a renamed page and the pages under it, and takes a path back', async () => {
    const type = await pageType({
      name: uniqueName('Coaching'),
      url_prefix: 'coaching',
      is_hierarchical: true,
      nested_urls: true,
    });
    const parent = await make(type.id, 'Training');
    await make(type.id, 'Squat', { parent_page_id: parent.id });
    await change(`/page/${parent.id}`, { slug: 'workouts' });
    expect(await lookup('/coaching/training')).toEqual([301, '/coaching/workouts']);
    expect(await lookup('/coaching/training/squat')).toEqual([301, '/coaching/workouts/squat']);
    await change(`/page/${parent.id}`, { slug: 'training' });
    expect(await lookup('/coaching/training')).toBeNull();
    expect(await lookup('/coaching/workouts')).toEqual([301, '/coaching/training']);

    // A draft was never public.
    const draft = await make(type.id, 'Draft', { status: 'draft', published_at: null });
    await change(`/page/${draft.id}`, { slug: 'other-draft' });
    expect(await lookup('/coaching/draft')).toBeNull();

    await change(`/page-type/${type.id}`, { nested_urls: false });
    expect(await lookup('/coaching/training/squat')).toEqual([301, '/coaching/squat']);
  });

  it('follows a changed translated slug in its locale', async () => {
    const type = await pageType({ name: uniqueName('Blog'), url_prefix: 'blog-sr' });
    const post = await make(type.id, 'Protein');
    const translate = async (slug: string) => {
      const found = await app.call(publisher, 'POST', `/page/${post.id}/translate`, {
        locale: 'sr',
        slug,
      });
      expect(found.status, JSON.stringify(found.body)).toBeLessThan(300);
    };
    await translate('proteini');
    await translate('proteini-vodic');
    expect(await lookup('/blog-sr/proteini', 'sr')).toEqual([301, '/sr/blog-sr/proteini-vodic']);
  });

  it('applies deleted_entity_behavior.page and keeps the rules of the merchant', async () => {
    const type = await pageType({
      name: uniqueName('Help'),
      url_prefix: 'support',
      is_hierarchical: true,
      nested_urls: true,
    });
    const gone = await make(type.id, 'Gone');
    await remove(`/page/${gone.id}`);
    expect(await lookup('/support/gone')).toEqual([410, null]);
    // Back from the trash: published again, its path answers itself.
    await app.call(publisher, 'POST', `/page/${gone.id}/restore`, {});
    const published = await app.call(publisher, 'POST', `/page/${gone.id}/publish`, {});
    expect(published.status, JSON.stringify(published.body)).toBe(200);
    expect(await lookup('/support/gone')).toBeNull();

    await behave('redirect_parent');
    const parent = await make(type.id, 'Parcels');
    const child = await make(type.id, 'Sending back', { parent_page_id: parent.id });
    await change(`/page/${child.id}`, { slug: 'returning' });
    await remove(`/page/${child.id}`);
    expect(await lookup('/support/parcels/returning')).toEqual([301, '/support/parcels']);
    expect(await lookup('/support/parcels/sending-back')).toEqual([301, '/support/parcels']);

    await app.inEnvironment(() =>
      db.insert(schema.urlRedirect).values({
        environment_id: app.env.id,
        source_path: '/support/parcels',
        source_path_normalized: '/support/parcels',
        target_type: 'path',
        target_path: '/contact',
      }),
    );
    await remove(`/page/${parent.id}`);
    expect(await lookup('/support/parcels')).toEqual([301, '/contact']);

    await behave('none');
    const quiet = await make(type.id, 'Quiet');
    await remove(`/page/${quiet.id}`);
    expect(await lookup('/support/quiet')).toBeNull();
  });

  it('moves a type to another prefix with one rule, and back', async () => {
    const type = await pageType({ name: uniqueName('News'), url_prefix: 'news' });
    await make(type.id, 'Opening');
    await change(`/page-type/${type.id}`, { url_prefix: 'novosti' });
    expect(await lookup('/news/opening')).toEqual([301, '/novosti/opening']);
    await change(`/page-type/${type.id}`, { url_prefix: 'news' });
    expect(await lookup('/news/opening')).toBeNull();
    expect(await lookup('/novosti/opening')).toEqual([301, '/news/opening']);

    // Without a prefix before, each page gets its own rule.
    await make(info.id, 'Imprint page');
    await change(`/page-type/${info.id}`, { url_prefix: 'legal' });
    expect(await lookup('/imprint-page')).toEqual([301, '/legal/imprint-page']);
    expect(await lookup('/something-else')).toBeNull();
  });

  it('answers for pages whose type loses its URLs or is deleted', async () => {
    await behave('gone');
    const type = await pageType({ name: uniqueName('Events'), url_prefix: 'events' });
    await make(type.id, 'Marathon');
    await change(`/page-type/${type.id}`, { is_routable: false, confirm_url_loss: true });
    expect(await lookup('/events/marathon')).toEqual([410, null]);
    await change(`/page-type/${type.id}`, { is_routable: true, url_prefix: 'events' });
    expect(await lookup('/events/marathon')).toBeNull();
    await remove(`/page-type/${type.id}`, { delete_pages: true });
    expect(await lookup('/events/marathon')).toEqual([410, null]);
  });
});

describe('preview tokens (F21.3: AC-F21-29)', () => {
  const token = async (id: string, body: Json = {}) => {
    const made = await app.call(editor, 'POST', `/page/${id}/preview-token`, {
      channel_id: pl.id,
      ...body,
    });
    expect(made.status, JSON.stringify(made.body)).toBe(200);
    return made.body as { token: string; preview_url: string | null; expires_at: string };
  };
  const read = (query: string, preview: string, channel = pl.id) =>
    store(`/page?${query}&channel=${channel}&preview_token=${encodeURIComponent(preview)}`);

  it('shows a draft at its address only with its token, until the secret is rotated', async () => {
    await app.inEnvironment(() =>
      db
        .update(schema.channel)
        .set({ storefront_base_url: 'https://shop.example.com' })
        .where(sql`${schema.channel.id} = ${pl.uuid}`),
    );
    const type = await pageType({
      name: uniqueName('Landing'),
      url_prefix: 'landing',
      is_hierarchical: true,
      nested_urls: true,
    });
    const make = async (title: string, extra: Json = {}) =>
      (
        await app.call(publisher, 'POST', '/page', {
          page_type_id: type.id,
          title,
          content: paragraph('Soon'),
          ...extra,
        })
      ).body as PageBody;
    const parent = await make('Spring');
    const draft = await make('Spring sale', { parent_page_id: parent.id });
    const made = await token(draft.id);
    const url = new URL(made.preview_url ?? '');
    expect(`${url.origin}${url.pathname}`).toBe(
      'https://shop.example.com/landing/spring/spring-sale',
    );
    expect(url.searchParams.get('preview_token')).toBe(made.token);

    expect((await store(`/page?slug=${draft.slug}&channel=${pl.id}`)).status).toBe(404);
    const shown = await read(`slug=${draft.slug}`, made.token);
    expect(shown.status, JSON.stringify(shown.body)).toBe(200);
    expect(shown.body).toMatchObject({ id: draft.id, path: '/landing/spring/spring-sale' });
    const route = await store(
      `/route?path=${encodeURIComponent(url.pathname)}&channel=${pl.id}&preview_token=${made.token}`,
    );
    expect(route.body).toMatchObject({ type: 'entity', entity: { type: 'page', id: draft.id } });

    // The token opens its own page in its own channel, nothing else.
    expect((await read(`id=${parent.id}`, made.token)).status).toBe(404);
    expect(errorOf(await read(`id=${draft.id}`, made.token, de.id))).toMatchObject({
      code: 'INVALID_PREVIEW_TOKEN',
      details: { reason: 'channel' },
    });
    expect(errorOf(await read(`id=${draft.id}`, `${made.token}x`))?.code).toBe(
      'INVALID_PREVIEW_TOKEN',
    );

    const rotated = await app.call(editor, 'POST', `/page/${draft.id}/rotate-preview-secret`, {});
    expect(rotated.body).toEqual({ id: draft.id, rotated: true });
    expect(errorOf(await read(`id=${draft.id}`, made.token))).toMatchObject({
      details: { reason: 'signature' },
    });
  });
});
