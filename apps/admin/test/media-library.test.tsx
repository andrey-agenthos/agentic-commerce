import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { renderDashboard } from './dashboard-fixture';
import {
  MEDIA_PERMISSIONS,
  SETTINGS,
  asset,
  folder,
  id22,
  json,
  page,
  session,
} from './media-fixture';

const BASE = '/demo/webshop/production';

type Sent = { method: string; url: string; body: unknown };

type Options = {
  assets?: ReturnType<typeof asset>[];
  trashed?: ReturnType<typeof asset>[];
  usages?: { detachable: boolean }[];
  handle?: (method: string, path: string, body: unknown) => Response | undefined;
  permissions?: string[];
};

function render(path: string, options: Options = {}) {
  const sent: Sent[] = [];
  const assets = options.assets ?? [
    asset(1),
    asset(2, { alt: null }),
    asset(3, { usage_count: 2 }),
  ];
  const view = renderDashboard(path, {
    permissions: options.permissions ?? MEDIA_PERMISSIONS,
    handle: (url, init) => {
      if (!url.startsWith('/env/api/') && !url.startsWith('https://storage.test')) return undefined;
      const method = init?.method ?? 'GET';
      const body: unknown =
        typeof init?.body === 'string' ? JSON.parse(init.body) : (init?.body ?? null);
      sent.push({ method, url, body });
      if (url.startsWith('https://storage.test')) {
        return new Response(null, { status: 200, headers: { etag: '"e1"' } });
      }
      const path = url.slice('/env/api'.length).split('?')[0] ?? '';
      const custom = options.handle?.(method, path, body);
      if (custom) return custom;
      if (path === '/asset-folder' && method === 'GET') {
        return json(200, page([folder(1, 'Products'), folder(2, 'Lookbook')]));
      }
      if (path === '/media-settings') return json(200, SETTINGS);
      if (path === '/asset/preview-urls') {
        const ids = (body as { ids: string[] }).ids;
        return json(200, {
          items: ids.map((id) => ({
            id,
            url: `https://media.test/${id}.jpg`,
            width: 320,
            height: 320,
          })),
        });
      }
      if (path === '/asset' && method === 'GET') {
        return json(
          200,
          page(url.includes('only_trashed=true') ? (options.trashed ?? []) : assets),
        );
      }
      const usages = /^\/asset\/(ast_\w+)\/usages$/.exec(path);
      if (usages) {
        const items = (options.usages ?? []).map((usage, index) => ({
          id: `00000000-0000-4000-8000-00000000000${String(index)}`,
          entity_type: 'product',
          entity_id: `prd_${String(index)}`,
          entity_label: `Navy suit ${String(index)}`,
          field: 'media',
          locale: null,
          sub_ref: null,
          is_storefront_visible: true,
          detachable: usage.detachable,
          url_in_dashboard: null,
          created_at: '2026-01-01T00:00:00.000Z',
        }));
        return json(200, { items, total: items.length, next_after: null });
      }
      const one = /^\/asset\/(ast_\w+)$/.exec(path);
      if (one && method === 'GET') {
        return json(
          200,
          [...assets, ...(options.trashed ?? [])].find((a) => a.id === one[1]),
        );
      }
      if (one && method === 'DELETE')
        return json(200, { status: 'trashed', job_id: null, detached_usages: 0 });
      if (one && method === 'PATCH') {
        const found = assets.find((a) => a.id === one[1]);
        return json(200, { ...found, ...(body as object), version: (found?.version ?? 1) + 1 });
      }
      if (
        path === '/asset/move' ||
        path === '/asset/bulk-update' ||
        path === '/asset/bulk-delete'
      ) {
        const ids = (body as { ids: string[] }).ids;
        return json(200, { items: ids.map((id) => ({ id, ok: true, error: null, asset: null })) });
      }
      const restored = /^\/asset\/(ast_\w+)\/restore$/.exec(path);
      if (restored)
        return json(
          200,
          (options.trashed ?? []).find((a) => a.id === restored[1]),
        );
      return undefined;
    },
  });
  return { ...view, sent };
}

const calls = (sent: Sent[], method: string, fragment: string) =>
  sent.filter((entry) => entry.method === method && entry.url.includes(fragment));

describe('media library (F09 §12.1)', () => {
  it('shows the folder tree and the assets as a grid with their warnings', async () => {
    render(`${BASE}/media`);
    const nav = await screen.findByRole('navigation', { name: 'Folders' });
    expect(within(nav).getByRole('button', { name: /All media/ })).toBeTruthy();
    expect(await within(nav).findByRole('button', { name: /^Products/ })).toBeTruthy();
    expect(within(nav).getByRole('button', { name: /Trash/ })).toBeTruthy();
    const grid = await screen.findByRole('list', { name: 'Assets' });
    expect(within(grid).getByText('Photo 1')).toBeTruthy();
    // Photo 2 has no alt text: a warning icon with its label.
    expect(within(grid).getAllByRole('img', { name: 'Missing alt text' })).toHaveLength(1);
    // Thumbnails come from one `asset.preview_urls` batch.
    await waitFor(() => {
      expect(
        document.querySelector('img[src="https://media.test/ast_0000000000000000000001.jpg"]'),
      ).toBeTruthy();
    });
  });

  it('narrows by folder, quick filter and search through asset.list', async () => {
    const user = userEvent.setup();
    const view = render(`${BASE}/media`);
    const nav = await screen.findByRole('navigation', { name: 'Folders' });
    await user.click(await within(nav).findByRole('button', { name: /^Products/ }));
    await waitFor(() => {
      expect(calls(view.sent, 'GET', `folder_id=${id22('fld', 1)}`).length).toBeGreaterThan(0);
    });
    await user.click(screen.getByRole('button', { name: 'Missing alt' }));
    await waitFor(() => {
      expect(calls(view.sent, 'GET', 'missing_alt=true').length).toBeGreaterThan(0);
    });
    await user.type(screen.getByRole('searchbox', { name: 'Search media' }), 'navy{Enter}');
    await waitFor(() => {
      expect(calls(view.sent, 'GET', 'search=navy').length).toBeGreaterThan(0);
    });
    expect(view.router.state.location.search).toMatchObject({
      folder: id22('fld', 1),
      quick: 'missing_alt',
      q: 'navy',
    });
  });

  it('switches to the list view with the §12.1 columns', async () => {
    const user = userEvent.setup();
    render(`${BASE}/media`);
    await screen.findByRole('list', { name: 'Assets' });
    await user.click(screen.getByRole('button', { name: 'List' }));
    const table = await screen.findByRole('table', { name: 'Assets' });
    for (const header of ['Name', 'Kind', 'Dimensions', 'Size', 'Alt text', 'Used in']) {
      expect(within(table).getByRole('columnheader', { name: header })).toBeTruthy();
    }
    expect(within(table).getByText('IMG_1.jpg')).toBeTruthy();
  });

  it('moves the selection to a folder from the bulk bar', async () => {
    const user = userEvent.setup();
    const view = render(`${BASE}/media`);
    await user.click(await screen.findByRole('checkbox', { name: 'Select Photo 1' }));
    await user.click(screen.getByRole('checkbox', { name: 'Select Photo 2' }));
    const bar = screen.getByRole('toolbar', { name: '2 selected' });
    await user.click(within(bar).getByRole('button', { name: 'Move to folder…' }));
    const dialog = await screen.findByRole('dialog', { name: 'Move 2 assets' });
    await user.click(within(dialog).getByRole('combobox', { name: 'Destination folder' }));
    await user.click(await screen.findByRole('option', { name: 'Lookbook' }));
    await user.click(within(dialog).getByRole('button', { name: 'Move' }));
    await waitFor(() => {
      expect(calls(view.sent, 'POST', '/asset/move')[0]?.body).toEqual({
        ids: [id22('ast', 1), id22('ast', 2)],
        folder_id: id22('fld', 2),
      });
    });
    expect(await screen.findByText('2 updated, 0 failed')).toBeTruthy();
  });

  it('adds tags to the selection', async () => {
    const user = userEvent.setup();
    const view = render(`${BASE}/media`);
    await user.click(await screen.findByRole('checkbox', { name: 'Select Photo 1' }));
    await user.click(screen.getByRole('button', { name: 'Add tags…' }));
    const dialog = await screen.findByRole('dialog', { name: 'Add tags to 1 assets' });
    await user.type(within(dialog).getByLabelText('Tags, separated by commas'), 'SS27, Suits ');
    await user.click(within(dialog).getByRole('button', { name: 'Apply' }));
    await waitFor(() => {
      expect(calls(view.sent, 'POST', '/asset/bulk-update')[0]?.body).toEqual({
        ids: [id22('ast', 1)],
        set: { add_tags: ['ss27', 'suits'] },
      });
    });
  });

  it('opens the detail drawer on click and saves the alt text', async () => {
    const user = userEvent.setup();
    const view = render(`${BASE}/media`);
    await user.click(await screen.findByRole('button', { name: 'Photo 2' }));
    const drawer = await screen.findByRole('complementary', { name: 'Details' });
    await user.type(within(drawer).getByLabelText('Alt text'), 'Navy suit, front');
    await user.click(within(drawer).getByRole('button', { name: 'Save' }));
    await waitFor(() => {
      expect(calls(view.sent, 'PATCH', `/asset/${id22('ast', 2)}`)[0]?.body).toMatchObject({
        alt: 'Navy suit, front',
        expected_version: 1,
      });
    });
    expect(view.router.state.location.search).toMatchObject({ asset: id22('ast', 2) });
  });

  it('marks an image decorative with an explicit empty alt (BR-F09-82)', async () => {
    const user = userEvent.setup();
    const view = render(`${BASE}/media?asset=${id22('ast', 2)}`);
    const drawer = await screen.findByRole('complementary', { name: 'Details' });
    await user.click(within(drawer).getByRole('checkbox', { name: /Decorative image/ }));
    await user.click(within(drawer).getByRole('button', { name: 'Save' }));
    await waitFor(() => {
      expect(calls(view.sent, 'PATCH', `/asset/${id22('ast', 2)}`)[0]?.body).toMatchObject({
        alt: '',
      });
    });
  });
});

describe('delete flows (F09 §12.6)', () => {
  it('moves an unused asset to the trash', async () => {
    const user = userEvent.setup();
    const view = render(`${BASE}/media?asset=${id22('ast', 1)}`);
    const drawer = await screen.findByRole('complementary', { name: 'Details' });
    await user.click(within(drawer).getByRole('button', { name: 'Delete…' }));
    const dialog = await screen.findByRole('dialog', { name: 'Delete ‘Photo 1’?' });
    expect(within(dialog).getByText(/can be restored for 30 days/)).toBeTruthy();
    await user.click(within(dialog).getByRole('button', { name: 'Move to trash' }));
    await waitFor(() => {
      expect(calls(view.sent, 'DELETE', `/asset/${id22('ast', 1)}`)).toHaveLength(1);
    });
    expect(await screen.findByText('‘Photo 1’ moved to trash')).toBeTruthy();
  });

  it('lists the usages of a used asset and deletes it only when the user detaches them', async () => {
    const user = userEvent.setup();
    const view = render(`${BASE}/media?asset=${id22('ast', 3)}`, {
      usages: [{ detachable: true }, { detachable: true }],
    });
    const drawer = await screen.findByRole('complementary', { name: 'Details' });
    await user.click(within(drawer).getByRole('button', { name: 'Delete…' }));
    const dialog = await screen.findByRole('dialog', { name: 'Delete ‘Photo 3’?' });
    expect(await within(dialog).findByText('Navy suit 0')).toBeTruthy();
    const confirm = within(dialog).getByRole('button', { name: 'Remove from 2 places and delete' });
    // "Keep and cancel" is the default: nothing to confirm yet.
    expect((confirm as HTMLButtonElement).disabled).toBe(true);
    await user.click(
      within(dialog).getByRole('radio', { name: 'Remove from all places and delete' }),
    );
    await user.click(confirm);
    await waitFor(() => {
      expect(calls(view.sent, 'DELETE', `/asset/${id22('ast', 3)}`)[0]?.body).toEqual({
        on_usage: 'detach',
      });
    });
  });

  it('cannot detach a usage that is not detachable', async () => {
    const user = userEvent.setup();
    render(`${BASE}/media?asset=${id22('ast', 3)}`, { usages: [{ detachable: false }] });
    const drawer = await screen.findByRole('complementary', { name: 'Details' });
    await user.click(within(drawer).getByRole('button', { name: 'Delete…' }));
    const dialog = await screen.findByRole('dialog', { name: 'Delete ‘Photo 3’?' });
    expect(await within(dialog).findByText(/Replace it there first/)).toBeTruthy();
    const detach = within(dialog).getByRole('radio', { name: 'Remove from all places and delete' });
    expect((detach as HTMLButtonElement).disabled).toBe(true);
  });

  it('summarises a bulk delete and trashes only the unused ones by default', async () => {
    const user = userEvent.setup();
    const view = render(`${BASE}/media`);
    for (const name of ['Photo 1', 'Photo 3']) {
      await user.click(await screen.findByRole('checkbox', { name: `Select ${name}` }));
    }
    await user.click(screen.getByRole('button', { name: 'Delete…' }));
    const dialog = await screen.findByRole('dialog', { name: 'Delete 2 assets?' });
    expect(within(dialog).getByText('1 unused will be moved to trash; 1 are in use.')).toBeTruthy();
    await user.click(within(dialog).getByRole('button', { name: 'Delete…' }));
    await waitFor(() => {
      expect(calls(view.sent, 'POST', '/asset/bulk-delete')[0]?.body).toEqual({
        ids: [id22('ast', 1)],
        on_usage: 'block',
      });
    });
  });

  it('restores from the trash view and shows its empty state rule', async () => {
    const user = userEvent.setup();
    const trashed = asset(7, { deleted_at: '2026-01-02T00:00:00.000Z' });
    const view = render(`${BASE}/media?folder=trash`, { trashed: [trashed] });
    await user.click(await screen.findByRole('checkbox', { name: 'Select Photo 7' }));
    await user.click(screen.getByRole('button', { name: 'Restore' }));
    await waitFor(() => {
      expect(calls(view.sent, 'POST', `/asset/${id22('ast', 7)}/restore`)).toHaveLength(1);
    });
    expect(await screen.findByText('‘Photo 7’ restored')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Empty trash' })).toBeTruthy();
  });

  it('shows the trash empty state with the retention days', async () => {
    render(`${BASE}/media?folder=trash`);
    expect(
      await screen.findByText('Trash is empty. Deleted media stays here for 30 days.'),
    ).toBeTruthy();
  });
});

describe('folders and empty states (F09 §12.1)', () => {
  it('creates a folder and explains a duplicate name', async () => {
    const user = userEvent.setup();
    let attempt = 0;
    const view = render(`${BASE}/media`, {
      handle: (method, path) => {
        if (method !== 'POST' || path !== '/asset-folder') return undefined;
        attempt += 1;
        return attempt === 1
          ? json(422, {
              errors: [{ code: 'UNIQUE', message: 'taken', message_key: 'errors.UNIQUE' }],
              request_id: 'r',
              documentation_url: 'd',
            })
          : json(201, folder(9, 'Shoes'));
      },
    });
    await user.click(await screen.findByRole('button', { name: 'New folder' }));
    const dialog = await screen.findByRole('dialog', { name: 'New folder' });
    await user.click(within(dialog).getByRole('button', { name: 'Create' }));
    expect(within(dialog).getByRole('alert').textContent).toBe('Enter a name.');
    await user.type(within(dialog).getByLabelText('Folder name'), 'Products');
    await user.click(within(dialog).getByRole('button', { name: 'Create' }));
    expect(
      await within(dialog).findByText('A folder with this name already exists here.'),
    ).toBeTruthy();
    await user.clear(within(dialog).getByLabelText('Folder name'));
    await user.type(within(dialog).getByLabelText('Folder name'), 'Shoes');
    await user.click(within(dialog).getByRole('button', { name: 'Create' }));
    await waitFor(() => {
      expect(screen.queryByRole('dialog', { name: 'New folder' })).toBeNull();
    });
    expect(calls(view.sent, 'POST', '/asset-folder').at(-1)?.body).toEqual({ name: 'Shoes' });
  });

  it('offers the first upload in an empty library and "Clear filters" when filters hide everything', async () => {
    const user = userEvent.setup();
    render(`${BASE}/media`, { assets: [] });
    expect(await screen.findByText('Upload your first media')).toBeTruthy();
    await user.click(screen.getByRole('button', { name: 'Unused' }));
    expect(await screen.findByText('No media matches your filters')).toBeTruthy();
    await user.click(screen.getByRole('button', { name: 'Clear filters' }));
    expect(await screen.findByText('Upload your first media')).toBeTruthy();
  });

  it('hides write actions from a read-only user', async () => {
    render(`${BASE}/media`, { permissions: ['assets:read'] });
    await screen.findByRole('list', { name: 'Assets' });
    expect(screen.queryByRole('button', { name: 'Upload' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'New folder' })).toBeNull();
  });
});

describe('uploads (F09 §12.3)', () => {
  it('pre-checks files, uploads the valid ones and shows them in the queue panel', async () => {
    const user = userEvent.setup();
    const created = session(1);
    const view = render(`${BASE}/media?folder=${id22('fld', 1)}`, {
      handle: (method, path) => {
        if (method === 'POST' && path === '/upload-session') {
          return json(201, {
            session: created,
            asset_id: created.asset_id,
            upload: {
              mode: 'direct',
              method: 'PUT',
              url: 'https://storage.test/put/1',
              headers: { 'content-type': 'image/jpeg' },
              expires_at: '2026-01-02T00:00:00.000Z',
            },
          });
        }
        if (method === 'POST' && path === `/upload-session/${created.id}/complete`) {
          return json(200, { ...created, status: 'completed' });
        }
        if (method === 'GET' && path === `/asset/${created.asset_id}`) {
          return json(200, asset(901, { id: created.asset_id, name: 'new.jpg' }));
        }
        return undefined;
      },
    });
    await user.click(await screen.findByRole('button', { name: 'Upload' }));
    const dialog = await screen.findByRole('dialog', { name: 'Upload files' });
    const good = new File(['hello'], 'new.jpg', { type: 'image/jpeg' });
    const huge = new File(['x'], 'huge.jpg', { type: 'image/jpeg' });
    Object.defineProperty(huge, 'size', { value: 20 * 1024 * 1024 });
    const bad = new File(['x'], 'script.exe', { type: 'image/x-exe' });
    await user.upload(within(dialog).getByLabelText(/^Files/), [good, huge, bad]);
    expect(within(dialog).getByText(/the maximum for images is/)).toBeTruthy();
    expect(within(dialog).getByText('This file type is not allowed.')).toBeTruthy();
    await user.click(within(dialog).getByRole('button', { name: 'Upload 1 files' }));

    const panel = await screen.findByRole('region', { name: 'Uploads' });
    expect(await within(panel).findByText('Ready')).toBeTruthy();
    expect(calls(view.sent, 'POST', '/upload-session')[0]?.body).toMatchObject({
      flow: 'direct',
      filename: 'new.jpg',
      declared_bytes: 5,
      declared_mime_type: 'image/jpeg',
      // Uploads land in the folder the library shows.
      target_folder_id: id22('fld', 1),
      visibility: 'public',
    });
    expect(calls(view.sent, 'PUT', 'https://storage.test/put/1')).toHaveLength(1);
    expect(calls(view.sent, 'POST', `/upload-session/${created.id}/complete`)).toHaveLength(1);
    expect(within(panel).getByText('1 of 1 uploaded')).toBeTruthy();
  });

  it('offers "Use existing" for a duplicate in warn mode', async () => {
    const user = userEvent.setup();
    const created = session(2);
    const view = render(`${BASE}/media`, {
      handle: (method, path) => {
        if (method === 'POST' && path === '/upload-session') {
          return json(201, {
            session: created,
            asset_id: created.asset_id,
            upload: {
              mode: 'direct',
              method: 'PUT',
              url: 'https://storage.test/put/2',
              headers: {},
              expires_at: '2026-01-02T00:00:00.000Z',
            },
          });
        }
        if (path.endsWith('/complete')) {
          return json(200, {
            ...created,
            status: 'completed',
            dedupe_result: { duplicate_of: id22('ast', 1), action: 'warned' },
          });
        }
        return undefined;
      },
    });
    await user.click(await screen.findByRole('button', { name: 'Upload' }));
    const dialog = await screen.findByRole('dialog', { name: 'Upload files' });
    await user.upload(
      within(dialog).getByLabelText(/^Files/),
      new File(['hello'], 'copy.jpg', { type: 'image/jpeg' }),
    );
    await user.click(within(dialog).getByRole('button', { name: 'Upload 1 files' }));
    const panel = await screen.findByRole('region', { name: 'Uploads' });
    await user.click(await within(panel).findByRole('button', { name: 'Use existing' }));
    await waitFor(() => {
      expect(calls(view.sent, 'DELETE', `/asset/${created.asset_id}`)).toHaveLength(1);
    });
    expect(await within(panel).findByText('Ready')).toBeTruthy();
  });
  it('imports from URLs and explains a refused address (F09.8)', async () => {
    const user = userEvent.setup();
    const view = render(`${BASE}/media`, {
      handle: (method, path) => {
        if (method === 'POST' && path === '/asset/import-from-url') {
          return json(200, {
            items: [
              {
                url: 'https://cdn.example.com/a.jpg',
                session_id: id22('upl', 1),
                asset_id: null,
                error: null,
              },
              {
                url: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ',
                session_id: null,
                asset_id: id22('ast', 9),
                error: null,
              },
              {
                url: 'http://169.254.169.254/latest',
                session_id: null,
                asset_id: null,
                error: { code: 'URL_NOT_ALLOWED', reason: 'private_address' },
              },
            ],
          });
        }
        return undefined;
      },
    });
    await user.click(await screen.findByRole('button', { name: 'More upload options' }));
    await user.click(await screen.findByRole('menuitem', { name: 'Import from URLs' }));
    const dialog = await screen.findByRole('dialog', { name: 'Import from URLs' });
    await user.type(
      within(dialog).getByRole('textbox'),
      'https://cdn.example.com/a.jpg{Enter}https://www.youtube.com/watch?v=dQw4w9WgXcQ{Enter}http://169.254.169.254/latest',
    );
    await user.click(within(dialog).getByRole('radio', { name: 'Import it again' }));
    await user.click(within(dialog).getByRole('button', { name: 'Import 3 URLs' }));
    const results = await within(dialog).findByRole('region', { name: 'Results' });
    expect(within(results).getByText('Importing')).toBeTruthy();
    expect(within(results).getByText('External video')).toBeTruthy();
    expect(within(results).getByText(/This address is not allowed/)).toBeTruthy();
    const [call] = calls(view.sent, 'POST', '/asset/import-from-url');
    expect(call?.body).toMatchObject({
      on_duplicate: 'create',
      items: [
        { url: 'https://cdn.example.com/a.jpg', visibility: 'public' },
        { url: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ' },
        { url: 'http://169.254.169.254/latest' },
      ],
    });
  });
});
