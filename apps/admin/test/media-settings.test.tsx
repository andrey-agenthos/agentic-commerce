import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { renderDashboard } from './dashboard-fixture';
import { SETTINGS, id22, json, page } from './media-fixture';

const BASE = '/demo/webshop/production';
const ADMIN = ['assets:read', 'assets:write', 'assets:settings'];

type Sent = { method: string; path: string; body: unknown };

function preset(n: number, extra: Record<string, unknown> = {}) {
  return {
    id: id22('itp', n),
    name: `Card ${String(n)}`,
    slug: `card_${String(n)}`,
    description: null,
    params: { w: 480, h: 480, fit: 'cover', g: 'focal', f: 'auto', q: 'auto' },
    allow_overrides: ['dpr', 'f'],
    srcset_widths: null,
    pregenerate: false,
    applies_to: ['image'],
    is_system: false,
    sort: n,
    created_at: '2026-01-01T00:00:00.000Z',
    updated_at: '2026-01-02T00:00:00.000Z',
    version: 1,
    metadata: {},
    ...extra,
  };
}

function render(path: string, permissions = ADMIN) {
  const sent: Sent[] = [];
  const presets = [preset(1, { is_system: true, pregenerate: true, name: 'Thumbnail' }), preset(2)];
  const view = renderDashboard(path, {
    permissions,
    handle: (url, init) => {
      if (!url.startsWith('/env/api/')) return undefined;
      const method = init?.method ?? 'GET';
      const body: unknown = typeof init?.body === 'string' ? JSON.parse(init.body) : null;
      const route = url.slice('/env/api'.length).split('?')[0] ?? '';
      sent.push({ method, path: route, body });
      if (route === '/media-settings' && method === 'GET') return json(200, SETTINGS);
      if (route === '/media-settings' && method === 'PATCH') {
        const patch = body as Partial<typeof SETTINGS>;
        const max_bytes = { ...SETTINGS.max_bytes, ...patch.max_bytes };
        return json(200, { ...SETTINGS, ...patch, max_bytes, version: 2 });
      }
      if (route === '/media-settings/rotate-signing-secret') {
        return json(200, { kid: 'k2', previous_expires_at: '2026-01-03T00:00:00.000Z' });
      }
      if (route === '/image-transform-preset' && method === 'GET') return json(200, page(presets));
      if (route === '/image-transform-preset' && method === 'POST') {
        return json(201, preset(3, body as Record<string, unknown>));
      }
      if (route.startsWith('/image-transform-preset/') && method === 'DELETE') {
        return json(200, { id: route.split('/')[2], deleted: true });
      }
      return undefined;
    },
  });
  return { ...view, sent };
}

describe('media settings (§12.7)', () => {
  it('saves only the changed fields with the version it read', async () => {
    const user = userEvent.setup();
    const view = render(`${BASE}/settings/media`);
    const lifecycle = await screen.findByRole('region', { name: 'Lifecycle' });
    const retention = within(lifecycle).getByLabelText('Keep trashed files for');
    await user.clear(retention);
    await user.type(retention, '14');
    const uploads = screen.getByRole('region', { name: 'Uploads' });
    await user.click(within(uploads).getByRole('combobox', { name: 'Duplicate handling' }));
    await user.click(await screen.findByRole('option', { name: 'Reuse existing' }));
    const image = within(uploads).getByLabelText(/Image/);
    await user.clear(image);
    await user.type(image, '20');
    await user.click(screen.getByRole('button', { name: 'Save' }));
    expect(await screen.findByText('Media settings saved.')).toBeInTheDocument();
    const patch = view.sent.find((call) => call.method === 'PATCH');
    expect(patch?.body).toEqual({
      trash_retention_days: 14,
      dedupe_mode: 'reuse',
      max_bytes: { image: 20 * 1024 * 1024 },
      expected_version: 1,
    });
  });

  it('rotates the signing secret only after confirming', async () => {
    const user = userEvent.setup();
    const view = render(`${BASE}/settings/media`);
    await user.click(await screen.findByRole('button', { name: 'Rotate signing secret' }));
    const dialog = await screen.findByRole('dialog');
    expect(dialog).toHaveTextContent(/old key/);
    await user.click(within(dialog).getByRole('button', { name: 'Rotate signing secret' }));
    await waitFor(() => {
      expect(view.sent.some((call) => call.path === '/media-settings/rotate-signing-secret')).toBe(
        true,
      );
    });
    expect(await screen.findByText(/^Rotated/)).toBeInTheDocument();
  });

  it('is read-only without assets:settings', async () => {
    render(`${BASE}/settings/media`, ['assets:read']);
    const lifecycle = await screen.findByRole('region', { name: 'Lifecycle' });
    expect(within(lifecycle).getByLabelText('Keep trashed files for')).toBeDisabled();
    expect(screen.queryByRole('button', { name: 'Save' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Rotate URL token' })).toBeNull();
  });
});

describe('image presets (§12.8)', () => {
  it('lists presets with their slug, summary and badges, and protects system presets', async () => {
    render(`${BASE}/settings/media/presets`);
    expect(await screen.findByText('p_card_1')).toBeTruthy();
    expect(screen.getAllByText('480×480 cover focal auto auto')).toHaveLength(2);
    expect(screen.getByText('1 of 10 pre-generated')).toBeTruthy();
    expect(screen.getByText('System')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Delete Thumbnail' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Delete Card 2' })).toBeTruthy();
  });

  it('creates a preset from the editor', async () => {
    const user = userEvent.setup();
    const view = render(`${BASE}/settings/media/presets`);
    await user.click(await screen.findByRole('button', { name: 'New preset' }));
    const dialog = await screen.findByRole('dialog', { name: 'Image preset' });
    await user.type(within(dialog).getByLabelText('Name'), 'Hero');
    await user.type(within(dialog).getByLabelText(/^Slug/), 'hero_1600');
    await user.type(within(dialog).getByLabelText('Width'), '1600');
    await user.type(within(dialog).getByLabelText(/^srcset widths/), '800, 1600');
    await user.click(within(dialog).getByRole('switch'));
    await user.click(within(dialog).getByRole('button', { name: 'Save preset' }));
    await waitFor(() => {
      expect(
        view.sent.some((call) => call.method === 'POST' && call.path === '/image-transform-preset'),
      ).toBe(true);
    });
    const created = view.sent.find(
      (call) => call.method === 'POST' && call.path === '/image-transform-preset',
    );
    expect(created?.body).toEqual({
      name: 'Hero',
      slug: 'hero_1600',
      params: { w: 1600, fit: 'cover', g: 'focal', f: 'auto', q: 'auto' },
      srcset_widths: [800, 1600],
      pregenerate: true,
    });
    await waitFor(() => {
      expect(screen.queryByRole('dialog', { name: 'Image preset' })).toBeNull();
    });
  });

  it('duplicates a preset with a new slug and deletes one after confirming', async () => {
    const user = userEvent.setup();
    const view = render(`${BASE}/settings/media/presets`);
    await user.click(await screen.findByRole('button', { name: 'Duplicate Card 2' }));
    const dialog = await screen.findByRole('dialog', { name: 'Image preset' });
    expect(within(dialog).getByLabelText('Name')).toHaveValue('Card 2 (copy)');
    expect(within(dialog).getByLabelText(/^Slug/)).toHaveValue('card_2_copy');
    await user.click(within(dialog).getByRole('button', { name: 'Cancel' }));

    await user.click(screen.getByRole('button', { name: 'Delete Card 2' }));
    const confirm = await screen.findByRole('dialog', { name: 'Delete this preset?' });
    await user.click(within(confirm).getByRole('button', { name: 'Delete Card 2' }));
    await waitFor(() => {
      expect(
        view.sent.some(
          (call) =>
            call.method === 'DELETE' && call.path === `/image-transform-preset/${id22('itp', 2)}`,
        ),
      ).toBe(true);
    });
  });
});
