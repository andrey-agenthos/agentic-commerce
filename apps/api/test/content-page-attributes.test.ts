import { encodePublicId } from '@commerce/contracts';
import { db, newId, runInScope, schema, sql } from '@commerce/db';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { generateToken } from '../src/api-keys/token.js';
import {
  errorOf,
  errorsOf,
  startCatalogApp,
  uniqueName,
  type CatalogApp,
  type Json,
} from './support/catalog-app.js';

/**
 * F21.3 and F21.11: attribute values of pages (§8.2, AC-F21-02), their references and files, the
 * filters and facets of the storefront, and what the role attributes add to the SEO meta (§5.1.1).
 */

type Attribute = {
  attribute: { slug: string };
  values: (Json & { slug: string | null; name: string })[];
  display_value: string;
};
type PageBody = Json & {
  id: string;
  slug: string;
  version: number;
  attributes: Attribute[];
  warnings: { code: string; field?: string }[];
};
type TypeBody = Json & {
  id: string;
  slug: string;
  attributes: { attribute_id: string }[];
  role_attribute_map: Record<string, string>;
};

let app: CatalogApp;
let editor: string;
let pk: string;
let channel: { uuid: string; id: string };
let author: TypeBody;
let post: TypeBody;
let shop: TypeBody;

const call = (method: 'GET' | 'POST' | 'PATCH' | 'DELETE', url: string, body?: Json) =>
  app.call(editor, method, url, body);
const store = (url: string) =>
  app.call(
    pk,
    'GET',
    `${url}${url.includes('?') ? '&' : '?'}channel=${channel.id}`,
    undefined,
    'storefront',
  );
const query = (value: unknown) => encodeURIComponent(JSON.stringify(value));

async function page(type: TypeBody, extra: Json = {}): Promise<PageBody> {
  const made = await call('POST', '/page', {
    page_type_id: type.id,
    title: uniqueName('Page'),
    ...extra,
  });
  expect(made.status, JSON.stringify(made.body)).toBe(201);
  return made.body as PageBody;
}
const slugs = (value: { attributes: Attribute[] }) =>
  value.attributes.map((entry) => entry.attribute.slug);
const valueOf = (value: { attributes: Attribute[] }, slug: string) =>
  value.attributes.find((entry) => entry.attribute.slug === slug)?.values ?? [];

async function image(extra: Partial<typeof schema.asset.$inferInsert> = {}) {
  const [row] = await app.inEnvironment(() =>
    db
      .insert(schema.asset)
      .values({
        kind: 'image',
        status: 'ready',
        source: 'upload',
        name: 'Cover',
        seo_filename: 'cover',
        original_filename: 'cover.jpg',
        extension: 'jpg',
        mime_type: 'image/jpeg',
        bytes: 1000,
        width: 1200,
        height: 630,
        ...extra,
      })
      .returning(),
  );
  if (!row) throw new Error('insert failed');
  return { uuid: row.id, id: encodePublicId('ast', row.id) };
}
const usageCount = (assetId: string) =>
  app.inEnvironment(() =>
    db.$count(schema.assetUsage, sql`${schema.assetUsage.asset_id} = ${assetId}`),
  );

beforeAll(async () => {
  app = await startCatalogApp({ slug: 'page-attributes' });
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
      .set({ status: 'active', storefront_base_url: 'https://shop.example.com' })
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
    'attributes:read',
    'attributes:write',
    'attributes:delete',
    'page_types:read',
    'page_types:write',
    'page_types:delete',
    'pages:read',
    'pages:write',
    'pages:publish',
    'pages:delete',
    'products:read',
    'products:write',
    'product_types:write',
    'categories:write',
    'collections:write',
    'brands:write',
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
  const installed = await call('POST', '/page-type/install-starter', {
    templates: ['author', 'blog_post', 'store_location'],
  });
  expect(installed.status, JSON.stringify(installed.body)).toBe(200);
  const created = installed.body['created'] as TypeBody[];
  const bySlug = (slug: string) => created.find((type) => type.slug === slug) as TypeBody;
  author = bySlug('author');
  post = bySlug('blog-post');
  shop = bySlug('store-location');
  const filterable = ['tags', 'author', 'category'].map((role) => ({
    attribute_id: post.role_attribute_map[role],
    is_filterable: true,
  }));
  const assigned = await call('POST', `/page-type/${post.id}/assign-attributes`, {
    items: filterable,
  });
  expect(assigned.status, JSON.stringify(assigned.body)).toBe(200);
}, 120_000);
afterAll(() => app.stop());

describe('values of a page (§8.2)', () => {
  it('saves values on create and update, returns them and names them in the event', async () => {
    const jane = await page(author, { title: 'Jane Doe', status: 'published' });
    const made = await page(post, {
      attributes: [
        { attribute: 'slug:author', reference: { id: jane.id } },
        { attribute: 'slug:blog-tags', multiselect: { values: [{ new: 'Tips' }] } },
      ],
    });
    expect(slugs(made)).toEqual(['author', 'blog-tags']);
    expect(valueOf(made, 'author')[0]).toMatchObject({
      reference: { entity_type: 'page', id: jane.id, name: 'Jane Doe' },
    });

    const changed = await call('PATCH', `/page/${made.id}`, {
      attributes: [{ attribute: 'slug:reading-time', numeric: '4' }],
    });
    expect(changed.status, JSON.stringify(changed.body)).toBe(200);
    // What the entries do not name stays.
    expect(slugs(changed.body as PageBody)).toEqual(['author', 'blog-tags', 'reading-time']);
    const events = (await app.eventsOf('page.updated')).filter(
      (event) => (event.data as { id: string }).id === made.id,
    );
    expect(events.at(-1)?.changes).toHaveProperty('attributes');

    const cleared = await call('PATCH', `/page/${made.id}`, {
      attributes: [{ attribute: 'slug:author', reference: null }],
    });
    expect(slugs(cleared.body as PageBody)).toEqual(['blog-tags', 'reading-time']);
  });

  it('refuses an attribute the page type does not have and a wrong value', async () => {
    const foreign = await call('POST', '/page', {
      page_type_id: author.id,
      title: uniqueName('Page'),
      attributes: [{ attribute: 'slug:reading-time', numeric: '4' }],
    });
    expect(foreign.status).toBe(422);
    expect(errorOf(foreign)).toMatchObject({
      code: 'ATTRIBUTE_NOT_IN_TYPE',
      field: 'attributes[0].attribute',
    });
    const text = await call('POST', '/page', {
      page_type_id: post.id,
      title: uniqueName('Page'),
      attributes: [{ attribute: 'slug:reading-time', numeric: 'long' }],
    });
    expect(text.status).toBe(422);
  });

  it('AC-F21-01: the author accepts author pages only, and never the page itself', async () => {
    const other = await page(post);
    const refused = await call('PATCH', `/page/${other.id}`, {
      attributes: [{ attribute: 'slug:author', reference: { id: other.id } }],
    });
    expect(errorOf(refused)?.code).toBe('REFERENCE_TARGET_NOT_ALLOWED');
    const missing = await call('PATCH', `/page/${other.id}`, {
      attributes: [{ attribute: 'slug:author', reference: { id: 'slug:nobody' } }],
    });
    expect(errorOf(missing)?.code).toBe('REFERENCE_TARGET_NOT_FOUND');
  });

  it('points at products, categories, collections and brands that exist', async () => {
    const productType = await call('POST', '/product-type', { name: uniqueName('Type') });
    const targets = {
      product: await call('POST', '/product', {
        product_type: productType.body['id'],
        name: 'Barbell',
      }),
      category: await call('POST', '/category', { name: 'Weights' }),
      collection: await call('POST', '/collection', { name: 'Winter', kind: 'manual' }),
      brand: await call('POST', '/brand', { name: 'Olymp' }),
    };
    const names = { product: 'Barbell', category: 'Weights', collection: 'Winter', brand: 'Olymp' };
    for (const [entity_type, target] of Object.entries(targets)) {
      expect(target.status, JSON.stringify(target.body)).toBe(201);
      const attribute = await call('POST', '/attribute', {
        name: uniqueName(entity_type),
        attribute_type: 'page_type',
        input_type: 'reference',
        entity_type,
      });
      const id = attribute.body['id'] as string;
      const type = (
        await call('POST', '/page-type', {
          name: uniqueName('Links'),
          is_routable: false,
          attributes: [{ attribute_id: id }],
        })
      ).body as TypeBody;
      const made = await page(type, {
        attributes: [{ attribute: id, reference: { id: target.body['id'] } }],
      });
      expect(made.attributes[0]?.values[0]).toMatchObject({
        reference: {
          entity_type,
          id: target.body['id'],
          name: names[entity_type as keyof typeof names],
        },
      });
      const unknown = await call('PATCH', `/page/${made.id}`, {
        attributes: [{ attribute: id, reference: { id: 'slug:not-there' } }],
      });
      expect(errorOf(unknown)?.code).toBe('REFERENCE_TARGET_NOT_FOUND');
    }
  });

  it('AC-F21-02: a required attribute stops publishing; a draft gets a warning', async () => {
    const attribute = await call('POST', '/attribute', {
      name: 'Summary',
      slug: 'summary',
      attribute_type: 'page_type',
      input_type: 'plain_text',
    });
    const type = (
      await call('POST', '/page-type', {
        name: uniqueName('Required'),
        is_routable: false,
        attributes: [{ attribute_id: attribute.body['id'], is_required: true }],
      })
    ).body as TypeBody;
    const draft = await page(type);
    expect(draft.warnings).toEqual([
      expect.objectContaining({ code: 'REQUIRED', field: 'attributes.summary' }),
    ]);
    const required = { code: 'REQUIRED', field: 'attributes.summary' };
    const published = await call('POST', `/page/${draft.id}/publish`, {});
    expect(published.status).toBe(422);
    expect(errorOf(published)).toMatchObject(required);
    expect(
      errorsOf(
        await call('POST', '/page', {
          page_type_id: type.id,
          title: uniqueName('Page'),
          status: 'published',
        }),
      ),
    ).toEqual([expect.objectContaining(required)]);
    const both = await call('PATCH', `/page/${draft.id}`, {
      status: 'published',
      attributes: [{ attribute: 'slug:summary', plain_text: 'Short' }],
    });
    expect(both.status, JSON.stringify(both.body)).toBe(200);
    // A published page cannot lose it either.
    const emptied = await call('PATCH', `/page/${draft.id}`, {
      attributes: [{ attribute: 'slug:summary', plain_text: null }],
    });
    expect(errorOf(emptied)).toMatchObject(required);
  });

  it('keeps the usage of a file in step with the value and refuses other files', async () => {
    const cover = await image();
    const made = await page(post, {
      attributes: [{ attribute: 'slug:cover-image', file: { asset: cover.id } }],
    });
    expect(await usageCount(cover.uuid)).toBe(1);
    await call('PATCH', `/page/${made.id}`, {
      attributes: [{ attribute: 'slug:cover-image', file: null }],
    });
    expect(await usageCount(cover.uuid)).toBe(0);
    const secret = await image({ visibility: 'private' });
    const refused = await call('PATCH', `/page/${made.id}`, {
      attributes: [{ attribute: 'slug:cover-image', file: { asset: secret.id } }],
    });
    expect(errorOf(refused)?.code).toBe('FILE_NOT_PUBLIC');
  });

  it('counts pages in the usage of an attribute and needs pages:write to assign in bulk', async () => {
    const first = await page(post);
    const second = await page(post);
    const input = {
      attribute: 'slug:blog-category',
      owner_kind: 'page',
      owner_ids: [first.id, second.id],
      value_input: { dropdown: { value: { new: 'News' } } },
    };
    const products = await app.seedKey(['products:write', 'attributes:write']);
    expect((await app.call(products, 'POST', '/attribute/bulk-assign', input)).status).toBe(403);
    const done = await call('POST', '/attribute/bulk-assign', input);
    expect(done.status, JSON.stringify(done.body)).toBe(200);
    const usage = await call(
      'GET',
      `/attribute/${post.role_attribute_map['category'] ?? ''}/usage`,
    );
    expect(usage.status, JSON.stringify(usage.body)).toBe(200);
    expect(usage.body).toMatchObject({ pages: 2 });
    expect(usage.body['page_types']).toEqual([{ id: post.id, name: post['name'] }]);
    const listed = await call(
      'GET',
      `/page?attributes=${query([{ slug: 'blog-category', values: ['news'] }])}`,
    );
    expect(listed.status, JSON.stringify(listed.body)).toBe(200);
    expect((listed.body['items'] as PageBody[]).map((item) => item.id).sort()).toEqual(
      [first.id, second.id].sort(),
    );
  });
});

describe('removing attributes and types (BR-F21-02)', () => {
  it('asks before values are lost, then deletes them', async () => {
    const text = await call('POST', '/attribute', {
      name: uniqueName('Note'),
      attribute_type: 'page_type',
      input_type: 'plain_text',
    });
    const id = text.body['id'] as string;
    const type = (
      await call('POST', '/page-type', {
        name: uniqueName('Notes'),
        is_routable: false,
        attributes: [{ attribute_id: id }],
      })
    ).body as TypeBody;
    const made = await page(type, { attributes: [{ attribute: id, plain_text: 'Keep' }] });
    const url = `/page-type/${type.id}/unassign-attributes`;
    const asked = await call('POST', url, { attribute_ids: [id] });
    expect(errorOf(asked)).toMatchObject({
      code: 'CONFIRMATION_REQUIRED',
      details: { affected_pages: 1 },
    });
    const done = await call('POST', url, { attribute_ids: [id], confirm_value_loss: true });
    expect(done.status, JSON.stringify(done.body)).toBe(200);
    const after = await call('GET', `/page/${made.id}`);
    expect((after.body as PageBody).attributes).toEqual([]);
    const left = await app.inEnvironment(() =>
      db.$count(
        schema.attributeValue,
        sql`${schema.attributeValue.owner_page_id} is not null
        and ${schema.attributeValue.plain_text} = 'Keep'`,
      ),
    );
    expect(left).toBe(0);
  });

  it('deletes the values of the pages that go with their type', async () => {
    const type = (
      await call('POST', '/page-type', {
        name: uniqueName('Gone'),
        is_routable: false,
        attributes: [{ attribute_id: 'slug:job-title' }],
      })
    ).body as TypeBody;
    await page(type, { attributes: [{ attribute: 'slug:job-title', plain_text: 'Temporary' }] });
    const gone = await call('DELETE', `/page-type/${type.id}`, { delete_pages: true });
    expect(gone.status, JSON.stringify(gone.body)).toBe(200);
    const left = await app.inEnvironment(() =>
      db.$count(schema.attributeValue, sql`${schema.attributeValue.plain_text} = 'Temporary'`),
    );
    expect(left).toBe(0);
  });
});

describe('storefront (§9.6)', () => {
  let ana: PageBody;
  let hidden: PageBody;
  let first: PageBody;
  let second: PageBody;
  let cover: { uuid: string; id: string };

  beforeAll(async () => {
    cover = await image();
    ana = await page(author, { title: 'Ana', slug: 'ana', status: 'published' });
    hidden = await page(author, { title: 'Draft author', slug: 'draft-author' });
    first = await page(post, {
      title: 'First',
      slug: 'first-post',
      status: 'published',
      published_at: '2026-01-10T10:00:00.000Z',
      attributes: [
        { attribute: 'slug:author', reference: { id: ana.id } },
        { attribute: 'slug:cover-image', file: { asset: cover.id } },
        { attribute: 'slug:blog-tags', multiselect: { values: [{ new: 'Gym' }, { new: 'Home' }] } },
        { attribute: 'slug:reading-time', numeric: '6' },
      ],
    });
    second = await page(post, {
      title: 'Second',
      slug: 'second-post',
      status: 'published',
      published_at: '2026-02-10T10:00:00.000Z',
      attributes: [
        { attribute: 'slug:author', reference: { id: hidden.id } },
        { attribute: 'slug:blog-tags', multiselect: { values: ['slug:gym'] } },
      ],
    });
  });

  const list = async (filter?: Json) => {
    const found = await store(
      `/pages?page_type=blog-post${filter ? `&filter=${query(filter)}` : ''}`,
    );
    expect(found.status, JSON.stringify(found.body)).toBe(200);
    return found.body['items'] as (PageBody & { page_type: { roles: Json } })[];
  };

  it('shows the values and the roles, without references to hidden pages', async () => {
    const items = await list();
    const one = items.find((item) => item.id === first.id) as (typeof items)[number];
    expect(one.page_type.roles).toMatchObject({ image: 'cover-image', author: 'author' });
    expect(valueOf(one, 'author')[0]).toMatchObject({ name: 'Ana', slug: 'ana' });
    expect(valueOf(one, 'cover-image')[0]?.['file']).toMatchObject({ content_type: 'image/jpeg' });
    const two = items.find((item) => item.id === second.id) as (typeof items)[number];
    expect(slugs(two)).toEqual(['blog-tags']);
    const single = await store('/page?slug=first-post');
    expect(slugs(single.body as PageBody)).toEqual([
      'author',
      'cover-image',
      'blog-tags',
      'reading-time',
    ]);
  });

  it('filters by attributes, publication date and parent', async () => {
    const ids = async (filter: Json) => (await list(filter)).map((item) => item.id);
    expect(await ids({ attributes: [{ slug: 'blog-tags', values: ['home', 'none'] }] })).toEqual([
      first.id,
    ]);
    expect(await ids({ attributes: [{ slug: 'author', values: ['ana'] }] })).toEqual([first.id]);
    expect(
      await ids({
        attributes: [
          { slug: 'author', values: ['ana'] },
          { slug: 'blog-tags', values: ['none'] },
        ],
      }),
    ).toEqual([]);
    expect(await ids({ published_at: { gte: '2026-02-01T00:00:00.000Z' } })).toEqual([second.id]);
    expect(await ids({ parent: first.id })).toEqual([]);
    const refused = await store(
      `/pages?page_type=blog-post&filter=${query({ attributes: [{ slug: 'reading-time', values: ['6'] }] })}`,
    );
    expect(errorOf(refused)).toMatchObject({
      field: 'filter.attributes[0].slug',
      details: { reason: 'not_filterable' },
    });
  });

  it('page_type.get lists the filterable attributes with the values visible pages hold', async () => {
    const found = await store('/page-type?slug=blog-post');
    expect(found.status, JSON.stringify(found.body)).toBe(200);
    expect(found.body).toMatchObject({ slug: 'blog-post', url_prefix: 'blog' });
    const attributes = found.body['attributes'] as { slug: string; values: Json[] }[];
    const values = Object.fromEntries(attributes.map((entry) => [entry.slug, entry.values]));
    expect(values['blog-tags']).toEqual([
      { slug: 'gym', name: 'Gym', count: 2 },
      { slug: 'home', name: 'Home', count: 1 },
    ]);
    expect(values['author']).toEqual([{ slug: 'ana', name: 'Ana', count: 1 }]);
    expect((await store('/page-type?slug=nothing')).status).toBe(404);
  });

  it('follows the new name and slug of a referenced page', async () => {
    const renamed = await call('PATCH', `/page/${ana.id}`, { title: 'Ana M', slug: 'ana-m' });
    expect(renamed.status, JSON.stringify(renamed.body)).toBe(200);
    expect(
      (await list({ attributes: [{ slug: 'author', values: ['ana-m'] }] })).map((item) => item.id),
    ).toEqual([first.id]);
  });

  it('translates the texts of attributes (F21.12)', async () => {
    const attribute = async (name: string, input_type: string, extra: Json = {}) => {
      const made = await call('POST', '/attribute', {
        name: uniqueName(name),
        attribute_type: 'page_type',
        input_type,
        ...extra,
      });
      expect(made.status, JSON.stringify(made.body)).toBe(201);
      return made.body['id'] as string;
    };
    const lead = await attribute('Lead', 'plain_text');
    const note = await attribute('Note', 'rich_text');
    const code = await attribute('Code', 'plain_text', { is_unique: true });
    const minutes = await attribute('Minutes', 'numeric');
    const type = (
      await call('POST', '/page-type', {
        name: uniqueName('Guide'),
        slug: 'guide',
        url_prefix: 'guides',
        attributes: [lead, note, code, minutes].map((attribute_id) => ({ attribute_id })),
      })
    ).body as TypeBody;
    const doc = (text: string) => ({ blocks: [{ type: 'paragraph', data: { text } }] });
    const made = await page(type, {
      slug: 'plan',
      status: 'published',
      attributes: [
        { attribute: lead, plain_text: 'Start slowly' },
        { attribute: note, rich_text: doc('Drink water') },
        { attribute: code, plain_text: 'G-1' },
      ],
    });
    const translate = (attributes: Json[], extra: Json = {}) =>
      call('POST', `/page/${made.id}/translate`, { locale: 'sr', attributes, ...extra });
    const shown = async (locale: string) => {
      const found = await store(`/page?slug=plan&page_type=guide&locale=${locale}`);
      expect(found.status, JSON.stringify(found.body)).toBe(200);
      return (found.body as PageBody).attributes.map((entry) => entry.values[0]?.name);
    };

    // A draft is not shown.
    const draft = await translate(
      [
        { attribute: lead, plain_text: 'Počni polako' },
        { attribute: note, rich_text: doc('Pij vodu') },
      ],
      { status: 'draft' },
    );
    expect(draft.status, JSON.stringify(draft.body)).toBe(200);
    expect(draft.body['attributes']).toHaveLength(2);
    expect(await shown('sr')).toEqual(['Start slowly', 'Drink water', 'G-1']);

    // Publishing the translation publishes its texts, also the ones it does not name.
    expect((await translate([], { status: 'published' })).status).toBe(200);
    expect(await shown('sr')).toEqual(['Počni polako', 'Pij vodu', 'G-1']);
    expect(await shown('en')).toEqual(['Start slowly', 'Drink water', 'G-1']);

    // A text that changed after the translation marks it as outdated; the translation stays.
    const changed = await call('PATCH', `/page/${made.id}`, {
      attributes: [{ attribute: lead, plain_text: 'Start very slowly' }],
    });
    const [translation] = changed.body['translations'] as Json[];
    expect(translation).toMatchObject({ is_outdated: true });
    const texts = translation?.['attributes'] as Json[];
    expect(texts.find((text) => text['attribute_id'] === lead)).toMatchObject({
      plain_text: 'Počni polako',
      is_outdated: true,
    });
    expect(texts.find((text) => text['attribute_id'] === note)).toMatchObject({
      is_outdated: false,
    });
    expect(await shown('sr')).toEqual(['Počni polako', 'Pij vodu', 'G-1']);

    // An empty text goes back to the original.
    expect((await translate([{ attribute: lead, plain_text: null }])).body).toMatchObject({
      is_outdated: false,
    });
    expect(await shown('sr')).toEqual(['Start very slowly', 'Pij vodu', 'G-1']);

    for (const [entry, reason] of [
      [{ attribute: code, plain_text: 'G-2' }, 'not_translatable'],
      [{ attribute: minutes, numeric: '4' }, 'not_translatable'],
    ] as const) {
      const refused = await translate([entry]);
      expect(refused.status).toBe(422);
      expect(errorOf(refused)).toMatchObject({
        field: 'attributes[0].attribute',
        details: { reason },
      });
    }
    const wrongKey = await translate([{ attribute: lead, rich_text: doc('x') }]);
    expect(errorOf(wrongKey)).toMatchObject({ field: 'attributes[0].plain_text' });
  });

  it('puts the role attributes in the SEO meta of an article', async () => {
    const meta = await store('/seo/meta?type=page&slug=first-post');
    expect(meta.status, JSON.stringify(meta.body)).toBe(200);
    const url = valueOf(
      (await store('/page?slug=first-post')).body as PageBody,
      'cover-image',
    )[0]?.['file'] as { url: string };
    expect(meta.body['og']).toMatchObject({ image: { asset_id: null, url: url.url } });
    expect(meta.body['json_ld']).toContainEqual(
      expect.objectContaining({
        '@type': 'BlogPosting',
        image: url.url,
        author: {
          '@type': 'Person',
          name: 'Ana M',
          ...(author['is_routable'] === true
            ? { url: 'https://shop.example.com/authors/ana-m' }
            : {}),
        },
        keywords: 'Gym, Home',
        timeRequired: 'PT6M',
        datePublished: '2026-01-10T10:00:00.000Z',
      }),
    );
  });

  it('puts the address and hours in the SEO meta of a store location', async () => {
    await page(shop, {
      title: 'Banja Luka',
      slug: 'banja-luka',
      status: 'published',
      attributes: [
        { attribute: 'slug:street', plain_text: 'Kralja Petra 1' },
        { attribute: 'slug:city', plain_text: 'Banja Luka' },
        { attribute: 'slug:latitude', numeric: '44.77' },
        { attribute: 'slug:longitude', numeric: '17.19' },
        { attribute: 'slug:phone', plain_text: '+387 51 000 000' },
        { attribute: 'slug:opening-hours', plain_text: 'Mo-Fr 09:00-20:00; Sa 09:00-15:00' },
      ],
    });
    const meta = await store('/seo/meta?type=page&slug=banja-luka');
    expect(meta.body['json_ld']).toContainEqual(
      expect.objectContaining({
        '@type': 'Store',
        address: {
          '@type': 'PostalAddress',
          streetAddress: 'Kralja Petra 1',
          addressLocality: 'Banja Luka',
        },
        geo: { '@type': 'GeoCoordinates', latitude: '44.77', longitude: '17.19' },
        telephone: '+387 51 000 000',
        openingHours: ['Mo-Fr 09:00-20:00', 'Sa 09:00-15:00'],
      }),
    );
  });
});
