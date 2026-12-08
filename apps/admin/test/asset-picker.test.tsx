import type { Asset } from '@commerce/contracts';
import { QueryClient } from '@tanstack/react-query';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { ComponentProps } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { Providers } from '../src/app/providers';
import { AssetPicker, assetProblem } from '../src/shared/inputs';
import { UploadQueueProvider } from '../src/shared/uploads';
import { SETTINGS, asset, id22, json, page, session } from './media-fixture';

type Sent = { method: string; url: string; body: unknown };
type Handle = (method: string, path: string, url: string, body: unknown) => Response | undefined;

const LIBRARY = [
  asset(1),
  asset(2),
  asset(3),
  asset(4, { visibility: 'private' }),
  asset(5, { width: 200, height: 200 }),
  asset(6, { kind: 'document', mime_type: 'application/pdf', width: null, height: null }),
];

function urlOf(input: string | URL | Request): string {
  return typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
}

function setup(
  props: Partial<ComponentProps<typeof AssetPicker>> = {},
  options: { handle?: Handle; recent?: string[] } = {},
) {
  const sent: Sent[] = [];
  const onConfirm = vi.fn<(assets: Asset[], alts: Record<string, string>) => void>();
  const fetchStub = vi.fn((input: string | URL | Request, init?: RequestInit) => {
    const url = urlOf(input);
    const method = init?.method ?? 'GET';
    const body: unknown =
      typeof init?.body === 'string' ? JSON.parse(init.body) : (init?.body ?? null);
    sent.push({ method, url, body });
    const path =
      url
        .replace(/^https?:\/\/[^/]+/, '')
        .replace(/^\/env\/api/, '')
        .split('?')[0] ?? '';
    const custom = options.handle?.(method, path, url, body);
    if (custom) return Promise.resolve(custom);
    if (url.startsWith('https://storage.test')) {
      return Promise.resolve(new Response(null, { status: 200, headers: { etag: '"e"' } }));
    }
    if (path === '/media-settings') return Promise.resolve(json(200, SETTINGS));
    if (path === '/asset-folder') return Promise.resolve(json(200, page([])));
    if (path === '/asset/preview-urls') return Promise.resolve(json(200, { items: [] }));
    if (path === '/user-preference' && method === 'GET') {
      return Promise.resolve(
        json(200, { values: { 'media.picker_recent': options.recent ?? [] }, defaults: [] }),
      );
    }
    if (path === '/user-preference') return Promise.resolve(json(200, { values: {} }));
    if (path === '/asset' && method === 'GET') {
      const ids = new URL(url, 'http://x').searchParams.get('ids');
      const items =
        ids === null ? LIBRARY : LIBRARY.filter((item) => ids.split(',').includes(item.id));
      return Promise.resolve(json(200, page(items)));
    }
    return Promise.resolve(json(404, { errors: [] }));
  });
  const api = { baseUrl: '', environmentId: 'env_prod', fetch: fetchStub as typeof fetch };
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <Providers queryClient={queryClient}>
      <UploadQueueProvider api={api} pollMs={10}>
        <AssetPicker
          api={api}
          open
          onOpenChange={() => undefined}
          onConfirm={onConfirm}
          {...props}
        />
      </UploadQueueProvider>
    </Providers>,
  );
  return { sent, onConfirm };
}

const select = (name: string) => screen.findByRole('button', { name: `Select ${name}` });

describe('AssetPicker (F09 §12.5)', () => {
  it('keeps an ordered tray with a count, reorder and remove, and inserts in tray order', async () => {
    const user = userEvent.setup();
    const { onConfirm } = setup({ max: 3 });
    for (const name of ['Photo 1', 'Photo 2', 'Photo 3']) await user.click(await select(name));
    const tray = screen.getByRole('region', { name: 'Selection' });
    expect(screen.getByText('3 / 3')).toBeTruthy();
    await user.click(await select('Photo 2'));
    expect(screen.getByText('2 / 3')).toBeTruthy();
    await user.click(await select('Photo 2'));
    // Max reached: a fourth is refused with the reason.
    await user.click(screen.getByRole('button', { name: 'Select Photo 6' }));
    expect(screen.getByRole('status').textContent).toBe('You can choose up to 3 assets.');
    await user.click(within(tray).getByRole('button', { name: 'Move Photo 2 earlier' }));
    await user.click(within(tray).getByRole('button', { name: 'Remove Photo 3' }));
    await user.click(screen.getByRole('button', { name: 'Insert (2)' }));
    expect(onConfirm.mock.calls[0]?.[0].map((item) => item.name)).toEqual(['Photo 1', 'Photo 2']);
  });

  it('disables assets the field cannot take and says why', async () => {
    const user = userEvent.setup();
    setup({ minWidth: 400, acceptKinds: ['image'], max: 5 });
    const priv = await select('Photo 4');
    expect(priv.getAttribute('aria-disabled')).toBe('true');
    await user.click(priv);
    expect(screen.getByRole('status').textContent).toBe('Private assets cannot be used here.');
    await user.click(await select('Photo 5'));
    expect(screen.getByRole('status').textContent).toBe('Image must be at least 400 px wide.');
    await user.hover(await select('Photo 4'));
    expect((await screen.findByRole('tooltip')).textContent).toBe(
      'Private assets cannot be used here.',
    );
    expect(screen.getByRole('button', { name: 'Insert (0)' })).toHaveProperty('disabled', true);
  });

  it('applies accept_mime, visibility private and min', () => {
    const pdf = asset(6, { kind: 'document', mime_type: 'application/pdf' });
    const png = asset(1, { mime_type: 'image/png' });
    expect(assetProblem(png, { acceptMime: ['application/pdf'] })).toBe('kind');
    expect(assetProblem(pdf, { acceptMime: ['application/*'] })).toBeNull();
    expect(assetProblem(png, { visibility: 'private' })).toBe('public');
    expect(assetProblem(asset(9, { status: 'failed' }), {})).toBe('failed');
    expect(assetProblem(asset(9, { width: 100, height: 50 }), { minHeight: 100 })).toBe('height');
  });

  it('needs `min` assets before Insert is enabled', async () => {
    const user = userEvent.setup();
    setup({ min: 2, max: 4 });
    await user.click(await select('Photo 1'));
    expect(screen.getByRole('button', { name: 'Insert (1)' })).toHaveProperty('disabled', true);
    await user.click(await select('Photo 2'));
    expect(screen.getByRole('button', { name: 'Insert (2)' })).toHaveProperty('disabled', false);
  });

  it('pre-selects the initial selection in order', async () => {
    const user = userEvent.setup();
    const { onConfirm, sent } = setup({
      max: 5,
      initialSelection: [id22('ast', 3), id22('ast', 1)],
    });
    const tray = screen.getByRole('region', { name: 'Selection' });
    expect(await within(tray).findByText('Photo 3')).toBeTruthy();
    expect(sent.some((entry) => entry.url.includes(`ids=${id22('ast', 3)}`))).toBe(true);
    await user.click(screen.getByRole('button', { name: 'Insert (2)' }));
    expect(onConfirm.mock.calls[0]?.[0].map((item) => item.name)).toEqual(['Photo 3', 'Photo 1']);
  });

  it('uploads in the picker and selects the new asset while it processes', async () => {
    const user = userEvent.setup();
    const created = session(1);
    const fresh = asset(901, { name: 'new.jpg', status: 'processing' });
    const { onConfirm, sent } = setup(
      { defaultFolderId: id22('fld', 1) },
      {
        handle: (method, path, url) => {
          if (method === 'POST' && path === '/upload-session') {
            return json(201, {
              session: created,
              asset_id: created.asset_id,
              upload: {
                mode: 'direct',
                method: 'PUT',
                url: 'https://storage.test/put/1',
                headers: {},
                expires_at: '2026-01-02T00:00:00.000Z',
              },
            });
          }
          if (path.endsWith('/complete')) return json(200, { ...created, status: 'completed' });
          if (path === `/asset/${fresh.id}`) return json(200, fresh);
          if (path === '/asset' && url.includes(`ids=${fresh.id}`)) return json(200, page([fresh]));
          return undefined;
        },
      },
    );
    await user.click(screen.getByRole('tab', { name: 'Upload' }));
    await user.upload(
      screen.getByLabelText('Files'),
      new File(['hello'], 'new.jpg', { type: 'image/jpeg' }),
    );
    await user.click(screen.getByRole('button', { name: 'Upload 1 file' }));
    const tray = screen.getByRole('region', { name: 'Selection' });
    expect(await within(tray).findByText('new.jpg')).toBeTruthy();
    expect(sent.find((entry) => entry.url.endsWith('/upload-session'))?.body).toMatchObject({
      target_folder_id: id22('fld', 1),
      visibility: 'public',
    });
    await user.click(screen.getByRole('button', { name: 'Insert (1)' }));
    expect(onConfirm.mock.calls[0]?.[0][0]?.id).toBe(fresh.id);
  });

  it('lists recent picks and records the new pick first', async () => {
    const user = userEvent.setup();
    const { sent } = setup({}, { recent: [id22('ast', 2), id22('ast', 1)] });
    await user.click(screen.getByRole('tab', { name: 'Recent' }));
    const grid = await screen.findByRole('list', { name: 'Assets' });
    await waitFor(() => {
      expect(
        within(grid)
          .getAllByRole('button')
          .map((b) => b.getAttribute('aria-label')),
      ).toEqual(['Select Photo 2', 'Select Photo 1']);
    });
    await user.click(within(grid).getByRole('button', { name: 'Select Photo 1' }));
    await user.click(screen.getByRole('button', { name: 'Insert (1)' }));
    await waitFor(() => {
      expect(
        sent.find((entry) => entry.method === 'PUT' && entry.url.includes('/user-preference'))
          ?.body,
      ).toEqual({
        items: [{ key: 'media.picker_recent', value: [id22('ast', 1), id22('ast', 2)] }],
      });
    });
  });
});
