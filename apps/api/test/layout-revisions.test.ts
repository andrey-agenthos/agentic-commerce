import { readFileSync } from 'node:fs';
import { decodePublicId } from '@commerce/contracts';
import { db, sql } from '@commerce/db';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { DerivedPreviewKeys, verifyPreviewToken } from '../src/layouts/preview.js';
import {
  errorOf,
  startCatalogApp,
  type ApiResult,
  type CatalogApp,
  type Json,
} from './support/catalog-app.js';

// F27.4 publish, revisions and preview: AC-F27-09, AC-F27-10 (admin part), AC-F27-14, BR-F27-16,
// BR-F27-22 and BR-F27-33.

let app: CatalogApp;
let pl: { uuid: string; id: string };
let de: { uuid: string; id: string };
let developer: string;
let admin: string;
let editor: string;

type Section = { id: string; type: string; fields: Json };
type Layout = {
  id: string;
  version: number;
  state: string;
  has_unpublished_changes: boolean;
  published_revision: { id: string; number: number } | null;
  draft_document: { format: 1; zones: Record<string, Section[]> };
};
type Revision = {
  id: string;
  number: number;
  current: boolean;
  restored_from_revision_id: string | null;
};
type Published = { layout: Layout; revision: Revision; warnings: Json[] };

/** The shared fixture plus a `banner` placement whose default section is publishable as seeded. */
function definitions(): Json {
  const shop = JSON.parse(
    readFileSync(
      new URL('../../../packages/layouts/fixtures/shop.definitions.json', import.meta.url),
      'utf8',
    ),
  ) as { templates: Json };
  shop.templates['banner'] = {
    targets: ['custom'],
    custom_keys: ['banner', 'strip'],
    zones: [
      {
        key: 'main',
        accepts: ['promo_strip'],
        min: 1,
        max: 3,
        mode: 'open',
        default: [{ type: 'promo_strip', fields: { message: 'Hello' } }],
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
const readLayout = async (id: string) =>
  ok<Layout>(await call(admin, 'GET', `/storefront-layout/${id}`));
const main = (layout: Layout) => layout.draft_document.zones['main'] ?? [];

async function createBanner(key: string): Promise<Layout> {
  return ok<Layout>(
    await call(admin, 'POST', '/storefront-layout', {
      client_key: 'web',
      template_key: 'banner',
      target: { type: 'custom', key },
    }),
    201,
  );
}
async function setMessage(layout: Layout, message: string): Promise<Layout> {
  const section = main(layout)[0] as Section;
  return ok<{ layout: Layout }>(
    await op(admin, layout.id, 'set-fields', { node_id: section.id, fields: { message } }),
  ).layout;
}

beforeAll(async () => {
  app = await startCatalogApp({ slug: 'layout-revisions' });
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
  editor = await app.seedKey(['layouts:read', 'layouts:write', 'layouts:structure']);
  ok(
    await call(developer, 'POST', '/storefront-client', {
      key: 'web',
      name: 'Web',
      channel_ids: [pl.id],
      preview_url_template: 'https://shop.example/api/draft?path={path}&token={token}',
    }),
    201,
  );
  ok(
    await call(developer, 'POST', '/layout-definition/push', {
      client_key: 'web',
      definitions: definitions(),
      sdk_name: '@commerce/storefront-sdk',
      sdk_version: '1.0.0',
    }),
  );
}, 120_000);

afterAll(async () => {
  await app.stop();
});

describe('publish (AC-F27-09, BR-F27-16)', () => {
  let banner: Layout;

  it('needs layouts:publish', async () => {
    banner = await createBanner('banner');
    expect(banner.state).toBe('draft');
    const denied = await op(editor, banner.id, 'publish');
    expect(denied.status).toBe(403);
  });

  it('creates revision n+1, moves the layout to published and emits published', async () => {
    const first = ok<Published>(await op(admin, banner.id, 'publish'));
    expect(first.revision).toMatchObject({
      number: 1,
      current: true,
      restored_from_revision_id: null,
    });
    expect(first.layout).toMatchObject({
      state: 'published',
      has_unpublished_changes: false,
      published_revision: { id: first.revision.id, number: 1 },
    });
    const again = await op(admin, banner.id, 'publish');
    expect(errorOf(again)?.code).toBe('STATE_TRANSITION');

    banner = await setMessage(first.layout, 'Summer sale');
    expect(banner.state).toBe('changed');
    const second = ok<Published>(
      await op(admin, banner.id, 'publish', { expected_version: banner.version }),
    );
    expect(second.revision.number).toBe(2);
    expect(second.layout.state).toBe('published');
    banner = second.layout;

    const events = await app.eventsOf('storefront_layout.published');
    const mine = events.filter((event) => event.subject_id === decodePublicId('lay', banner.id));
    expect(
      mine.map((event) => (event.data as { revision_number: number }).revision_number),
    ).toEqual([1, 2]);
    expect(mine[1]?.data).toMatchObject({
      layout_id: banner.id,
      client_key: 'web',
      target: { type: 'custom', key: 'banner' },
      channel_id: null,
    });
    const revision = await app.inEnvironment(() =>
      db.execute<{ document: { zones: Record<string, Section[]> } }>(
        sql`select document from storefront_layout_revision where id = ${decodePublicId('lrv', second.revision.id) ?? ''}::uuid`,
      ),
    );
    expect(revision.rows[0]?.document.zones['main']?.[0]?.fields['message']).toBe('Summer sale');
    const audit = await app.inEnvironment(() =>
      db.execute<{ n: number }>(
        sql`select count(*)::int as n from audit_log_entry where operation = 'storefront_layout.publish'`,
      ),
    );
    expect(audit.rows[0]?.n).toBe(2);
  });

  it('runs the publish checks: zone minimums, attention, version', async () => {
    const section = main(banner)[0] as Section;
    const removed = ok<{ layout: Layout }>(
      await op(admin, banner.id, 'remove-section', { node_id: section.id }),
    ).layout;
    expect(main(removed)).toHaveLength(0);
    const tooFew = await op(admin, banner.id, 'publish');
    expect(tooFew.status).toBe(422);
    expect(errorOf(tooFew)).toMatchObject({ code: 'ZONE_LIMIT', field: 'zones.main' });
    const stale = await op(admin, banner.id, 'publish', { expected_version: banner.version });
    expect(errorOf(stale)?.code).toBe('CONFLICT');

    await app.inEnvironment(() =>
      db.execute(
        sql`update storefront_layout set attention_state = 'needs_attention' where id = ${decodePublicId('lay', banner.id) ?? ''}::uuid`,
      ),
    );
    const blocked = await op(admin, banner.id, 'publish');
    expect(blocked.status).toBe(409);
    expect(errorOf(blocked)?.code).toBe('NEEDS_ATTENTION');
    await app.inEnvironment(() =>
      db.execute(
        sql`update storefront_layout set attention_state = 'ok' where id = ${decodePublicId('lay', banner.id) ?? ''}::uuid`,
      ),
    );
  });

  it('discards the draft back to the current revision', async () => {
    const discarded = ok<Layout>(await op(editor, banner.id, 'discard-draft'));
    expect(discarded.state).toBe('published');
    expect(main(discarded)[0]?.fields['message']).toBe('Summer sale');
    expect(discarded.draft_document).toEqual(banner.draft_document);

    const fresh = await createBanner('strip');
    const never = await op(admin, fresh.id, 'discard-draft');
    expect(never.status).toBe(409);
    expect(errorOf(never)?.code).toBe('STATE_TRANSITION');
  });
});

describe('revisions and restore (AC-F27-14, BR-F27-22)', () => {
  it('restores revision 3 into the draft and records it on the next publish', async () => {
    const created = ok<Layout>(
      await call(admin, 'POST', '/storefront-layout', {
        client_key: 'web',
        template_key: 'banner',
        target: { type: 'custom', key: 'banner' },
        channel_id: pl.id,
      }),
      201,
    );
    let layout = created;
    const drafts: Layout['draft_document'][] = [];
    for (const n of [1, 2, 3, 4, 5]) {
      layout = await setMessage(layout, `Message ${String(n)}`);
      if (n === 4) {
        // A structure change between revisions: revision 5 has two sections.
        layout = ok<{ layout: Layout }>(
          await op(admin, layout.id, 'add-section', { zone: 'main', type: 'promo_strip' }),
        ).layout;
      }
      drafts.push(layout.draft_document);
      layout = ok<Published>(await op(admin, layout.id, 'publish')).layout;
    }
    expect(layout.published_revision?.number).toBe(5);

    const listed = ok<{
      items: Revision[];
      page_info: { has_next_page: boolean; end_cursor: string };
    }>(await call(admin, 'GET', `/storefront-layout/${layout.id}/revisions?first=2`));
    expect(listed.items.map((revision) => revision.number)).toEqual([5, 4]);
    expect(listed.items[0]?.current).toBe(true);
    expect(listed.page_info.has_next_page).toBe(true);
    const rest = ok<{ items: Revision[] }>(
      await call(
        admin,
        'GET',
        `/storefront-layout/${layout.id}/revisions?first=10&after=${listed.page_info.end_cursor}`,
      ),
    );
    const third = rest.items.find((revision) => revision.number === 3) as Revision;
    expect(rest.items.map((revision) => revision.number)).toEqual([3, 2, 1]);

    const restored = ok<{ layout: Layout; change_class: string }>(
      await op(editor, layout.id, 'restore-revision', { revision_id: third.id }),
    );
    expect(restored.change_class).toBe('structure');
    // The draft equals revision 3, node ids included; the storefront still has revision 5.
    expect(restored.layout.draft_document).toEqual(drafts[2]);
    expect(restored.layout.state).toBe('changed');
    expect(restored.layout.published_revision?.number).toBe(5);

    const republished = ok<Published>(await op(admin, layout.id, 'publish'));
    expect(republished.revision).toMatchObject({ number: 6, restored_from_revision_id: third.id });
    const after = await readLayout(layout.id);
    expect(after.state).toBe('published');
    const unknown = await op(admin, layout.id, 'restore-revision', {
      revision_id: 'lrv_0000000000000000000000',
    });
    expect(errorOf(unknown)).toMatchObject({ code: 'NOT_FOUND', field: 'revision_id' });
  });

  it('needs layouts:structure to restore', async () => {
    const writer = await app.seedKey(['layouts:read', 'layouts:write']);
    const layouts = ok<{ items: { id: string }[] }>(
      await call(admin, 'GET', `/storefront-layout?target_key=banner&channel_id=${pl.id}`),
    );
    const id = layouts.items[0]?.id ?? '';
    const revisions = ok<{ items: Revision[] }>(
      await call(admin, 'GET', `/storefront-layout/${id}/revisions`),
    );
    const refused = await op(writer, id, 'restore-revision', {
      revision_id: revisions.items[1]?.id ?? '',
    });
    expect(refused.status).toBe(403);
  });
});

describe('preview tokens (AC-F27-10 admin part, BR-F27-33)', () => {
  let layout: Layout;
  const keys = new DerivedPreviewKeys();
  const secretOf = async (id: string) => {
    const rows = await app.inEnvironment(() =>
      db.execute<{ preview_secret: string; environment_id: string }>(
        sql`select preview_secret, environment_id from storefront_layout where id = ${decodePublicId('lay', id) ?? ''}::uuid`,
      ),
    );
    return rows.rows[0] as { preview_secret: string; environment_id: string };
  };

  it('signs a token bound to layout, channel, locale and expiry', async () => {
    layout = ok<Layout>(
      await call(admin, 'POST', '/storefront-layout', {
        client_key: 'web',
        template_key: 'home',
        target: { type: 'home' },
      }),
      201,
    );
    const issued = ok<{ token: string; preview_url: string | null; expires_at: string }>(
      await op(editor, layout.id, 'preview-token', { channel_id: pl.id, locale: 'pl', ttl_s: 600 }),
    );
    const expires = new Date(issued.expires_at).getTime();
    expect(expires - Date.now()).toBeGreaterThan(590_000);
    expect(expires - Date.now()).toBeLessThanOrEqual(600_000);
    expect(issued.preview_url).toBe(
      `https://shop.example/api/draft?path=%2F&token=${encodeURIComponent(issued.token)}`,
    );
    const { preview_secret: secret, environment_id: env } = await secretOf(layout.id);
    const claims = verifyPreviewToken(issued.token, keys.environmentKey(env), secret);
    expect(claims).toMatchObject({ layoutId: layout.id, channelId: pl.id, locale: 'pl' });

    // Expired: 60 s tokens fail a minute later.
    const short = ok<{ token: string }>(
      await op(editor, layout.id, 'preview-token', { channel_id: pl.id, ttl_s: 60 }),
    );
    expect(() =>
      verifyPreviewToken(
        short.token,
        keys.environmentKey(env),
        secret,
        new Date(Date.now() + 61_000),
      ),
    ).toThrow(
      expect.objectContaining({
        items: [expect.objectContaining({ code: 'INVALID_PREVIEW_TOKEN' })],
      }) as Error,
    );
    // Another environment's key does not verify it.
    expect(() => verifyPreviewToken(issued.token, keys.environmentKey('other'), secret)).toThrow();

    const audit = await app.inEnvironment(() =>
      db.execute<{ n: number }>(
        sql`select count(*)::int as n from audit_log_entry where operation = 'storefront_layout.preview_token'`,
      ),
    );
    expect(audit.rows[0]?.n).toBe(2);
  });

  it('rejects a channel the client does not serve and limits ttl', async () => {
    const notServed = await op(editor, layout.id, 'preview-token', { channel_id: de.id });
    expect(errorOf(notServed)?.code).toBe('CHANNEL_NOT_SERVED');
    const tooLong = await op(editor, layout.id, 'preview-token', {
      channel_id: pl.id,
      ttl_s: 90_000,
    });
    expect(tooLong.status).toBe(422);
  });

  it('revokes every token when the preview secret is rotated', async () => {
    const issued = ok<{ token: string }>(
      await op(editor, layout.id, 'preview-token', { channel_id: pl.id }),
    );
    const before = await secretOf(layout.id);
    ok(await op(editor, layout.id, 'rotate-preview-secret'));
    const after = await secretOf(layout.id);
    expect(after.preview_secret).not.toBe(before.preview_secret);
    expect(() =>
      verifyPreviewToken(
        issued.token,
        keys.environmentKey(after.environment_id),
        after.preview_secret,
      ),
    ).toThrow(
      expect.objectContaining({
        items: [expect.objectContaining({ code: 'INVALID_PREVIEW_TOKEN' })],
      }) as Error,
    );
  });
});
