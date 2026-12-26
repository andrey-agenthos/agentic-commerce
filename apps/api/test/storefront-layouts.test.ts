import { readFileSync } from 'node:fs';
import { decodePublicId, encodePublicId } from '@commerce/contracts';
import { db, newId, schema, sql } from '@commerce/db';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { RecordingAuditWriter } from '../src/audit/ports.js';
import type { OperationContext } from '../src/gateway/handlers.js';
import {
  exportLayoutsData,
  importLayoutsData,
  resetLayoutsData,
} from '../src/layouts/environment-data.js';
import { resolveLayoutsDependencies } from '../src/layouts/layouts.module.js';
import { storefrontLayoutHandlers } from '../src/layouts/storefront-layouts.handlers.js';
import {
  errorOf,
  startCatalogApp,
  type ApiResult,
  type CatalogApp,
  type Json,
} from './support/catalog-app.js';

// F27.3 layouts core: AC-F27-03…08, 15, 16, 19 and the attention state of BR-F27-05.

let app: CatalogApp;
let pl: { uuid: string; id: string };
let de: { uuid: string; id: string };
let developer: string;
let admin: string;
let content: string;
let plEditor: string;

type Definitions = Json & { sections: Json; templates: Json; blocks: Json };
const shop = (): Definitions =>
  JSON.parse(
    readFileSync(
      new URL('../../../packages/layouts/fixtures/shop.definitions.json', import.meta.url),
      'utf8',
    ),
  ) as Definitions;
function withoutHero(): Definitions {
  const definitions = shop();
  Reflect.deleteProperty(definitions.sections, 'hero');
  const home = definitions.templates['home'] as { zones: Json[] };
  home.zones[0] = { key: 'top', accepts: ['product_row'], max: 1 };
  return definitions;
}

type Section = {
  id: string;
  type: string;
  layout: string;
  variant: string | null;
  fields: Json;
  slots: Record<string, { id: string; type: string; fields: Json }>;
  unplaced?: { id: string; type: string }[];
};
type Layout = {
  id: string;
  version: number;
  state: string;
  attention_state: string;
  attention_reasons: Json[];
  channel_id: string | null;
  draft_document: { format: 1; zones: Record<string, Section[]> };
};
type WriteResult = {
  layout: Layout;
  change_class: string;
  warnings: Json[];
  node_id?: string | null;
  moved_to_unplaced?: string[];
};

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
const push = (clientKey: string, definitions: Json, extra: Json = {}) =>
  call(developer, 'POST', '/layout-definition/push', {
    client_key: clientKey,
    definitions,
    sdk_name: '@commerce/storefront-sdk',
    sdk_version: '1.0.0',
    ...extra,
  });
const createLayout = (token: string, body: Json) =>
  call(token, 'POST', '/storefront-layout', { client_key: 'web', template_key: 'home', ...body });
const readLayout = async (id: string) =>
  ok<Layout>(await call(admin, 'GET', `/storefront-layout/${id}`));
const op = (token: string, id: string, verb: string, body: Json) =>
  call(token, 'POST', `/storefront-layout/${id}/${verb}`, body);
const hero = (layout: Layout) => layout.draft_document.zones['top']?.[0] as Section;

async function seedAsset(width: number, height: number): Promise<string> {
  const [row] = await app.inEnvironment(() =>
    db
      .insert(schema.asset)
      .values({
        kind: 'image',
        status: 'ready',
        source: 'upload',
        name: 'Photo',
        seo_filename: 'photo',
        extension: 'jpg',
        mime_type: 'image/jpeg',
        width,
        height,
      })
      .returning({ id: schema.asset.id }),
  );
  return encodePublicId('ast', (row as { id: string }).id);
}

let home: Layout;

beforeAll(async () => {
  app = await startCatalogApp({ slug: 'storefront-layouts' });
  pl = await app.seedChannel('PL', 'PLN');
  de = await app.seedChannel('DE', 'EUR');
  developer = await app.seedKey(['layout_definitions:read', 'layout_definitions:write']);
  admin = await app.seedKey([
    'layouts:read',
    'layouts:write',
    'layouts:structure',
    'layouts:publish',
    'layouts:delete',
  ]);
  content = await app.seedKey(['layouts:read', 'layouts:write']);
  plEditor = await app.seedKey(['layouts:read', 'layouts:write', 'layouts:structure'], [pl.uuid]);
  ok(await call(developer, 'POST', '/storefront-client', { key: 'web', name: 'Web' }), 201);
  ok(await push('web', shop()));
}, 120_000);

afterAll(async () => {
  await app.stop();
});

describe('storefront_layout.create (BR-F27-19)', () => {
  it('seeds every non-fixed zone with the template defaults and field defaults', async () => {
    home = ok<Layout>(await createLayout(admin, { target: { type: 'home' } }), 201);
    expect(decodePublicId('lay', home.id)).toBeDefined();
    expect(home).toMatchObject({ state: 'draft', version: 1, attention_state: 'ok' });
    const zones = home.draft_document.zones;
    expect(Object.keys(zones).sort()).toEqual(['body', 'notices', 'top']);
    expect(hero(home)).toMatchObject({ type: 'hero', layout: '1+2', variant: null, slots: {} });
    expect(hero(home).id).toMatch(/^[0-9A-Za-z]{10}$/);
    expect(zones['notices']?.[0]).toMatchObject({
      type: 'promo_strip',
      fields: { message: 'Welcome', tone: 'info' },
    });
    const events = await app.eventsOf('storefront_layout.created');
    expect(events).toHaveLength(1);
  });

  it('allows one layout per client, target and channel', async () => {
    const again = await createLayout(admin, { target: { type: 'home' } });
    expect(again.status).toBe(409);
    expect(errorOf(again)).toMatchObject({ code: 'UNIQUE', field: 'target' });
    ok(await createLayout(admin, { target: { type: 'home' }, channel_id: de.id }), 201);
  });

  it('checks the template against the target and the client', async () => {
    const mismatch = await createLayout(admin, { target: { type: 'category' } });
    expect(errorOf(mismatch)).toMatchObject({
      code: 'TEMPLATE_TARGET_MISMATCH',
      field: 'template_key',
    });
    const unknown = await createLayout(admin, { target: { type: 'home' }, template_key: 'nope' });
    expect(errorOf(unknown)).toMatchObject({ code: 'TEMPLATE_UNKNOWN', field: 'template_key' });
    const wrongKey = await createLayout(admin, {
      target: { type: 'custom', key: 'announcement_bar' },
      template_key: 'cart_drawer',
    });
    expect(errorOf(wrongKey)).toMatchObject({
      code: 'TEMPLATE_TARGET_MISMATCH',
      field: 'target.key',
    });
    const drawer = ok<Layout>(
      await createLayout(admin, {
        target: { type: 'custom', key: 'cart_drawer' },
        template_key: 'cart_drawer',
      }),
      201,
    );
    expect(drawer.draft_document.zones).toEqual({ upsell: [] });
    const missing = await createLayout(admin, {
      target: { type: 'product', id: encodePublicId('prd', newId()) },
      template_key: 'product',
    });
    expect(errorOf(missing)).toMatchObject({ code: 'REFERENCE_NOT_FOUND', field: 'target.id' });
    const shape = await createLayout(admin, { target: { type: 'home', key: 'x' } });
    expect(errorOf(shape)).toMatchObject({ code: 'INVALID', field: 'target.key' });
  });

  it('refuses a channel the client does not serve', async () => {
    ok(
      await call(developer, 'POST', '/storefront-client', {
        key: 'pl_shop',
        name: 'PL shop',
        channel_ids: [pl.id],
      }),
      201,
    );
    ok(await push('pl_shop', shop()));
    const refused = await createLayout(admin, {
      client_key: 'pl_shop',
      target: { type: 'home' },
      channel_id: de.id,
    });
    expect(errorOf(refused)).toMatchObject({ code: 'CHANNEL_NOT_SERVED', field: 'channel_id' });
  });

  it('needs layouts:structure to create', async () => {
    const denied = await createLayout(content, { target: { type: 'home' }, channel_id: pl.id });
    expect(denied.status).toBe(403);
  });
});

describe('content and structure (AC-F27-03, BR-F27-11)', () => {
  it('lets a content editor change the hero headline', async () => {
    const result = ok<WriteResult>(
      await op(content, home.id, 'set-fields', {
        node_id: hero(home).id,
        fields: { heading: 'Winter sale' },
      }),
    );
    expect(result.change_class).toBe('content');
    expect(hero(result.layout).fields).toEqual({ heading: 'Winter sale' });
    expect(result.layout.version).toBe(2);
    home = result.layout;
  });

  it('refuses a reorder without layouts:structure, with details.change = structure', async () => {
    const first = ok<WriteResult>(
      await op(admin, home.id, 'add-section', { zone: 'body', type: 'product_row' }),
    );
    expect(first.node_id).toMatch(/^[0-9A-Za-z]{10}$/);
    const second = ok<WriteResult>(
      await op(admin, home.id, 'add-section', { zone: 'body', type: 'promo_strip', position: 0 }),
    );
    home = second.layout;
    const body = home.draft_document.zones['body'] as Section[];
    expect(body.map((section) => section.type)).toEqual(['promo_strip', 'product_row']);
    expect(body[0]?.fields).toMatchObject({ message: 'Free shipping', tone: 'info' });

    const reordered = structuredClone(home.draft_document);
    reordered.zones['body'] = [...body].reverse();
    const denied = await call(content, 'PATCH', `/storefront-layout/${home.id}`, {
      draft_document: reordered,
    });
    expect(denied.status).toBe(403);
    expect(errorOf(denied)).toMatchObject({
      code: 'PERMISSION_DENIED',
      details: { change: 'structure' },
    });
    const granular = await op(content, home.id, 'move-section', {
      node_id: body[0]?.id,
      zone: 'body',
      position: 1,
    });
    expect(granular.status).toBe(403);

    const edited = structuredClone(home.draft_document);
    const strip = (edited.zones['body'] as Section[])[0] as Section;
    strip.fields['message'] = 'Free returns';
    const saved = ok<WriteResult>(
      await call(content, 'PATCH', `/storefront-layout/${home.id}`, { draft_document: edited }),
    );
    expect(saved.change_class).toBe('content');
    home = saved.layout;
  });

  it('moves a section keeping its id, and rejects a stale expected_version', async () => {
    const body = home.draft_document.zones['body'] as Section[];
    const moved = ok<WriteResult>(
      await op(admin, home.id, 'move-section', {
        node_id: body[0]?.id,
        zone: 'body',
        position: 1,
        expected_version: home.version,
      }),
    );
    expect(moved.change_class).toBe('structure');
    expect((moved.layout.draft_document.zones['body'] as Section[]).map((s) => s.id)).toEqual([
      body[1]?.id,
      body[0]?.id,
    ]);
    const stale = await op(admin, home.id, 'set-fields', {
      node_id: hero(home).id,
      fields: { heading: 'Old' },
      expected_version: home.version,
    });
    expect(stale.status).toBe(409);
    expect(errorOf(stale)?.code).toBe('CONFLICT');
    home = moved.layout;
  });

  it('rejects unknown keys with their path instead of stripping them (BR-F27-10)', async () => {
    const invented = structuredClone(home.draft_document) as unknown as Json;
    const top = ((invented['zones'] as Json)['top'] as Json[])[0] as Json;
    top['colour'] = 'red';
    const rejected = await call(admin, 'PATCH', `/storefront-layout/${home.id}`, {
      draft_document: invented,
    });
    expect(rejected.status).toBe(422);
    expect(errorOf(rejected)).toMatchObject({ code: 'INVALID', field: 'zones.top[0].colour' });
  });
});

describe('slots and zones (AC-F27-04, 05, 06)', () => {
  it('rejects a block type the slot does not accept, at the slot path', async () => {
    const refused = await op(admin, home.id, 'set-slot-block', {
      section_node_id: hero(home).id,
      slot: 'a',
      type: 'product_card',
    });
    expect(refused.status).toBe(422);
    expect(errorOf(refused)).toMatchObject({
      code: 'SLOT_TYPE_NOT_ALLOWED',
      field: 'zones.top[0].slots.a',
    });
  });

  it('stops at the zone maximum', async () => {
    const wrongType = await op(admin, home.id, 'add-section', { zone: 'body', type: 'hero' });
    expect(errorOf(wrongType)).toMatchObject({
      code: 'SECTION_TYPE_NOT_ALLOWED',
      field: 'zones.body[2].type',
    });
    const added = ok<WriteResult>(
      await op(admin, home.id, 'add-section', { zone: 'body', type: 'faq' }),
    );
    expect(added.layout.draft_document.zones['body']).toHaveLength(3);
    home = added.layout;
    const over = await op(admin, home.id, 'add-section', { zone: 'body', type: 'faq' });
    expect(errorOf(over)).toMatchObject({ code: 'ZONE_LIMIT', field: 'zones.body' });
  });

  it('locks the structure of content_only zones and refuses fixed zones', async () => {
    const locked = await op(admin, home.id, 'add-section', {
      zone: 'notices',
      type: 'promo_strip',
    });
    expect(errorOf(locked)).toMatchObject({
      code: 'ZONE_STRUCTURE_LOCKED',
      field: 'zones.notices',
    });
    const notice = home.draft_document.zones['notices']?.[0] as Section;
    const edited = ok<WriteResult>(
      await op(content, home.id, 'set-fields', {
        node_id: notice.id,
        fields: { message: 'Hello again' },
      }),
    );
    expect(edited.layout.draft_document.zones['notices']?.[0]?.fields['message']).toBe(
      'Hello again',
    );
    home = edited.layout;
    const fixed = await op(admin, home.id, 'add-section', {
      zone: 'brand_story',
      type: 'promo_strip',
    });
    expect(errorOf(fixed)).toMatchObject({ code: 'ZONE_FIXED', field: 'zones.brand_story' });
    const unknownZone = await op(admin, home.id, 'add-section', { zone: 'nope', type: 'faq' });
    expect(errorOf(unknownZone)?.code).toBe('ZONE_UNKNOWN');
  });
});

describe('layout options and unplaced blocks (AC-F27-07, BR-F27-14)', () => {
  it('keeps the blocks that fit and moves the others to unplaced', async () => {
    const sectionId = hero(home).id;
    const a = ok<WriteResult>(
      await op(admin, home.id, 'set-slot-block', {
        section_node_id: sectionId,
        slot: 'a',
        type: 'promo',
        fields: { headline: 'Up to 40% off' },
      }),
    );
    const b = ok<WriteResult>(
      await op(admin, home.id, 'set-slot-block', {
        section_node_id: sectionId,
        slot: 'b',
        type: 'product_card',
      }),
    );
    const c = ok<WriteResult>(
      await op(admin, home.id, 'set-slot-block', {
        section_node_id: sectionId,
        slot: 'c',
        type: 'category_tile',
      }),
    );
    expect(Object.keys(hero(c.layout).slots).sort()).toEqual(['a', 'b', 'c']);
    const switched = ok<WriteResult>(
      await op(admin, home.id, 'set-section-layout', {
        node_id: sectionId,
        layout: 'full',
        variant: 'dark',
      }),
    );
    const section = hero(switched.layout);
    expect(section).toMatchObject({ layout: 'full', variant: 'dark' });
    expect(section.slots['a']?.id).toBe(a.node_id);
    expect(Object.keys(section.slots)).toEqual(['a']);
    expect(section.unplaced?.map((block) => block.id).sort()).toEqual(
      [b.node_id, c.node_id].sort(),
    );
    expect(switched.moved_to_unplaced?.sort()).toEqual([b.node_id, c.node_id].sort());

    // Back to 3x2: the unplaced product card drops into slot d, keeping its id.
    ok(await op(admin, home.id, 'set-section-layout', { node_id: sectionId, layout: '3x2' }));
    const dropped = ok<WriteResult>(
      await op(admin, home.id, 'set-slot-block', {
        section_node_id: sectionId,
        slot: 'd',
        unplaced_node_id: b.node_id,
      }),
    );
    expect(hero(dropped.layout).slots['d']?.id).toBe(b.node_id);
    // An unplaced block can be deleted.
    const removed = ok<WriteResult>(
      await op(admin, home.id, 'remove-section', { node_id: c.node_id }),
    );
    expect(hero(removed.layout).unplaced).toEqual([]);
    // A different block type in a slot is a new node (BR-F27-13).
    const replaced = ok<WriteResult>(
      await op(admin, home.id, 'set-slot-block', {
        section_node_id: sectionId,
        slot: 'd',
        type: 'category_tile',
      }),
    );
    expect(replaced.node_id).not.toBe(b.node_id);
    const cleared = ok<WriteResult>(
      await op(admin, home.id, 'set-slot-block', {
        section_node_id: sectionId,
        slot: 'd',
        type: null,
      }),
    );
    expect(hero(cleared.layout).slots['d']).toBeUndefined();
    const back = ok<WriteResult>(
      await op(admin, home.id, 'set-section-layout', { node_id: sectionId, layout: '1+2' }),
    );
    home = back.layout;
  });

  it('rejects an unknown layout option', async () => {
    const refused = await op(admin, home.id, 'set-section-layout', {
      node_id: hero(home).id,
      layout: '4x4',
    });
    expect(errorOf(refused)).toMatchObject({
      code: 'LAYOUT_OPTION_UNKNOWN',
      field: 'zones.top[0].layout',
    });
  });
});

describe('field values and references (AC-F27-08, BR-F27-15)', () => {
  it('rejects an asset of the wrong aspect ratio and records usage of a good one', async () => {
    const promo = hero(home).slots['a'] as { id: string };
    const square = await seedAsset(1600, 1200);
    const refused = await op(admin, home.id, 'set-fields', {
      node_id: promo.id,
      fields: { image: { asset_id: square } },
    });
    expect(refused.status).toBe(422);
    expect(errorOf(refused)).toMatchObject({
      code: 'ASSET_CONSTRAINT',
      field: 'zones.top[0].slots.a.fields.image',
      details: { reason: 'aspect_ratio' },
    });
    const wide = await seedAsset(1920, 1080);
    home = ok<WriteResult>(
      await op(admin, home.id, 'set-fields', {
        node_id: promo.id,
        fields: { image: { asset_id: wide } },
      }),
    ).layout;
    const usage = await app.inEnvironment(() =>
      db.execute<{ field: string }>(
        sql`select field from asset_usage where entity_type = 'storefront_layout' and entity_id = ${decodePublicId('lay', home.id) ?? ''}::uuid`,
      ),
    );
    expect(usage.rows.map((row) => row.field)).toEqual(['layout.draft']);
    const missing = await op(admin, home.id, 'set-fields', {
      node_id: promo.id,
      fields: { image: { asset_id: encodePublicId('ast', newId()) } },
    });
    expect(errorOf(missing)?.code).toBe('REFERENCE_NOT_FOUND');
  });

  it('rejects text over its max at the field path', async () => {
    const promo = hero(home).slots['a'] as { id: string };
    const long = await op(admin, home.id, 'set-fields', {
      node_id: promo.id,
      fields: { headline: 'x'.repeat(61) },
    });
    expect(long.status).toBe(422);
    expect(errorOf(long)).toMatchObject({
      code: 'INVALID',
      field: 'zones.top[0].slots.a.fields.headline',
      details: { reason: 'max_length', max: 60 },
    });
  });

  it('validates without saving, with the publish checks on request', async () => {
    const check = ok<{ valid: boolean; errors: Json[]; change_class: string }>(
      await op(admin, home.id, 'validate', { for_publish: true }),
    );
    expect(check.valid).toBe(false);
    expect(check.errors).toContainEqual(
      expect.objectContaining({ code: 'REQUIRED', field: 'zones.body[0].fields.products' }),
    );
    expect(check.change_class).toBe('none');
    const write = ok<{ valid: boolean }>(await op(admin, home.id, 'validate', {}));
    expect(write.valid).toBe(true);
    const unchanged = await readLayout(home.id);
    expect(unchanged.version).toBe(home.version);
  });
});

describe('channel restriction (AC-F27-15, BR-F27-18)', () => {
  it('lets a PL-restricted editor change only the PL layout', async () => {
    const plHome = ok<Layout>(
      await createLayout(plEditor, { target: { type: 'home' }, channel_id: pl.id }),
      201,
    );
    expect(plHome.channel_id).toBe(pl.id);
    const all = await op(plEditor, home.id, 'set-fields', {
      node_id: hero(home).id,
      fields: { heading: 'Mine' },
    });
    expect(all.status).toBe(403);
    expect(errorOf(all)?.code).toBe('PERMISSION_DENIED');
    const own = await op(plEditor, plHome.id, 'set-fields', {
      node_id: hero(plHome).id,
      fields: { heading: 'Zimowa wyprzedaż' },
    });
    expect(own.status).toBe(200);
    const deDenied = await createLayout(plEditor, {
      target: { type: 'custom', key: 'cart_drawer' },
      template_key: 'cart_drawer',
      channel_id: de.id,
    });
    expect(deDenied.status).toBe(403);
  });

  it('lists the layouts a restricted reader may see', async () => {
    const listed = ok<{ items: { id: string; channel_id: string | null }[] }>(
      await call(plEditor, 'GET', '/storefront-layout?client_key=web&target_type=home'),
    );
    const channels = listed.items.map((item) => item.channel_id);
    expect(channels).toContain(null);
    expect(channels).toContain(pl.id);
    expect(channels).not.toContain(de.id);
    const deOnly = ok<{ items: Json[] }>(
      await call(admin, 'GET', `/storefront-layout?channel_id=${de.id}`),
    );
    expect(deOnly.items).toHaveLength(1);
  });
});

describe('storefront_layout.targets (F27.9)', () => {
  it('names the templates and placements to anyone who reads layouts', async () => {
    const { clients } = ok<{ clients: Json[] }>(
      await call(content, 'GET', '/storefront-layout-target'),
    );
    expect(clients).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          key: 'web',
          name: 'Web',
          channel_ids: [],
          can_preview: false,
          templates: expect.arrayContaining([
            { key: 'home', label: { en: 'Home page' }, targets: ['home'], custom_keys: [] },
            { key: 'cart_drawer', targets: ['custom'], custom_keys: ['cart_drawer'] },
          ]) as unknown,
        }),
      ]),
    );
  });
});

describe('allowed actions over MCP (AC-F27-16)', () => {
  const audit = new RecordingAuditWriter();
  const handlers = storefrontLayoutHandlers(resolveLayoutsDependencies({ audit }));
  const userId = newId();
  const context = (permissions: string[]) =>
    ({
      environment: app.env,
      operation: 'storefront_layout.allowed_actions',
      principal: {
        actor: { type: 'agent', id: newId() },
        actingAs: { type: 'user', id: userId },
        permissions: new Set(permissions),
      },
      via: { mcp_session_id: 'mcs_test', acting_as: { type: 'user', id: userId } },
      requestId: 'req_test',
      request: { ip: '203.0.113.9', userAgent: null },
    }) as unknown as OperationContext;

  it('offers a catalog manager no structure actions', async () => {
    const catalogManager = context(['layouts:read', 'layouts:write']);
    const actions = await app.inEnvironment(() =>
      handlers.allowed({ id: home.id }, catalogManager),
    );
    expect(actions.can).toEqual({ write: true, structure: false, publish: false, delete: false });
    expect(actions.zones.every((zone) => zone.can_add.length === 0)).toBe(true);
    for (const section of actions.sections) {
      expect(section.layout_options).toEqual([]);
      expect(section.variants).toEqual([]);
      expect(section.can_move).toBe(false);
      expect(section.slots.every((slot) => slot.accepts.length === 0)).toBe(true);
    }
    expect(actions.translatable_paths).toContainEqual({
      node_id: hero(home).id,
      path: 'heading',
    });
    expect(actions.zones.find((zone) => zone.key === 'brand_story')).toMatchObject({
      mode: 'fixed',
      max: 0,
    });
  });

  it('offers a marketing manager the structure choices with thumbnails', async () => {
    const actions = await app.inEnvironment(() =>
      handlers.allowed(
        { id: home.id, node_id: hero(home).id },
        context(['layouts:read', 'layouts:write', 'layouts:structure', 'layouts:publish']),
      ),
    );
    expect(actions.sections).toHaveLength(1);
    const options = actions.sections[0]?.layout_options ?? [];
    expect(options.map((option) => option.key)).toEqual(['1+2', '3x2', 'full']);
    expect(options[0]?.thumbnail).toBe(
      ['+---+---+', '| a | b |', '+---+---+', '| a | c |', '+---+---+'].join('\n'),
    );
    expect(actions.sections[0]?.slots.find((slot) => slot.key === 'a')).toMatchObject({
      required: true,
      accepts: ['promo'],
    });
    expect(actions.zones.find((zone) => zone.key === 'top')?.can_add).toEqual([]);
    expect(Object.keys(actions.block_types)).toContain('promo');
    expect(actions.sections[0]).toMatchObject({ label: { en: 'Hero' } });
  });

  it('lets the agent set fields and audits it with the user it acts for', async () => {
    const result = await app.inEnvironment(() =>
      handlers.setFields(
        { id: home.id, node_id: hero(home).id, fields: { heading: 'Best sellers' } },
        context(['layouts:read', 'layouts:write']),
      ),
    );
    expect(result.change_class).toBe('content');
    home = result.layout as unknown as Layout;
    const entry = audit.entries.at(-1);
    expect(entry).toMatchObject({
      operation: 'storefront_layout.set_fields',
      actor: { type: 'agent' },
      via: { acting_as: { type: 'user', id: userId } },
    });
  });
});

describe('needs attention (BR-F27-05)', () => {
  it('flags the layouts a breaking push affects and clears them when the draft fits again', async () => {
    ok(await call(developer, 'POST', '/storefront-client', { key: 'att', name: 'Attention' }), 201);
    ok(await push('att', shop()));
    const layout = ok<Layout>(
      await createLayout(admin, { client_key: 'att', target: { type: 'home' } }),
      201,
    );
    const rejected = await push('att', withoutHero());
    expect(rejected.status).toBe(409);
    ok(await push('att', withoutHero(), { allow_breaking: true }));
    const flagged = await readLayout(layout.id);
    expect(flagged.attention_state).toBe('needs_attention');
    expect(flagged.attention_reasons[0]).toMatchObject({ code: 'SECTION_TYPE_REMOVED' });
    const listed = ok<{ items: Json[] }>(
      await call(admin, 'GET', '/storefront-layout?attention_state=needs_attention'),
    );
    expect(listed.items).toHaveLength(1);
    ok(await push('att', shop()));
    const cleared = await readLayout(layout.id);
    expect(cleared.attention_state).toBe('ok');
    expect(cleared.attention_reasons).toEqual([]);
    const changes = await app.eventsOf('storefront_layout.attention_changed');
    expect(changes.map((event) => (event.data as { state: string }).state)).toEqual([
      'needs_attention',
      'ok',
    ]);
  });
});

describe('events, delete and environment data', () => {
  it('coalesces updated events and audits every write', async () => {
    const quiet = await app.seedChannel('HU', 'HUF');
    const fresh = ok<Layout>(
      await createLayout(admin, { target: { type: 'home' }, channel_id: quiet.id }),
      201,
    );
    const notice = fresh.draft_document.zones['notices']?.[0] as Section;
    for (const message of ['One', 'Two', 'Three']) {
      ok(await op(content, fresh.id, 'set-fields', { node_id: notice.id, fields: { message } }));
    }
    const updated = await app.eventsOf('storefront_layout.updated');
    const forFresh = updated.filter(
      (event) => event.subject_id === decodePublicId('lay', fresh.id),
    );
    // Three writes within 10 s: one event.
    expect(forFresh).toHaveLength(1);
    expect((forFresh[0]?.data as { change_class: string }).change_class).toBe('content');
    const audit = await app.inEnvironment(() =>
      db.execute<{ operation: string }>(
        sql`select operation from audit_log_entry where resource_type = 'storefront_layout'`,
      ),
    );
    const operations = new Set(audit.rows.map((row) => row.operation));
    for (const name of [
      'storefront_layout.create',
      'storefront_layout.update',
      'storefront_layout.add_section',
      'storefront_layout.set_fields',
      'storefront_layout.set_slot_block',
      'storefront_layout.set_section_layout',
      'storefront_layout.move_section',
      'storefront_layout.remove_section',
    ]) {
      expect(operations).toContain(name);
    }
  });

  it('deletes a layout with its asset usage and emits deleted', async () => {
    const drawer = ok<{ items: { id: string }[] }>(
      await call(admin, 'GET', '/storefront-layout?target_type=custom&client_key=web'),
    ).items[0] as { id: string };
    expect((await call(content, 'DELETE', `/storefront-layout/${drawer.id}`)).status).toBe(403);
    ok(await call(admin, 'DELETE', `/storefront-layout/${drawer.id}`));
    expect((await call(admin, 'GET', `/storefront-layout/${drawer.id}`)).status).toBe(404);
    const deleted = await app.eventsOf('storefront_layout.deleted');
    expect(deleted.map((event) => (event.data as { id: string }).id)).toContain(drawer.id);
  });

  it('deletes channel-scoped layouts with their channel (AC-F27-19, channel part)', async () => {
    const scratch = await app.seedChannel('CZ', 'CZK');
    const layout = ok<Layout>(
      await createLayout(admin, { target: { type: 'home' }, channel_id: scratch.id }),
      201,
    );
    await app.inEnvironment(() =>
      db.execute(sql`delete from channel where id = ${scratch.uuid}::uuid`),
    );
    expect((await call(admin, 'GET', `/storefront-layout/${layout.id}`)).status).toBe(404);
  });

  it('exports, resets and imports the layouts of an environment (S-04)', async () => {
    const before = await app.inEnvironment(() => exportLayoutsData());
    expect(before.storefront_layout.length).toBeGreaterThan(0);
    const json = JSON.parse(JSON.stringify(before)) as typeof before;
    await app.inEnvironment(async () => {
      expect(await resetLayoutsData()).toBe(before.storefront_client.length);
      await importLayoutsData(json, app.env.id);
    });
    const after = await app.inEnvironment(() => exportLayoutsData());
    expect(after.storefront_layout.map((row) => row['id']).sort()).toEqual(
      before.storefront_layout.map((row) => row['id']).sort(),
    );
    const restored = await readLayout(home.id);
    expect(restored.draft_document).toEqual(home.draft_document);
  });
});

describe('definitions for the editor (F27.9)', () => {
  it('answers the fields in the order the shop defines them', async () => {
    const row = (shop()['sections'] as Record<string, { fields: Json }>)['product_row'];
    const drawer = ok<Layout>(
      await createLayout(admin, {
        target: { type: 'custom', key: 'cart_drawer' },
        template_key: 'cart_drawer',
        channel_id: pl.id,
      }),
      201,
    );
    const added = ok<WriteResult>(
      await op(admin, drawer.id, 'add-section', { zone: 'upsell', type: 'product_row' }),
    );
    const actions = ok<{ sections: { node_id: string; fields: Json }[] }>(
      await call(admin, 'GET', `/storefront-layout/${drawer.id}/allowed-actions`),
    );
    const section = actions.sections.find((entry) => entry.node_id === added.node_id);
    expect(Object.keys(section?.fields ?? {})).toEqual(Object.keys(row?.fields ?? {}));

    // BR-F27-16: a required list needs a product before it can be published.
    ok(
      await op(admin, drawer.id, 'set-fields', {
        node_id: added.node_id,
        fields: { products: { source: 'manual', product_ids: [], limit: 4 } },
      }),
    );
    const check = ok<{ errors: Json[] }>(
      await op(admin, drawer.id, 'validate', { for_publish: true }),
    );
    expect(check.errors).toContainEqual(
      expect.objectContaining({
        code: 'REQUIRED',
        field: expect.stringMatching(/fields\.products$/) as unknown,
        details: { min: 1 },
      }),
    );
  });
});
