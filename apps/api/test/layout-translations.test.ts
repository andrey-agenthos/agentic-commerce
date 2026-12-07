import { readFileSync } from 'node:fs';
import { decodePublicId } from '@commerce/contracts';
import { db, sql } from '@commerce/db';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  errorOf,
  startCatalogApp,
  type ApiResult,
  type CatalogApp,
  type Json,
} from './support/catalog-app.js';

// F27.5 translations: AC-F27-13 up to the revision snapshot (the Storefront read is F27.6),
// BR-F27-17 and the translation part of BR-F27-22.

let app: CatalogApp;
let developer: string;
let admin: string;
let writer: string;

type Section = { id: string; type: string; fields: Json };
type Layout = {
  id: string;
  version: number;
  state: string;
  draft_document: { format: 1; zones: Record<string, Section[]> };
  translation?: Translation | null;
};
type Translation = {
  locale: string;
  status: string;
  values: Record<string, Record<string, { value: unknown; outdated: boolean }>>;
  outdated: { node_id: string; path: string }[];
};
type Revision = { id: string; number: number };

function definitions(): Json {
  const shop = JSON.parse(
    readFileSync(
      new URL('../../../packages/layouts/fixtures/shop.definitions.json', import.meta.url),
      'utf8',
    ),
  ) as { templates: Json };
  shop.templates['banner'] = {
    targets: ['custom'],
    custom_keys: ['banner'],
    zones: [
      {
        key: 'main',
        accepts: ['promo_strip'],
        min: 1,
        max: 3,
        mode: 'open',
        default: [{ type: 'promo_strip', fields: { message: 'Welcome' } }],
      },
    ],
  };
  return shop;
}

const call = (
  token: string,
  method: 'GET' | 'POST' | 'PATCH' | 'DELETE',
  url: string,
  body?: Json,
) => app.call(token, method, url, body);
// eslint-disable-next-line @typescript-eslint/no-unnecessary-type-parameters -- the caller names the body shape
function ok<T>(result: ApiResult, status = 200): T {
  if (result.status !== status) {
    throw new Error(
      `Expected ${String(status)}, got ${String(result.status)}: ${JSON.stringify(result.body)}`,
    );
  }
  return result.body as T;
}
const op = (token: string, id: string, verb: string, body: Json = {}) =>
  call(token, 'POST', `/storefront-layout/${id}/${verb}`, body);
const read = async (id: string, locale?: string) =>
  ok<Layout>(
    await call(admin, 'GET', `/storefront-layout/${id}${locale ? `?locale=${locale}` : ''}`),
  );
const strip = (layout: Layout) => layout.draft_document.zones['main']?.[0] as Section;

async function snapshotOf(revisionId: string): Promise<Json> {
  const rows = await app.inEnvironment(() =>
    db.execute<{ translations: Json }>(
      sql`select translations from storefront_layout_revision where id = ${decodePublicId('lrv', revisionId) ?? ''}::uuid`,
    ),
  );
  return rows.rows[0]?.translations ?? {};
}

let layout: Layout;
let node: string;

beforeAll(async () => {
  app = await startCatalogApp({ slug: 'layout-translations' });
  await app.seedChannel('PL', 'PLN');
  await app.inEnvironment(async () => {
    await db.execute(sql`update environment_locale set is_default = true where locale = 'en'`);
    await db.execute(
      sql`insert into environment_locale (locale, sort_order) values ('pl', 1), ('de', 2)`,
    );
  });
  developer = await app.seedKey(['layout_definitions:read', 'layout_definitions:write']);
  admin = await app.seedKey([
    'layouts:read',
    'layouts:write',
    'layouts:structure',
    'layouts:publish',
    'translations:write',
  ]);
  writer = await app.seedKey(['layouts:read', 'layouts:write']);
  ok(await call(developer, 'POST', '/storefront-client', { key: 'web', name: 'Web' }), 201);
  ok(
    await call(developer, 'POST', '/layout-definition/push', {
      client_key: 'web',
      definitions: definitions(),
      sdk_name: '@commerce/storefront-sdk',
      sdk_version: '1.0.0',
    }),
  );
  layout = ok<Layout>(
    await call(admin, 'POST', '/storefront-layout', {
      client_key: 'web',
      template_key: 'banner',
      target: { type: 'custom', key: 'banner' },
    }),
    201,
  );
  node = strip(layout).id;
}, 120_000);

afterAll(async () => {
  await app.stop();
});

describe('storefront_layout.translate (BR-F27-17)', () => {
  it('stores a translation of a translatable path for an enabled locale', async () => {
    const denied = await op(writer, layout.id, 'translate', {
      locale: 'pl',
      values: { [node]: { message: 'Witaj' } },
    });
    expect(denied.status).toBe(403);
    const saved = ok<Translation>(
      await op(admin, layout.id, 'translate', {
        locale: 'pl',
        values: { [node]: { message: 'Witaj' } },
      }),
    );
    expect(saved).toMatchObject({
      locale: 'pl',
      status: 'draft',
      values: { [node]: { message: { value: 'Witaj', outdated: false } } },
      outdated: [],
    });
    const viewed = await read(layout.id, 'pl');
    expect(viewed.translation?.values[node]?.['message']?.value).toBe('Witaj');
    expect((await read(layout.id, 'de')).translation).toBeNull();
    expect((await read(layout.id)).translation).toBeUndefined();
    const events = await app.eventsOf('storefront_layout.translation.updated');
    expect(events[0]?.data).toMatchObject({
      layout_id: layout.id,
      locale: 'pl',
      paths: [{ node_id: node, path: 'message' }],
    });
  });

  it('refuses the default locale, disabled locales and paths that are not translatable', async () => {
    const english = await op(admin, layout.id, 'translate', {
      locale: 'en',
      values: { [node]: { message: 'Hi' } },
    });
    expect(errorOf(english)).toMatchObject({
      code: 'INVALID',
      field: 'locale',
      details: { reason: 'default_locale' },
    });
    const french = await op(admin, layout.id, 'translate', {
      locale: 'fr',
      values: { [node]: { message: 'Salut' } },
    });
    expect(errorOf(french)?.details).toMatchObject({ reason: 'not_enabled' });
    const tone = await op(admin, layout.id, 'translate', {
      locale: 'pl',
      values: { [node]: { tone: 'sale' } },
    });
    expect(errorOf(tone)).toMatchObject({
      code: 'INVALID',
      field: `values.${node}.tone`,
      details: { reason: 'not_translatable' },
    });
    const long = await op(admin, layout.id, 'translate', {
      locale: 'pl',
      values: { [node]: { message: 'x'.repeat(121) } },
    });
    expect(errorOf(long)?.details).toMatchObject({ reason: 'max_length', max: 120 });
    const wrongType = await op(admin, layout.id, 'translate', {
      locale: 'pl',
      values: { [node]: { message: 42 } },
    });
    expect(errorOf(wrongType)?.details).toMatchObject({ reason: 'type' });
  });
});

describe('outdated translations and the revision snapshot (AC-F27-13)', () => {
  let first: Revision;

  it('snapshots published translations into the revision', async () => {
    ok(
      await op(admin, layout.id, 'translate', {
        locale: 'pl',
        values: { [node]: { message: 'Witaj' } },
        status: 'published',
      }),
    );
    first = ok<{ revision: Revision }>(await op(admin, layout.id, 'publish')).revision;
    expect(await snapshotOf(first.id)).toEqual({ pl: { [node]: { message: 'Witaj' } } });
  });

  it('reports a translation outdated when the default value changes, and keeps serving it', async () => {
    ok(await op(admin, layout.id, 'set-fields', { node_id: node, fields: { message: 'Hello' } }));
    const viewed = await read(layout.id, 'pl');
    expect(viewed.translation?.outdated).toEqual([{ node_id: node, path: 'message' }]);
    expect(viewed.translation?.values[node]?.['message']).toMatchObject({
      value: 'Witaj',
      outdated: true,
    });
    const actions = ok<{ outdated_translations: Json[] }>(
      await call(admin, 'GET', `/storefront-layout/${layout.id}/allowed-actions`),
    );
    expect(actions.outdated_translations).toEqual([
      { locale: 'pl', node_id: node, path: 'message' },
    ]);
    const second = ok<{ revision: Revision }>(await op(admin, layout.id, 'publish')).revision;
    // Outdated values are still served; `de` has none, so it falls back to the default locale.
    expect(await snapshotOf(second.id)).toEqual({ pl: { [node]: { message: 'Witaj' } } });

    const updated = ok<Translation>(
      await op(admin, layout.id, 'translate', {
        locale: 'pl',
        values: { [node]: { message: 'Cześć' } },
      }),
    );
    expect(updated.outdated).toEqual([]);
  });

  it('brings a revision’s translations back with restore_revision (BR-F27-22)', async () => {
    const restored = ok<{ layout: Layout }>(
      await op(admin, layout.id, 'restore-revision', { revision_id: first.id }),
    );
    expect(strip(restored.layout).fields['message']).toBe('Welcome');
    const viewed = await read(layout.id, 'pl');
    expect(viewed.translation).toMatchObject({
      status: 'published',
      values: { [node]: { message: { value: 'Witaj', outdated: false } } },
      outdated: [],
    });
  });

  it('drops translations of nodes that left the draft (BR-F27-13)', async () => {
    const added = ok<{ layout: Layout; node_id: string }>(
      await op(admin, layout.id, 'add-section', { zone: 'main', type: 'promo_strip' }),
    );
    ok(await op(admin, layout.id, 'remove-section', { node_id: node }));
    const gone = await op(admin, layout.id, 'translate', {
      locale: 'pl',
      values: { [node]: { message: 'Witaj' } },
    });
    expect(errorOf(gone)?.details).toMatchObject({ reason: 'not_translatable' });
    const fresh = ok<Translation>(
      await op(admin, layout.id, 'translate', {
        locale: 'pl',
        values: { [added.node_id]: { message: 'Nowy' } },
      }),
    );
    expect(Object.keys(fresh.values)).toEqual([added.node_id]);
    expect(strip(added.layout).id).toBe(node);
  });
});
