import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { renderDashboard } from './dashboard-fixture';

// F27.8 the storefronts of an environment, against a fake API.

const PATH = '/demo/webshop/production/settings/storefronts';
const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status });
const confirmation = (layouts: number) =>
  json(422, {
    errors: [
      {
        code: 'CONFIRMATION_REQUIRED',
        message: 'Confirm.',
        message_key: 'errors.CONFIRMATION_REQUIRED',
        details: { layouts },
      },
    ],
    request_id: 'req_1',
    documentation_url: 'https://docs.test',
  });
const PAGE_INFO = {
  has_next_page: false,
  has_previous_page: false,
  start_cursor: null,
  end_cursor: null,
};
const CLIENT = {
  id: 'sfc_1',
  key: 'web',
  name: 'Web shop',
  channel_ids: [],
  preview_url_template: null,
  active_definition_version: {
    id: 'ldv_3',
    number: 3,
    definitions_hash: 'x',
    sdk_name: 'sdk',
    sdk_version: '1.0.0',
    pushed_at: '2026-01-01T00:00:00.000Z',
  },
  last_pushed_at: '2026-01-01T00:00:00.000Z',
  version: 2,
  metadata: {},
  created_at: '2026-01-01T00:00:00.000Z',
  updated_at: '2026-01-01T00:00:00.000Z',
};
const ALL = ['layout_definitions:read', 'layout_definitions:write', 'layouts:read'];

function render(path: string, permissions = ALL) {
  const sent: { method: string; path: string; body: Record<string, unknown> }[] = [];
  const view = renderDashboard(path, {
    permissions,
    handle: (url, init) => {
      const { pathname, searchParams } = new URL(url, 'https://x');
      if (pathname.startsWith('/env/api/layout-definition')) {
        return json(200, { items: [], page_info: PAGE_INFO });
      }
      if (pathname === '/env/api/storefront-layout') {
        return json(200, { items: [], page_info: PAGE_INFO });
      }
      if (!pathname.startsWith('/env/api/storefront-client')) return undefined;
      const method = init?.method ?? 'GET';
      if (method === 'GET') return json(200, { items: [CLIENT], page_info: PAGE_INFO });
      const body = (init?.body ? JSON.parse(init.body as string) : {}) as Record<string, unknown>;
      sent.push({ method, path: pathname.replace('/env/api', ''), body });
      const confirmed = body['confirm'] === true || searchParams.get('confirm') === 'true';
      if (method === 'DELETE' && !confirmed) return confirmation(2);
      return json(200, method === 'DELETE' ? { id: CLIENT.id, deleted_layouts: 2 } : CLIENT);
    },
  });
  return { ...view, sent };
}

describe('storefronts (F27.8)', () => {
  it('lists the storefronts with what they sent last', async () => {
    render(PATH);
    const row = await screen.findByRole('button', { name: /Web shop/ });
    expect(row.textContent).toContain('All channels');
    expect(row.textContent).toContain('Version 3');
  });

  it('registers a storefront', async () => {
    const user = userEvent.setup();
    const view = render(PATH);
    await user.click(await screen.findByRole('button', { name: 'Add storefront' }));
    const dialog = await screen.findByRole('dialog');
    await user.type(within(dialog).getByLabelText('Name'), 'Outlet');
    await user.type(within(dialog).getByLabelText('Key'), 'outlet');
    await user.type(
      within(dialog).getByLabelText('Preview address'),
      'https://outlet.test/api/draft?token={{token}&path={{path}',
    );
    await user.click(within(dialog).getByRole('button', { name: /^(Create|Add|Save)/ }));
    await waitFor(() => {
      expect(view.sent[0]).toMatchObject({
        method: 'POST',
        path: '/storefront-client',
        body: {
          name: 'Outlet',
          key: 'outlet',
          preview_url_template: 'https://outlet.test/api/draft?token={token}&path={path}',
        },
      });
    });
  });

  it('names the layouts that go with a storefront before it is deleted', async () => {
    const user = userEvent.setup();
    const view = render(PATH);
    await user.click(await screen.findByRole('button', { name: /Web shop/ }));
    await user.click(await screen.findByRole('button', { name: 'Edit' }));
    await user.click(await screen.findByRole('button', { name: 'Delete storefront' }));
    expect(await screen.findByText(/Its 2 layouts are deleted with it/)).toBeTruthy();
    expect(view.sent).toHaveLength(1);
    const ask = screen.getByRole('dialog', { name: 'Delete Web shop?' });
    await user.click(within(ask).getByRole('button', { name: 'Delete storefront' }));
    await waitFor(() => {
      expect(view.sent).toHaveLength(2);
    });
    expect(await screen.findByText('Web shop deleted')).toBeTruthy();
  });

  it('is read-only without layout_definitions:write', async () => {
    render(PATH, ['layout_definitions:read']);
    await screen.findByRole('button', { name: /Web shop/ });
    expect(screen.queryByRole('button', { name: 'Add storefront' })).toBeNull();
  });
});
