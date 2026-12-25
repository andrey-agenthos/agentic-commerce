import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { installOrder } from '../src/content/starters.js';
import {
  errorOf,
  startCatalogApp,
  uniqueName,
  type CatalogApp,
  type Json,
} from './support/catalog-app.js';

/** F21.2: attributes of page types (§5.2, BR-F21-01/02), role maps and starter templates (AC-F21-01). */

type Assignment = {
  attribute_id: string;
  attribute_group_id: string | null;
  sort: number;
  is_required: boolean | null;
  is_filterable: boolean;
  is_list_column: boolean;
};
type PageTypeBody = Json & {
  id: string;
  slug: string;
  version: number;
  attributes: Assignment[];
  role_attribute_map: Record<string, string>;
};

let app: CatalogApp;
let admin: string;
let typesOnly: string;

const post = (url: string, body: Json, key = admin) => app.call(key, 'POST', url, body);

async function attribute(extra: Json = {}): Promise<string> {
  const made = await post('/attribute', {
    name: uniqueName('Page attr'),
    attribute_type: 'page_type',
    input_type: 'plain_text',
    ...extra,
  });
  expect(made.status, JSON.stringify(made.body)).toBe(201);
  return made.body['id'] as string;
}
async function pageType(extra: Json = {}): Promise<PageTypeBody> {
  const made = await post('/page-type', {
    name: uniqueName('Model'),
    is_routable: false,
    ...extra,
  });
  expect(made.status, JSON.stringify(made.body)).toBe(201);
  return made.body as PageTypeBody;
}
const getType = async (id: string) =>
  (await app.call(admin, 'GET', `/page-type/${id}`)).body as PageTypeBody;

beforeAll(async () => {
  app = await startCatalogApp({ slug: 'content-type-attributes' });
  admin = await app.seedKey([
    'page_types:read',
    'page_types:write',
    'page_types:delete',
    'attributes:read',
    'attributes:write',
    'attributes:delete',
  ]);
  typesOnly = await app.seedKey(['page_types:read', 'page_types:write']);
});
afterAll(async () => {
  await app.stop();
});

describe('page_type attributes', () => {
  it('assigns page_type attributes on create and in order, with the settings of §5.2', async () => {
    const a = await attribute();
    const b = await attribute({ input_type: 'dropdown' });
    const type = await pageType({
      attributes: [{ attribute_id: a, is_filterable: true }, { attribute_id: b }],
      role_attribute_map: { category: b },
    });
    expect(type.attributes.map((item) => item.attribute_id)).toEqual([a, b]);
    expect(type.attributes[0]).toMatchObject({
      sort: 0,
      is_required: null,
      is_filterable: true,
      is_list_column: false,
    });
    expect(type.role_attribute_map).toEqual({ category: b });
    expect((await getType(type.id)).attributes).toHaveLength(2);
  });

  it('refuses a product attribute (BR-F21-01) and an unknown one', async () => {
    const product = await post('/attribute', { name: uniqueName('Size'), input_type: 'dropdown' });
    const type = await pageType();
    const mismatch = await post(`/page-type/${type.id}/assign-attributes`, {
      items: [{ attribute_id: product.body['id'] as string }],
    });
    expect(mismatch.status).toBe(422);
    expect(errorOf(mismatch)).toMatchObject({
      code: 'ATTRIBUTE_TYPE_MISMATCH',
      field: 'items[0].attribute_id',
    });
    const unknown = await post(`/page-type/${type.id}/assign-attributes`, {
      items: [{ attribute_id: 'slug:no-such-attribute' }],
    });
    expect(errorOf(unknown)).toMatchObject({ code: 'NOT_FOUND', field: 'items[0].attribute_id' });
  });

  it('updates assigned ones, adds new ones at the end and bumps the version', async () => {
    const a = await attribute();
    const b = await attribute();
    const type = await pageType({ attributes: [{ attribute_id: a }] });
    const done = await post(`/page-type/${type.id}/assign-attributes`, {
      items: [{ attribute_id: a, is_list_column: true, is_required: true }, { attribute_id: b }],
    });
    expect(done.status, JSON.stringify(done.body)).toBe(200);
    const body = done.body as PageTypeBody;
    expect(body.version).toBe(type.version + 1);
    expect(body.attributes).toEqual([
      expect.objectContaining({
        attribute_id: a,
        sort: 0,
        is_list_column: true,
        is_required: true,
      }),
      expect.objectContaining({ attribute_id: b, sort: 1 }),
    ]);
    const events = (await app.eventsOf('page_type.updated')).filter(
      (event) => (event.data as { id: string }).id === type.id,
    );
    expect(events.length).toBeGreaterThanOrEqual(1);
  });

  it('keeps at most 5 list columns per type (TOO_MANY_ITEMS with the limit)', async () => {
    const ids = await Promise.all([1, 2, 3, 4, 5, 6].map(() => attribute()));
    const type = await pageType();
    const refused = await post(`/page-type/${type.id}/assign-attributes`, {
      items: ids.map((attribute_id) => ({ attribute_id, is_list_column: true })),
    });
    expect(refused.status).toBe(400);
    expect(errorOf(refused)).toMatchObject({
      code: 'TOO_MANY_ITEMS',
      field: 'is_list_column',
      details: { limit: 5 },
    });
    expect((await getType(type.id)).attributes).toHaveLength(0);
  });

  it('checks the group of an assignment', async () => {
    const group = await post('/attribute-group', {
      name: uniqueName('Products only'),
      applies_to: 'product_type',
    });
    expect(group.status, JSON.stringify(group.body)).toBe(201);
    const pages = await post('/attribute-group', {
      name: uniqueName('Page section'),
      applies_to: 'page_type',
    });
    const a = await attribute();
    const type = await pageType();
    const wrong = await post(`/page-type/${type.id}/assign-attributes`, {
      items: [{ attribute_id: a, attribute_group_id: group.body['id'] as string }],
    });
    expect(errorOf(wrong)).toMatchObject({
      code: 'INVALID',
      field: 'items[0].attribute_group_id',
    });
    const right = await post(`/page-type/${type.id}/assign-attributes`, {
      items: [{ attribute_id: a, attribute_group_id: pages.body['id'] as string }],
    });
    expect((right.body as PageTypeBody).attributes[0]?.attribute_group_id).toBe(pages.body['id']);
  });

  it('reorders and unassigns; a role of a removed attribute goes with it', async () => {
    const a = await attribute();
    const b = await attribute();
    const type = await pageType({
      attributes: [{ attribute_id: a }, { attribute_id: b }],
      role_attribute_map: { telephone: b },
    });
    const moved = await post(`/page-type/${type.id}/reorder-attributes`, {
      moves: [
        { attribute_id: a, sort: 5 },
        { attribute_id: b, sort: 1 },
      ],
    });
    expect((moved.body as PageTypeBody).attributes.map((item) => item.attribute_id)).toEqual([
      b,
      a,
    ]);
    const notAssigned = await post(`/page-type/${type.id}/reorder-attributes`, {
      moves: [{ attribute_id: await attribute(), sort: 0 }],
    });
    expect(errorOf(notAssigned)).toMatchObject({
      code: 'NOT_FOUND',
      field: 'moves[0].attribute_id',
    });
    const removed = await post(`/page-type/${type.id}/unassign-attributes`, {
      attribute_ids: [b],
    });
    const body = removed.body as PageTypeBody;
    expect(body.attributes.map((item) => item.attribute_id)).toEqual([a]);
    expect(body.role_attribute_map).toEqual({});
  });

  it('accepts only assigned attributes in the role map', async () => {
    const a = await attribute();
    const type = await pageType();
    const refused = await app.call(admin, 'PATCH', `/page-type/${type.id}`, {
      role_attribute_map: { telephone: a },
    });
    expect(errorOf(refused)).toMatchObject({
      code: 'INVALID',
      field: 'role_attribute_map.telephone',
    });
  });

  it('drops an assignment when its attribute is deleted', async () => {
    const a = await attribute();
    const type = await pageType({ attributes: [{ attribute_id: a }] });
    const deleted = await app.call(admin, 'DELETE', `/attribute/${a}`, { confirm: true });
    expect(deleted.status, JSON.stringify(deleted.body)).toBeLessThan(300);
    expect((await getType(type.id)).attributes).toHaveLength(0);
  });
});

describe('page_type.install_starter', () => {
  it('installs author before blog_post', () => {
    expect(installOrder(['blog_post'])).toEqual(['author', 'blog_post']);
    expect(installOrder(['author', 'blog_post', 'author'])).toEqual(['author', 'blog_post']);
  });

  it('needs attributes:write', async () => {
    const refused = await post('/page-type/install-starter', { templates: ['faq'] }, typesOnly);
    expect(refused.status).toBe(403);
  });

  it('AC-F21-01: blog_post creates author and blog-post, and blog-post.author references author pages only', async () => {
    const done = await post('/page-type/install-starter', { templates: ['blog_post'] });
    expect(done.status, JSON.stringify(done.body)).toBe(200);
    const body = done.body as {
      created: PageTypeBody[];
      skipped: Json[];
      attributes_created: string[];
    };
    expect(body.created.map((type) => type.slug)).toEqual(['author', 'blog-post']);
    expect(body.skipped).toEqual([]);
    const [author, blog] = body.created;
    expect(author?.attributes).toHaveLength(3);
    expect(blog?.attributes).toHaveLength(5);
    expect(Object.keys(blog?.role_attribute_map ?? {}).sort()).toEqual([
      'author',
      'category',
      'image',
      'reading_time',
      'tags',
    ]);
    const reference = await app.call(admin, 'GET', '/attribute/slug:author');
    expect(reference.body).toMatchObject({
      attribute_type: 'page_type',
      input_type: 'reference',
      entity_type: 'page',
      reference_type_ids: [author?.id],
    });
    const reading = await app.call(admin, 'GET', '/attribute/slug:reading-time');
    expect(reading.body).toMatchObject({
      unit_system: 'time',
      unit: 'min',
      input_config: { decimal_places: 0 },
    });
    expect(blog?.role_attribute_map['author']).toBe(reference.body['id']);
  });

  it('skips templates that exist, and reuses the attributes again', async () => {
    const again = await post('/page-type/install-starter', { templates: ['blog_post', 'faq'] });
    expect(again.status, JSON.stringify(again.body)).toBe(200);
    const body = again.body as { created: PageTypeBody[]; skipped: Json[] };
    expect(body.skipped).toEqual([{ template: 'blog_post', reason: 'exists' }]);
    expect(body.created.map((type) => type.slug)).toEqual(['faq']);
  });

  it('skips a template whose attribute slug belongs to another kind of attribute', async () => {
    const taken = await post('/attribute', {
      name: 'City',
      slug: 'city',
      input_type: 'plain_text',
    });
    expect(taken.status, JSON.stringify(taken.body)).toBe(201);
    const done = await post('/page-type/install-starter', {
      templates: ['store_location', 'size_guide'],
    });
    const body = done.body as { created: PageTypeBody[]; skipped: Json[] };
    expect(body.skipped).toEqual([
      { template: 'store_location', reason: 'attribute_conflict', attribute: 'city' },
    ]);
    expect(body.created.map((type) => type.slug)).toEqual(['size-guide']);
    const size = await app.call(admin, 'GET', '/attribute/slug:size-system');
    expect(size.body['attribute_type']).toBe('page_type');
  });
});
