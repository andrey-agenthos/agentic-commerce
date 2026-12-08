import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { renderDashboard } from './dashboard-fixture';
import { MEDIA_PERMISSIONS, SETTINGS, asset, id22, json, page } from './media-fixture';

const BASE = '/demo/webshop/production';
const ID = id22('ast', 4);

type Sent = { method: string; url: string; body: unknown };

function version(number: number, current: boolean) {
  return {
    version_number: number,
    bytes: 1000,
    mime_type: 'image/jpeg',
    original_filename: `v${String(number)}.jpg`,
    width: 800,
    height: 600,
    duration_ms: null,
    change_note: current ? null : 'First shoot',
    is_current: current,
    pipeline_state: 'done',
    created_at: '2026-01-01T00:00:00.000Z',
    created_by: null,
    replaced_at: current ? null : '2026-01-02T00:00:00.000Z',
    purge_after: current ? null : '2026-02-01T00:00:00.000Z',
  };
}

function render(path: string) {
  const sent: Sent[] = [];
  const current = asset(4, { version_number: 2 });
  const view = renderDashboard(path, {
    permissions: MEDIA_PERMISSIONS,
    handle: (url, init) => {
      if (!url.startsWith('/env/api/')) return undefined;
      const method = init?.method ?? 'GET';
      const body: unknown = typeof init?.body === 'string' ? JSON.parse(init.body) : null;
      sent.push({ method, url, body });
      const route = url.slice('/env/api'.length).split('?')[0] ?? '';
      if (route === '/media-settings') return json(200, SETTINGS);
      if (route === '/asset-folder') return json(200, page([]));
      if (route === '/asset/preview-urls') return json(200, { items: [] });
      if (route === `/asset/${ID}` && method === 'GET') return json(200, current);
      if (route === `/asset/${ID}` && method === 'PATCH') {
        return json(200, { ...current, ...(body as object), version: current.version + 1 });
      }
      if (route === `/asset/${ID}/usages`)
        return json(200, { items: [], total: 0, next_after: null });
      if (route === `/asset/${ID}/versions`)
        return json(200, { items: [version(2, true), version(1, false)] });
      if (route === `/asset/${ID}/revert-version`)
        return json(200, { ...current, version_number: 3 });
      if (route === `/asset/${ID}/translations`) return json(200, { items: [] });
      return undefined;
    },
  });
  return { ...view, sent };
}

describe('asset detail page (F09 §12.2)', () => {
  it('saves the metadata with the version it was loaded at', async () => {
    const user = userEvent.setup();
    const view = render(`${BASE}/media/${ID}`);
    const title = await screen.findByLabelText('Title');
    await user.type(title, 'Front view');
    await user.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => {
      expect(
        view.sent.find((entry) => entry.method === 'PATCH' && entry.url.endsWith(`/asset/${ID}`))
          ?.body,
      ).toMatchObject({ title: 'Front view', expected_version: 1 });
    });
  });

  it('says an unused asset is safe to delete on the usage tab', async () => {
    const user = userEvent.setup();
    const view = render(`${BASE}/media/${ID}`);
    await user.click(await screen.findByRole('tab', { name: 'Usage' }));
    expect(await screen.findByText('Not used anywhere — safe to delete.')).toBeTruthy();
    expect(view.router.state.location.search).toMatchObject({ tab: 'usage' });
  });

  it('reverts to an earlier version after confirmation', async () => {
    const user = userEvent.setup();
    const view = render(`${BASE}/media/${ID}?tab=versions`);
    await user.click(await screen.findByRole('button', { name: 'Revert to this version' }));
    const dialog = await screen.findByRole('dialog', { name: 'Revert to version 1?' });
    await user.click(within(dialog).getByRole('button', { name: 'Revert to this version' }));
    await waitFor(() => {
      expect(
        view.sent.find((entry) => entry.url.endsWith(`/asset/${ID}/revert-version`))?.body,
      ).toEqual({ version_number: 1 });
    });
    expect(await screen.findByText('Version 1 is current again')).toBeTruthy();
  });
});
